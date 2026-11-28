import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { AIMessage } from '@langchain/core/messages';
import { Store, type DailyBar } from '../src/store.ts';
import { createPipelineRunner, describeError, type PipelineEvent } from '../src/events.ts';
import { fromEnv, setCapabilitySwitches } from '../src/switches.ts';

// F21 离线隔离(本文件此前零 env 治理):联网搜索强制关 + 亿信 key 删除
// (client 主闸关)——防本机 env 残留触真网(20s fetch vs 15s testTimeout
// 抖动窗;CI 亦无网)。信息面角色仍运行,素材落固定回退文本(零网络)。
beforeEach(() => {
  process.env.WEB_SEARCH_DISABLED = '1';
  delete process.env.BILLIONS_API_KEY;
  setCapabilitySwitches(fromEnv()); // env 修改后配置面反推同步(agents.test 同款)
});

// CR-50:testing.md 要求每个测试文件还原 env/全局开关——vitest 默认每文件隔离
// 掩盖了泄漏;关隔离或合并文件后 WEB_SEARCH_DISABLED='1' 会漏给后续用例,
// 联网搜索路径静默走回退仍全绿(false pass)。
afterEach(() => {
  delete process.env.WEB_SEARCH_DISABLED;
  delete process.env.BILLIONS_API_KEY;
  setCapabilitySwitches(fromEnv());
});

const fixtureRaw = JSON.parse(fs.readFileSync('test/fixtures/600036_daily.json', 'utf8')).raw as DailyBar[];
const bars = fixtureRaw.map((b) => ({ ...b, date: b.date.replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3') }));
const f10Text = fs.readFileSync('test/fixtures/f10_tdx.txt', 'utf8');

// 按 system 消息路由的假 LLM(对齐 Python FakeListChatModel 约定)
const PHRASES: Array<[string, string]> = [
  ['对抗修订轮的多方交易员', 'BULL_REV'],
  ['对抗修订轮的空方交易员', 'BEAR_REV'],
  ['精于计算公司的基本面数据', 'FUND'],
  ['给出高准确度的客观趋势分析', 'TREND'],
  ['技术指标信号解读与择时判断', 'TECH'],
  ['整合公告、研报、新闻与推特', 'INFO'],
  ['坚定看多的股票交易员', 'BULL'],
  ['坚定看空的股票交易员', 'BEAR'],
  ['精于价值与趋势结合的投资策略', 'FINAL'],
];

function stubLlm(opts: { fundFailOnce?: boolean } = {}) {
  const fundCalls = { n: 0 };
  const fn = async (payload: unknown) => {
    // AgentNode 经 prompt.pipe 包装：收到 ChatPromptValue({messages}) 或消息数组
    const list = Array.isArray(payload)
      ? (payload as Array<{ _getType?: () => string; content?: unknown }>)
      : (((payload as { messages?: Array<{ _getType?: () => string; content?: unknown }> }).messages) ?? []);
    const sys = list.find((m) => m._getType?.() === 'system');
    const content = sys?.content;
    const text = typeof content === 'string' ? content : JSON.stringify(content ?? '');
    const hit = PHRASES.find(([p]) => text.includes(p));
    const tag = hit ? hit[1] : 'UNROUTED';
    // retry 注入:基本面专家首次调用抛 429(可恢复)→ streamWithRetry 内部重试
    if (opts.fundFailOnce && tag === 'FUND') {
      fundCalls.n++;
      if (fundCalls.n === 1) {
        const err = new Error('rate limited') as Error & { status?: number };
        err.status = 429;
        throw err;
      }
    }
    return new AIMessage({ content: `${tag}_REPORT` });
  };
  (fn as unknown as { invoke: unknown }).invoke = fn;
  return fn;
}

function seededStore(): Store {
  const store = new Store();
  store.putStock({ ticker: '600036', name: '招商银行', overview: null, overviewLastUpdate: null, lastDataUpdate: null });
  store.addDatas('600036', bars);
  return store;
}

describe('pipeline runner (AC2/AC3 事件流)', () => {
  it('event sequence: progress → reports → done with final report', async () => {
    const store = seededStore();
    const runner = createPipelineRunner(store);
    const events: PipelineEvent[] = [];
    runner.subscribe((e) => events.push(e));

    const report = (await runner.run('600036', {
      f10Text,
      snapshot: { price: 38.8, high: 39.1, low: 38.48, open: 38.9 },
      today: '2026-08-09',
      llm: stubLlm(),
    }))!;

    const types = events.map((e) => e.type);
    expect(types[0]).toBe('progress');
    expect(types).toContain('report');
    expect(types[types.length - 1]).toBe('done');
    // report 事件带 tabTitle 映射
    const reportEvt = events.find((e) => e.type === 'report' && e.key === 'fundamental_analysis');
    expect(reportEvt).toBeTruthy();
    expect((reportEvt as { tabTitle: string }).tabTitle).toBe('基本面分析');

    // 流式事件:每节点 roleStatus running→done + token(单 chunk 全量,roleKey 映射)
    const fundStatus = events.filter(
      (e): e is Extract<PipelineEvent, { type: 'roleStatus' }> => e.type === 'roleStatus' && e.node === 'fundamental_analysis_expert',
    );
    expect(fundStatus.map((e) => e.status)).toEqual(['running', 'done']);
    const fundTokens = events.filter(
      (e): e is Extract<PipelineEvent, { type: 'token' }> => e.type === 'token' && e.node === 'fundamental_analysis_expert',
    );
    expect(fundTokens.map((e) => e.delta)).toEqual(['FUND_REPORT']);
    expect(fundTokens[0].roleKey).toBe('fundamental_analysis');
    // 修订节点(reviseNodeName)→ 同 stateKey 映射
    const revTokens = events.filter(
      (e): e is Extract<PipelineEvent, { type: 'token' }> => e.type === 'token' && e.node === 'bullish_revise',
    );
    expect(revTokens.map((e) => e.delta)).toEqual(['BULL_REV_REPORT']);
    expect(revTokens[0].roleKey).toBe('bullish_opinions');
    // token 总量 = 9 节点(4 专家 + 2 初稿 + 2 修订 + 经理)各 1 全量 delta
    expect(events.filter((e) => e.type === 'token')).toHaveLength(9);
    expect(events.filter((e) => e.type === 'roleStatus')).toHaveLength(18); // 9 节点 × (running+done)

    expect(report.final_decision).toBe('FINAL_REPORT');
    // 专家 4(含信息面) + 多空各 2(初稿+修订) = 8;经理不入 opinions
    expect(report.opinions).toHaveLength(8);
    expect(report.opinions.map((o) => o.content)).toContain('FUND_REPORT');
    expect(report.opinions.map((o) => o.content)).toContain('INFO_REPORT');
    expect(report.opinions.map((o) => o.content)).toContain('BULL_REPORT');
    expect(report.stock_information).toContain('【技术指标（');
    expect(report.stock_information).toContain('（未配置 TDX_API_KEY，跳过实时市场情报）');
  });

  it('error path: missing LLM keys → error event, run resolves undefined(契约:不抛)', async () => {
    const store = seededStore();
    const runner = createPipelineRunner(store);
    const events: PipelineEvent[] = [];
    runner.subscribe((e) => events.push(e));

    const saved = { ...process.env };
    delete process.env.LLM_API_KEY;
    delete process.env.LLM_MODEL;
    delete process.env.LLM_BASE_URL;
    let result: unknown;
    try {
      // 契约(error-handling.md:26-40):失败只以 error 事件上报,run() resolve
      // (undefined)——不越过事件边界抛错
      result = await runner.run('600036', { today: '2026-08-09' });
    } finally {
      // F22:恢复缺失键必须 delete(直接赋 undefined 会写入字符串 "undefined")
      for (const key of ['LLM_API_KEY', 'LLM_MODEL', 'LLM_BASE_URL'] as const) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
    }
    expect(result).toBeUndefined();
    expect(events.some((e) => e.type === 'error')).toBe(true);
    const err = events.find((e) => e.type === 'error') as { error: string };
    expect(err.error).toContain('缺少 LLM 配置');
    // error 为终态:错误路径不得再发 done(防双终态回归)
    expect(events.some((e) => e.type === 'done')).toBe(false);
  });

  it('unsubscribe stops delivery', async () => {
    const store = seededStore();
    const runner = createPipelineRunner(store);
    let count = 0;
    const off = runner.subscribe(() => count++);
    off();
    await runner.run('600036', { today: '2026-08-09', llm: stubLlm() });
    expect(count).toBe(0);
  });

  // P1-1(1.0.0 评审 B4):runTag 的**唯一**打标点是 run() 里的 emitRun 展开。
  // 此前没有任何用例验证它 —— 删掉 `{ ...e, runTag }` 这个 spread,或把
  // runTag/emitRun 提升到模块作用域(原 bug 就是模块级共享),套件全绿,
  // 而取消/看门狗中止后孤儿运行的 token/done 会重新落到下一轮。
  it('runTag: 每个事件都带调用方给的 tag(emitRun 展开的单点守卫)', async () => {
    const store = seededStore();
    const runner = createPipelineRunner(store);
    const events: PipelineEvent[] = [];
    runner.subscribe((e) => events.push(e));

    await runner.run('600036', {
      f10Text,
      snapshot: { price: 38.8, high: 39.1, low: 38.48, open: 38.9 },
      today: '2026-08-09',
      llm: stubLlm(),
      runTag: 7,
    });

    expect(events.length).toBeGreaterThan(0);
    // token/report/done 是被截断事件包住的三类,缺一不可
    expect(events.some((e) => e.type === 'token')).toBe(true);
    expect(events.some((e) => e.type === 'done')).toBe(true);
    expect(events.filter((e) => e.runTag !== 7)).toEqual([]);
  });

  it('runTag: abort 后旧运行真取消(不再发事件),两条运行的事件仍各自带自己的 tag', async () => {
    const store = seededStore();
    const runner = createPipelineRunner(store);
    const seen: PipelineEvent[] = [];
    runner.subscribe((e) => seen.push(e));

    // 闸门:第一次 LLM 调用挂住,保证 run A 在 abort/run B 时仍在途
    let openGate: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    const routed = stubLlm();
    let calls = 0;
    const gated = async (payload: unknown) => {
      calls += 1;
      if (calls === 1) await gate;
      return routed(payload);
    };
    (gated as unknown as { invoke: unknown }).invoke = gated;

    const runA = runner.run('600036', {
      f10Text,
      snapshot: { price: 38.8, high: 39.1, low: 38.48, open: 38.9 },
      today: '2026-08-09',
      llm: gated,
      runTag: 7,
    });
    await Promise.resolve();
    runner.abort?.();

    await runner.run('600036', {
      f10Text,
      snapshot: { price: 38.8, high: 39.1, low: 38.48, open: 38.9 },
      today: '2026-08-09',
      llm: stubLlm(),
      runTag: 9,
    });
    const atBEnd = seen.length;

    openGate();
    await runA;

    // 2026-11 整改后的契约:abort() 经 RunnableConfig.signal 真取消,不再只是
    // 「复位 UI 并发守卫」—— 旧运行从闸门放行后不得再 emit 任何事件(否则孤儿
    // token 会涂进新一轮的 partials、孤儿 done 会被归档成新结果)。
    // runTag 仍逐运行定型:旧运行的已发事件保持 7,不得被后来的运行改成 9
    // (模块级变量即失败的那个回归点)。
    expect(seen.length).toBe(atBEnd);
    expect(seen.some((e) => e.runTag === 7)).toBe(true); // A 在 abort 前已发 progress
    // 两个 tag 之外不得有其它值(尤其不得为 undefined)
    expect(seen.filter((e) => e.runTag !== 7 && e.runTag !== 9)).toEqual([]);
  });

  it('外部 signal 取消后必须释放并发守卫，否则后续 run 恒被拒(L10-3/C1)', async () => {
    const store = seededStore();
    const runner = createPipelineRunner(store);
    const events: PipelineEvent[] = [];
    runner.subscribe((e) => events.push(e));

    // 已取消的 signal → 入口 throwIfAborted 命中 abort 分支(无需计时/闸门)
    const ac = new AbortController();
    ac.abort();
    const first = await runner.run('600036', {
      f10Text,
      snapshot: { price: 38.8, high: 39.1, low: 38.48, open: 38.9 },
      today: '2026-08-10',
      llm: stubLlm(),
      signal: ac.signal,
    });
    expect(first).toBeUndefined();
    // 取消 ≠ 失败：不得发 error 事件
    expect(events.filter((e) => e.type === 'error')).toEqual([]);

    // 关键断言：守卫已释放 → 第二次真正跑完(修前这里返回 undefined 并 emit
    // 「上一次分析仍在进行中」)
    const second = await runner.run('600036', {
      f10Text,
      snapshot: { price: 38.8, high: 39.1, low: 38.48, open: 38.9 },
      today: '2026-08-10',
      llm: stubLlm(),
    });
    expect(second).toBeTruthy();
  });

  it('外部 signal 在途时 runner.abort() 也必须真取消(P1 回归:双向等效)', async () => {
    // P1（评审 2026-11-21）：旧实现 `signal = opts.signal ?? ownAbort.signal`，
    // 有外部 signal 时本次运行**只**监听外部那个 → abort() 只 abort 了一个没人
    // 监听的 controller（守卫释放了，旧 pipeline 却继续跑到结束）。
    // 本用例：外部 signal 永不 abort，只调 runner.abort() → 必须停。
    const store = seededStore();
    const runner = createPipelineRunner(store);
    const events: PipelineEvent[] = [];
    runner.subscribe((e) => events.push(e));

    let openGate: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    const routed = stubLlm();
    let calls = 0;
    const gated = async (payload: unknown) => {
      calls += 1;
      if (calls === 1) await gate;
      return routed(payload);
    };
    (gated as unknown as { invoke: unknown }).invoke = gated;

    const ac = new AbortController(); // 保持存活:只有 runner.abort() 会触发取消
    const run = runner.run('600036', {
      f10Text,
      snapshot: { price: 38.8, high: 39.1, low: 38.48, open: 38.9 },
      today: '2026-08-09',
      llm: gated,
      signal: ac.signal,
    });
    await Promise.resolve();
    runner.abort?.();
    openGate();

    expect(await run).toBeUndefined();
    // 取消 ≠ 成功:不得 emit done(否则半截结果被归档成新报告)
    expect(events.filter((e) => e.type === 'done')).toEqual([]);
    // 取消 ≠ 失败:不得 emit error
    expect(events.filter((e) => e.type === 'error')).toEqual([]);
    // 守卫已释放:下一轮可正常跑完
    const next = await runner.run('600036', {
      f10Text,
      snapshot: { price: 38.8, high: 39.1, low: 38.48, open: 38.9 },
      today: '2026-08-10',
      llm: stubLlm(),
    });
    expect(next).toBeTruthy();
  });

  it('retry 注入 → roleStatus 序列 running→retry→done,后续 token 全量重来', async () => {
    const store = seededStore();
    const runner = createPipelineRunner(store);
    const events: PipelineEvent[] = [];
    runner.subscribe((e) => events.push(e));

    await runner.run('600036', {
      f10Text,
      snapshot: { price: 38.8, high: 39.1, low: 38.48, open: 38.9 },
      today: '2026-08-09',
      llm: stubLlm({ fundFailOnce: true }),
    });

    const fundStatus = events.filter(
      (e): e is Extract<PipelineEvent, { type: 'roleStatus' }> => e.type === 'roleStatus' && e.node === 'fundamental_analysis_expert',
    );
    expect(fundStatus.map((e) => e.status)).toEqual(['running', 'retry', 'done']);
    const fundTokens = events.filter(
      (e): e is Extract<PipelineEvent, { type: 'token' }> => e.type === 'token' && e.node === 'fundamental_analysis_expert',
    );
    // 首次尝试在产出 chunk 前失败 → 重试后单次全量 delta(无残留部分文本)
    expect(fundTokens.map((e) => e.delta)).toEqual(['FUND_REPORT']);
  });
});

describe('run() market 接线（S4）', () => {
  it('market=hk → stock_information 走 hk 分支(占位块),图照常跑完', async () => {
    const store = seededStore();
    const runner = createPipelineRunner(store);
    const events: PipelineEvent[] = [];
    runner.subscribe((e) => events.push(e));

    const report = (await runner.run('0700.HK', {
      today: '2026-08-09',
      market: 'hk',
      llm: stubLlm(),
    }))!;

    expect(report.stock_information).toContain('（港股/美股暂无实时市场情报源，跳过）');
    expect(report.stock_information).not.toContain('未配置 TDX_API_KEY');
    expect(report.final_decision).toBe('FINAL_REPORT'); // 委员会 market 接线不影响产出
  });

  it('缺省(无 market) → cn 路径占位不变(回归)', async () => {
    const store = seededStore();
    const runner = createPipelineRunner(store);
    const events: PipelineEvent[] = [];
    runner.subscribe((e) => events.push(e));

    const report = (await runner.run('600036', { today: '2026-08-09', llm: stubLlm() }))!;

    expect(report.stock_information).toContain('（未配置 TDX_API_KEY，跳过实时市场情报）');
    expect(report.stock_information).not.toContain('（港股/美股暂无实时市场情报源，跳过）');
    expect(report.final_decision).toBe('FINAL_REPORT');
  });
});

describe('describeError(聚合异常解包)', () => {
  it('superstep 聚合错误 → 底层具体原因', () => {
    const agg = { name: 'GraphRecursionError', message: 'Multiple errors occurred during superstep 1. See the "errors" field of this exception for more details.', errors: [{ message: 'AuthenticationError: 401 Invalid API key.' }, { message: 'AuthenticationError: 401 Invalid API key.' }] };
    const out = describeError(agg);
    expect(out).toContain('401 Invalid API key');
    expect(out).not.toContain('Multiple errors occurred');
  });
  it('普通 Error → message', () => {
    expect(describeError(new Error('boom'))).toBe('boom');
  });
  it('非对象 → String', () => {
    expect(describeError('raw')).toBe('raw');
  });
});

// ─── {current_date} 的注入与回溯(2026-11-28,FR5×DP8) ─────────────────────
// 角色层不再读时钟:events.ts 把 getLastBusinessDay(opts.today) 放进 config。
// 这条覆盖的正是 audit 点名的风险 —— 「周末回溯」如果没人施加,提示词会静默
// 把周日当成今天,而**没有任何测试会红**。这里让它红。
describe('角色系统提示的 {current_date}(FR5×DP8:编排层注入)', () => {
  /** 捕获每次 LLM 调用收到的 system 消息,同时按短语路由降级给 stubLlm。 */
  function capturingLlm(): { llm: unknown; sys: string[] } {
    const sys: string[] = [];
    const base = stubLlm() as unknown as (p: unknown) => Promise<AIMessage>;
    const fn = async (payload: unknown) => {
      const list = Array.isArray(payload)
        ? payload
        : ((payload as { messages?: unknown[] }).messages ?? []);
      const m = (list as Array<{ _getType?: () => string; content?: unknown }>).find((x) => x._getType?.() === 'system');
      if (m) sys.push(String(m.content));
      return base(payload);
    };
    (fn as unknown as { invoke: unknown }).invoke = fn;
    return { llm: fn, sys };
  }

  it('周日 → 提示词拿到的是上一个工作日(周五),不是周日', async () => {
    const { llm, sys } = capturingLlm();
    const runner = createPipelineRunner(seededStore());
    await runner.run('600036', { today: '2026-08-09', llm }); // 2026-08-09 = 周日
    expect(sys.length).toBeGreaterThan(0);
    for (const s of sys) {
      expect(s).toContain('当前日期：2026-08-07。'); // 周五
      expect(s).not.toContain('当前日期：2026-08-09。');
    }
  });

  it('工作日 → 原样落地(不做多余平移)', async () => {
    const { llm, sys } = capturingLlm();
    const runner = createPipelineRunner(seededStore());
    await runner.run('600036', { today: '2026-08-10', llm }); // 周一
    expect(sys.every((s) => s.includes('当前日期：2026-08-10。'))).toBe(true);
  });
});
