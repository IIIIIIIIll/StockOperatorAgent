import { describe, expect, it } from 'vitest';
import { AIMessage } from '@langchain/core/messages';
import { BillionsInformationAnalyst, BullishTrader, FundamentalAnalysisExpert, InvestmentManager, type CompleteOptions } from '../src/agents.ts';
import { fundamental_analysis_expert_message } from '../src/prompt.ts';
import { BillionsApiError, BillionsClient, type SearchOptions } from '../src/billionsClient.ts';
import type { SearchResult } from '../src/webSearch.ts';
import { fromEnv, setCapabilitySwitches } from '../src/switches.ts';
import { prefetchMaterials } from '../src/prefetch.ts';
import type { ProgressUpdater } from '../src/progress.ts';
import { isAbortError } from '../src/timeout.ts';

// env DISABLED 键修改后同步配置面(消费点惰性读 getCapabilitySwitches,未注入
// 时从 env 反推——与旧 envDisabledBool 语义等价)。
function syncSwitches(): void {
  setCapabilitySwitches(fromEnv());
}

/** 运行期上下文:2026-11-28(FR5×DP8)起角色不再读时钟,日期由编排层递入。 */
const RT = { today: '2026-08-07' };

function stubLlm() {
  const fn = async () => new AIMessage({ content: 'ok' });
  (fn as unknown as { invoke: unknown }).invoke = fn;
  return fn as unknown as { invoke(): Promise<AIMessage>; bindTools?: (t: unknown[]) => unknown };
}

// 捕获式 spy 分析师：覆写 completeExpert 记录查询文本（house style 无 mock
// 框架——覆写点即注入点；LLM 链/模板格式化由 committee 全量运行用例覆盖）
class CapturingAnalyst extends BillionsInformationAnalyst {
  captured: string | null = null;
  async completeExpert(
    queryText: string,
    stateKey: string,
    _opts: CompleteOptions,
  ): Promise<Record<string, unknown>> {
    this.captured = queryText;
    return { messages: [], [stateKey]: 'INFO_REPORT' };
  }
}

// 运行分析师节点（注入 fake searcher + env save/restore——离线零网络契约）：
// WEB_SEARCH_DISABLED 未显式给出 → 删除（web 默认开），防开发者本机残留；
// BILLIONS_DISABLED 未显式给出 → '1'（亿信预抓关，web 回退语义基线不变），
// 显式 undefined 开启亿信路径；BILLIONS_API_KEY 默认删除（懒加载真 client
// 时主闸确定性关）。
async function runAnalyst(
  searcher: (q: string) => Promise<SearchResult[]>,
  env: Record<string, string | undefined>,
  client?: BillionsClient,
  config: unknown = {},
): Promise<{ query: string; calls: string[]; progress: string[] }> {
  const saved: Record<string, string | undefined> = {};
  const keys = ['WEB_SEARCH_DISABLED', 'BILLIONS_DISABLED', 'BILLIONS_API_KEY', ...Object.keys(env)]; // 重复 key 幂等,restore 以对象去重
  for (const k of keys) {
    saved[k] = process.env[k];
    let v: string | undefined = env[k];
    if (!(k in env) && k === 'BILLIONS_DISABLED') v = '1';
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  syncSwitches(); // env 修改后配置面反推同步
  try {
    const calls: string[] = [];
    const progress: string[] = [];
    const fake = async (q: string) => {
      calls.push(q);
      return searcher(q);
    };
    const updater = {
      info: (m: string) => { progress.push(m); },
      pushReport: () => {},
    } as unknown as ProgressUpdater;
    // 2026-11-28(FR4×DP5):角色不再自己抓取 —— 编排层起 promise、角色只 await。
    // 测试照生产接线做:先 prefetchMaterials,再把同一个 promise 交给分析师。
    const materials = prefetchMaterials('600036', {
      searcher: fake,
      client,
      signal: (config as { signal?: AbortSignal } | undefined)?.signal,
    });
    const analyst = new CapturingAnalyst(stubLlm() as never, { ...RT, ...(config as object) }, updater, materials);
    await analyst.information_analyst({ target_stock_ticker: '600036', stock_information: 'dummy info' });
    return { query: analyst.captured ?? '', calls, progress };
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

/** 亿信 fake client（house style 无 mock 框架）：记录调用 + hasApiKey 主闸
 *  通过；缺省 handler 返回空 result（无有效条目）。 */
function makeFakeBillionsClient(handlers: {
  search?: (query: string, opts?: SearchOptions) => Promise<Record<string, unknown>>;
  twitterSearch?: (query: string, opts?: SearchOptions) => Promise<Record<string, unknown>>;
}): {
  client: BillionsClient;
  calls: Array<{ method: 'search' | 'twitterSearch'; query: string; opts?: SearchOptions }>;
} {
  const calls: Array<{ method: 'search' | 'twitterSearch'; query: string; opts?: SearchOptions }> = [];
  const client = {
    hasApiKey: true,
    search: async (query: string, opts?: SearchOptions) => {
      calls.push({ method: 'search', query, opts });
      if (handlers.search) return handlers.search(query, opts);
      return { result: [] };
    },
    twitterSearch: async (query: string, opts?: SearchOptions) => {
      calls.push({ method: 'twitterSearch', query, opts });
      if (handlers.twitterSearch) return handlers.twitterSearch(query, opts);
      return { result: [] };
    },
  } as unknown as BillionsClient;
  return { client, calls };
}

describe('BillionsInformationAnalyst 联网预抓回退（R4,离线注入）', () => {
  it('注入 fake searcher → 查询含【联网搜索结果】素材节;固定 1 次 {ticker} 最新新闻', async () => {
    const { query, calls } = await runAnalyst(
      async () => [{ title: '招商银行最新动态', link: 'https://example.com/news', snippet: '净利润增长 10%' }],
      {},
    );
    expect(calls).toEqual(['600036 最新新闻']); // 固定 1 次,web 模板
    expect(query).toContain('【联网搜索结果】');
    expect(query).toContain('标题：招商银行最新动态');
    expect(query).toContain('链接：https://example.com/news');
  });

  it('searcher throw → 固定回退文本逐字保留(不 raise)', async () => {
    const { query, calls } = await runAnalyst(
      async () => { throw new Error('ddgs 反爬拦截'); },
      {},
    );
    expect(calls).toEqual(['600036 最新新闻']); // 尝试过但失败 → 降级
    expect(query).toContain('（本次运行未检索到任何信息面素材：所有来源均不可用或未启用）');
  });

  it('WEB_SEARCH_DISABLED=1 → 不调用 searcher,直接用固定回退文本', async () => {
    const { query, calls } = await runAnalyst(
      async () => [{ title: 'x', link: 'y', snippet: 'z' }],
      { WEB_SEARCH_DISABLED: '1' },
    );
    expect(calls).toEqual([]); // web 关不触网
    expect(query).toContain('（本次运行未检索到任何信息面素材：所有来源均不可用或未启用）');
  });
});

describe('BillionsInformationAnalyst 亿信预抓（R1/R2,离线注入 fake client）', () => {
  it('SEARCH+TWITTER 开 → 三源 + twitter 顺序预抓;真实素材分节进 context;web 不触发', async () => {
    const { client, calls: clientCalls } = makeFakeBillionsClient({
      search: async (_query, opts) => ({
        result: [{ content: [{ title: `结果-${opts?.source}`, link: `https://e.example/${opts?.source}`, snippet: '摘要', date: '2026-08-01' }] }],
      }),
      twitterSearch: async () => ({
        result: [{ content: [{ title: '@trader: 讨论', link: 'https://x.com/trader/1', snippet: '市场情绪转暖', date: '2026-08-02', extra: { username: 'trader', view_count: 128 } }] }],
      }),
    });
    const { query, calls: webCalls } = await runAnalyst(
      async () => [{ title: 'x', link: 'y', snippet: 'z' }],
      { BILLIONS_DISABLED: undefined, WEB_SEARCH_DISABLED: '1' },
      client,
    );
    // 固定查询词 + 顺序（四源 → twitter）
    expect(clientCalls.map((c) => [c.method, c.query])).toEqual([
      ['search', '600036 公告'],
      ['search', '600036 券商研报'],
      ['search', '600036 最新新闻'],
      ['search', '600036 传闻'],
      ['twitterSearch', '600036 最新市场讨论'],
    ]);
    // 搜索参数：逐源 source + fast + count 10 + time_range；twitter 无 time_range
    expect(clientCalls[0].opts).toMatchObject({ source: 'announcement', searchMode: 'fast', count: 10, timeRange: 'past 3 months' });
    expect(clientCalls[2].opts).toMatchObject({ source: 'web' });
    expect(clientCalls[3].opts).toMatchObject({ source: 'rumour', searchMode: 'fast', count: 10, timeRange: 'past 3 months' });
    expect(clientCalls[4].opts).toEqual({ searchMode: 'fast', count: 10 });
    // 亿信有真实素材 → 不触发 web 回退
    expect(webCalls).toEqual([]);
    // 分节标记 + 条目 Markdown 进 context
    expect(query).toContain('【公告检索结果】');
    expect(query).toContain('【研报检索结果】');
    expect(query).toContain('【新闻检索结果】');
    expect(query).toContain('【传闻检索结果】');
    expect(query).toContain('【推特检索结果】');
    expect(query).toContain('[结果-announcement](https://e.example/announcement)');
    expect(query).toContain('@trader — 128 次浏览 — 2026-08-02 — 市场情绪转暖 [https://x.com/trader/1]');
    expect(query).toContain('检索到的信息面素材');
  });

  it('SEARCH 关 → 亿信零请求（twitter 预抓现跟随 SEARCH），仅联网回退', async () => {
    // 13-12：TWITTER 能力闸已删，twitter 预抓跟随 SEARCH（它不再有独立开关）。
    const { client, calls: clientCalls } = makeFakeBillionsClient({
      twitterSearch: async () => ({ result: [{ content: [{ title: '@u: 推文', snippet: '正文', extra: { username: 'u' } }] }] }),
    });
    const { query, calls: webCalls } = await runAnalyst(
      async () => [{ title: 'x', link: 'y', snippet: 'z' }],
      { BILLIONS_DISABLED: undefined, BILLIONS_SEARCH_DISABLED: '1' },
      client,
    );
    expect(clientCalls).toEqual([]);
    expect(webCalls).toHaveLength(1); // 亿信全关 → 联网回退补上
    expect(query).toContain('【联网搜索结果】');
    expect(query).not.toContain('【推特检索结果】');
  });

  it('亿信全失败 + web 关 → 失败注明分节进 context（不 raise）', async () => {
    const { client, calls: clientCalls } = makeFakeBillionsClient({
      search: async () => { throw new BillionsApiError('亿信 API 错误：HTTP 500（SERVER_ERROR）', 'SERVER_ERROR', 500); },
      twitterSearch: async () => { throw new BillionsApiError('亿信 API 业务失败：success=false', 'success=false', 200); },
    });
    const { query, calls: webCalls } = await runAnalyst(
      async () => { throw new Error('不应调用 web'); },
      { BILLIONS_DISABLED: undefined, WEB_SEARCH_DISABLED: '1' },
      client,
    );
    // 5 = 预抓 4 源（公告/研报/新闻/传闻）+ twitter；12-13 新增 rumour 那一次
    expect(clientCalls).toHaveLength(5);
    expect(webCalls).toEqual([]);
    expect(query).toContain('【公告检索失败】亿信 API 错误：HTTP 500（SERVER_ERROR）');
    expect(query).toContain('【传闻检索失败】');
    expect(query).toContain('【推特检索失败】亿信 API 业务失败：success=false');
    expect(query).toContain('检索到的信息面素材');
  });

  it('亿信无素材 + web 回退成功 → 联网搜索结果节（亿信优先、web 兜底）', async () => {
    const { client } = makeFakeBillionsClient({
      search: async () => { throw new BillionsApiError('亿信 API 请求失败：fetch failed'); },
    });
    const { query, calls } = await runAnalyst(
      async () => [{ title: '招商银行最新动态', link: 'https://example.com/news', snippet: '净利润增长 10%' }],
      { BILLIONS_DISABLED: undefined },
      client,
    );
    expect(calls).toEqual(['600036 最新新闻']); // web 兜底固定 1 次
    expect(query).toContain('【联网搜索结果】');
    expect(query).toContain('标题：招商银行最新动态');
  });

  it('亿信失败 + web 回退也失败（双失败）→ 固定回退文本逐字保留', async () => {
    const { client } = makeFakeBillionsClient({
      search: async () => { throw new BillionsApiError('亿信 API 请求失败：fetch failed'); },
    });
    const { query, calls } = await runAnalyst(
      async () => { throw new Error('ddgs 反爬拦截'); },
      { BILLIONS_DISABLED: undefined },
      client,
    );
    expect(calls).toEqual(['600036 最新新闻']);
    expect(query).toContain('（本次运行未检索到任何信息面素材：所有来源均不可用或未启用）');
  });

  it('门控开但无 API key → 亿信路径静默关闭（零请求）,web 兜底（主闸对齐 Python）', async () => {
    const { query, calls } = await runAnalyst(
      async () => [{ title: 't', link: 'l', snippet: 's' }],
      { BILLIONS_DISABLED: undefined }, // 门控开;但懒加载真 client 无 key
    );
    expect(calls).toEqual(['600036 最新新闻']);
    expect(query).toContain('【联网搜索结果】');
    expect(query).not.toContain('检索失败');
  });

  it('亿信检索成功但无有效条目 → 无返回结果注明（不算真实素材）', async () => {
    const { client } = makeFakeBillionsClient({
      search: async () => ({ result: [{ content: [] }] }),
      twitterSearch: async () => ({ result: [] }),
    });
    const { query, calls } = await runAnalyst(
      async () => [{ title: 'web 兜底', link: 'https://w', snippet: 's' }],
      { BILLIONS_DISABLED: undefined },
      client,
    );
    expect(calls).toEqual(['600036 最新新闻']); // 注明不算真实素材 → web 兜底
    expect(query).toContain('【公告无返回结果】');
    expect(query).toContain('【推特无返回结果】');
    expect(query).toContain('【联网搜索结果】');
  });
});

describe('bind_tools fallback (AC5)', () => {
  it('llm without bindTools → no binding, construction does not throw', () => {
    const llm = stubLlm() as unknown as { invoke(): Promise<AIMessage> }; // 无 bindTools
    const agent = new BullishTrader(llm as never, RT);
    expect(agent).toBeTruthy();
  });

  it('bindTools throws (NotImplementedError-style) → fallback to direct call', async () => {
    const llm = stubLlm();
    llm.bindTools = () => { throw new Error('bindTools not supported'); };
    const agent = new BullishTrader(llm as never, RT, null, [{ name: 'web_search', invoke: () => 'r' }]);
    expect(agent).toBeTruthy();
  });

  it('bindTools works → tools bound for tool roles', () => {
    let bound: unknown = null;
    const llm = stubLlm();
    llm.bindTools = (tools) => { bound = tools; return llm; };
    const tools = [{ name: 'web_search', invoke: () => 'r' }];
    const agent = new BullishTrader(llm as never, RT, null, tools);
    expect(agent).toBeTruthy();
    expect(bound).toBe(tools);
  });

  it('expert ignores tools (no bindTools path)', () => {
    const llm = stubLlm();
    const agent = new BullishTrader(llm as never, RT, null, []);
    expect(agent).toBeTruthy();
  });
});

describe('completeExpert 流式状态发射 (D6)', () => {
  it('running 于调用前、delta 单次全量、done 于 pushReport 后(事件按序)', async () => {
    const events: Array<{ kind: string; node?: string; status?: string; delta?: string; key?: string }> = [];
    const updater = {
      info: () => {},
      pushReport: (key: string, content: string) => events.push({ kind: 'report', key, delta: content }),
      pushDelta: (node: string, delta: string) => events.push({ kind: 'delta', node, delta }),
      pushStatus: (node: string, status: string) => events.push({ kind: 'status', node, status }),
    };
    const agent = new FundamentalAnalysisExpert(stubLlm() as never, RT, updater);
    await agent.completeExpert('q', 'fundamental_analysis', {
      startMsg: 's', doneMsg: 'd', logLabel: 'l', nodeName: 'fundamental_analysis_expert',
    });
    const seq = events.map((e) => [e.kind, e.node ?? e.key ?? '', e.status ?? '', e.delta ?? ''].filter(Boolean).join(':'));
    expect(seq).toEqual([
      'status:fundamental_analysis_expert:running',
      'delta:fundamental_analysis_expert:ok', // stub 单 chunk → 单次全量 delta
      'report:fundamental_analysis:ok',
      'status:fundamental_analysis_expert:done',
    ]);
  });

  it('spy updater 抛错 → 流式状态降级 no-op(图不中断)', async () => {
    const throwing = {
      info: () => { throw new Error('boom'); },
      pushReport: () => { throw new Error('boom'); },
      pushDelta: () => { throw new Error('boom'); },
      pushStatus: () => { throw new Error('boom'); },
    };
    // 构造即传入抛错 updater:safePush*/pushReport 全部降级,报告仍产出
    const agent = new FundamentalAnalysisExpert(stubLlm() as never, RT, throwing);
    const out = await agent.completeExpert('q', 'fundamental_analysis', {
      startMsg: 's', doneMsg: 'd', logLabel: 'l', nodeName: 'fundamental_analysis_expert',
    });
    expect(out.fundamental_analysis).toBe('ok'); // 报告仍产出
  });
});

// ─── S4:AgentNode market 提示词（market_rules/market_cycle/current_date 市场化）─

/** 捕获 LLM 实际收到的 system 消息全文（prompt.pipe 后经 completeExpert 送达）。 */
async function captureSystemText(
  makeAgent: (llm: { invoke(payload: unknown): Promise<AIMessage> }) => unknown,
): Promise<string> {
  let captured = '';
  const fn = async (payload: unknown) => {
    const list = Array.isArray(payload)
      ? (payload as Array<{ _getType?: () => string; content?: unknown }>)
      : (((payload as { messages?: Array<{ _getType?: () => string; content?: unknown }> }).messages) ?? []);
    const sys = list.find((m) => m._getType?.() === 'system');
    captured = typeof sys?.content === 'string' ? sys.content : '';
    return new AIMessage({ content: 'ok' });
  };
  (fn as unknown as { invoke: unknown }).invoke = fn;
  const agent = makeAgent(fn as never) as { completeExpert(q: string, k: string, o: CompleteOptions): Promise<Record<string, unknown>> };
  await agent.completeExpert('q', 'fundamental_analysis', {
    startMsg: 's', doneMsg: 'd', logLabel: 'l', nodeName: 'n',
  });
  return captured;
}

// 2026-11-28(FR5×DP8):这三条从「从真实时钟重算一遍」改成「注入的日期原样落地」。
// 它们不再证明「prompt 用的是市场本地日」—— 那个路由证明搬到了
// test/analysis-controller.test.ts 的 hk/us 兄弟用例(它断言同一瞬间两个市场不同日)。
// 这里只钉剩下的那一半:注入什么就渲染什么,且没有占位残留。
describe('AgentNode market 提示词（S4）', () => {
  it('cn 缺省:壳 + 角色消息 + 注入日期,零占位残留', async () => {
    const text = await captureSystemText((llm) => new FundamentalAnalysisExpert(llm as never, RT));
    expect(text).toBe(
      `必须使用提供的真实数据进行分析，不允许编造任何数据！${fundamental_analysis_expert_message}当前日期：${RT.today}。`,
    );
    expect(text).not.toContain('{market_rules}');
    expect(text).not.toContain('{market_cycle}');
  });

  it('hk:market_rules 注入,日期原样落地', async () => {
    const text = await captureSystemText((llm) => new FundamentalAnalysisExpert(llm as never, RT, null, 'hk'));
    expect(text).toContain('本次分析对象为港股。注意：港股实行 T+2 交收、无日涨跌幅限制、交易时段 9:30-12:00/13:00-16:00（半日市 12:00 收市）；财报以半年报+年报为主（部分公司自愿披露季报）；报价货币为港币。');
    expect(text).toContain(`当前日期：${RT.today}。`);
    expect(text).not.toContain('{market_rules}');
  });

  it('us:market_rules 注入', async () => {
    const text = await captureSystemText((llm) => new FundamentalAnalysisExpert(llm as never, RT, null, 'us'));
    expect(text).toContain('本次分析对象为美股。注意：美股实行 T+1 交收、无日涨跌幅限制；存在盘前盘后交易；财报为季度制；报价货币为美元；注意拆股/合股与 ADR 对价格序列的影响。');
    expect(text).toContain(`当前日期：${RT.today}。`);
  });

  it('经理 cn:market_cycle 替换为逐字节原文;hk/us 各自文案', async () => {
    const cn = await captureSystemText((llm) => new InvestmentManager(llm as never, RT));
    expect(cn).toContain('- 考虑中国市场的特殊周期性');
    expect(cn).not.toContain('{market_cycle}');
    const hk = await captureSystemText((llm) => new InvestmentManager(llm as never, RT, null, [], 'hk'));
    expect(hk).toContain('- 考虑港股市场的特殊周期性（T+2 交收、无涨跌停限制、港币计价）');
    const us = await captureSystemText((llm) => new InvestmentManager(llm as never, RT, null, [], 'us'));
    expect(us).toContain('- 考虑美股市场的特殊周期性（T+1 交收、无涨跌停限制、美元计价、盘前盘后交易与财报季效应）');
  });

  it('财务口径提示按市场替换:cn 原文字面不变,hk/us 换为单期口径', async () => {
    const cn = await captureSystemText((llm) => new FundamentalAnalysisExpert(llm as never, RT, null));
    expect(cn).toContain('- 注意财务信息中是当年的累加后数据，需要对应调整');
    const hk = await captureSystemText((llm) => new FundamentalAnalysisExpert(llm as never, RT, null, 'hk'));
    expect(hk).not.toContain('注意财务信息中是当年的累加后数据');
    expect(hk).toContain('本数据集港股财务为单期口径');
    const us = await captureSystemText((llm) => new FundamentalAnalysisExpert(llm as never, RT, null, 'us'));
    expect(us).not.toContain('注意财务信息中是当年的累加后数据');
    expect(us).toContain('本数据集美股财务为单季口径');
  });
});

// ─── 预抓的两条可验证边界(2026-11-28,FR4×DP5 重构前置) ──────────────────────
// `_prefetch` 有 4 个并发外网请求 + 逐段取消检查 + 一句进度串,但这三件事此前
// 都没有断言:取消只在注释里被声称、进度串只被发出未被读取。把预抓搬出 agent
// (FR4×DP5)之前先把边界钉住,否则那次重构没有回退信号。
describe('预抓的取消 / 进度边界(FR4×DP5 前置)', () => {
  it('已取消 → 直接抛 AbortError,一个请求都不发', async () => {
    const { client, calls } = makeFakeBillionsClient({
      search: async () => ({ result: [{ content: [{ title: 't', link: 'https://e.example/1', snippet: 's' }] }] }),
    });
    const ac = new AbortController();
    ac.abort();
    let err: unknown;
    try {
      await runAnalyst(async () => [], { BILLIONS_DISABLED: undefined }, client, { signal: ac.signal });
    } catch (e) {
      err = e;
    }
    expect(isAbortError(err), `预期 AbortError,实际:${String(err)}`).toBe(true);
    expect(calls, '取消后不得发起任何亿信请求').toEqual([]);
  });

  it('进度串在最长静默段之前发出(否则用户只看到空转)', async () => {
    const { progress } = await runAnalyst(async () => [], { WEB_SEARCH_DISABLED: '1' });
    expect(progress[0]).toBe('开始信息面素材检索。。。');
  });

  it('未取消时信号不影响预抓(只有已取消才短路)', async () => {
    const ac = new AbortController();
    const { query, calls } = await runAnalyst(
      async () => [{ title: 'x', link: 'y', snippet: 'z' }],
      {},
      undefined,
      { signal: ac.signal },
    );
    expect(calls.length).toBeGreaterThan(0);
    expect(query).toContain('【联网搜索结果】');
  });
});
