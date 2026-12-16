// 从 import 图**生成** FR×DP 矩阵,与手记的 `MATRIX_*` 对账。
//
// 为什么需要这个:矩阵一直是手工维护的,2026-11-28 的 import 级复核在 40 格里
// 找出 4 处记账错(漏一格、多记三格)。手记的东西会漂,漂了还没人知道 ——
// 所以要基于它做重构,必须先让它可复现、可对账。
//
// 口径(与文档 §2 的 DP 表一致,歧义处按下面的 LEAVES 规则收敛):
//   1. 每个 FR 有一组**实现面种子**(SEEDS)—— 这条需求本身的模块。
//   2. 行 = 这些种子**直接 import** 的模块所属的 DP(含自己的 DP)。
//   3. 只认 `src/` 与 `app/` 下的非测试文件;`import type` 也算(类型依赖同样是依赖)。
//   4. **纯基础设施叶子不属于任何 DP**,不产生格子(LEAVES,见下)。
//
// 用法:node --experimental-strip-types tools/ad-matrix-gen.mts
import { readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ADJUDICATED_ABSENT, MATRIX_2026_11_29_R2X, type DesignMatrix } from './ad-matrix.mts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** 显式覆盖:一条路径命中多个 DP 正则时以这里为准。
 *
 *  2026-11-28:此前靠「DP3 的 composeYahoo 正则排在 DP2 前面」实现先匹配先得 ——
 *  审计证明这是**顺序依赖的分类**:换一行正则就会让 `FR3×DP2` / `FR4×DP2` 一起变。
 *  现在改为显式表,并由 `test/ad-matrix.test.ts` 断言「任何文件不得命中两个正则」。 */
const DP_OVERRIDES: Record<string, number> = {
  'src/yahoo/composeYahooOverview.ts': 3,
  'src/yahoo/composeYahooProfile.ts': 3,
  'src/yahoo/composeYahooReports.ts': 3,
};

/** DP → 模块判定(顺序不再影响结果:同多匹配的必须进 `DP_OVERRIDES`)。 */
const DP_MODULES: Array<readonly [number, RegExp]> = [
  // 这三条路径同时被 DP3 与 DP2 正则命中 —— 这是**事实**,不是脏数据。
  // `DP_OVERRIDES` 给出裁决;`test/ad-matrix.test.ts` 断言“多匹配必登记”。
  [3, /^src\/yahoo\/composeYahoo\w*\.ts$/],
  [2, /^src\/(tdx|yahoo|eastmoney|news)\/.+\.ts$/],
  // `prefetch.ts` 不在这里:§12.11 已把它判进 DP6(证据预抓,给信息面分析师用,全程不写 store)。
  // 它留在 DP2 时,生成器每轮都会凭空产出 `FR5×DP2` / `FR6×DP2`。
  [2, /^src\/(webCollect|applyCollected|collector)\.ts$/],
  [2, /^app\/lib\/(collectorSelection\.ts|proxies\.cjs)$/],
  [1, /^src\/market\.ts$|^app\/lib\/startGuards\.ts$/],
  [3, /^src\/(indicators|overview|reports|f10|adjust|chartData|stockNumbers|periods|dailyBars|billionsFormat)\.ts$/],
  [4, /^src\/(pipeline|prompt|stockInputs)\.ts$/],
  [5, /^src\/(agents|committee|roleSpecs)\.ts$/],
  [6, /^src\/(llm|retry|toolLoop|webSearch|mcp|billionsClient|billionsTools|prefetch)\.ts$/],
  [7, /^src\/(store[\w-]*|metaKeys|lastRun|runHistory|storeOps)\.ts$|^app\/lib\/(runArchive|desktopBridge)\.ts$/],
  [8, /^src\/gates\.ts$/],
  [9, /^app\/(screens|components)\/.+\.tsx?$|^app\/App\.tsx$|^app\/hooks\/.+\.ts$/],
  [9, /^src\/(chartLayout|chartHtml|format|levels)\.ts$/],
  [10, /^src\/(events|progress)\.ts$|^app\/lib\/(analysisController|historyController|eventReduce|analysisNotifier|runWatchdog|keepAliveGrace|analysisState)\.ts$/],
  [11, /^app\/lib\/(settings|settingsStore|capabilities|runner)\.ts$|^src\/(switches|env)\.ts$/],
];

/** 纯基础设施叶子:零政策、被跨 5+ DP 引用 → **不属于任何 DP,不产生格子**。
 *
 *  这条规则必须单向:一个模块要么在某 DP 的列表里,要么在这个列表里,不能两边都写
 *  —— 文档 §2 曾把 `format/dailyBars/periods/billionsFormat/metaKeys/timeout`
 *  同时写进两处,那就是「矩阵不可能自洽」的根源。本生成器只认这一处口径。 */
export const LEAVES: RegExp[] = [
  /^src\/log\.ts$/,
  /^src\/degradation\.ts$/, // 措辞面:被 6 个模块跨 5 个 DP import,零政策
  // 2026-11-29(§12.30):`format.ts` 自己也写着「展示层叶子模块 … 零 import」,
  // 却被 DP9 正则收进去 —— 于是 FR3×DP9 / FR4×DP9 两条“渲染调用”格子得靠
  // `ADJUDICATED_ABSENT` 才不成立。同一个模块不能同时是“DP9 的模块”和“叶子”。
  // 裁定归叶子:fmtDate / fmtNumber 无分支、无 I/O、位数由调用方给;被 DP3/DP4/DP9
  // 七处 import —— 正是 LEAVES 定义的“跨 5+ DP 的纯工具”。
  // 代价:那两条裁定条目删除(它们不再作为格子产生),DP9 列不再含它。
  /^src\/format\.ts$/,
  // 2026-11-28 裁定:`timeout.ts` 是**请求级中断工具**,不决定“要不要超时/超多久”
  // 这个策略(那是调用方各自传的)。它原先同时出现在 DP6 列表和“不算 DP 的叶子”里,
  // 导致 FR2×DP6 这种假格子 —— 现在归叶子。
  /^src\/timeout\.ts$/,
  // 2026-11-29(变异测试):下面两个模块一直是 `dpOf() === null`,但它们不在 LEAVES 里 ——
  // 也就是说它们**碰巧**没有命中任何 DP 正则,而不是被明确判成叶子。两者的差别
  // 只在有人改正则时暴露。按形状归叶子(都是一条平台原语,零政策):
  //   · `fsWrite.ts` —— expo-file-system 的同步/异步写口径单点;
  //   · `idbUtil.ts` —— IndexedDB 的 requestResult/txDone 包装。
  // 数值上零变化(归null → 仍归 null);变化的是“为什么是 null”从沉默变成有据。
  /^src\/fsWrite\.ts$/,
  /^src\/idbUtil\.ts$/,
  // 2026-12-16:HTML 实体解码泵（零策略文本工具）—— 为打破 webSearch ↔
  // googleNews 循环依赖而单独成模块，与 format/timeout 同属叶子。
  /^src\/htmlEntities\.ts$/,
];

/** FR → 实现面种子模块。
 *
 *  **2026-11-28 修正:种子 = 这条 FR 所属 DP 的完整模块集**,不再手挑子集。
 *  代价与收益:手挑版让 `SEEDS.FR6` 只覆盖 DP6 的 4/8、`SEEDS.FR8` 4/11、`SEEDS.FR11` 3/6,
 *  于是「生成器与记录一致」变成人为排除的结果(审计 2026-11-28 §2.2)。
 *  改成全集后,生成器给的是**上界**(这条 FR 的实现面到底 import 了什么),
 *  记录给的是**判断**(哪些算决策依赖)—— 两者永远不相等,但差异从此可解释。
 *
 *  `OVERLAY` 是唯一的例外通道:模块实现了某条 FR,但家安在别的 DP 里。
 *  每一条都必须写理由,并由 `test/ad-matrix.test.ts` 断言并集等于声明值。 */
export const SEEDS: Record<string, string[]> = {
  FR1: ['src/market.ts', 'app/lib/startGuards.ts'],
  FR2: [
    'src/applyCollected.ts', 'src/collector.ts', 'src/eastmoney/f10Client.ts', 'src/eastmoney/klineClient.ts',
    'src/news/bingNews.ts', 'src/news/googleNews.ts', 'src/tdx/deviceCollect.ts', 'src/tdx/f10Client.ts', 'src/tdx/quoteClient.ts',
    'src/tdx/xdxr.ts', 'src/webCollect.ts', 'src/yahoo/applyYahooCollectedToStore.ts',
    'src/yahoo/deviceYahooCollect.ts', 'src/yahoo/quoteSummary.ts', 'src/yahoo/webYahooCollect.ts',
    'src/yahoo/yahooClient.ts', 'app/lib/collectorSelection.ts',
  ],
  FR3: [
    'src/adjust.ts', 'src/billionsFormat.ts', 'src/chartData.ts', 'src/dailyBars.ts', 'src/f10.ts',
    'src/indicators.ts', 'src/overview.ts', 'src/periods.ts', 'src/reports.ts', 'src/stockNumbers.ts',
    'src/yahoo/composeYahooOverview.ts', 'src/yahoo/composeYahooProfile.ts', 'src/yahoo/composeYahooReports.ts',
  ],
  FR4: ['src/pipeline.ts', 'src/stockInputs.ts', 'src/prompt.ts'],
  FR5: ['src/committee.ts', 'src/roleSpecs.ts', 'src/agents.ts'],
  FR6: [
    'src/billionsClient.ts', 'src/billionsTools.ts', 'src/llm.ts', 'src/mcp.ts',
    'src/prefetch.ts', 'src/retry.ts', 'src/toolLoop.ts', 'src/webSearch.ts',
  ],
  FR8: [
    'src/lastRun.ts', 'src/metaKeys.ts', 'src/runHistory.ts', 'src/store-file.ts', 'src/store-idb.ts',
    'src/store-memory.ts', 'src/store-node.ts', 'src/store.ts', 'src/storeInputs.ts', 'src/storeOps.ts',
    'app/lib/desktopBridge.ts', 'app/lib/runArchive.ts',
  ],
  FR9: [
    'src/chartLayout.ts', 'src/levels.ts', 'app/App.tsx',
    'app/components/ErrorBoundary.tsx', 'app/components/FinancialTrendChart.tsx',
    'app/components/IndicatorChart.tsx', 'app/components/MarkdownText.tsx',
    'app/components/ReportContent.tsx', 'app/hooks/useAnalysis.ts', 'app/hooks/useChartWebView.ts',
    'app/hooks/useDrawer.ts', 'app/hooks/useThrottledText.ts', 'app/screens/DataScreen.tsx',
    'app/screens/HistoryPanel.tsx', 'app/screens/LevelsScreen.tsx', 'app/screens/SettingsPanel.tsx',
  ],
  FR11: [
    'src/env.ts', 'src/switches.ts', 'app/lib/capabilities.ts',
    'app/lib/runner.ts', 'app/lib/settings.ts', 'app/lib/settingsStore.ts',
  ],
};

/** FR → 不在自己 DP 里、但实现了这条 FR 的模块(必须写理由)。 */
export const OVERLAY: Record<string, Array<{ path: string; why: string }>> = {
  FR8: [
    // 历史域的控制器:实现 FR8.2 的列表/打开/删除/清空/迁移,但家安在 DP10(编排)。
    // §12.17(2:1)确认它属于 FR8 的实现面;模块归属与需求归属是两个轴。
    { path: 'app/lib/historyController.ts', why: '§12.17:历史域控制器,DP10 只是文件归处' },
  ],
};

/** 某路径命中的**所有** DP 正则(忽略覆盖表)—— 供测试断言“不存在既多匹配又没登记的路径”。 */
export function dpMatches(relPath: string): number[] {
  const out = new Set<number>();
  for (const [dp, re] of DP_MODULES) if (re.test(relPath)) out.add(dp);
  return [...out].sort((a, b) => a - b);
}

/** 该路径是否在显式覆盖表里。 */
export function hasDpOverride(relPath: string): boolean {
  return DP_OVERRIDES[relPath] !== undefined;
}

/** 所有被显式覆盖的路径。 */
export function dpOverridePaths(): string[] {
  return Object.keys(DP_OVERRIDES).sort();
}

/** 模块路径(仓库相对、正斜杠)→ DP;叶子/未知 → null。 */
export function dpOf(relPath: string): number | null {
  const over = DP_OVERRIDES[relPath];
  if (over !== undefined) return over;
  if (LEAVES.some((re) => re.test(relPath))) return null;
  for (const [dp, re] of DP_MODULES) if (re.test(relPath)) return dp;
  return null;
}

/** 某条 FR 的完整实现面 = 它所属 DP 的全部模块 + OVERLAY。
 *  测试用它断言 SEEDS 不是手挑的子集。 */
export function faceOf(fr: string, dpOwner: number | null, allFiles: string[]): string[] {
  const own = dpOwner === null ? [] : allFiles.filter((f) => dpOf(f) === dpOwner);
  const over = (OVERLAY[fr] ?? []).map((o) => o.path);
  return [...new Set([...own, ...over])].sort();
}

/** 所有命中某条非叶子正则的模块(供测试枚举)。 */
export function modulesOfDp(dp: number, allFiles: string[]): string[] {
  return allFiles.filter((f) => dpOf(f) === dp).sort();
}

/** 抽取一个文件里的**值 import**说明符(相对路径,不含 node_modules)。
 *
 *  2026-11-28:`import type` 不再计入 —— 判据(§12.16)明确把类型导入排除在外,
 *  而旧版把两者混在一起,于是每一行都自带几条永远不会成真的“候选格”。
 *  现在行 = 值依赖的上界,与 `test/ad-matrix.test.ts` 的普查同一口径。 */
function importSpecifiers(absPath: string): string[] {
  let src = '';
  try {
    src = readFileSync(absPath, 'utf8');
  } catch {
    return [];
  }
  const out = new Set<string>();
  for (const m of src.matchAll(/^import\s+([\s\S]*?)\s*from\s*['"]([^'"]+)['"]/gm)) {
    if (/^type\s/.test(m[1])) continue; // 纯类型导入:不是决策依赖
    const spec = m[2];
    if (!spec.startsWith('.')) continue; // 包依赖不算(它们不在任何 DP 里)
    out.add(spec);
  }
  for (const m of src.matchAll(/(?:require\(\s*|import\(\s*)['"]([^'"]+)['"]/g)) {
    const spec = m[1];
    if (!spec.startsWith('.')) continue;
    out.add(spec);
  }
  return [...out];
}

/** 相对说明符 → 仓库相对路径(带 .ts/.tsx 时直接用;目录或无后缀则补后缀)。 */
function resolveSpecifier(fromAbs: string, spec: string): string | null {
  const base = resolve(dirname(fromAbs), spec);
  const candidates = [base, `${base}.ts`, `${base}.tsx`, `${base}.mts`];
  for (const c of candidates) {
    try {
      if (statSync(c).isFile()) return relative(ROOT, c).split('\\').join('/');
    } catch {
      /* 候选不存在,继续 */
    }
  }
  return null;
}

/** 生成矩阵:行 = 实现面(种子 ∪ OVERLAY)的值 import 落到哪些 DP。 */export interface MatrixEdge { seed: string; target: string; dp: number }

/** 某条 FR 的每一条**值 import 边**(seed → 目标模块 → 目标 DP)。
 *  诊断用:生成行与记录行不一致时,靠它一格一格定位是哪条 import 造出来的 ——
 *  否则只能猜“这格是不是真的”。 */
export function edgesOf(fr: string, seeds: Record<string, string[]> = SEEDS): MatrixEdge[] {
  const seedFiles = [...(seeds[fr] ?? []), ...(OVERLAY[fr] ?? []).map((o) => o.path)];
  const out: MatrixEdge[] = [];
  for (const seed of seedFiles) {
    const abs = resolve(ROOT, seed);
    for (const spec of importSpecifiers(abs)) {
      const target = resolveSpecifier(abs, spec);
      if (!target) continue;
      const dp = dpOf(target);
      if (dp !== null) out.push({ seed, target, dp });
    }
  }
  return out;
}

export function generateMatrix(seeds: Record<string, string[]> = SEEDS): DesignMatrix {
  const rows: Record<string, number[]> = {};
  for (const [fr, ownSeeds] of Object.entries(seeds)) {
    const seedFiles = [...ownSeeds, ...(OVERLAY[fr] ?? []).map((o) => o.path)];
    const dps = new Set<number>();
    dps.add(dpOf(seedFiles[0]) ?? -1); // 自己的 DP 必在行里(种子本身实现这条 FR)
    for (const seed of seedFiles) {
      const abs = resolve(ROOT, seed);
      for (const spec of importSpecifiers(abs)) {
        const target = resolveSpecifier(abs, spec);
        if (!target) continue;
        const dp = dpOf(target);
        if (dp !== null) dps.add(dp);
      }
    }
    rows[fr] = [...dps].filter((d) => d > 0).sort((a, b) => a - b);
  }
  return { dpCount: 11, rows };
}

if (process.argv[1]?.endsWith('ad-matrix-gen.mts')) {
  const generated = generateMatrix();
  const recorded = MATRIX_2026_11_29_R2X;
  const frs = [...new Set([...Object.keys(generated.rows), ...Object.keys(recorded.rows)])].sort();
  let unexplained = 0;
  let adjudicated = 0;
  console.log('FR    生成                    记录                   差异');
  for (const fr of frs) {
    const g = generated.rows[fr] ?? [];
    const r = recorded.rows[fr] ?? [];
    // 2026-11-29:必须先减掉 `ADJUDICATED_ABSENT` 再报差异。旧版直接比
    // “生成 vs 记录”,于是 11 个**已经逐条裁定为 NOT-REAL** 的格子在命令行里
    // 反复显示为「生成多」—— 三次评审各自独立指出这一点(§12.29)。
    const onlyG = g.filter((d) => !r.includes(d));
    const open = onlyG.filter((d) => !(`${fr}×DP${d}` in ADJUDICATED_ABSENT));
    const ruled = onlyG.filter((d) => `${fr}×DP${d}` in ADJUDICATED_ABSENT);
    const onlyR = r.filter((d) => !g.includes(d));
    adjudicated += ruled.length;
    if (open.length || onlyR.length) unexplained += 1;
    const mark = open.length || onlyR.length
      ? `未裁定 [${open}] 记录多 [${onlyR}]`
      : ruled.length ? `✓ (已有 ${ruled.length} 格裁定 NOT-REAL)` : '✓';
    console.log(`${fr.padEnd(5)} ${String(g).padEnd(24)} ${String(r).padEnd(22)} ${mark}`);
  }
  console.log(`\n未裁定的 FR 行: ${unexplained} / ${frs.length}(已裁定 NOT-REAL 格: ${adjudicated})`);
  if (unexplained > 0) process.exitCode = 1;
}
