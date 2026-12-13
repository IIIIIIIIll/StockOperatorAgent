// 亿信检索工具三件套（billions_search / billions_twitter / billions_fetch）
// —— 移植自 Python core/llms/tools/billions_{search,twitter,fetch}.py。
// 多头/空头交易员与投资经理经 LLM 工具调用（toolLoop bindTools 语义）按需
// 检索公告/研报/新闻/推特/全文，结果以 ToolMessage 回流参与生成。
//
// 约定（对齐 Python + error-handling 降级风格，与 webSearch 同形状）：
// - 开关关 / 无 BILLIONS_API_KEY → 工厂返回 undefined（图装配不绑定，
//   现有 agent 流程零行为变化）
// - 调用硬上限：闭包计数器，单次 run 内超限 → 占位提示，不再发真实请求
// - 查询失败 / 无返回结果 → 占位文本，不 raise（模型继续生成，图不中断）
// - 客户端懒加载（构造注入 client 或 apiKey；无 key 环境零副作用）
import type { ToolLike } from './toolLoop.ts';
import { warn } from './log.ts';
import { BillionsClient, type FetchLike } from './billionsClient.ts';
import { billionsEnabled } from './switches.ts';
import { envValue } from './env.ts';

export const BILLIONS_DEFAULT_MAX: Record<BillionsCapKey, number> = {
  SEARCH: 3,
  TWITTER: 2,
  FETCH: 3,
  GRAPH: 2,
  ENTITY: 2,
};

/** 亿信响应 result[].content[] 条目收集（非 dict 脏条目跳过，字段缺失容错）。
 *  对齐 Python _items.collect_content_items。 */
// P3(评审 2026-11-09):三个格式化函数已抽到 src/billionsFormat.ts(与 agents.ts
// 的信息面预抓路径共用一份实现,此前两处已双向分叉)。这里重导出保持本模块公共
// API 与既有测试不变。
import { collectContentItems, formatEntities, formatIndustryGraph, formatSearchItem, formatTweetItem } from './billionsFormat.ts';

export { collectContentItems, formatEntities, formatIndustryGraph, formatSearchItem, formatTweetItem };

/** search 响应 → 带标题的 Markdown 列表；无有效条目 → 占位文本（不 raise）。 */
export function summarizeSearchResults(data: Record<string, unknown>): string {
  const lines: string[] = [];
  for (const item of collectContentItems(data)) {
    const line = formatSearchItem(item);
    if (line !== null) lines.push(line);
  }
  if (!lines.length) return '（亿信检索失败：无返回结果）';
  return `【亿信检索结果】\n${lines.join('\n')}`;
}

/** twitter 响应 → 带标题的 Markdown 列表；无有效条目 → 占位文本。 */
export function summarizeTweets(data: Record<string, unknown>): string {
  const lines: string[] = [];
  for (const item of collectContentItems(data)) {
    const line = formatTweetItem(item);
    if (line !== null) lines.push(line);
  }
  if (!lines.length) return '（亿信推特检索失败：无返回结果）';
  return `【亿信推特结果】\n${lines.join('\n')}`;
}

/** fetch 响应 → 标题 + Markdown 正文；无正文 → 占位文本。 */
const FETCH_MAX_CONTENT_CHARS = 3000;
export function formatFetch(data: Record<string, unknown>): string {
  const title = String(data.title ?? '');
  let content = String(data.content ?? '');
  if (!content) return '（亿信全文抓取失败：无返回内容）';
  if (content.length > FETCH_MAX_CONTENT_CHARS) {
    content = content.slice(0, FETCH_MAX_CONTENT_CHARS)
      + `\n（内容过长，已截断至前 ${FETCH_MAX_CONTENT_CHARS} 字符；如需后续内容，再调一次并传 page=<下一页>）`;
  }
  const header = title ? `【亿信网页全文】${title}` : '【亿信网页全文】';
  return `${header}\n${content}`;
}

/** 亿信工具公共骨架（对齐 Python _capped.capped_call）：上限判定 → 计数 →
 *  try/except 降级占位（不 raise）。fn 可为 async（client 调用为网络请求）。 */
async function cappedCall(
  counter: number[],
  maxCalls: number,
  capText: string,
  failFmt: string,
  warnMsg: string,
  fn: () => string | Promise<string>,
): Promise<string> {
  if (counter[0] >= maxCalls) return capText.replace('{max_calls}', String(maxCalls));
  counter[0] += 1;
  try {
    return await fn();
  } catch (err) {
    warn(`${warnMsg} ${String(err)}`);
    return failFmt.replace('{exc}', String((err as Error).message ?? err));
  }
}

/** 亿信能力键（对齐 env BILLIONS_{CAP}_MAX_CALLS 与 settings.caps 五值）。 */
export type BillionsCapKey = 'SEARCH' | 'TWITTER' | 'FETCH' | 'GRAPH' | 'ENTITY';

interface BillionsToolOpts {
  /** 测试注入点（house style 无 mock 框架）——BillionsClient 形状。 */
  client?: BillionsClient;
  /** 构造注入覆盖 env BILLIONS_API_KEY（web 端 key 在 localStorage）。 */
  apiKey?: string;
  /** 单次 run 调用硬上限；缺省读 env BILLIONS_{CAP}_MAX_CALLS 或默认值。
   *  单工具工厂等价于对应能力的注入；三件套工厂由 maxCallsByCap 按能力路由。 */
  maxCalls?: number;
  /** 分能力上限（settings.caps 接线）：search→SEARCH、twitter→TWITTER、
   *  fetch→FETCH，优先于 maxCalls 与 env/默认；字段缺失或非法值（NaN/<=0/
   *  非数字）回退 env/默认。 */
  maxCallsByCap?: Partial<Record<BillionsCapKey, number>>;
  /** fetch 注入（透传 client；仅测试用）。 */
  fetch?: FetchLike;
}

/** 能力开关 + 主闸 key 判定（对齐 Python billions_enabled：主闸 key 存在 且
 *  总闸开 且 能力闸开）。开关面读 config（switches.billionsEnabled：总闸
 *  billions + 能力闸 cap 字段；未注入时 fromEnv 反推 BILLIONS_{CAP}_DISABLED）；
 *  key 判定在此单点承担（apiKey 构造注入 > env BILLIONS_API_KEY）。 */
function billionsCapEnabled(cap: string, apiKey?: string | null): boolean {
  if (!apiKey && !envValue('BILLIONS_API_KEY')) return false;
  return billionsEnabled(cap);
}

/** 上限解析：注入(caps/maxCalls) → env → 默认；注入非法值(NaN/<=0/非数字)回退。
 *  默认面单一来源 = BILLIONS_DEFAULT_MAX（cap 已收窄为 BillionsCapKey，索引必然命中）。 */
function maxCallsFor(cap: BillionsCapKey, injected?: number): number {
  if (injected !== undefined && Number.isFinite(injected) && injected > 0) return injected;
  const env = envValue(`BILLIONS_${cap}_MAX_CALLS`);
  if (env !== undefined && env !== '' && /^\d+$/.test(env)) return Number(env);
  return BILLIONS_DEFAULT_MAX[cap];
}

function makeClient(opts: BillionsToolOpts): BillionsClient {
  return opts.client ?? new BillionsClient({ apiKey: opts.apiKey, fetch: opts.fetch });
}

/** search 源枚举（12-13 对齐上游 18 值：新增 rumour 传闻 + 9 个社交平台；
 *  社交平台共用 twitter.requests 计费额度）。 */
const SEARCH_SOURCES = [
  'web', 'rumour', 'academic', 'image', 'video', 'announcement', 'report', 'expert',
  'twitter', 'weibo', 'zhihu', 'wechat_mp', 'reddit', 'threads', 'telegram', 'instagram', 'pipixia', 'lemon8',
] as const;

/** fetch 的 doc_id source 枚举（含 meeting 兼容别名 expert）。 */
const FETCH_SOURCES = [
  'announcement', 'report', 'meeting', 'expert',
  'twitter', 'weibo', 'zhihu', 'wechat_mp', 'reddit', 'threads', 'telegram', 'instagram', 'pipixia', 'lemon8',
] as const;

/** 工具参数读取：模型可能按 schema 传 snake_case，也可能传 camelCase；空串视同缺省。 */
function argStr(args: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const v = args[key];
    if (v !== undefined && v !== null && v !== '') return String(v);
  }
  return undefined;
}

/** 数值参数读取（NaN/非数字视同缺省，避免 Number('') → 0 这类伪值）。 */
function argNum(args: Record<string, unknown>, ...keys: string[]): number | undefined {
  for (const key of keys) {
    const v = args[key];
    if (v === undefined || v === null || v === '') continue;
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

const SEARCH_SCHEMA = {
  type: 'object',
  properties: {
    query: { type: 'string', description: '检索查询词' },
    source: {
      type: 'string',
      enum: [...SEARCH_SOURCES],
      description: 'web 新闻网页(默认)、rumour 市场传闻、announcement 公告(带 doc_id)、report 研报(带机构名)、expert 专家观点、academic 学术、image/video 图片视频；社交平台：twitter(X)、weibo 微博、zhihu 知乎、wechat_mp 微信公众号、reddit、threads、telegram、instagram、pipixia、lemon8',
    },
    count: { type: 'number', description: '返回条数(默认 5)' },
    time_range: { type: 'string', description: '限定时间范围，如 "past 3 months"' },
    search_mode: { type: 'string', enum: ['fast', 'advanced', 'expert'], description: 'fast 快(默认) / advanced / expert 更慢更全' },
    timeout: { type: 'number', description: '服务端最长等待秒数(1-120，默认 15)。慢来源/慢档位可设 60-110' },
    published_after: { type: 'string', description: '发布时间下界(含)，ISO 8601 如 "2026-11-01"。微博(weibo)与 image 源不支持时间筛选，勿传' },
    published_before: { type: 'string', description: '发布时间上界(含)，ISO 8601。同样不适用于 weibo/image' },
    content_type: { type: 'string', enum: ['article', 'answer'], description: '仅知乎：article(默认) / answer' },
    channel: { type: 'string', description: 'Telegram 必填：公开频道用户名，可带 @' },
  },
  required: ['query'],
};

/** 构造亿信 search 检索工具；开关关/无 key → undefined（图装配跳过绑定）。 */
export function makeBillionsSearchTool(opts: BillionsToolOpts = {}): ToolLike | undefined {
  if (!billionsCapEnabled('SEARCH', opts.apiKey)) return undefined;
  const maxCalls = maxCallsFor('SEARCH', opts.maxCallsByCap?.SEARCH ?? opts.maxCalls);
  const calls = [0];
  return {
    name: 'billions_search',
    description: '亿信检索（公告/研报/新闻/传闻/专家观点/社交平台等），可验证行业与市场的最新论据。source：web 新闻网页（默认）、rumour 市场传闻、announcement 上市公司公告（结果带 doc_id，可配合 billions_fetch 精读全文）、report 券商研报（结果带机构名，同样可精读）、expert 专家观点、academic 学术、image/video 图片视频；社交平台 twitter(X)/weibo/zhihu/wechat_mp/reddit/threads/telegram/instagram/pipixia/lemon8。time_range 限定时间范围（如 "past 3 months"）；published_after/published_before 给精确日期区间（weibo 与 image 不支持）。channel 为 Telegram 必填，content_type 仅知乎。search_mode 深度：fast 快（默认）、advanced / expert 更慢但结果更全。单次 run 内调用有次数上限，超限返回占位提示。查询失败时返回占位文本。',
    schema: SEARCH_SCHEMA,
    invoke: async (args: Record<string, unknown>) => {
      const client = makeClient(opts);
      return cappedCall(
        calls, maxCalls,
        '（已达本次运行检索上限（{max_calls} 次），请聚焦最关键的问题再检索）',
        '（亿信检索失败：{exc}）',
        '亿信 search 检索失败:',
        async () => {
          const data = await client.search(String(args.query ?? ''), {
            source: argStr(args, 'source') ?? 'web',
            searchMode: argStr(args, 'searchMode', 'search_mode') ?? 'fast',
            count: argNum(args, 'count') ?? 5,
            timeRange: argStr(args, 'timeRange', 'time_range'),
            timeoutSeconds: argNum(args, 'timeout'),
            contentType: argStr(args, 'contentType', 'content_type'),
            channel: argStr(args, 'channel'),
            publishedAfter: argStr(args, 'publishedAfter', 'published_after'),
            publishedBefore: argStr(args, 'publishedBefore', 'published_before'),
          });
          return summarizeSearchResults(data);
        },
      );
    },
  };
}

const TWITTER_SCHEMA = {
  type: 'object',
  properties: {
    query: { type: 'string', description: '检索查询词' },
    count: { type: 'number', description: '返回条数(默认 5)' },
    search_mode: { type: 'string', enum: ['fast', 'advanced', 'expert'], description: 'fast 快(默认) / advanced / expert 更慢更全' },
  },
  required: ['query'],
};

/** 构造亿信 twitter 检索工具；开关关/无 key → undefined。 */
export function makeBillionsTwitterTool(opts: BillionsToolOpts = {}): ToolLike | undefined {
  if (!billionsCapEnabled('TWITTER', opts.apiKey)) return undefined;
  const maxCalls = maxCallsFor('TWITTER', opts.maxCallsByCap?.TWITTER ?? opts.maxCalls);
  const calls = [0];
  return {
    name: 'billions_twitter',
    description: '亿信推特检索（X/推特财经讨论），可了解该股票的市场舆论与实时动态。search_mode 深度：fast 快（默认）、advanced / expert 更慢但结果更全。单次 run 内调用有次数上限，超限返回占位提示。查询失败时返回占位文本。',
    schema: TWITTER_SCHEMA,
    invoke: async (args: Record<string, unknown>) => {
      const client = makeClient(opts);
      return cappedCall(
        calls, maxCalls,
        '（已达本次运行推特检索上限（{max_calls} 次），请聚焦最关键的问题再检索）',
        '（亿信推特检索失败：{exc}）',
        '亿信 twitter 检索失败:',
        async () => {
          const mode = String(args.searchMode ?? args.search_mode ?? 'fast');
          const data = await client.twitterSearch(String(args.query ?? ''), {
            searchMode: mode,
            count: Number(args.count ?? 5),
          });
          return summarizeTweets(data);
        },
      );
    },
  };
}

const FETCH_SCHEMA = {
  type: 'object',
  properties: {
    url: { type: 'string', description: '网页地址（与 doc_id 二选一）' },
    doc_id: { type: 'string', description: '来自 billions_search / billions_twitter 结果附带的 doc_id。传 doc_id 时必须同时传 source' },
    source: {
      type: 'string',
      enum: [...FETCH_SOURCES],
      description: 'doc_id 必填的声明来源，须与文档真实来源一致：announcement 公告 / report 研报 / meeting 会议纪要(expert 为兼容别名) / twitter / weibo / zhihu / wechat_mp / reddit / threads / telegram / instagram / pipixia / lemon8',
    },
    keyword: { type: 'string', description: '仅公告/研报/纪要：校验全文是否含关键词，未命中则视为未找到' },
    public_image_url: { type: 'boolean', description: '仅公告/研报/纪要：是否附带可下载的临时签名图像 URL(默认 false)' },
    content_type: { type: 'string', enum: ['article', 'answer'], description: '仅知乎 doc_id 详情必填，须与检索结果的 extra.content_type 一致' },
    channel: { type: 'string', description: 'Telegram doc_id 详情必填' },
    page: { type: 'number', description: '页码（从 1 开始）；显式传入即进入分页模式，超过总页数返回最后一页' },
    max_chars: { type: 'number', description: '分页页宽（500-12000）；显式传入即进入分页模式。仅传 page 时 doc_id 默认 3000、url 默认 6000' },
  },
};

/** 构造亿信 fetch 全文抓取工具；开关关/无 key → undefined。 */
export function makeBillionsFetchTool(opts: BillionsToolOpts = {}): ToolLike | undefined {
  if (!billionsCapEnabled('FETCH', opts.apiKey)) return undefined;
  const maxCalls = maxCallsFor('FETCH', opts.maxCallsByCap?.FETCH ?? opts.maxCalls);
  const calls = [0];
  return {
    name: 'billions_fetch',
    description: '亿信全文获取：可精读公告、研报、会议纪要、社交平台帖文或新闻全文。url（网页地址）与 doc_id（来自 billions_search/billions_twitter 结果附带的 doc_id）二选一——两者都传或都不传会失败；**传 doc_id 时必须同时传 source**，且须与文档真实来源一致（announcement 公告 / report 研报 / meeting 会议纪要（expert 为兼容别名）/ twitter / weibo / zhihu / wechat_mp 等）。keyword 可校验全文是否含关键词；public_image_url 返回图像临时签名链接。单次 run 内调用有次数上限，超限返回占位提示。抓取失败时返回占位文本。',
    schema: FETCH_SCHEMA,
    invoke: async (args: Record<string, unknown>) => {
      const client = makeClient(opts);
      return cappedCall(
        calls, maxCalls,
        '（已达本次运行全文抓取上限（{max_calls} 次），请聚焦最关键的内容再抓取）',
        '（亿信全文抓取失败：{exc}）',
        '亿信 fetch 全文抓取失败:',
        async () => {
          const url = argStr(args, 'url');
          const docId = argStr(args, 'doc_id', 'docId');
          if (url !== undefined && !/^https?:\/\//.test(url)) {
            // 工具 schema 注明仅接受 http(s)；本地校验防任意协议（对齐 security F10）
            return '（亿信全文抓取失败：url 仅支持 http(s) 协议）';
          }
          const publicImage = args.public_image_url ?? args.publicImageUrl;
          const data = await client.fetchDoc({
            url,
            docId,
            source: argStr(args, 'source'),
            keyword: argStr(args, 'keyword'),
            publicImageUrl: typeof publicImage === 'boolean' ? publicImage : undefined,
            contentType: argStr(args, 'contentType', 'content_type'),
            channel: argStr(args, 'channel'),
            page: argNum(args, 'page'),
            maxChars: argNum(args, 'maxChars', 'max_chars'),
          });
          return formatFetch(data);
        },
      );
    },
  };
}

const INDUSTRY_MODULES = ['supply', 'capacity', 'operation', 'auto'] as const;

const GRAPH_SCHEMA = {
  type: 'object',
  properties: {
    question: { type: 'string', description: '自然语言问数（如“宁德时代的上游供应商有哪些”），最长 500 字' },
    module: {
      type: 'string',
      enum: [...INDUSTRY_MODULES],
      description: 'supply 供应链 / capacity 产能产量 / operation 经营指标 / auto 自动路由（默认）',
    },
    report_period: { type: 'string', description: '报告期：YYYY-MM-DD / YYYY / FY2024 / YYYYH1|H2|Q1–Q4；缺省取最新报告期' },
    limit: { type: 'number', description: '返回行数上限（默认 20，最大 1000）' },
  },
  required: ['question'],
};

/** 构造亿信产业图谱问数工具；开关关/无 key → undefined。
 *  服务端单次查询可达 25s+（13-12 实测），工具超时 125s。 */
export function makeBillionsIndustryGraphTool(opts: BillionsToolOpts = {}): ToolLike | undefined {
  if (!billionsCapEnabled('GRAPH', opts.apiKey)) return undefined;
  const maxCalls = maxCallsFor('GRAPH', opts.maxCallsByCap?.GRAPH ?? opts.maxCalls);
  const calls = [0];
  return {
    name: 'billions_industry_graph',
    description: '亿信产业图谱问数：查企业供应链上下游、股权任职、产能产量与经营指标，返回结构化表格（非新闻）。适用于“某公司的供应商/客户是谁”“某产品产能多少”“某公司某年的经营数据”这类产业链问题 —— 网页/新闻检索回答不了。module 选 supply 供应链 / capacity 产能产量 / operation 经营 / auto 自动路由。若返回“实体不唯一”，改用更具体的主体名或带上证券代码重问。单次调用较慢（可能 20s 以上），单次 run 内调用有次数上限。',
    schema: GRAPH_SCHEMA,
    invoke: async (args: Record<string, unknown>) => {
      const client = makeClient(opts);
      return cappedCall(
        calls, maxCalls,
        '（已达本次运行产业图谱查询上限（{max_calls} 次），请聚焦最关键的问题再查）',
        '（亿信产业图谱失败：{exc}）',
        '亿信 ominigraphsearch 查询失败:',
        async () => {
          const moduleArg = argStr(args, 'module');
          const module = moduleArg && (INDUSTRY_MODULES as readonly string[]).includes(moduleArg)
            ? (moduleArg as typeof INDUSTRY_MODULES[number])
            : undefined;
          const data = await client.ominigraphSearch(String(args.question ?? ''), {
            module,
            reportPeriod: argStr(args, 'reportPeriod', 'report_period'),
            limit: argNum(args, 'limit') ?? 20,
          });
          return formatIndustryGraph(data);
        },
      );
    },
  };
}

const ENTITY_TYPES = [
  '机构-公司', '机构-政府', '机构-其他', '机构-代码', '自然人',
  '行业', '概念', '指数', '时间', '产品', '技术',
] as const;

const ENTITY_SCHEMA = {
  type: 'object',
  properties: {
    query: { type: 'string', description: '待抽取的金融文本（新闻/公告/研报段落或问题）' },
    entity_list: {
      type: 'array',
      items: { type: 'string', enum: [...ENTITY_TYPES] },
      description: '只抽这些类型；不传 → 全部 11 类',
    },
  },
  required: ['query'],
};

/** 构造亿信实体抽取/对齐工具；开关关/无 key → undefined。 */
export function makeBillionsEntityTool(opts: BillionsToolOpts = {}): ToolLike | undefined {
  if (!billionsCapEnabled('ENTITY', opts.apiKey)) return undefined;
  const maxCalls = maxCallsFor('ENTITY', opts.maxCallsByCap?.ENTITY ?? opts.maxCalls);
  const calls = [0];
  return {
    name: 'billions_entity',
    description: '亿信金融实体抽取与归一化：从一段文本中识别人名/公司/行业/概念/指数/时间等 11 类实体，并把可对齐的实体落到股票代码（wind_code）、指数代码与申万行业分类。适用于辨认新闻或公告里提到的主体到底对应哪只股票。只做识别与对齐，不返回行情或财务数据。单次 run 内调用有次数上限，超限返回占位提示。',
    schema: ENTITY_SCHEMA,
    invoke: async (args: Record<string, unknown>) => {
      const client = makeClient(opts);
      return cappedCall(
        calls, maxCalls,
        '（已达本次运行实体抽取上限（{max_calls} 次），请聚焦最关键的文本再抽）',
        '（亿信实体抽取失败：{exc}）',
        '亿信 findataea 抽取失败:',
        async () => {
          const raw = args.entity_list ?? args.entityList;
          const entityList = Array.isArray(raw)
            ? raw.map((x) => String(x)).filter((x) => x !== '')
            : undefined;
          const data = await client.extractAndAlign(String(args.query ?? ''), { entityList });
          return formatEntities(data);
        },
      );
    },
  };
}

/** 亿信工具五件套（按各自开关 + 主闸 key 过滤）；全部关/无 key → 空数组。 */
export function makeBillionsTools(opts: BillionsToolOpts = {}): ToolLike[] {
  const tools: ToolLike[] = [];
  const search = makeBillionsSearchTool(opts);
  const twitter = makeBillionsTwitterTool(opts);
  const fetch = makeBillionsFetchTool(opts);
  const graph = makeBillionsIndustryGraphTool(opts);
  const entity = makeBillionsEntityTool(opts);
  if (search) tools.push(search);
  if (twitter) tools.push(twitter);
  if (fetch) tools.push(fetch);
  if (graph) tools.push(graph);
  if (entity) tools.push(entity);
  return tools;
}
