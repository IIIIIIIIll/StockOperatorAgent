// 降级文本单源(2026-11-27 分析 §9.1b)。
//
// 这里锁的是**措辞**本身,不是调用点:`unadjustedWarning` 的一句警句同时服务
// 提示词块 1(src/pipeline.ts)与 DataScreen 顶部横幅 —— 两面同文是「同一份数据
// 只有一个事实」的前提。改字必须同时有意改本文件的期望值,不会静默漂移成
// 两句话(那时同一序列又会在两个渲染面上表述不一致)。
import { describe, expect, it } from 'vitest';
import { unadjustedWarning } from '../src/degradation.ts';

describe('unadjustedWarning · 前复权降级警句', () => {
  it('给原因 → 完整警句(⚠ 前缀 + 原因原文)', () => {
    expect(unadjustedWarning('全序列缺 adjclose(2 根)'))
      .toBe('⚠ 复权失败：以下涨跌幅含除权/拆股缺口（全序列缺 adjclose(2 根)）');
  });

  it('原因原样嵌入:采集链写入的是自由文本(含分号/括号/日期),不转义不截断', () => {
    const reason = 'adjclose 全 null;末根因子 ≤ 0 (2026-11-20)';
    expect(unadjustedWarning(reason)).toContain(reason);
  });

  it('同原因两次调用逐字节相等(纯函数,无时间/环境依赖)', () => {
    expect(unadjustedWarning('x')).toBe(unadjustedWarning('x'));
  });
});
