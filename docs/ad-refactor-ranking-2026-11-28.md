# AD 重构排序:按矩阵排一遍,再按代码验一遍(2026-11-28)

矩阵:`MATRIX_2026_11_28_R2T`(34/99 = 34.3%),核 `{FR4,FR5,FR6,FR8,FR11}`。
本文回答一个问题:**这五个核成员,先动哪个。**

## 0. 一句话结论

**先动 FR5,再动 FR4,然后 FR6。** 理由不是“谁格子多”,而是:
一次 `FR8×DP5` 的改动就能把 5 人核砍成 2 人(`{FR6,FR11}`);再补 `FR6×DP11` 的开关解析,核**归零**。
两步合计约 1 天。FR4 是 1 小时的快赢,但只把核从 5 人变 4 人。

但**先花 30 分钟修表**:下面第 2 节列了 6 处已知偏差,排序对它们敏感。

## 1. 方法(可复核)

七个并行子代理:5 个逐核成员审计(FR4/5/6/8/11)、1 个导入图测量、1 个架构契约覆盖。

排序公式**在看结果之前**就定下来了,避免事后讲故事:

```text
score(FR) = Σ 入边权重 / Σ 破坏成本
权重  B=2(只读工具值)  C=3(读到并分支于对方词表)   A=1(仅类型)
成本  琐碎=1 中等=2 大=3
```

入边 = 别的 FR 依赖它 DP 的格子;成本 = 把这个格子砍掉要付的工。

## 2. 先修正:表本身有 6 处已知偏差

### 2.1 三个格子错了(导入图实测,不是判断)

| 问题 | 证据 | 后果 |
| --- | --- | --- |
| `FR3×DP2` **删过头** | `composeYahooOverview/Profile/Reports.ts` → `yahoo/quoteSummary.ts` 三条值 import | §12.16 删它用的是「可空 volume」= DP7 的边,而真正的边是 Yahoo 载荷解析 |
| `FR2×DP6` **漏记** | `src/news/googleNews.ts:14` → `webSearch.ts` 的 `decodeEntities` | 采集层反向依赖证据层 |
| `FR9×DP6` **漏记** | `app/hooks/useAnalysis.ts:16` → `billionsClient.ts` 的 `BillionsClient` | 展示层直接造工具客户端 |

**同一个根因**:`composeYahoo*.ts` 被判进 DP3,只因为 `ad-matrix-gen.mts` 里 DP3 的正则排在 DP2 前面。
它是 Yahoo 载荷解析 = 采集代码。若改判 DP2:FR3 行不变(种子不 import 它),
但 **`FR4×DP2` 会从 NOT-REAL 变 REAL**(`pipeline.ts:13` 直接 import 它)。
换一次正则顺序,三个格子一起动 —— 这条必须在排序前定下来。

### 2.2 三行的「实现面」小于种子表,行天生偏窄

| DP | DP 正则覆盖 | `SEEDS` 覆盖 | 被漏掉的边 |
| --- | --- | --- | --- |
| DP6 | 8 个模块 | 4 个 | `toolLoop.ts:10` 真的 import `safeProgress`,所以 §12.15 那句「四个种子对 progress 零引用」**是假的** |
| DP7 | 11 个模块 | 4 个 | `store-file.ts:14` / `store-idb.ts:8` → `dailyBars.ts`(DP3),计入则 FR8 行变 `[1,3,5,7]` |
| DP11 | 6 个模块 | 3 个 | 生成器等于记录,只因为排除了 `runner.ts` / `capabilities.ts` |

**这三条不是小瑕疵**:生成器只走种子,种子少一半,行就少一半。当前 FR8/FR11 与生成器“一致”是人为排除出来的。

### 2.3 因此

排序本身**不依赖**上面这些修正(它用的是已被逐个代码核实过的格子),但「核有多大」「密度多少」依赖。
修正后重跑生成器,再复核第 4 节的删格效果。

## 3. 排序表

| 名次 | FR | 入边(等级) | 权重 | 成本 | score |
| --- | --- | --- | --- | --- | --- |
| 1 | **FR5** 角色图 | `FR8×DP5` C,`FR9×DP5` C | 6 | 2+1=3 | **2.00** |
| 2 | **FR4** 上下文组装 | `FR5×DP4` C | 3 | 2 | **1.50** |
| 3 | **FR8** 持久化 | `FR2×DP7` C,`FR4×DP7` C,`FR9×DP7` C,`FR11×DP7` B | 11 | 3+2+2+1=8 | **1.38** |
| 4 | **FR11** 配置 | `FR5×DP11` C,`FR6×DP11` C,`FR9×DP11` B | 8 | 3+2+1=6 | **1.33** |
| 5 | **FR6** 工具层 | `FR4×DP6` B,`FR5×DP6` C,`FR11×DP6` B | 7 | 1+3+2=6 | **1.17** |

与直觉不同的两点:

- **FR6 排最后**,尽管它是核里最“技术”的一层。原因:它真正的耦合方向是**出边**
  (`FR6→DP11`:18 处读开关/env,6 个模块里 5 个),入边三条里两条只是常量/函数传递。
  按入边排,它自然低。
- **FR5 排第一**,因为它被两个 FR 用**词表**依赖(`stateKey`/`nodeName`/`kind` 共 122 处引用),
  而且它自己的形状最干净:`roleSpecs.ts` 已经是零 import 的纯表。

## 4. 结构杠杆:一次改动能删掉几个核成员

用 `stronglyConnected()` 实跑,不是估算:

| 改动 | 格子 | 强连通核 |
| --- | --- | --- |
| `R2T` 现状 | 34 | `{FR4,FR5,FR6,FR8,FR11}` |
| 删 `FR8×DP5`(RoleSnapshot) | 33 | **`{FR6,FR11}`** |
| 删 `FR8×DP5` + `FR9×DP5` | 32 | `{FR6,FR11}` |
| 删 `FR4×DP6` + `FR4×DP7` | 32 | `{FR5,FR6,FR8,FR11}` |
| 删 `FR6×DP11` | 33 | `{FR4,FR5,FR8,FR11}` |
| 删 `FR8×DP5` **且** `FR6×DP11` | 32 | **空** |
| 删 `FR4×DP6/7` **且** `FR8×DP5` | 31 | `{FR6,FR11}` |

**单次改动收益最大的是 `FR8×DP5`:5 → 2,一步。** 单次改动收益为零的是 `FR9×DP5`
(FR9 是源,本来就不在核内)。

## 5. 执行顺序

### 第 0 步(约 30 分钟):修表,先让数字可信

1. `SEEDS.FR6` 补 `llm/retry/toolLoop/billionsClient`;`SEEDS.FR8` 补 `store*`/`metaKeys`/`storeOps`/`desktopBridge`;
   `SEEDS.FR11` 补 `runner`/`capabilities`。重跑 `node --experimental-strip-types tools/ad-matrix-gen.mts`。
2. 修 `tools/ad-matrix.mts` 里「四个种子对 progress 零引用」那句假证据(`FR6×DP10`)。
3. 定 `composeYahoo*.ts` 归 DP2 还是 DP3 —— 一次决定,三个格子跟着动。
4. 决定 `FR2×DP6`、`FR9×DP6` 两格入不入表。

做完再重跑第 4 节那张表,确认删格收益没变。

### 第 1 步(约 1 小时):让 FR4 退出核 —— 5 → 4

1. 删 `src/pipeline.ts:355-360` 的 `fallbackMarketIntel()` 与 `:11` 的 `MCP_NO_KEY_TEXT` —— 两处调用点本来就注入了 `deps.mcp`。
2. 把 `readStockInputs()`(`src/stockInputs.ts:36-48`)移到装配层(`src/events.ts:9` 已在调它)。
3. 同步改 `test/pipeline.test.ts:174`(它现在断言那两句逐字相等)。

退出条件:`FR4` 行变 `[1,3,4]`,核变 4 人。

### 第 2 步(约半天):砍 `FR8×DP5` —— 5 → 2

1. 把 `RoleSnapshot {stateKey, nodeName, reviseNodeName, kind, tabTitle}` 写进 `Opinion`(`src/runHistory.ts:8` 的写入点是 `historyController.ts:330`)。
2. 回放 `historyController.ts:299-305` 改为读记录,registry 只做兜底。
3. **先补一个测试**:今天 `test/history-controller.test.ts` 从不断言 `openRun` 之后的 statuses。
4. 顺手修一处不一致:`roleSpecs.ts:101-103` 规定「未知角色必须抛」,而 `historyController.ts:300` 是 `if (!r) continue` 静默跳过。

### 第 3 步(约半天):砍 `FR6×DP11` —— 核归零

1. `assembleTools`(`app/lib/runner.ts:288-305`)降为 `src/toolRegistry.ts`,删 `committee.ts:161` 的重复门禁。
2. 四个工厂收 `{enabled,maxCalls,apiKey,sources}`:`webSearch.ts:30,261`、`billionsTools.ts:112-120`、`mcp.ts:233-238,284`、`prefetch.ts:137-139`。
3. 删 `src/switches.ts:69-72` 的环境变量兜底 —— 今天它让每个消费者都有第二条静默配置通道。
4. `test/switches.test.ts:46-52` 断言的是兜底本身,要一起改。

### 每一步都要加一条契约(今天的测试网是空的)

26 条架构契约里,**核内 5 条边有 4 条没有任何断言**,而且 24 条是「不许重新耦合」而不是「不许悄悄拆掉」。
所以「删边看红」现在是假的。按风险补三条(每条一句话):

1. `src/agents.ts`/`src/committee.ts` 不得直接引用 `switches.ts`/`capabilities` 符号(护 `FR5×DP11`)。
2. 提示词字面量只许出现在 `src/prompt.ts`,`agents.ts` 只能 import 导出名(护 `FR5×DP4`)。
3. `webSearch.ts`/`mcp.ts`/`billionsTools.ts` 的能力读取必须走参数,不许直接读 `switches.ts`/`env.ts`(护 `FR6×DP11`)。

## 6. 五个核成员各自的一句话结论

- **FR5**:形状最好(`roleSpecs.ts` 是零 import 纯表),被依赖最重(122 处词表引用)。先把它做成“快照可持久化”,同时解开 FR8 和 FR9 两条入边。
- **FR4**:出口只有两个能进核(`MCP_NO_KEY_TEXT` 与 `readStockInputs`),**1 小时就能让它变纯汇**。它进核不是因为它耦合别人,是因为两处本该在装配层的东西留在了里面。
- **FR6**:入边薄、出边厚。真正的病是 18 处自己读开关/env,而不是别人依赖它。
- **FR8**:扇入最大(4 个 FR),但三处是不同病灶:`metaKeys` 泄露键名与值形状(FR2/FR4/FR9 各重复实现读+解析+分支)、`desktopBridge` 是端口(FR11 其实健康)。
  一次「给 DP7 补类型化读取器」能把 3 条 C 降到 B。
- **FR11**:三个入边都真。病灶是 `runner.ts` 一个文件里同时住着**配置策略**和**装配根** —— 矩阵把它算成 DP11,而文档 §12.14 说它是装配根。两者只能对一个。

## 7. 三个不会自己消失的风险

1. **`architecture.test.ts:369` 把修复钉死了**:它断言 `DataScreen.tsx` 里出现字面量 `store.getMeta(overviewStaleKey(ticker))`。
   这正好是 FR9×DP7 该被删掉的那行。重构该测试得和重构代码同一步做。
2. **`agents.ts:285-293` 用 `.replace` 拼提示词**:找不到占位符时**静默不替换**,不抛错。
   改模板名不会红,只会让角色收到半截提示词。`test/prompt.test.ts` 只锁字面量,不锁占位符集合。
3. **契约 5(`:193`)只看单行 import**:本仓自己的多行 import 写法从它底下溜过去。这条“门”是漏的。

## 8. 复现

```bash
node --experimental-strip-types tools/ad-matrix-gen.mts     # 生成器 vs 记录
node --experimental-strip-types tools/ad-matrix.mts          # 密度 / 可分段性
npx vitest run test/architecture.test.ts                     # 26 条契约
```

第 4 节那张表由 `stronglyConnected(frDependencyGraph(matrix))` 直接算出,改一行 DP 就能重跑。
