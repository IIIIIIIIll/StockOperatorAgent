// 分析编排控制器(E1 可测化)单元测试 —— 假 runner(emit 事件)+ InMemoryStore
// 注入驱动(仿 events.test.ts 的 runner 测试模式;签名不设默认实现,全 deps 显式)。
// 覆盖:start 编排(runner.run 单次调用/参数正确、北交所拦截、市场归一文案、采集
// 失败短路)、lastRun 恢复(bootstrap)、事件归约(token/retry/report/done)、
// D9(运行中不清错误横幅)、D15(hasDone 生命周期)、C1 侧(失败不打印成功耗时)。
import { describe, expect, it, vi } from 'vitest';
import { InMemoryStore } from '../src/store-memory.ts';
import { LAST_RUN_KEY } from '../src/lastRun.ts';
import { DEMO_F10_KEY } from '../src/metaKeys.ts';
import { asiaToday } from '../src/gates.ts';
import type { FinalReport, PipelineEvent, PipelineRunner, RunOptions } from '../src/events.ts';
import type { WebCollectResult } from '../src/webCollect.ts';
import {
  AnalysisController,
  type AnalysisDeps,
  type AnalysisSnapshot,
} from '../app/lib/analysisController.ts';
import { defaultSettings, type SettingsState } from '../app/lib/settings.ts';
import { createMemoryRunArchive } from './fixtures/memoryRunArchive.ts';

type RunnerImpl = (ticker: string, opts?: RunOptions) => Promise<FinalReport | undefined>;

// ─── 假实现 ─────────────────────────────────────────────────────────────────

/** 假 runner:记录 run 调用;测试用 emit(...) 驱动事件(对齐真实 createPipelineRunner
 *  的 subscribe/run 面)。impl 可替换(run 默认 resolve undefined = 失败终态语义)。 */
function makeFakeRunner(impl?: RunnerImpl) {
  const listeners = new Set<(e: PipelineEvent) => void>();
  const runs: Array<{ ticker: string; opts?: RunOptions }> = [];
  let abortCalls = 0;
  const fake: PipelineRunner & {
    runs: typeof runs;
    emit(e: PipelineEvent): void;
    listenerCount(): number;
    abortCalls(): number;
  } = {
    runs,
    abort() {
      abortCalls += 1;
    },
    abortCalls() {
      return abortCalls;
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    async run(ticker, opts) {
      runs.push({ ticker, opts });
      return impl ? impl(ticker, opts) : undefined;
    },
    emit(e) {
      for (const fn of [...listeners]) fn(e);
    },
    listenerCount() {
      return listeners.size;
    },
  };
  return fake;
}

/** 日志捕获(deps.log 注入面)。 */
interface LogCapture {
  info: string[];
  warn: string[];
  error: string[];
}

function makeHarness(
  opts: {
    settings?: SettingsState;
    runnerImpl?: RunnerImpl;
    overrides?: Partial<AnalysisDeps>;
  } = {},
) {
  const store = new InMemoryStore();
  const runner = makeFakeRunner(opts.runnerImpl);
  const log: LogCapture = { info: [], warn: [], error: [] };
  const collectCalls: Array<{ ticker: string; market: string }> = [];
  const keepAlive = { starts: [] as Array<[string, string]>, stops: 0 };
  let demoLoaded = 0;
  const runArchive = createMemoryRunArchive();
  const deps: AnalysisDeps = {
    store,
    runArchive,
    runner,
    platform: 'rn',
    storeReady: async () => {},
    loadDemoData: () => {
      demoLoaded += 1;
      return true;
    },
    loadSettings: () => opts.settings ?? defaultSettings(),
    saveSettings: () => {},
    applyCapabilitySwitches: () => {},
    buildLlm: () => ({ stub: 'llm' }),
    collect: async (ticker, market) => {
      collectCalls.push({ ticker, market });
      return {
        ticker,
        f10Text: '【主要财务指标】\n净资产收益率: 15.2',
        snapshot: { price: 38.8, high: 39.1, low: 38.48, open: 38.9, volume: 10000, amount: 380000 },
        name: '测试股',
        capital: null,
      };
    },
    fetchIntel: async () => ({}),
    makeBillionsClient: () => undefined,
    assembleTools: () => [],
    keepAliveStart: (title, body) => {
      keepAlive.starts.push([title, body]);
    },
    stopKeepAlive: () => {
      keepAlive.stops += 1;
    },
    log: {
      info: (m) => log.info.push(m),
      warn: (m) => log.warn.push(m),
      error: (m) => log.error.push(m),
    },
    nowMs: (() => {
      let t = 1_000_000;
      return () => (t += 1000);
    })(),
    isoNow: () => '2026-08-23T08:00:00.000Z',
    ...opts.overrides,
  };
  const ctrl = new AnalysisController(deps);
  let snap: AnalysisSnapshot = ctrl.snapshot();
  ctrl.subscribe((s) => {
    snap = s;
  });
  return {
    store,
    runArchive,
    runner,
    log,
    ctrl,
    keepAlive,
    collectCalls,
    demoLoaded: () => demoLoaded,
    snap: () => snap,
  };
}

function makeReport(over: Partial<FinalReport> = {}): FinalReport {
  return {
    ticker: '600036',
    stock_information: '【采集数据】600036 测试股',
    final_decision: '持有观察',
    opinions: [{ key: 'fundamental_analysis', tabTitle: '基本面分析', content: 'FUND_REPORT' }],
    ...over,
  };
}

// ─── bootstrap:lastRun 恢复 / 演示上下文 / 就绪失败 ────────────────────────

describe('AnalysisController.bootstrap', () => {
  it('store 有 lastRun → 恢复 ticker/报告事件/chips/market 反推/标记', async () => {
    const h = makeHarness();
    const record = {
      ticker: '0700.HK',
      stock_information: '【采集数据】腾讯',
      final_decision: '持有',
      opinions: [
        {
          key: 'bullish_opinions', tabTitle: '看涨观点', content: 'BULL',
          nodeName: 'bullish_trader', reviseNodeName: 'bullish_revise',
        },
        {
          key: 'bearish_opinions', tabTitle: '看跌观点', content: 'BEAR',
          nodeName: 'bearish_trader', reviseNodeName: 'bearish_revise',
        },
      ],
      managerNode: 'investment_manager',
      at: '2026-08-22T10:00:00.000Z',
      mode: 'real' as const,
    };
    h.store.setMeta(LAST_RUN_KEY, JSON.stringify(record));

    await h.ctrl.bootstrap();

    const s = h.snap();
    expect(s.lastRunTicker).toBe('0700.HK');
    expect(s.stockInformation).toBe('【采集数据】腾讯');
    expect(s.finalDecision).toBe('持有');
    // opinions → report 事件(App progress 派生不受影响;无 progress 型事件)
    expect(s.events.map((e) => e.type)).toEqual(['report', 'report']);
    expect(s.events[0]).toMatchObject({ type: 'report', key: 'bullish_opinions' });
    // 状态 chips:trader 角色初稿+修订节点均 done;经理非空 final_decision → done
    expect(s.statuses).toEqual({
      bullish_trader: 'done',
      bullish_revise: 'done',
      bearish_trader: 'done',
      bearish_revise: 'done',
      investment_manager: 'done',
    });
    // 恢复路径按 store 键反推市场(hk),不停留默认 cn
    expect(s.market).toBe('hk');
    expect(s.lastRunAt).toEqual({ at: '2026-08-22T10:00:00.000Z', mode: 'real' });
    expect(s.dataVersion).toBe(1);
    expect(h.demoLoaded()).toBe(1); // 有缓存也先无条件载 demo(空库守卫在 runner 层)
  });

  it('旧归档没有角色快照 → chips 留空,不猜(迁移降级)', async () => {
    // 2026-11-28(重构 step 2):回放或恢复不再查角色注册表,只读记录里的快照。
    // 升级前落盘的记录没有 nodeName —— 宁可不点亮 chips,也不能拿别人的芯片点亮。
    const h = makeHarness();
    const legacy = {
      ticker: '0700.HK',
      stock_information: '【采集数据】腾讯',
      final_decision: '持有',
      opinions: [{ key: 'bullish_opinions', tabTitle: '看涨观点', content: 'BULL' }],
      at: '2026-08-22T10:00:00.000Z',
      mode: 'real' as const,
    };
    h.store.setMeta(LAST_RUN_KEY, JSON.stringify(legacy));

    await h.ctrl.bootstrap();

    expect(h.snap().statuses).toEqual({});
    expect(h.snap().events.map((e) => e.type)).toEqual(['report']); // 正文照常恢复
  });

  it('无缓存 → 演示上下文生成 + 设置加载', async () => {
    const h = makeHarness();
    h.store.setMeta(DEMO_F10_KEY, '【主要财务指标】\n净资产收益率: 15.2');

    await h.ctrl.bootstrap();

    const s = h.snap();
    expect(s.lastRunTicker).toBe('600036'); // 默认 demo 票
    expect(s.market).toBe('cn');
    expect(typeof s.stockInformation).toBe('string');
    expect(s.stockInformation.length).toBeGreaterThan(0);
    expect(s.settings).toEqual(defaultSettings());
    expect(s.dataVersion).toBe(1);
    expect(h.log.info.some((m) => m.includes('演示数据载入'))).toBe(true);
  });

  it('storeReady 失败 → 错误态并中止启动链(不载 demo/dataVersion 不动)', async () => {
    const h = makeHarness({
      overrides: {
        storeReady: async () => {
          throw new Error('IndexedDB 打不开');
        },
      },
    });

    await h.ctrl.bootstrap();

    expect(h.snap().error).toBe('IndexedDB 打不开');
    expect(h.demoLoaded()).toBe(0);
    expect(h.snap().dataVersion).toBe(0);
  });
});

// ─── start(ticker, market) 编排 ─────────────────────────────────────────────

describe('AnalysisController.start 编排', () => {
  it('调 runner.run 一次:ticker 归一化 + run 参数正确 + 状态收尾', async () => {
    const h = makeHarness({
      runnerImpl: async () => makeReport(),
    });
    const expectedToday = asiaToday(); // F20:today 为北京日历日(断言前取值,防跨日边界)

    await h.ctrl.start(' 600036 ', 'cn'); // 首尾空白由 trim 归一

    expect(h.runner.runs).toHaveLength(1);
    const { ticker, opts } = h.runner.runs[0];
    expect(ticker).toBe('600036');
    expect(opts?.market).toBe('cn');
    expect(opts?.llm).toEqual({ stub: 'llm' }); // 未配三键 → buildLlm(null) 分支产物
    expect(Array.isArray(opts?.tools)).toBe(true);
    expect(opts?.today).toBe(expectedToday);
    expect(opts?.name).toBe('测试股');
    expect(opts?.f10Text).toContain('主要财务指标');
    expect(opts?.snapshot).toEqual({ price: 38.8, high: 39.1, low: 38.48, open: 38.9, volume: 10000, amount: 380000 });
    // 采集以归一化后 ticker 调用一次;lastRunTicker 跟随
    expect(h.collectCalls).toHaveLength(1);
    expect(h.collectCalls[0].ticker).toBe('600036');
    expect(h.snap().lastRunTicker).toBe('600036');
    // 保活成对启停;running 复位;成功路径打印耗时(C1 侧)
    expect(h.keepAlive.starts).toEqual([['正在分析 600036', 'AI 分析进行中,可切到后台等待完成']]);
    expect(h.keepAlive.stops).toBe(1);
    expect(h.snap().running).toBe(false);
    expect(h.log.info.some((m) => m.startsWith('分析结束:耗时'))).toBe(true);
  });

  it('us 市场:采集按归一化 ticker 一次,market 透传到 collect 与 runner opts', async () => {
    // 2026-11-19 删 Finnhub 后重建的用例:原先这条覆盖藏在「us + finnhub key」
    // 用例里,删 Finnhub 时一并消失。market 透传是采集链与提示词市场分支的
    // 唯一纽带,必须有直测(不只靠采集层用例)。
    const h = makeHarness({ runnerImpl: async () => makeReport() });

    await h.ctrl.start('aapl', 'us');

    expect(h.collectCalls).toHaveLength(1);
    expect(h.collectCalls[0].market).toBe('us');
    expect(h.collectCalls[0].ticker).toBe('AAPL'); // 小写输入 → 大写归一
    expect(h.runner.runs[0].opts?.market).toBe('us');
  });

  it('F20:start 的 today 是北京日历日(非 UTC 日;清晨差一天场景钉死)', async () => {
    vi.useFakeTimers();
    try {
      // 2026-08-22T20:30Z = 北京 2026-08-23 04:30:UTC 日 08-22,北京日 08-23
      vi.setSystemTime(new Date('2026-08-22T20:30:00.000Z'));
      const h = makeHarness({
        overrides: {
          // isoNow 保持 UTC 语义(lastRun 时间戳消费者);today 不再经它派生
          isoNow: () => '2026-08-22T20:30:00.000Z',
        },
      });
      await h.ctrl.start('600036', 'cn');
      expect(h.runner.runs[0].opts?.today).toBe('2026-08-23'); // 北京日历日
      // 旧实现(isoNow().slice(0,10))会给 UTC 日 08-22 —— 本断言钉死修复
      expect(h.runner.runs[0].opts?.today).not.toBe('2026-08-22');
    } finally {
      vi.useRealTimers();
    }
  });

  it('F20 的 hk/us 兄弟:同一瞬间,港股跟北京同一天、美股差一天', async () => {
    // 为什么需要这一条:F20 只钉了 cn。市场本地日历的另一半是「同一个瞬间,
    // 不同市场可以是不同日子」—— 那才是 marketToday(market) 存在的理由,
    // 而旧写法用一份重算的真实时钟断言,把一个**路由**断成了一个**字符串**。
    // 2026-08-22T20:30Z:香港 UTC+8 → 08-23 04:30;纽约 UTC-4 → 08-22 16:30。
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-08-22T20:30:00.000Z'));
      const hk = makeHarness({ runnerImpl: async () => makeReport() });
      await hk.ctrl.start('0700', 'hk');
      expect(hk.runner.runs[0].opts?.today).toBe('2026-08-23');

      const us = makeHarness({ runnerImpl: async () => makeReport() });
      await us.ctrl.start('aapl', 'us');
      expect(us.runner.runs[0].opts?.today).toBe('2026-08-22');

      // 同一瞬间两个市场不同日 —— 这就是「市场本地日历」的定义性质。
      // 若哪天有人把 today 改成恒北京日/恒 UTC 日,上面两句之一必红。
      expect(hk.runner.runs[0].opts?.today).not.toBe(us.runner.runs[0].opts?.today);
    } finally {
      vi.useRealTimers();
    }
  });

  it('北交所代码拦截:逐字文案,不发起采集与 runner.run', async () => {
    const h = makeHarness();

    await h.ctrl.start('830799', 'cn');

    expect(h.snap().error).toBe('北交所(BJ)股票暂不支持分析:TDX 数据源不覆盖 BJ 证券,请使用沪深 A 股代码');
    expect(h.collectCalls).toHaveLength(0);
    expect(h.runner.runs).toHaveLength(0);
    expect(h.keepAlive.starts).toHaveLength(0);
    expect(h.snap().running).toBe(false);
  });

  it('市场格式不符 → 按所选市场定制文案,不发起分析', async () => {
    const h = makeHarness();

    await h.ctrl.start('123456', 'hk');

    expect(h.snap().error).toBe('请输入有效的港股代码：一至五位数字');
    expect(h.runner.runs).toHaveLength(0);
  });

  it('采集失败 → 行情采集失败横幅短路:不调 runner.run,running 复位,无成功耗时', async () => {
    const h = makeHarness({
      overrides: {
        collect: async () => {
          throw new Error('连接超时');
        },
      },
    });

    await h.ctrl.start('600036', 'cn');

    expect(h.snap().error).toBe('行情采集失败:连接超时');
    expect(h.runner.runs).toHaveLength(0);
    expect(h.keepAlive.stops).toBe(1);
    expect(h.snap().running).toBe(false);
    expect(h.log.info.some((m) => m.startsWith('分析结束:耗时'))).toBe(false);
  });

  it('runner 失败(emit error + resolve undefined)→ 错误态 + hasDone=false + 不打印成功耗时', async () => {
    const report = makeReport();
    const h = makeHarness({
      runnerImpl: async () => {
        // U1 契约:runner 以 error 事件上报后 resolve(undefined),本身不抛。
        // 先发 progress+done 再失败,验证 done 后的 error 终态覆盖(hasDone 撤销)。
        h.runner.emit({ type: 'progress', message: '开始分析 600036...' });
        h.runner.emit({ type: 'done', report });
        h.runner.emit({ type: 'error', error: 'LLM 重试耗尽:429' });
        return undefined;
      },
    });

    await h.ctrl.start('600036', 'cn');

    expect(h.snap().error).toBe('LLM 重试耗尽:429');
    expect(h.snap().hasDone).toBe(false); // D15:error 终态撤销 done 标记
    expect(h.log.error).toContain('LLM 重试耗尽:429'); // error 事件监听的日志面
    expect(h.log.info.some((m) => m.startsWith('分析结束:耗时'))).toBe(false); // C1 侧
  });

  it('#96:error 终态清空角色 chips(running/done 残留不挂 UI)', async () => {
    const h = makeHarness({
      runnerImpl: async () => {
        h.runner.emit({ type: 'roleStatus', roleKey: 'fundamental_analysis', node: 'fundamental_analysis_expert', status: 'running' });
        h.runner.emit({ type: 'roleStatus', roleKey: 'bullish_opinions', node: 'bullish_trader', status: 'done' });
        h.runner.emit({ type: 'error', error: 'LLM 重试耗尽:429' });
        return undefined;
      },
    });
    await h.ctrl.start('600036', 'cn');
    expect(h.snap().error).toBe('LLM 重试耗尽:429');
    expect(h.snap().statuses).toEqual({}); // chips 复位(修复前残留 running/done)
  });

  it('成功路径(done 事件 + resolve 报告)→ 打印耗时 + hasDone=true + lastRun 写缓存', async () => {
    const report = makeReport();
    const h = makeHarness({
      runnerImpl: async () => {
        h.runner.emit({
          type: 'roleStatus',
          roleKey: 'fundamental_analysis',
          node: 'fundamental_analysis_expert',
          status: 'running',
        });
        h.runner.emit({ type: 'done', report });
        return report;
      },
    });

    await h.ctrl.start('600036', 'cn');

    const s = h.snap();
    expect(s.hasDone).toBe(true);
    expect(s.finalDecision).toBe('持有观察');
    expect(s.stockInformation).toBe(report.stock_information);
    expect(s.statuses.fundamental_analysis_expert).toBe('running');
    expect(s.lastRunAt).toEqual({ at: '2026-08-23T08:00:00.000Z', mode: 'demo' }); // 未配三键 → demo 模式
    expect(h.log.info.some((m) => m.startsWith('分析结束:耗时'))).toBe(true);
    // done → saveLastRun(store meta)
    const raw = h.store.getMeta(LAST_RUN_KEY);
    expect(raw).toBeTruthy();
    expect(JSON.parse(raw!).final_decision).toBe('持有观察');
  });

  it('F01 重入守卫:运行中再次 start 为 no-op(状态不重置/不重复采集/不重复 run)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const entered = Promise.withResolvers<void>();
    const h = makeHarness({
      runnerImpl: async () => {
        entered.resolve(); // 确定性信号:start 已推进到 runner.run 内部,running=true
        await gate; // 挂起,维持运行中
        return undefined;
      },
    });
    const p = h.ctrl.start('600036', 'cn');
    await entered.promise;
    expect(h.snap().running).toBe(true);

    // 运行中注入事件态,随后重入(不同参数)——不得被清空/改写
    h.runner.emit({ type: 'token', roleKey: 'fundamental_analysis', node: 'fundamental_analysis_expert', delta: '部分' });
    await h.ctrl.start('0700.HK', 'hk');
    h.ctrl.refresh(); // token 广播是尾部 120ms 合并的:断言前手动刷一帧

    expect(h.runner.runs).toHaveLength(1); // 未发起第二次 run
    expect(h.collectCalls).toHaveLength(1); // 未重复采集
    expect(h.keepAlive.starts).toHaveLength(1); // 未重启保活
    expect(h.snap().events.some((e) => e.type === 'token')).toBe(false); // token 不入 events(JS 线程负载)
    expect(h.snap().partials.fundamental_analysis_expert).toBe('部分'); // partial 未被清空
    expect(h.snap().market).toBe('cn'); // 未被重入参数改写
    expect(h.snap().lastRunTicker).toBe('600036');

    release();
    await p;
    expect(h.snap().running).toBe(false);
  });
});
describe('AnalysisController 事件归约', () => {
  it('token 追加 partial / retry 清空该节点 / report 清空启用角色双节点', () => {
    const h = makeHarness();
    h.runner.emit({ type: 'token', roleKey: 'fundamental_analysis', node: 'fundamental_analysis_expert', delta: '部分' });
    h.runner.emit({ type: 'token', roleKey: 'fundamental_analysis', node: 'fundamental_analysis_expert', delta: '文本' });
    h.ctrl.refresh(); // token 广播是尾部 120ms 合并的:断言前手动刷一帧
    expect(h.snap().partials.fundamental_analysis_expert).toBe('部分文本');

    h.runner.emit({ type: 'roleStatus', roleKey: 'fundamental_analysis', node: 'fundamental_analysis_expert', status: 'retry' });
    expect(h.snap().partials.fundamental_analysis_expert).toBe('');
    expect(h.snap().statuses.fundamental_analysis_expert).toBe('retry');

    // opinion 角色(reviseNodeName 存在):report 到达清初稿+修订两节点 partial
    h.runner.emit({ type: 'token', roleKey: 'bullish_opinions', node: 'bullish_trader', delta: '初稿流' });
    h.runner.emit({ type: 'token', roleKey: 'bullish_opinions', node: 'bullish_revise', delta: '修订流' });
    h.runner.emit({ type: 'report', key: 'bullish_opinions', tabTitle: '看涨观点', content: 'BULL_FINAL' });
    expect(h.snap().partials.bullish_trader).toBeUndefined();
    expect(h.snap().partials.bullish_revise).toBeUndefined();
    // token 不再入 events(UI 只读 partials;保存它让每帧快照拷贝的数组越拉越长):
    // 6 个事件里只有 roleStatus + report 落地,4 个 token 全不进
    expect(h.snap().events.map((e) => e.type)).toEqual(['roleStatus', 'report']);
  });
});

// ─── D9:onSettingsChange 运行中保留错误横幅 ─────────────────────────────────

describe('AnalysisController.onSettingsChange(D9)', () => {
  it('运行中设置变更不清错误横幅;空闲时清空(既有行为保留)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const entered = Promise.withResolvers<void>();
    const h = makeHarness({
      runnerImpl: async () => {
        entered.resolve(); // 确定性信号:start 已推进到 runner.run 内部
        await gate; // 挂起,维持 running=true
        return undefined;
      },
    });
    const p = h.ctrl.start('600036', 'cn');
    await entered.promise;
    expect(h.snap().running).toBe(true);

    // 运行中错误信号到达(busy/失败语义),随后编辑设置
    h.runner.emit({ type: 'error', error: '运行中错误' });
    expect(h.snap().error).toBe('运行中错误');
    h.ctrl.onSettingsChange(defaultSettings());
    expect(h.snap().error).toBe('运行中错误'); // D9:保留横幅
    expect(h.snap().settings).toEqual(defaultSettings()); // 设置本身照常生效

    release();
    await p;
    expect(h.snap().running).toBe(false);

    // 空闲态:设置变更清空错误(抽取前既有行为)
    h.runner.emit({ type: 'error', error: '历史错误' });
    expect(h.snap().error).toBe('历史错误');
    h.ctrl.onSettingsChange(defaultSettings());
    expect(h.snap().error).toBeNull();
  });
});

// ─── D15:hasDone 生命周期 ────────────────────────────────────────────────────

describe('AnalysisController.hasDone(D15)', () => {
  it('初始 false;start 即撤销;done 置 true;后续 error 再置 false', async () => {
    let phase = 0;
    const report = makeReport();
    const h = makeHarness({
      runnerImpl: async () => {
        if (phase === 0) {
          h.runner.emit({ type: 'done', report });
          return report;
        }
        h.runner.emit({ type: 'error', error: '第二次失败' });
        return undefined;
      },
    });
    expect(h.snap().hasDone).toBe(false);

    await h.ctrl.start('600036', 'cn');
    expect(h.snap().hasDone).toBe(true); // done → true

    phase = 1;
    await h.ctrl.start('600036', 'cn');
    expect(h.snap().hasDone).toBe(false); // 第二次 start 重置,error 终态保持 false
    expect(h.snap().lastRunAt).toBeNull(); // R4:error 不写缓存,标记被 start 清除
  });
});

// ─── 假死兜底:取消 / 看门狗 / token 合并广播 ──────────────────────────────
// 背景:真机锁屏后网络静默断掉时,runner.run 的 await 永不返回(LLM 不设超时 +
// RN OkHttp 读超时 0),原来既无取消也无超时 → running 永远 true、开始按钮
// disabled、保活通知不落,唯一出路是重启 App。

describe('AnalysisController.cancel / 看门狗', () => {
  /** 挂起型 runner:entered 表示 start 已推进到 runner.run 内部。 */
  function hangingHarness() {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const h = makeHarness({
      runnerImpl: async () => {
        entered.resolve();
        await release.promise;
        return undefined;
      },
    });
    return { h, entered, release };
  }

  it('cancel:running 归位 + 释放保活 + 孤儿运行的迟到事件被丢弃', async () => {
    const { h, entered, release } = hangingHarness();
    const p = h.ctrl.start('600036', 'cn');
    await entered.promise;
    expect(h.snap().running).toBe(true);

    h.ctrl.cancel();
    expect(h.snap().running).toBe(false);
    expect(h.snap().error).toBe('已取消分析');
    expect(h.keepAlive.stops).toBeGreaterThanOrEqual(1);

    // 孤儿 promise 迟到的事件不得把已取消的会话改回运行中
    h.runner.emit({ type: 'progress', message: '迟到的进度' });
    expect(h.snap().events.some((e) => e.type === 'progress')).toBe(false);

    release.resolve();
    await p;
    expect(h.snap().running).toBe(false);
  });

  it('看门狗:300s 无任何事件 → 中止 + 报错 + 释放保活', async () => {
    vi.useFakeTimers();
    try {
      const entered = Promise.withResolvers<void>();
      const h = makeHarness({
        runnerImpl: async () => {
          entered.resolve();
          return new Promise<undefined>(() => {}); // 永不 settle(网络静默断掉的等价物)
        },
      });
      void h.ctrl.start('600036', 'cn');
      await entered.promise;
      expect(h.snap().running).toBe(true);

      vi.advanceTimersByTime(300_000);
      expect(h.snap().running).toBe(false);
      expect(h.snap().error).toContain('无任何进展');
      expect(h.keepAlive.stops).toBeGreaterThanOrEqual(1);
    } finally {
      vi.useRealTimers();
    }
  });

  // B2(1.0.0 评审):采集/情报段是刻意的事件静默段,看门狗到期时它们仍在
  // await 中。onTimeout 不递增 runSeq(已起跑的 pipeline 要允许真 done 落地),
  // 所以边界守卫必须自己看 timedOut —— 否则「已中止」之后照跑一整轮 LLM。
  it('看门狗在采集段到期 → 采集返回后不得再启动 runner', async () => {
    vi.useFakeTimers();
    try {
      const collectGate = Promise.withResolvers<void>();
      let runCalls = 0;
      const h = makeHarness({
        runnerImpl: async () => {
          runCalls += 1;
          return undefined;
        },
        overrides: {
          collect: async (ticker: string) => {
            await collectGate.promise;
            return {
              ticker,
              f10Text: '【主要财务指标】\n净资产收益率: 15.2',
              snapshot: { price: 38.8, high: 39.1, low: 38.48, open: 38.9, volume: 10000, amount: 380000 },
              name: '测试股',
              capital: null,
            };
          },
        },
      });
      const p = h.ctrl.start('600036', 'cn');
      await vi.advanceTimersByTimeAsync(300_000);
      expect(h.snap().error).toContain('无任何进展');

      collectGate.resolve();
      await p;
      expect(runCalls).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('看门狗被事件重置:连续事件期间不中止', async () => {
    vi.useFakeTimers();
    try {
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const h = makeHarness({
        runnerImpl: async () => {
          entered.resolve();
          await release.promise;
          return undefined;
        },
      });
      const p = h.ctrl.start('600036', 'cn');
      await entered.promise;
      // 看门狗超时 300s;每次只推进 90s(事件间隙 < 超时),但累计 450s > 300s。
      // 评审 2026-11-08 S7-1:旧版只 3×90s = 270s < 300s —— 删掉 rearmWatchdog()
      // 用例仍全绿(rearm 路径零覆盖),此处刻意让累计时长越过超时线。
      for (let i = 0; i < 5; i++) {
        vi.advanceTimersByTime(90_000);
        h.runner.emit({ type: 'progress', message: `进度 ${i}` });
        expect(h.snap().running).toBe(true);
        expect(h.snap().error).toBeNull(); // 看门狗未误触发(无“无任何进展”中止)
      }
      release.resolve();
      await p;
      expect(h.snap().running).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  // S5-5(评审 2026-11-08):看门狗中止后真跑完的 done 仍被接受(结果不该丢),
  // 但旧实现不清 error → 同时显示「✗ 已中止」与完成态。
  it('看门狗中止后迟到的 done:撤销中止横幅并置 hasDone', async () => {
    vi.useFakeTimers();
    try {
      const entered = Promise.withResolvers<void>();
      const h = makeHarness({
        runnerImpl: async () => {
          entered.resolve();
          return new Promise<undefined>(() => {}); // 永不 settle:看门狗先超时
        },
      });
      void h.ctrl.start('600036', 'cn');
      await entered.promise;
      vi.advanceTimersByTime(300_000);
      expect(h.snap().error).toContain('无任何进展');
      expect(h.snap().running).toBe(false);

      h.runner.emit({ type: 'done', report: makeReport() }); // 中止后才到家
      expect(h.snap().error).toBeNull(); // 中止横幅已撤
      expect(h.snap().hasDone).toBe(true); // 结果与完成态一致
    } finally {
      vi.useRealTimers();
    }
  });

  it('token 合并广播:多个 delta 只发一次快照,且不落进 events', () => {
    vi.useFakeTimers();
    try {
      const h = makeHarness();
      let notifies = 0;
      h.ctrl.subscribe(() => {
        notifies += 1;
      });
      const token = (delta: string) => ({ type: 'token' as const, roleKey: 'fundamental_analysis', node: 'fundamental_analysis_expert', delta });
      h.runner.emit(token('一'));
      h.runner.emit(token('二'));
      h.runner.emit(token('三'));
      expect(notifies).toBe(0); // 尾部合并:窗口内不广播
      vi.advanceTimersByTime(120);
      expect(notifies).toBe(1); // 三次 delta → 一次快照
      expect(h.snap().partials.fundamental_analysis_expert).toBe('一二三');
      expect(h.snap().events).toHaveLength(0); // token 不入 events
    } finally {
      vi.useRealTimers();
    }
  });
});

// ─── 运行代数(P0 回归:孤儿运行不得影响新一轮)────────────────────────────
// 取消/看门狗中止只把 UI 拉回可用,底层 pipeline 仍在跑(LLM 客户端未接 abort)。
// 若不用运行代数隔离,孤儿运行迟到 settle 会执行自己的 finally —— 停掉新一轮的
// 保活与看门狗、把 running 置回 false,等于把新一轮重新打回「cached 冻结」假死。
describe('AnalysisController 运行代数(P0 回归)', () => {
  it('取消后立即重开:旧运行迟到 settle 不得停掉新一轮的保活与 running', async () => {
    const gates = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const entered = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    let call = 0;
    const h = makeHarness({
      runnerImpl: async () => {
        const i = call++;
        entered[i]?.resolve();
        await gates[i]?.promise;
        return undefined;
      },
    });

    const pA = h.ctrl.start('600036', 'cn');
    await entered[0]!.promise;
    h.ctrl.cancel();
    const stopsAfterCancel = h.keepAlive.stops;

    const pB = h.ctrl.start('000001', 'cn');
    await entered[1]!.promise;
    expect(h.snap().running).toBe(true);

    gates[0]!.resolve(); // 旧运行迟到 settle
    await pA;

    expect(h.snap().running).toBe(true); // 新一轮仍在运行(旧 finally 没把它停掉)
    expect(h.keepAlive.stops).toBe(stopsAfterCancel); // 新一轮的保活没被旧的释放

    gates[1]!.resolve();
    await pB;
    expect(h.snap().running).toBe(false);
  });

  // P1-1(评审 2026-11-09):runHandler 的闭包比的是处理器自己的 seq，新一轮 start()
  // 装上新闭包后，孤儿运行的事件会“恰好匹配” —— 必须按事件自带的 runTag 判来源。
  // 不修的后果：取消 A 后立即分析 B，A 的迟到 token 混进 B 的 partials、
  // A 的 done 会把 A 的内容当 B 归档。
  it('取消后立即重开:孤儿运行的事件(带旧 runTag)不得污染新一轮', async () => {
    const gates = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const entered = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const tags: Array<number | undefined> = [];
    let call = 0;
    const h = makeHarness({
      runnerImpl: async (_ticker, opts) => {
        const i = call++;
        tags[i] = opts?.runTag;
        entered[i]?.resolve();
        await gates[i]?.promise;
        return undefined;
      },
    });

    const pA = h.ctrl.start('600036', 'cn');
    await entered[0]!.promise;
    const tagA = tags[0];
    h.ctrl.cancel();

    const pB = h.ctrl.start('000001', 'cn');
    await entered[1]!.promise;
    const tagB = tags[1];
    expect(typeof tagA).toBe('number');
    expect(tagB).not.toBe(tagA); // 新一轮必须拿到不同标签(否则下面的用例无意义)

    // 孤儿运行 A 的迟到事件：token + done
    const orphanToken = { type: 'token' as const, roleKey: 'fundamental_analysis', node: 'fundamental_analysis_expert', delta: '旧代残余', runTag: tagA };
    const orphanDone = { type: 'done' as const, report: makeReport({ ticker: '600036' }), runTag: tagA };
    h.runner.emit(orphanToken);
    h.runner.emit(orphanDone);

    expect(h.snap().partials.fundamental_analysis_expert).toBeUndefined(); // token 没混进来
    expect(h.snap().events).toHaveLength(0); // done 没被当本轮终态
    expect(h.snap().hasDone).toBe(false);
    expect(h.snap().running).toBe(true);

    // 本轮(新 tag)的事件正常生效。断言的是**状态**,不是广播帧:reduceEvent
    // 同步写入 partials,合并广播只是通知层(它由「token 合并广播」用例用假定时器
    // 钉住)。这里原先 await 真实 200ms 等定时器落地 —— CI 负载高时假红,而且
    // 200ms 并不是被验证的契约。
    h.runner.emit({ ...orphanToken, delta: '本轮正文', runTag: tagB });
    expect(h.ctrl.snapshot().partials.fundamental_analysis_expert).toBe('本轮正文');

    gates[0]!.resolve();
    gates[1]!.resolve();
    await pA;
    await pB;
  });

  it('采集阶段取消:阶段边界中止,不再发起 runner.run(不白烧 LLM)', async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const h = makeHarness({
      overrides: {
        collect: async (ticker) => {
          entered.resolve();
          await release.promise;
          return {
            ticker,
            f10Text: '【主要财务指标】\n净资产收益率: 15.2',
            snapshot: { price: 38.8, high: 39.1, low: 38.48, open: 38.9, volume: 10000, amount: 380000 },
            name: '测试股',
            capital: null,
          };
        },
      },
    });

    const p = h.ctrl.start('600036', 'cn');
    await entered.promise;
    h.ctrl.cancel();
    release.resolve(); // 采集恢复完成,但代数已作废
    await p;

    expect(h.runner.runs).toHaveLength(0); // 没有进 runner.run
    expect(h.snap().running).toBe(false);
  });

  // §9.4 子改动 3:取消信号必须真的到达情报预查询链(它们会发外网请求、烧额度),
  // 而不是只有参数位。这里在 fetchIntel 内阻塞,断言 cancel() 当场把它撤销。
  it('情报阶段取消:传给 fetchIntel 的 signal 被 abort,本轮不进 runner.run', async () => {
    let intelSignal: AbortSignal | undefined;
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const h = makeHarness({
      overrides: {
        fetchIntel: async (_t, _m, _k, signal) => {
          intelSignal = signal;
          entered.resolve();
          await release.promise;
          return {};
        },
      },
    });
    const p = h.ctrl.start('600036', 'cn');
    await entered.promise;
    expect(intelSignal).toBeDefined();
    expect(intelSignal?.aborted).toBe(false);

    h.ctrl.cancel();
    // 预查询侧只需在「发起前 / 回包后」各查一次 signal(见 test/intel-abort.test.ts)
    expect(intelSignal?.aborted).toBe(true);

    release.resolve();
    await p;
    expect(h.runner.runs).toHaveLength(0); // 作废的一代不得再进 run
  });
});

// S2-2(评审 2026-11-08):HK 候选可能解析成另一种代码形式(请求 9988.HK → 命中
// 09988.HK)。后续读 store / 拼上下文 / 跑 runner 必须用实际落库的 ticker,
// 否则静默读到空行情、出一份空报告。
describe('AnalysisController · 采集解析出另一代码形式(S2-2)', () => {
  it('用 collect 返回的 ticker 跑 runner 并记 lastRunTicker', async () => {
    const h = makeHarness({
      overrides: {
        collect: async () => ({
          ticker: '09988.HK',
          f10Text: '',
          snapshot: null,
          name: '阿里巴巴',
          capital: null,
        }),
      },
    });
    await h.ctrl.start('0700', 'hk');
    expect(h.snap().error).toBeNull();
    expect(h.runner.runs).toHaveLength(1);
    expect(h.runner.runs[0]?.ticker).toBe('09988.HK');
    expect(h.snap().lastRunTicker).toBe('09988.HK');
  });
});

// ─── R4-12:native 冷启动 start 必须等待 storeReady + injectDeviceStore ─────────
describe('AnalysisController 启动前置(R4-12)', () => {
  it('native start 先等待 storeReady 与 injectDeviceStore 再采集', async () => {
    const order: string[] = [];
    const ready = Promise.withResolvers<void>();
    const inject = Promise.withResolvers<void>();
    const h = makeHarness({
      runnerImpl: async () => makeReport(),
      overrides: {
        storeReady: async () => {
          order.push('storeReady');
          await ready.promise;
        },
        injectDeviceStore: async () => {
          order.push('inject');
          await inject.promise;
        },
        collect: async (ticker) => {
          order.push('collect');
          return { ticker, f10Text: '', snapshot: null, name: '测试股', capital: null };
        },
      },
    });
    const p = h.ctrl.start('600036', 'cn');
    await new Promise((r) => setTimeout(r, 0));
    expect(order).toEqual(['storeReady']);
    ready.resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect(order).toEqual(['storeReady', 'inject']);
    inject.resolve();
    await p;
    expect(order).toEqual(['storeReady', 'inject', 'collect']);
  });

  it('native storeReady 失败:start 报错且不采集;重试会重新执行前置', async () => {
    let fail = true;
    let readyCalls = 0;
    let injectCalls = 0;
    const h = makeHarness({
      runnerImpl: async () => makeReport(),
      overrides: {
        storeReady: async () => {
          readyCalls += 1;
          if (fail) throw new Error('IDB 打不开');
        },
        injectDeviceStore: () => {
          injectCalls += 1;
        },
      },
    });
    await h.ctrl.start('600036', 'cn');
    expect(h.snap().error).toContain('IDB 打不开');
    expect(h.runner.runs).toHaveLength(0);
    expect(injectCalls).toBe(0);
    expect(h.snap().running).toBe(false);

    fail = false;
    await h.ctrl.start('600036', 'cn');
    expect(readyCalls).toBe(2);
    expect(injectCalls).toBe(1);
    expect(h.runner.runs).toHaveLength(1);
    expect(h.snap().error).toBeNull();
  });
});

// ─── R4-03:采集内层 catch 必须带代数/timedOut 守卫 ───────────────────────────
describe('AnalysisController 采集失败代数守卫(R4-03)', () => {
  it('取消并重开后,旧代采集失败不得覆盖新一轮的 error', async () => {
    const first = Promise.withResolvers<WebCollectResult>();
    const second = Promise.withResolvers<WebCollectResult>();
    let call = 0;
    const h = makeHarness({
      runnerImpl: async () => makeReport(),
      overrides: {
        collect: async () => (++call === 1 ? first.promise : second.promise),
      },
    });
    const pA = h.ctrl.start('600036', 'cn');
    await new Promise((r) => setTimeout(r, 0));
    h.ctrl.cancel();
    const pB = h.ctrl.start('000001', 'cn');
    await new Promise((r) => setTimeout(r, 0));
    expect(h.snap().running).toBe(true);

    first.reject(new Error('旧代采集超时'));
    await pA;
    expect(h.snap().error).toBeNull(); // 旧代失败未写进新一轮
    expect(h.snap().running).toBe(true);

    second.resolve({ ticker: '000001', f10Text: '', snapshot: null, name: '测试股', capital: null });
    await pB;
    expect(h.snap().error).toBeNull();
    expect(h.runner.runs).toHaveLength(1);
  });

  it('看门狗已中止后,采集迟到失败不得覆盖中止横幅', async () => {
    vi.useFakeTimers();
    try {
      const gate = Promise.withResolvers<WebCollectResult>();
      const h = makeHarness({
        overrides: {
          collect: async () => gate.promise,
        },
      });
      const p = h.ctrl.start('600036', 'cn');
      await vi.advanceTimersByTimeAsync(300_000);
      expect(h.snap().error).toContain('无任何进展');

      gate.reject(new Error('采集超时'));
      await p;
      expect(h.snap().error).toContain('无任何进展');
      expect(h.snap().error).not.toContain('行情采集失败');
    } finally {
      vi.useRealTimers();
    }
  });
});

// ─── R5-03:看门狗后迟到的 preflight / 外尾拒绝不得覆盖中止横幅 ──────────
describe('AnalysisController 看门狗后迟到拒绝(R5-03)', () => {
  it('看门狗中止后 preflight 迟到拒绝:保留中止横幅', async () => {
    vi.useFakeTimers();
    try {
      const gate = Promise.withResolvers<void>();
      const h = makeHarness({
        overrides: {
          storeReady: () => gate.promise,
        },
      });
      const p = h.ctrl.start('600036', 'cn');
      await vi.advanceTimersByTimeAsync(300_000);
      expect(h.snap().error).toContain('无任何进展');

      gate.reject(new Error('storeReady 迟到失败'));
      await p;
      expect(h.snap().error).toContain('无任何进展');
      expect(h.snap().error).not.toContain('启动失败');
    } finally {
      vi.useRealTimers();
    }
  });

  it('看门狗中止后 fetchIntel 迟到拒绝:保留中止横幅', async () => {
    vi.useFakeTimers();
    try {
      const gate = Promise.withResolvers<Record<string, never>>();
      const h = makeHarness({
        overrides: {
          fetchIntel: () => gate.promise,
        },
      });
      const p = h.ctrl.start('600036', 'cn');
      await vi.advanceTimersByTimeAsync(300_000);
      expect(h.snap().error).toContain('无任何进展');

      gate.reject(new Error('情报查询迟到失败'));
      await p;
      expect(h.snap().error).toContain('无任何进展');
      expect(h.snap().error).not.toContain('情报查询迟到失败');
    } finally {
      vi.useRealTimers();
    }
  });
});

// ─── R5-05:web/桌面渲染层也必须 await storeReady ─────────────────────────────
describe('AnalysisController web 启动前置(R5-05)', () => {
  it('platform=web 冷启动点击:storeReady 未 resolve 前不得 collect', async () => {
    const gate = Promise.withResolvers<void>();
    let collectCalled = false;
    const h = makeHarness({
      overrides: {
        platform: 'web',
        storeReady: () => gate.promise,
        collect: async (ticker) => {
          collectCalled = true;
          return {
            ticker,
            f10Text: '',
            snapshot: null,
            name: '测试股',
            capital: null,
          };
        },
      },
    });
    const p = h.ctrl.start('600036', 'cn');
    await new Promise((r) => setTimeout(r, 0));
    expect(collectCalled).toBe(false); // 旧实现 platform==='web' 直接跳过 ensureStoreReady

    gate.resolve();
    await p;
    expect(collectCalled).toBe(true);
  });
});

// ─── S5:看门狗中止后迟到的降级 done 不得清掉中止横幅 ─────────────────────────
describe('AnalysisController 迟到降级 done(S5)', () => {
  it('看门狗中止后迟到的 degraded done:保留中止横幅,不置 hasDone/lastRun', async () => {
    vi.useFakeTimers();
    try {
      const entered = Promise.withResolvers<void>();
      const h = makeHarness({
        runnerImpl: async () => {
          entered.resolve();
          return new Promise<undefined>(() => {}); // 永不 settle:看门狗先超时
        },
      });
      void h.ctrl.start('600036', 'cn');
      await entered.promise;
      vi.advanceTimersByTime(300_000);
      expect(h.snap().error).toContain('无任何进展');

      h.runner.emit({ type: 'done', report: makeReport({ degraded: true }) });
      expect(h.snap().error).toContain('无任何进展'); // 中止横幅保留
      expect(h.snap().hasDone).toBe(false);
      expect(h.snap().lastRunAt).toBeNull();
      expect(h.store.getMeta(LAST_RUN_KEY)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

// ─── L6-7:dispose 释放 runner 订阅 ───────────────────────────────────────────
describe('AnalysisController.dispose(L6-7)', () => {
  it('销毁后退订 runner:迟到事件不再写入控制器', () => {
    const h = makeHarness();
    expect(h.runner.listenerCount()).toBe(1);
    h.ctrl.dispose();
    expect(h.runner.listenerCount()).toBe(0);

    h.runner.emit({ type: 'progress', message: '销毁后事件' });
    expect(h.ctrl.snapshot().events).toEqual([]);
  });

  it('幂等:重复 dispose 不抛错', () => {
    const h = makeHarness();
    h.ctrl.dispose();
    expect(() => h.ctrl.dispose()).not.toThrow();
    expect(h.runner.listenerCount()).toBe(0);
  });

  it('R5-04:在飞运行 dispose → 成代作废、running 复位、停保活并中止 runner', async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const h = makeHarness({
      runnerImpl: async () => {
        entered.resolve();
        await release.promise;
        return undefined;
      },
    });
    const p = h.ctrl.start('600036', 'cn');
    await entered.promise;
    expect(h.snap().running).toBe(true);

    h.ctrl.dispose();
    expect(h.snap().running).toBe(false);
    expect(h.keepAlive.stops).toBeGreaterThanOrEqual(1);
    expect(h.runner.abortCalls()).toBeGreaterThanOrEqual(1);

    release.resolve();
    await p;
    expect(h.snap().running).toBe(false);
  });
});
