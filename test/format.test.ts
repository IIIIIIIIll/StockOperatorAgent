// 日期展示归一化单测:TDX 采集 YYYYMMDD ↔ 展示/图表 YYYY-MM-DD,两种格式幂等。
import { describe, expect, it } from 'vitest';
import { fmtDate, fmtNumber } from '../src/format.ts';

describe('fmtDate', () => {
  it('TDX 采集格式 YYYYMMDD → YYYY-MM-DD(修复 K 线图空数据根因)', () => {
    expect(fmtDate('20040804')).toBe('2004-08-04');
    expect(fmtDate('20260810')).toBe('2026-08-10');
  });

  it('已带横线格式幂等(demo 数据)', () => {
    expect(fmtDate('2026-08-07')).toBe('2026-08-07');
  });

  it('其他字符串原样返回(不误伤)', () => {
    expect(fmtDate('')).toBe('');
    expect(fmtDate('202608')).toBe('202608');
    expect(fmtDate('abc')).toBe('abc');
  });
});

// 2026-11-27 公理化分析 FR9×DP4:fmtNumber 从 pipeline(组装模块)下沉到本机叶模块,
// 展示层与提示词共用同一份格式化,不再各写一份("同一数据不得两个系统范围")。
//
describe('fmtNumber', () => {
  it('有限数值 → 定小数文本', () => {
    expect(fmtNumber(38.8, 2)).toBe('38.80');
    expect(fmtNumber(0, 2)).toBe('0.00');
    expect(fmtNumber(-1.005, 2)).toBe('-1.00');
  });

  it('NaN / null / undefined → N/A(不伪造 0)', () => {
    expect(fmtNumber(NaN, 2)).toBe('N/A');
    expect(fmtNumber(null, 2)).toBe('N/A');
    expect(fmtNumber(undefined, 2)).toBe('N/A');
  });

  it('±Infinity → N/A(非有限值不是可展示数字)', () => {
    // 旧 pipeline 实现用 Number.isNaN → Infinity.toFixed(2) 输出 "Infinity";
    // 而 composeYahooProfile 的私有副本用 isFinite → "N/A"。两份口径现已统一为
    // 严格口径:涨跌幅遇到除零(prev close 为 0)时输出 N/A 而不是 "Infinity"。
    expect(fmtNumber(Infinity, 2)).toBe('N/A');
    expect(fmtNumber(-Infinity, 0)).toBe('N/A');
  });
});
