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

## 2. 已在同一天修掉的表缺陷(step 0 已执行)

### 2.1 我先前误报的三个“错格”—— 已自证不是错

导入图确实数出三条跨 DP 值 import,但按 §12.16 的判据它们都是 NOT-REAL:

| 边 | 代码 | 为什么不是格 |
| --- | --- | --- |
| `composeYahoo* → quoteSummary` | 3 条值 import | `rawNum/rec/str` 是载荷解析工具(机制) |
| `googleNews → webSearch.decodeEntities` | 1 条 | 零策略文本工具 |
| `useAnalysis → BillionsClient` / `selectCollector` | 2 条 | 造好后注入 = 装配接线 |

它们已进 `ADJUDICATED_ABSENT`(`tools/ad-matrix.mts`),并由新测试逐条核对。
**把“有 import”当成“有格子”是我这一轮的错,不是表的错。**

### 2.2 真错的是三件工具层面的东西

1. **种子只覆盖 DP 的一部分**:`SEEDS.FR6` 4/8、`FR8` 4/11、`FR11` 3/6。
   于是“生成器与记录一致”是人为排除出来的。**已改成种子 = 所属 DP 全集 + 显式 OVERLAY**,
   并由 `test/ad-matrix.test.ts` 断言两者相等。
2. **生成器把 `import type` 算成边**,而判据明确排除类型导入。**已改成只认值 import**。
3. **DP 分类靠正则顺序**(`composeYahoo*` 因 DP3 规则排在前面而归 DP3)。
   **已改成显式 `DP_OVERRIDES`**,并断言“多命中的必须登记”。

### 2.3 两格因此在 `R2U` 入表(34 → 36)

| 格 | 证据 | 判据 |
| --- | --- | --- |
| `FR8×DP3` | `store-file.ts:14` / `store-idb.ts:8` → `dailyBars.ts` 的 `mergeDailyBars`/`unionDailyBars` | 合并去重口径是 DP3 的派生决策 |
| `FR2×DP11` | 3 个采集模块 → `env.ts` 的 `envValue` | **§12.13 删错了**:那句只查了 `switches.ts`,没查 `env.ts` |

`R2U` = **36/99**,核仍是 `{FR4,FR5,FR6,FR8,FR11}`。FR2 新增的是出边(`FR2→FR11` 单向),所以仍是源。
排序不受影响:两格都不是核成员的入边。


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

## 5. 执行顺序(状态:2026-11-28 已执行到第 2 步)

| 步骤 | 状态 | 结果 |
| --- | --- | --- |
| 0 修表 | ✅ 完成 | `R2U` 36/99;种子全集化;生成器只认值 import;新增 `test/ad-matrix.test.ts` 8 条门 |
| 1 FR4 退出 | ✅ 完成 | `R2V` 34/99;核 5→**4**;`readStockInputs` 归 DP7 |
| 2 FR8×DP5 断开 | ✅ 完成 | `R2W` 33/99;核 4→**2**(`{FR6,FR11}`);回放改读快照 |
| 3 FR6×DP11 断开 | ⛔ **不做** | 经反方审议否决:收益是假的(详见矩阵文档 §12.22) |

**验证:** 全量 1211 测试通过 + **web e2e 真实 LLM 全绿** ——
页面渲染 / 分析 1067s 跑完 / **7 个角色 chip 全完成** / 抽屉 / 设置页 / 决策价位列出 16 个价位 /
控制台异常 0。演示模式另跑一次:3s 完成、7 chips、0 异常。
**Android e2e(模拟器,真实 LLM)也全绿:** 安装 → 冷启动 → 点「开始分析」→ 分析 1400.8s
→ **0 条 FATAL** → **7 个 chip 全完成** → 决策价位 13 个 → **openRun 复现历史正文** →
closeRun 恢复实时态。最后两条正好是 step 2 改的那条路径。
(先前那次 web 失败是看门狗在 300s 无进度时中止:网络问题,不是回归。)

### 第 0 步(已完成):修表,先让数字可信

1. `SEEDS.FR6` 补 `llm/retry/toolLoop/billionsClient`;`SEEDS.FR8` 补 `store*`/`metaKeys`/`storeOps`/`desktopBridge`;
   `SEEDS.FR11` 补 `runner`/`capabilities`。重跑 `node --experimental-strip-types tools/ad-matrix-gen.mts`。
2. 修 `tools/ad-matrix.mts` 里「四个种子对 progress 零引用」那句假证据(`FR6×DP10`)。
3. 定 `composeYahoo*.ts` 归 DP2 还是 DP3 —— 实际用**显式覆盖表**定成 DP3,
   并加测试断言“多命中的必须登记”,于是正则顺序不再能静默改格子。
4. `FR2×DP6`、`FR9×DP6` 不入表,理由写进 `ADJUDICATED_ABSENT`。

结果:种子全集 + 只认值 import,生成器从“与记录一致靠人为排除”变成真正的上界。

### 第 1 步(已完成):让 FR4 退出核 —— 5 → 4

实际改动比计划小:`fallbackMarketIntel()` 留着,但它返回 pipeline 自己的常量,
不再 import `mcp.ts`(两处文案仍逐字一致,由测试当漂移探测器)。
`readStockInputs` 搬到新建的 `src/storeInputs.ts`(DP7),`stockInputs.ts` 只剩类型 ——
契约 11 因此新增一条“类型文件的值 import 必须为空”。

1. ~~删 `src/pipeline.ts:355-360` 的 `fallbackMarketIntel()`~~ → 实际保留函数、只切 import。
2. 把 `readStockInputs()`(`src/stockInputs.ts:36-48`)移到装配层(`src/events.ts:9` 已在调它)。
3. 同步改 `test/pipeline.test.ts:174`(它现在断言那两句逐字相等)。

退出条件:`FR4` 行变 `[1,3,4]`,核变 4 人。

### 第 2 步(已完成):砍 `FR8×DP5` —— 4 → 2

实际做法比计划轻:**不动 `Opinion` 的必填字段**,只加可选快照。
1. `Opinion` 加 `nodeName?` / `reviseNodeName?`;`FinalReport` 加 `managerNode?`;
   装配层(`src/events.ts:272-300`,手里本来就有注册表)顺手写进去。
2. `historyController.applyReportBody` 只读快照;`committee` import 变零。
3. `lastRun` 缓存与 `AnalysisRun` 一起延长 —— 否则 lastRun 恢复路径丢经理 chip
   (这一条是测试报出来的,不是设计时想到的)。
4. 旧记录无快照 → chips 留空,正文照常恢复。新增测试钉住这个降级。

### 第 3 步(不做):砍 `FR6×DP11` —— 反方审议否决

**决议:不做。** 四个子代理分两轮审过,反方的五条论据里有两条足以否决:

1. `EXPO_PUBLIC_*` 的**直接** `process.env` 读取会原封不动留下(架构契约 6 按正则豁免)。
   也就是说依赖根本没消失,只是少一行 import —— 拆 import 式地消格子 = 刷指标。
2. 三处现在是**惰性**读取(每次调用重读 env),注入后变成建图时快照;
   `test/rn-env-keys.test.ts` 钉住的正是惰性。

另外三条(模块数从 8 降到 6、注入方本来就有 DP11 边所以矩阵净变化≈ 0、
`probe.mts`/`desktop child.mjs` 没有注入者)不必单独成立,也足够说明这一步的性价比。

**所以核停在 `{FR6,FR11}` 是因为这条边是真的**,不是因为没时间。

**为什么停在这里:** 这一步不是“改几行 import”,而是把 6 个模块里的 **18 处配置读取**
(|模块|处数|内容||---|---|---|
|`webSearch.ts`|4|开关 + maxCalls + TAVILY key|
|`mcp.ts`|4|开关 + TDX key|
|`billionsTools.ts`|3|开关 + key + 默认上限|
|`prefetch.ts`|3|SEARCH/TWITTER/web 三开关|
|`llm.ts`|2|env key|
|`billionsClient.ts`|2|env key|)改成参数,同时**保留现有优先级**
(`显式 opts > 能力开关 > env > 默认`),而这优先级本身目前由
`test/web-search.test.ts` / `test/mcp.test.ts` / `test/billions-tools.test.ts` 钉住。

风险不在代码量,在“参数化时默默改了优先级”:那是真实行为变化(哪些源会被请求、
烧多少额度),而单测只能证明旧断言仍过。所以这一步要么带 e2e 一起做,要么不做。

做完这步的收益是把最后的核 `{FR6,FR11}` 也消掉,密度降到 32/99。计划留在下面。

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

## 7. 三个风险的处理状态(2026-11-28 均已处理)

| # | 风险 | 状态 | 怎么处理的 |
| --- | --- | --- | --- |
| 1 | 契约 9 把 `store.getMeta(overviewStaleKey(ticker))` 钉在 DataScreen 里,它正好是 FR9×DP7 该删的那行 | ✅ 已解 | 契约重写成三层:负向(UI 禁 `*Key(`,只扫代码)、正向(读取面必须存在且被调用)、行为(横幅仍走单源措辞) |
| 2 | `agents.ts` 用 `.replace` 填模板,找不到占位符时静默不替换 | ✅ 已钉 | `test/prompt.test.ts` 新增 4 条:三个 system 占位符、会计注记作用域、`{market_cycle}` 作用域、三市场规则齐备 |
| 3 | 契约 5 的“值 import”门是漏的 | ✅ 已修 | 真正的问题不是单行/多行,而是**整文件豁免**:一句 `import type` 就让整个文件免检。改成逐语句剔除后重扫全树 0 违规,并加 4 条判定自测 |

第 3 条的教训值得单独记:**契约自己也需要被测试**。它当时写得很像“已经防住了”,
但一个 `!/import\s+type\b/` 的取反就把整个文件豁免掉了 —— 断言对象的粒度错了,比断言写错更难发现。


## 8. 复现

```bash
node --experimental-strip-types tools/ad-matrix-gen.mts     # 生成器 vs 记录
node --experimental-strip-types tools/ad-matrix.mts          # 密度 / 可分段性
npx vitest run test/architecture.test.ts                     # 26 条契约
```

第 4 节那张表由 `stronglyConnected(frDependencyGraph(matrix))` 直接算出,改一行 DP 就能重跑。
