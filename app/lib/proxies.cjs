// TDX 采集(/tdx-collect)与 Web 搜索(/web-search)代理共享实现 —— metro dev
// 中间件(metro.config.js)与生产 server(server.mjs)复用同一份 校验/互斥/超时/
// 回包 逻辑,两处行为必须一致(对齐 lib/logs-server.cjs 的收敛模式)。
// CJS 原因:metro.config.js 是 CJS(require);server.mjs 是 ESM(import)——CJS
// 模块两者都能加载。
// .ts 依赖(node-tdx-market 采集链 + ddgSearcher)要求 Node 带
// --experimental-strip-types 启动:dev 见 package.json "start"(node --experimental-
// strip-types .../expo/bin/cli start),生产见 server.mjs 启动命令。缺 flag 时
// require(.ts) 抛 MODULE_NOT_FOUND。node ≥23.6 默认开启可省略。
'use strict';

const { TdxClient } = require('node-tdx-market');
const { collectAll } = require('../../src/tdx/quoteClient.ts');
const { f10MarketFor, getCompanyInfoCategory, getCompanyInfoContent } = require('../../src/tdx/f10Client.ts');
const { ddgSearcher } = require('../../src/webSearch.ts');
const { fetchGoogleNews } = require('../../src/news/googleNews.ts');
const { YahooClient } = require('../../src/yahoo/yahooClient.ts');
const { collectYahooPayload, getCachedA3, invalidateA3Cache } = require('../../src/yahoo/deviceYahooCollect.ts');
const { yahooMarketOfTicker } = require('../../src/yahoo/webYahooCollect.ts');
const dns = require('node:dns');
const net = require('node:net');

// ─── S5:代理响应安全头(CSP 供参考/文档面;JSON 响应核心是 nosniff+no-store;
// 静态面 CSP 同值,见 server.mjs serveStatic)──────────────────────────────
// 安全头单源(CR-51):静态面与代理面共用 app/lib/sec-headers.cjs。
// frame-ancestors 'self' 防本地 SPA 被第三方 iframe 嵌入(clickjacking,2026-08-27 note)。
const { SEC_HEADERS } = require('./sec-headers.cjs');

/** R-27:代理「自身拒绝」的标记头。上游 LLM 的 401 也常用 `{error:"..."}` 形状,
 *  客户端只按 body 形状判别会把上游认证失败误标成「代理拒绝」并丢掉检查 API Key
 *  的提示 —— 因此代理自己的拒绝一律带此头,客户端(src/llm.ts
 *  classifyChatResponse)只认这个头。 */
const PROXY_REJECT_HEADER = 'x-soa-proxy-reject';

/** 字符串是否含控制字符(请求参数消毒用)。
 *  原先两处写的是字面量正则 /[\x00-\x1f\x7f]/,控制字符类在源码里不可读、
 *  且 lint(no-control-regex)会把它当错误。这里用 charCode 判定,语义完全等价
 *  (0x00..0x1f 与 DEL 0x7f)。 */
function hasControlChar(text) {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c <= 0x1f || c === 0x7f) return true;
  }
  return false;
}

/** R5-06:等背压 drain，同时监听 close/error —— 客户端在 write() 返 false 后断开时
 *  drain 永远不会来，只监听它会让 handler 永久挂起、上游 body 不取消。
 *  resolve(true) = drain 可继续；resolve(false) = 客户端已断开，调用方终止循环。 */
function waitForDrainOrClose(res) {
  if (typeof res.once !== 'function') return Promise.resolve(true);
  return new Promise((resolve) => {
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      res.removeListener?.('drain', onDrain);
      res.removeListener?.('close', onClose);
      res.removeListener?.('error', onError);
      resolve(ok);
    };
    const onDrain = () => done(true);
    const onClose = () => done(false);
    const onError = () => done(false);
    res.once('drain', onDrain);
    res.once('close', onClose);
    res.once('error', onError);
  });
}

/** R5-06:流式透传 upstream.body → res（尊重背压；客户端断开时终止并取消上游）。
 *  返回 false 表示客户端已断开，调用方不再 res.end()。 */
async function forwardBody(upstream, res) {
  if (!upstream.body) return true;
  for await (const chunk of upstream.body) {
    if (!res.write(chunk)) {
      const drained = await waitForDrainOrClose(res);
      if (!drained) return false; // return 触发 async iterator return → 取消上游 body
    }
  }
  return true;
}

// ─── 请求体上限(W2,对齐 logs-server MAX_BODY_BYTES)────────────────────────
// 64KB → 1MB(2026-08-16 desktop-app 实证:投资经理终审上下文 = 6 份报告 +
// 修订轮 + 联网搜索结果,真实全链 >64KB 撞 413;1MB 仍挡滥用,文本 JSON 无
// 上传面,LLM API 上下文远超此量)。
const MAX_BODY_BYTES = 1024 * 1024;

// ─── LLM base SSRF 防线(C2)───────────────────────────────────────────────
// X-LLM-Base 头 / body.base 是浏览器端用户配置(多提供商透传是设计意图,
// 见 ts/src/llm.ts createLlm 注释)——不丢弃机制;防线改为转发前校验目标:
// ① scheme 仅 http(s);② 拒绝 userinfo;③ host 经 DNS 解析后任一地址落入
// 私网/环回/链路本地/保留段(127.x 10.x 172.16-31.x 192.168.x 169.254.x
// 0.0.0.0 ::1 fe80::/10 fc00::/7 等)→ 拒发;解析失败 → 保守拒绝。
// ④ fake-IP 例外:198.18/15(RFC 2544)是 Clash/mihomo fake-ip 默认占位段,
//    命中放行(见 isFakeIpAddress)——否则所有 fake-ip 代理环境访问 LLM 恒 403。
// 校验失败回 400(格式非法)/403(策略拒绝),双入口(metro dev + 生产)同步生效。

/** 解析并校验 base:http(s) + 无 userinfo + host 非空 → URL;否则 null。 */
function normalizeBaseUrl(raw) {
  if (typeof raw !== 'string' || raw === '') return null;
  let u;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (u.username || u.password) return null;
  if (!u.hostname) return null;
  return u;
}

/** IP 是否私网/环回/链路本地/保留段(SSRF 黑名单;IPv4-mapped IPv6 按内嵌 IPv4 判定)。 */
function isPrivateAddress(rawIp) {
  // R-25:内嵌 IPv4(dotted / hex / mapped / compatible)统一经 ipv4Of 归一,
  // 与 isFakeIpAddress 同一把尺子;下方 IPv6 分支保留(纯 IPv6 隧道路段等)。
  // 不覆写形参(no-param-reassign):归一后的地址单独命名为 ip,函数体其余部分不变。
  const v4 = ipv4Of(rawIp);
  const ip = v4 !== null ? v4 : rawIp;
  if (net.isIPv4(ip)) {
    const p = ip.split('.').map(Number);
    if (p[0] === 0 || p[0] === 10 || p[0] === 127) return true;
    if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true; // CGNAT 100.64/10
    if (p[0] === 169 && p[1] === 254) return true; // 链路本地/云 metadata 169.254.169.254
    if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true;
    if (p[0] === 192 && p[1] === 168) return true;
    if (p[0] === 198 && (p[1] === 18 || p[1] === 19)) return true; // benchmark 198.18/15
    return false;
  }
  if (net.isIPv6(ip)) {
    const low = ip.toLowerCase();
    if (low === '::' || low === '::1') return true;
    if (/^fe[89a-f]/.test(low) || /^f[cd]/.test(low)) return true; // fe80::/10 链路本地 + fc00::/7 ULA
    const g = expandIpv6Groups(low);
    // S3 补漏(2026-08-27 实证):hex 形 IPv4-mapped —— 原实现只认顶部 dotted-quad
    // 正则,`::ffff:7f00:1`(=127.0.0.1)等 hex 形落入本分支被放行。::ffff:0:0/96
    // 的标准形(g[5]=ffff,内嵌 32 位在末两组)与宽容变体 `::ffff:0:X:Y`
    // (g[4]=ffff、g[5]=0,内嵌位同样在末两组)一律提取内嵌 IPv4 为 dotted quad,
    // 递归复用上方同一 IPv4 黑名单(单源判定,与 dotted-quad 形等价)。
    const mappedStd =
      g[0] === '0000' && g[1] === '0000' && g[2] === '0000' && g[3] === '0000' && g[4] === '0000' && g[5] === 'ffff';
    const mappedLoose =
      g[0] === '0000' && g[1] === '0000' && g[2] === '0000' && g[3] === '0000' && g[4] === 'ffff' && g[5] === '0000';
    if (mappedStd || mappedLoose) {
      // S3 补漏(2026-08-28 实证):dotted-quad 全写形 —— `0:0:0:0:0:ffff:8.8.8.8`
      // (=公网 8.8.8.8)末组含 '.',旧 hex 路径 parseInt('8.8.8.8',16)=NaN →
      // 0.0.0.0 误封。末组(内嵌 32 位的两种落点)含 '.' 时按 dotted-quad
      // 直接复用上方同一 IPv4 黑名单;纯 hex 保持原提取;含 '.' 但非合法
      // IPv4 → 保守拒绝。
      const dotted = [g[6], g[7]].find((s) => typeof s === 'string' && s.includes('.'));
      if (dotted !== undefined) {
        if (!net.isIPv4(dotted)) return true;
        return isPrivateAddress(dotted);
      }
      const hi = parseInt(g[6], 16);
      const lo = parseInt(g[7], 16);
      return isPrivateAddress(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    // N-12(2026-08-29 终审):RFC 4291 弃用的 IPv4-compatible ::/96 —— `::7f00:1`
    // (=127.0.0.1)等内嵌 IPv4 原实现(仅 ffff 标记形走 mapped)落入下方被判公网,
    // 放行私网目标。前 6 组全 0 即 ::/96(本处可达时 mappedStd/mappedLoose 均未
    // 命中,不遮蔽);末两组 hex 即内嵌 IPv4,提取后递归复用上方同一 IPv4 黑名单
    // (单源判定,与 mapped 路径等价)。不整段封 ::/96:`::808:808`(=8.8.8.8)等
    // 公网内嵌地址经提取自然放行。dotted-quad 尾形(`::192.168.1.1`)与 mapped
    // 分支同款处理:Node isIPv6 接受该形,纯 hex 路径 parseInt 得 NaN → 0.0.0.0
    // 会误封公网 `::8.8.8.8`。'::'/'::1' 已在上方提前返回,不落入本分支。
    if (g[0] === '0000' && g[1] === '0000' && g[2] === '0000' && g[3] === '0000' && g[4] === '0000' && g[5] === '0000') {
      const dotted = [g[6], g[7]].find((s) => typeof s === 'string' && s.includes('.'));
      if (dotted !== undefined) {
        if (!net.isIPv4(dotted)) return true;
        return isPrivateAddress(dotted);
      }
      const hi = parseInt(g[6], 16);
      const lo = parseInt(g[7], 16);
      return isPrivateAddress(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    // S3:隧道/保留段(前缀按展开组比较,容忍 RFC5952 压缩形)——
    // 6to4 2002::/16、Teredo 2001::/32、文档 2001:db8::/32、NAT64 64:ff9b::/96。
    // 注意不可整段封 2001::/16(2001:4860:: 是 Google Public DNS)。
    if (g[0] === '2002') return true;
    if (g[0] === '2001' && g[1] === '0000') return true;
    if (g[0] === '2001' && g[1] === '0db8') return true;
    if (g[0] === '0064' && g[1] === 'ff9b') return true;
    return false;
  }
  return true; // 无法识别 → 保守拒绝
}

/** IPv6 展开为 8 组定宽 4 位十六进制(处理 :: 压缩;供前缀比较)。 */
function expandIpv6Groups(ip) {
  const dc = ip.indexOf('::');
  let groups;
  if (dc === -1) {
    groups = ip.split(':');
  } else {
    const head = dc === 0 ? [] : ip.slice(0, dc).split(':');
    const tailPart = ip.slice(dc + 2);
    const tail = tailPart === '' ? [] : tailPart.split(':');
    groups = [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail];
  }
  return groups.map((s) => s.padStart(4, '0'));
}

/** R-25:取「IPv4,或 IPv4-mapped/compatible IPv6」的内嵌 IPv4(dotted quad);
 *  其余形状(纯 IPv6/非法)→ null。与 isPrivateAddress 的内嵌提取口径一致:
 *  `::ffff:198.18.18.50`(dotted)与 `::ffff:c612:1232`(hex)必须判成同一个地址,
 *  否则 fake-IP 的 hex 形会被判「私网且非 fake」→ 仍然 403。 */
function ipv4Of(ip) {
  if (typeof ip !== 'string' || ip === '') return null;
  if (net.isIPv4(ip)) return ip;
  if (!net.isIPv6(ip)) return null;
  const g = expandIpv6Groups(ip.toLowerCase());
  const head = g.slice(0, 4).every((h) => h === '0000');
  const mappedStd = head && g[4] === '0000' && g[5] === 'ffff';
  const mappedLoose = head && g[4] === 'ffff' && g[5] === '0000';
  const compatible = head && g[5] === '0000' && g[4] === '0000';
  if (!(mappedStd || mappedLoose || compatible)) return null;
  const dotted = [g[6], g[7]].find((s) => typeof s === 'string' && s.includes('.'));
  if (dotted !== undefined) return net.isIPv4(dotted) ? dotted : null;
  const hi = parseInt(g[6], 16);
  const lo = parseInt(g[7], 16);
  if (!Number.isFinite(hi) || !Number.isFinite(lo)) return null;
  return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
}

/** fake-IP DNS 占位段(RFC 2544 benchmark 198.18.0.0/15)—— Clash/mihomo/Surge
 *  的 fake-ip 默认段:本机 DNS 把**每个**域名映射成该段地址,真实连接由本地代理
 *  按域名(SNI/Host)转发。该段公网不可路由、不是内网段;不放开则所有 fake-ip
 *  用户访问任意 LLM 端点都会被 403(2026-11-04 实证:ark.cn-beijing.volces.com
 *  → 198.18.18.50,直连 401 / 经代理 403 7ms)。
 *  风险边界:仍拒 RFC1918/环回/链路本地/云 metadata;仅该段被当作「无法判定的
 *  占位地址」放行 —— fake-ip 下解析结果与真实目的地无关,拦截价值本就为 0
 *  (代价:若某内网真用 198.18/15,域名可被路由到该段;已由用户确认接受)。 */
function isFakeIpAddress(ip) {
  // R-25:经 ipv4Of 归一 —— hex 形 `::ffff:c612:1232` 与 dotted 形同判
  const v4 = ipv4Of(ip);
  if (v4 === null) return false;
  const p = v4.split('.').map(Number);
  return p[0] === 198 && (p[1] === 18 || p[1] === 19);
}

/** S3:host 全地址公网校验 —— 解析一次,任一地址私网/解析失败 → null(保守拒发);
 *  全部公网 → 返回地址列表(调用方仅判 null)。
 *  fake-IP 例外(11-04-fakeip-proxy-fix):198.18/15 占位地址不提供目的地信息,
 *  命中则不拦(混合应答里出现真私网地址仍拒 —— 按最严处理)。
 *  注(TOCTOU 残余,2026-08-27 实证):全局 fetch(undici 6.x)不接受 init 里的
 *  lookup 选项(实测忽略,仍自行解析),且仓库无独立 undici 包可构造 dispatcher
 *  注入 connect.lookup —— 「把已校验 IP 钉进建连」在当前栈不可实现,故此处只
 *  校验不固定;校验与建连之间的 DNS 翻转窗口需攻击者控制宿主 DNS,记录为接受
 *  的残余(重定向逐跳重新解析+校验,见 handleLlmProxy M2 循环)。 */
async function pinPublicHost(u, lookup = dns.promises.lookup) {
  let addrs;
  try {
    addrs = await lookup(u.hostname, { all: true, verbatim: true });
  } catch {
    return null; // 解析失败 → 保守拒绝(不发)
  }
  if (addrs.length === 0) return null;
  if (addrs.some(({ address }) => isPrivateAddress(address) && !isFakeIpAddress(address))) return null;
  return addrs;
}

/** host 解析后任一地址私网 → false(防 hostname 指向内网/DNS 重绑定的 SSRF;
 *  判定与 pinPublicHost 单源)。 */
async function isPublicHost(u, lookup) {
  return (await pinPublicHost(u, lookup)) !== null;
}

// ─── 上游响应类型白名单(S8-3,评审 2026-11-08)───────────────────────────────
// 旧实现把 upstream 的 content-type 原样回显到本站 origin:上游(或重定向跳)给
// text/html 就会被同源渲染,而 localStorage['soa:settings'] 里放着全部 API key。
// 只放行 OpenAI 流式(event-stream)与 JSON 两种。
function safeResponseType(upstream) {
  const ct = String(upstream.headers.get('content-type') ?? '').toLowerCase();
  return ct.includes('text/event-stream') ? 'text/event-stream' : 'application/json';
}

// ─── LLM 同源代理(/llm-proxy/*)─────────────────────────────────────────────
// 网页请求同源代理 → 转发浏览器配置的 LLM base(经 C2 SSRF 校验;服务端转发
// 调用 LLM,对齐 Streamlit 架构)。同源即免跨域:页面由本 server 托管(metro
// dev 中间件/server.mjs 共用本 handler),/llm-proxy 与页面同 origin 不涉
// CORS——全文件不设任何 Access-Control 头,响应仅透传上游 Content-Type。
// 注意:R4 流式透传改造只改这一处(pipe upstream.body),双入口同步生效。
async function handleLlmProxy(req, res, _fetch = fetch) {
  try {
    // W2:请求体超 MAX_BODY_BYTES,413 并终止读取(对齐 logs-server MAX_BODY_BYTES 模式)
    const parts = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        res.writeHead(413, { 'Content-Type': 'application/json', ...SEC_HEADERS, [PROXY_REJECT_HEADER]: '1' });
        res.end(JSON.stringify({ error: 'LLM 代理请求体超过 1MB 限制' }));
        return;
      }
      parts.push(chunk);
    }
    // F02:分块 Buffer 收集 + 一次性 decode——逐块 `body += chunk` 按块独立 UTF-8
    // 解码,多字节 CJK 跨块边界即乱码;concat 后单次 toString 保完整。不用
    // setEncoding('utf8')(会把 1MB 上限从字节数变成字符数,F34 类问题)。
    const body = Buffer.concat(parts).toString('utf8');
    const { base, ...payload } = JSON.parse(body);
    // C2:base 仅 http(s) + 公网 host;X-LLM-Base 头优先,其次 body.base
    // (浏览器端用户配置透传是设计意图,保留机制、加 SSRF 防线)
    const baseUrl = normalizeBaseUrl(req.headers['x-llm-base'] || base);
    if (!baseUrl) {
      res.writeHead(400, { 'Content-Type': 'application/json', ...SEC_HEADERS, [PROXY_REJECT_HEADER]: '1' });
      res.end(JSON.stringify({ error: 'LLM 代理目标 base 非法(需 http(s):// 且不含 userinfo)' }));
      return;
    }
    // S3:全地址公网校验(任一私网/解析失败 → 403;固定查询器不可用见 pinPublicHost 注)
    const pinned = await pinPublicHost(baseUrl);
    if (!pinned) {
      res.writeHead(403, { 'Content-Type': 'application/json', ...SEC_HEADERS, [PROXY_REJECT_HEADER]: '1' });
      res.end(JSON.stringify({ error: 'LLM 代理目标被拒:仅允许公网 host(拒绝内网/环回地址)' }));
      return;
    }
    // 尾斜杠归一,避免 base 带 / 时拼出双斜杠
    let target = `${baseUrl.origin}${baseUrl.pathname.replace(/\/+$/, '')}/${req.url.slice('/llm-proxy/'.length)}`;
    const forwardOpts = {
      method: 'POST',
      // S6:转发头白名单(仅透传 Content-Type + Authorization)。X-SOA-Token 是
      // server 端 S6 gate 专用头,白名单天然排除、绝不可随转发泄漏给 LLM 上游
      // (回归测试见 test/proxies.test.ts)。
      headers: {
        'Content-Type': 'application/json',
        Authorization: req.headers.authorization || '',
      },
      body: JSON.stringify(payload),
      // M2:SSRF 3xx 绕过防护 —— 绝不自动跟随(307/308 会原样带 method+body
      // 转发到内网);逐跳手动校验见下方循环
      redirect: 'manual',
    };
    let upstream = await _fetch(target, forwardOpts);
    // M2:逐跳重定向处理 —— location 解析 → 新 host 重新解析+公网校验 → 手动跟随;
    // 目标私网/非法 location/非 http(s)/超 5 跳 → 拒发。
    const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);
    // CR-08:Authorization 只属于用户配置的 base origin。WHATWG fetch 自动跟随
    // 跨源重定向时会删该头;本实现 redirect:'manual' 手动跟随,必须显式剥离,
    // 否则上游 302 跳到任意公网 host 就会拿到用户的 LLM key。
    const crossOriginOpts = {
      ...forwardOpts,
      headers: { ...forwardOpts.headers, Authorization: '' },
    };
    // M2 补漏(2026-08-27 实证):断链路径(缺 Location/超 5 跳/Location 非法/非
    // http(s))此前 break 后照常透传无 Location 的 3xx,再 pipe 已 cancel 的
    // upstream.body 抛错 → res.destroy() 半截响应,浏览器拿不到承诺的 502 JSON。
    // 现统一 rejectRedirect:与下方「重定向目标被拒」同一 502 JSON 形态。
    const rejectRedirect = (msg) => {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      res.writeHead(502, { 'Content-Type': 'application/json', ...SEC_HEADERS });
      res.end(JSON.stringify({ error: { message: msg } }));
    };
    let hops = 0;
    while (REDIRECT_CODES.has(upstream.status)) {
      const location = upstream.headers.get('location');
      await upstream.body?.cancel?.(); // 3xx body 不消费 → 释放连接
      if (!location || hops >= 5) {
        rejectRedirect('LLM 代理转发失败:重定向链无效(缺 Location 或超 5 跳)');
        return;
      }
      let next;
      try {
        next = new URL(location, target);
      } catch {
        rejectRedirect('LLM 代理转发失败:重定向 Location 非法');
        return;
      }
      if (next.protocol !== 'http:' && next.protocol !== 'https:') {
        rejectRedirect('LLM 代理转发失败:重定向目标协议非法(仅支持 http/https)');
        return;
      }
      if (next.hostname !== baseUrl.hostname) {
        const hop = await pinPublicHost(next);
        if (!hop) {
          rejectRedirect('LLM 代理转发失败:重定向目标被拒(仅允许公网 host)');
          return;
        }
      }
      target = next.href;
      hops += 1;
      upstream = await _fetch(target, next.origin === baseUrl.origin ? forwardOpts : crossOriginOpts);
    }
    res.writeHead(upstream.status, {
      'Content-Type': safeResponseType(upstream),
      ...SEC_HEADERS,
    });
    // R4 流式透传:pipe upstream.body 分块转发,不整体缓冲(await text 曾致
    // 浏览器一次性收到 SSE);upstream 断开 → for-await 抛错,走下方兜底 destroy。
    // R4-29:write() 返回 false 时等待 drain —— 旧实现无条件 write,慢客户端
    // 会把整段 SSE/JSON 缓冲在内存里(对齐 /tdx-mcp 的 S9-2 背压模式)。
    const clientGone = !(await forwardBody(upstream, res));
    if (!clientGone && !res.destroyed) res.end();
  } catch (err) {
    // writeHead 后抛错(上游流中断/客户端断开)不可再 writeHead——destroy 兜底,
    // 防客户端挂起(原缓冲实现无此路径);未 writeHead 的错误路径保持 502 JSON。
    if (res.headersSent) {
      res.destroy();
      return;
    }
    res.writeHead(502, { 'Content-Type': 'application/json', ...SEC_HEADERS });
    res.end(JSON.stringify({ error: { message: `LLM 代理转发失败:${String(err?.message ?? err)}` } }));
  }
}

// ─── TDX 采集代理 ────────────────────────────────────────────────────────────
// 对齐 tools/probe.mts 数据链:F10 财务分析节 + collectAll(快照/全量日K/名称)。
// 并发互斥(单连接够用);45s 超时仅提前回 504,锁保持到真正 settle(W4,防后台
// 采集并发泄漏);失败 → 5xx {error},浏览器端中止分析。
const COLLECT_TIMEOUT_MS = 45_000;
let collecting = false;

async function fetchF10Section(client, ticker, cats, namePart) {
  const market = f10MarketFor(ticker); // pytdx: 0=深 1=沪(inferExchange 对齐)
  const section = cats.find((c) => c.name.includes(namePart));
  if (!section) return '';
  return getCompanyInfoContent(client, market, ticker, section.filename, section.start, section.length);
}

async function doCollect(ticker, opts = {}) {
  const client = new TdxClient({ connectTimeout: 8000, requestTimeout: 12000 });
  client.on('error', () => {});
  await client.connect();
  try {
    const cats = await getCompanyInfoCategory(client, f10MarketFor(ticker), ticker);
    // C8 freshness:同季业绩已入库 → 跳过财务分析节(股本结构节仍拉,capital 不缺失)
    const f10Text = opts.skipF10 ? '' : await fetchF10Section(client, ticker, cats, '财务分析');
    const capitalText = await fetchF10Section(client, ticker, cats, '股本结构');
    // C8 freshness:同日已采集 → 跳过日K+xdxr(collectAll 仍拉快照/名称,部分 fresh 不整体短路)
    const collected = await collectAll(
      client,
      ticker,
      // H2:meta 读写为无操作(有意为之):代理无状态,不做名称等缓存——与真机
      // deviceCollect 的 nameKey 持久缓存不同,名称随每次采集重拉;浏览器侧入库
      // 时(applyCollectedToStore)再写入自己的 store meta,不在此引入存储面。
      { get: () => null, set: () => {} },
      { skipDaily: opts.skipDaily === true },
    );
    return {
      ticker,
      name: collected.name,
      bars: collected.bars,
      snapshot: collected.snapshot,
      f10Text,
      capitalText, // 股本结构文本(万股),浏览器 parseCapitalStructure 解析
      skipDaily: opts.skipDaily === true, // 浏览器据此保留既有日K/lastDataUpdate
      // 前复权降级原因(§8 登记项 3):undefined = 跳过日K 未碰 bars → 浏览器不动标记
      qfqReason: collected.qfqReason,
    };
  } finally {
    client.disconnect();
  }
}

async function handleTdxCollect(req, res, _collect = doCollect) {
  let url;
  try {
    url = new URL(req.url, 'http://x');
  } catch {
    // F30:畸形 req.url(如非法 IPv6 字面)new URL 抛错 → 400,不崩进程
    res.writeHead(400, { 'Content-Type': 'application/json', ...SEC_HEADERS });
    res.end(JSON.stringify({ error: '非法请求 URL' }));
    return;
  }
  const ticker = url.searchParams.get('ticker') ?? '';
  // C8 freshness:浏览器按 store 现有数据判定后传跳过标记(仅 '1' 生效,其余按全量)
  const skipDaily = url.searchParams.get('skipDaily') === '1';
  const skipF10 = url.searchParams.get('skipF10') === '1';
  if (!/^\d{6}$/.test(ticker)) {
    res.writeHead(400, { 'Content-Type': 'application/json', ...SEC_HEADERS });
    res.end(JSON.stringify({ error: `无效 ticker:${ticker}(需 6 位数字)` }));
    return;
  }
  if (collecting) {
    res.writeHead(429, { 'Content-Type': 'application/json', ...SEC_HEADERS });
    res.end(JSON.stringify({ error: '已有采集进行中,请稍后重试' }));
    return;
  }
  collecting = true;
  let settled = false;
  const send = (status, obj) => {
    if (settled) return;
    settled = true;
    res.writeHead(status, { 'Content-Type': 'application/json', ...SEC_HEADERS });
    res.end(JSON.stringify(obj));
  };
  // W4:超时 timer 仅提前回 504 通知客户端,不打断 doCollect(底层 TdxClient
  // 无 AbortSignal 支持,取消不了 in-flight TCP,见 node-tdx-market client.d.ts);
  // 锁保持到 doCollect 真正 settle(下方 await 返回)才释放——杜绝旧实现
  // "超时回包后 finally 已放锁、后台采集仍在跑"的并发泄漏。timer 在 finally clear。
  const timer = setTimeout(() => {
    send(504, { error: `TDX 采集超时(${COLLECT_TIMEOUT_MS / 1000}s),后台任务继续直至结束` });
  }, COLLECT_TIMEOUT_MS);
  try {
    const result = await _collect(ticker, { skipDaily, skipF10 });
    send(200, result);
  } catch (err) {
    send(502, { error: `TDX 采集失败:${String(err?.message ?? err)}` });
  } finally {
    clearTimeout(timer);
    collecting = false; // await _collect 已返回 → 真 settle,此刻才放锁
  }
}

// ─── Yahoo 采集代理(/yahoo-collect)──────────────────────────────────────────
// 港美股数据链(web 端同 /tdx-collect 的代理语义):Node 侧 YahooClient 直连
// (chart 免 crumb;quoteSummary 走 A3 cookie + crumb 两跳),浏览器 fetch 回写
// InMemoryStore。gate:正则(格式)+ yahooMarketOfTicker(hk/us 市场语义,与
// webYahooCollect 单源,双校验互为兜底——600036 等 CN 6 位数字被拒);HK 候选 hkSymbolCandidates 逐个 chart
// 试探(result 存在即定符号,全败 502);quoteSummary 失败降级(crumb 失效场景,
// 概览仅 chart meta 字段 + reports 空,不整体失败——chart 失败才中止)。
// 独立互斥 collectingYahoo(与 TDX 采集互不阻塞);45s 超时仅提前回 504,
// 锁保持到真正 settle(W4 同款,防后台采集并发泄漏);timer 在 finally clear。
const YAHOO_COLLECT_TIMEOUT_MS = 45_000;
let collectingYahoo = false;

const YAHOO_TICKER_RE = /^([A-Z0-9]{1,5}(\.HK)?|[A-Z][A-Z0-9.-]{0,9})$/i;

/** 代理 gate 的布尔市场判定(adapter):仅 hk/us → true;非法/cn/未判定(即
 *  yahooMarketOfTicker 抛错)→ false。判定核心与 webYahooCollect.ts 同名函数
 *  单源(E9 去重,防两处正则漂移);调用点仅本 gate 一处。 */
function isYahooMarket(ticker) {
  try {
    yahooMarketOfTicker(ticker);
    return true;
  } catch {
    return false;
  }
}

async function doYahooCollect(ticker, opts = {}) {
  // 采集流共享 deviceYahooCollect.collectYahooPayload(候选试探/chart 分页/
  // quoteSummary 降级/合成,server/真机/探针三端单一实现)。
  // cookieProvider 传 getter + 失效钩子(C3 方案 B′,无预取):quoteSummary 401
  // 二次自愈时 invalidateA3Cache 清模块级缓存,getCachedA3 重读 → 下次 crumb
  // 链取新 A3;缓存空 → YahooClient 自身 fc 请求状态码无关解析(fc.yahoo.com
  // 实测 404 亦回 Set-Cookie A3),单请求路径。
  const client = new YahooClient(undefined, getCachedA3, invalidateA3Cache);
  return collectYahooPayload(client, ticker, { skipDaily: opts.skipDaily === true });
}

async function handleYahooCollect(req, res, _collect = doYahooCollect) {
  // body JSON {ticker}(对齐 MAX_BODY_BYTES 上限;非法/空 body → ticker '' → 400)
  const parts = [];
  let size = 0;
  // S9-1(评审 2026-11-08):body 读取必须包 try。客户端提前断开时 Node 以
  // ConnResetException('aborted') 销毁 IncomingMessage → async iterator reject;
  // 上一版裸露在外,而调用点是 `void handleYahooCollect(...)`(server.mjs 、
  // metro.config.js),无人接这个 rejection → Node ≥15 默认 unhandled-rejection
  // 直接终止进程(未认证 POST 谎报 Content-Length 后断开即可打死 server/metro)。
  // 兄弟 handler(LLM/TDX/亿信)一直包着,此处是对齐纪律。
  try {
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        res.writeHead(413, { 'Content-Type': 'application/json', ...SEC_HEADERS });
        res.end(JSON.stringify({ error: 'Yahoo 采集请求体超过 1MB 限制' }));
        return;
      }
      parts.push(chunk);
    }
  } catch (err) {
    // 对端已断开/已响应:无可回包对端,只 destroy 兜底(与 TDX catch 同款纪律)
    if (res.headersSent || req.destroyed) {
      if (typeof res.destroy === 'function') res.destroy();
      return;
    }
    res.writeHead(400, { 'Content-Type': 'application/json', ...SEC_HEADERS });
    res.end(JSON.stringify({ error: `读取 Yahoo 采集请求体失败:${String(err?.message ?? err)}` }));
    return;
  }
  // F02:分块 Buffer 收集 + 一次性 decode(同 handleLlmProxy;不用 setEncoding)
  const body = Buffer.concat(parts).toString('utf8');
  let ticker = '';
  try {
    const parsed = JSON.parse(body || '{}');
    ticker = typeof parsed?.ticker === 'string' ? parsed.ticker : '';
  } catch {
    ticker = '';
  }
  // C8 freshness:浏览器按 store 现有数据判定后传跳过标记(仅 '1' 生效,缺省全量)
  let url;
  try {
    url = new URL(req.url, 'http://x');
  } catch {
    // F30:畸形 req.url → 400,不崩进程
    res.writeHead(400, { 'Content-Type': 'application/json', ...SEC_HEADERS });
    res.end(JSON.stringify({ error: '非法请求 URL' }));
    return;
  }
  const skipDaily = url.searchParams.get('skipDaily') === '1';
  if (!YAHOO_TICKER_RE.test(ticker) || !isYahooMarket(ticker)) {
    res.writeHead(400, { 'Content-Type': 'application/json', ...SEC_HEADERS });
    res.end(JSON.stringify({ error: '非法代码' }));
    return;
  }
  if (collectingYahoo) {
    res.writeHead(429, { 'Content-Type': 'application/json', ...SEC_HEADERS });
    res.end(JSON.stringify({ error: '已有采集进行中,请稍后重试' }));
    return;
  }
  collectingYahoo = true;
  let settled = false;
  const send = (status, obj) => {
    if (settled) return;
    settled = true;
    res.writeHead(status, { 'Content-Type': 'application/json', ...SEC_HEADERS });
    res.end(JSON.stringify(obj));
  };
  // W4 同款:超时 timer 仅提前回 504 通知客户端,不主动打断采集;锁保持到
  // _collect 真正 settle(下方 await 返回)才释放。与 TDX(底层 client 无
  // AbortSignal)不同,Yahoo 链每请求已带超时(U4 fetchWithTimeout,单请求
  // 40s < 本定时器 45s;HK 候选试探/chart 分页为多请求串行,总时长 N×40s
  // 仍有界)→ _collect 必在有限时间 settle,锁必然释放(429 窗口有界),
  // 无需代理侧 abort。
  const timer = setTimeout(() => {
    send(504, { error: `Yahoo 采集超时(${YAHOO_COLLECT_TIMEOUT_MS / 1000}s),后台任务继续直至结束` });
  }, YAHOO_COLLECT_TIMEOUT_MS);
  try {
    const result = await _collect(ticker, { skipDaily });
    send(200, result);
  } catch (err) {
    send(502, { error: String(err?.message ?? err) });
  } finally {
    clearTimeout(timer);
    collectingYahoo = false; // await _collect 已返回 → 真 settle,此刻才放锁
  }
}

// ─── Web 搜索代理 ────────────────────────────────────────────────────────────
// 浏览器直连 DDG 有反爬/CORS 限制 → 本 server(Node)执行查询回包 {results}
// JSON(对齐 Python web_search 工具语义;免 key)。q 校验(非空 + ≤200 字符
// + 无控制字符);region 仅白名单 cn-zh/hk-tc/us-en(缺省 cn-zh,非法 400);
// 20s 超时兜底;失败/超时/参数非法 → 5xx {error}。
const SEARCH_TIMEOUT_MS = 20_000;
/** 旧 bug #4:web 分支曾丢掉 region,且 server 也不收 region —— 仅白名单
 *  三值透传 ddgSearcher(kl 参数限域,不接受任意字符串)。 */
const WEB_SEARCH_REGIONS = new Set(['cn-zh', 'hk-tc', 'us-en']);
const WEB_SEARCH_DEFAULT_REGION = 'cn-zh';

async function handleWebSearch(req, res, _ddg = ddgSearcher) {
  let url;
  try {
    url = new URL(req.url, 'http://x');
  } catch {
    // F30:畸形 req.url → 400,不崩进程
    res.writeHead(400, { 'Content-Type': 'application/json', ...SEC_HEADERS });
    res.end(JSON.stringify({ error: '非法请求 URL' }));
    return;
  }
  const q = url.searchParams.get('q') ?? '';
  // q 校验:非空 + ≤200 字符 + 无控制字符。禁空白是错的——分析师自身查询
  // 模板含空格("600036 最新新闻",src/agents.ts _QUERY_TEMPLATES),曾致
  // DDG 回退恒 400(08-16-desktop-app 实证:web/桌面同路径)。
  if (!q || q.length > 200 || hasControlChar(q)) {
    res.writeHead(400, { 'Content-Type': 'application/json', ...SEC_HEADERS });
    res.end(JSON.stringify({ error: `无效 q 参数:${q}(需非空、≤200 字符、无控制字符)` }));
    return;
  }
  const rawRegion = url.searchParams.get('region');
  if (rawRegion !== null && rawRegion !== '' && !WEB_SEARCH_REGIONS.has(rawRegion)) {
    res.writeHead(400, { 'Content-Type': 'application/json', ...SEC_HEADERS });
    res.end(JSON.stringify({ error: `无效 region 参数:${rawRegion}(需 cn-zh|hk-tc|us-en)` }));
    return;
  }
  const region = rawRegion && WEB_SEARCH_REGIONS.has(rawRegion) ? rawRegion : WEB_SEARCH_DEFAULT_REGION;
  let settled = false;
  const send = (status, obj) => {
    if (settled) return;
    settled = true;
    res.writeHead(status, { 'Content-Type': 'application/json', ...SEC_HEADERS });
    res.end(JSON.stringify(obj));
  };
  const timeoutTimer = setTimeout(
    () => rejectSearch(Object.assign(new Error('搜索超时(20s)'), { timedOut: true })),
    SEARCH_TIMEOUT_MS,
  );
  let rejectSearch;
  const timeoutPromise = new Promise((_, reject) => {
    rejectSearch = reject;
  });
  try {
    const results = await Promise.race([_ddg(q, region), timeoutPromise]);
    send(200, { results });
  } catch (err) {
    send(err?.timedOut ? 504 : 502, { error: `web 搜索失败:${String(err?.message ?? err)}` });
  } finally {
    // CR-52:定时器必须清——旧实现 race 胜出后仍存活 20s(高频调用堆积)
    clearTimeout(timeoutTimer);
  }
}

// ─── Google News RSS 同源代理(/news-feed)───────────────────────────────────
// hk/us 块 4 实时情报段:浏览器直连 news.google.com 受 CORS 限制 → 同源转发
// (对齐 /web-search 的代理语义)。目标 host 写死(news.google.com),q 仅作
// query 参数拼到固定 URL → 零 SSRF 面(无需 normalizeBaseUrl/pinPublicHost)。
// q 校验对齐 /web-search:非空、≤200 字符、无控制字符(允许空白——查询串本就
// 含空格与 OR);market 仅 hk|us,缺省 us。20s race 仅提前回 504,不打断 in-flight。
const NEWS_FEED_TIMEOUT_MS = 20_000;

async function handleNewsFeed(req, res, _fetchNews = fetchGoogleNews) {
  let url;
  try {
    url = new URL(req.url, 'http://x');
  } catch {
    res.writeHead(400, { 'Content-Type': 'application/json', ...SEC_HEADERS });
    res.end(JSON.stringify({ error: '非法请求 URL' }));
    return;
  }
  const q = url.searchParams.get('q') ?? '';
  const market = url.searchParams.get('market') === 'hk' ? 'hk' : 'us';
  if (!q || q.length > 200 || hasControlChar(q)) {
    res.writeHead(400, { 'Content-Type': 'application/json', ...SEC_HEADERS });
    res.end(JSON.stringify({ error: `无效 q 参数:${q}(需非空、≤200 字符、无控制字符)` }));
    return;
  }
  let settled = false;
  const send = (status, obj) => {
    if (settled) return;
    settled = true;
    res.writeHead(status, { 'Content-Type': 'application/json', ...SEC_HEADERS });
    res.end(JSON.stringify(obj));
  };
  let rejectNews;
  const timeoutPromise = new Promise((_, reject) => {
    rejectNews = reject;
  });
  const timeoutTimer = setTimeout(
    () => rejectNews(Object.assign(new Error('新闻获取超时(20s)'), { timedOut: true })),
    NEWS_FEED_TIMEOUT_MS,
  );
  try {
    const items = await Promise.race([_fetchNews(q, market), timeoutPromise]);
    send(200, { items });
  } catch (err) {
    send(err?.timedOut ? 504 : 502, { error: `新闻获取失败:${String(err?.message ?? err)}` });
  } finally {
    clearTimeout(timeoutTimer); // 同 CR-52:race 胜出后不得留 20s 存活定时器
  }
}

// ─── TDX MCP 同源代理(/tdx-mcp)─────────────────────────────────────────────
// F2:web 端浏览器直连通达信 MCP 服务器受 CORS 限制 → 同源代理转发
// (TdxMcpClient 经 makeProxyMcpFetch 走本端点,src/mcp.ts)。目标写死
// mcp.tdx.com.cn:3001/mcp——无用户输入 target,零 SSRF 面(不需要
// normalizeBaseUrl/pinPublicHost)。请求体 1MB 上限(W2 同款)、Buffer 原样
// 转发(不 JSON.parse);请求头白名单(S6 纪律,与 src/mcp.ts FORWARD 同名单,
// 双端单源防漂移);响应 R4 同款流式透传(SSE 逐块);60s 超时仅提前回 504
// 通知客户端,不打断 in-flight(W4 语义);redirect manual(固定目标不应跳转)。
const TDX_MCP_TARGET = 'https://mcp.tdx.com.cn:3001/mcp';
const TDX_MCP_TIMEOUT_MS = 60_000;
const TDX_MCP_FORWARD_HEADERS = new Set(['tdx-api-key', 'content-type', 'accept', 'mcp-session-id']);

async function handleTdxMcp(req, res, _fetch = fetch) {
  try {
    // W2 同款:请求体超 MAX_BODY_BYTES → 413 并终止读取(对齐 handleLlmProxy 形态)
    const parts = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        res.writeHead(413, { 'Content-Type': 'application/json', ...SEC_HEADERS });
        res.end(JSON.stringify({ error: 'TDX MCP 请求体超过 1MB 限制' }));
        return;
      }
      parts.push(chunk);
    }
    // Buffer 原样转发(不 JSON.parse——body 是 JSON-RPC,服务端无需理解)
    const body = Buffer.concat(parts);
    // S6 同款白名单:仅透传 tdx-api-key/content-type/accept/mcp-session-id
    // (小写比较,原键名写入转发头;其余头拒绝——含 X-SOA-Token/Authorization)
    const forwardHeaders = {};
    for (const [name, value] of Object.entries(req.headers)) {
      if (value !== undefined && TDX_MCP_FORWARD_HEADERS.has(name.toLowerCase())) {
        forwardHeaders[name] = value;
      }
    }
    // W4 语义:60s 超时 timer 仅提前回 504 通知客户端,不打断 in-flight
    // (上游流/连接无法从服务端取消);timer 在 finally clear。
    const timer = setTimeout(() => {
      if (!res.headersSent) {
        res.writeHead(504, { 'Content-Type': 'application/json', ...SEC_HEADERS });
        res.end(JSON.stringify({ error: `TDX MCP 转发超时(${TDX_MCP_TIMEOUT_MS / 1000}s)` }));
      }
    }, TDX_MCP_TIMEOUT_MS);
    try {
      const upstream = await _fetch(TDX_MCP_TARGET, {
        method: 'POST',
        headers: forwardHeaders,
        body,
        redirect: 'manual',
      });
      if (res.headersSent) return; // 504 已回(超时后才返回),不再 writeHead
      // R4 同款流式透传:writeHead 后 for-await chunk → res.write(SSE 逐块);
      // Mcp-Session-Id 透传(客户端会话续接);Content-Type 透传上游。
      const sid = upstream.headers.get('Mcp-Session-Id');
      res.writeHead(upstream.status, {
        'Content-Type': safeResponseType(upstream),
        ...(sid ? { 'Mcp-Session-Id': sid } : {}),
        ...SEC_HEADERS,
      });
      const clientGone = !(await forwardBody(upstream, res));
      if (!clientGone && !res.destroyed) res.end();
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    // writeHead 后抛错(上游流中断/客户端断开)不可再 writeHead——destroy 兜底,
    // 防客户端挂起;未 writeHead 的错误路径保持 502 JSON。
    if (res.headersSent) {
      res.destroy();
      return;
    }
    res.writeHead(502, { 'Content-Type': 'application/json', ...SEC_HEADERS });
    res.end(JSON.stringify({ error: { message: `TDX MCP 转发失败:${String(err?.message ?? err)}` } }));
  }
}

// ─── 亿信同源代理(/billions-proxy)───────────────────────────────────────────
// web 端亿信 CORS 根治:亿信实际 POST 响应不带 Access-Control-Allow-Origin
// (预检 204 有、实际响应无,08-29 实证),浏览器直连被 CORS 拦截(status 0/
// Failed to fetch)→ 同源代理转发(BillionsClient 经 makeProxyBillionsFetch
// 走本端点,src/billionsClient.ts)。固定 host openapi.billionsintelligence.com
// + path 白名单 → 零 SSRF 面(目标不可由客户端指向其他 host)。
// 头白名单(S6 纪律,与 src/billionsClient.ts FORWARD 同名单:x-api-key/
// content-type/accept);响应 JSON 透传(亿信非流式);redirect manual。
const BILLIONS_TARGET_ORIGIN = 'https://openapi.billionsintelligence.com';
/** 亿信代理：每条路径的上游超时（ms）。
 *
 *  **必须 ≥ src/billionsClient.ts 对应路径的客户端超时**，否则代理先于客户端
 *  掉断一个完全合法的长请求。原实现是一个全局 25s（对齐客户端的 fast 档），
 *  13-12 浏览器实测暴露：fin_db 的 mode=deep 超过 25s 被代理回 504，而客户端给
 *  fin_db 的预算是 120s —— 于是「上游明确建议改 deep」变成了必然失败。
 *  fin_db 120s + 5s 余量；search/twitter 客户端 expert 档 120s 同理；fetch 90s。
 *  注：代理超时只影响回包时机，上游不被打断（AbortSignal 只断本地等待）。
 *  非白名单路径在更早处就 403 了，DEFAULT 仅作防御容错。 */
const BILLIONS_TIMEOUT_BY_PATH = {
  '/api/v1/fin_db': 125_000,
  '/api/v2/search': 125_000,
  '/api/v2/twitter/search': 125_000,
  '/api/v2/fetch': 95_000,
  // 产业图谱：13-12 实测一次 supply 查询 25.7s，留足余量（客户端 125s）
  '/api/v2/ominigraphsearch/query': 125_000,
  // 实体抽取：上游规范建议客户端不低于 300s（长文本分块并发）。
  // 注：Node 的 server.requestTimeout 管的是“收全请求”而非响应时长。
  '/api/v2/findataea/extract_and_align': 300_000,
};
const BILLIONS_DEFAULT_TIMEOUT_MS = 25_000;
const BILLIONS_MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

/** 读响应体并卡上限。超限 → 抛错（由调用方的 502/504 分支兜底），
 *  不在内存里留下无界缓冲。 */
async function readCappedText(response, maxBytes) {
  const body = response.body;
  if (!body || typeof body.getReader !== 'function') {
    const text = await response.text();
    if (Buffer.byteLength(text) > maxBytes) throw new Error(`响应体超过 ${maxBytes} 字节上限`);
    return text;
  }
  const reader = body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new Error(`响应体超过 ${maxBytes} 字节上限`);
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString('utf8');
}
const BILLIONS_ALLOWED_PATHS = new Set([
  '/api/v1/fin_db',
  '/api/v2/search',
  '/api/v2/twitter/search',
  '/api/v2/fetch',
  // 13-12 补：产业图谱问数与实体抽取对齐（两接口均已在本账号开通）
  '/api/v2/ominigraphsearch/query',
  '/api/v2/findataea/extract_and_align',
]);
const BILLIONS_FORWARD_HEADERS = new Set(['x-api-key', 'content-type', 'accept']);

async function handleBillionsProxy(req, res, _fetch = fetch) {
  try {
    // 固定 host + path 白名单(非白名单路径 → 403;畸形 URL → 400 不崩进程)
    let path;
    let query = '';
    try {
      // 挂载点前缀剥离(server.mjs/metro 以 req.url.startsWith('/billions-proxy')
      // 路由,handler 收到的 url 含此前缀;真实目标 path 在其后)
      const parsed = new URL(req.url, 'http://x');
      path = parsed.pathname.replace(/^\/billions-proxy/, '') || '/';
      // CR-54:客户端拼了 url.search;旧实现只取 pathname 会静默丢参数
      query = parsed.search;
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json', ...SEC_HEADERS });
      res.end(JSON.stringify({ error: '非法请求 URL' }));
      return;
    }
    if (!BILLIONS_ALLOWED_PATHS.has(path)) {
      res.writeHead(403, { 'Content-Type': 'application/json', ...SEC_HEADERS });
      res.end(JSON.stringify({ error: `亿信代理路径被拒:${path}(不在白名单)` }));
      return;
    }
    // W2 同款:请求体超 MAX_BODY_BYTES → 413 并终止读取
    const parts = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        res.writeHead(413, { 'Content-Type': 'application/json', ...SEC_HEADERS });
        res.end(JSON.stringify({ error: '亿信代理请求体超过 1MB 限制' }));
        return;
      }
      parts.push(chunk);
    }
    // Buffer 原样转发(不 JSON.parse——body 是 JSON-RPC 风格,服务端无需理解)
    const body = Buffer.concat(parts);
    const forwardHeaders = {};
    for (const [name, value] of Object.entries(req.headers)) {
      if (value !== undefined && BILLIONS_FORWARD_HEADERS.has(name.toLowerCase())) {
        forwardHeaders[name] = value;
      }
    }
    // P2（评审 2026-11-21）：本 handler 是唯一没有超时/大小上限的转发点 ——
    // 上游卡住就会一直挂着（其余 handler 都有 AbortSignal + 504 分支）。
    // 超时按路径取（见 BILLIONS_TIMEOUT_BY_PATH）：客户端给 fin_db/search 的
    // 预算是 120s，旧的全局 25s 会把 deep 档合法长请求提前撞断。
    // 注意：_fetch 注入点保持原样，AbortSignal.timeout 由 undici/Node 提供。
    const timeoutMs = BILLIONS_TIMEOUT_BY_PATH[path] ?? BILLIONS_DEFAULT_TIMEOUT_MS;
    const upstream = await _fetch(`${BILLIONS_TARGET_ORIGIN}${path}${query}`, {
      method: 'POST',
      headers: forwardHeaders,
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    // 整体缓冲（亿信响应是 JSON，非流式），但必须有上限：否则一个超大/
    // 慢速响应就能把渲染进程堆吃光。
    const text = await readCappedText(upstream, BILLIONS_MAX_RESPONSE_BYTES);
    res.writeHead(upstream.status, {
      'Content-Type': safeResponseType(upstream),
      ...SEC_HEADERS,
    });
    res.end(text);
  } catch (err) {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    // 超时（AbortSignal.timeout → TimeoutError）与上游失败分开报，客户端才知道
    // 该重试还是该放弃。
    const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    const status = timedOut ? 504 : 502;
    res.writeHead(status, { 'Content-Type': 'application/json', ...SEC_HEADERS });
    res.end(
      JSON.stringify({
        error: {
          message: timedOut
            ? `亿信代理超时(${(BILLIONS_TIMEOUT_BY_PATH[path] ?? BILLIONS_DEFAULT_TIMEOUT_MS)}ms)`
            : `亿信代理转发失败:${String(err?.message ?? err)}`,
        },
      }),
    );
  }
}

module.exports = {
  SEC_HEADERS,
  handleLlmProxy,
  handleTdxCollect,
  handleYahooCollect,
  handleWebSearch,
  handleNewsFeed,
  handleTdxMcp,
  handleBillionsProxy,
  // 测试/复用导出(新增,不删旧)
  MAX_BODY_BYTES, // W2 上限
  COLLECT_TIMEOUT_MS, // W4 超时
  YAHOO_COLLECT_TIMEOUT_MS, // Yahoo 采集超时
  NEWS_FEED_TIMEOUT_MS, // Google News 代理超时
  TDX_MCP_TARGET, // F2 固定目标(零 SSRF 面)
  TDX_MCP_TIMEOUT_MS, // F2 超时
  BILLIONS_TARGET_ORIGIN, // 亿信固定目标(零 SSRF 面)
  isYahooMarket, // E9 布尔谓词(与 yahooMarketOfTicker 单源;测试等价回归)
  normalizeBaseUrl, // C2 base 校验
  isPrivateAddress,
  isFakeIpAddress, // fake-IP 占位段(198.18/15)判定
  isPublicHost,
  pinPublicHost, // R-26:lookup 可注入(混合应答测试)
};
