// 特征×模块的**可追溯矩阵**统计(可复跑)。
//
// ⚠️ 2026-11-28 晚更正:本文件原先把自己算的东西叫「可三角化判定」,那是错的。
//
//   · 真正的设计矩阵是**方阵**:n 个功能需求对 n 个设计参数,每个 DP 实现恰好一个
//     FR,于是才有对角线可言,「三角化」才是个有定义的命题。本仓这张表是
//     **10 行 FR × 11 列 DP 的长方阵** —— 它是 traceability matrix,没有对角线,
//     三角化对它**没有定义**。
//   · 这里真正算的是**分段装配可行性**(staging / release-time slot packing):
//     给 DP 一个顺序,每个 FR 落在它**最后一个**依赖的位置,看所有 FR 能否各自
//     占到一个 ≤ dpCount 的位置。
//   · 这个量不是耦合度量。反证:R2G 之所以判 false,唯一原因是 FR8 与 FR9 同时依赖
//     DP9 而 DP9 排在末位 → 需要 12 个位置只有 11 个;删掉 FR8×DP9 就「pass」了。
//     两个特性共用展示层是正常架构,不是设计缺陷。
//
// 所以:`可行/不可行` 只描述「能否排出一个一次只装配一个 FR 的 11 段工序」,
// 不要拿它当「设计能否解耦」的结论。函数名已相应改名(triangular → staging)。
//
// 用途:docs/axiomatic-design-2026-11-27.md 的核心结构结论 —— "这个设计是 coupled,
// 不存在任何 DP 调整顺序能让矩阵变成三角" —— 不再是散文论证,而是这个脚本的输出。
//
// 判定规则(AD 标准形):
//   - 列 = DP(可自由重排 = 决定调整顺序),行 = FR(可自由重排 = 满足顺序);
//   - 行放在位置 i 当且仅当它用到的**所有** DP 都在位置 ≤ i(即 m(行) ≤ i,m = 该行
//     DP 集合里的最大列位置);
//   - 位置 1..N 互不相同,每个 FR 占一个。
// 给定列序后,把各行按 m 升序贪心塞进最早可用位置对"单位任务 + 释放时刻"是最优的,
// 因此枚举 9! 个列序即可穷尽判定。
//
// 运行:npx tsx tools/ad-matrix.mts   或   node --experimental-strip-types tools/ad-matrix.mts
export interface DesignMatrix {
  /** FR 名 → 它依赖的 DP 编号集合(1..DP 个数)。 */
  readonly rows: Readonly<Record<string, readonly number[]>>;
  readonly dpCount: number;
}

export const MATRIX_2026_11_27: DesignMatrix = {
  dpCount: 9,
  rows: {
    FR1: [1],
    FR2: [2, 3, 7, 8],
    FR3: [2, 3],
    FR4: [2, 3, 4, 5, 7, 8],
    FR5: [4, 5, 6, 8],
    FR6: [5, 6],
    FR7: [5, 6, 7],
    FR8: [5, 7, 8],
    FR9: [3, 4, 5, 7, 8, 9],
  },
};

/** 2026-11-28:UI 侧的 DP4/DP8 两格消失(commit 见 docs 注)。
 *
 *  改动:fmtNumber / changePercentSeries / turnoverPct 从 src/pipeline.ts(DP4)
 *  下沉到叶子模块 src/format.ts 与 src/stockNumbers.ts;DataScreen 不再读
 *  src/gates.ts 的 marketToday(FR9×DP8)。因此 FR9 行去掉 4 与 8。
 *
 *  诚实标注(为什么这不是"升级"):两个叶子模块本身现在是「FR4 与 FR9 都 import
 *  的共享面」——若把它当成一个新 DP,矩阵维度就变 9×10,与历史行不可比。
 *  本行只记录"证据可查的格子",不做重新分维;重分维留给下一次完整重跑。 */
/** 2026-11-28(下午):FR4×DP7 移除。`PipelineDeps.store` → `inputs`,读取搬到
 *  `src/stockInputs.ts`(装配层的读半边)——`src/pipeline.ts` 自此对 `StoreLike`
 *  **零引用**:文本组装不认识仓储。DP7 的 5 格减到 4 格,其余行不动。
 *
 *  诚实标注(为什么只值 1 格):store 的读取没有消失,只是从 DP4 的「文本组装」
 *  移到 DP4 的「输入装配」(`readStockInputs` 仍在调 store)。矩阵记的是「哪个 FR
 *  **必须认识**仓储」,这一条的答案确实变了:FR4 不必。不可三角化结论未变。*/
/** 2026-11-28(晚):FR4×DP5 移除。素材预抓的**发起位置**从角色搬到编排层 ——
 *  `events.ts` 在建图前起 promise,经 `CommitteeDeps.materials` 逆传;
 *  `BillionsInformationAnalyst` 只 await 它。`src/agents.ts` 自此对
 *  `prefetchMaterials` / `BillionsClient` / searcher **零引用**。
 *
 *  这是本日第二个「把取数据的活从推理层拿出去」的改动(第一个是 FR4×DP7)。
 *  DP5 的 6 格减到 5 格 —— 它不再独自居首,不再是唯一的最宽列。
 *
 *  诚实标注(为什么只值 1 格):素材**仍然**在委员会启动之前就拓好了(并行性
 *  保留),只是发起人从角色变成了编排层。FR4×DP4/DP2/DP3/DP8 不变 —— 它们
 *  描述的是「组装上下文需要哪些知识」,不因发起人变化而变。 */
/** 2026-11-28(夜间):**账实不符的修正**,不是改进。
 *
 *  FR7×DP7 从来没有证据:`grep -n "store\." src/committee.ts src/agents.ts
 *  src/roleSpecs.ts src/toolLoop.ts src/webSearch.ts src/mcp.ts src/billionsTools.ts`
 *  → 零命中。仲裁/辩论/终审拿到的全是**值**(events.ts 把 stock_information 字符串
 *  与 materials promise 放进 state),从不读一行仓储数据。§12.3 已经写了「FR7 rides
 *  on pipeline.ts · 0 own · died with it」,但 MATRIX_2026_11_28B/C 照旧保留了 7 ——
 *  分析走到了,账簿没跟上。
 *
 *  必须说清楚:密度从 27/81 降到 26/81 **不是设计变好了**,是拿掉了一个从来不存在
 *  的格子。可三角化结论不变,但最小阻塞核心从 6 个 FR 涨到 7 个 —— 障碍更**分散**
 *  了,不是更弱了。拿旧常数做对照,不要把这条当成绩。 */
/** 2026-11-28(夜,二):FR4×DP8 移除。`buildStockInformation` 的
 *  `deps.today ?? marketToday(market)` 被删,`PipelineDeps.today` 改必填,
 *  `src/pipeline.ts` 不再 import `gates.ts` —— 读表位置回到入口
 *  (analysisController / probe),与 FR4×DP5/DP7 同一形状:推理层不自己拓输入。
 *
 *  另一个理由比矩阵更硬:`today` 不只是标签,它还决定「最后一段 bar 是不是今天」
 *  (成交量/额)、YTD 基准年、52 周高低 —— 静默默认值就是静默错数字,
 *  而那个默认值此前**没有任何测试**覆盖。必填把它变成编译错。
 *
 *  诚实标注:DP8 仍连着 FR2/FR5/FR8。FR5 那条(`agents.ts:262` 的
 *  `getLastBusinessDay(marketToday(market))`)未动 —— 必须先把「周末回溯」的
 *  覆盖搬到新注入点,否则拆完会静默丢功能且没有测试变红。 */
/** 2026-11-28:**从代码重新推导后的矩阵**(11 FR × 11 DP)。
 *
 *  旧矩阵(9×9)不是“算错了一格”,而是**量错了对象**:
 *  - 旧 FR1「解断 ticker 属于哪个市场」并不存在 —— 市场是用户手选的
 *    (`app/App.tsx:63`),`detectMarket` 根本不在输入边界上被调;
 *  - 旧 FR8 把三件事撑成一行(新鲜度/恢复上次/归档浏览);
 *  - 旧 C2/C3 实际是两个 FR(运行控制、运行配置),当约束挤掉了;
 *  - 旧 9 个 DP 里没有「编排」(src/events.ts 被归入 DP9 展示)、
 *    没有「配置/能力门/组装根」、没有 llm/retry。
 *
 *  计数规则也从未写明。本矩阵用 R2(决策面):
 *  **X=1 当且仅当 DP 拥有的某个决策(分支/开关/存储布局/读时钟/拓不拓)
 *  能在不以参数形式出现在 FR 接口上的前提下改变 FR 的输出；传进来的值
 *  不论是怎么算出来的都不算格子。**
 *
 *  11! = 39.9M 排列,跑起来很慢 —— 默认打印循环不包含它,用 AD_FULL=1 开启。 */
/** 2026-11-28:**FR10 降为约束后的矩阵**。
 *
 *  「运行控制」(可观察/可取消/保活/连接恢复)不产任何工件 —— 它是一组施加在每一次运行上的
 *  性质,按 AD 属约束。它原来的行是 10/11,那个形状本身就是分类错误的证据:一个交付物
 *  不会用上所有设计参数。降级后FR 行从 11 减到 10(子 FR 已并回父行)。
 *
 *  密度 44/110 = 40.0%(降前 54/121 = 44.6%)。降的是**定义开销**,不是耦合。
 *  约束不进矩阵 —— 它靠测试强制(契约 10-13 就是约束强制),不靠扇入计量。 */
/** 2026-11-28(四):**FR11 修正后的矩阵**。审计发现 FR11 的两格是端口不是格子:
 *  FR11×DP5(开关枚举的源是 DP11 的 `CapabilitySwitches`,DP5 只是消费者;FR11 侧零 import)
 *  FR11×DP7(FR11 走自己拥有的 `SettingsStorageLike`/`RnFileLike` 端口,信封在端口后)。
 *  密度 44/110 → **42/110 = 38.2%**,最小阻塞核心**一字不变**(FR2+FR4+FR5+FR9+FR11)。
 *  把 FR11 拆成两个子 FR 也没用:45/121 = 37.2%,核心不变。 */
/** 2026-11-28(六):FR5×DP8 移除。`{current_date}` 改为编排层经 `config.today` 递入
 *  (`events.ts` 施加 `getLastBusinessDay(opts.today)`),`src/agents.ts` 对 `gates.ts`
 *  零 import(契约 14 钉住)。FR5 行 `[5,6,8,10]` → `[5,6,10]`。
 *
 *  **注意中间态**:这是四格目标集的第一格。只切一格时核心会**变宽**(5 → 7 行,
 *  FR1 入核)—— 这不是退步,是前面反复见过的「宽行记着的那个障碍被摊开」。
 *  四格全切才是 38/110 + tri=true,见 MATRIX_2026_11_28_R2D。 */
/** 2026-11-28(七):FR5×DP6 移除。工具层不再往角色报告里写占位文案 ——
 *  `invokeWithTools` 只报 `closingFallback`(事实),写哪句话归 DP5;三个占位串与
 *  `promptReportText` 一并搬进 `src/degradation.ts`(措辞叶子,不是 DP)。
 *  FR5 行 `[5,6,10]` → `[5,10]`,40/110 = 36.4%。
 *
 *  中间态依旧是核心变宽(→ FR1+FR2+FR3+FR4+FR6+FR8+FR9):剥掉一层表面阻塞后,
 *  底下那层才现出来。四格全切见 MATRIX_2026_11_28_R2D。 */
/** 2026-11-28(八):FR11×DP9 移除。设置面板不再自己决定「何时落盘/落盘算不算成功/
 *  数字上限夹到哪」—— 三件事全进 `app/lib/settings.ts`:`commitSettings()`(校验 +
 *  落盘 + 回报三态)与 `clampWebSearchCalls()`。屏幕只负责画结果。
 *  FR11 行 `[2,6,9,10,11]` → `[2,6,10,11]`,39/110 = 35.5%。
 *
 *  顺带补上一个 audit 找出的静默错:`saveSettings` 由 `void` 改返 `boolean`,
 *  写失败终于是个可上报的值(web/Android/iOS 真实回写;桌面壳走异步 IPC,
 *  那里仍只能拿到「已入队」——见 commitSettings 注释里如实声明的平台差异)。
 *
 *  目标四格还剩最后一格:FR9×DP7(DataScreen 的读)。 */
/** 2026-11-28(九):`FR8×DP9` 是**记错的格**,不是要改的格 —— 零代码改动。
 *
 *  证据(scout + 本地复核双层):FR8.2 的全部实现面(`app/lib/historyController.ts`、
 *  `app/lib/runArchive.ts`、`src/runHistory.ts`)对 DP9 模块**零 import**;
 *  `HistoryPanel.tsx` 拿的是 `RunSummary[]` + 四个回调(typed props)。
 *  真正的箭头是反向的:`HistoryPanel`(DP9) import `src/runHistory.ts`(DP7) 的
 *  `formatRunClock` / `groupRunsByDay` —— 那是 **FR9 的行**,不是 FR8 的。
 *  FR8 行 `[1,5,7,9,10,11]` → `[1,5,7,10,11]`。
 *
 *  结果:**38/110 = 34.5%,`tri = true`,核心为空**。
 *  与 MATRIX_2026_11_28_R2D 预言的 38/110 数字一致,但第四格不是 §11.4 说的
 *  `FR9×DP7`(那个的理由已被推翻,见文档 §12.1),而是这一格**记账修正**。
 *  换句话说:R2D 的答案对在数上、错在因上 —— 它少了一个「记错格」类别。
 *
 *  风险声明:若不同意「FR8≠展示」这个归类,`tri` 会回 false。这条结论的强度取决于
 *  那三个「零 import」事实,而不是求解器本身。 */
/** 2026-11-28(十):补上**漏记的** `FR5×DP6` —— 39/110 = 35.5%。
 *
 *  R2I 里 FR5 行是 `[5,10]`,没有 DP6。但角色层必然调模型:`src/agents.ts:15-16`
 *  import `invokeWithRetry`/`streamWithRetry`(retry.ts)与 `invokeWithTools`
 *  (toolLoop.ts),全是 DP6。七个角色没有一个不调 LLM。
 *
 *  这一格太重要了 —— 把它补回去后,耦合核心从 6 人涨到 7 人:
 *  `{FR1,FR11,FR2,FR3,FR5,FR6,FR8}`,因为 FR5↔FR6 成环(角色调工具层,
 *  而外部检索 FR6 本身又是作为一个角色实现的)。
 *
 *  也就是说:先前「上层 FR5 已解耦」是**漏记造成的假象**,不是结构优势。
 *  而 FR7 拆成独立行恰好把这个环遮住了(它的出边把耦合导出了核心之外)。 */
/** 2026-11-28(十一):**全矩阵复核**后的状态 —— 37/110 = 33.6%,耦合拆成两团。
 *
 *  四个 scout 按 import 级证据逐格核过(不是推理),在同一个小矩阵里找出**四处记账错**:
 *
 *   | 错 | 方向 | 证据 |
 *   |---|---|---|
 *   | FR5×DP6 | **漏记**(上一轮 R2K 已补) | agents.ts:15-16 直接 import retry/toolLoop |
 *   | FR8×DP9 | **多记** | historyController/runArchive/runHistory 对 DP9 零 import |
 *   | FR1×DP2 | **多记** | startGuards.ts 只 import market.ts(DP1),无任何 collection 调用 |
 *   | FR6×DP2 | **多记** | prefetch/webSearch/billionsTools/mcp/toolLoop 对 store/collector 零 import;
 *   |         |            | 采集只存行情/F10/股本,**不存新闻也不存检索结果** |
 *
 *  40 格错 4 格,这就是「矩阵现在看起来如何」的真正答案:它一直是手维的,而且漂过。
 *
 *  改正后的结构结论变了一个量级:**不是一团 7 人耦合,而是两团**。
 *   · {FR11, FR2, FR3, FR8} —— 数据底层环:配置→采集→派生→持久化→配置
 *   · {FR5, FR6} —— 代理层环:角色↔模型/工具
 *   · 核外:FR1 校验、FR4 上下文组装、FR7 决策、FR9 呈现（全是汇点）
 *
 *  两团之间没有环 —— 这是本轮唯一一个既被测量又经得起反驳的结构结论。
 *  另外两条复核结论(见文档 §12.9):
 *   · `src/news/googleNews.ts` 归 DP2 **是对的**(无 tool 面、无 LLM 调用、同 yahoo/* 形态),
 *     但它的输出去向是**提示词文本**(runner.ts:258-282),不落库 —— 所以正确表达是
 *     FR4×DP2(已有),而 FR6×DP2 就是把它误当成「证据→采集」。
 *   · `FR8×DP5` **真但窄**:唯一站点是 historyController.ts:18 的 `enabledRoles()`,
 *     用途是历史条目与新角色集对账。语义合理(加/删角色必须对账旧档)。 */
/** 2026-11-28(十二):**FR7 折叠进 FR5** —— 34/99 = 34.3%,结构零变化。
 *
 *  判据不是推理,是两行的**完全相等**:在 R2L 里 FR5 与 FR7 都是 `[5,6,10]`。
 *  两条 FR 的设计参数集一模一样,意味着它们在模块上无可区分 —— 按 Suh 的规矩
 *  (一 FR 一 DP),这不是两条需求,而是**一条需求的两个产出**。
 *
 *  失败模式上仍可分开(四个学科全成、结论缺失),但那由**测试**管(报告断言分开),
 *  不需要占一行 FR 来区分。FR7 零入边,单独成行从来不产生结构信息 —— 只在 §12.8
 *  充当过遮罩(把 FR5↔FR6 的耦合导出核心之外)。
 *
 *  折叠后果:行数 10 → 9,格 37 → 34(FR7 那 3 格与 FR5 完全重叠),
 *  耦合仍是 `{FR11,FR2,FR3,FR8}` + `{FR5,FR6}` 两团,核外 FR1/FR4/FR9。
 *
 *  **什么条件下 FR7 该回来**:一旦「决策收敛策略」(辩论/修订轮 + 缺失学科显式声明
 *  + 经理输出契约)真被抽成独立模块,FR7 就有了自己的 DP,那时作为独立行重新登记。
 *  现在它没有,所以不占行。 */
/** 2026-11-28(十三):六个待裁定格由**三名独立裁定者**判定(reviewer / oracle /
 *  evidence-auditor,同一准则、不告知我的倾向)。结果**三比零全票**:
 *
 *  | 格 | 判决 | 关键证据 |
 *  |---|---|---|
 *  | FR5×DP4 | **REAL** | agents.ts:9 import 13 个角色模板;prompt.ts:7,17,25 就是学科边界本身 |
 *  | FR5×DP11 | **REAL** | committee.ts:50-51 按能力开关决定注册哪些角色;关掉 ANALYST 就少一路学科 |
 *  | FR9×DP5 | **REAL** | app/App.tsx:110 `reportRoles()` → tab 集与标签随注册表变 |
 *  | FR6×DP3 | **REAL** | prefetch.ts:13/61-81 用 billionsFormat 决定证据行的字段与截断 |
 *  | FR5×DP1 | NOT-REAL | agents.ts:14 仅 `import type { Market }`,值由调用方注入 |
 *  | FR3×DP7 | NOT-REAL | DP3 全模块对 store 只有 `import type`,派生函数一律收参数 |
 *
 *  叠加此前单独核实的 `FR11×DP7`(settingsStore.ts:15 → bridgeStorage)。
 *
 *  **结构性后果:两团合并成一团。** 新边是 FR5→FR11(开关定角色)、FR5→FR4(模板定行为)、
 *  FR6→FR3(格式定证据)、FR11→FR8(设置经桥落盘),它们把原来的
 *  `{FR11,FR2,FR3,FR8}` 与 `{FR5,FR6}` 连成一个 7 人环 `{FR11,FR2,FR3,FR4,FR5,FR6,FR8}`,
 *  FR4 也被拉进来。核外只剩 FR1(校验)与 FR9(呈现)。
 *
 *  也就是说:§12.9 的「两团互不相连」**不成立** —— 那是漏记造成的。
 *  设计是一个环,不是两个。
 *
 *  附带:**三名裁定者一致指出我给的证据有两处是错的**(详见文档 §12.12),
 *  其中 `src/committee.ts:15` 的 `getCapabilitySwitches` 是**死 import**(全文零调用),
 *  已删。 */
/** 2026-11-28(十四):`FR2×DP11` 与 `FR11×DP2` **双向都是多记** —— 36/99 = 36.4%。
 *
 *  原本要做的重构是「让采集不读开关,改收已解析的策略对象」。查下来**这个耦合不存在**:
 *   · 整个 DP2(collector / webCollect / applyCollected / tdx / yahoo / eastmoney / news /
 *     collectorSelection)**没有任何模块 import `switches.ts`**;
 *   · 决定发生在**调用方**:`app/lib/runner.ts:211` `if (!billionsEnabled('FINDB') || !apiKey)
 *     return undefined;` —— 然后把闭包当值注入。
 *
 *  这正是三个裁定者用过的排除条款:「值由调用方提供 → 非真」。同一个理由也倒过来适用
 *  FR11×DP2(设置不读采集)。
 *
 *  这是同一家族的第 6、7 处记账错(前五处:FR5×DP6 漏记、FR8×DP9、FR1×DP2、FR6×DP2、
 *  FR11×DP7 漏记),共同特征全是**“看着像耦合,其实是调用方在接线”**。
 *
 *  注意:**环没变**(仍是 `{FR11,FR2,FR3,FR4,FR5,FR6,FR8}`) —— FR2 与 FR11 还有
 *  其它路径(FR2→FR8→FR11、FR11→FR6→FR3→FR2)。所以「一个 7 人环」的结论
 *  在这两格删掉后仍然成立。
 *
 *  `FR11×DP10` 目前也**无 import 级证据**,但未裁定 —— 如实留着,不当作真格。 */
/** 2026-11-29(二十二):**`FR11×DP6` 裁定 NOT-REAL —— 核归零**。32/99 = 32.3%。
 *
 *  机制先消失,记账后跟上。`e907369` 把可达性探测从 `app/lib/settings.ts`(DP11)
 *  搬到 `src/llm.ts`(DP6):面板改收注入值,第二套 chat/completions 传输被删。
 *  剩下的 DP6 边只剩两个零策略工具 —— `sanitizeLlmValue`(纯文本净化)与
 *  `llmBaseUrlError`(一条正则)。它们与本仓已裁定过的 `decodeEntities` /
 *  `fetchWithTimeout` / `fmtDate` 同族:**值/工具不是决策**。
 *
 *  FR11 行 `[6,7,11]` → `[7,11]`,图上最后一条环边 `FR11→FR6` 消失:
 *    删前 multi-node SCC = `{FR6,FR11}`;删后 = 无。
 *  **这不是「又删了一格」,是「那条边背后的机制已经不存在了」。**
 *
 *  反方向 `FR6→DP11` 不动 —— 那条腿的否决理由(§12.22,构建时内联的
 *  `EXPO_PUBLIC_*` 让 import 图只能看到一半)仍然成立。
 *
 *  可复现:`node --experimental-strip-types tools/ad-matrix.mts` 现在会直接打
 *  R2 系列的密度与 SCC 核(此前那两个数只写在散文里)。 */
export const MATRIX_2026_11_29_R2X: DesignMatrix = {
  dpCount: 11,
  rows: {
    FR1: [1],
    FR2: [1, 2, 3, 7, 8, 11],
    FR3: [1, 3],
    FR4: [1, 3, 4],
    FR5: [4, 5, 6, 10, 11],
    FR6: [3, 6, 11],
    FR8: [1, 3, 7],
    FR9: [1, 3, 5, 7, 9, 10, 11],
    FR11: [7, 11],
  },
};

/** 2026-11-28(二十一):重构 step 2 —— **FR8×DP5 断开,核从 4 人变 2 人**。33/99 = 33.3%。
 *
 *  归档回放不再查角色注册表:装配层(`events.ts`)把 `nodeName` / `reviseNodeName` /
 *  `managerNode` **快照**写进记录,`historyController` 只读数据。
 *  于是 `FR8→FR5` 这条环边消失,SCC 从 `{FR5,FR6,FR8,FR11}` 变 `{FR6,FR11}`。
 *
 *  代价(已知且写在测试里):升级前落盘的归档/ lastRun 没有快照 → 回放时
 *  chips 留空。不猜是有意的 —— 猜错会把别人的节点点亮。
 *  恢复正文不受影响(events 照常从 opinions 重建)。 */
export const MATRIX_2026_11_28_R2W: DesignMatrix = {
  dpCount: 11,
  rows: {
    FR1: [1],
    FR2: [1, 2, 3, 7, 8, 11],
    FR3: [1, 3],
    FR4: [1, 3, 4],
    FR5: [4, 5, 6, 10, 11],
    FR6: [3, 6, 11],
    FR8: [1, 3, 7],
    FR9: [1, 3, 5, 7, 9, 10, 11],
    FR11: [6, 7, 11],
  },
};

/** 2026-11-28(二十):重构 step 1 —— **FR4 退出核**。34/99 = 34.3%。
 *
 *  两格是被代码改动删掉的,不是被裁定删掉的:
 *   · `FR4×DP6`: `pipeline.ts` 不再 import `mcp.ts`。占位文案改成 pipeline 自己的常量,
 *     与 mcp 逐字一致但只是**约定**(由 test/pipeline.test.ts 的等价断言守),
 *     于是「改 mcp 的措辞」不再驱动 FR4 的任何东西。
 *   · `FR4×DP7`: `readStockInputs` 从 `src/stockInputs.ts`(DP4 实现面)搬到
 *     `src/storeInputs.ts`(DP7)。`stockInputs.ts` 现在只剩类型 ——
 *     契约 11 新增一条:它的值 import 必须为空。
 *
 *  核从 5 人变 4 人:`{FR5,FR6,FR8,FR11}`。FR4 只剩 →FR1 / →FR3(都是汇)与自环。 */
export const MATRIX_2026_11_28_R2V: DesignMatrix = {
  dpCount: 11,
  rows: {
    FR1: [1],
    FR2: [1, 2, 3, 7, 8, 11],
    FR3: [1, 3],
    FR4: [1, 3, 4],
    FR5: [4, 5, 6, 10, 11],
    FR6: [3, 6, 11],
    FR8: [1, 3, 5, 7],
    FR9: [1, 3, 5, 7, 9, 10, 11],
    FR11: [6, 7, 11],
  },
};

/** 2026-11-28(十九):补两格 —— `FR8×DP3` 与 `FR2×DP11`。36/99 = 36.4%。
 *
 *  `FR8×DP3`:FR8 的存储层(`store-file.ts:14` / `store-idb.ts:8`)import 了
 *  `src/dailyBars.ts` 的 `mergeDailyBars` / `unionDailyBars` —— 合并/去重口径是 DP3 的派生决策。
 *  旧种子只列了 DP7 的 4/11 个模块,这四条边对矩阵**根本不可见**。
 *
 *  `FR2×DP11`:**之前删错了。** §12.13 把「采集不读开关」当成了「采集不读配置」,
 *  但 `env.ts` 也是 DP11:三个采集模块 import 它的 `envValue`
 *  (`eastmoney/f10Client.ts` / `eastmoney/klineClient.ts` / `tdx/deviceCollect.ts`)。
 *  env 键名与默认值就是 DP11 的词汇表 —— 这是消费词表,不是接线。
 *  这是「证据句比判决更容易错」的又一例:那句只查了 `switches.ts`。
 *
 *  环不变:FR2→FR11 是单向(`FR11×DP2` 仍为接线,不进表),所以 FR2 仍是源。 */
export const MATRIX_2026_11_28_R2U: DesignMatrix = {
  dpCount: 11,
  rows: {
    FR1: [1],
    FR2: [1, 2, 3, 7, 8, 11],
    FR3: [1, 3],
    FR4: [1, 3, 4, 6, 7],
    FR5: [4, 5, 6, 10, 11],
    FR6: [3, 6, 11],
    FR8: [1, 3, 5, 7],
    FR9: [1, 3, 5, 7, 9, 10, 11],
    FR11: [6, 7, 11],
  },
};

/** 代码里**有值 import**、但裁定为 NOT-REAL 的格子。
 *
 *  这张表的存在理由:`test/ad-matrix.test.ts` 会把「全树值 import 的 DP 对」与
 *  「记录 + 这张表」对一遍。于是**任何新出现的跳 DP 依赖都会红**,除非它被显式裁定。
 *  每一条都必须写清楚“为什么不成立”,否则下一个人会把它当成漏记重加回去。 */
export const ADJUDICATED_ABSENT: Record<string, string> = {
  'FR3×DP2': 'composeYahoo* → quoteSummary 的 rawNum/rec/str 是载荷解析工具(机制),不是 DP2 的决策(§12.16 三人改判)',
  'FR11×DP6': 'e907369 之后只剩 sanitizeLlmValue + llmBaseUrlError 两个零策略工具 import(纯文本净化 / 一条正则);传输实现已搬进 DP6。与 decodeEntities / fetchWithTimeout / fmtDate 同族 —— 值/工具不是决策(§12.33)',
  'FR6×DP2': '仅 yahooClient.fetchWithTimeout 一个无策略 wrapper;实证据句「零 import」已在 §12.15 更正',
  'FR9×DP2': 'useAnalysis 选好 collector 再注入 —— 调用方接线(§12.13 排除条款)',
  'FR11×DP2': '设置不读采集;反向也是多记(§12.13,3:0)',
  'FR2×DP6': 'googleNews → webSearch.decodeEntities 是零策略文本工具,与 LEAVES 同类',
  'FR9×DP6': '使用方造好值再注入 —— 装配接线(useAnalysis 造 BillionsClient;2026-11-29 §12.32 新增 App.tsx 注入 probeLlmReachability,同为装配面而非展示决策)',
  // 2026-11-29:FR3×DP9 / FR4×DP9 已删 —— `src/format.ts` 改归 LEAVES,不再产生格子。
  'FR6×DP10': '**旧证据是假的**(§12.15 写「四个种子对 progress 零引用」,而 toolLoop.ts:10 值 import safeProgress)。判决仍成立:进度上报是注入的下沉口,DP10 是机制且无 owner',
  'FR8×DP10': '§12.18 3:0:describeError 的输出从不进归档,只喂 log 与瞬态 historyError。§12.30 补:上一轮遗留的「词表依赖」异议已解 —— `AnalysisRun` 的字段名由 FR8 自己在 `runHistory.ts` 声明,读者从不 import `FinalReport`(只 import type `Opinion`);唯一耦合是 `historyController:330` 的一次**显式赋值**,改名会在那里编译报错,而不是在归档里静默错读',
  'FR11×DP10': '§12.14:runner.ts 是装配根;真正的配置面(settings/settingsStore/capabilities/switches/env)对 DP10 零 import',
};

/** 2026-11-28(十八):`FR8×DP10` 3:0 NOT-REAL —— 全表最后一处已知不一致清掉。34/99 = 34.3%。
 *
 *  三人各自独立查出同一件事:`describeError` 的输出**从不进归档**。
 *   · `AnalysisRun`(`src/runHistory.ts:13-27`)没有 error 字段;
 *   · `recordRun`(`app/lib/historyController.ts:319-345`)只写 ticker / market /
 *     stock_information / final_decision / opinions;
 *   · 四个调用点(`:94,:148,:208,:230,:264,:335`)全部只喂 `log.*` 与瞬态 `s.historyError`。
 *
 *  所以 §12.17 里「这行文本会落进持久化归档」是**我写错的**假设 —— 三人否了它。
 *  真正越界的只有「错误值 → 一行展示文本」,正是判据里的 `fmtNumber` 形状:
 *  FR8 给值,DP10 渲染。`lastRun.ts:4` / `runHistory.ts:8` / `historyController.ts:14,17`
 *  全部是 `import type`。DP10 的 owner 为 null,删这格不影响环。
 *
 *  **但有一票提出了没被裁的异议,如实记下:** `parseAnalysisRun`(`src/runHistory.ts:116-133`)
 *  硬编码读 `stock_information` / `final_decision` 这两个字段名 —— 那是 `FinalReport`
 *  (`src/events.ts`,DP10)的字段词表。给字段改名会迫使 FR8 改代码,属于「消费词表」型真依赖。
 *  另两人没考虑这条路径,所以它**没被裁定**,不是被驳回。
 *
 *  环不变:`FR8 = [1,5,7]` 仍经 `FR8→FR5→FR4→FR6→FR11→FR8` 在核内。 */
export const MATRIX_2026_11_28_R2T: DesignMatrix = {
  dpCount: 11,
  rows: {
    FR1: [1],
    FR2: [1, 2, 3, 7, 8],
    FR3: [1, 3],
    FR4: [1, 3, 4, 6, 7],
    FR5: [4, 5, 6, 10, 11],
    FR6: [3, 6, 11],
    FR8: [1, 5, 7],
    FR9: [1, 3, 5, 7, 9, 10, 11],
    FR11: [6, 7, 11],
  },
};

/** 2026-11-28(十七):裁据定下来,三格 3:0 入表 —— **7 人环缩成 5 人核**。35/99 = 35.4%。
 *
 *  本轮先裁**判据本身**(上一轮 5 格分裂的根),再按判据重投。三名裁定者 2:1 选
 *  「决策 vs 数据」(第三票选「参数归属」的加固版),但**两种判据在 3 格上结论相同**,
 *  只有 `FR4×DP9` 受判据影响。
 *
 *  **3:0 入表的 3 格:**
 *   · `FR3×DP1` REAL —— `src/chartData.ts:105` 真读 `marketInfo(market).currency`,
 *     落进 `净利润 (亿HKD)` 这类标签(`:106,109`)。市场值是数据,币种表是 DP1 的决策。
 *   · `FR3×DP2` NOT-REAL —— 三名裁定者全部改判。关键:`volume: number | null` 的
 *     可空契约写在 `src/store.ts:13`(DP7,注释「null = 数据源未提供…不可当 0」),
 *     **不是 DP2 的决策**。`stockNumbers.ts:37` 的分支是 FR3 自己「不造假 0」的策略。
 *   · `FR4×DP6` REAL —— `MCP_NO_KEY_TEXT` 是 `mcp.ts:285` 那个「无 key 就跳过」门禁的
 *     产出,`pipeline.ts:359` 逐字使用,`test/pipeline.test.ts:174` 断言相等。
 *
 *  **环的后果(本轮最重要):** `FR3×DP2` 是 FR3 进环的唯一边。删掉后
 *  `FR3 = [1,3]`,只剩 →FR1(汇)/→FR3(自环),**FR3 退出环**。同样,删掉
 *  `FR2×DP11`/`FR5×DP2`/`FR6×DP2`/`FR11×DP2` 后,已无任何行含 DP2 ——
 *  FR2 变成无入边的源。SCC 从 7 人缩为 `{FR4,FR5,FR6,FR8,FR11}`。
 *
 *  这不是回归,是**把数据流从环里挤出去**:三条被删的环边(`FR3→FR2`、`FR8→FR5`
 *  的一部分)本来就是「值流过去」而不是「决策被读」。但如果判据反过来(输出即契约),
 *  它们会全部回来 —— 所以“一个 7 人环”是**判据相关的结论**,不能当客观事实用。
 *
 *  仍未入表的两格:`FR4×DP9` 1:2(受判据影响,且 `src/format.ts` 的
 *  「零 import 叶子」注释与 §12.11 的「format→DP9」相互矛盾)、
 *  `FR8×DP5` 实现面归属 2:1(见 §12.16)。 */
export const MATRIX_2026_11_28_R2S: DesignMatrix = {
  dpCount: 11,
  rows: {
    FR1: [1],
    FR2: [1, 2, 3, 7, 8],
    FR3: [1, 3],
    FR4: [1, 3, 4, 6, 7],
    FR5: [4, 5, 6, 10, 11],
    FR6: [3, 6, 11],
    FR8: [1, 5, 7, 10],
    FR9: [1, 3, 5, 7, 9, 10, 11],
    FR11: [6, 7, 11],
  },
};

/** 2026-11-28(十六):十六格裁定 —— 八格 3:0 入表,**五格分裂不入表**。34/99 = 34.3%。
 *
 *  本轮不再由我一人判:三名独立裁定者(`reviewer` / `oracle` / `evidence-auditor`),
 *  同一套判据、**不告知我的倾向**。待裁格 = 生成器与 R2Q 的全部差异格(16 格,
 *  其中 3 格已在前几轮裁定)。**沿用「全票才入表」的旧标准**,所以格子数恰好没变。
 *
 *  **3:0 通过并已入表(8 格):**
 *   · REAL:`FR4×DP1`(`pipeline.ts:57,179` 把 `marketInfo` 的 label/currency 拼进上下文)、
 *     `FR4×DP7`(`stockInputs.ts:13,41-45` 自己拼 `metaKeys` 的键)、
 *     `FR6×DP11`(`webSearch.ts:9,261` / `mcp.ts:238` 自己读开关);
 *   · NOT-REAL:`FR4×DP2`(news 是装配根注入的闭包)、`FR4×DP10`(只有
 *     `import type { ProgressUpdater }`)、`FR5×DP2`(唯一边是 `agents.ts:21`→prefetch,
 *     prefetch 已改判 DP6)、`FR6×DP5`(方向反了:DP5 消费 FR6 的材料)、
 *     `FR6×DP10`(四个种子对 `progress`/`events` 零引用)。
 *
 *  **分裂,如实不入表(5 格):** `FR3×DP1` 2:1 REAL、`FR3×DP2` 2:1 NOT-REAL、
 *  `FR4×DP6` 2:1 REAL、`FR4×DP9` 1:2 NOT-REAL、`FR8×DP5` 2:1 REAL。
 *  分歧全部落在同一处:**「DP 的产出是字面量/格式化函数时,改它算不算强制改 FR 的输出」**。
 *  这条判据不补,下一轮还会在这里分裂。
 *
 *  `FR3×DP2` 是决定性格:它若删而 `FR3×DP1` 入表,FR3 出边只剩 →FR1/→FR3,
 *  FR3 会退出环。所以本轮保持 `FR3 = [2,3]` 不动。
 *
 *  **本轮查出两处真缺陷:**
 *   1. `tools/ad-matrix-gen.mts` 的 DP 表仍把 `prefetch.ts` 归 DP2,与 §12.11 的改判相反
 *      —— 生成器每轮凭空产出 `FR5×DP2` 就是这个原因。**已修正**。
 *   2. §12.9 判 `FR6×DP2` 时写的证据「零 import」是**假的**:`src/webSearch.ts:11`
 *      import 了 `src/yahoo/yahooClient.ts` 的 `fetchWithTimeout`(DP2)。判决(非真)
 *      仍成立,但理由是「该 wrapper 无策略」,不是「零 import」。
 *
 *  环未变:`{FR11,FR2,FR3,FR4,FR5,FR6,FR8}`。 */
export const MATRIX_2026_11_28_R2R: DesignMatrix = {
  dpCount: 11,
  rows: {
    FR1: [1],
    FR2: [1, 2, 3, 7, 8],
    FR3: [2, 3],
    FR4: [1, 3, 4, 7],
    FR5: [4, 5, 6, 10, 11],
    FR6: [3, 6, 11],
    FR8: [1, 5, 7, 10],
    FR9: [1, 3, 5, 7, 9, 10, 11],
    FR11: [6, 7, 11],
  },
};

/** 2026-11-28(十五):又删两格 —— `FR11×DP10` 与 `FR8×DP11`。34/99 = 34.3%。
 *
 *  `FR11×DP10`:唯一边是 `app/lib/runner.ts:7` import `createPipelineRunner`。
 *  但 runner 是**装配根**(它同时接 events / settings / collection),不是配置 ——
 *  它出现在 DP11 里只是因为旧表没给它家(`DP11 新增。旧表没有家,runner.ts 被塞进 DP2`)。
 *  真正的配置面(`settings.ts` / `settingsStore.ts` / `capabilities.ts` /
 *  `switches.ts` / `env.ts`)对 DP10 **零 import**。
 *
 *  `FR8×DP11`:持久化/历史五个模块(`lastRun` / `runHistory` / `storeOps` /
 *  `runArchive` / `historyController`)对 switches/settings/capabilities **零 import**。
 *
 *  对照:`FR9×DP11` **保留** —— `app/hooks/useAnalysis.ts:15` import
 *  `setCapabilitySwitches`,并在 `:130` 真的调(`applyCapabilitySwitches`)。
 *  展示层在启动一次运行前确实要写能力开关,这是真依赖。
 *
 *  至此共删 9 处记账错,其中 6 处是「零 import」型。**环仍然不变**
 *  `{FR11,FR2,FR3,FR4,FR5,FR6,FR8}` —— 四条主边(FR5→FR4、FR5→FR11、
 *  FR6→FR3、FR11→FR8)都没被动过,它们才是这个环真正的骨头。 */
export const MATRIX_2026_11_28_R2Q: DesignMatrix = {
  dpCount: 11,
  rows: {
    FR1: [1],
    FR2: [1, 2, 3, 7, 8],
    FR3: [2, 3],
    FR4: [2, 3, 4],
    FR5: [4, 5, 6, 10, 11],
    FR6: [3, 5, 6, 10],
    FR8: [1, 5, 7, 10],
    FR9: [1, 3, 5, 7, 9, 10, 11],
    FR11: [6, 7, 11],
  },
};

export const MATRIX_2026_11_28_R2O: DesignMatrix = {
  dpCount: 11,
  rows: {
    FR1: [1],
    FR2: [1, 2, 3, 7, 8],
    FR3: [2, 3],
    FR4: [2, 3, 4],
    FR5: [4, 5, 6, 10, 11],
    FR6: [3, 5, 6, 10],
    FR8: [1, 5, 7, 10, 11],
    FR9: [1, 3, 5, 7, 9, 10, 11],
    FR11: [6, 7, 10, 11],
  },
};

export const MATRIX_2026_11_28_R2N: DesignMatrix = {
  dpCount: 11,
  rows: {
    FR1: [1],
    FR2: [1, 2, 3, 7, 8, 11],
    FR3: [2, 3],
    FR4: [2, 3, 4],
    FR5: [4, 5, 6, 10, 11],
    FR6: [3, 5, 6, 10],
    FR8: [1, 5, 7, 10, 11],
    FR9: [1, 3, 5, 7, 9, 10, 11],
    FR11: [2, 6, 7, 10, 11],
  },
};

export const MATRIX_2026_11_28_R2M: DesignMatrix = {
  dpCount: 11,
  rows: {
    FR1: [1],
    FR2: [1, 2, 3, 7, 8, 11],
    FR3: [2, 3],
    FR4: [2, 3, 4],
    FR5: [5, 6, 10],
    FR6: [5, 6, 10],
    FR8: [1, 5, 7, 10, 11],
    FR9: [1, 3, 5, 7, 9, 10, 11],
    FR11: [2, 6, 10, 11],
  },
};

export const MATRIX_2026_11_28_R2L: DesignMatrix = {
  dpCount: 11,
  rows: {
    FR1: [1],
    FR2: [1, 2, 3, 7, 8, 11],
    FR3: [2, 3],
    FR4: [2, 3, 4],
    FR5: [5, 6, 10],
    FR6: [5, 6, 10],
    FR7: [5, 6, 10],
    FR8: [1, 5, 7, 10, 11],
    FR9: [1, 3, 5, 7, 9, 10, 11],
    FR11: [2, 6, 10, 11],
  },
};

export const MATRIX_2026_11_28_R2K: DesignMatrix = {
  dpCount: 11,
  rows: {
    FR1: [1, 2],
    FR2: [1, 2, 3, 7, 8, 11],
    FR3: [2, 3],
    FR4: [2, 3, 4],
    FR5: [5, 6, 10],
    FR6: [2, 5, 6, 10],
    FR7: [5, 6, 10],
    FR8: [1, 5, 7, 10, 11],
    FR9: [1, 3, 5, 7, 9, 10, 11],
    FR11: [2, 6, 10, 11],
  },
};

export const MATRIX_2026_11_28_R2I: DesignMatrix = {
  dpCount: 11,
  rows: {
    FR1: [1, 2],
    FR2: [1, 2, 3, 7, 8, 11],
    FR3: [2, 3],
    FR4: [2, 3, 4],
    FR5: [5, 10],
    FR6: [2, 5, 6, 10],
    FR7: [5, 6, 10],
    FR8: [1, 5, 7, 10, 11],
    FR9: [1, 3, 5, 7, 9, 10, 11],
    FR11: [2, 6, 10, 11],
  },
};

export const MATRIX_2026_11_28_R2G: DesignMatrix = {
  dpCount: 11,
  rows: {
    FR1: [1, 2],
    FR2: [1, 2, 3, 7, 8, 11],
    FR3: [2, 3],
    FR4: [2, 3, 4],
    FR5: [5, 10],
    FR6: [2, 5, 6, 10],
    FR7: [5, 6, 10],
    FR8: [1, 5, 7, 9, 10, 11],
    FR9: [1, 3, 5, 7, 9, 10, 11],
    FR11: [2, 6, 10, 11],
  },
};

export const MATRIX_2026_11_28_R2F: DesignMatrix = {
  dpCount: 11,
  rows: {
    FR1: [1, 2],
    FR2: [1, 2, 3, 7, 8, 11],
    FR3: [2, 3],
    FR4: [2, 3, 4],
    FR5: [5, 10],
    FR6: [2, 5, 6, 10],
    FR7: [5, 6, 10],
    FR8: [1, 5, 7, 9, 10, 11],
    FR9: [1, 3, 5, 7, 9, 10, 11],
    FR11: [2, 6, 9, 10, 11],
  },
};

export const MATRIX_2026_11_28_R2E: DesignMatrix = {
  dpCount: 11,
  rows: {
    FR1: [1, 2],
    FR2: [1, 2, 3, 7, 8, 11],
    FR3: [2, 3],
    FR4: [2, 3, 4],
    FR5: [5, 6, 10],
    FR6: [2, 5, 6, 10],
    FR7: [5, 6, 10],
    FR8: [1, 5, 7, 9, 10, 11],
    FR9: [1, 3, 5, 7, 9, 10, 11],
    FR11: [2, 6, 9, 10, 11],
  },
};

export const MATRIX_2026_11_28_R2C: DesignMatrix = {
  dpCount: 11,
  rows: {
    FR1: [1, 2],
    FR2: [1, 2, 3, 7, 8, 11],
    FR3: [2, 3],
    FR4: [2, 3, 4],
    FR5: [5, 6, 8, 10],
    FR6: [2, 5, 6, 10],
    FR7: [5, 6, 10],
    FR8: [1, 5, 7, 9, 10, 11],
    FR9: [1, 3, 5, 7, 9, 10, 11],
    FR11: [2, 6, 9, 10, 11],
  },
};

/** 2026-11-28(五):**目标矩阵** —— 切掉四格后设计可三角化。
 *
 *  切的是 FR5×DP6、FR5×DP8、FR9×DP7、FR11×DP9。这四条都在本仓已有前期方案:
 *  - FR5×DP8:`today` 注入 `buildSystemText`(agents.ts:262 不再读时钟) ~2 h
 *  - FR5×DP6:`toolLoop` 不再把占位文案写进角色报告 ~40 min
 *  - FR9×DP7:把 `DataScreen` 的读搬出去(DATA 层组装) ~1.5 d
 *  - FR11×DP9:把 commit/落盘语义从 `SettingsPanel` 搬进 `settings.ts` ~2–4 h
 *
 *  结果:38/110 = 34.5%,**tri = true**。这是整轮分析的产出:设计能三角化,
 *  代价是四个已定方案的改动(合计 ~2–3 天),不是无止境的解耦。
 *
 *  最小割搜索的完整结果:删 1 格无解、删 2 格无解、删 3 格有 42 解但**每个都含对角格**
 *  (不可删,扣除后 0 个),删 4 格有 20 解且全部可行。 */
export const MATRIX_2026_11_28_R2D: DesignMatrix = {
  dpCount: 11,
  rows: {
    FR1: [1, 2],
    FR2: [1, 2, 3, 7, 8, 11],
    FR3: [2, 3],
    FR4: [2, 3, 4],
    FR5: [5, 10],
    FR6: [2, 5, 6, 10],
    FR7: [5, 6, 10],
    FR8: [1, 5, 7, 9, 10, 11],
    FR9: [1, 3, 5, 9, 10, 11],
    FR11: [2, 6, 10, 11],
  },
};

export const MATRIX_2026_11_28_R2B: DesignMatrix = {
  dpCount: 11,
  rows: {
    FR1: [1, 2],
    FR2: [1, 2, 3, 7, 8, 11],
    FR3: [2, 3],
    FR4: [2, 3, 4],
    FR5: [5, 6, 8, 10],
    FR6: [2, 5, 6, 10],
    FR7: [5, 6, 10],
    FR8: [1, 5, 7, 9, 10, 11],
    FR9: [1, 3, 5, 7, 9, 10, 11],
    FR11: [2, 5, 6, 7, 9, 10, 11],
  },
};

export const MATRIX_2026_11_28_R2: DesignMatrix = {
  dpCount: 11,
  rows: {
    FR1: [1, 2],
    FR2: [1, 2, 3, 7, 8, 11],
    FR3: [2, 3],
    FR4: [2, 3, 4],
    FR5: [5, 6, 8, 10],
    FR6: [2, 5, 6, 10],
    FR7: [5, 6, 10],
    FR8: [1, 5, 7, 9, 10, 11],
    FR9: [1, 3, 5, 7, 9, 10, 11],
    FR10: [1, 2, 4, 5, 6, 7, 8, 9, 10, 11],
    FR11: [2, 5, 6, 7, 9, 10, 11],
  },
};

export const MATRIX_2026_11_28E: DesignMatrix = {
  dpCount: 9,
  rows: {
    FR1: [1],
    FR2: [2, 3, 7, 8],
    FR3: [2, 3],
    FR4: [2, 3, 4],
    FR5: [4, 5, 6, 8],
    FR6: [5, 6],
    FR7: [5, 6],
    FR8: [5, 7, 8],
    FR9: [3, 5, 7, 9],
  },
};

export const MATRIX_2026_11_28D: DesignMatrix = {
  dpCount: 9,
  rows: {
    FR1: [1],
    FR2: [2, 3, 7, 8],
    FR3: [2, 3],
    FR4: [2, 3, 4, 8],
    FR5: [4, 5, 6, 8],
    FR6: [5, 6],
    FR7: [5, 6],
    FR8: [5, 7, 8],
    FR9: [3, 5, 7, 9],
  },
};

export const MATRIX_2026_11_28C: DesignMatrix = {
  dpCount: 9,
  rows: {
    FR1: [1],
    FR2: [2, 3, 7, 8],
    FR3: [2, 3],
    FR4: [2, 3, 4, 8],
    FR5: [4, 5, 6, 8],
    FR6: [5, 6],
    FR7: [5, 6, 7],
    FR8: [5, 7, 8],
    FR9: [3, 5, 7, 9],
  },
};

export const MATRIX_2026_11_28B: DesignMatrix = {
  dpCount: 9,
  rows: {
    FR1: [1],
    FR2: [2, 3, 7, 8],
    FR3: [2, 3],
    FR4: [2, 3, 4, 5, 8],
    FR5: [4, 5, 6, 8],
    FR6: [5, 6],
    FR7: [5, 6, 7],
    FR8: [5, 7, 8],
    FR9: [3, 5, 7, 9],
  },
};

export const MATRIX_2026_11_28: DesignMatrix = {
  dpCount: 9,
  rows: {
    FR1: [1],
    FR2: [2, 3, 7, 8],
    FR3: [2, 3],
    FR4: [2, 3, 4, 5, 7, 8],
    FR5: [4, 5, 6, 8],
    FR6: [5, 6],
    FR7: [5, 6, 7],
    FR8: [5, 7, 8],
    FR9: [3, 5, 7, 9],
  },
};

/** 2026-11-26 版的矩阵,留着做对照(证明"漏了 6 个格子"不改变 coupled 结论)。 */
export const MATRIX_2026_11_26: DesignMatrix = {
  dpCount: 9,
  rows: {
    FR1: [1],
    FR2: [2, 7, 8],
    FR3: [2, 3],
    FR4: [2, 3, 4, 5, 7],
    FR5: [4, 5, 6],
    FR6: [5, 6],
    FR7: [5, 6, 7],
    FR8: [5, 7, 8],
    FR9: [5, 7, 9],
  },
};

function* permutations(n: number): Generator<number[]> {
  const arr = Array.from({ length: n }, (_, i) => i + 1);
  const out: number[] = [];
  const used = new Array<boolean>(n + 1).fill(false);
  function* walk(): Generator<number[]> {
    if (out.length === n) {
      yield [...out];
      return;
    }
    for (const v of arr) {
      if (used[v]) continue;
      used[v] = true;
      out.push(v);
      yield* walk();
      out.pop();
      used[v] = false;
    }
  }
  yield* walk();
}

/** 某个列序下,行能否全部塞进 1..dpCount 的位置(分段装配可行性,不是三角化)。 */
function fitsStagingOrder(matrix: DesignMatrix, order: readonly number[]): boolean {
  const pos = new Map<number, number>();
  order.forEach((dp, i) => {
    pos.set(dp, i + 1);
  });
  const releaseTimes = Object.values(matrix.rows)
    .map((dps) => Math.max(...dps.map((dp) => pos.get(dp) ?? Number.POSITIVE_INFINITY)))
    .sort((a, b) => a - b);
  let slot = 1;
  for (const release of releaseTimes) {
    while (slot < release) slot += 1;
    if (slot > matrix.dpCount) return false;
    slot += 1;
  }
  return true;
}

/** 返回一个可行的 DP 顺序(存在「每段只装配一个 FR」的工序);排不出 → null。
 *
 *  **这不是三角化判定** —— 见文件头的更正说明。长方阵没有对角线,三角化没定义;
 *  本函数算的是 release-time slot packing。共用一个依赖就会让它在边界上翻面,
 *  所以它既不能证明「解耦了」,也不能证明「没解耦」。 */
export function findStagingOrder(matrix: DesignMatrix): number[] | null {
  for (const order of permutations(matrix.dpCount)) {
    if (fitsStagingOrder(matrix, order)) return order;
  }
  return null;
}

/** 数格子:总 X 数 / 满矩阵。 */
export function density(matrix: DesignMatrix): { cells: number; total: number; pct: number } {
  const cells = Object.values(matrix.rows).reduce((n, dps) => n + dps.length, 0);
  const total = Object.keys(matrix.rows).length * matrix.dpCount;
  return { cells, total, pct: (cells / total) * 100 };
}

// ─── 真耦合分析:所有权映射 → 有向图 → 强连通分量(2026-11-28) ────────────────
//
// 前面的 staging 度量说明不了耦合。真正的判据不需要对角线:只要知道**每个 DP 归谁实现**,
// 就能把「矩形 traceability 矩阵」变成「FRe 之间的有向图」:
//
//     FR_i 依赖 DP_j,而 DP_j 归 FR_k 实现  ⟹  边 FR_i → FR_k
//
// 在这张图上,FR_i 依赖自己的 DP 是自环(正常:实现自己);**长度 ≥ 2 的环才是耦合**,
// 因为那意味着两个特性互相依赖对方的基础设施。判定三个值:
//   · 无环 → 设计已解耦(与密度无关 —— 稠密但无环仍算解耦);
//   · 有环 → 强连通分量就是耦合核心(可核对的证书);
//   · 归零的 DP(`null`)→ 它不实现任何 FR,要么是约束/机制,要么是**缺一行 FR**。

/** DP → 实现它的 FR。`null` = 不实现任何 FR(机制/约束),或 FR 表缺了这一行。
 *
 *  **这是一条判断,不是数据。** 取值以「该模块是否就是这条 FR 的实现面」为准,
 *  不按扇入大小猜:DP2 被 6 行引用,但它的实现面就是 FR2;其余五行是**耦合**,
 *  恰好是这张图要找的东西。想试别的归类就把这个表传进去重算。 */
export const DEFAULT_DP_OWNER: Record<number, string | null> = {
  1: 'FR1', // 市场模型:校验请求(规范键/市场识别)的判据
  2: 'FR2', // 采集:源 + 传输 + 落库
  3: 'FR3', // 派生:指标/概览/财务序列
  4: 'FR4', // 上下文组装:五段拼接
  5: 'FR5', // 角色图 + 注册表
  6: 'FR6', // 模型调用 + 工具层(支撑「外部检索证据」)
  7: 'FR8', // 持久化:恢复/历史
  8: null,  // 市场日历 + 新鲜度 —— 真正的实现面是 FR2.1,但它没被做成矩阵行
  9: 'FR9', // 展示
  10: null, // 编排(run control) —— 机制,不是需求;被 6 行引用 = 全层耦合点
  11: 'FR11', // 配置
};

/** FRe 之间的依赖图(含自环)。键是 FR 名,值是被它依赖的 FR(去重,含自身)。 */
export function frDependencyGraph(
  matrix: DesignMatrix,
  owners: Record<number, string | null> = DEFAULT_DP_OWNER,
): Map<string, Set<string>> {
  const g = new Map<string, Set<string>>();
  for (const fr of Object.keys(matrix.rows)) g.set(fr, new Set());
  for (const [fr, dps] of Object.entries(matrix.rows)) {
    for (const dp of dps) {
      const owner = owners[dp] ?? null;
      if (owner === null) continue; // 无主 DP:机制,不产生 FR→FR 边
      g.get(fr)?.add(owner);
    }
  }
  return g;
}

/** Tarjan 强连通分量(递归版,节点 <100,不需要迭代器)。返回分量列表,大分量在前。 */
export function stronglyConnected(graph: Map<string, Set<string>>): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const out: string[][] = [];
  let counter = 0;

  const strongConnect = (v: string): void => {
    index.set(v, counter);
    low.set(v, counter);
    counter += 1;
    stack.push(v);
    onStack.add(v);
    for (const w of graph.get(v) ?? []) {
      if (!index.has(w)) {
        strongConnect(w);
        low.set(v, Math.min(low.get(v) ?? 0, low.get(w) ?? 0));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v) ?? 0, index.get(w) ?? 0));
      }
    }
    if ((low.get(v) ?? 0) === (index.get(v) ?? 0)) {
      const comp: string[] = [];
      for (;;) {
        const w = stack.pop();
        if (w === undefined) break;
        onStack.delete(w);
        comp.push(w);
        if (w === v) break;
      }
      out.push(comp.sort((a, b) => a.localeCompare(b)));
    }
  };

  for (const v of graph.keys()) if (!index.has(v)) strongConnect(v);
  return out.sort((a, b) => b.length - a.length || a[0].localeCompare(b[0]));
}

/** 非平凡环(分量 ≥ 2)的集合 —— 有它就意味着设计未解耦。 */
export function couplingCycles(
  matrix: DesignMatrix,
  owners: Record<number, string | null> = DEFAULT_DP_OWNER,
): string[][] {
  return stronglyConnected(frDependencyGraph(matrix, owners)).filter((c) => c.length >= 2);
}

/** 被某一 FR 实现的 DP 列表(反向表,打印用)。 */
export function dpsOwnedBy(owners: Record<number, string | null> = DEFAULT_DP_OWNER): Map<string, number[]> {
  const m = new Map<string, number[]>();
  for (const [dp, fr] of Object.entries(owners)) {
    if (fr === null) continue;
    const k = String(fr);
    m.set(k, [...(m.get(k) ?? []), Number(dp)]);
  }
  return m;
}

/** 最小**排不出工序**的 FR 子集:拿出来单独排也排不出。
 *  作用是给出一个可核对的「阻塞证书」,而不是只说「搜索失败」。
 *  用途已按文件头更正降级:它说明的是工序排不下,不是耦合环。 */
export function minimalStagingObstruction(matrix: DesignMatrix): string[] | null {
  const names = Object.keys(matrix.rows);
  const subsets = (k: number, start = 0, acc: string[] = []): string[][] => {
    if (acc.length === k) return [[...acc]];
    const out: string[][] = [];
    for (let i = start; i < names.length; i++) {
      acc.push(names[i]);
      out.push(...subsets(k, i + 1, acc));
      acc.pop();
    }
    return out;
  };
  for (let k = 1; k <= names.length; k++) {
    for (const subset of subsets(k)) {
      const sub: Record<string, readonly number[]> = {};
      for (const n of subset) sub[n] = matrix.rows[n];
      if (findStagingOrder({ rows: sub, dpCount: matrix.dpCount }) === null) return subset;
    }
  }
  return null;
}

if (process.argv[1]?.endsWith('ad-matrix.mts')) {
  // R2 系列(11×11):DP 排列枚举是 11! = 39.9M,默认跑不动 —— 改用**强连通分量**
  // 报「核」。这一段是 doc 里 `{FR6,FR11}` / `<none>` 那个数的**可复现来源**;
  // §12.31 之前的那些数字只写在散文里,谁都无法用命令复核。
  for (const [label, matrix] of [
    ['2026-11-29-R2X', MATRIX_2026_11_29_R2X],
    ['2026-11-28-R2W', MATRIX_2026_11_28_R2W],
  ] as const) {
    const d = density(matrix);
    const comps = stronglyConnected(frDependencyGraph(matrix)).filter((c) => c.length > 1);
    const core = comps.length
      ? comps.map((c) => `{${[...c].sort((a, b) => a.localeCompare(b)).join(',')}}`).join(' ')
      : '<none>';
    console.error(`${label}: ${d.cells}/${d.total} = ${d.pct.toFixed(1)}%  SCC核=${core}`);
  }

  // 11×11 的 R2 矩阵要枚举 39.9M 个排列(比 9! 大 110 倍),默认不跑。
  const all: Array<readonly [string, DesignMatrix]> = process.env.AD_FULL === '1'
    ? [
      ['2026-11-28-R2D', MATRIX_2026_11_28_R2D],
      ['2026-11-28-R2B', MATRIX_2026_11_28_R2B],
      ['2026-11-28-R2', MATRIX_2026_11_28_R2],
    ]
    : [];
  for (const [label, matrix] of [
    ...all,
    ['2026-11-28E', MATRIX_2026_11_28E],
    ['2026-11-28D', MATRIX_2026_11_28D],
    ['2026-11-28C', MATRIX_2026_11_28C],
    ['2026-11-28B', MATRIX_2026_11_28B],
    ['2026-11-28', MATRIX_2026_11_28],
    ['2026-11-27', MATRIX_2026_11_27],
    ['2026-11-26', MATRIX_2026_11_26],
  ] as const) {
    const d = density(matrix);
    const order = findStagingOrder(matrix);
    console.error(
      `${label}: ${d.cells}/${d.total} = ${d.pct.toFixed(1)}%  可分段装配=${order !== null}${order ? ` 列序=${order.join(',')}` : ''}`,
    );
    if (!order) console.error(`  最小排不下工序的核心: ${minimalStagingObstruction(matrix)?.join(' + ')}`);
  }
}
