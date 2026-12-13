// 事件桥 runner 绑定 —— App 与业务层(ts/src)的唯一接线点
// 数据:web 走 server /tdx-collect 代理(collectForWeb);真机留注入点(走 RN TCP)。
// LLM:三键齐(设置面板)→ 真 LLM;缺 → 演示 stub(图全链跑通)。
import { IdbStore } from '../../src/store-idb.ts';
import { FileStore } from '../../src/store-file.ts';
import type { StoreLike } from '../../src/store.ts';
import { createPipelineRunner, type PipelineEvent, type FinalReport } from '../../src/events.ts';
import { createLlm, type LlmConfig } from '../../src/llm.ts';
import { applyCollectedToStore, collectViaProxy, type WebCollectResult } from '../../src/webCollect.ts';
import { collectYahooViaProxy } from '../../src/yahoo/webYahooCollect.ts';
import { setYahooStore } from '../../src/yahoo/applyYahooCollectedToStore.ts';
import { resolveSkipGates } from '../../src/collector.ts';
import type { Market } from '../../src/market.ts';
import { warn } from '../../src/log.ts';
import { capabilities } from './capabilities.ts';
import { getMarketIntel, makeProxyMcpFetch } from '../../src/mcp.ts';
import { fetchGoogleNews, makeProxyNewsFetch, newsIntelText, newsQueryFor } from '../../src/news/googleNews.ts';
import { BillionsApiError, BillionsClient, makeProxyBillionsFetch } from '../../src/billionsClient.ts';
import { envValue } from '../../src/env.ts';
import { billionsEnabled } from '../../src/switches.ts';
import { makeBillionsTools } from '../../src/billionsTools.ts';
import { DEMO_F10_KEY, demoDataKey, f10Key } from '../../src/metaKeys.ts';
import { ddgRegionForMarket, makeWebSearchTool, webSearchEnabled } from '../../src/webSearch.ts';
import type { ToolLike } from '../../src/toolLoop.ts';
import { AIMessage } from '@langchain/core/messages';
// with { type: 'json' }:标准 JSON 导入属性(vite/metro/babel 均支持;缺省时
// 裸 node --experimental-transform-types 加载本模块(desktop-probe)会报
// ERR_IMPORT_ATTRIBUTE_MISSING)
import demo from '../data/demo.json' with { type: 'json' };
import type { CapsState } from './settings.ts';
import { DesktopStore, getBridge } from './desktopBridge.ts';
import { emptyResultPhrase, queryFailurePhrase } from '../../src/degradation.ts';

// 平台选择:web 走 IndexedDB;RN 走 expo-file-system 文件后端;Node 桌面壳
// 经 setStore 注入(见 src/store-node.ts)。判定统一走 detectPlatform(log.ts
// 单面探针,web→rn→node,跨子契约 4)。
export let store: StoreLike = capabilities().storageBackend === 'idb' ? new IdbStore() : new FileStore();

/** Node 桌面壳注入(Node 侧创建含 node fs 适配器的 FileStore 或 SQLite Store)。
 *  ESM live binding:export let 使已 import 方(useAnalysis/DataScreen)同步看到新值。 */
export function setStore(s: StoreLike): void {
  store = s;
  // Yahoo 采集链入库面与 runner 同一 store 实例:晚注入(setStore)时同步重绑,
  // 否则仅模块加载期的绑定会把 hk/us 采集写进被丢弃的初始实例(见文件底
  // setYahooStore(store) 模块级初始绑定)。
  setYahooStore(s);
}

// 桌面壳桥注入:renderer 内 window.__soaDesktop 存在时,用 DesktopStore
// (镜像 + 写穿队列)替换默认后端。live binding:消费方零改动。web/RN 无桥
// → 探针 false,惰性零行为变化。
if (capabilities().isDesktop) {
  const b = getBridge();
  if (b) setStore(new DesktopStore(b));
}
// Yahoo 采集链入库面与 runner 同一 store 实例(collectYahooViaProxy/
// collectYahooForDevice 签名固定,store 经注入面;对齐 setDeviceStore 先例)
setYahooStore(store);

/** 持久化后端就绪(IndexedDB 打开 + 内存 hydrate / 文件读回)。App 启动链先 await 再加载。
 *  `ready()` 自 2026-11-26 起是 StoreLike 必选成员 —— 旧实现靠本文件内的
 *  `PersistentStore` 局部类型 + `as` 投射才摸得到它,那种写法让实现在接口之外
 *  偷偷不必提供该成员(§9.1)。 */
export function storeReady(): Promise<void> {
  return store.ready();
}

// 演示数据载入(demo.ticker:250 根日K + 指标 + F10;仅预览/未起 server 时的占位视图)
// 仅空库(getStock/getDatas 全空)时载入——有跨会话持久化数据则跳过
/** 演示数据载入;返回是否真正写入(空库才载入,已有持久化数据 → false)。 */
export function loadDemoData(): boolean {
  if (store.getStock(demo.ticker) !== null || store.getDatas(demo.ticker).length > 0) return false;
  // 顺序有意:addDatas 会把戳重写成末根日期(dailyBars 合并契约),所以先写数据、
  // 再落一个 lastDataUpdate=null 的股票行 —— 见下方注释(§8 登记项 6)。
  store.addDatas(demo.ticker, demo.bars as never);
  store.putStock({
    ticker: demo.ticker,
    name: demo.name,
    overview: null,
    overviewLastUpdate: null,
    // 故意**不**写 lastDataUpdate(§8 登记项 6):它是 dailyFresh 的唯一依据,
    // demo 末根日期一旦与真实交易日相同,freshness 门就会判「今日已采」并跳过
    // 真实采集 —— 用户看到的是演示价却以为是行情。
    // 双保险:resolveSkipGates 还会直接看 demo-data: 标记。
    lastDataUpdate: null,
  });
  store.setMeta(DEMO_F10_KEY, demo.f10_text);
  // 标记「这些行不是采集结果」(同 ticker 真采集时由 replaceBars 清)
  store.setMeta(demoDataKey(demo.ticker), '1');
  return true;
}

export const runner = createPipelineRunner(store);

// 浏览器全局(ts/ 为 node-only lib 无 DOM 类型;运行时守卫统一走
// detectPlatform 单面探针,见 collectForWeb 内 origin 计算)。
declare const location: { origin?: string } | undefined;

/** 采集跳过选项:缺省(undefined)按 store 现有数据自动判定(resolveSkipGates);
 *  显式布尔值覆盖自动判定(测试/调试用)。向后兼容——旧调用无第二参,恒全量判定。
 *  market(S3):缺省 'cn' 逐字节不变;hk/us 走 Yahoo 代理链(/yahoo-collect)。 */
export interface CollectForWebOpts {
  skipDaily?: boolean;
  skipF10?: boolean;
  market?: Market;
}

/** web 采集(server 代理)→ 写 InMemoryStore;返回本次采集结果
 *  (f10Text/snapshot/name 供 runner.run opts)。失败抛错 → 调用方中止分析。
 *  market 分派:cn → /tdx-collect 代理(collectViaProxy + applyCollectedToStore);
 *  hk/us → /yahoo-collect 代理(collectYahooViaProxy,内部 apply)。
 *  C8 freshness 接线:依据 store 现有数据(stock.lastDataUpdate /
 *  performance_reports 最新 report_date)判定同日跳过日K、同季跳过 F10,
 *  跳过源不拉网络、沿用既有数据(不置空);部分 fresh 不整体短路。
 *  同季跳过 F10 时用上次入库的缓存文本(f10:ticker meta)顶替,盈利能力块不降级占位。 */
export async function collectForWeb(ticker: string, opts?: CollectForWebOpts): Promise<WebCollectResult> {
  // skip 判定共用 resolveSkipGates(store 现状自动判定,opts 显式布尔覆盖;
  // market 影响"今天"时区与 F10 门——hk/us 恒 skipF10=false,见 src/collector.ts)
  const market = opts?.market ?? 'cn';
  const { skipDaily, skipF10 } = resolveSkipGates(store, ticker, opts, market);
  // 港美股:Yahoo 代理链(候选试探/合成/入库在 server 侧 + collectYahooViaProxy)
  if (market !== 'cn') {
    // web 端 location 全局(ts/ 为 node-only lib 无 DOM 类型);origin 是数据
    // 读取而非平台选择——与下方 CN 路径同一守卫语义。
    const origin = location?.origin ?? '';
    return collectYahooViaProxy(ticker, origin, { skipDaily, skipF10 });
  }
  // web 端 location 全局(ts/ 为 node-only lib 无 DOM 类型)。origin 是数据
  // 读取而非平台选择:任何存在 location 的环境(web/测试 stub)取其 origin,
  // 不存在(Node/RN)→ '' 相对 URL——等价旧 typeof location 守卫。本函数仅
  // web 路径调用(App 已按 Platform.OS 门控),守卫仅为非 web 误调兜底。
  const origin = location?.origin ?? '';
  const payload = await collectViaProxy(ticker, origin, { skipDaily, skipF10 });
  // 同季跳过 F10:代理未拉文本 → 缓存文本顶替(applyCollectedToStore 幂等重写)
  if (skipF10 && !payload.f10Text) {
    payload.f10Text = store.getMeta(f10Key(ticker)) ?? '';
  }
  return applyCollectedToStore(store, payload);
}

// ─── 演示 stub LLM(无三键时;按 system 消息路由角色) ─────────────────────

function demoLlm(): unknown {
  const fn = async (payload: unknown) => {
    const list = Array.isArray(payload)
      ? (payload as Array<{ _getType?: () => string; content?: unknown }>)
      : (((payload as { messages?: Array<{ _getType?: () => string; content?: unknown }> }).messages) ?? []);
    const sys = list.find((m) => m._getType?.() === 'system');
    const text = typeof sys?.content === 'string' ? sys.content : '';
    // 互斥独有短语(对齐 committee.test 路由约定)——经理消息开头含'投资经理',
    // 修订轮含'对抗修订轮',角色描述互不包含
    const PHRASES: Array<[string, string]> = [
      ['对抗修订轮的多方交易员', '看涨'],
      ['对抗修订轮的空方交易员', '看跌'],
      ['坚定看多的股票交易员', '看涨'],
      ['坚定看空的股票交易员', '看跌'],
      ['精于计算公司的基本面数据', '基本面'],
      ['给出高准确度的客观趋势分析', '趋势'],
      ['技术指标信号解读与择时判断', '指标'],
      ['整合公告、研报、新闻与推特', '信息面'],
      ['投资经理', '投资经理'],
    ];
    let tag = '占位';
    let tagIdx = text.length;
    for (const [phrase, label] of PHRASES) {
      const i = text.indexOf(phrase);
      if (i >= 0 && i < tagIdx) {
        tag = label;
        tagIdx = i;
      }
    }
    return new AIMessage({
      content: `[演示·${tag}] 演示模式报告:未配置 LLM 三键,本报告为占位文本。真实分析请在设置中填写 LLM_API_KEY/LLM_MODEL/LLM_BASE_URL 后重跑。`,
    });
  };
  (fn as unknown as { invoke: unknown }).invoke = fn;
  return fn;
}

export type { PipelineEvent, FinalReport, LlmConfig };

/** 执行分析:三键齐 → 真 LLM;缺 → 演示 stub。proxyBase(web 同源代理)
 *  传入则 LLM 调用经代理(绕开 CORS);Node/真机传 undefined 直连。 */
export function buildLlm(cfg: LlmConfig | null, proxyBase?: string): unknown {
  if (cfg) return createLlm(cfg, proxyBase ? { proxyBase } : undefined);
  return demoLlm();
}

// ─── 亿信/mcp 情报段注入（phase out 能力补齐；预查询一次 → 缓存闭包注入，
//     buildStockInformation 与 runner.run 双算共享同一文本，不重复触发网络）───

/** 亿信 fin-db 段：查询一次 → 同步闭包。开关关/无 key → undefined（该段不出现在上下文，
 *  对齐 Python 空串语义）；查询失败 → 占位文本闭包（不 raise，不污染上下文）。
 *
 *  **FINDB 与 SEARCH/TWITTER 不是同一个能力，不得合并开关**（§9.4 子改动 1
 *  的结论，2026-11-26）：
 *  - 本函数（FINDB）是**金融问答**：`client.finDb()` 返回一段自然语言结论，
 *    在**图之前**拼进 pipeline 上下文（`deps.billions`，块 5），消费者是
 *    `buildStockInformation`；内容不可枚举，只能整段引用。
 *  - `SEARCH`/`TWITTER`（见 src/agents.ts `_prefetch`）是**检索**：
 *    `client.search()`/`twitterSearch()` 返回条目列表，在**图内**由信息面分析师
 *    自己预抓成「【…检索结果】」分节；消费者是那个角色，且能逐条引用。
 *  两者只共享亿信主闸（`s.billions`）与同一份 `BILLIONS_CAP_FIELD` 映射
 *  （src/switches.ts —— 开关名称与语义的单源）。若把它们并成一个开关，
 *  关掉金融问答就会连带关掉信息面素材检索，反之亦然。
 */
/** fin_db 取数：fast 档未匹配到模板库（上游 failure_code=not_matched，13-12 实测）
 *  时补一次 deep —— 那是上游明确给出的改档提示，不是网络抖动。其余错误一律
 *  不重试（对齐 client 不重试纪律，改档决策只在这一层）。extra 计费：仅补试那次。 */
async function finDbQuery(
  client: BillionsClient,
  query: string,
  forcedMode: 'deep' | undefined,
): Promise<Record<string, unknown>> {
  try {
    return await client.finDb(query, undefined, forcedMode);
  } catch (err) {
    if (forcedMode !== 'deep' && err instanceof BillionsApiError && err.code === 'not_matched') {
      return client.finDb(query, undefined, 'deep');
    }
    throw err;
  }
}

export async function makeBillionsIntel(
  ticker: string,
  apiKey: string | null,
  signal?: AbortSignal,
): Promise<((t: string) => string) | undefined> {
  if (!billionsEnabled('FINDB') || !apiKey) return undefined;
  // §9.4 子改动 3：取消信号直达预查询。旧实现里本函数拿不到信号 —— 用户取消 /
  // 看门狗到期只作废了代数，这三个预查询照样把请求发出去（白烧额度）。
  if (signal?.aborted) return undefined;
  // 亿信 CORS:web 端实际 POST 响应无 ACAO 头 → 同源 /billions-proxy 代理;
  // Node/RN 直连零变化(webBillionsFetch 单点判定,见下)。
  const client = new BillionsClient({ apiKey, fetch: webBillionsFetch() ?? undefined });
  // FINDB 深度模式：env BILLIONS_FINDB_MODE=deep 强制。此前 client.finDb 的
  // mode 参数没有调用方传值（死参数，12-13 补）。仅认字面 'deep'，其余值
  // （拼错/空串/大小写）一律当作未指定。
  // 注意：本开关只影响这一条图前金融问数，与 SEARCH/TWITTER 检索无关。
  const forcedMode = envValue('BILLIONS_FINDB_MODE') === 'deep' ? 'deep' : undefined;
  const query = `查询${ticker}的最新财务数据和近期行情表现，包括营收、净利润、市盈率等关键指标。`;
  let text: string;
  try {
    const data = await finDbQuery(client, query, forcedMode);
    // 等回来时已经取消 → 丢弃结果，不把陈旧情报注进已作废的那一轮上下文。
    if (signal?.aborted) return undefined;
    const results = (data?.result ?? []) as Array<{ content?: unknown }>;
    const parts = results
      .filter((item) => item && typeof item === 'object' && item.content)
      .map((item) => String(item.content));
    text = parts.length
      ? `【亿信金融数据库】\n${parts.join('\n\n')}`
      : `（${emptyResultPhrase('亿信金融数据库')}，跳过${ticker}的财务问数）`;
  } catch {
    text = `（${queryFailurePhrase('亿信金融数据库')}，跳过${ticker}的财务问数）`;
  }
  return () => text;
}

/** mcp 实时情报段：查询一次 → 同步闭包。禁用/无 key → undefined（对齐 Python
 *  占位文本语义由 getMarketIntel 内部处理；undefined 时 pipeline 走 fallback）。 */
export async function makeMcpIntel(
  ticker: string,
  apiKey: string | null,
  signal?: AbortSignal,
): Promise<((t: string) => string) | undefined> {
  if (!apiKey) return undefined;
  if (signal?.aborted) return undefined; // §9.4:取消后不再发 MCP 查询
  // F2:web 端浏览器直连通达信 MCP 服务器受 CORS 限制 → 经同源 /tdx-mcp
  // 代理(server 端固定目标转发);Node/RN 不传 fetch → 直连,行为零变化。
  // location 读取守卫对齐 collectForWeb 先例(detectPlatform 单面探针)。
  const proxyFetch =
    capabilities().collectViaProxy && location?.origin ? makeProxyMcpFetch(location.origin) : undefined;
  const text = await getMarketIntel(ticker, { apiKey, fetch: proxyFetch });
  if (signal?.aborted) return undefined; // 回来时已取消 → 丢弃,不注入作废轮次
  return () => text;
}

/** hk/us 实时情报段（Google News RSS）：查询一次 → 同步闭包。cn → undefined
 *  （cn 走 TDX MCP，见 makeMcpIntel）。失败/空结果 → 占位文本（不中断分析，
 *  与 intel 段 degrade 纪律一致）。 */
export async function makeNewsIntel(
  ticker: string,
  market: Market,
  signal?: AbortSignal,
): Promise<((t: string) => string) | undefined> {
  if (market === 'cn') return undefined;
  if (signal?.aborted) return undefined; // §9.4:取消后不再抓 Google News
  const name = store.getStock(ticker)?.name ?? null;
  const query = newsQueryFor(ticker, name);
  // web 端 news.google.com 受 CORS 限制 → 同源 /news-feed 代理；Node/RN 直连
  const proxyFetch =
    capabilities().collectViaProxy && location?.origin ? makeProxyNewsFetch(location.origin) : undefined;
  try {
    const items = proxyFetch ? await proxyFetch(query, market) : await fetchGoogleNews(query, market);
    if (signal?.aborted) return undefined; // 同上:已取消 → 丢弃
    const text = newsIntelText(items, ticker, market);
    return () => text || `（Google News 无 ${ticker} 的近期新闻返回，跳过）`;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    warn(`Google News 情报获取失败,跳过:${detail}`);
    return () => '（Google News 实时情报获取失败，跳过）';
  }
}

/** 委员会工具组装：web_search（开关）+ 亿信三件套（各开关 + 主闸 key）。
 *  返回 undefined 表示无任何工具启用（committee 内部按 webSearch 开关兜底——
 *  但 App 层已判定，此处空数组时传 [] 即可，等价）。web 端亿信 key 在
 *  localStorage（settings.keys.billionsApiKey），经 apiKey 注入。
 *  caps（settings.caps）可选：注入亿信三件套各自调用上限（优先于 env
 *  BILLIONS_{CAP}_MAX_CALLS 与默认）；未传/字段缺失/非法值 → 回退 env/默认。 */
export function assembleTools(
  keys: { billionsApiKey?: string; tdxApiKey?: string },
  caps?: Partial<CapsState>,
  /** 市场（缺省 cn → DDG 地区 cn-zh，与旧行为逐字节一致）；hk/us 用各自
   *  地区码，否则搜 AAPL/0700.HK 返回的是中文财经站结果。 */
  market: Market = 'cn',
): ToolLike[] {
  const tools: ToolLike[] = [];
  if (webSearchEnabled()) tools.push(makeWebSearchTool(undefined, { region: ddgRegionForMarket(market) }));
  const billionsFetch = webBillionsFetch();
  const billions = makeBillionsTools({
    apiKey: keys.billionsApiKey || undefined,
    ...(billionsFetch ? { fetch: billionsFetch } : {}),
    ...(caps ? { maxCallsByCap: { SEARCH: caps.searchMax, TWITTER: caps.twitterMax, FETCH: caps.fetchMax, GRAPH: caps.graphMax, ENTITY: caps.entityMax } } : {}),
  });
  tools.push(...billions);
  return tools;
}

/** web 端亿信同源代理 fetch 单点判定(detectPlatform + location.origin 守卫,
 *  对齐 collectForWeb/makeMcpIntel 先例);非 web → undefined(直连)。 */
export function webBillionsFetch(): typeof fetch | undefined {
  if (capabilities().collectViaProxy && location?.origin) {
    return makeProxyBillionsFetch(location.origin);
  }
  return undefined;
}
