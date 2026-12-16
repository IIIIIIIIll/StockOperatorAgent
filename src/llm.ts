// LLM 工厂 —— 移植自 Python core/llms/llm_factory.py
// 三键必填强校验（缺任一构造即抛错）+ base_url http(s) 前缀校验；
// 可选 LLM_REASONING_EFFORT。seed 对齐 Python 114514。
import { ChatOpenAI } from '@langchain/openai';
import { envValue } from './env.ts';
import { error as logError, info, warn } from './log.ts';
import { fetchWithTimeout, readBodyWithTimeout } from './yahoo/yahooClient.ts';

const REQUIRED = ['LLM_API_KEY', 'LLM_MODEL', 'LLM_BASE_URL'] as const;
/** Base URL 前缀不合法的唯一文案 —— `readLlmEnv`（构造）与 `llmBaseUrlError`（面板/探测）
 *  同一条。两份字面量并存时改动只会落到一处（本条原为“同一句文案”的口头约定）。 */
const LLM_BASE_URL_ERROR = 'LLM_BASE_URL 必须以 http:// 或 https:// 开头';
/** R5-17:可达性探测单次请求/响应体超时 —— 上游卡住时 Settings 保存按钮
 *  不能长期停在 checking。 */
const LLM_PROBE_TIMEOUT_MS = 20_000;
const LLM_ENV_KEYS = ['LLM_API_KEY', 'LLM_MODEL', 'LLM_BASE_URL', 'LLM_REASONING_EFFORT'] as const;

/** 缺省 env 来源（envValue 逐键读取,typeof process 守卫单点）——优先级:
 *  构造注入 env > envValue > 默认。 */
function defaultLlmEnv(): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const k of LLM_ENV_KEYS) out[k] = envValue(k);
  return out;
}

export class MissingLlmConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MissingLlmConfigError';
  }
}

export interface LlmConfig {
  apiKey: string;
  model: string;
  baseUrl: string;
  reasoningEffort?: string;
}

/** 读环境变量 → 配置；缺键/坏 base_url → MissingLlmConfigError（消息点名缺失键）。
 *  env 注入优先（测试）；缺省 → envValue 逐键读取（env.ts 单点）。 */
export function readLlmEnv(env?: Record<string, string | undefined>): LlmConfig {
  const e = env ?? defaultLlmEnv();
  // 先净化再校验:粘贴/输入法带入的 NUL/控制字符必须先剥掉,否则
  // `\u0000https://…` 会被前缀校验误拒(C8),与 llmBaseUrlError 同口径。
  const value = (name: string): string => sanitizeLlmValue(e[name] ?? '');
  const missing = REQUIRED.filter((name) => !value(name));
  if (missing.length) {
    throw new MissingLlmConfigError(
      `缺少 LLM 配置：${missing.join(' / ')}（详见 .env.example）`,
    );
  }
  const baseUrl = value('LLM_BASE_URL');
  if (!/^https?:\/\//.test(baseUrl)) {
    throw new MissingLlmConfigError(LLM_BASE_URL_ERROR);
  }
  const cfg: LlmConfig = {
    apiKey: value('LLM_API_KEY'),
    model: value('LLM_MODEL'),
    baseUrl,
  };
  const effort = value('LLM_REASONING_EFFORT');
  if (effort) cfg.reasoningEffort = effort;
  return cfg;
}

/** 配置字符串净化:剥控制字符(含粘贴/输入法带入的 NUL `\u0000`)与首尾空白。
 *  实测(2026-11-04,安卓模拟器):Base URL 尾部夹一个 NUL → 键/路径/模型都对,
 *  但 undici(web/Node) 回 400、OkHttp(RN) 回 404,表面看像「路径或模型不存在」，
 *  用户无从自行诊断。三键共用这一道净化(键/模型/URL 同一来源、同一风险)。 */
export function sanitizeLlmValue(v: string): string {
  let out = '';
  for (const ch of v) {
    const code = ch.codePointAt(0) ?? 0;
    if (code > 0x1f && code !== 0x7f) out += ch;
  }
  return out.trim();
}

/** 构造 OpenAI 兼容 LLM(全库唯一 ChatOpenAI 构造点,对齐 Python make_llm)。
 *  proxyBase:浏览器同源代理前缀(如 '/llm-proxy/v1')——baseURL 指向代理,
 *  真实端点经 X-LLM-Base 头透传(绕开 CORS;Node/真机不传则直连)。 */
export function createLlm(cfg: LlmConfig, opts?: { proxyBase?: string }): ChatOpenAI {
  // 直接调用方(非设置面板)也吃同一道净化:配置里夹控制字符不得逃进请求 URL
  const model = sanitizeLlmValue(cfg.model);
  const apiKey = sanitizeLlmValue(cfg.apiKey);
  const baseUrl = sanitizeLlmValue(cfg.baseUrl);
  const viaProxy = !!opts?.proxyBase;
  // S6:远程模式(server HOST=0.0.0.0 非回环)要求 X-SOA-Token == SOA_ACCESS_TOKEN。
  // 直接成员访问(EXPO_PUBLIC_* 内联契约,architecture 契约 6 豁免);未设 → 不带头。
  const soaToken = process.env.EXPO_PUBLIC_SOA_ACCESS_TOKEN;
  return new ChatOpenAI({
    model,
    apiKey,
    // 2026-11-09 巡检 P1-2:AsyncCaller 默认 maxRetries=6,叠上 retry.ts 的 3 次
    // → 单节点最坏 21 次请求,且内层重发完整 prompt、对外完全不可见(无日志无
    // onRetry)。钉成 0 让 retry.ts 成为唯一重试权威(它带日志与 roleStatus)。
    maxRetries: 0,
    configuration: {
      baseURL: viaProxy ? opts.proxyBase : baseUrl,
      // 不设 timeout:基本面分析师长 prompt/长生成可达数分钟(Python 版
      // 同语义);超时会误杀正常生成
      ...(viaProxy
        ? {
            defaultHeaders: {
              'X-LLM-Base': baseUrl,
              ...(soaToken ? { 'X-SOA-Token': soaToken } : {}),
            },
          }
        : {}),
    },
    // Python 侧 seed=114514 为供应商兼容参数;JS ChatOpenAIFields 无 seed,
    // 经 modelKwargs 透传 OpenAISDK 自定义字段
    modelKwargs: { seed: 114514 },
    ...(cfg.reasoningEffort ? { reasoningEffort: cfg.reasoningEffort } : {}),
  });
}

/** make_llm 等价：读 env → createLlm。env 注入优先；缺省 → envValue 逐键。 */
export function makeLlm(env?: Record<string, string | undefined>): ChatOpenAI {
  return createLlm(readLlmEnv(env));
}

// ─── 模型可达性探测 ─────────────────────────────────────────────────────────
// 归属：一次真实的 chat/completions 调用 = DP6「怎么发一次模型请求」。
// 2026-11-29 之前这段实现在 app/lib/settings.ts（DP11）里，与 createLlm 各自维护
// 代理路径、X-SOA-Token 门头与错误分类 —— 两套传输，改一处不会提醒另一处。
// 现在实现单点在这里：设置面板把探测函数当参数收下并画出来（拿到的是值），
// 不再自己发这一枪。

export interface ReachabilityResult {
  ok: boolean;
  latencyMs: number;
  message: string;
}

/** CR-37：Base URL 必须带 http(s):// —— 与 readLlmEnv 同一句文案、同一道门。
 *  面板/探测先过此门，避免存进一个到分析时才炸的值（真机报底层 TypeError）。 */
export function llmBaseUrlError(baseUrl: string): string | null {
  const v = sanitizeLlmValue(baseUrl);
  if (!v) return null; // 空值由三键齐全门负责
  return /^https?:\/\//.test(v) ? null : LLM_BASE_URL_ERROR;
}

/** LLM 可达性监测：POST 最小 chat/completions（ping 消息 + max_tokens:64）验证
 *  连通 + 认证 + 推理链路——属真实计费调用，预算刻意压到最小（max_tokens 16 实测
 *  回复为空，故取 64）。不用 GET {baseUrl}/models：它只证明端点可达与认证，覆盖
 *  不到 chat/completions 推理链路（本函数以 chat 2xx 响应为通过判据，见
 *  classifyChatResponse）。同源 /llm-proxy 优先（绕开浏览器 CORS），代理不可用再
 *  回退直连；浏览器 CORS 限制下直连 fetch 可能失败——按错误消息如实展示。 */
export async function probeLlmReachability(cfg: LlmConfig): Promise<ReachabilityResult> {
  const baseError = llmBaseUrlError(cfg.baseUrl);
  if (baseError) {
    warn(`LLM 可达性检测跳过:${baseError}`);
    return { ok: false, latencyMs: 0, message: baseError };
  }
  const base = sanitizeLlmValue(cfg.baseUrl).replace(/\/+$/, '');
  // R-04：可达性检测也是净化入口 —— Authorization 头直接拼 key 时不能只 trim，
  // 粘贴带入的 NUL/控制字符会被 undici/OkHttp 拒（400/404），UI 却显示「不可达」。
  const key = sanitizeLlmValue(cfg.apiKey);
  const model = sanitizeLlmValue(cfg.model);
  if (!base || !key || !model) {
    warn(`LLM 可达性检测跳过:三键不齐`);
    return { ok: false, latencyMs: 0, message: '三键不齐,无法检测' };
  }
  let host = base;
  try {
    host = new URL(base).host;
  } catch {
    /* 保留原文 */
  }
  info(`LLM 可达性检测(同源代理提问):${host} model=${model}`);
  const t0 = Date.now();
  const payload = {
    base,
    model,
    messages: [{ role: 'user', content: 'ping' }],
    max_tokens: 64, // reasoning 模型会消耗部分预算(max_tokens 16 实测回复为空)
  };
  // 1) 同源代理优先（dev server / server.mjs 都有 /llm-proxy）——绕开浏览器
  //    CORS，拿到真实服务端响应；代理本身不可用（纯静态 server）再回退直连
  try {
    // S6：远程模式（server HOST=0.0.0.0 非回环）要求 X-SOA-Token == SOA_ACCESS_TOKEN。
    // 直接成员访问（EXPO_PUBLIC_* 内联契约，与 createLlm 同款）；未设 → 不带头。
    // Authorization 仍是 LLM 供应商 key（代理透传上游），与门头互不干扰。
    const soaToken = process.env.EXPO_PUBLIC_SOA_ACCESS_TOKEN;
    const viaProxy = await fetchWithTimeout(
      fetch,
      '/llm-proxy/chat/completions',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${key}`,
          ...(soaToken ? { 'X-SOA-Token': soaToken } : {}),
        },
        body: JSON.stringify(payload),
      },
      LLM_PROBE_TIMEOUT_MS,
      'LLM',
    );
    // F19：仅当代理「缺失/不可达」才回退直连 —— 判据：fetch 拒绝（无服务），或
    // 响应非代理产物（纯静态托管：SPA fallback 200 HTML / 404 文本；代理恒回
    // JSON）。上游 401/404/429/502 的 JSON 透传是**真实 LLM 应答**，必须
    // classify 展示（如 404 → 「Base URL 缺 /v1」），不再误判为「代理缺失」。
    if ((viaProxy.headers.get('content-type') ?? '').includes('application/json')) {
      return await classifyChatResponse(viaProxy, host, model, Date.now() - t0);
    }
    warn(`LLM 代理不可用(HTTP ${viaProxy.status} 非 JSON 响应)——回退浏览器直连`);
  } catch {
    warn('LLM 代理不可达——回退浏览器直连');
  }
  try {
    const resp = await fetchWithTimeout(
      fetch,
      `${base}/chat/completions`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify(payload),
      },
      LLM_PROBE_TIMEOUT_MS,
      'LLM',
    );
    return await classifyChatResponse(resp, host, model, Date.now() - t0);
  } catch (err) {
    const ms = Date.now() - t0;
    const msg = err instanceof Error ? err.message : String(err);
    logError(`LLM 不可达:${host}(${ms}ms)——${msg}`);
    return {
      ok: false,
      latencyMs: ms,
      message: msg.includes('fetch')
        ? `浏览器请求失败(CORS 或网络不可达)——本环境无 /llm-proxy 代理(请用 npx expo start 或 node server.mjs 启动)。`
          + 'Node/真机 App 无此限制(`npm run probe` 可直连验证)'
        : msg,
    };
  }
}

/** 本代理自己的拒绝信封（`{error: "中文串"}`）——与上游认证失败区分。
 *  2026-11-04 实证：代理 SSRF 拒绝曾与 key 错误合流成「认证失败」。 */
function proxyRejection(resp: Response, text: string): string | null {
  // R-27：只认代理自己的标记头 —— 上游 401 也用 {error:"..."} 形状，纯形状判别
  // 会把上游认证失败误标「代理拒绝」并丢掉「检查 API Key」提示。
  if (resp.headers.get('x-soa-proxy-reject') !== '1') return null;
  try {
    const data = JSON.parse(text) as { error?: unknown };
    return typeof data.error === 'string' && data.error !== '' ? data.error : null;
  } catch {
    return null;
  }
}

/** 上游错误摘要：`{error:{code,message}}` / `{message}` / 纯文本 → 一行简短串。 */
function errorDetail(text: string): string {
  try {
    const data = JSON.parse(text) as { error?: unknown; message?: unknown };
    const e = data.error;
    if (e && typeof e === 'object') {
      const o = e as { code?: unknown; message?: unknown };
      const parts = [o.code, o.message].filter((x): x is string => typeof x === 'string' && x !== '');
      if (parts.length) return parts.join(': ').slice(0, 160);
    }
    if (typeof data.message === 'string') return data.message.slice(0, 160);
  } catch {
    /* 非 JSON：走下方纯文本截断 */
  }
  return text.replace(/\s+/g, ' ').trim().slice(0, 160);
}

/** chat 响应分类：成功解析回复内容展示；失败按状态码给原因。 */
// 导出供单测（401/403 分流：代理拒绝 vs 上游认证失败；上游错误体不再丢弃）。
export async function classifyChatResponse(
  resp: Response,
  host: string,
  model: string,
  ms: number,
): Promise<ReachabilityResult> {
  let text: string;
  try {
    text = await readBodyWithTimeout(() => resp.text(), LLM_PROBE_TIMEOUT_MS, 'LLM');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logError(`LLM 响应体读取失败:${host}(${ms}ms)——${msg}`);
    return { ok: false, latencyMs: ms, message: msg };
  }
  if (resp.ok) {
    try {
      const data = JSON.parse(text) as { choices?: Array<{ message?: { content?: string } }> };
      // R5-16:HTTP 200 合法 JSON 但无 choices（`{}` / `{"error":...}`）不是可用的
      // chat 应答 —— 旧实现返回 ok:true，面板显示可达但实际拿不到回复。
      if (!Array.isArray(data.choices) || data.choices.length === 0) {
        logError(`LLM 200 但响应缺少 choices:${host} ${ms}ms——检查 Base URL 是否含 /v1 或端点是否 OpenAI 兼容`);
        return {
          ok: false,
          latencyMs: ms,
          message: `${ms}ms,响应缺少 choices——请检查 Base URL 是否含 /v1 或是否为 OpenAI 兼容接口`,
        };
      }
      const reply = (data.choices[0]?.message?.content ?? '').trim();
      info(`LLM 可达且真实回复:${host} ${ms}ms 回复「${reply.slice(0, 40)}」`);
      return { ok: true, latencyMs: ms, message: `${ms}ms,回复:「${reply.slice(0, 60) || '(空)'}」` };
    } catch {
      // HTTP 200 但 body 非 JSON(SPA/门户/错误页兜底 200)→ 不是可用的 chat
      // 端点,后续调用必败;判不可达并提示检查 /v1(R4-24)。
      logError(`LLM 200 但响应非 JSON:${host} ${ms}ms——检查 Base URL 是否含 /v1 或指向了网页门户`);
      return {
        ok: false,
        latencyMs: ms,
        message: `${ms}ms,响应非 JSON——请检查 Base URL 是否含 /v1（或是否指向网页/门户）`,
      };
    }
  }
  if (resp.status === 401 || resp.status === 403) {
    // 代理自身的策略拒绝（SSRF/Origin/token）→ 直接透传原因，不误导成 key 错误
    const rejection = proxyRejection(resp, text);
    if (rejection) {
      logError(`LLM 代理拒绝 ${host} HTTP ${resp.status}(${ms}ms)——${rejection}`);
      return { ok: false, latencyMs: ms, message: `代理拒绝(HTTP ${resp.status}):${rejection}` };
    }
    const detail = errorDetail(text);
    logError(`LLM 可达但认证失败:${host} HTTP ${resp.status}(${ms}ms)${detail ? `——${detail}` : '——检查 API Key'}`);
    return {
      ok: false,
      latencyMs: ms,
      message: `认证失败(HTTP ${resp.status})——检查 API Key${detail ? `(上游:${detail})` : ''}`,
    };
  }
  if (resp.status === 404) {
    logError(`LLM 提问 404:${host}(${ms}ms)——Base URL 缺 /v1 或模型名 ${model} 不存在`);
    return { ok: false, latencyMs: ms, message: `端点/模型不存在(404)——检查 Base URL 是否含 /v1 或模型名是否正确` };
  }
  if (resp.status === 429) {
    logError(`LLM 限流:${host} HTTP 429(${ms}ms)`);
    return { ok: false, latencyMs: ms, message: `限流(HTTP 429)——稍后重试` };
  }
  logError(`LLM 提问 HTTP ${resp.status}:${host}(${ms}ms)${text.slice(0, 120)}`);
  return { ok: false, latencyMs: ms, message: `HTTP ${resp.status}:${text.slice(0, 80)}` };
}
