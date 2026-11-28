// 降级文本单源(2026-11-27 分析 §9.1b)。
//
// 这里锁的是**措辞**本身,不是调用点:`unadjustedWarning` 的一句警句同时服务
// 提示词块 1(src/pipeline.ts)与 DataScreen 顶部横幅 —— 两面同文是「同一份数据
// 只有一个事实」的前提。改字必须同时有意改本文件的期望值,不会静默漂移成
// 两句话(那时同一序列又会在两个渲染面上表述不一致)。
import { describe, expect, it } from 'vitest';
import { staleOverviewText, unadjustedWarning } from '../src/degradation.ts';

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

// 概览陈旧槽(§8 登记项 2):字段级合并保留了旧值 —— 值还在,但不是当日的。
// 这一句同样服务两个渲染面(提示词块 1 / DataScreen 横幅),所以措辞在此锁定。
describe('staleOverviewText · 概览陈旧槽警句', () => {
  it('按日期分组、槽名排序,一句话说清哪个槽是哪天的值', () => {
    expect(staleOverviewText({ volume: '2026-08-21', latest_price: '2026-08-21' }))
      .toBe('⚠ 概览降级：latest_price/volume 沿用 2026-08-21（本次采集未提供，非当日值）');
  });

  it('不同来源日分开说(多次合并会留下不同日期)', () => {
    const text = staleOverviewText({ volume: '2026-08-21', pe_dynamic: '2026-08-25' });
    expect(text).toContain('pe_dynamic 沿用 2026-08-25');
    expect(text).toContain('volume 沿用 2026-08-21');
    expect(text.indexOf('2026-08-21')).toBeLessThan(text.indexOf('2026-08-25'));
  });

  it('空表 → 空串(调用方不必判空;无陈旧不产生任何输出)', () => {
    expect(staleOverviewText({})).toBe('');
  });
});
