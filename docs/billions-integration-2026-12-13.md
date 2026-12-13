# 亿信 Fin 开放平台集成 —— 2026-12-13 扩面与收缩

承接 08-13 的初版移植（4 端点薄包装）。本轮把上游新增能力接上、把实测用不了
的部分剪掉，并把三处"能编译但跑不通"的缺陷修好。

所有结论都有实测依据：浏览器内经 `/billions-proxy` 打真实上游、Node 直连打真实
上游、或上游返回体原文。没有一条是照规范推断的 —— 规范与实际在三处不一致（见
「与规范不符」）。

## 一、接口覆盖：9 个接口，接 6 个

| 接口 | 状态 | 说明 |
| --- | --- | --- |
| `POST /v1/fin_db` | ✅ | 自然语言金融问数；`mode` 缺省 fast，`not_matched` 自动改 deep |
| `POST /v2/search` | ✅ | 18 个 source（12-13 扩：`rumour` + 9 个社交平台） |
| `POST /v2/twitter/search` | ⚠️ | 仅预抓使用，**工具已删**（见「收缩」） |
| `POST /v2/fetch` | ✅ | url 与 announcement 的 doc_id 可用；report/meeting 403 |
| `POST /v2/ominigraphsearch/query` | ✅ | 12-13 新接：产业图谱（供应链/产能/经营） |
| `POST /v2/findataea/extract_and_align` | ✅ | 12-13 新接：实体抽取与证券标识对齐 |
| `POST /v2/media/task` | ✖️ | 未接：视频解析，与本产品场景无关 |
| `POST /v2/document/tasks` | ✖️ | 未接：PDF 解析需预签名直传（跨 host，web 端代理架构不支持） |
| `POST /v2/doc-translation/tasks` | ✖️ | 未接：文件翻译，与本产品场景无关 |

发现入口：`https://openapi.billionsintelligence.com/.well-known/api-catalog`
（无需登录，列出全部接口与各自的 OpenAPI 规范地址）。

## 二、模型可见的工具：3 件套 → 4 件套

| 工具 | 能力 | 默认上限 |
| --- | --- | --- |
| `billions_search` | 检索 18 源 | 3 |
| `billions_fetch` | 网址/公告全文 | 3 |
| `billions_industry_graph` | 产业图谱问数 | 2 |
| `billions_entity` | 实体抽取对齐 | 2 |

绑定面：`bullish_trader` / `bearish_trader` / `investment_manager`（`llm.bindTools`）。
专家节点不绑工具（`expert()` 丢弃数组），信息面分析师拿的是预抓素材而非工具。

## 三、修掉的三处"能编译跑不通"

### 1. 代理超时把 deep 档掐死

`app/lib/proxies.cjs` 原用一个全局 25s 超时，而客户端给 `fin_db` 的预算是 120s。
浏览器实测：`mode:"deep"` 请求超过 25s → 自家代理回 504，于是上游"建议改 deep"
变成了必然失败。

改为按路径取：`fin_db`/`search`/`twitter` 125s、`fetch` 95s、`ominigraphsearch`
125s、`findataea` 300s（均 ≥ 对应客户端超时）。

### 2. fin_db 的 fast 档对 A 股银行匹配不到模板库

上游返回：

```json
{"success":false,"result":[],"desc":"fast 模式未匹配到支持模板快速执行的数据库，可改用 deep 模式",
 "result_state":"failed","failure_code":"not_matched","retryable":false}
```

`not_matched` 是上游明确给的改档提示，不是网络抖动。`app/lib/runner.ts` 现在只在
该码上补试一次 deep，其余错误一律不重试（保持 client 不重试纪律）。

浏览器实证：`reqid=139` fast（无 `mode`）→ `not_matched`；`reqid=140` **`mode:"deep"`**。

### 3. 错误体形态不统一，最有用的字段被丢掉

`_post` 原本只读 `error`/`code`，而实测存在两种它不认识的成功外表失败：

- 网关拒绝：`{"message":"Fetch admission denied","http_status_code":403}`
- fin_db 业务失败：`{"desc":"…","failure_code":"not_matched"}`

两类的失败原因都会被降级成一句 `HTTP 403` / `success=false`。现由
`parseErrorBody` 分字段提取（`code` 只收错误码，`message` 只当可读原因）。

## 四、收缩：删掉重复与失效面

三处都先做了实测确认，不是凭规范推断。

1. **`billions_twitter` 删除（工具 5→4）。** `billions_search` 已能取
   `source=twitter/weibo/zhihu/…` 共 10 个社交平台，而 `twitter/search` 走另一个
   计费指标 `twitter.requests` —— 两条路可对同一数据重复花钱。
   **但 `client.twitterSearch` 与 `src/prefetch.ts` 的 twitter 预抓保留**：那是
   信息面分析师拿社交情绪的唯一途径（预抓不走工具）。`TWITTER` 能力闸随之删除，
   预抓改跟随 `SEARCH` 闸 —— 删闸后若不改这里，预抓会静默失联（本轮一并修掉，
   并加测试钉住）。

2. **`fetch` 的 `report`/`meeting`/`expert` 从 schema 剪掉。** 实测：

   | source | search | fetch doc_id |
   | --- | --- | --- |
   | `announcement` | 200 | ✅ 200，812 字符 |
   | `report` | 200 | ❌ 403 `Fetch admission denied` |
   | `meeting` | 200 | ❌ 403 同上 |

   订阅不含研报/纪要全文。client 仍保留支持，开通后加回 `FETCH_SOURCES` 即可。

3. **`BILLIONS_FINDB_MODE` 删除。** web 端 `envValue()` 恒 `undefined`（没有
   `process`），只有 Node/RN 拿得到；`not_matched` 自动改档已覆盖真实场景。

## 五、与规范不符（照规范写会踩坑）

1. **`findataea` 有 `success` 字段。** 规范的响应判定段只写 `{result, code, message}`，
   实测返回带 `success: true`。成功判定仍按规范三条（2xx + `code==200` +
   `result` 为数组）实现，因为业务失败确实可能以 2xx 返回。
2. **`ominigraphsearch` 单次可达 25.7s。** 规范只说"客户端超时建议不低于 120s"，
   实测一次 supply 查询 25.7s —— 恰好越过旧代理的 25s 上限。
3. **`ominigraphsearch` 的 422 携带可操作信息。** `clarification_needed`（实体歧义）
   带 `data.candidates`，`unsupported` 带原因。`_post` 加了 `absorb` 通道放行这两类
   422，否则模型只能盲目重问同一问题。

## 六、验证记录

- 单元/集成：`npx vitest run` → 1307 passed。
- 类型：`tsc --noEmit` 与 `tsc -p app/tsconfig.json --noEmit` 均干净。
- 浏览器（headless Chrome + CDP，经同源 `/billions-proxy`）：
  - `search` 四源并发（公告/研报/新闻/传闻）+ twitter 预抓，全部 200
  - `fin_db` 默认 200/9.6s；`mode:deep` 200/3.0s（上游接受该参数）
  - `source=rumour` 200/600ms/3 条目
  - `findataea` 200/792ms，`宁德时代 → 300750.SZ`
  - `ominigraphsearch` 200/16.8s，`status:"ok"`，auto 路由到 `supply`
  - 面板出现 GRAPH/ENTITY 开关与上限（默认 2），TWITTER 行已消失

## 七、未做与开放项

1. **提示词未点名图谱/实体工具。** `test/prompt.test.ts` 把 5 份提示词锁成 Python
   原文逐字节一致（AC6）。交易员提示词只写「可使用联网搜索工具」，因此新工具虽然
   绑定且描述完整，实际被主动调用的概率低。**这是有意保留的取舍**：改了就要更新
   `test/fixtures/prompts.json` 并记录偏离。
2. **无工具调用可观测性。** 界面与日志都不记录一次运行调用了哪些工具，只能靠
   DevTools 看网络请求。"新工具到底用没用"这个问题目前无法在应用内回答。
3. **研报/纪要全文仍受订阅限制**（403），代码已就绪。
4. **图谱对金融股返回 0 行**（银行没有供应链）—— 正常，但工具描述未说明适用范围。
