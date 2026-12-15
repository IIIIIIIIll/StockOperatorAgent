// 换手率链路单测:股本结构解析(parseCapitalStructure)+ 上下文渲染
// (formatStockOutput 60 日行 Turnover Rate / trendIndicatorsText 换手率)。
import { describe, expect, it } from 'vitest';
import { parseCapitalStructure } from '../src/f10.ts';
import { formatStockOutput, trendIndicatorsText, turnoverPct } from '../src/pipeline.ts';
import { computeAll } from '../src/indicators.ts';
import { computeDailyNumbers, indicatorInputOf, indicatorSharesOf } from '../src/stockNumbers.ts';

type Cap = { zongguben: number; liutongguben: number } | null;
type Mkt = 'cn' | 'hk' | 'us';
/** 60 日行的两个百分比由 computeDailyNumbers 单源算好,渲染函数只拼字符串。 */
const dailyOf = (b: typeof BARS, capital: Cap = null, market: Mkt = 'cn') => computeDailyNumbers(b, capital, market);
/** 技术指标行同理:shares 口径单源在 indicatorSharesOf。 */
const indOf = (b: typeof BARS, capital: Cap = null, market: Mkt = 'cn') =>
  computeAll(indicatorInputOf(b), indicatorSharesOf(capital, market));

/** 构造 F10「股本结构」节文本(通达信 │ 格式,单位万股)。 */
function capitalText(opts: { zongguben?: string; liutongguben?: string; shiji?: string }): string {
  const rows = [
    `│日期/(万股)   │    2026-06-30│    2026-03-31│`,
    `│总股本        │    ${opts.zongguben ?? '1444219.97'}│    1444219.97│`,
    `│流通A股       │    ${opts.liutongguben ?? '1444219.97'}│    1444219.97│`,
    `│实际流通A股   │    ${opts.shiji ?? '1444219.97'}│    1444219.97│`,
  ];
  return `股本结构☆ ◇002027 分众传媒◇ 通达信沪深京F10\n★本栏包括【1.股本结构】【2.股本变化】【3.限售解禁】【4.股票回购】\n【1.股本结构】\n${rows.join('\n')}`;
}

describe('parseCapitalStructure(F10 股本结构节)', () => {
  it('总/流通股本 ×10⁴(万股→股),取最新期', () => {
    const r = parseCapitalStructure(capitalText({}));
    expect(r?.zongguben).toBeCloseTo(1.44421997e10, 0); // 144.42 亿股
    expect(r?.liutongguben).toBeCloseTo(1.44421997e10, 0);
  });

  it('流通A股缺失 → 实际流通A股回退', () => {
    const r = parseCapitalStructure(capitalText({ liutongguben: '---' }));
    expect(r?.liutongguben).toBeCloseTo(1.44421997e10, 0);
  });

  it('最新期缺值 → 回退上一期股本(股本变动不频繁)', () => {
    const r = parseCapitalStructure(capitalText({ zongguben: '---' }));
    expect(r?.zongguben).toBeCloseTo(1.44421997e10, 0);
  });

  it('无股本节/空文本 → null', () => {
    expect(parseCapitalStructure('财务分析☆ 无股本结构')).toBeNull();
    expect(parseCapitalStructure(null)).toBeNull();
    expect(parseCapitalStructure('')).toBeNull();
  });
});

const CAPITAL = { zongguben: 1.44421997e10, liutongguben: 1.44421997e10 };
const BARS = [{ date: '2026-08-10', open: 5.13, close: 5.29, high: 5.3, low: 5.11, volume: 1_623_433 }];
const OVERVIEW = {
  latest_price: 5.29, pe_dynamic: 26, pb: 1, momentum: NaN,
  change_percent_60d: 0, change_percent_ytd: 0,
} as Record<string, number | string>;

describe('换手率渲染(pipeline)', () => {
  it('formatStockOutput:有股本 → 60 日行 Turnover Rate 真值(量×10⁴/股本)', () => {
    const out = formatStockOutput('002027', '分众传媒', OVERVIEW, dailyOf(BARS, CAPITAL), []);
    // 1623433×10000/1.44421997e10 = 1.124%
    expect(out).toContain('Turnover Rate: 1.12%');
  });

  it('formatStockOutput:无股本 → N/A(不崩)', () => {
    const out = formatStockOutput('002027', '分众传媒', OVERVIEW, dailyOf(BARS, null), []);
    expect(out).toContain('Turnover Rate: N/A%');
  });

  it('trendIndicatorsText:传流通股本 → 换手率真值(vendor 语义:量手/万股 = %)', () => {
    const t = trendIndicatorsText(indOf(BARS, CAPITAL), '002027', BARS[0].date);
    // 1623433 / 1444219.97(万股) = 1.1241%
    expect(t).toContain('换手率: 1.124');
  });

  it('trendIndicatorsText:不传股本 → 换手率 N/A', () => {
    const t = trendIndicatorsText(indOf(BARS, null), '002027', BARS[0].date);
    expect(t).toContain('换手率: N/A');
  });
});

describe('turnoverPct(CR-25:量未知 ≠ 零成交)', () => {
  const CAP = { liutongguben: 1e10 };
  const base = { date: '2026-08-21', open: 10, high: 11, low: 9, close: 10.5 };

  it('volume null(数据源未提供)→ NaN,不伪造 0%(cn/hk/us 三市场一致)', () => {
    const bar = { ...base, volume: null };
    expect(Number.isNaN(turnoverPct(bar, CAP, 'cn'))).toBe(true);
    expect(Number.isNaN(turnoverPct(bar, CAP, 'us'))).toBe(true);
    expect(Number.isNaN(turnoverPct(bar, CAP, 'hk'))).toBe(true);
  });

  it('volume 0(真·零成交)→ 0%', () => {
    expect(turnoverPct({ ...base, volume: 0 }, CAP, 'cn')).toBe(0);
  });

  it('volume 正常 → cn 量(手)×10⁴/股本,us 量(股)/股本×100', () => {
    // 手算字面量:cn 1000 手 × 10⁴ / 1e10 股 = 0.001%;us 1000 股 / 1e10 股 × 100 = 0.00001%
    expect(turnoverPct({ ...base, volume: 1000 }, CAP, 'cn')).toBeCloseTo(0.001, 10);
    expect(turnoverPct({ ...base, volume: 1000 }, CAP, 'us')).toBeCloseTo(0.00001, 10);
  });

  it('缺股本 → NaN(既有语义不变)', () => {
    expect(Number.isNaN(turnoverPct({ ...base, volume: 1000 }, null, 'cn'))).toBe(true);
  });
});
