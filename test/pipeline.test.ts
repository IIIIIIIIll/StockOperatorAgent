import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { Store, type DailyBar } from '../src/store.ts';
import { MCP_NO_KEY_TEXT } from '../src/mcp.ts';
import {
  buildStockInformation as buildWithInputs,
  fallbackMarketIntel,
  financialIndicatorsText,
  fmtNumber,
  formatStockOutput,
  macdVhState,
  momentumZone,
  trendIndicatorsText,
  turnoverPct,
  yahooFinancialIndicatorsText,
  type PipelineDeps,
} from '../src/pipeline.ts';
import { readStockInputs } from '../src/storeInputs.ts';
import { computeAll } from '../src/indicators.ts';
import { parseIndicatorSection } from '../src/f10.ts';
import { computeDailyNumbers, indicatorInputOf, indicatorSharesOf } from '../src/stockNumbers.ts';

type Cap = { zongguben: number; liutongguben: number } | null;
type Mkt = 'cn' | 'hk' | 'us';
/** 渲染函数接受「已算好的数字」(§9.5 单一出口);测试同样走那条线。 */
const dailyOf = (b: DailyBar[], capital: Cap = null, market: Mkt = 'cn') => computeDailyNumbers(b, capital, market);
const indOf = (b: DailyBar[], capital: Cap = null, market: Mkt = 'cn') =>
  computeAll(indicatorInputOf(b), indicatorSharesOf(capital, market));

const fixtureRaw = JSON.parse(fs.readFileSync('test/fixtures/600036_daily.json', 'utf8')).raw as DailyBar[];
const bars = fixtureRaw.map((b) => ({ ...b, date: b.date.replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3') }));
const f10Text = fs.readFileSync('test/fixtures/f10_tdx.txt', 'utf8');

function makeStore(): Store {
  const store = new Store();
  store.putStock({ ticker: '600036', name: '招商银行', overview: null, overviewLastUpdate: null, lastDataUpdate: null });
  store.addDatas('600036', bars);
  store.addPerformanceReports('600036', [
    { report_date: '20260331', fields: { eps: 1.49, net_profit: 15200000000, net_profit_YoY_rate: 8.5, net_profit_QoQ_rate: -2.1, net_worth_per_share: 44.9, net_worth_return_rate: 3.4, cash_flow_per_share: 5.1, sales_gross_margin: 45.2 } },
    { report_date: '20260630', fields: { eps: 2.9, net_profit: 31000000000, net_profit_YoY_rate: 9.8, net_profit_QoQ_rate: 6.2, net_worth_per_share: 46.1, net_worth_return_rate: 6.3, cash_flow_per_share: -2.3, sales_gross_margin: 44.8 } },
  ]);
  return store;
}

const SNAPSHOT = { price: 38.8, high: 39.1, low: 38.48, open: 38.9 };

/** 测试侧的旧形状入口(2026-11-28,FR4×DP7):生产侧 `buildStockInformation`
 *  不再收 store —— 输入由 `readStockInputs` 读好再传(见 src/stockInputs.ts)。
 *  用例想表达的仍是「给定这个 store,文本长什么样」,所以在这里适配一次,
 *  而不把 23 个用例各自改成手拼输入对象。 */
const buildStockInformation = (
  ticker: string,
  d: Omit<PipelineDeps, 'inputs'> & { store: Store },
): string => buildWithInputs(ticker, { ...d, inputs: readStockInputs(d.store, ticker) });

describe('fmtNumber (对齐 Python fmt_number)', () => {
  it('NaN/None → N/A; 数值保留小数位', () => {
    expect(fmtNumber(NaN, 2)).toBe('N/A');
    expect(fmtNumber(null, 2)).toBe('N/A');
    expect(fmtNumber(undefined, 2)).toBe('N/A');
    expect(fmtNumber(38.8, 2)).toBe('38.80');
    expect(fmtNumber(0.1234, 3)).toBe('0.123');
  });
});

describe('macdVhState / momentumZone (对齐 extra_indicators)', () => {
  it('四色柱态', () => {
    expect(macdVhState(1, 0.5)).toBe('正扩张');
    expect(macdVhState(1, 2)).toBe('正衰减');
    expect(macdVhState(-1, -0.5)).toBe('负扩张');
    expect(macdVhState(-1, -2)).toBe('负衰减');
    expect(macdVhState(NaN, 1)).toBe('N/A');
    expect(macdVhState(1, null)).toBe('N/A');
  });
  it('5 区动量', () => {
    expect(momentumZone(200)).toBe('超买');
    expect(momentumZone(100)).toBe('强势');
    expect(momentumZone(0)).toBe('震荡');
    expect(momentumZone(-100)).toBe('弱势');
    expect(momentumZone(-200)).toBe('超卖');
    expect(momentumZone(NaN)).toBe('N/A');
  });
});

describe('formatStockOutput (StockOutputFormatter 移植)', () => {
  it('overview 首块字段与格式', () => {
    const text = formatStockOutput('600036', '招商银行', { latest_price: 38.8, pe_dynamic: 13.2, pb: 0.84, momentum: NaN }, dailyOf(bars), []);
    expect(text.startsWith('\n-----------\nStock: 招商银行 (600036)\n')).toBe(true);
    expect(text).toContain('Latest price: 38.80\n');
    expect(text).toContain('Dynamic PE: 13.20\n');
    expect(text).toContain('Momentum: N/A%\n');
    expect(text).toContain('Last 60 days prices:\n');
    expect(text).toContain('  Date: 2026-08-07, Open:38.90, Close: 38.80');
    expect(text).toContain('Change Percent: ');
  });

  it('业绩 20 行形状(字段名/百分号)', () => {
    const store = makeStore();
    const reports = store.getPerformanceReports('600036').map((r) => ({ report_date: r.report_date, fields: r.fields as Record<string, unknown> }));
    const text = formatStockOutput('600036', '招商银行', { latest_price: 38.8, pe_dynamic: NaN, pb: NaN, momentum: NaN }, dailyOf(bars), reports);
    expect(text).toContain('  Report Date: 20260630, EPS: 2.90, Net Profit: 31000000000.00');
    expect(text).toContain('Net Profit YoY percent 9.80');
    expect(text).toContain('Cash flow per share -2.30');
  });
});

describe('trendIndicatorsText (get_trend_indicators 移植)', () => {
  it('块头/末根值/MACD-VH/乖离率文本', () => {
    const text = trendIndicatorsText(indOf(bars), '600036', bars[bars.length - 1].date);
    expect(text.startsWith(`【技术指标（${bars[bars.length - 1].date} 收盘）】`)).toBe(true);
    expect(text).toContain('MA5/10/20/60: MA5=');
    expect(text).toContain('MACD: DIF=');
    expect(text).toContain('MACD-VH: MACD_V=');
    expect(text).toMatch(/柱态=(正扩张|正衰减|负扩张|负衰减|N\/A)/);
    expect(text).toMatch(/动量区=(超买|强势|震荡|弱势|超卖|N\/A)/);
    expect(text).toContain('刘晨明乖离率(20日EMA): ');
    expect(text).toContain('%');
  });
});

describe('financialIndicatorsText (get_financial_indicators 移植)', () => {
  it('最新期盈利能力 + 百分号', () => {
    const text = financialIndicatorsText(parseIndicatorSection(f10Text, '【盈利能力指标】'), '600036');
    expect(text.startsWith('【盈利能力指标（')).toBe(true);
    expect(text).toContain('%');
    expect(text.split('\n')[0]).toMatch(/20\d\d-\d\d-\d\d/);
  });
  it('无 raw → 占位不 raise', () => {
    expect(financialIndicatorsText([], '600036')).toBe('（无 600036 的盈利能力指标，跳过）');
  });
});

describe('buildStockInformation (五段唯一组装点)', () => {
  it('块序:个股信息 → 技术指标 → 盈利能力 → 市场情报占位;亿信段缺省不出现', () => {
    const store = makeStore();
    const text = buildStockInformation('600036', {
      store, f10Text, snapshot: SNAPSHOT, today: '2026-08-09',
    });
    const idxInfo = text.indexOf('-----------\nStock: 招商银行');
    const idxTrend = text.indexOf('【技术指标（');
    const idxFin = text.indexOf('【盈利能力指标（');
    const idxMkt = text.indexOf('（未配置 TDX_API_KEY，跳过实时市场情报）');
    expect(idxInfo).toBeGreaterThanOrEqual(0);
    expect(idxTrend).toBeGreaterThan(idxInfo);
    expect(idxFin).toBeGreaterThan(idxTrend);
    expect(idxMkt).toBeGreaterThan(idxFin);
    expect(text.includes('亿信')).toBe(false);
  });

  it('mcp 注入替换占位;billions 注入追加第 5 段', () => {
    const store = makeStore();
    const text = buildStockInformation('600036', {
      store, f10Text, snapshot: SNAPSHOT, today: '2026-08-09',
      mcp: () => '概念板块: 银行;资金流向: 净流入 5 亿',
      billions: () => '（亿信金融数据库查询失败，跳过600036的财务问数）',
    });
    expect(text).toContain('概念板块: 银行');
    expect(text).toContain('（亿信金融数据库查询失败，跳过600036的财务问数）');
    expect(text).not.toContain('未配置 TDX_API_KEY');
  });

  it('空 store → 各段占位不 raise', () => {
    const store = new Store();
    store.putStock({ ticker: '600036', name: '招商银行', overview: null, overviewLastUpdate: null, lastDataUpdate: null });
    const text = buildStockInformation('600036', { store, today: '2026-08-09' });
    expect(text).toContain('（无 600036 的行情数据，跳过技术指标）');
    expect(text).toContain('（无 600036 的盈利能力指标，跳过）');
    expect(text).toContain(fallbackMarketIntel());
  });

  // 2026-11-28(重构 ranking §5 第 1 步):两处文案必须逐字一致 —— 但这是**约定**,
  // 不是依赖。pipeline 不再 import mcp 的常量,所以 `FR4×DP6` 那格不成立;
  // 这条断言改成“漂移探测器”:谁先改文案谁先红。
  it('两处占位文案逐字一致(约定,非依赖)', () => {
    expect(fallbackMarketIntel()).toBe(MCP_NO_KEY_TEXT);
  });
});

describe('market 分支（S4:turnoverPct/formatStockOutput/trendIndicatorsText/buildStockInformation）', () => {
  const bar: DailyBar = { date: '2026-08-04', open: 10, close: 10.2, high: 10.6, low: 10.1, volume: 1_000_000 };
  const capital = { zongguben: 1.1e9, liutongguben: 1e9 };

  it('turnoverPct:cn 量×10⁴/股本不变;hk/us 量/股本×100', () => {
    // 手算字面量:cn 1,000,000 手 × 10⁴ / 1e9 股 = 10%;hk/us 1,000,000 股 / 1e9 股 × 100 = 0.1%
    expect(turnoverPct(bar, capital)).toBeCloseTo(10, 6);
    expect(turnoverPct(bar, capital, 'hk')).toBeCloseTo(0.1, 6);
    expect(turnoverPct(bar, capital, 'us')).toBeCloseTo(0.1, 6);
    expect(Number.isNaN(turnoverPct(bar, null, 'hk'))).toBe(true);
  });

  it('formatStockOutput hk:市场标签/币种行 + 量(股);cn 无市场行且逐字节不变', () => {
    const hk = formatStockOutput('0700.HK', '腾讯控股', { latest_price: 380, pe_dynamic: 20, pb: 4, momentum: 5 }, dailyOf([bar], capital, 'hk'), [], 'hk');
    expect(hk).toContain('Stock: 腾讯控股 (0700.HK)\n');
    expect(hk).toContain('Market: 港股, Currency: HKD\n');
    expect(hk).toContain('Volume: 1000000.00shares');
    expect(hk).toContain('Turnover Rate: 0.10%');
    expect(hk).not.toContain('lots');
    const us = formatStockOutput('AAPL', 'Apple', { latest_price: 230, pe_dynamic: 30, pb: 40, momentum: 3 }, dailyOf([bar], capital, 'us'), [], 'us');
    expect(us).toContain('Market: 美股, Currency: USD\n');
    const cn = formatStockOutput('600036', '招商银行', { latest_price: 38.8, pe_dynamic: 13.2, pb: 0.84, momentum: NaN }, dailyOf([bar], capital), []);
    expect(cn).toContain('Volume: 1000000.00lots');
    expect(cn).not.toContain('Market: ');
    expect(cn).not.toContain('shares');
  });

  it('trendIndicatorsText hk/us:量(股)×100/股本 = 换手率%;cn 路径不变', () => {
    const hk = trendIndicatorsText(indOf([bar], capital, 'hk'), '0700.HK', bar.date);
    expect(hk).toContain('换手率: 0.100'); // 1000000×100/1e9
    const us = trendIndicatorsText(indOf([bar], capital, 'us'), 'AAPL', bar.date);
    expect(us).toContain('换手率: 0.100');
    const cn = trendIndicatorsText(indOf([bar], capital), '600036', bar.date);
    expect(cn).toContain('换手率: 10.000'); // 1000000×10⁴/1e9
  });

  it('yahooFinancialIndicatorsText:最新期净利/营收/ROE/EPS + 币种单位', () => {
    const reports = [
      { report_date: '20251231', fields: { net_profit: 8e9, total_income: 5e10, net_worth_return_rate: 12.5, eps: 2.4 } },
      { report_date: '20260630', fields: { net_profit: 9.5e9, total_income: 5.5e10, net_worth_return_rate: 13.2, eps: 2.9 } },
    ];
    const text = yahooFinancialIndicatorsText(reports, '0700.HK', 'hk');
    expect(text.startsWith('【盈利能力指标（20260630）】')).toBe(true);
    expect(text).toContain('净利润: 9500000000.00 HKD');
    expect(text).toContain('营业收入: 55000000000.00 HKD');
    expect(text).toContain('净资产收益率(ROE): 13.20%');
    expect(text).toContain('每股收益(EPS): 2.90 HKD');
  });

  it('yahooFinancialIndicatorsText:无报告占位;us 币种 USD;缺失字段 → N/A', () => {
    expect(yahooFinancialIndicatorsText([], 'AAPL', 'us')).toBe('（无 AAPL 的盈利能力指标，跳过）');
    const text = yahooFinancialIndicatorsText([{ report_date: '20260630', fields: { net_profit: 1e10 } }], 'AAPL', 'us');
    expect(text).toContain('净利润: 10000000000.00 USD');
    expect(text).toContain('营业收入: N/A USD');
    expect(text).toContain('净资产收益率(ROE): N/A%');
    expect(text).toContain('每股收益(EPS): N/A USD');
  });

  it('buildStockInformation hk:块 1 市场行 + 块 3 yahoo 摘要 + 块 4 占位;亿信段不变', () => {
    const store = makeStore();
    store.addDatas('0700.HK', [
      { date: '2026-08-06', open: 370, close: 380, high: 382, low: 368, volume: 1_000_000, amount: 3.8e8 },
      { date: '2026-08-07', open: 380, close: 385, high: 387, low: 378, volume: 1_200_000, amount: 4.6e8 },
    ]);
    store.addPerformanceReports('0700.HK', [
      { report_date: '20260630', fields: { net_profit: 9.5e9, total_income: 5.5e10, net_worth_return_rate: 13.2, eps: 2.9 } },
    ]);
    const text = buildStockInformation('0700.HK', {
      store, today: '2026-08-09', market: 'hk',
      capital: { zongguben: 9e9, liutongguben: 8.9e9 },
      billions: () => '亿信段注入',
    });
    expect(text).toContain('Market: 港股, Currency: HKD\n');
    expect(text).toContain('Volume: 1200000.00shares');
    expect(text).not.toContain('lots');
    expect(text).toContain('【盈利能力指标（20260630）】');
    expect(text).toContain('净利润: 9500000000.00 HKD');
    expect(text).toContain('（港股/美股暂无实时市场情报源，跳过）');
    expect(text).not.toContain(fallbackMarketIntel());
    expect(text.match(/【盈利能力指标（/g)).toHaveLength(1); // 仅 yahoo 块,F10 块不出现
    expect(text).toContain('亿信段注入'); // 块 5 亿信不变
  });

  it('hk 块 3:报告行 ROE/EPS 缺 → 回退快照源(overview.eps + financialData.returnOnEquity)', () => {
    // E2E 实测 0700.HK:季度收入表行缺 dilutedEPS、资产负债表期次对不齐
    // → 报告行这两项恒 null;快照源有值,回退后不得再输出纯 N/A
    const store = makeStore();
    store.addDatas('0700.HK', [
      { date: '2026-08-07', open: 380, close: 385, high: 387, low: 378, volume: 1_200_000, amount: 4.6e8 },
    ]);
    store.putStock({
      ticker: '0700.HK',
      name: '腾讯控股',
      overview: { eps: 28.41 },
      overviewLastUpdate: '2026-08-07',
      lastDataUpdate: '2026-08-07',
    });
    store.setMeta('yahoo-profile:0700.HK', JSON.stringify({
      industry: '', sector: '', country: '', website: '', employees: NaN,
      businessSummary: '', nextEarningsDate: '', nextEarningsEstimated: false,
      epsEstimateCurrentQ: NaN, epsEstimateNextY: NaN, targetMeanPrice: NaN,
      targetHighPrice: NaN, targetLowPrice: NaN, recommendationKey: '', recommendationMean: NaN,
      analystCount: NaN, insiderPct: NaN, institutionPct: NaN,
      returnOnEquity: 0.16, profitMargins: 0.3, grossMargins: 0.5,
    }));
    store.addPerformanceReports('0700.HK', [
      {
        report_date: '20260930',
        fields: { net_profit: 6.36e10, total_income: 2.07e11, eps: null, net_worth_return_rate: null },
      },
    ]);
    const text = buildStockInformation('0700.HK', { store, today: '2026-08-09', market: 'hk' });
    expect(text).toContain('净利润: 63600000000.00 HKD');
    expect(text).toContain('净资产收益率(ROE): 16.00%'); // 0.16 × 100
    expect(text).toContain('每股收益(EPS): 28.41 HKD'); // overview.eps
  });

  it('hk 块 3:报告全缺但快照有值 → 「快照」段;两者都缺 → 旧占位', () => {
    const store = makeStore();
    store.putStock({
      ticker: '0700.HK', name: '腾讯控股', overview: { eps: 28.41 },
      overviewLastUpdate: null, lastDataUpdate: null,
    });
    store.setMeta('yahoo-profile:0700.HK', JSON.stringify({ returnOnEquity: 0.16 }));
    const withSnapshot = buildStockInformation('0700.HK', { store, today: '2026-08-09', market: 'hk' });
    expect(withSnapshot).toContain('【盈利能力指标（快照，Yahoo）】');
    expect(withSnapshot).toContain('每股收益(EPS): 28.41 HKD');

    const bare = makeStore();
    const text = buildStockInformation('AAPL', { store: bare, today: '2026-08-09', market: 'us' });
    expect(text).toContain('（无 AAPL 的盈利能力指标，跳过）');
  });

  it('hk/us 块 4:注入 deps.news → 新闻段取代旧占位;缺省仍旧占位(逐字)', () => {
    const store = makeStore();
    store.addDatas('0700.HK', [
      { date: '2026-08-07', open: 380, close: 385, high: 387, low: 378, volume: 1_200_000, amount: 4.6e8 },
    ]);
    const withNews = buildStockInformation('0700.HK', {
      store, today: '2026-08-09', market: 'hk',
      news: () => '【近期新闻（港股 0700.HK · Google News，1 条）】\n- 2026-11-18 腾讯季绩（香港经济日报）',
    });
    expect(withNews).toContain('【近期新闻（港股 0700.HK · Google News，1 条）】');
    expect(withNews).not.toContain('（港股/美股暂无实时市场情报源，跳过）');

    // 未注入(旧调用方/降级) → 旧占位文本逐字保留
    const withoutNews = buildStockInformation('0700.HK', { store, today: '2026-08-09', market: 'hk' });
    expect(withoutNews).toContain('（港股/美股暂无实时市场情报源，跳过）');
  });

  it('hk/us 块 1.5:yahoo-profile: 元数据存在 → 画像段进入上下文;cn 不消费', () => {
    const store = makeStore();
    store.putStock({ ticker: '0700.HK', name: '腾讯控股', overview: {}, overviewLastUpdate: null, lastDataUpdate: null });
    store.setMeta('yahoo-profile:0700.HK', JSON.stringify({
      industry: 'Internet Content & Information', sector: 'Communication Services',
      country: 'China', website: 'https://www.tencent.com', employees: 105_417,
      businessSummary: '腾讯是一家互联网增值服务提供商。', nextEarningsDate: '2026-11-18',
      nextEarningsEstimated: false, epsEstimateCurrentQ: 6.78, epsEstimateNextY: 32.5,
      targetMeanPrice: 641.12, targetHighPrice: 783.97, targetLowPrice: 367.74,
      recommendationKey: 'strong_buy', recommendationMean: 1.39535, analystCount: 41,
      insiderPct: 0.317, institutionPct: 0.25,
    }));
    const text = buildStockInformation('0700.HK', { store, today: '2026-08-09', market: 'hk' });
    expect(text).toContain('【公司画像与分析师预期（Yahoo）】');
    expect(text).toContain('Communication Services / Internet Content & Information');
    expect(text).toContain('641.12 HKD');
    expect(text).toContain('强烈买入');

    // cn 市场不消费画像段(F10 优先,逐字节不变)
    const cn = buildStockInformation('600036', { store, today: '2026-08-09' });
    expect(cn).not.toContain('【公司画像与分析师预期（Yahoo）】');
  });

  it('buildStockInformation cn 缺省:块 3 F10 + 块 4 TDX 占位(回归)', () => {
    const store = makeStore();
    const text = buildStockInformation('600036', { store, f10Text, snapshot: SNAPSHOT, today: '2026-08-09' });
    expect(text).toContain('【盈利能力指标（');
    expect(text).toContain(fallbackMarketIntel());
    expect(text).not.toContain('（港股/美股暂无实时市场情报源，跳过）');
    expect(text).not.toContain('Market: 港股');
    expect(text).not.toContain('shares');
  });

  it('deps.reports 注入优先于 store（hk 块 3 数据源）', () => {
    const store = makeStore(); // 无 0700.HK 报告
    const text = buildStockInformation('0700.HK', {
      store, today: '2026-08-09', market: 'hk',
      reports: [{ report_date: '20260331', fields: { net_profit: 7e9, total_income: 4e10, net_worth_return_rate: 11.1, eps: 2.1 } }],
    });
    expect(text).toContain('净利润: 7000000000.00 HKD');
  });

  it('hk 块 1:Yahoo 概览槽(PE/PB)覆盖重算结果,不再 NaN;槽缺失回退重算', () => {
    const store = makeStore();
    store.addDatas('0700.HK', [
      { date: '2026-08-06', open: 370, close: 380, high: 382, low: 368, volume: 1_000_000, amount: 3.8e8 },
    ]);
    store.putStock({
      ticker: '0700.HK',
      name: '腾讯控股',
      overview: { ticker: '0700.HK', name: '腾讯控股', latest_price: 380, pe_dynamic: 14.8, pb: 3.2 },
      overviewLastUpdate: '2026-08-09',
      lastDataUpdate: '2026-08-09',
    });
    const text = buildStockInformation('0700.HK', { store, today: '2026-08-09', market: 'hk' });
    expect(text).toContain('Dynamic PE: 14.80');
    expect(text).toContain('Pb: 3.20');
    // 槽缺失(未采集/演示场景)→ composeOverview 重算兜底(无 F10 → NaN)
    const text2 = buildStockInformation('0700.HK', { store: makeStore(), today: '2026-08-09', market: 'hk' });
    expect(text2).toContain('Dynamic PE: N/A');
    expect(text2).toContain('Pb: N/A');
  });

  it('块 1 前复权降级警:unadjusted: 非空 → 首行警告;空串/无键 → 无警告(CN 逐字节不变)', () => {
    const store = makeStore();
    store.addDatas('0700.HK', [
      { date: '2026-08-06', open: 370, close: 380, high: 382, low: 368, volume: 1_000_000, amount: 3.8e8 },
    ]);
    store.putStock({
      ticker: '0700.HK',
      name: '腾讯控股',
      overview: { ticker: '0700.HK', name: '腾讯控股', latest_price: 380, pe_dynamic: 14.8, pb: 3.2 },
      overviewLastUpdate: '2026-08-09',
      lastDataUpdate: '2026-08-09',
    });
    store.setMeta('unadjusted:0700.HK', '全序列缺 adjclose(2 根)');
    const text = buildStockInformation('0700.HK', { store, today: '2026-08-09', market: 'hk' });
    expect(text).toContain('⚠ 复权失败：以下涨跌幅含除权/拆股缺口（全序列缺 adjclose(2 根)）');
    // 标记不等于丢数据：价格段照常输出（PRD R3：标记而不抑止）
    expect(text).toContain('Latest price: 380.00');
    expect(text).toContain('Change Percent:');

    // 已复权时 applyYahooCollectedToStore 写空串清标记 → 无警告
    store.setMeta('unadjusted:0700.HK', '');
    expect(buildStockInformation('0700.HK', { store, today: '2026-08-09', market: 'hk' })).not.toContain('复权失败');
    // CN 链不写该键 → 无警告
    expect(buildStockInformation('600036', { store, today: '2026-08-09' })).not.toContain('复权失败');
  });

  it('块 1 概览陈旧警:overview-stale: 非空 → 首行警告并点名槽与日期;空串不输出(§8 登记项 2)', () => {
    const store = makeStore();
    store.addDatas('0700.HK', [
      { date: '2026-08-06', open: 370, close: 380, high: 382, low: 368, volume: 1_000_000, amount: 3.8e8 },
    ]);
    store.putStock({
      ticker: '0700.HK',
      name: '腾讯控股',
      overview: { ticker: '0700.HK', name: '腾讯控股', latest_price: 380, pe_dynamic: 14.8, pb: 3.2 },
      overviewLastUpdate: '2026-08-05',
      lastDataUpdate: '2026-08-09',
    });
    store.setMeta('overview-stale:0700.HK', JSON.stringify({ latest_price: '2026-08-05', volume: '2026-08-05' }));
    const text = buildStockInformation('0700.HK', { store, today: '2026-08-09', market: 'hk' });
    expect(text.startsWith('⚠ 概览降级：latest_price/volume 沿用 2026-08-05')).toBe(true);
    // 标记不等于丢数据：价格照常输出
    expect(text).toContain('Latest price: 380.00');
    // 清空后不再输出
    store.setMeta('overview-stale:0700.HK', '');
    expect(buildStockInformation('0700.HK', { store, today: '2026-08-09', market: 'hk' })).not.toContain('概览降级');
    // CN 链不写该键 → 无警告(逐字节不变)
    expect(buildStockInformation('600036', { store, today: '2026-08-09' })).not.toContain('概览降级');
  });

  it('块 1 演示数据警:demo-data: 存在 → 首行声明「非真实行情」(§8 登记项 6)', () => {
    const store = makeStore();
    store.setMeta('demo-data:600036', '1');
    const text = buildStockInformation('600036', { store, name: '招商银行', today: '2026-08-09' });
    expect(text.startsWith('⚠ 演示数据：')).toBe(true);
    expect(text).toContain('非真实行情');
    // 数据照常输出(标记不抑止)
    expect(text).toContain('Stock: 招商银行 (600036)');
    // 真实采集清标记 → 不再输出
    store.setMeta('demo-data:600036', '');
    expect(buildStockInformation('600036', { store, name: '招商银行', today: '2026-08-09' })).not.toContain('演示数据');
  });
});
