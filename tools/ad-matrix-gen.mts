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
import { MATRIX_2026_11_28_R2S, type DesignMatrix } from './ad-matrix.mts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** DP → 模块判定(顺序有意义:先匹配先得,所以 DP3 的 composeYahoo 要排在 DP2 之前)。 */
const DP_MODULES: Array<readonly [number, RegExp]> = [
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
const LEAVES: RegExp[] = [
  /^src\/log\.ts$/,
  /^src\/degradation\.ts$/, // 措辞面:被 6 个模块跨 5 个 DP import,零政策
  // 2026-11-28 裁定:`timeout.ts` 是**请求级中断工具**,不决定“要不要超时/超多久”
  // 这个策略(那是调用方各自传的)。它原先同时出现在 DP6 列表和“不算 DP 的叶子”里,
  // 导致 FR2×DP6 这种假格子 —— 现在归叶子。
  /^src\/timeout\.ts$/,
];

/** FR → 实现面种子模块(这条需求**本身**由哪些模块实现)。 */
export const SEEDS: Record<string, string[]> = {
  FR1: ['app/lib/startGuards.ts'],
  FR2: ['src/collector.ts', 'src/webCollect.ts', 'src/applyCollected.ts'],
  FR3: ['src/indicators.ts', 'src/overview.ts', 'src/reports.ts', 'src/stockNumbers.ts', 'src/adjust.ts'],
  FR4: ['src/pipeline.ts', 'src/stockInputs.ts', 'src/prompt.ts'],
  FR5: ['src/committee.ts', 'src/roleSpecs.ts', 'src/agents.ts'],
  FR6: ['src/webSearch.ts', 'src/billionsTools.ts', 'src/mcp.ts', 'src/prefetch.ts'],
  FR8: ['src/lastRun.ts', 'src/runHistory.ts', 'app/lib/runArchive.ts', 'app/lib/historyController.ts'],
  FR9: [
    'app/screens/DataScreen.tsx', 'app/screens/LevelsScreen.tsx', 'app/screens/HistoryPanel.tsx',
    'app/screens/SettingsPanel.tsx', 'app/components/IndicatorChart.tsx', 'app/components/ReportContent.tsx',
  ],
  FR11: ['app/lib/settings.ts', 'app/lib/settingsStore.ts', 'src/switches.ts'],
};

/** 模块路径(仓库相对、正斜杠)→ DP;叶子/未知 → null。 */
export function dpOf(relPath: string): number | null {
  if (LEAVES.some((re) => re.test(relPath))) return null;
  for (const [dp, re] of DP_MODULES) if (re.test(relPath)) return dp;
  return null;
}

/** 抽取一个文件里的 import/require 说明符(相对路径,不含 node_modules)。 */
function importSpecifiers(absPath: string): string[] {
  let src = '';
  try {
    src = readFileSync(absPath, 'utf8');
  } catch {
    return [];
  }
  const out = new Set<string>();
  for (const m of src.matchAll(/(?:from\s*|require\(\s*|import\(\s*)['"]([^'"]+)['"]/g)) {
    const spec = m[1];
    if (!spec.startsWith('.')) continue; // 包依赖不算(它们不在任何 DP 里)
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

/** 生成矩阵:行 = 种子的直接 import 落到哪些 DP。 */
export function generateMatrix(seeds: Record<string, string[]> = SEEDS): DesignMatrix {
  const rows: Record<string, number[]> = {};
  for (const [fr, seedFiles] of Object.entries(seeds)) {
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
  const recorded = MATRIX_2026_11_28_R2S;
  const frs = [...new Set([...Object.keys(generated.rows), ...Object.keys(recorded.rows)])].sort();
  let diffs = 0;
  console.log('FR    生成                    记录                   差异');
  for (const fr of frs) {
    const g = generated.rows[fr] ?? [];
    const r = recorded.rows[fr] ?? [];
    const onlyG = g.filter((d) => !r.includes(d));
    const onlyR = r.filter((d) => !g.includes(d));
    if (onlyG.length || onlyR.length) diffs += 1;
    const mark = onlyG.length || onlyR.length ? `生成多 [${onlyG}] 记录多 [${onlyR}]` : '✓';
    console.log(`${fr.padEnd(5)} ${String(g).padEnd(24)} ${String(r).padEnd(22)} ${mark}`);
  }
  console.log(`\n不一致的 FR 行: ${diffs} / ${frs.length}`);
}
