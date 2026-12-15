# Code Review 2026-12-15（第二轮）—— 修复后复核

- **复核对象**：`42856c5..7bdb91a` 的 2026-12-15 修复（9 个 worker 提交 + 台账提交），
  审于 HEAD `7bdb91a`。
- **方式**：4 个只读 reviewer 子代理并行（core/data、app/server/desktop/release、
  fix-coverage/test audit、adversarial paths）；工具无 shell/git diff，按 HEAD 文件
  与 `docs/code-review-2026-12-15.md` / `docs/backlog.md` 逐项核对；父进程已复核
  关键 P2 源码路径。未改业务代码。
- **门禁基线**：`npm run typecheck` 0 错；`npm test` **1377 passed / 1 skipped**
  （98 文件）。
- **结论**：**0 P0 / 0 P1**；新记录 **11×P2 / 12×P3**（`R5-xx`），其中含上一轮
  修复引入的回归与测试/文档缺口。原 33 条 R4 + r3 仍在项的实现主体均存在；
  本轮问题主要是边界、错误路径和“绿灯测试”深度。

## P2（11）

| id | 位置 | 发现 / 证据 | 修法 |
|---|---|---|---|
| R5-01 | `desktop/main.mjs:105-109` + `desktop/child.mjs:227-245` | **回归**：`loadOrCreateSettingsKey` 对任意 `readFileSync`/`decryptStringAsync` 失败返回 `null`，`createSettingsFs` 退回明文后端；既有加密 `soa-settings.json` 被当普通 JSON 读出空设置，`textSync()` 不抛错，`.unreadable-*` 备份分支不触发，下次保存可覆盖丢失旧设置。 | 区分「无 safeStorage」与「key 读取/解密失败」；child 发现加密文件却走明文后端时先备份到 `.unreadable-*` 或拒绝保存。 |
| R5-02 | `src/events.ts:263` + `src/prefetch.ts:167` | **缺口**：信息面 prefetch 的联网回退 `deps.searcher ?? defaultSearcher()` 未传 region，`events.ts:263` 也未注入 searcher；HK/US 仍回 `cn-zh`。上一轮旧 #4 只修了 `assembleTools` 路径。 | 把 `market` 传入 prefetch，`searcher: defaultSearcher(ddgRegionForMarket(market))`。 |
| R5-03 | `app/lib/analysisController.ts:575-581,679-687` | **回归**：preflight catch 只查 `seq !== runSeq`，outer catch 也只查该项；看门狗 `onTimeout` 只置 `timedOut=true` 不递增 `runSeq`。超时后 preflight/fetchIntel/runner 晚到 rejection 会覆盖「无任何进展」横幅（collect catch 已有 `\|\| this.timedOut`）。 | 两处补 `\|\| this.timedOut` 并加「watchdog 后晚到拒绝」回归测试。 |
| R5-04 | `app/lib/analysisController.ts:270-274` + `app/hooks/useAnalysis.ts:185-190` | **回归**：`dispose()` 取消 runner 订阅并 `watchdog.clear()`，但不中止/收尾在飞 run；卸载/Fast Refresh 时如果 runner 挂起，`running` 卡 true、keepAlive 不停，且重挂 `subscribe()` 不重新 arm watchdog。 | dispose 时若 running 保留/重 arm watchdog 或中止当前代并停 keepAlive；补在飞 run dispose 测试。 |
| R5-05 | `app/lib/analysisController.ts:572-583` | **缺口**：R4-12 preflight 被 `d.platform !== 'web'` 门住，但 Electron 桌面渲染层 `platform === 'web'`（`hasDom = isWeb \|\| isDesktop`）；桌面冷启动在 `storeInit` 返回前点击仍绕过 `ensureStoreReady()`。 | 每次 collect 前无条件 `await ensureStoreReady()`（内部已对 native 注入门控），用 `platform:'web'` + gated `storeReady` 测试。 |
| R5-06 | `app/lib/proxies.cjs:362-364,780-782` | **回归**：新增背压等待只监听 `drain`，没有 `close`/`error` 逃逸；客户端在 `res.write() === false` 后断开时 handler 永久挂起，上游 body 不取消。 | `Promise.race` drain 与 close/error，断开时终止循环并取消上游；加 disconnect 测试。 |
| R5-07 | `src/webSearch.ts:70,99,211,225,252` + `src/prefetch.ts:113` | **缺口**：R4-09 同类问题仍有漏网：Tavily/DDG 直连的 `resp.text()`/`resp.json()` 都在响应头超时窗外；prefetch 的 `searcher(...)` 也未 race abort，body 卡住可阻塞信息面分析师。 | 响应体统一 `readBodyWithTimeout`，prefetch 回退与 `signal` race，补 stalled-body 测试。 |
| R5-08 | `src/store-idb.ts:104-111` | **回归**：`onversionchange` 关闭连接但不清 memoized `dbPromise`/`readyPromise`；后续 `ready()` 拿回已关闭 `IDBDatabase`，所有写事务抛错，持久化到刷新前失效；R4-27 测试只断言 `closeCalls`。 | 在 versionchange 回调里清空两 memo（或回调上层重置），加触发后写入并重开测试。 |
| R5-09 | `desktop/main.mjs`（R4-15/R4-31） | **测试缺口**：`test/` 对 `loadOrCreateSettingsKey`/`whenReady`/`settings-key` 零覆盖；R4-31 的数据丢失回归（catch 过宽）/R4-15 无自动化护栏。 | 抽出纯 helper 测 `ENOENT` vs 其他错误，或加源码契约断言。 |
| R5-10 | `app/screens/DataScreen.tsx:138-149`、`app/components/ReportContent.tsx:47` 等 | **测试缺口**：R4-25 `STALE_CELLS` 三个键和 L6-8 `React.useMemo` 包装无断言，删掉仍全绿。 | 在 `test/architecture.test.ts` 加文本/导出契约，或用可测导出。 |
| R5-11 | `app/lib/desktopBridge.ts:96-97` | **缺口**：桌面 `loadError` 只在 hydrate 设一次；child 后续重写修复文件并清 `readFailures`，renderer 仍永久返回旧 `loadError`，每个 done 都报「本地数据部分损坏」。 | storeOp 成功后清除对应 ticker 条目，或重新同步 `loadError`。 |

## P3（12）

| id | 位置 | 发现 / 证据 | 修法 |
|---|---|---|---|
| R5-12 | `app/App.tsx:381-383` | `openRun` 成功后的 `.then` 无条件 `drawer.close()`；异步读取期间用户若已返回菜单/打开设置，晚到 close 会误关当前页。 | 仅当 drawer 仍在 history 页时关闭，或在正文区展示 historyError。 |
| R5-13 | `src/store-file.ts:309-326` | meta 合并写期间新 `setMeta` 只递增 `metaVersion` 后返回；若在飞 `writeFile` 失败，循环退出且 `metaWriteScheduled=false`，version 2 没有补写重试，`flush()` 后仅存内存。 | 失败/finally 时若版本落后再调度一次写。 |
| R5-14 | `src/store-file.ts:282` | R4-28 `_meta` 守卫大小写敏感：`_META`/`_Meta` 可过 `isTicker`，在 Windows/macOS 大小写不敏感卷上生成 `_META.json` 与 `_meta.json` 冲突，下次 hydrate 把 meta 当 ticker。 | `fileName.toLowerCase() === META_FILE` 或在 `isTicker` 拒绝大小写不敏感 `_meta`。 |
| R5-15 | `src/store-file.ts:160-176` | `_meta.json` 损坏记入 `readFailures` 后，`enqueuePersistMeta` 成功重写不清该条目；`getLastLoadError()` 永久返回旧错。 | meta 写成功后 `readFailures.delete(META_FILE)`。 |
| R5-16 | `src/llm.ts:265-283` | HTTP 200 合法 JSON 但无 `choices`（`{}`、`{"error":...}`）仍返回 `ok:true`，面板显示可达（空回复）；R4-24 只拦非 JSON。 | 要求 choices 非空才 ok:true，加 `{}` 测试。 |
| R5-17 | `src/llm.ts:183,204,264` | LLM 可达性探测的两次 `fetch` 与 `resp.text()` 都无超时；上游卡住时 Settings 保存按钮长期停在 `checking`。 | 接入 `fetchWithTimeout` + `readBodyWithTimeout`。 |
| R5-18 | `test/use-analysis.test.ts:229-240` | 「cancel 复位运行态」测试假绿：mock runner 立即 resolve，`await start()` 已结束才 `cancel()`，`if (!s.running) return` 令 cancel 从未执行。 | 用 deferred runner 卡住 start，断言 running=true 再 cancel 并检查复位。 |
| R5-19 | `docs/code-review-2026-12-15.md:16-19,229` | 文档称全部 33+25 已修并补回归测试，但 R4-04/05/21/22、8-4/8-5 等 e2e、R4-15/31 桌面项、spec/B4 仅人工/代码复核，无自动测试。 | 文案改为分层口径（已修/自动回归/人工复核）或补最小契约测试。 |
| R5-20 | `test/architecture.test.ts:122-134,296-306,373-380` | 契约 6 无正例样本，且 `scan()` 逐行扫描会漏多行 `envValue(\n 'EXPO_PUBLIC_...')`；契约 5 只匹配模板 `${`，`'unadjusted:' + ticker` 拼接漏网。 | 对拼接后的 stripped 文本跑 predicate，并补正例断言；契约 5 补字面量 key 模式。 |
| R5-21 | `.trellis/spec/testing.md:15`、`ts/index.md:105`、`architecture.md:103-108`、`README.md:126-131` | 门禁改动后文档漂移：仍称 typecheck 只是根 `tsc --noEmit`、desktop/android 直接上传 Release、版本门禁校「七处」而实际 10 字段。 | 按当前 `package.json`/`release.yml` 同步四处描述。 |
| R5-22 | `src/env.ts:4-5` | 注释仍写 3 处 EXPO_PUBLIC 白名单，与 `.trellis/spec/ts/env-switches.md` 的新规则/清单矛盾。 | 改成「凡直接成员访问均豁免，无人工白名单」。 |
| R5-23 | `docs/backlog.md:60` | C2 的已修说明写 `agents.ts:119`，实际 signal 下传在 `src/agents.ts:144-149` / `src/toolLoop.ts:116-121`。 | 修正指针。 |

## 复核通过（摘要）

- 57/58 条上轮声明改动在 HEAD 有代码实现，40+ 有区分性回归测试；R4-01/02/06/07/08/17/20/24、r3 C5/C7/C8/D3/D4/#2/#3/#4/#5/A3/L4-3/L4-4/L4-5/L4-7/L4-8/S5/L6-7/L6-8/8-3..8-7/B2/B4/B6/B7 主体均存在。
- 安全侧 `Origin: null`→403、server region allowlist、`/logs` SEC_HEADERS、release lockfile 双字段校验、tools tsconfig 门禁均核对通过。
- 未发现 P0/P1；上述 P2 主要集中在修复引入的异常路径回归（桌面设置、超时/看门狗、断连背压、IDB versionchange、prefetch 地区）与测试深度。

## 复验方式

```bash
npm run typecheck   # 0 error（含 app 与 tools 两个 tsconfig）
npm test            # 1377 passed / 1 skipped
```
