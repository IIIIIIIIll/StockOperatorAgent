// 矩阵对账诊断:生成行 vs 记录行,并给出**每一格**背后的 import 边。
//
// 为什么要这个:`ad-matrix-gen` 只说“生成多 [2,10]”。要决定那两格是「真实决策依赖」
// 还是「生成器抽多了」,必须看到是哪条 import 造出来的。这份工具把它摊开:
//
//   FR9  生成 1,2,3,5,6,7,9,10,11  记录 1,3,5,7,9,10,11
//     多 ×DP2  ← src/roleSpecs.ts → src/yahoo/composeYahooProfile.ts
//
// 用法:node --experimental-strip-types tools/ad-matrix-diff.mts [FR...]
import { ADJUDICATED_ABSENT, MATRIX_2026_11_28_R2W } from './ad-matrix.mts';
import { edgesOf, generateMatrix } from './ad-matrix-gen.mts';

const only = process.argv.slice(2).filter((a) => /^FR\d+$/.test(a));
const generated = generateMatrix();
const recorded = MATRIX_2026_11_28_R2W;
const frs = [...new Set([...Object.keys(generated.rows), ...Object.keys(recorded.rows)])]
  .filter((fr) => only.length === 0 || only.includes(fr))
  .sort();

let cells = 0;
let ruled = 0;
for (const fr of frs) {
  const g = generated.rows[fr] ?? [];
  const r = recorded.rows[fr] ?? [];
  const onlyG = g.filter((d) => !r.includes(d));
  const onlyR = r.filter((d) => !g.includes(d));
  const mark = onlyG.length || onlyR.length ? `生成多 [${onlyG}] 记录多 [${onlyR}]` : '✓';
  console.log(`${fr.padEnd(5)} 生成 ${String(g).padEnd(26)} 记录 ${String(r).padEnd(24)} ${mark}`);
  if (!onlyG.length && !onlyR.length) continue;
  const edges = edgesOf(fr);
  for (const dp of onlyG) {
    const key = `${fr}×DP${dp}`;
    // 已裁定的格子不叫“待裁定”:它们已验证为 NOT-REAL,这里只回显理由。
    if (key in ADJUDICATED_ABSENT) {
      ruled += 1;
      console.log(`  = ${key} 已裁定 NOT-REAL:${ADJUDICATED_ABSENT[key]}`);
      continue;
    }
    const hits = edges.filter((e) => e.dp === dp);
    cells += 1;
    console.log(`  + DP${dp}  (${hits.length} 条边)`);
    for (const e of hits) console.log(`      ${e.seed} → ${e.target}`);
  }
  for (const dp of onlyR) {
    // 记录里有、生成里没有:要么该 DP 的模块全被归到叶子,要么种子漏了文件
    cells += 1;
    console.log(`  - DP${dp}  记录有但生成无:检查该 DP 是否有模块被归进 LEAVES,或种子缺失`);
  }
}
console.log(`\n待裁定格子: ${cells}(另有 ${ruled} 格已裁定 NOT-REAL,未计入)`);
if (cells > 0) process.exitCode = 1;
