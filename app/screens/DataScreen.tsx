// 采集数据 Tab —— 对齐 Python data_markdown.render_sections:
// 概览单行 + 日K 表 + K线图(web)+ 盈利能力表 + 业绩表 + 指标。
// 数据来自 store(demo 载入)与 F10 文本解析,与 build_stock_information 同源。
import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { store } from '../lib/runner';
import IndicatorChart, { type Bar } from '../components/IndicatorChart';
import FinancialTrendChart from '../components/FinancialTrendChart';
import { composeOverview } from '../../src/overview.ts';
import { parseIndicatorSection, parseCapitalStructure } from '../../src/f10.ts';
import { computeAll } from '../../src/indicators.ts';
import { changePercentSeries, fmtNumber, turnoverPct } from '../../src/pipeline.ts';
import { financialTrendSeries, salesGrossMargin } from '../../src/chartData.ts';
import { fmtDate } from '../../src/format.ts';
import { marketToday } from '../../src/gates.ts';
import { capitalKey, DEMO_F10_KEY, DEMO_TICKER, f10Key, unadjustedKey, yahooAnnualKey, yahooCapitalKey, yahooProfileKey } from '../../src/metaKeys.ts';
import { unadjustedWarning } from '../../src/degradation.ts';
import { marketInfo, type Market } from '../../src/market.ts';
import { parseYahooCapital } from '../../src/yahoo/composeYahooOverview.ts';
import { parseYahooProfile, ratingLabel } from '../../src/yahoo/composeYahooProfile.ts';
import { parseYahooAnnualReports } from '../../src/yahoo/composeYahooReports.ts';
import { useTheme, type Theme } from '../theme';

const DAILY_TABLE_N = 20;
const KLINE_N = 60;

/** 涨跌幅配色：NaN（首根无基准）→ 默认色，不下结论。
 *  从内联嵌套三元提出（oxlint no-nested-ternary），行为逐字节等价。 */
function pctColor(value: number, theme: Theme): string | undefined {
  if (Number.isNaN(value)) return undefined;
  return value >= 0 ? theme.colors.up : theme.colors.down;
}

/** 日K 量列：cn 原始单位是「手」，hk/us 是「股」——同一列不能混口径。 */
function fmtVolume(volume: number | null, market: Market): string {
  if (volume === null) return 'N/A';
  if (market === 'cn') return `${(volume / 10000).toFixed(1)}万`;
  return `${(volume / 1e6).toFixed(2)}M`;
}

export default React.memo(function DataScreen({ stockInformation, dataVersion, ticker, market }: { stockInformation: string; dataVersion?: number; ticker: string; market: Market }) {
  void dataVersion; // 父组件数据就绪信号:触发本组件重渲染以读取 store
  const theme = useTheme();
  // P3(评审 2026-11-09):theme 是模块常量,别每次渲染都重建样式表
  const styles = React.useMemo(() => makeStyles(theme), [theme]);
  const bars = React.useMemo(() => store.getDatas(ticker), [ticker, dataVersion]);
  const stock = store.getStock(ticker);
  // F05:reports/profit 派生 memo 化(ticker+dataVersion 变化才重算)——原每渲染
  // 重建,financialSeriesData 依赖引用不稳 → FinancialTrendChart 全图重建/闪烁
  const f10Text = React.useMemo(
    () => store.getMeta(f10Key(ticker)) ?? (ticker === DEMO_TICKER ? (store.getMeta(DEMO_F10_KEY) ?? '') : ''),
    [ticker, dataVersion],
  );
  const profit = React.useMemo(
    () => (f10Text ? parseIndicatorSection(f10Text, '【盈利能力指标】') : []),
    [ticker, dataVersion],
  );
  const periods = [...new Set(profit.map((r) => r.period))].sort();
  const latest = periods[periods.length - 1] ?? '';
  const reports = React.useMemo(() => store.getPerformanceReports(ticker), [ticker, dataVersion]);
  // 年度(FY)行:与季度行同日在 performance_reports 的 PK 上相撞,故存在
  // yahoo-annual: meta(见 metaKeys.yahooAnnualKey);cn 不用该键 → 恒 []
  const annualReports = React.useMemo(
    () => (market === 'cn' ? [] : parseYahooAnnualReports(store.getMeta(yahooAnnualKey(ticker)))),
    [ticker, dataVersion, market],
  );
  // 股本结构:web 采集经 webCollect 持久化 meta capitalKey(ticker)(股本结构节文本);
  // hk/us 无 F10 文本 → 回退 Yahoo 链写的 yahoo-capital:(JSON 股本,换手率列分母);
  // demo/未采集 → null(换手率列显示 N/A,与 Python 缺股本语义一致)
  const capital = React.useMemo(() => {
    const text = store.getMeta(capitalKey(ticker));
    if (text) return parseCapitalStructure(text);
    return parseYahooCapital(store.getMeta(yahooCapitalKey(ticker)));
  }, [ticker, dataVersion]); // F18:重采集后 meta 更新 → 换手率列不再 stale
  // hk/us 公司画像/分析师预期(Yahoo 链写 yahoo-profile:;cn 恒 null —— F10 是 cn 源)
  const profile = React.useMemo(
    () => (market === 'cn' ? null : parseYahooProfile(store.getMeta(yahooProfileKey(ticker)))),
    [ticker, dataVersion, market],
  );
  // 涨跌幅:由 bars 现算(复用 pipeline changePercentSeries 公式;首根 NaN → N/A)
  const changePct = React.useMemo(() => changePercentSeries(bars), [bars]);
  // 前复权降级标记(§8.1 / 2026-11-27 分析 §9.1b):采集链前复权失败时入库日K 是
  // **未复权**原值,拆股/除权缺口会被下面每一处「涨跌幅」渲染成真实涨跌。
  // 提示词侧由 pipeline 块 1 加警;pipeline 与 UI 是同一份数据的两个渲染面,
  // 任一面漏标就会让同一序列在提示词里「含缺口」、在界面上是事实(拆分的系统范围)。
  // 措辞单源 src/degradation.ts unadjustedWarning;空串/缺键(已复权)→ 不渲染。
  const unadjustedReason = React.useMemo(
    () => store.getMeta(unadjustedKey(ticker)) ?? '',
    [ticker, dataVersion],
  );
  // 财务跨期趋势:净利润/每股收益取自 performance_reports,销售毛利率取自
  // F10 盈利能力节(financialTrendSeries 内 N/A 期跳过;全空 → [] → 图不渲染);
  // market(S5):标签币种化(cn 亿元/元;hk→亿HKD/HKD、us→亿USD/USD)
  const financialSeriesData = React.useMemo(() => financialTrendSeries(reports, profit, market), [reports, profit, market]);

  // 盈利能力 chips：cn 取 F10 【盈利能力指标】最新期；hk/us 无 F10（盈利节是
  // cn 专属文本源）→ 取 yahoo-profile: 的 TTM 比率（financialData.returnOnEquity/
  // grossMargins/profitMargins，小数 → ×100）。旧实现只认 F10 → 港美该面板整块
  // 不渲染（数据其实已在画像里，只是没接线）。
  const profitabilityChips = React.useMemo<Array<{ label: string; value: number }>>(() => {
    if (market !== 'cn') {
      if (!profile) return [];
      const pct = (v: number): number => (Number.isFinite(v) ? v * 100 : NaN);
      const rows = [
        { label: '净资产收益率(ROE)', value: pct(profile.returnOnEquity) },
        { label: '销售毛利率', value: pct(profile.grossMargins) },
        { label: '净利率', value: pct(profile.profitMargins) },
      ];
      return rows.filter((r) => Number.isFinite(r.value));
    }
    return profit
      .filter((r) => r.period === latest && !Number.isNaN(r.value_num))
      .map((r) => ({ label: r.metric, value: r.value_num }));
  }, [market, profile, profit, latest]);

  // 概览:snapshot 缺失 → 价格回退日K末根(与 compose_overview 语义一致)。
  // hk/us:以 Yahoo 合成概览槽(applyYahooCollectedToStore 写入,含 trailingPE/
  // priceToBook/52周高低)覆盖重算结果——重算无 F10 源 PE/PB 恒 NaN,槽缺失回退
  const overview = {
    ...composeOverview({
      ticker,
      name: stock?.name ?? ticker,
      snapshot: null,
      capital: null,
      f10: parseIndicatorSection(f10Text, '【主要财务指标】'),
      bars,
      // bars 空(未采集):today 只喂 lastBarIsToday/ytdBaseClose,两者对空 bars 早退 →
      // 不参与任何计算;占位取市场本地"今天"(marketToday(market),pipeline 同源),防误导性字面量
      today: bars.length ? bars[bars.length - 1].date : marketToday(market),
    }),
    ...(market === 'cn' ? {} : ((stock?.overview ?? {}) as Record<string, number | string>)),
  };

  // 概览单行：cn 键集固定；hk/us 额外给股息率（Yahoo 概览槽独有的一键，
  // 旧实现采了但从不展示）。52 周高低/每股收益三市场都有——CN 侧由
  // composeOverview 从日K 与 F10 补齐（2026-11-19 评审遗留的 N/A 格子）。
  // 涨跌幅/60日/YTD 由未复权 bars 算出 → 降级时标签缀 ⚠，指向顶部横幅。
  const marked = (label: string): string => (unadjustedReason ? `${label} ⚠` : label);
  const overviewCells: Array<[string, string]> = [
    ['最新价', fmtNumber(overview.latest_price as number, 2)],
    [marked('涨跌幅'), `${fmtNumber(overview.change_percent as number, 2)}%`],
    ['动态PE', fmtNumber(overview.pe_dynamic as number, 2)],
    ['市净率', fmtNumber(overview.pb as number, 2)],
    [marked('60日'), `${fmtNumber(overview.change_percent_60d as number, 2)}%`],
    [marked('YTD'), `${fmtNumber(overview.change_percent_ytd as number, 2)}%`],
    // 52 周高低:Yahoo 概览槽(hk/us);cn 概览无此键 → N/A
    ['52周高低', `${fmtNumber(overview.week_52_high as number, 2)} / ${fmtNumber(overview.week_52_low as number, 2)}`],
    ['货币', marketInfo(market).currency],
    ['每股收益', fmtNumber(Number(overview.eps), 2)],
  ];
  if (market !== 'cn') {
    overviewCells.push(['股息率', `${fmtNumber(Number(overview.dividend_yield) * 100, 2)}%`]);
  }

  const tail = bars.slice(-DAILY_TABLE_N);
  // 表列值:涨跌幅/换手率与 tail 同窗切片(index 对齐;首根涨跌幅 NaN → N/A)
  const tailChangePct = changePct.slice(-DAILY_TABLE_N);
  // 图表涨跌幅窗口切片:memo 保持稳定引用(chartRows/klineBars 同款)——内联
  // slice 每次渲染新数组会触发 IndicatorChart 全图重建(流式 progress 重渲染时闪烁)
  const klineChangePct = React.useMemo(() => changePct.slice(-KLINE_N), [changePct]);
  // 指标:由本次 ticker 的 bars 实算(原 hardcode demo.indicators 只对 DEMO_TICKER 正确);
  // 图表与 chips 共用同一份结果,窗口切片保持稳定引用避免流式重渲染时重建图表
  // S4-4(评审 2026-11-08):不传 shares → TURNOVER_RATE 恒 N/A(computeAll 约定),
  // 本页换手率走下方 turnoverPct 列(capital 从采集链下来)。不要把两者合并:
  // indicator 版是 pipeline 文本口径,表格版是展示口径。
  const indRows = React.useMemo(
    () => computeAll(bars.map((b) => ({ open: b.open, high: b.high, low: b.low, close: b.close, vol: b.volume ?? NaN }))),
    [bars],
  );
  const klineBars = React.useMemo<Bar[]>(() => bars.slice(-KLINE_N), [bars]);
  const chartRows = React.useMemo(() => indRows.slice(-KLINE_N), [indRows]);
  const lastInd = (indRows[indRows.length - 1] ?? {}) as Record<string, number | null>;
  const indicatorKeys = ['MA5', 'MA10', 'MA20', 'MACD', 'RSI6', 'K', 'BOLL_UP', 'ATR', 'VOL_RATIO', 'MACD_VH', 'LIU_BIAS'];

  return (
    <ScrollView style={styles.container}>
      {/* 采集数据 header:市场徽标(marketInfo.label)+ ticker(S5) */}
      <Text style={styles.title}>采集数据 · {marketInfo(market).label} {overview.name} ({overview.ticker})</Text>

      {/* 前复权降级横幅(§9.1b):与提示词块 1 同一句(pipeline unadjustedWarning)。
          位置在标题下、所有数字之上——先声明口径,再展示被该口径影响的数字。 */}
      {unadjustedReason ? (
        <View style={styles.degradedBanner}>
          <Text style={styles.degradedText}>{unadjustedWarning(unadjustedReason)}</Text>
        </View>
      ) : null}

      {/* 概览单行(货币列:cn CNY / hk HKD / us USD) */}
      <View style={styles.overviewRow}>
        {overviewCells.map(([label, value]) => (
          <View key={label} style={styles.overviewCell}>
            <Text style={styles.overviewLabel}>{label}</Text>
            <Text style={styles.overviewValue}>{value}</Text>
          </View>
        ))}
      </View>

      {/* hk/us:Yahoo 公司画像与分析师预期(cn 无此段——F10 已覆盖) */}
      {profile && (
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>公司画像 · 分析师预期</Text>
          <View style={styles.chips}>
            {([
              ['行业', [profile.sector, profile.industry].filter((s) => s !== '').join(' / ') || 'N/A'],
              ['目标价', Number.isFinite(profile.targetMeanPrice)
                ? `${fmtNumber(profile.targetMeanPrice, 2)} ${marketInfo(market).currency}`
                : 'N/A'],
              ['评级', `${ratingLabel(profile.recommendationKey) || 'N/A'}(${fmtNumber(profile.recommendationMean, 2)})`],
              ['分析师', Number.isFinite(profile.analystCount) ? `${fmtNumber(profile.analystCount, 0)} 位` : 'N/A'],
              ['下次财报', profile.nextEarningsDate || 'N/A'],
              ['本季EPS预期', fmtNumber(profile.epsEstimateCurrentQ, 2)],
              ['内部人持股', `${fmtNumber(profile.insiderPct * 100, 2)}%`],
              ['机构持股', `${fmtNumber(profile.institutionPct * 100, 2)}%`],
            ] as Array<[string, string]>).map(([label, value]) => (
              <View key={label} style={styles.chip}>
                <Text style={styles.chipLabel}>{label}</Text>
                <Text style={styles.chipValue}>{value}</Text>
              </View>
            ))}
          </View>
        </View>
      )}

      {/* 技术图(web 直渲 lightweight-charts;原生 WebView 渲染 chart-view.html) */}
      {klineBars.length > 1 && (
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>技术图(近 {KLINE_N} 根,全部指标){unadjustedReason ? ' · 涨跌幅未复权 ⚠' : ''}</Text>
          <IndicatorChart bars={klineBars} rows={chartRows} changePct={klineChangePct} theme={theme} />
        </View>
      )}

      {/* 财务跨期趋势(报告期为季度稀疏轴,独立成图——净利润/毛利率/EPS) */}
      {financialSeriesData.length > 0 && (
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>财务趋势(跨期)</Text>
          <FinancialTrendChart series={financialSeriesData} theme={theme} />
        </View>
      )}

      {/* 日K 表 */}
      <View style={styles.section}>
        <Text style={styles.sectionTitle}>日K(尾 {DAILY_TABLE_N} / 共 {bars.length} 根)</Text>
        {/* P2(评审 2026-11-09):8 列在 360dp 上每列约 37dp,「1234.5万」这类值
            会折行、行高参差且无横向逃逸。给单元格最小宽度并允许横向滚动。 */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          <View style={[styles.table, styles.tableWide]}>
          <View style={[styles.row, styles.headerRow]}>
            <Text style={[styles.cell, styles.dateCell]}>日期</Text>
            <Text style={styles.cell}>开</Text>
            <Text style={styles.cell}>收</Text>
            <Text style={styles.cell}>高</Text>
            <Text style={styles.cell}>低</Text>
            {/* 涨跌幅列:降级时列头显式标口径(单元值本身不便逐格加标记) */}
            <Text style={styles.cell}>{unadjustedReason ? '涨跌幅·未复权' : '涨跌幅'}</Text>
            {/* 量列头:cn 手 / hk,us 股(S5 市场感知) */}
            <Text style={styles.cell}>{market === 'cn' ? '量(手)' : '量(股)'}</Text>
            <Text style={styles.cell}>换手率</Text>
          </View>
          {tail.map((b, i) => {
            const pct = tailChangePct[i];
            const turnover = turnoverPct(b, capital, market);
            return (
              <View key={b.date} style={styles.row}>
                <Text style={[styles.cell, styles.dateCell]}>{fmtDate(b.date)}</Text>
                <Text style={styles.cell}>{b.open.toFixed(2)}</Text>
                <Text style={[styles.cell, { color: b.close >= b.open ? theme.colors.up : theme.colors.down }]}>{b.close.toFixed(2)}</Text>
                <Text style={styles.cell}>{b.high.toFixed(2)}</Text>
                <Text style={styles.cell}>{b.low.toFixed(2)}</Text>
                <Text style={[styles.cell, { color: pctColor(pct, theme) }]}>
                  {Number.isNaN(pct) ? 'N/A' : `${fmtNumber(pct, 2)}%`}
                </Text>
                <Text style={styles.cell}>{fmtVolume(b.volume, market)}</Text>
                <Text style={styles.cell}>{Number.isNaN(turnover) ? 'N/A' : `${fmtNumber(turnover, 2)}%`}</Text>
              </View>
            );
          })}
          </View>
        </ScrollView>
      </View>

      {/* 盈利能力：cn = F10 最新期；hk/us = yahoo-profile TTM 比率 */}
      {profitabilityChips.length > 0 && (
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>
            {market === 'cn' ? `盈利能力指标(${latest})` : '盈利能力指标(TTM)'}
          </Text>
          <View style={styles.chips}>
            {profitabilityChips.map((r) => (
              <View key={r.label} style={styles.chip}>
                <Text style={styles.chipLabel}>{r.label}</Text>
                <Text style={styles.chipValue}>{fmtNumber(r.value, 2)}%</Text>
              </View>
            ))}
          </View>
        </View>
      )}

      {/* 业绩表(F10 财务分析 → composeReports 每期一行) */}
      <View style={styles.section}>
        <Text style={styles.sectionTitle}>
          {market === 'cn' ? `业绩报告(${reports.length})` : `业绩报告(季度 ${reports.length} / 年度 ${annualReports.length})`}
        </Text>
        {reports.length === 0 ? (
          <Text style={styles.muted}>
            {market === 'cn'
              ? '暂无业绩数据 —— 该股 F10 财务分析无可用指标。'
              : '暂无业绩数据 —— Yahoo 财报模块未返回可用指标。'}
          </Text>
        ) : (
          reports.slice(-4).reverse().map((r) => {
            const f = r.fields as Record<string, unknown>;
            return (
              <View key={r.report_date} style={styles.opinionCard}>
                <Text style={styles.opinionBody}>
                  {market === 'cn'
                    ? `${r.report_date} — EPS ${fmtNumber(f.eps as number, 2)} | 净利润 ${fmtNumber(f.net_profit as number, 0)} | YoY ${fmtNumber(f.net_profit_YoY_rate as number, 2)}% | QoQ ${fmtNumber(f.net_profit_QoQ_rate as number, 2)}% | 销售毛利率 ${fmtNumber(salesGrossMargin(profit, r.report_date), 2)}% | ROE ${fmtNumber(f.net_worth_return_rate as number, 2)}% | 每股净资产 ${fmtNumber(f.net_worth_per_share as number, 2)} | 每股现金流 ${fmtNumber(f.cash_flow_per_share as number, 2)}`
                    : `${r.report_date} — EPS ${fmtNumber(f.eps as number, 2)} | 净利润 ${fmtNumber(f.net_profit as number, 0)} | 营收 ${fmtNumber(f.total_income as number, 0)} | 净利YoY ${fmtNumber(f.net_profit_YoY_rate as number, 2)}% | 净利环比 ${fmtNumber(f.net_profit_QoQ_rate as number, 2)}%`}
                </Text>
              </View>
            );
          })
        )}
        {/* 年度(FY)行：与季度行同日的 PK 冲突已解决(分流存 yahoo-annual: meta)，
            单独列出避免与 Q4 季度行混淆 */}
        {annualReports.slice(-2).reverse().map((r) => {
          const f = r.fields as Record<string, unknown>;
          return (
            <View key={`FY:${r.report_date}`} style={styles.opinionCard}>
              <Text style={styles.opinionBody}>
                {`${r.report_date} (FY) — EPS ${fmtNumber(f.eps as number, 2)} | 净利润 ${fmtNumber(f.net_profit as number, 0)} | 营收 ${fmtNumber(f.total_income as number, 0)}`}
              </Text>
            </View>
          );
        })}
      </View>

      {/* 最新指标 */}
      <View style={styles.section}>
        <Text style={styles.sectionTitle}>最新指标(computeAll 末根)</Text>
        <View style={styles.chips}>
          {indicatorKeys.map((k) => (
            <View key={k} style={styles.chip}>
              <Text style={styles.chipLabel}>{k}</Text>
              <Text style={styles.chipValue}>{lastInd[k] !== null && lastInd[k] !== undefined && Number.isFinite(lastInd[k]) ? (lastInd[k] as number).toFixed(3) : 'N/A'}</Text>
            </View>
          ))}
        </View>
      </View>

      {/* 分析上下文原文 */}
      <View style={styles.section}>
        <Text style={styles.sectionTitle}>分析上下文(build_stock_information 输出)</Text>
        {stockInformation ? (
          <Text style={styles.infoText}>{stockInformation}</Text>
        ) : (
          <Text style={styles.muted}>尚未生成分析上下文——点击「开始分析」后生成。</Text>
        )}
      </View>
    </ScrollView>
  );
});

// ─── 样式 ─────────────────────────────────────────────────────────────

function makeStyles(theme: Theme) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: theme.colors.background, padding: theme.spacing.md },
    title: { fontSize: 18, fontWeight: '700', color: theme.colors.text, marginBottom: theme.spacing.md },
    // 降级横幅:warn 描边 + surface 底(与 ReportContent.staleNotice 同一视觉语言)
    degradedBanner: { backgroundColor: theme.colors.surface, borderRadius: theme.radius.md, borderWidth: 1, borderColor: theme.colors.warn, padding: theme.spacing.sm, marginBottom: theme.spacing.md },
    degradedText: { color: theme.colors.warn, fontSize: 12, fontWeight: '600', lineHeight: 18 },
    overviewRow: { flexDirection: 'row', flexWrap: 'wrap', backgroundColor: theme.colors.surface, borderRadius: theme.radius.md, padding: theme.spacing.md, marginBottom: theme.spacing.md, borderWidth: 1, borderColor: theme.colors.border },
    overviewCell: { width: '33%', paddingVertical: 4 },
    overviewLabel: { fontSize: 11, color: theme.colors.textSecondary },
    overviewValue: { fontSize: 15, fontWeight: '700', color: theme.colors.text, marginTop: 2 },
    section: { marginBottom: theme.spacing.lg },
    sectionTitle: { fontSize: 14, fontWeight: '600', color: theme.colors.text, marginBottom: theme.spacing.sm },
    table: { backgroundColor: theme.colors.surface, borderRadius: theme.radius.md, borderWidth: 1, borderColor: theme.colors.border, overflow: 'hidden' },
    row: { flexDirection: 'row', paddingVertical: 5, paddingHorizontal: theme.spacing.sm, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.border },
    headerRow: { backgroundColor: theme.colors.surface },
    cell: { flex: 1, minWidth: 52, fontSize: 11, textAlign: 'right', color: theme.colors.text },
    dateCell: { flex: 1.5, minWidth: 64, textAlign: 'left', color: theme.colors.textSecondary },
    // 横向滚动容器内的表格需要确定宽度,否则 flex 列会拿到 0 宽
    tableWide: { minWidth: 460 },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    chip: { backgroundColor: theme.colors.surface, borderRadius: theme.radius.sm, borderWidth: 1, borderColor: theme.colors.border, paddingHorizontal: theme.spacing.sm, paddingVertical: 5 },
    chipLabel: { fontSize: 10, color: theme.colors.textSecondary },
    chipValue: { fontSize: 12, fontWeight: '600', color: theme.colors.text, marginTop: 2 },
    opinionCard: { backgroundColor: theme.colors.surface, borderRadius: theme.radius.md, padding: theme.spacing.md, marginBottom: theme.spacing.sm, borderWidth: 1, borderColor: theme.colors.border },
    opinionBody: { fontSize: 12, lineHeight: 18, color: theme.colors.text },
    infoText: { backgroundColor: theme.colors.surface, borderRadius: theme.radius.md, padding: theme.spacing.md, fontSize: 11, lineHeight: 16, fontFamily: 'monospace', color: theme.colors.text, borderWidth: 1, borderColor: theme.colors.border },
    muted: { color: theme.colors.textSecondary, fontSize: 12 },
  });
}
