# 设计矩阵逐格审计 — 2026-11-28

对 `docs/axiomatic-design-2026-11-27.md` §4 矩阵的**每一格**做证据复核,判「固有 / 可删 / 部分」,
并给出成本。基线 `MATRIX_2026_11_28C`(27/81),审计后 `MATRIX_2026_11_28D`(26/81)。

五个只读审计并行执行,线索自 HEAD `35f7b9f`;本文所有 `file:line` 都在该提交上复核过。
文档里的旧行号(`de6904c` 时期)一律不采信。

---

## 0. 结论先行

| 排序 | 动作 | 删格 | 成本 | 决策性质 |
|---|---|---|---|---|
| **A** | `FR7×DP6`:经理不再走工具循环 | ~~−1~~ **撤销** | — | 会为一个矩阵点丢掉真能力,已放弃 |
| **B** | `FR4×DP8`:`deps.today` 改必填 | **−1 ✅ 已完成** | 1 h | 纯重构(无能力损失) |
| **C** | `FR8×DP5` + `FR9×DP5`:记录/事件自带 `nodeName`+`label` | **−1**(净) | ~1 d | 纯重构 |
| **D** | `FR2×DP3`(仅 cn):派生后移到读路径 | **−1**(cn) | 1–1.5 d | 结构决定(HK/US 半个仍固有) |
| — | 其余 21 格 | 0 | — | 固有,见下表 |

**A+B = 2 格 / ~2 小时**。这是整个矩阵里单位成本最低的两格,比本次会话已完成的两次重构便宜一个数量级。

> **A 已撤销。** 复核后认定它不是一个合理的取舍:经理的工具循环同时携带两条边 ——
> 「能按需检索」(真能力) 与「失败时 loop 会把占位文案写进终审结论」(风险)。后者
> 已被 `FinalReport.degraded`(`events.ts:49`) 与 `analysisController.ts:683` 标记,
> 不是静默的。为一个矩阵点删掉前者,是拿能力换数字。
> **B 已执行**(commit 见下),理由在下面 §1 的 FR4×DP8 行。

**另一件事:密度从 27/81 降到 26/81 不是改进。** 复核发现 `FR7×DP7` **从来没有证据**(见 §2),
`docs` §12.3 当时已经分析出「FR7 靠 FR4 那条边、0 处自有读」,但矩阵常数照旧留了 DP7。
拿掉一个不存在的格子,不是把设计变好。可三角化结论不变,最小阻塞核心反而从 6 个 FR 涨到 7 个
(`FR1+FR2+FR3+FR4+FR5+FR6+FR9`)—— 障碍更分散了,不是更弱了。

---

## 1. 逐格判决

固有 = 该 FR 的语义确实需要那个 DP 的知识,注入只是把读取挪一层;可删 = 该 FR 只需一个**值**。

### FR1 — 解析

| 格 | 判决 | 依据 |
|---|---|---|
| FR1×DP1 | **固有(对角)** | `src/market.ts` 单一映射;无 I/O |

### FR2 — 抓取并落库

| 格 | 判决 | 依据 | 备注 |
|---|---|---|---|
| FR2×DP2 | **固有(对角)** | `src/collector.ts:20` `MarketCollector` | — |
| FR2×DP3 | **部分 → 可删(cn 半边)** | `applyCollected.ts:189-194` `composeReports(parseFinanceIndicatorsAllTables(...))` 在落地时算;`:211` `parseCapitalStructure` | HK/US 侧 `deviceYahooCollect.ts:494-512` 仍固有;`f10Text`/`capitalText` **本来就已原样落库**(`:188,:199`),composed 报告是落地时写的派生缓存 |
| FR2×DP7 | **固有** | 15 处写(`replaceDatas/putStock/addPerformanceReports/setMeta`) | 「抓取**并落库**」——写就是 FR 本身;读的一半可外提但格子靠写活着 |
| FR2×DP8 | **固有** | `collector.ts:36`、`applyCollected.ts:139,222`、`deviceYahooCollect.ts:448,493` | 跳过门/时间戳语义就是「库里那条是不是市场本地的今天」,日期不能凭空造。`applyCollected` 已收 `now` 反证了「注入只是挪一层」 |

### FR3 — 派生

| 格 | 判决 | 依据 |
|---|---|---|
| FR3×DP2 | **固有** | `store.ts:13` `volume: number \| null` → `stockNumbers.ts:162` `b.volume ?? NaN`;`adjust.ts:161-165` 全 null `adjClose` → 中止派生。派生输入就是抓取输出,删不掉 |
| FR3×DP3 | **固有(对角)** | 删了 DP3 就空了 |

### FR4 — 组装分析上下文

| 格 | 判决 | 依据 | 备注 |
|---|---|---|---|
| FR4×DP2 | **部分** | `stockInputs.ts:41-45` 读 5 个 meta 槽 | 耦合的是**编码约定**(`''`/`null`/`'1'`/JSON),不是数据。在读取边界解码 ~1 h,但格子只是挪到 FR4×DP3(已 X) |
| FR4×DP3 | **部分** | `pipeline.ts:258` `computeStockNumbers`(只读不算是正确的)+ `:309` `yahooProfileText` | `yahooProfileText` 是**文本格式化**误住在 DP3,挪进 `prompt.ts` ~1–2 h,删的是这条边,格子靠 `computeStockNumbers` 活。**别动 `computeStockNumbers`** —— 挪它就把 FR4×DP7 又造回来 |
| FR4×DP4 | **固有(对角)** | `pipeline.ts:244` 唯一组装点 | — |
| FR4×DP8 | **可删** | `pipeline.ts:248` `deps.today ?? marketToday(market)` | 三个调用点**都已传** `today`(`analysisController.ts:436,602,612`)。删掉 fallback + import,DP4 与时钟的边就没了。诚实标注:FR4 仍然**需要**一个市场本地日期,变的只是「谁读表」 |

### FR5 — 角色分析

| 格 | 判决 | 依据 | 备注 |
|---|---|---|---|
| FR5×DP4 | **部分** | `agents.ts:266-267` `stockInfo(state)` 逐字注入 4 处 | 可删的那一半是**示警通道**:`pipeline.ts:282,291,296` 把政策告警和数据拼成同一串。拆 `state['data_caveats']` ~2 h,挪到 FR5×DP5 |
| FR5×DP5 | **固有(对角)** | `agents.ts:46,134-195` | 报告就是节点产物 |
| FR5×DP6 | **部分** | `committee.ts:161` 工具表下发;`agents.ts:357-387` 交易员 `completeWithTools` | 可删半边是 placeholder 污染意见文本 ~40 min(挪到状态);真删工具边要牺牲多空辩论中的即时检索 —— **不建议** |
| FR5×DP8 | **部分** | `agents.ts:262` `getLastBusinessDay(marketToday(market))` 进系统提示 `{current_date}` | 零注入路径,但管线已存在(`opts.today`)。2–3 h / ~12 处机械修改。把 FR4 和 FR5 一起收:**同一次注入、同一小时** |

### FR6 — 证据/检索

| 格 | 判决 | 依据 |
|---|---|---|
| FR6×DP5 | **固有** | `committee.ts:161-165` 工具表 → `agents.ts:69-71` `bindTools`;工具循环必须由一个握着 LLM+state 的节点**进入** |
| FR6×DP6 | **固有(对角)** | `toolLoop.ts:79` |

### FR7 — 仲裁

| 格 | 判决 | 依据 | 备注 |
|---|---|---|---|
| ~~FR7×DP7~~ | **不存在的格子** | `committee.ts/agents.ts/roleSpecs.ts/toolLoop.ts/webSearch.ts/mcp.ts/billionsTools.ts` 对 `store.` **零命中** | FR7 拿到的是值:`events.ts:245` `stock_information` 字符串 + `materials` promise。已在 `MATRIX_2026_11_28D` 删除 |
| FR7×DP5 | **固有** | `committee.ts:108-125` `buildEdges` | 辩论/修订/终审的顺序**就是**图的边 |
| FR7×DP6 | **可删(最便宜)** | `committee.ts:78` `investment_manager: trader(InvestmentManager)` → 继承了工具循环 → `toolLoop.ts:186-196` 可用 `EXHAUSTED_NO_ANSWER_TEXT`/`NO_CONCLUSION_TEXT` **替换终审结论** | 加一个专用工厂(`new InvestmentManager(llm, config, progress, [], market)`,镜像 `:58-59`)+ 改走 `completeExpert`,~30 min。**代价**:失去「终审按需检索」,且与 `billionsTools.ts:3` 的注释冲突 —— 那条注释要一并改 |

### FR8 — 持久化

| 格 | 判决 | 依据 | 备注 |
|---|---|---|---|
| FR8×DP5 | **可删 → 挪到 DP7** | `historyController.ts:299-305` `enabledRoles().find(x => x.stateKey === o.key)` 再取 `nodeName`/`reviseNodeName` | 归档只存 `Opinion{key,tabTitle,content}`,回放时被迫**反查活的角色表**。记录里带上 `nodeName` 即解(旧记录仍可读,无迁移) |
| FR8×DP7 | **固有** | `lastRun.ts:36,41`、`historyController.ts:243,273` | 运行记录**就是**持久化 |
| FR8×DP8 | **固有,但原证据是错的** | 原文引 `gates.ts:120` —— 那是 DP8 自己的模块内部 | 真正的证据是 `runHistory.ts:234` `groupRunsByDay(list, now = new Date())`(设备本地日分组)。**不是**市场日历。若把 DP8 重定义为「仅市场日历」,此格可删 —— 那是定义选择,不是测量结论。本表保守保留 |

### FR9 — 展示

| 格 | 判决 | 依据 | 备注 |
|---|---|---|---|
| FR9×DP3 | **部分 → 只能靠搬迁删** | `DataScreen.tsx:85` `computeStockNumbers`、`:56-57` 两个 capital parser、`:334` `salesGrossMargin` | 全删 = 把数字落库(挪进 DP7,FR2×DP3 反而涨)→ 净零。便宜的三条边 ~4 h 可删但格子不动 |
| FR9×DP5 | **部分(数据穿透)** | `App.tsx:19,110,122`、`analysisController.ts:655`、`events.ts:142-151`、`historyController.ts:299,304` | 4 处都只用**注册表数据**(`stateKey/tabTitle/nodeName`)。真正的越界是它们 import 了 `committee.ts` 的访问器;`roleSpecs.ts` 本身是零 import 纯数据。与 FR8×DP5 同一处修 ~1 d |
| FR9×DP7 | **固有** | 26 处(24 读 / 2 写),`DataScreen.tsx:42-98` 一站就重读 6 个键 | 任何 selector 层都只是把边**重新挂**过去。真正的收益是去重(DataScreen 与 `readStockInputs` 各读一遍同 6 个键),不是解耦 |
| FR9×DP9 | **固有(对角)** | 屏幕本身 | — |

---

## 2. 本次修掉的账实不符

`MATRIX_2026_11_28B` 和 `C` 都写着 `FR7: [5, 6, 7]`,而 §12.3 的表里明写「FR7 reconcile · rides on
pipeline.ts · 0 own · 共享 FR4 那条边,随它一起死」。分析走到了,常数没跟上。

复核:`grep -n "store\." src/committee.ts src/agents.ts src/roleSpecs.ts src/toolLoop.ts
src/webSearch.ts src/mcp.ts src/billionsTools.ts` → **零命中**。FR7 从不读仓储。

修正后:

```text
2026-11-28D: 26/81 = 32.1%  可三角化=false
  最小阻塞核心: FR1 + FR2 + FR3 + FR4 + FR5 + FR6 + FR9
2026-11-28C: 27/81 = 33.3%  可三角化=false
  最小阻塞核心: FR1 + FR2 + FR4 + FR5 + FR7 + FR9
```

**最小阻塞核心从 6 涨到 7。** 这不能读成「耦合变严重了」,也不能读成「解耦有进展了」——
它读作:之前那个 6 人证明里有一个 FR(FR7)是因为一个不存在的格子才被拉进来的(§12.2 已经从
另一个方向见过同一件事:FR6 出、FR7 进)。障碍的形状变了,结论没变。

---

## 3. 不可删的部分(别再花时间)

- **对角 9 格** —— 定义使然。
- **FR2×DP7 / FR2×DP8** —— 写库、比日期就是 FR2 的语义。注入只是挪一层(`applyCollected` 的
  `input.now` 就是反证:调用方仍在传 `new Date()`)。
- **FR3×DP2** —— 派生输入就是抓取输出。`volume ?? NaN` 那条可以修,但那是 DP2 的 schema 决定,
  不是 DP3 的。
- **FR5×DP5 / FR6×DP5 / FR6×DP6 / FR7×DP5** —— 报告、工具循环、图拓扑本身就是这三条 FR 的实现。
- **FR9×DP7** —— UI 必须读数据。去重有价值(DataScreen 与 `readStockInputs` 同读 6 个键),
  但那不是矩阵格的收益。

---

## 4. 审计本身的问题

1. **FR9×DP7 的 26 处里,有 2 处其实是 FR2**(`runner.ts:74-88` 的 demo 播种是「落库」不是「展示」)。
   若将来把 FR2/FR9 的记账边界划清,26 会变成 24+2。
2. **FR8×DP8 的定义依赖**:保守保留,理由见上。换成严格定义就是 25/81 —— 这是**定义选择**,
   与本次审计的所有可删除格不同类。
3. 五个审计各自独立进行,可能对同一处代码给出不同口径(如 `readStockInputs` 的读取归属)。
   本表以「谁发起」为准,与 §12.2/§12.5 两次重构保持一致。
