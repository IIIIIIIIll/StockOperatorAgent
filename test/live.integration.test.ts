// AC7 集成探针：真实 TDX 服务器全链（getQuote / 日K / xdxr / F10）
// 网络依赖——默认跳过，SOA_LIVE=1 时运行：
//   SOA_LIVE=1 npx vitest run test/live.integration.test.ts
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { TdxClient, KlineCategory } from 'node-tdx-market';
import { getXdxrInfo } from '../src/tdx/xdxr.ts';
import { getCompanyInfoCategory, getCompanyInfoContent } from '../src/tdx/f10Client.ts';
import { qfqAdjust } from '../src/adjust.ts';

const LIVE = process.env.SOA_LIVE === '1';

describe.skipIf(!LIVE)('live TDX integration (AC7)', () => {
  it('quote + kline + xdxr + F10 all reachable and consistent', async () => {
    const client = new TdxClient({ connectTimeout: 8000, requestTimeout: 8000 });
    client.on('error', () => {});
    try {
      await client.connect();

      // 快照（getQuote 正确调用姿势：string）
      const q = await client.getQuote('sh600036');
      expect(q[0].price).toBeGreaterThan(0);
      expect(q[0].code).toBe('600036');

      // 日K：最近 bar 与快照同日同价
      const k = await client.getKline({ code: 'sh600036', category: KlineCategory.Day, start: 0, count: 5 });
      const last = k.bars[k.bars.length - 1];
      expect(Math.abs(last.close - q[0].price)).toBeLessThan(1e-6);

      // xdxr：结构性断言——上市公司会持续产生新的除权除息事件，条数与末条
      // 内容随时间增长（钉死 67 条/'20260710'/fenhong=10.03 在真实分红后恒假红）。
      // 改钉：规模下界 ≥ 67（2026-08 已知历史规模）+ 事件按日期单调不减返回。
      const xdxr = await getXdxrInfo(client, 1, '600036');
      expect(xdxr.length).toBeGreaterThanOrEqual(67);
      // 事件日期 → 定宽 8 位数字串(字典序 == 数值序),预计算后两两比对单调
      const dates = xdxr.map(
        (r) => `${r.year}${String(r.month).padStart(2, '0')}${String(r.day).padStart(2, '0')}`,
      );
      for (let i = 1; i < dates.length; i++) {
        expect(dates[i] >= dates[i - 1]).toBe(true);
      }

      // F10：category + content + 解析
      const cats = await getCompanyInfoCategory(client, 1, '600036');
      const sec = cats.find((c) => c.name.includes('财务分析'));
      expect(sec).toBeTruthy();
      const text = await getCompanyInfoContent(client, 1, '600036', sec!.filename, sec!.start, sec!.length);
      expect(text.length).toBeGreaterThan(1000);
      const { parseFinanceIndicatorsAllTables } = await import('../src/f10.ts');
      expect(parseFinanceIndicatorsAllTables(text).length).toBeGreaterThan(100);

      // qfq 端到端：日K + xdxr → 复权（最近 250 根与 fixture 逐位一致）
      const all = [];
      for (let start = 0; start < 9000; start += 800) {
        const r = await client.getKline({ code: 'sh600036', category: KlineCategory.Day, start, count: 800 });
        all.push(...r.bars);
        if (r.count < 800) break;
      }
      const bars = all
        .map((b) => ({
          date: b.time.toISOString().slice(0, 10).replace(/-/g, ''),
          open: b.open / 1000, close: b.close / 1000,
          high: b.high / 1000, low: b.low / 1000, volume: b.volume,
        }))
        .sort((a, b) => a.date.localeCompare(b.date));
      const events = xdxr.map((r) => ({
        tradeDate: `${r.year}${String(r.month).padStart(2, '0')}${String(r.day).padStart(2, '0')}`,
        fenhong: r.fenhong, peigujia: r.peigujia, songzhuangu: r.songzhuangu,
        peigu: r.peigu, suogu: r.suogu,
      }));
      // 只做冒烟：复权入口在真实数据上不抛、不丢 bar（复权数值正确性由
      // test/qfq.test.ts 的独立 oracle 负责，不在这里再算一遍）
      const adj = qfqAdjust(bars, events).bars;
      expect(adj.length).toBe(bars.length);
      // F23:ESM 无裸 require —— 顶层 import readFileSync(fixture 块此前恒 ReferenceError)
      const fixture = JSON.parse(readFileSync('test/fixtures/600036_daily.json', 'utf8'));
      // 评审 2026-11-08 S7-2:旧版两边都用 `length - 250` 取窗口。夹具是生成时
      // 冻结的 5835 根(末根 20260807),线上只要多出一根新 bar,两个窗口就整体
      // 错位一根 → `expect(a.date).toBe(e.date)` 永久红,AC7 的 qfq 验收探针
      // 等价于没跑。改为按日期对齐:只比对两侧都存在的交易日。
      // 2026-11-19：比对目标由 `fixture.adjusted`（Python 同款累计因子算法导出的
      // **错值** oracle）换为 `fixture.raw`——本探针的职责是「服务器原始数据 ↔ 冻结
      // 夹具一致」；qfq 正确性另有独立 oracle，拿错值当真值只会把错误钉死。
      const expected = new Map<string, number>(
        (fixture.raw as Array<{ date: string; close: number }>).map((b) => [b.date, b.close]),
      );
      const compared = bars.slice(-250).filter((b) => expected.has(b.date));
      // 空转守卫:夹具损坏或窗口完全不重叠时不能「零比对全绿」。下限不能取
      // 250——夹具冻结在 20260807,线上每多一个交易日,重合就少一根(2026-11-08
      // 实测 191/250)。取 100 留约四个月余量;掉到 100 以下说明夹具该重新生成,
      // 应显式变红而不是继续悄悄少比。
      expect(compared.length).toBeGreaterThanOrEqual(100);
      for (const b of compared) {
        expect(Math.abs(b.close - (expected.get(b.date) as number))).toBeLessThan(1e-6);
      }
    } finally {
      client.disconnect();
    }
  });
});
