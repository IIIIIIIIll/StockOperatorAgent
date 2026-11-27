// 角色数据单源(roleSpecs.ts,§9.5 解耦)与图装配表(committee.ts ROLES)的一致性。
//
// 拆分点:数据(节点名/state 键/tab/提示词标签)在 roleSpecs.ts 零 import 模块,
// enabled 谓词与 factory 留在 committee.ts —— 因为 committee.ts 反向 import
// 角色类,agents.ts 若直接 import committee.ts 会成环。拆分后两份表必须逐条对齐,
// 否则会「图里跑着一个没人拼提示词的专家」或「提示词里拼一个不存在的节点」。
import { describe, expect, it } from 'vitest';
import { ROLE_SPECS, promptRoleSpecs } from '../src/roleSpecs.ts';
import { ROLES } from '../src/committee.ts';

describe('roleSpecs.ts ⇄ committee.ts ROLES 一致性', () => {
  it('逐条对齐(顺序/nodeName/stateKey 全等),且都带 factory 与 enabled', () => {
    expect(ROLES.map((r) => r.nodeName)).toEqual(ROLE_SPECS.map((s) => s.nodeName));
    ROLES.forEach((role, i) => {
      expect(role.stateKey).toBe(ROLE_SPECS[i].stateKey);
      expect(typeof role.enabled).toBe('function');
      expect(typeof role.factory).toBe('function');
    });
  });

  it('stateKey 唯一(事件流按 stateKey 反查 roleKey,重键会串台)', () => {
    const keys = ROLE_SPECS.map((s) => s.stateKey);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('promptRoleSpecs() = ROLE_SPECS 顺序,三个无条件段 + 一个条件段(信息面)', () => {
    const prompt = promptRoleSpecs();
    expect(prompt.map((s) => s.stateKey)).toEqual([
      'fundamental_analysis',
      'trend_analysis',
      'technical_indicator_analysis',
      'information_analysis',
    ]);
    // 过滤不得改变 ROLE_SPECS 内的相对顺序(提示词字节顺序 = 表顺序)
    expect(prompt.map((s) => s.promptLabel)).toEqual(
      ROLE_SPECS.filter((s) => s.promptLabel !== undefined).map((s) => s.promptLabel),
    );
    expect(prompt.filter((s) => s.omitPromptIfEmpty === true)).toHaveLength(1);
    expect(prompt.filter((s) => s.omitPromptIfEmpty !== true)).toHaveLength(3);
  });

  it('提示词标签唯一且非空(重复标签会让两段报告在提示词里无法区分)', () => {
    const labels = promptRoleSpecs().map((s) => s.promptLabel);
    expect(labels.every((l) => l.trim().length > 0)).toBe(true);
    expect(new Set(labels).size).toBe(labels.length);
  });
});
