# Code Review 2026-12-15 —— 全仓（非 diff）

- **基线**：`ad64354`（`v1.0.7`）；7 条只读 reviewer 子代理按 seam 并行审
  （core AI / data+math / storage+logging / app UI / server+desktop+security /
  tests+tools / spec+contracts），父进程逐条打开源码复核；未改业务代码。
- **门禁**：`npm run typecheck` 0 错；`npm test` **1307 passed / 1 skipped**
  （98 文件：97 passed + 1 skipped）。
- **结论**：无 P0；新确认 **5×P1 / 18×P2 / 10×P3**。r3 台账另有
  **25 条复验仍在 + 1 条部分已修**（详见 `docs/backlog.md` §四/§六）。
- **口径**：`R4-xx` 为本次新增；`仍在` 表示本次打开源码核对过，不是照抄旧行号；
  `judgement` 表示依赖运行条件的加固判断，不是已复现攻击。
- **2026-12-15 修复结果（分层口径）**：33 条 R4 + r3 复验仍在的 25 条，
  **代码实现均已修**（commits `24d0049`、`39b7549`、`1fbe4db`、`5a68973`、
  `06765b5`、`70c8f4e`、`3dc33be`、`42c5354`、`ce6f240`、`40f9755`）。
  **验证分层**：40+ 条有区分性单测/集成回归（纳入 `npm test`）；
  R4-04/05/21/22（web/安卓 e2e 脚本断言）与 R4-15/31（桌面 safeStorage
  运行行为）仅代码/人工复核，无自动回归测试；spec/B4 为文档/规范核对，
  非行为测试。复核门禁 `npm run typecheck` 0 错，
  `npm test` **1377 passed / 1 skipped**（98 文件）。
- **修复后复核**：第二轮 4 个 reviewer 发现 11×P2 / 12×P3 新问题（含回归与测试/文档
  缺口），见 [`code-review-2026-12-15-r2.md`](./code-review-2026-12-15-r2.md) 与
  `docs/backlog.md` §七（R5 系列，当前待修）。

## 新确认 P1（5）

| id | 位置 | 验证结论 / 修法 |
|---|---|---|
| R4-01 | `src/yahoo/deviceYahooCollect.ts:529`、`src/yahoo/applyYahooCollectedToStore.ts:90`、`src/applyCollected.ts:284` | `skipDaily` 时 `unadjustedReason` 恒为 `null`，但 payload 仍返回 `unadjusted: null` → `applyCollected` 按「已复权」写空串，**清掉既有未复权警告而旧 bars 未更新**。修法：`skipDaily` 时省略字段（`undefined`），不要传 `null`。 |
| R4-02 | `src/tdx/quoteClient.ts:117-132,184` | `fetchXdxrEvents` 失败 catch 后 `return []`；`applyQfq` 因 `events.length === 0` 返回 `reason: null`；`collectAll` 报 `qfqReason: null`，把「除权事件拉取失败」伪装成「已复权」，提示词/UI 无警告（仅 warn 日志）。修法：失败状态随结果上抛并进入 `qfqReason`。 |
| R4-03 | `app/lib/analysisController.ts:576-582` | collect 内层 `catch` 缺 `seq !== this.runSeq` 守卫（外层 `:627` 有）。取消/新开一轮后旧采集失败会把 `行情采集失败` 写进新会话 `s.error`。修法：catch 首行加 `if (seq !== this.runSeq || this.timedOut) return;`。 |
| R4-04 | `tools/android-e2e-hk.mjs:252`（`waitForLog` 过滤见 `:84-86`） | `done` 来自 `logcat -d ReactNativeJS:* *:S`，已把 `AndroidRuntime` 标签过滤掉；再用它匹配 `FATAL EXCEPTION\|AndroidRuntime: FATAL` **永远不命中**，原生崩溃也报 `✓ 0 条 FATAL`。修法：像 CN 脚本 `tools/android-e2e.mjs:307` 重新抓未过滤 logcat。 |
| R4-05 | `tools/web-e2e.mjs:192` | 设置页断言 `/LLM/.test(document.body.innerText)` 在点击前就已被 `App.tsx:115` 的 gateNotice / `runner.ts:172` 的演示报告满足；设置入口失效也绿。修法：断言设置页独有文案（如 `保存 LLM 配置` / `LLM(大模型)`）。 |

## 新确认 P2（18）

| id | 位置 | 验证结论 / 修法 |
|---|---|---|
| R4-06 | `src/toolLoop.ts:136-146` | `throwIfAborted(signal)` 在每工具 `try` 内，取消被 `catch` 当工具失败：写 `warn` + 占位 ToolMessage；`isAbortError` 未导入。修法：catch 首行 `if (isAbortError(err)) throw err;`。 |
| R4-07 | `src/agents.ts:393-394,416-417,433-434` | 多方/空方修订与经理提示词直接 `String(content)`，未经 `promptReportText`；降级占位 `（本轮未产出结论）` 被当作真实观点喂给经理。修法：五处读取统一经 `promptReportText`。 |
| R4-08 | `src/applyCollected.ts:86-105,221-239` | `mergeOverview` 用 `existing.overviewLastUpdate` 判陈旧，但每次采集又把 `overviewLastUpdate: today` 写回；同日二次降级采集 `existingAsOf === today` → stale 集合为空 → 写空串清掉 `overview-stale` meta；跨天则把原始陈旧日期漂移成「昨天」。修法：读取既有 stale meta，保留最初的 `asOf`。 |
| R4-09 | `src/news/googleNews.ts:127`、`src/eastmoney/klineClient.ts:106`、`src/eastmoney/f10Client.ts:156`；对照 `src/yahoo/yahooClient.ts:91-102` | `fetchWithTimeout` 在响应头到达时 `finally` 清计时器，随后 `resp.text()` / `resp.json()` 无 body 超时；东财 `Promise.race` 只包 `fetch`，body 读取同样不受铃声约束。卡住的 body 可让分析永久转圈。修法：body 读取统一走 `readBodyWithTimeout` / 可 abort 的请求。 |
| R4-10 | `desktop/child.mjs:109-121`、`app/lib/desktopBridge.ts:89-93` | `FileStore.hydrate` 会跳过损坏文件并记 `readFailures`，但 `buildSnapshot()` 只序列化 stocks/datas/reports/meta，`DesktopStore.getLastLoadError()` 恒 `null`（注释称不存在部分跳过，实际 child 就是 FileStore）。桌面端损坏历史静默消失。修法：snapshot 增加 `loadError`，桌面桥透传。 |
| R4-11 | `app/App.tsx:378-381`、`app/lib/historyController.ts:123-125` | `onOpen` 先 `drawer.close()` 再 `void a.openRun(id)`；失败文案只渲染在已卸载的 `HistoryPanel`（`a.historyError`），用户看不到「历史不存在或已损坏」。修法：`await openRun` 成功再关抽屉，或在正文区渲染 historyError。 |
| R4-12 | `app/lib/analysisController.ts:392-402,473-553` | `bootstrapInner` 才执行 `await storeReady()` 与 `injectDeviceStore()`；`start()` 只查 `running` 就采集。原生冷启动首次点击若早于 bootstrap 完成，走 `collectForDevice` 报「store 未注入」；`storeReady` 失败则整个会话永不注入。修法：`start()` 在 native 先 await 两个幂等前置步骤。 |
| R4-13 | `app/lib/settings.ts:114-121`、`app/App.tsx:113`、`app/lib/settings.ts:256` | 持久化 `keys.*` 只检查容器类型，不检查值类型；盘上 `{"keys":{"llmApiKey":123}}` → `missingLlmKeys` 调 `123.trim()`，且发生在 App 自身 render（`ErrorBoundary` 之外）→ 白屏。修法：逐键 `typeof === 'string'` 校验（`langsmithTracing` 用 boolean）。 |
| R4-14 | `app/server.mjs:181-188`、`desktop/child.mjs:27` | `process.on('unhandledRejection')` 兜底在 `if (isMain)` 内；桌面后端通过 `createAppServer()` 运行（`isMain === false`），无此兜底，子进程一崩 `main.mjs` 直接 `app.quit()`。修法：把 handler 提到模块顶层。 |
| R4-15 | `desktop/main.mjs:417-441` | `app.whenReady().then(async () => …)` 无 `.catch()`；`mkdirSync` / `loadOrCreateSettingsKey` / `registerIpc` 抛出变未处理 rejection，无窗口、无日志、进程残留。修法：追加 catch 记日志并 `app.exit(1)`。 |
| R4-16 | `app/lib/request-gate.cjs:71-96` | `isOriginAllowed` 把 `Origin: null` 当合法；若客户端不发 `Sec-Fetch-Site`（旧 Safari/WebView），沙箱 iframe 可绕过 Origin 门访问本地代理。代码注释表明 `null` 是有意放行，属**加固判断**。修法：去掉 `origin === 'null'` 分支，或要求 `sec-fetch-site === 'same-origin'`。 |
| R4-17 | `src/log.ts:109`、`src/env.ts:8`、`test/architecture.test.ts:323-346` | `envValue('EXPO_PUBLIC_LOG_ENDPOINT')` 用 `process.env[name]` 动态读取，babel-preset-expo 无法内联；RN release 恒 `''`，`/logs` 上报失效。文档要求直接成员访问，但契约 6 只剥离 `process.env.EXPO_PUBLIC_*`，看不到 `envValue('EXPO_PUBLIC_…')` 形态。修法：`src/log.ts` 改直接 `process.env.EXPO_PUBLIC_LOG_ENDPOINT`，契约 6 增禁 `envValue('EXPO_PUBLIC_`。 |
| R4-18 | `.trellis/spec/ts/env-switches.md:33-37`、`.trellis/spec/ts/agents-tools.md:49-52`、`.trellis/spec/error-handling.md:72`、`.trellis/spec/core/investment-committee.md:96-102` | 文档仍写已删除的 `billions_twitter` / `BILLIONS_TWITTER_DISABLED` / `twitterMax` / 默认 `3/2/3`；代码已是 `SEARCH/FETCH/GRAPH/ENTITY`（默认 `3/3/2/2`），设置 caps 为 `webSearchMax/searchMax/fetchMax/graphMax/entityMax`，信息面条件是 `SEARCH \|\| webSearch`。按文档配置 `BILLIONS_TWITTER_DISABLED` 完全无效。修法：同步 4 处 spec 为 graph/entity。 |
| R4-19 | `.trellis/spec/ts/agents-tools.md:65-66` | 文档称亿信 key「不经服务端代理（浏览器端直连）」，实际 `app/lib/runner.ts:330-335` web 端走 `makeProxyBillionsFetch(location.origin)`（`/billions-proxy` 固定 host/path 白名单，透传 `x-api-key`）。修法：改正安全描述。 |
| R4-20 | `test/architecture.test.ts:295` | 契约 5 `META_PATTERNS` 只覆盖 4 个模板；`yahoo-profile:${t}`、`yahoo-annual:${t}`、`unadjusted:${t}`、`overview-stale:${t}`、`demo-data:${t}` 裸写可漏过，违反 `stores.md` 的「键名单源」。修法：补齐 regex 并加入正例。 |
| R4-21 | `tools/android-e2e-hk.mjs:263-264` | Android 港美 e2e 的行业 chip 用 `/行业\n.+/`（`N/A` 也匹配），目标价只查 `texts.includes('目标价')`（`目标价\nN/A` 也过）；web 版本已收紧为拒绝 N/A 且要求评级。修法：移植 `web-e2e-hk.mjs:263-274` 的断言。 |
| R4-22 | `tools/web-e2e-hk.mjs:295` | `check('上下文含 52 周高低/量比等补齐指标', /Weekly\|52/.test(ctx) \|\| /volume/i.test(ctx))`：`ctx` 每根 bar 恒含 `Volume:`，右支永真；`/52/` 也能匹配任意含 52 的数字。修法：断言具体标签+数值（如 `52周高低:` 后跟数字），删除 `/volume/i` 兜底。 |
| R4-23 | `test/use-analysis.test.ts:274-282` | 「回前台补一次广播」测试没有 `start()`，只断言 `running === false`，删除 `useAnalysis.ts:189-194` 的 AppState 监听仍绿；grace stopper / 前台刷新无覆盖。修法：启动并让 run 在后台完成，回前台后断言 `keepAliveStops === 1` 或 `refresh` 被调。 |

## 新确认 P3（10）

| id | 位置 | 验证结论 / 修法 |
|---|---|---|
| R4-24 | `src/llm.ts:263-266` | `classifyChatResponse` 对 HTTP 200 非 JSON 响应返回 `ok: true`（「响应非 JSON」仅 info 日志）；base URL 指到 SPA/门户时面板显示可达，实际后续调用必败。修法：非 JSON 返回 `ok:false` 并提示检查 `/v1`。 |
| R4-25 | `app/screens/DataScreen.tsx:138-146` | `STALE_CELLS` 未映射 `change_percent` / `change_percent_60d` / `change_percent_ytd`，这三格沿用旧值时没有 ⚠（与注释「映射按概览键名」不符）。修法：补三个键到对应标签。 |
| R4-26 | `app/lib/runner.ts:251-253` | `makeBillionsIntel` 的 `catch {}` 无 `warn`，丢失 `BillionsApiError` 原因；违反 error-handling「Log first, degrade second」。修法：catch 绑定 err 并 `warn`。 |
| R4-27 | `src/store-idb.ts:66-82` | `openDb` 无 `req.onblocked` / `onversionchange`；升级被其他 tab 阻挡时 promise 永不 settle，`ready()` 挂起使整个写队列静默停摆。修法：blocked 时 reject，成功时注册 `onversionchange` 关闭旧连接。 |
| R4-28 | `src/store-file.ts:282-285` | 注入 `_meta` ticker 时 `putStock` 已更新内存镜像，`enqueuePersistTicker` 仅 `logError` 后 return，不写 `persistErrors`；`getLastPersistError()` 仍 null，重启后数据消失。修法：拒绝 `_meta` 时记失败条目（或让 `isTicker` 拒绝 `_meta`）。 |
| R4-29 | `app/lib/proxies.cjs:359-361` | `/llm-proxy` 的 `for await (chunk) res.write(chunk)` 无背压等待；`/tdx-mcp` 同文件 `:761-765` 已有 drain 模式。慢客户端可积累内存。修法：`res.write` 返回 false 时 `await once(res,'drain')`。 |
| R4-30 | `app/lib/logs-server.cjs:66,79,85,90,95,117,120` | `/logs` 各 `writeHead` 只有 `Content-Type`，漏 `SEC_HEADERS`（`nosniff`/`no-store`），与其余七个代理端点不一致。修法：引入 `sec-headers.cjs` 并展开。 |
| R4-31 | `desktop/main.mjs:89-101` | `loadOrCreateSettingsKey` 的 `catch {}` 把 EACCES/EIO 等瞬时错误与「密钥不存在/换机」同等处理，随即生成新 key 并覆盖 `settings-key.bin`，旧设置永久解不开。修法：记录 catch 错误，仅 ENOENT 时重建。 |
| R4-32 | `.trellis/spec/ts/index.md:37,52,59-68`、`.trellis/spec/testing.md:45-49` | 文档仍写「architecture.test.ts 八条架构断言 / 8 条」，实际已定义契约 1–16（9 degradation 单源、10 UI 禁 import pipeline/gates、11 pipeline 禁 StoreLike、12 roles 禁 fetch、13/14 clock、15 runHistory type-only、16 LLM transport 单点）。修法：补全 16 条表。 |
| R4-33 | `README.md:126-131,148-149` | 发版清单称门禁逐个校验三份 lockfile 的「顶层与 `packages[""].version`」，`release.yml:121-123` 实际只 `JSON.parse(...).version`；且任务列表漏第五个 gating job `secret-scan`（`:128`, `publish.needs` `:481`）。修法：门禁补校 `packages[""].version` 或改文案；列表补 secret-scan。 |

## r3 台账复验（25 条仍在 + 1 条部分已修）

本次打开源码确认**仍在**：

- 编排/取消：`C5`、`C7`、`C8`
- 数据源/数学：`D3`、`D4`、`#2`、`#3`、`#4`、`#5`、`A3`
- 存储/日志：`L4-3`、`L4-4`、`L4-5`、`L4-7`、`L4-8`
- App 运行时：`S5`、`L6-7`、`L6-8`
- 测试/构建：`8-5`、`8-6`、`8-7`、`B2`、`B4`、`B6`、`B7`
- 文档：`8` 部分已修（旧 3 处白名单说法已改为「凡直接成员访问」规则；`src/log.ts:109` 属 R4-17 的 `envValue('EXPO_PUBLIC_…')` 漏网）

`docs/backlog.md` §四对应行已改状态为 `仍在（2026-12-15 复验…）`，并保留原 id/位置，新增 R4 条目在 §六。

## 复核通过（未发现新问题）

- `src/adjust.ts` qfq 修复与独立 oracle 一致；suogu/成交量因子、`qfqAdjustByAdjClose` 因子填充与末值归一正确。
- 单位与时区：CN 换手 ×10⁴ vs HK/US ×100、UTC-safe 周期、市场本地 today/close 与 spec 一致（`src/stockNumbers.ts`、`periods.ts`、`gates.ts`）。
- 存储：per-target `persistErrors`、`preReadyBars` 并集、`store-node` 写 tmp→fsync→rename→fsync 父目录、JSON blob 信封读写成对（`store-file.ts`、`store-node.ts`、`metaKeys.ts`、`storeInputs.ts`）。
- 安全：SSRF 对 IPv6 形态与逐跳重定向校验、`serveStatic` 路径边界、Electron `contextIsolation+sandbox+nodeIntegration:false`/导航拦截、release tag/版本/签名门禁。
- 架构：`architecture.md` 路由表与 `PROXY_PATHS` 8 条一致；事件取消链 `signal` 真正下传；`events.ts` 并发守卫与 `runTag` 过滤成立；`test/architecture.test.ts` 已修 `import 'node:x'` 与 `stripTypeImports` 豁免洞。
- 基线：typecheck 0 错，vitest 1307 passed / 1 skipped。

## 复验方式

```bash
npm run typecheck       # 0 error
npm test                # 1307 passed / 1 skipped（2026-12-15 基线 ad64354）
```

2026-12-15 后续：33 条 R4 + r3 25 条代码均已修；验证覆盖见上方「修复结果（分层口径）」——
其中 40+ 条有自动回归测试，e2e/桌面/文档类仅代码或人工复核（见 `docs/backlog.md`
§四/§六 的 `已修` 记录）。
