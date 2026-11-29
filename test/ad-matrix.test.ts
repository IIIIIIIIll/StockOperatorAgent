// AD 矩阵可执行门(2026-11-28)
//
// 存在的理由:矩阵此前是**手记 + 生成器**两套口径,差异靠文档解释。审计证明
// 解释会漂:种子只覆盖 DP 的 4/8 个模块、DP 分类靠正则顺序、生成器数 `import type`
// 而判据明确排除它 —— 三处都会让“已裁定”变成“已忘记”。
//
// 这四条断言把三件事变成不可漂的:
//   1. 一个模块只能有一个 DP 家(多匹配必须显式登记,不许靠正则顺序);
//   2. 每条 FR 的种子 = 它所属 DP 的**全部**模块 + 声明的 OVERLAY(不许手挑子集);
//   3. 生成器与记录的每一处差异都必须写在 `ADJUDICATED_ABSENT` 里,并附理由;
//   4. 反过来,`ADJUDICATED_ABSENT` 不许留过期条目(防止“先记下来永远不改”)。
//
// 加新耦合会红 —— 这是这张表唯一能当门用的地方。

import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

import {
  SEEDS,
  OVERLAY,
  dpMatches,
  hasDpOverride,
  dpOverridePaths,
  faceOf,
  generateMatrix,
} from '../tools/ad-matrix-gen.mts';
import { MATRIX_2026_11_28_R2W, ADJUDICATED_ABSENT, DEFAULT_DP_OWNER } from '../tools/ad-matrix.mts';

const SKIP = new Set(['node_modules', 'dist', 'build', '.expo', 'android', 'ios', '.git']);

function walk(rel: string, out: string[] = []): string[] {
  if (!fs.existsSync(rel)) return out;
  for (const entry of fs.readdirSync(rel, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP.has(entry.name)) walk(path.join(rel, entry.name), out);
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      out.push(path.join(rel, entry.name).split(path.sep).join('/'));
    }
  }
  return out;
}

const FILES = [...walk('src'), ...walk('app')].sort();

/** FR → 它自己的 DP(由 DEFAULT_DP_OWNER 反查)。 */
const OWNED_DP: Record<string, number | null> = (() => {
  const out: Record<string, number | null> = {};
  for (const fr of Object.keys(SEEDS)) {
    const hit = Object.entries(DEFAULT_DP_OWNER).find(([, owner]) => owner === fr);
    out[fr] = hit ? Number(hit[0]) : null;
  }
  return out;
})();

const cellKey = (fr: string, dp: number): string => `${fr}×DP${dp}`;

describe('AD 矩阵:分类不可漂', () => {
  it('每个模块只命中一个 DP 正则;多命中的必须显式登记在覆盖表里', () => {
    const silent = FILES.filter((f) => dpMatches(f).length > 1 && !hasDpOverride(f));
    expect(silent, `这些文件同时命中多个 DP 正则却没登记:\n${silent.join('\n')}`).toEqual([]);
  });

  it('覆盖表没有死条目(登记的路径必须真的存在,且真的被多条规则命中)', () => {
    const dead = dpOverridePaths().filter((p) => !fs.existsSync(p) || dpMatches(p).length < 2);
    expect(dead, `覆盖表里有不存在/只匹配一个正则的条目:\n${dead.join('\n')}`).toEqual([]);
  });
});

describe('AD 矩阵:种子 = 实现面', () => {
  it('每条 FR 的种子集合等于「它所属 DP 的全部模块 + OVERLAY」', () => {
    const drift: string[] = [];
    for (const fr of Object.keys(SEEDS)) {
      const declared = [...SEEDS[fr], ...(OVERLAY[fr] ?? []).map((o) => o.path)].sort();
      const expected = faceOf(fr, OWNED_DP[fr] ?? null, FILES);
      const onlyDeclared = declared.filter((p) => !expected.includes(p));
      const onlyCode = expected.filter((p) => !declared.includes(p));
      if (onlyDeclared.length || onlyCode.length) {
        drift.push(
          `${fr}: 声明多 [${onlyDeclared.join(', ')}] / 代码多 [${onlyCode.join(', ')}]`,
        );
      }
    }
    expect(drift, `种子与实现面漂移(手挑子集会漏掉整块模块):\n${drift.join('\n')}`).toEqual([]);
  });

  it('OVERLAY 的每一条都写了理由', () => {
    const noReason = Object.entries(OVERLAY).flatMap(([fr, list]) =>
      list.filter((o) => o.why.trim().length < 8).map((o) => `${fr}: ${o.path}`),
    );
    expect(noReason).toEqual([]);
  });
});

describe('AD 矩阵:生成器与记录之间的每个差异都被裁定过', () => {
  const generated = generateMatrix();
  const recorded = MATRIX_2026_11_28_R2W;
  const frs = [...new Set([...Object.keys(generated.rows), ...Object.keys(recorded.rows)])].sort();

  const unrecorded: Array<{ fr: string; dp: number }> = [];
  const blind: Array<{ fr: string; dp: number }> = [];
  for (const fr of frs) {
    const g = generated.rows[fr] ?? [];
    const r = recorded.rows[fr] ?? [];
    for (const dp of g.filter((d) => !r.includes(d))) unrecorded.push({ fr, dp });
    for (const dp of r.filter((d) => !g.includes(d))) blind.push({ fr, dp });
  }

  it('生成器多出来的格子必须逐条列在 ADJUDICATED_ABSENT 里', () => {
    const unexplained = unrecorded.filter(({ fr, dp }) => !(cellKey(fr, dp) in ADJUDICATED_ABSENT));
    expect(
      unexplained,
      '代码里真实的跨 DP 值依赖,但矩阵没记、也没裁定 —— 先裁定再说:\n' +
        unexplained.map(({ fr, dp }) => `  ${cellKey(fr, dp)}`).join('\n'),
    ).toEqual([]);
  });

  it('记录里生成器看不见的格子(手工补记)必须存在且被承认', () => {
    // 反向差异不是错误:记录是判断,生成器是上界。但出现时必须有人知道。
    expect(
      blind.map(({ fr, dp }) => cellKey(fr, dp)),
      '记录里有生成器推不出的格子 —— 若这是手工补记,请在注释里写明',
    ).toEqual([]);
  });

  it('ADJUDICATED_ABSENT 没有过期条目', () => {
    const live = new Set(unrecorded.map(({ fr, dp }) => cellKey(fr, dp)));
    const stale = Object.keys(ADJUDICATED_ABSENT).filter((k) => !live.has(k));
    expect(
      stale,
      '这些格子已经不再出现(或被记入矩阵),条目该删:\n' + stale.join('\n'),
    ).toEqual([]);
  });

  it('每个 ADJUDICATED_ABSENT 条目都写了理由', () => {
    const thin = Object.entries(ADJUDICATED_ABSENT).filter(([, why]) => why.trim().length < 10);
    expect(thin.map(([k]) => k)).toEqual([]);
  });
});
