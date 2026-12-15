import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { composeOverview } from '../src/overview.ts';
import { parseFinanceIndicatorsAllTables } from '../src/f10.ts';
import type { DailyBar } from '../src/store.ts';

const fixtureRaw: DailyBar[] = JSON.parse(
  fs.readFileSync('test/fixtures/600036_daily.json', 'utf8'),
).raw as DailyBar[];
// fixture 日期为 YYYYMMDD（Python 导出），overview 契约 YYYY-MM-DD
const fixture = {
  raw: fixtureRaw.map((b) => ({ ...b, date: b.date.replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3') })),
};
const f10Text = fs.readFileSync('test/fixtures/f10_tdx.txt', 'utf8');
const f10 = parseFinanceIndicatorsAllTables(f10Text);

const SNAPSHOT = { price: 38.8, high: 39.1, low: 38.48, open: 38.9 };

describe('composeOverview (22 列,对齐 Python compose_overview)', () => {
  it('price from snapshot; change_percent from prev close', () => {
    const row = composeOverview({
      ticker: '600036', name: '招商银行',
      snapshot: SNAPSHOT, capital: null,
      f10, bars: fixture.raw, today: '2026-08-09',
    });
    expect(row.latest_price).toBe(38.8);
    // 手算字面量:夹具末两根 2026-08-07 收 38.80 / 2026-08-06 收 38.97
    // 涨跌额 38.80-38.97 = -0.17;涨跌幅 -0.17/38.97×100 = -0.436233%
    expect(row.prev_close).toBe(38.97);
    expect(row.change_percent).toBeCloseTo(-0.436233, 6);
    expect(row.change_amount).toBeCloseTo(-0.17, 6);
    expect(row.high).toBe(39.1);
    expect(row.low).toBe(38.48);
  });

  it('non-trading-day: volume/amount NaN (末根 bar 非当日)', () => {
    const row = composeOverview({
      ticker: '600036', name: '招商银行',
      snapshot: SNAPSHOT, capital: null,
      f10, bars: fixture.raw, today: '2026-08-09', // 周六,末根 08-07
    });
    expect(Number.isNaN(row.volume)).toBe(true);
    expect(Number.isNaN(row.amount)).toBe(true);
  });

  it('trading-day: volume/amount from last bar', () => {
    const row = composeOverview({
      ticker: '600036', name: '招商银行',
      snapshot: SNAPSHOT, capital: null,
      f10, bars: fixture.raw, today: '2026-08-07',
    });
    expect(row.volume).toBe(779647);
    expect(row.amount).toBe(3022675712);
  });

  it('pe/pb derived from F10 latest period values', () => {
    const row = composeOverview({
      ticker: '600036', name: '招商银行',
      snapshot: SNAPSHOT, capital: null,
      f10, bars: fixture.raw, today: '2026-08-09',
    });
    // 手算字面量:F10 最新期 EPS 1.49 元 / 每股净资产 44.90 元
    // PE = 38.80/1.49 = 26.04026846…;PB = 38.80/44.90 = 0.86414254…
    expect(row.pe_dynamic).toBeCloseTo(26.04026846, 6);
    expect(row.pb).toBeCloseTo(0.86414254, 6);
    // 2026-11-19 评审遗留：cn 概览槽原本没有 eps 键 → DataScreen「每股收益」
    // 对沪深恒显示 N/A。同一个 F10 值既是 pe_dynamic 的分母，也是概览的 eps。
    expect(row.eps).toBe(1.49);
  });

  it('52 周高低：today 前 365 天窗口的日K 极值（不靠新数据源）', () => {
    const row = composeOverview({
      ticker: '600036', name: '招商银行',
      snapshot: SNAPSHOT, capital: null,
      f10, bars: fixture.raw, today: '2026-08-09',
    });
    // 手算字面量:2025-08-09..2026-08-07 窗口内最高 44.63 / 最低 35.28
    // (全历史最高 58.92 → 窗口确实被裁过，不是全历史极值)
    expect(row.week_52_high).toBe(44.63);
    expect(row.week_52_low).toBe(35.28);
  });

  it('52 周窗口为空（超长停牌）→ 退回末 250 根，不给 NaN', () => {
    const row = composeOverview({
      ticker: '600036', name: '招商银行',
      snapshot: SNAPSHOT, capital: null,
      f10, bars: fixture.raw, today: '2200-01-01', // 全部 bar 都在 365 天窗口外
    });
    // 手算字面量:末 250 根最高 45.73 / 最低 35.28(与 365 天窗口的 44.63 不同)
    expect(row.week_52_high).toBe(45.73);
    expect(row.week_52_low).toBe(35.28);
  });

  it('pytdx-absent fields are NaN; capital absent → market_cap/turnover NaN', () => {
    const row = composeOverview({
      ticker: '600036', name: '招商银行',
      snapshot: SNAPSHOT, capital: null,
      f10, bars: fixture.raw, today: '2026-08-09',
    });
    for (const k of ['volume_ratio', 'momentum', 'change_percent_5min', 'market_cap', 'circulating_market_cap', 'turnover_rate'] as const) {
      expect(Number.isNaN(row[k]), `${k} 应为 NaN`).toBe(true);
    }
  });

  it('capital present → market_cap/turnover computed', () => {
    const row = composeOverview({
      ticker: '600036', name: '招商银行',
      snapshot: SNAPSHOT, capital: { zongguben: 1e10, liutongguben: 2e10 },
      f10, bars: fixture.raw, today: '2026-08-07',
    });
    // 手算字面量:38.80 × 1e10 = 388000000000;38.80 × 2e10 = 776000000000
    // 换手率:末根量 779647 手 × 100 股 ÷ 2e10 股 × 100% = 0.3898235%
    expect(row.market_cap).toBeCloseTo(388_000_000_000, 0);
    expect(row.circulating_market_cap).toBeCloseTo(776_000_000_000, 0);
    expect(row.turnover_rate).toBeCloseTo(0.3898235, 6);
  });

  it('price fallback to last daily close when snapshot absent', () => {
    const row = composeOverview({
      ticker: '600036', name: '招商银行',
      snapshot: null, capital: null,
      f10, bars: fixture.raw, today: '2026-08-09',
    });
    expect(row.latest_price).toBe(38.8);
  });

  it('60d / YTD change windows', () => {
    const row = composeOverview({
      ticker: '600036', name: '招商银行',
      snapshot: SNAPSHOT, capital: null,
      f10, bars: fixture.raw, today: '2026-08-09',
    });
    // 手算字面量:60 交易日前(2026-05-14)收 37.81 → (38.80-37.81)/37.81×100 = 2.618355%
    // YTD 基准 2025-12-31 收 42.10 → (38.80-42.10)/42.10×100 = -7.838480%
    expect(row.change_percent_60d).toBeCloseTo(2.61835493, 6);
    expect(row.change_percent_ytd).toBeCloseTo(-7.83847981, 6);
  });

  it('25 fields（22 列对搬 + eps/52周高低 三键补齐）, string ticker/name', () => {
    const row = composeOverview({
      ticker: '600036', name: '招商银行',
      snapshot: SNAPSHOT, capital: null,
      f10, bars: fixture.raw, today: '2026-08-09',
    });
    expect(Object.keys(row)).toHaveLength(25);
    expect(Object.keys(row)).toEqual(expect.arrayContaining(['eps', 'week_52_high', 'week_52_low']));
    expect(row.ticker).toBe('600036');
    expect(row.name).toBe('招商银行');
  });
});

describe('composeOverview(CR-25:当日 bar 量未知)', () => {
  const lastDate = fixture.raw[fixture.raw.length - 1].date;
  const barsUnknownVolume: DailyBar[] = fixture.raw.map((b, i) => (
    i === fixture.raw.length - 1 ? { ...b, volume: null } : b
  ));

  it('末根 volume null → volume/turnover_rate 均 NaN(不伪造 0.00%)', () => {
    const row = composeOverview({
      ticker: '600036', name: '招商银行',
      snapshot: SNAPSHOT, capital: { zongguben: 1e10, liutongguben: 2e10 },
      f10, bars: barsUnknownVolume, today: lastDate,
    });
    expect(Number.isNaN(row.volume)).toBe(true);
    expect(Number.isNaN(row.turnover_rate)).toBe(true);
    // 价格与涨跌幅不受量未知影响
    expect(row.latest_price).toBe(38.8);
  });
});

describe('composeOverview(空 bars + 空 today:UI 不读时钟的前置条件)', () => {
  // 2026-11-27 公理化分析 FR9×DP8:DataScreen 不再读 marketToday,空 bars 时 today
  // 传空串。week52Range 旧实现用 `new Date(`${today}T00:00:00Z`)` 算 cutoff，空串
  // 是 Invalid Date → toISOString() 抛 RangeError。这里钉住两条:①不抛；
  // ②产出就是“无数据”形态的 NaN(而不是任何看似真实的值)。
  it('空 bars + today="" → 不抛错，52 周/涨跌幅/YTD 全 NaN', () => {
    const row = composeOverview({
      ticker: '600036', name: '招商银行',
      snapshot: SNAPSHOT, capital: { zongguben: 1e10, liutongguben: 2e10 },
      f10, bars: [], today: '',
    });
    expect(row.ticker).toBe('600036');
    expect(Number.isNaN(row.week_52_high)).toBe(true);
    expect(Number.isNaN(row.week_52_low)).toBe(true);
    expect(Number.isNaN(row.change_percent as number)).toBe(true);
    expect(Number.isNaN(row.change_percent_ytd as number)).toBe(true);
  });

  it('有 bars 时 today 取末根日期(与空串无关),52 周窗口不受时钟影响', () => {
    const lastDate = fixture.raw[fixture.raw.length - 1].date;
    const withToday = composeOverview({
      ticker: '600036', name: '招商银行', snapshot: SNAPSHOT, capital: null, f10, bars: fixture.raw, today: lastDate,
    });
    // 同样的输入，today 换成别的过去日期 → 52 周窗口移动，但末根日期口径是 UI 用的那个
    expect(Number.isFinite(withToday.week_52_high)).toBe(true);
    expect(withToday.latest_price).toBe(38.8);
  });
});
