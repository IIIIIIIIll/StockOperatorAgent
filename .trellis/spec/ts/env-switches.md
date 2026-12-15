---
description: 环境变量单点读取、能力开关显式注入、EXPO_PUBLIC_* 编译期内联与密钥轮换、平台探针单面
paths:
  - src/env.ts
  - src/switches.ts
  - src/log.ts
  - app/lib/settings.ts
---

# 环境变量、能力开关与密钥

## env 单点(src/env.ts)

`envValue(name)` 是 src 下 process.env 读取唯一入口(typeof process 守卫单点;
web 无 process → undefined、RN 为 Metro polyfill、Node 原生)。**process.env
零写入**(architecture 契约 6,赋值/delete 零容忍)。EXPO_PUBLIC_* **直接成员
访问**豁免——babel-preset-expo 只静态内联直接访问,`const env = process.env`
别名逃逸 → release 运行时缺失。**豁免规则 = 「凡 `process.env.EXPO_PUBLIC_*`
且为直接成员访问」**（契约 6 已机器校验），不维护人工白名单——历史白名单

drift 过两次。当前直接读取点（2026-12-15 实测，src 共 9 文件 12 处）：`src/llm.ts`
（×2）、`src/mcp.ts`、`src/news/googleNews.ts`、`src/webCollect.ts`、
`src/yahoo/webYahooCollect.ts`、`src/billionsClient.ts`、`src/log.ts`
（×2：`EXPO_PUBLIC_LOG_ENDPOINT` 与 `EXPO_PUBLIC_SOA_ACCESS_TOKEN`）、
`src/webSearch.ts`（×2）、`src/tdx/deviceCollect.ts`；另 `app/lib/settings.ts`
3 键（`EXPO_PUBLIC_LLM_API_KEY/MODEL/BASE_URL`，共 6 次成员访问）。
**禁止 `envValue('EXPO_PUBLIC_…')` 动态读取**（契约 6 机器校验）：字符串名
经 envValue 查表同样逃逸 babel 静态内联，release 运行时恒空。

优先级:**构造注入 > envValue > 默认**。

## 能力开关(src/switches.ts)

- **process.env 零写入**:能力开关经 `setCapabilitySwitches`(语义 enabled)
  显式注入;消费点(committee/webSearch/mcp/billionsTools/agents)惰性读
  `getCapabilitySwitches()`。
- 未注入 → `fromEnv()` 从 DISABLED 键反推(tdxMcp: `TDX_MCP_DISABLED`、
  webSearch: `WEB_SEARCH_DISABLED`、billions/search/fetch/graph/entity/findb/
  analyst: `BILLIONS_*_DISABLED`;`WEB_SEARCH_MAX_CALLS` 读上限)、与旧
  envDisabledBool 逐位等价。`billions_twitter` 与 `BILLIONS_TWITTER_DISABLED`
  已删（13-12 工具去重）。
- 面板开关映射 `switchesToCapabilities`(app/lib/settings.ts,五值
  `webSearchMax` → `webSearchMaxCalls`（默认 5）、`searchMax/fetchMax/graphMax/
  entityMax` 经 assembleTools → maxCallsByCap 注入，默认 3/3/2/2，与
  `BILLIONS_DEFAULT_MAX` 同源);App start/onSettingsChange 注入。

## EXPO_PUBLIC_* 密钥(08-17 泄露实证)

- **编译期内联**:`expo export`/gradle bundle 把 `app/.env` 的 EXPO_PUBLIC_*
  值**写死进 JS bundle**(web dist 与 Android bundle 都是);桌面打包把
  `app/dist` 整体带入安装包 → 发布包 = 密钥公开。
- **构建产物若发现旧值残留**:`expo export --clear` + 删 `/tmp/metro-cache*`
  (metro 持久化缓存复用旧 transform,清空 .env 后 bundle 仍含旧值,hash 不变
  即缓存命中)。
- **正式发布构建时 `app/.env` 的 EXPO_PUBLIC_LLM_* 必须留空**,密钥走设置面板  运行时输入(localStorage);兜底注入只允许私有自用构建。**密钥进过公开产物
  → 轮换**。

## 平台探针单面(08-16-audit-remediation)

平台判定统一经 `src/log.ts` `detectPlatform()`(web→rn→node);`typeof window`
守卫探针(App.tsx __soa 钩子、log.ts/webSearch.ts 模块级 `declare const window`)
是**运行时守卫而非 global 增强**,不违反架构契约 4(契约 4 只禁 declare global
块内 DOM 全局名)。origin 等数据读取用 `location?.origin ?? ''`(不经平台门——
测试 stub location 环境仍需读取)。日志出口统一 src/log.ts(web 上报 /logs +
RN 沙盒 + Node),新增日志调用一律经它,禁第二出口(契约 7 防 lib/log 回潮)。

## LLM 配置字符串净化(11-04-fakeip-proxy-fix 的 NUL 净化半;原记作 11-04-llm-url-nul,该任务目录不存在)

三键(尤其 Base URL)必须经 `src/llm.ts` `sanitizeLlmValue` 净化(剥控制字符
+ trim)。Android 实测(2026-11-04):Base URL 尾部夹一个粘贴带入的 NUL
(`\u0000`)时,路径/模型/key 全对但 undici 回 400、OkHttp 回 404 —— 日志和 UI
都指向「路径或模型不存在」,用户无从自行诊断。净化入口四处:`createLlm`、
`toLlmConfig`、`probeLlmReachability`、`saveSettings`(落盘前 —— 否则下次启动
读回仍带毒)。`probeLlmReachability` 2026-11-29 从 `app/lib/settings.ts` 搬到
`src/llm.ts`(第二套 LLM 传输收口到 DP6)。同轮旁证:方舟 coding 套餐的模型只挂在 `/api/coding/v3` 上,
拿 `/api/v3` 打会回 `InvalidEndpointOrModel.NotFound`(404),不是配置写错。
