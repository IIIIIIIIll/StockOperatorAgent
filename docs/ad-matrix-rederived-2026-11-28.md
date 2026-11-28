# 设计矩阵：从代码重新推导 — 2026-11-28

本文取代 `docs/axiomatic-design-2026-11-27.md` §3/§4/§5 作为矩阵的**唯一现状来源**。
旧矩阵不是"某几格算错了",是**量错了对象**;而且它从来没写明计数规则。

基线 HEAD `1783a0a`。所有 `file:line` 在 HEAD 上复核。

---

## 0. 一句话结论

**旧矩阵的 30.9% 不是"耦合度",是一个从未定义过的量的读数。** 按一条能执行、且与仓库自身
注释一致的规则重新推导后,这个仓库是 **54/121 = 44.6%**,而且比旧数字**更密**——
因为它终于把「编排」和「配置」当成设计参数算了进去,而在旧表里前者被归入展示、后者根本不存在。

它仍然**不可三角化**,但阻塞证书从 7 个 FR 缩到 4 个:

```text
2026-11-28-R2: 54/121 = 44.6%  可三角化=false
  最小阻塞核心: FR2 + FR4 + FR10 + FR11
2026-11-28E:    25/81  = 30.9%  可三角化=false
  最小阻塞核心: FR1 + FR2 + FR4 + FR5 + FR6 + FR8 + FR9
```

四个 FR 的证书比七个更能指认该改哪里(**见 §8 第 1 条与 §10**)。

---

## 1. 计数规则(旧表从未给出,这是所有旧数字不可比的根因)

> **X(FR_i, DP_j) = 1 当且仅当 DP_j 拥有的某个决策**(分支、模式/开关、存储布局、读时钟、
> 拓不拓)**能在不以参数形式出现在 FR_i 接口上的前提下改变 FR_i 的输出**;
> 一个值被传进来 —— 不论它是怎么算出来的 —— 都不算格子。

为什么是这条:

- **模块边规则(R1)**已经被仓库自己否掉了:`src/stockNumbers.ts:10-12` 写明
  「本模块是**纯函数面**:无 store、无时钟、无开关、无 process.env …… 要读数据请由调用方传进来」,
  而 `:55` 写「`capital` / `today` 由调用方注入」。按 R1 这个纯叶子因为 import 了
  `overview.ts`/`indicators.ts`/`f10.ts` 就算重度耦合 —— 与模块作者的意图相反。
- **数据流规则(R3)** 恒饱和:任何 FR 的输出追溯到底都来自别的 DP,它永远减不下去。
  只适合做"为什么这条数据可信"的解释,不能当矩阵。

R1 / R2 / R3 在 8 个具体依赖实例上的对照见 §7。

---

## 2. 重新推导的 DP 集(11 个,旧表 9 个)

| ID | DP | 模块 | 旧表差异 |
|---|---|---|---|
| DP1 | 市场模型 | `src/market.ts`, `app/lib/startGuards.ts` | 不变 |
| DP2 | 采集:源 + 传输 + 落库 | `src/tdx/*`, `src/yahoo/*`, `src/eastmoney/*`, `src/news/googleNews.ts`, `src/webCollect.ts`, `src/applyCollected.ts`, `src/collector.ts`, **`src/prefetch.ts`**, `app/lib/collectorSelection.ts`, `app/lib/proxies.cjs` | +`prefetch.ts`(它从 DP5 搬出来后属于采集) |
| DP3 | 派生 | `src/{indicators,overview,reports,f10,adjust,chartData,stockNumbers,periods,dailyBars,billionsFormat}.ts`, `src/yahoo/composeYahoo*.ts` | +`stockNumbers`/`periods`/`dailyBars`/`billionsFormat` |
| DP4 | 上下文组装 | `src/pipeline.ts`, `src/prompt.ts`, **`src/stockInputs.ts`** | +`stockInputs`(§12.2 只在散文里认过它,表里一直没有) |
| DP5 | 角色图 + 角色注册表 | `src/agents.ts`, `src/committee.ts`, `src/roleSpecs.ts` | 不变 |
| DP6 | 模型调用 + 工具层 | **`src/llm.ts`, `src/retry.ts`**, `src/{toolLoop,webSearch,mcp,billionsClient,billionsTools,timeout}.ts` | +`llm`/`retry`(旧表完全没有) |
| DP7 | 持久化 | `src/store*.ts`, `src/metaKeys.ts`, **`src/lastRun.ts`, `src/runHistory.ts`, `src/storeOps.ts`**, `app/lib/runArchive.ts`, `app/lib/desktopBridge.ts` | +三个模块 |
| DP8 | 市场日历 + 新鲜度策略 | `src/gates.ts` + 采集侧跳采门 | 不变 |
| DP9 | 展示 | `app/screens/*`, `app/components/*`, `app/App.tsx`, `src/{chartLayout,chartHtml,format,levels}.ts` | −`events.ts`、+`App.tsx`/`format` |
| **DP10** | **运行编排 + 事件协议** | `src/events.ts`, `src/progress.ts`, `app/lib/{analysisController,historyController,eventReduce,analysisNotifier,runWatchdog,keepAliveGrace,analysisState}.ts` | **新增。`src/events.ts` 旧表归在「展示」** |
| **DP11** | **配置 + 能力门 + 组装根** | `app/lib/{settings,settingsStore,capabilities,runner}.ts`, `src/switches.ts`, `src/env.ts` | **新增。旧表没有家,`runner.ts` 被塞进 DP2** |

**不算 DP 的叶子**:`src/format.ts`、`src/degradation.ts`(零政策,被 6 个模块跨 5 个 DP import)、
`src/dailyBars.ts`、`src/periods.ts`、`src/billionsFormat.ts`、`src/metaKeys.ts`、`src/log.ts`、
`src/timeout.ts`。

`src/degradation.ts` 的旧归类是硬伤:旧表把它写进 DP6 并加了个 "(vocabulary only)" 的括号,
而 `e9ec993` 让 `DataScreen.tsx:13` 直接 import 它 —— **那个括号是唯一让 FR9×DP6 不被记账的东西**。
括号是承重的,不是装饰。

---

## 3. 重新推导的 FR 集

旧 FR1「解析 ticker 属于哪个市场」**不存在**:市场是用户手选(`app/App.tsx:63`),
`detectMarket` 从不在输入边界上被调用,只活在 Yahoo 采集内部选探针路径(`deviceYahooCollect.ts:401,426`)。
输入边界真正做的事是**接受/拒绝 + 规范化键**。

| ID | 需求 | 旧表差异 |
|---|---|---|
| FR1 | 接受并校验分析请求(规范键 + 可执行错误文案) | **重定义**(旧版把 DP 写成了 FR) |
| FR2 | 从供应商采集并落进 store 模型 | 旧版把「新鲜度复用」塞在这行/FR8 |
| FR2.1 | 仍有效的当天/当季数据不重复采集 | **从旧 FR8 拆出** |
| FR3 | 派生确定性数字序列(指标/概览/财务趋势/qfq/图序列) | 措辞收紧 |
| FR4 | 无丢失、无编造地组装分析上下文(5 段) | 不变 |
| FR5 | 产出互相独立的各学科分析(4 个 tab) | 不变 |
| FR6 | 用外部检索证据支撑分析 | 不变 |
| FR7 | 把对立论点收敛成一个决策 | 不变 |
| FR8.1 | 重启后恢复最后一次结果,不重跑 | **从旧 FR8 拆出** |
| FR8.2 | 浏览/重开/删除历史运行 | **从旧 FR8 拆出** |
| FR9 | 呈现已完成运行(表/图/价位轴/报告/结论) | 旧版把「进度」混在这行 |
| FR10 | 运行控制与活性(可观察/可取消/保活/连接恢复) | **旧表的约束 C3 提升** |
| FR11 | 配置运行(端点/模型/密钥/能力开关/预算) | **旧表的约束 C2 提升** |

约束(4,不计入矩阵):C1 三平台同行为; C2 **不静默替换**(降级/缺失/陈旧一律在展示面标注);
C3 凭据不出设备; C4 外部调用有界延迟。

---

## 4. 矩阵(R2 规则)

13 行(含两个子 FR)× 11 DP。子 FR 单独成行是为了让证据可指:
`FR2.1` 与 `FR8.1/8.2` 各自有独立的验收与失败模式。

| | DP1 | DP2 | DP3 | DP4 | DP5 | DP6 | DP7 | DP8 | DP9 | DP10 | DP11 | Σ |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **FR1** 校验并规范化 | X | X | | | | | | | | | | 2 |
| **FR2** 采集并落库 | X | X | X | | | | X | X | | | X | 6 |
| **FR2.1** 不重复采集 | X | X | | | | | X | X | | | X | 5 |
| **FR3** 派生数字 | | X | X | | | | | | | | | 2 |
| **FR4** 组装上下文 | | X | X | X | | | | | | | | 3 |
| **FR5** 独立分析 | | | | | X | X | | X | | X | | 4 |
| **FR6** 检索证据 | | X | | | X | X | | | | X | | 4 |
| **FR7** 收敛决策 | | | | | X | X | | | | X | | 3 |
| **FR8.1** 恢复上次 | X | | | | X | | X | | X | X | X | 6 |
| **FR8.2** 浏览历史 | X* | | | | X | | X | | X | X | X | 6 |
| **FR9** 呈现运行 | X | | X | | X | | X | | X | X | X | 7 |
| **FR10** 运行控制 | X | X | | X | X | X | X | X | X | ⊗ | X | 10 |
| **FR11** 配置运行 | | X | | | X | X | X | | X | X | ⊗ | 7 |

`*` FR8.2×DP1 只在一次性迁移路径上成立(`RUN_HISTORY_MIGRATED_KEY` 门控),稳态为零 ——
这是范围选择,不是测量。

**密度:65/143 = 45.5%。** 把两个子 FR 并回父行(11×11,121 格)后:**54/121 = 44.6%**。

### 列扇入(11×11)

| DP | 扇入 | 谁 |
|---|---|---|
| **DP2 采集** | **7** | FR1,2,3,4,6,10,11 |
| **DP5 角色图** | **7** | FR5,6,7,8,9,10,11 |
| **DP10 编排** | **7** | FR5,6,7,8,9,10,11 |
| DP1 市场模型 | 5 | FR1,2,8,9,10 |
| DP6 模型/工具 | 5 | FR5,6,7,10,11 |
| DP7 持久化 | 5 | FR2,8,9,10,11 |
| DP11 配置 | 5 | FR2,8,9,10,11 |
| DP3 派生 | 4 | FR2,3,4,9 |
| DP9 展示 | 4 | FR8,9,10,11 |
| DP8 日历 | 3 | FR2,5,10 |
| DP4 组装 | 2 | FR4,10 |

---

## 5. 旧矩阵具体错在哪(每条都已复核)

| # | 缺陷 | 证据 |
|---|---|---|
| 1 | `FR9×DP1` 在所有版本中都缺 | `DataScreen.tsx:14` 自 `0cfbe73` 起 import `marketInfo`;而文档 §4 明写「Checked empty: FR9×DP1/DP2」 |
| 2 | `FR9×DP6` 漏账 | `DataScreen.tsx:13` import `degradation.ts`(旧表归 DP6),`e9ec993` 加入,未记账;靠 "(vocabulary only)" 括号吸收 |
| 3 | `FR7×DP7` 是幻影格 | committee/agents/roleSpecs/toolLoop/webSearch/mcp/billionsTools 对 `store.` 零命中 |
| 4 | 11-26 → 11-27 的 25→31 是**换量具** | `c3b8de2` 改了 5 个 DP 定义 + FR2 定义,+6 格,**源码零改动** |
| 5 | 11-26 的 25/81 与 11-28E 的 25/81 是**不相交矩阵的同一个数** | 前者 FR9=[5,7,9],后者 FR9=[3,5,7,9] |
| 6 | 29/81 从未进过文档 | 只在 `14c02cf` 的 commit message 里 |
| 7 | 计数规则从未写出 | 实际一直在用模块边规则,而仓库自己的模块注释反对这条规则 |

第 4 条最要紧:**+23.8% 的相对密度变化,大半是把量具改了。** 而 11-27 之后的所有数字
(29/28/27/26/25)共享同一量具,所以那一段是可比的 —— 只是它们量的东西按 §1 是错的。

---

## 6. 这一周的工作在新规则下值多少

三次"删格"(FR4×DP7、FR4×DP5、FR4×DP8)按**模块边规则**记账是 −3,
按**决策面规则**是:

| 提交 | 判定 | 理由 |
|---|---|---|
| `f439ca2` FR4×DP7 | **真删** | `pipeline.ts` 不再知道仓储;`stockInputs.ts` 的键清单在 R2 下是 DP7 的存储布局决策,但它已经不在 FR4 内部 —— 它是 FR4 的一个**参数**(`inputs`) |
| `35f7b9f` FR4×DP5 | **真删** | 「拓不拓」这个决策搬到了编排层,角色侧只剩 `await` |
| `c766736` FR4×DP8 | **真删** | 代码路径消失(静默默认值 → 编译错),不是地址变化 |

但在 R2 下,新矩阵里 FR4 只剩 `[2,3,4]` —— 与旧的 `[2,3,4]` 相同。**这一周没有改变 FR4 的格子数。**
它改变的是:FR4 现在对仓储、时钟、网络三样都只看得到参数,`test/architecture.test.ts` 契约 11/12/13
把这条钉住。那是**可测性收益**,不是矩阵收益。

要分清的是:旧表把 FR4×DP7/DP5/DP8 记成了 X,新表也记成 X(通过 DP2/DP3/DP4)。
按 R2,`pipeline.ts` 收 `inputs`/`today` 之后那些格子**本来就不该存在** —— 旧表多记了三格,
这一周把真实值补齐了,而不是减了三格。

---

## 7. 三条候选规则在 8 个实例上的对照

| # | 实例 | R1 边 | R2 决策面 | R3 数据流 |
|---|---|---|---|---|
| 1 | `pipeline.ts` → `computeStockNumbers` | Y | **N**(纯函数,数字全在返回值里) | Y |
| 2 | `events.ts:228` `readStockInputs` | Y | **Y**(「哪些槽算输入」是存储布局决策) | Y |
| 3 | `stockInputs.ts` 读 5 个 meta 键 | Y | **Y**(整个模块体就是这个决策) | Y |
| 4 | `agents.ts` await 注入的 `materials` | Y(仅为 `materialsContext` 格式化) | **N** | Y |
| 5 | `events.ts:244` 发起 `prefetchMaterials` | Y | **N**(发起时刻不决定 FR4 输出) | Y |
| 6 | `pipeline.ts` 收 `deps.today: string` | **N** | **N** | Y |
| 7 | `agents.ts:262` `getLastBusinessDay(marketToday(market))` | Y | **Y**(未参数化的时钟决策) | Y |
| 8 | `DataScreen.tsx:85` `computeStockNumbers` | Y | **N**(纯函数,差异是 FR9 自己的显式参数) | Y |

R1: 7/8 · R2: **3/8** · R3: 8/8(恒饱和)。

---

## 8. 新矩阵说的三件事

1. **FR5 与 FR7 共用 DP5。** 「独立分析」与「收敛决策」由同一个设计参数(角色图拓扑)实现。
   AD 上这不算错,但它意味着:改拓扑不可能只服务其中一条。这是旧表看不见的 —— 旧表把
   FR7×DP5 记成格,却没人注意到它和 FR5 是同一个实现。
2. **编排(DP10)与采集(DP2)和角色图并列,都是 7 扇入。** `src/events.ts` 在旧表里被当成展示,
   于是它承担的所有耦合都不计数。任何后续解耦的候选目标里,它至少和 DP5 同等重要。
3. **FR10(运行控制)几乎全连(10/11)。** 它可能不该是 FR —— 一个不产出独立工件、只在
   其它 FR 上施加性质的"需求",按 AD 更像约束。如果降回约束,矩阵是 10×11、密度会显著下降,
   但那降的是定义开销,不是耦合。这个取舍留给人决定。

---

## 9. 未证明的部分

1. **R2 的"决策"边界仍有争议处**:`FR10×DP9`、`FR10×DP1/DP8` 都是二阶格(经时长/映射间接影响)。
   照"直接因果一跳"的严格读法它们应为 0,FR10 会从 10/11 降到 5/11。
2. **三角化判定已完成**(`AD_FULL=1`,11! 枚举,约 10 分钟):**不可三角化,最小阻塞核心
   = FR2 + FR4 + FR10 + FR11**。机制可以手验(我用 FR2/FR4/FR10 三行验过):
   FR10 依赖 11 个 DP 中的 10 个,所以它必须坐到末尾;它唯一不用的那个 DP 是 DP3,
   而 FR2 与 FR4 **都** 依赖 DP3 —— 把 DP3 放最后会把这两行一起钉在末尾,把 DP3 放前面
   则 FR10 的释放时刻变成 11。无论怎样都只有两个末尾槽留给三行。FR11 加入核心是因为
   它与 FR10 共用 DP10/DP11,争同一批尾部槽位。
   注意:这个证书的形状是「**一行几乎全连 + 两行共用它唯一不用的那个 DP**」,
   与它共享末位——不是「三个大子系统互相缠绕」。
3. **子 FR 的归属**是把两个子行并回父行做的(§4 的 11×11 数字)。并法会隐藏子行之间的差异
   (FR2.1 比 FR2 少 DP3,FR8.1/8.2 只差 DP1 的迁移路径)。
4. **FR9×DP7 的 26 处调用中有 2 处其实是 FR2**(`runner.ts:74-88` 的 demo 播种是落库不是展示)。
   记账边界未划清。
5. **本文件的 FR/DP 编号与旧文档不兼容。** 旧 §3/§4/§5/§6/§12 里的 "FR7" 指的是新的 FR7
   (收敛决策)但 "FR8" 同时指了三个东西。迁移时不能按编号搜。
