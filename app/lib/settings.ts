// 设置状态 —— 对齐 Python display.py 四节(模型密钥/LangSmith/能力开关/调用上限)
// 持久化 settingsStore(web:localStorage;RN:expo-file-system 沙盒文件);
// 开关经 switchesToCapabilities → setCapabilitySwitches 显式注入
// (src/switches.ts,语义 enabled;消费点惰性读 config——process.env 零写入)。
import { sanitizeLlmValue, type LlmConfig } from '../../src/llm.ts';
import * as settingsStore from './settingsStore.ts';
import { info, warn, error as logError } from '../../src/log.ts';
import { BILLIONS_DEFAULT_MAX } from '../../src/billionsTools.ts';
import { normalizeMaxCalls, WEB_SEARCH_DEFAULT_MAX_CALLS, WEB_SEARCH_MAX_CALLS_LIMIT, type CapabilitySwitches } from '../../src/switches.ts';

export interface SwitchState {
  tdxMcp: boolean; // TDX MCP(实时市场情报)
  webSearch: boolean; // 联网搜索
  billionsMaster: boolean; // 亿信总闸
  findb: boolean; // 金融问数
  search: boolean; // 搜索
  twitter: boolean; // 社交平台
  fetch: boolean; // 数据抓取
  analyst: boolean; // 信息面分析师
}

export interface CapsState {
  webSearchMax: number; // 联网搜索单次分析上限(默认 5)
  searchMax: number; // 默认 3
  twitterMax: number; // 默认 2
  fetchMax: number; // 默认 3
}

export interface KeysState {
  llmApiKey: string;
  llmModel: string;
  llmBaseUrl: string;
  tdxApiKey: string;
  billionsApiKey: string;
  langsmithKey: string;
  langsmithProject: string;
  langsmithTracing: boolean;
}

export interface SettingsState {
  switches: SwitchState;
  caps: CapsState;
  keys: KeysState;
}

const DEFAULT_SWITCHES: SwitchState = {
  tdxMcp: true, webSearch: true, billionsMaster: true,
  findb: true, search: true, twitter: true, fetch: true, analyst: true,
};

// caps 默认值单一来源 = billionsTools.BILLIONS_DEFAULT_MAX（UI 面板默认与
// env/内部兜底同一份；换默认只改 src/billionsTools.ts 一处）。
const DEFAULT_CAPS: CapsState = {
  webSearchMax: WEB_SEARCH_DEFAULT_MAX_CALLS,
  searchMax: BILLIONS_DEFAULT_MAX.SEARCH,
  twitterMax: BILLIONS_DEFAULT_MAX.TWITTER,
  fetchMax: BILLIONS_DEFAULT_MAX.FETCH,
};

/** caps 归一:越界/非整数 → 对应默认值,与运行时 normalizeMaxCalls 同口径。
 *  否则会出现「面板存 54、实际静默按 5 执行」的显示/生效不一致。 */
function sanitizeCaps(caps: CapsState): CapsState {
  return {
    webSearchMax: normalizeMaxCalls(caps.webSearchMax, DEFAULT_CAPS.webSearchMax),
    searchMax: normalizeMaxCalls(caps.searchMax, DEFAULT_CAPS.searchMax),
    twitterMax: normalizeMaxCalls(caps.twitterMax, DEFAULT_CAPS.twitterMax),
    fetchMax: normalizeMaxCalls(caps.fetchMax, DEFAULT_CAPS.fetchMax),
  };
}

/** switches 归一（评审 2026-11-19 S3）：只接受 boolean。盘上手改成 `"false"`
 *  是 truthy 字符串，直接展开合并会让该能力**静默开启**；未知键也在读入时丢弃
 *  （与 keys 同口径：否则会被展开写回，用户再也清不掉）。 */
function sanitizeSwitches(persisted: unknown): SwitchState {
  const out: SwitchState = { ...DEFAULT_SWITCHES };
  if (typeof persisted !== 'object' || persisted === null) return out;
  const rec = persisted as Record<string, unknown>;
  for (const name of Object.keys(out) as Array<keyof SwitchState>) {
    if (typeof rec[name] === 'boolean') out[name] = rec[name] as boolean;
  }
  return out;
}

const DEFAULT_KEYS: KeysState = {
  llmApiKey: '', llmModel: '', llmBaseUrl: '',
  tdxApiKey: '', billionsApiKey: '',
  langsmithKey: '', langsmithProject: '', langsmithTracing: false,
};

export function defaultSettings(): SettingsState {
  return { switches: { ...DEFAULT_SWITCHES }, caps: { ...DEFAULT_CAPS }, keys: { ...DEFAULT_KEYS } };
}

export function loadSettings(): SettingsState {
  const d = defaultSettings();
  let loaded = d;
  try {
    const raw = settingsStore.load();
    if (raw) {
      const p = JSON.parse(raw) as Partial<SettingsState>;
      // 2026-11-19:只接受当前 KeysState 已知键 —— 已删数据源(如 finnhubApiKey)
      // 的旧盘值必须在读入时剔除。原因:下面用对象展开合并,未知键会原样进内存
      // 并在下次保存时被展开写回;而面板已无对应输入框 → 用户再也无法清除那段
      // 明文密钥(设置文件是明文落盘,见 settingsStore 注释)。
      const persisted = (p.keys ?? {}) as Record<string, unknown>;
      const savedKeys: Record<string, unknown> = {};
      for (const name of Object.keys(d.keys)) {
        // `in` 对原始值直接抛 TypeError（盘上 {"keys":"x"} 就够）——旧实现在
        // 下面的裸 catch 里被吞成「全部设置回默认」，明码 Key 一起丢（评审 2026-11-19 S4）。
        if (typeof persisted === 'object' && persisted !== null && name in persisted) {
          savedKeys[name] = persisted[name];
        }
      }
      loaded = {
        switches: sanitizeSwitches(p.switches),
        caps: sanitizeCaps({ ...d.caps, ...(p.caps ?? {}) }),
        keys: { ...d.keys, ...(savedKeys as Partial<KeysState>) },
      };
    }
  } catch (err) {
    // 阀值降级但必须留痕：静默回默认值会让用户明码 Key 无提示消失，
    // 下一次 saveSettings 再把空默认值写回盘（error-handling.md 反模式）。
    warn(`设置读取失败，已回落默认值（盘上文件未改动，检查 soa-settings.json）:${err instanceof Error ? err.message : String(err)}`);
  }
  // 环境变量兜底:EXPO_PUBLIC_LLM_* 由 Expo 注入(浏览器/构建时),
  // 面板未保存的键从 env 补齐——对齐 Python 读 .env 的配置语义。
  // 注意:必须**直接** process.env.EXPO_PUBLIC_LLM_* 成员访问——babel-preset-expo
  // 只在 release 构建时静态内联直接访问,别名读取(如 const env = process.env)
  // 逃逸内联,release 运行时 process.env 无该键 → 三键缺失(2026-08-15 实测)。
  const k = loaded.keys;
  if (!k.llmApiKey && process.env.EXPO_PUBLIC_LLM_API_KEY) k.llmApiKey = process.env.EXPO_PUBLIC_LLM_API_KEY;
  if (!k.llmModel && process.env.EXPO_PUBLIC_LLM_MODEL) k.llmModel = process.env.EXPO_PUBLIC_LLM_MODEL;
  if (!k.llmBaseUrl && process.env.EXPO_PUBLIC_LLM_BASE_URL) k.llmBaseUrl = process.env.EXPO_PUBLIC_LLM_BASE_URL;
  return loaded;
}

/** 三键状态摘要(日志用):掩码展示已配置值,点名缺失键。 */
export function describeLlmKeys(keys: KeysState): string {
  // #100:恒掩码 —— ≤8 字符键整体打印等于明文泄露;短键取前 2 字符 + 省略号
  const mask = (v: string): string => (v.length > 8 ? `${v.slice(0, 4)}…${v.slice(-4)}` : `${v.slice(0, 2)}…`);
  const parts = [
    `LLM_API_KEY=${keys.llmApiKey ? `${mask(keys.llmApiKey)} ✓` : '✗ 缺失'}`,
    `LLM_MODEL=${keys.llmModel ? `${keys.llmModel} ✓` : '✗ 缺失'}`,
    `LLM_BASE_URL=${keys.llmBaseUrl ? `${keys.llmBaseUrl} ✓` : '✗ 缺失'}`,
  ];
  return parts.join(', ');
}

export function saveSettings(s: SettingsState): boolean {
  // 落盘前净化字符串键:控制字符(含粘贴带入的 NUL)不写进设置文件 —— 否则
  // 下次启动读回的 Base URL 仍带毒(11-04 安卓实测:尾部 NUL → 请求 400/404)
  const clean = (v: string): string => sanitizeLlmValue(v);
  const keys = s.keys;
  const sanitized: SettingsState = {
    ...s,
    caps: sanitizeCaps(s.caps),
    keys: {
      ...keys,
      llmApiKey: clean(keys.llmApiKey),
      llmModel: clean(keys.llmModel),
      llmBaseUrl: clean(keys.llmBaseUrl),
      tdxApiKey: clean(keys.tdxApiKey),
      billionsApiKey: clean(keys.billionsApiKey),
      langsmithKey: clean(keys.langsmithKey),
      langsmithProject: clean(keys.langsmithProject),
    },
  };
  // P2(评审 2026-11-09):写失败必须留痕 —— 否则用户以为存上了,下次启动静默回落
  // 默认值(空 key → demoLlm 演示模式),且日志里一个字都没有。
  if (!settingsStore.save(JSON.stringify(sanitized))) {
    logError('设置保存失败(配额/只读存储/文件系统未就绪):本次修改重启后会丢失');
    return false;
  }
  return true;
}

/** 网页搜索次数上限的**唯一**夹值口径。
 *
 *  2026-11-28(FR11×DP9):原实现在 app/screens/SettingsPanel.tsx 的 updateCap 里
 *  (`Math.min(LIMIT, Math.max(1, Math.floor(value)))`)。夹值边界是**持久化语义**
 *  (什义值允许被写进设置文件),不是屏幕的绘制细节 —— 第二个写入口(桌面壳/导入)
 *  出现时会重复一遍且大概率写成另一个范围,所以收到域层来。 */
export function clampWebSearchCalls(value: number): number | null {
  if (!Number.isFinite(value)) return null;
  return Math.min(WEB_SEARCH_MAX_CALLS_LIMIT, Math.max(1, Math.floor(value)));
}

/** 面板「保存」的提交结果。ok=false 时 message 可直接当提示文案。 */
export type SettingsCommit =
  | { ok: true }
  | { ok: false; reason: 'incomplete-keys' | 'invalid-base-url' | 'write-failed'; message: string };

/** 提交(校验 + 落盘 + 回报)。
 *
 *  2026-11-28(FR11×DP9):这段判断原先散在 app/screens/SettingsPanel.tsx 的
 *  `saveAndCheck` 里(`if (!keysComplete) return; if (baseUrlError) {...} saveSettings(...)`)。
 *  「什么时候算可以落盘、落盘失败了算不算保存成功」是设置域的全部职责 —— 屏幕只该
 *  把结果画出来。移到这里的另一个好处:它是纯函数,可以在 Node 里测(屏幕上那版
 *  只能靠跑 Expo 才能验)。
 *
 *  平台语义差异(如实声明,不掩盖):web / Android / iOS 的 save() 是同步真实回写,
 *  `write-failed` 能真的触发;桌面壳经 Electron IPC 异步落盘(setItem 只能返回
 *  「已入队」),那里拿不到持久化结论 —— 失败仍然只在主进程日志里。这是平台限制,不是
 *  本函数能补的:要真结论得改桥面为 ack 往返,那是另一个契约。 */
export function commitSettings(s: SettingsState): SettingsCommit {
  const miss = missingLlmKeys(s.keys);
  if (miss.length > 0) {
    return { ok: false, reason: 'incomplete-keys', message: `缺少 ${miss.join(' / ')},未保存` };
  }
  // CR-37:scheme 不合法时不保存、不请求——文案与 src/llm.ts 同源
  const urlError = llmBaseUrlError(s.keys.llmBaseUrl);
  if (urlError) return { ok: false, reason: 'invalid-base-url', message: urlError };
  if (!saveSettings(s)) {
    return { ok: false, reason: 'write-failed', message: '设置保存失败(存储只读/配额不足),本次修改重启后会丢失' };
  }
  return { ok: true };
}

/** 面板开关(语义 enabled) → 能力开关直映(与旧 DISABLED 语义取反映射等价)。
 *  消费点:App start()/onSettingsChange 调 setCapabilitySwitches(switchesToCapabilities(settings))。 */
export function switchesToCapabilities(s: SettingsState): CapabilitySwitches {
  return {
    tdxMcp: s.switches.tdxMcp,
    webSearch: s.switches.webSearch,
    webSearchMaxCalls: normalizeMaxCalls(s.caps.webSearchMax),
    billions: s.switches.billionsMaster,
    findb: s.switches.findb,
    search: s.switches.search,
    twitter: s.switches.twitter,
    fetch: s.switches.fetch,
    analyst: s.switches.analyst,
  };
}

/** LLM 三键齐 → 真 LLM;缺 → 演示 stub(门控对齐 Python _llm_configured)。 */
export function llmConfigured(keys: KeysState): boolean {
  return !!(sanitizeLlmValue(keys.llmApiKey) && sanitizeLlmValue(keys.llmModel) && sanitizeLlmValue(keys.llmBaseUrl));
}

export function toLlmConfig(keys: KeysState): LlmConfig {
  return {
    apiKey: sanitizeLlmValue(keys.llmApiKey),
    model: sanitizeLlmValue(keys.llmModel),
    baseUrl: sanitizeLlmValue(keys.llmBaseUrl),
  };
}

/** 与 Python 门控文案同语义:缺键点名。 */
export function missingLlmKeys(keys: KeysState): string[] {
  const missing: string[] = [];
  if (!keys.llmApiKey.trim()) missing.push('LLM_API_KEY');
  if (!keys.llmModel.trim()) missing.push('LLM_MODEL');
  if (!keys.llmBaseUrl.trim()) missing.push('LLM_BASE_URL');
  return missing;
}

export interface ReachabilityResult {
  ok: boolean;
  latencyMs: number;
  message: string;
}

/** LLM 可达性监测:POST 最小 chat/completions(ping 消息 + max_tokens:64)验证
 *  连通 + 认证 + 推理链路——属真实计费调用,预算刻意压到最小(max_tokens 16 实测
 *  回复为空,故取 64)。不用 GET {baseUrl}/models:它只证明端点可达与认证,覆盖
 *  不到 chat/completions 推理链路(本函数以 chat 2xx 响应为通过判据,见
 *  classifyChatResponse)。同源 /llm-proxy 优先(绕开浏览器 CORS),代理不可用再
 *  回退直连;浏览器 CORS 限制下直连 fetch 可能失败——按错误消息如实展示。 */
/** CR-37:Base URL 必须带 http(s):// —— 与 src/llm.ts createLlm 的校验同文案。
 *  面板/可达性检测先过此门,避免存进一个到分析时才炸的值(真机报底层 TypeError)。 */
export function llmBaseUrlError(baseUrl: string): string | null {
  const v = sanitizeLlmValue(baseUrl);
  if (!v) return null; // 空值由三键齐全门负责
  return /^https?:\/\//.test(v) ? null : 'LLM_BASE_URL 必须以 http:// 或 https:// 开头';
}

/** S8-6（评审 2026-11-08）：Android 发布版 manifest 未开 usesCleartextTraffic，
 *  局域网 http:// LLM 网关（隐私政策明确宣传的本地 vLLM/Ollama）会被系统拦下，
 *  而 UI 只拿到裸 `Network request failed`。这里给出唯一能指向原因与出路的提示。
 *  纯函数 + 显式 platform 入参：settings.ts 不 import react-native（vitest 友好）。 */
export function cleartextHint(baseUrl: string, platform: string): string {
  if (platform !== 'android') return '';
  if (!/^http:\/\//i.test(baseUrl.trim())) return '';
  return '\nAndroid 发布版不允许明文 HTTP：本地网关请改用 https，或通过桌面端 / adb reverse 访问。';
}

export async function checkLlmReachability(keys: KeysState): Promise<ReachabilityResult> {
  const baseError = llmBaseUrlError(keys.llmBaseUrl);
  if (baseError) {
    warn(`LLM 可达性检测跳过:${baseError}`);
    return { ok: false, latencyMs: 0, message: baseError };
  }
  const base = sanitizeLlmValue(keys.llmBaseUrl).replace(/\/+$/, '');
  // R-04:可达性检测也是净化入口 —— Authorization 头直接拼 key 时不能只 trim,
  // 粘贴带入的 NUL/控制字符会被 undici/OkHttp 拒(400/404),UI 却显示「不可达」。
  const key = sanitizeLlmValue(keys.llmApiKey);
  const model = sanitizeLlmValue(keys.llmModel);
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
  // 1) 同源代理优先(dev server / server.mjs 都有 /llm-proxy)——绕开浏览器
  //    CORS,拿到真实服务端响应;代理本身不可用(纯静态 server)再回退直连
  try {
    // S6:远程模式(server HOST=0.0.0.0 非回环)要求 X-SOA-Token == SOA_ACCESS_TOKEN。
    // 直接成员访问(EXPO_PUBLIC_* 内联契约,loadSettings 同款);未设 → 不带头。
    // Authorization 仍是 LLM 供应商 key(代理透传上游),与门头互不干扰。
    const soaToken = process.env.EXPO_PUBLIC_SOA_ACCESS_TOKEN;
    const viaProxy = await fetch('/llm-proxy/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
        ...(soaToken ? { 'X-SOA-Token': soaToken } : {}),
      },
      body: JSON.stringify(payload),
    });
    // F19:仅当代理「缺失/不可达」才回退直连 —— 判据:fetch 拒绝(无服务),或
    // 响应非代理产物(纯静态托管:SPA fallback 200 HTML / 404 文本;代理恒回
    // JSON)。上游 401/404/429/502 的 JSON 透传是**真实 LLM 应答**,必须
    // classify 展示(如 404 → 「Base URL 缺 /v1」),不再误判为「代理缺失」。
    if ((viaProxy.headers.get('content-type') ?? '').includes('application/json')) {
      return await classifyChatResponse(viaProxy, host, keys, Date.now() - t0);
    }
    warn(`LLM 代理不可用(HTTP ${viaProxy.status} 非 JSON 响应)——回退浏览器直连`);
  } catch {
    warn('LLM 代理不可达——回退浏览器直连');
  }
  try {
    const resp = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify(payload),
    });
    return await classifyChatResponse(resp, host, keys, Date.now() - t0);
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

/** 本代理自己的拒绝信封(`{error: "中文串"}`)——与上游认证失败区分。
 *  2026-11-04 实证:代理 SSRF 拒绝曾与 key 错误合流成「认证失败」。 */
function proxyRejection(resp: Response, text: string): string | null {
  // R-27:只认代理自己的标记头 —— 上游 401 也用 {error:"..."} 形状,纯形状判别
  // 会把上游认证失败误标「代理拒绝」并丢掉「检查 API Key」提示。
  if (resp.headers.get('x-soa-proxy-reject') !== '1') return null;
  try {
    const data = JSON.parse(text) as { error?: unknown };
    return typeof data.error === 'string' && data.error !== '' ? data.error : null;
  } catch {
    return null;
  }
}

/** 上游错误摘要:`{error:{code,message}}` / `{message}` / 纯文本 → 一行简短串。 */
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
    /* 非 JSON:走下方纯文本截断 */
  }
  return text.replace(/\s+/g, ' ').trim().slice(0, 160);
}

/** chat 响应分类:成功解析回复内容展示;失败按状态码给原因。 */
// 导出供单测(401/403 分流:代理拒绝 vs 上游认证失败;上游错误体不再丢弃)。
export async function classifyChatResponse(
  resp: Response,
  host: string,
  keys: KeysState,
  ms: number,
): Promise<ReachabilityResult> {
  const text = await resp.text();
  if (resp.ok) {
    try {
      const data = JSON.parse(text) as { choices?: Array<{ message?: { content?: string } }> };
      const reply = (data.choices?.[0]?.message?.content ?? '').trim();
      info(`LLM 可达且真实回复:${host} ${ms}ms 回复「${reply.slice(0, 40)}」`);
      return { ok: true, latencyMs: ms, message: `${ms}ms,回复:「${reply.slice(0, 60) || '(空)'}」` };
    } catch {
      info(`LLM 可达:${host} ${ms}ms(响应非 JSON)`);
      return { ok: true, latencyMs: ms, message: `${ms}ms` };
    }
  }
  if (resp.status === 401 || resp.status === 403) {
    // 代理自身的策略拒绝(SSRF/Origin/token)→ 直接透传原因,不误导成 key 错误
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
    logError(`LLM 提问 404:${host}(${ms}ms)——Base URL 缺 /v1 或模型名 ${keys.llmModel} 不存在`);
    return { ok: false, latencyMs: ms, message: `端点/模型不存在(404)——检查 Base URL 是否含 /v1 或模型名是否正确` };
  }
  if (resp.status === 429) {
    logError(`LLM 限流:${host} HTTP 429(${ms}ms)`);
    return { ok: false, latencyMs: ms, message: `限流(HTTP 429)——稍后重试` };
  }
  logError(`LLM 提问 HTTP ${resp.status}:${host}(${ms}ms)${text.slice(0, 120)}`);
  return { ok: false, latencyMs: ms, message: `HTTP ${resp.status}:${text.slice(0, 80)}` };
}

