// 亿信 Fin 开放平台客户端 —— 移植自 Python data_source/chinese_mainland/
// billions/client.py（08-13-ts-capability-completion, R1）。4 端点薄包装
// （fin_db / search / twitter_search / fetch），全部 POST + `X-API-KEY` 头，
// BASE https://openapi.billionsintelligence.com/api。
//
// 约定（对齐 Python client.py 逐项 + error-handling 降级）：
// - 返回响应 JSON dict 原样（字段提取由调用方做），**不重试**
// - 失败归一化 BillionsApiError：网络/超时异常（statusCode=null）/ HTTP
//   非 2xx（取 body error/code）/ 2xx 但 `success === false`（上游超时等
//   业务失败语义）→ 抛错，由调用方降级（不阻断 agent 流程）
// - 超时参数化：fin_db 120s；search/twitter 按档位 fast 25 / advanced 70 /
//   expert 120（未知档位回退 fast）；fetch 90s；AbortSignal.timeout 实现
// - 密钥：构造 opts.apiKey 覆盖 env `BILLIONS_API_KEY`；**不写日志**
// - fetch 注入点（house style 无 mock 框架，对齐 Python `_http`）
import { envValue } from './env.ts';

/** 亿信 API 调用失败（归一化错误，client 内唯一异常）。
 *
 * @param message 人类可读错误信息
 * @param code 上游返回的业务错误码/错误信息（body 的 error 或 code），无 → null
 * @param statusCode HTTP 状态码（网络异常无响应 → null）
 */
export class BillionsApiError extends Error {
  readonly code: string | null;
  readonly statusCode: number | null;

  constructor(message: string, code: string | null = null, statusCode: number | null = null) {
    super(message);
    this.name = 'BillionsApiError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export type FetchLike = typeof fetch;

export interface BillionsClientOptions {
  /** 测试注入点（对齐 Python `_http`）；缺省 globalThis.fetch。 */
  fetch?: FetchLike;
  /** 覆盖 env `BILLIONS_API_KEY`。 */
  apiKey?: string;
  /** 覆盖默认 BASE。 */
  baseUrl?: string;
}

export interface SearchOptions {
  /** source 枚举 18 值（12-13 扩：rumour + 9 社交平台，见
   *  src/billionsTools.ts SEARCH_SOURCES）；缺省 'web'。 */
  source?: string;
  /** fast / advanced / expert（更慢档位后端等待更长）；缺省 'fast'。 */
  searchMode?: string;
  /** 1-50；缺省 10。 */
  count?: number;
  /** 如 "past 3 months"（缺省不传，结果量优先受 time_range 控制）。 */
  timeRange?: string | null;
  /** 服务端检索最长等待秒数（1-120，缺省 15）；慢来源/慢档位建议 60-110，
   *  此时客户端超时须同步放大（_MODE_TIMEOUTS）。缺省不传，走服务端默认。 */
  timeoutSeconds?: number | null;
  /** 仅知乎：article / answer（缺省 article）。 */
  contentType?: string | null;
  /** Telegram 必填：公开频道用户名，可带 @。 */
  channel?: string | null;
  /** 发布时间下界（含），ISO 8601；只写日期取北京时间当天 00:00:00。
   *  微博（weibo）与 image 源不支持时间筛选，勿传。 */
  publishedAfter?: string | null;
  /** 发布时间上界（含），ISO 8601；只写日期取北京时间当天 23:59:59。 */
  publishedBefore?: string | null;
}

export interface TwitterSearchOptions {
  /** 三档深度同 search；缺省 'fast'。 */
  searchMode?: string;
  /** 1-50；缺省 10。 */
  count?: number;
}

export interface FetchDocOptions {
  /** 网页全文；与 docId 互斥，二选一（都传/都不传 → 上游 422，client 不本地校验）。 */
  url?: string | null;
  /** search 结果 extra.doc_id，原样传入（公告/研报/纪要全文精读入口）。
   *  **传 docId 必须同时传 source**（上游强制）。 */
  docId?: string | null;
  /** docId 请求必填的声明来源，须与 doc 真实来源一致。枚举
   *  announcement/report/meeting(+兼容别名 expert)/twitter/weibo/zhihu/
   *  wechat_mp/reddit/threads/telegram/instagram/pipixia/lemon8。
   *  非空 → 原样进 payload；缺省不传（仅 url 抓取安全）。 */
  source?: string | null;
  /** 公告/研报/纪要（doc_id）专用：校验全文是否含关键词，未命中 → 上游
   *  HTTP 200 + success:false + DOCUMENT_NOT_FOUND（归一化为 BillionsApiError）。
   *  不可与 url 或社交平台 source 同传。 */
  keyword?: string | null;
  /** 是否附带可下载图像 URL（缺省 false）；仅公告/研报/纪要生效。 */
  publicImageUrl?: boolean | null;
  /** 仅知乎 doc_id 详情必填：article / answer（须与 extra.content_type 一致）。 */
  contentType?: string | null;
  /** Telegram doc_id 详情必填；url 可省略，显式值与链接一致。 */
  channel?: string | null;
  /** ≥1，分页模式；超范围返回最后一页。 */
  page?: number | null;
  /** 500-12000，默认 6000；显式传值进入分页模式。 */
  maxChars?: number | null;
}

/** 产业图谱（ominigraphsearch）查询模块。 */
export type IndustryModule = 'supply' | 'capacity' | 'operation' | 'auto';

/** 产业图谱问数选项（POST /v2/ominigraphsearch/query）。 */
export interface IndustryGraphOptions {
  /** supply 供应链 / capacity 产能产量 / operation 经营 / auto 自动路由。
   *  缺省**显式传 'auto'**（服务端不传时默认 supply，对 agent 太窄）。 */
  module?: IndustryModule;
  /** 报告期：YYYY-MM-DD / YYYY / FY2024 / YYYYH1|H2|Q1..Q4；缺省由服务端解析。 */
  reportPeriod?: string | null;
  /** 行数上限（服务端默认 100，硬上限 1000）。 */
  limit?: number | null;
  /** 是否返回图谱子图 data.graph（服务端默认 false）。 */
  includeGraph?: boolean | null;
}

/** 实体抽取对齐选项（POST /v2/findataea/extract_and_align）。 */
export interface ExtractAlignOptions {
  /** 实体类型；不传/空 → 上游默认全 11 类。取值
   *  机构-公司/机构-政府/机构-其他/机构-代码/自然人/行业/概念/指数/时间/产品/技术。 */
  entityList?: string[] | null;
  /** 推理模型名（服务端默认 qwen；无明确需求不要传）。 */
  modelName?: string | null;
}

export const BILLIONS_BASE = 'https://openapi.billionsintelligence.com/api';

/** 同源代理 fetch(web 端亿信 CORS 根治):亿信实际 POST 响应不带
 *  Access-Control-Allow-Origin(预检 204 有、响应 401/2xx 无,08-29 实证),
 *  浏览器直连被 CORS 拦截 → 改经同源 /billions-proxy 转发(server 固定 host
 *  + path 白名单,见 proxies.cjs handleBillionsProxy)。Node/RN 无 CORS,
 *  不走此分支,维持直连。base 由调用方传(web 取 location.origin),函数惰性
 *  ——对齐 makeProxySearcher/makeProxyMcpFetch 先例。头白名单仅透传
 *  x-api-key/content-type/accept(密钥只经白名单头),其余头拒绝。 */
export function makeProxyBillionsFetch(base: string): typeof fetch {
  const FORWARD: Record<string, true> = {
    'x-api-key': true,
    'content-type': true,
    accept: true,
  };
  return (input, init) => {
    // input 三形态(string URL / URL / Request)统一取 href;白名单头组装。
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url;
    const url = new URL(raw);
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => {
      if (Object.hasOwn(FORWARD, k.toLowerCase())) headers[k] = v;
    });
    // S6:远程模式(server HOST=0.0.0.0 非回环)要求 X-SOA-Token == SOA_ACCESS_TOKEN。
    // 与 webSearch/llm 同款直接成员访问(EXPO_PUBLIC_* 内联契约);未设 → 不带头。
    // 该头只发给同源 server,服务端按白名单过滤后不会转发给亿信上游。
    const soaToken = process.env.EXPO_PUBLIC_SOA_ACCESS_TOKEN;
    if (soaToken) headers['x-soa-token'] = soaToken;
    return fetch(`${base}/billions-proxy${url.pathname}${url.search}`, { ...init, headers });
  };
}

/** 上游错误体 →（错误码, 错误文案）。形态并不统一：既有 `{error}` / `{code}`，
 *  也有网关拒绝的 `{message, http_status_code}`（13-12 实测 report 全文 403）、
 *  fin_db 业务失败的 `{desc, failure_code, retryable}`（13-12 实测 fast 未匹配模板库）。
 *  code 取错误码（含 failure_code，供调用方分支；不让文案冒充错误码），
 *  message 取人类可读原因。 */
function parseErrorBody(data: Record<string, unknown> | null): { code: string | null; message: string | null } {
  if (data === null) return { code: null, message: null };
  const rawCode = data['error'] || data['code'] || data['failure_code'];
  const code = rawCode !== undefined && rawCode !== null && rawCode !== '' ? String(rawCode) : null;
  const rawMsg = data['message'] || data['desc'];
  const message = typeof rawMsg === 'string' && rawMsg.trim() !== '' ? rawMsg.trim() : null;
  return { code, message };
}

const _FIN_DB_PATH = '/v1/fin_db';
const _SEARCH_PATH = '/v2/search';
const _TWITTER_PATH = '/v2/twitter/search';
const _FETCH_PATH = '/v2/fetch';
const _OMINIGRAPH_PATH = '/v2/ominigraphsearch/query';
const _FINDATAEA_PATH = '/v2/findataea/extract_and_align';

// 客户端超时（毫秒）按档位：fast 25s / advanced 70s / expert 120s
// （未知档位回退 fast）。
const _MODE_TIMEOUTS: Record<string, number> = { fast: 25_000, advanced: 70_000, expert: 120_000 };
const FIN_DB_TIMEOUT = 120_000;
const FETCH_TIMEOUT = 90_000;
/** 产业图谱问数：上游超时上限 120s。13-12 实测一次 supply 查询 25.7s，
 *  已在旧代理 25s 上限边缘 —— 客户端给足余量。 */
const OMINIGRAPH_TIMEOUT = 125_000;
/** 实体抽取：上游建议客户端超时不低于 300s（长文本分块并发处理）。 */
const FINDATAEA_TIMEOUT = 300_000;

export class BillionsClient {
  private readonly _fetch: FetchLike;
  private readonly _apiKey: string | undefined;
  private readonly _baseUrl: string;

  constructor(opts: BillionsClientOptions = {}) {
    // F1:Chrome 强制 fetch 的 this 须为 undefined/Window,方法形式调用
    // `this._fetch(...)`(this=实例)会抛 Illegal invocation(08-29-e2e 实证)。
    // 缺省包装为裸调用 fetch(...):ESM 严格模式 this === undefined,满足
    // Chrome 约束;箭头函数无 this 依赖,方法调用不受影响。注入的 fake fetch
    // (opts.fetch)优先,行为零变化。
    this._fetch = opts.fetch ?? ((input: URL | RequestInfo, init?: RequestInit) => fetch(input, init));
    this._apiKey = opts.apiKey ?? envValue('BILLIONS_API_KEY');
    this._baseUrl = opts.baseUrl ?? BILLIONS_BASE;
  }

  /** 是否配置 API key（注入或 env）——调用方门控（对齐 Python 主闸：无 key
   *  亿信路径静默关闭、不发起请求）。 */
  get hasApiKey(): boolean {
    return Boolean(this._apiKey);
  }

  /** POST JSON 并归一化响应；失败 → 抛 BillionsApiError（**不重试**）。
   *
   * 网络/连接/超时异常 → BillionsApiError(statusCode=null)；HTTP 非 2xx →
   * 取 body error/code 作 code；2xx 但 `success === false`（上游超时等业务
   * 失败语义）→ 同样归一化。
   *
   * @param absorb 例外通道：某些非 2xx 响应体仍含可操作信息（ominigraphsearch
   *   的 422 clarification_needed 带 data.candidates，丢掉就只能重问），
   *   返回 true → 原样返回 body 而不抛错。仅该端点显式启用。
   */
  private async _post(
    path: string,
    payload: Record<string, unknown>,
    timeoutMs: number,
    absorb?: (status: number, data: Record<string, unknown> | null) => boolean,
  ): Promise<Record<string, unknown>> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this._apiKey) headers['X-API-KEY'] = this._apiKey;
    let resp: Response;
    try {
      resp = await this._fetch(`${this._baseUrl}${path}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (exc) {
      // 网络/连接/超时异常 → 归一化（client 不做重试，调用方降级）
      const detail = exc instanceof Error ? exc.message : String(exc);
      throw new BillionsApiError(`亿信 API 请求失败：${detail}`);
    }
    let data: unknown = null;
    try {
      data = await resp.json();
    } catch {
      data = null; // 非 JSON body → 按无 body 归一化（对齐 Python ValueError 分支）
    }
    // JSON dict 判定（对齐 Python isinstance(data, dict)）；非 dict → null
    const dataObj =
      typeof data === 'object' && data !== null && !Array.isArray(data)
        ? (data as Record<string, unknown>)
        : null;
    if (resp.status < 200 || resp.status >= 300) {
      // 例外通道（见 absorb 参数）：体里带可操作分支信息时交给调用方处理。
      if (dataObj !== null && absorb?.(resp.status, dataObj)) return dataObj;
      // 错误体形态不统一（见 parseErrorBody）：旧实现只读 error/code，网关
      // 拒绝型 403 于是降级成 “HTTP 403” 一句空话，丢掉唯一有用的原因。
      const { code, message } = parseErrorBody(dataObj);
      const detail = code ?? message;
      throw new BillionsApiError(
        `亿信 API 错误：HTTP ${resp.status}${detail ? `（${detail}）` : ''}`,
        code,
        resp.status,
      );
    }
    if (dataObj === null || dataObj['success'] === false) {
      // HTTP 2xx 仅表示已处理；业务成败看 success（twitter 上游超时即
      // HTTP 200 + success:false，research 语义）。
      const { code, message } = parseErrorBody(dataObj);
      throw new BillionsApiError(
        `亿信 API 业务失败：${code ?? message ?? 'success=false'}`,
        code,
        resp.status,
      );
    }
    return dataObj;
  }

  /** fin-db 自然语言金融问数（v1，auto 路由；客户端超时 120s）。
   *
   * @param query 自然语言问题（1-2000 字符）
   * @param dataSources 默认 "auto"；枚举 `A股财务行情数据库` / `海外财务行情数据库` / `宏观行业数据库`
   * @param mode fast / deep（缺省不传 → 服务端默认 fast）；deep 更深推理，耗时更长
   * @return 响应 JSON dict（``result[].content`` 为 Markdown 表格）
   * @throws BillionsApiError 失败归一化（调用方降级）
   */
  async finDb(
    query: string,
    dataSources?: string | string[] | null,
    mode?: 'fast' | 'deep' | null,
  ): Promise<Record<string, unknown>> {
    const payload: Record<string, unknown> = { query, data_sources: dataSources ?? 'auto' };
    if (mode) payload['mode'] = mode;
    return this._post(_FIN_DB_PATH, payload, FIN_DB_TIMEOUT);
  }

  /** search 检索（v2；source 枚举 web/academic/image/video/announcement/
   * report/expert）。timeout 按档位 fast 25s / advanced 70s / expert 120s
   * （未知档位回退 fast）。
   *
   * @return 响应 JSON dict（``result[0].content[]`` 为
   *   title/link/snippet/date/extra 条目列表）
   * @throws BillionsApiError 失败归一化（调用方降级）
   */
  async search(query: string, opts: SearchOptions = {}): Promise<Record<string, unknown>> {
    const payload: Record<string, unknown> = {
      query,
      source: opts.source ?? 'web',
      search_mode: opts.searchMode ?? 'fast',
      count: opts.count ?? 10,
    };
    if (opts.timeRange) payload['time_range'] = opts.timeRange;
    // 12-13 新增可选面（全部缺省不传 → payload 形状与旧版逐字一致）
    if (opts.timeoutSeconds !== undefined && opts.timeoutSeconds !== null) {
      payload['timeout'] = opts.timeoutSeconds;
    }
    if (opts.contentType) payload['content_type'] = opts.contentType;
    if (opts.channel) payload['channel'] = opts.channel;
    if (opts.publishedAfter) payload['published_after'] = opts.publishedAfter;
    if (opts.publishedBefore) payload['published_before'] = opts.publishedBefore;
    const mode = opts.searchMode ?? 'fast';
    const timeoutMs = _MODE_TIMEOUTS[mode] ?? _MODE_TIMEOUTS['fast'];
    return this._post(_SEARCH_PATH, payload, timeoutMs);
  }

  /** twitter 检索（v2/twitter/search，三档深度同 search）。
   *
   * @return 响应 JSON dict（``result[0].content[]`` 为
   *   title("@user: " 前缀)/link/snippet/date/extra{username, view_count} 条目列表）
   * @throws BillionsApiError 失败归一化（上游超时 → HTTP 200 + success:false，同样归一化）
   */
  async twitterSearch(query: string, opts: TwitterSearchOptions = {}): Promise<Record<string, unknown>> {
    const payload: Record<string, unknown> = {
      query,
      search_mode: opts.searchMode ?? 'fast',
      count: opts.count ?? 10,
    };
    const mode = opts.searchMode ?? 'fast';
    const timeoutMs = _MODE_TIMEOUTS[mode] ?? _MODE_TIMEOUTS['fast'];
    return this._post(_TWITTER_PATH, payload, timeoutMs);
  }

  /** fetch 网页全文 / 平台文档全文（v2；url 与 docId 互斥，二选一；只传非空字段）。
   *
   * 12-13 开放范围变化：平台文档 doc_id 现覆盖 announcement（公告）、
   * report（研报）、meeting（会议纪要，兼容别名 expert 按 meeting 校验/返回）；
   * 社交平台 doc_id（twitter/weibo/zhihu/wechat_mp/... 见 FetchDocOptions.source）
   * 同样可用。**docId 请求必须同时传 source**（上游强制，缺 → 422）。
   * url 与 docId 都传/都不传 → 上游 422（INVALID_ARGUMENT），client 不做本地校验
   * （薄包装，归一化为 BillionsApiError）。
   *
   * @return 响应 JSON dict（content 为 Markdown，分页前缀 [Page N/M]；
   *   pages/total_pages/total_chars/truncated）
   * @throws BillionsApiError 失败归一化（调用方降级）
   */
  async fetchDoc(opts: FetchDocOptions = {}): Promise<Record<string, unknown>> {
    const payload: Record<string, unknown> = {};
    if (opts.url) payload['url'] = opts.url;
    if (opts.docId) payload['doc_id'] = opts.docId;
    if (opts.source) payload['source'] = opts.source;
    if (opts.keyword) payload['keyword'] = opts.keyword;
    if (opts.publicImageUrl !== undefined && opts.publicImageUrl !== null) {
      payload['public_image_url'] = opts.publicImageUrl;
    }
    if (opts.contentType) payload['content_type'] = opts.contentType;
    if (opts.channel) payload['channel'] = opts.channel;
    if (opts.page !== undefined && opts.page !== null) payload['page'] = opts.page;
    if (opts.maxChars !== undefined && opts.maxChars !== null) payload['max_chars'] = opts.maxChars;
    return this._post(_FETCH_PATH, payload, FETCH_TIMEOUT);
  }

  /** 产业图谱问数（v2/ominigraphsearch/query；同步，客户端超时 125s）。
   *
   *  响应为 `{success, code, message, data}`，data 扁平：结果表格在
   *  `data.columns` + `data.rows`（不是 data.table），另带
   *  `data.status`（ok / clarification_needed / unsupported / rejected / failed）
   *  与可选 `data.graph`。
   *
   *  **非 2xx 的例外**：`clarification_needed`（422 / 42201，实体歧义）与
   *  `unsupported`（422 / 42202，超出图谱范围）都带可操作信息（`data.candidates`
   *  / `data.message`）—— 丢弃就只能盲目重问。因此这两类 422 原样返回 body
   *  交调用方格式化（absorb 通道），其余错误照常归一化。
   *
   *  @return 响应 JSON dict（含 data.status 字段 —— 调用方必须先看它）
   *  @throws BillionsApiError 失败归一化（调用方降级）
   */
  async ominigraphSearch(
    question: string,
    opts: IndustryGraphOptions = {},
  ): Promise<Record<string, unknown>> {
    const payload: Record<string, unknown> = {
      question,
      // 服务端不传 module 时默认 supply，对 agent 太窄 → 显式 auto 路由。
      module: opts.module ?? 'auto',
    };
    if (opts.reportPeriod) payload['report_period'] = opts.reportPeriod;
    if (opts.limit !== undefined && opts.limit !== null) payload['limit'] = opts.limit;
    if (opts.includeGraph !== undefined && opts.includeGraph !== null) {
      payload['include_graph'] = opts.includeGraph;
    }
    return this._post(_OMINIGRAPH_PATH, payload, OMINIGRAPH_TIMEOUT, (status, data) => {
      if (status !== 422) return false;
      const inner = data?.['data'];
      if (typeof inner !== 'object' || inner === null || Array.isArray(inner)) return false;
      const st = (inner as Record<string, unknown>)['status'];
      return st === 'clarification_needed' || st === 'unsupported';
    });
  }

  /** 金融实体抽取与归一化对齐（v2/findataea/extract_and_align；超时 300s）。
   *
   *  响应包封为 `{success, result, code, message}`。与其它端点不同：**成功判定
   *  不只看 success** —— 规范要求 HTTP 2xx 且 code == 200 且 result 为数组才算
   *  成功（`result: []` 是合法空结果，仍计费）。本方法就地做这三条校验，
   *  不合规即抛错，避免把业务失败当空结果交给模型。
   *
   *  @return 响应 JSON dict（result[] 为 {type, mention, norm[]} 实体项）
   *  @throws BillionsApiError 失败归一化（调用方降级）
   */
  async extractAndAlign(
    query: string,
    opts: ExtractAlignOptions = {},
  ): Promise<Record<string, unknown>> {
    const payload: Record<string, unknown> = { query };
    if (opts.entityList && opts.entityList.length) payload['entity_list'] = opts.entityList;
    if (opts.modelName) payload['model_name'] = opts.modelName;
    const data = await this._post(_FINDATAEA_PATH, payload, FINDATAEA_TIMEOUT);
    // code 缺失时不当作失败（实测成功响应带 success:true 且可能无 code 字段）。
    const code = data['code'];
    if (code !== undefined && code !== null && String(code) !== '200') {
      const msg = data['message'];
      throw new BillionsApiError(
        `亿信 API 业务失败：${typeof msg === 'string' && msg ? msg : String(code)}`,
        String(code),
        200,
      );
    }
    if (!Array.isArray(data['result'])) {
      throw new BillionsApiError('亿信 API 业务失败：result 非数组', null, 200);
    }
    return data;
  }
}
