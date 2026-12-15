// A4 单一 DP(§9.2)的跨链契约:两个适配器都只是薄壳,入库规则全在
// src/applyCollected.ts。这组测试只钉**两链必须共有**的不变量 —— 链间差异
// (lastDataUpdate 三条路径、概览槽、name 回退、报告来源、meta 面)由各自的
// webCollect / yahoo-collect / store-gates 测试继续钉,不在这里重复。
import { describe, expect, it } from 'vitest';
import type { TdxClient } from 'node-tdx-market';
import { InMemoryStore } from '../src/store-memory.ts';
import { applyCollectedToStore, type CollectedPayload } from '../src/webCollect.ts';
import { applyYahooCollectedToStore, type YahooCollectedPayload } from '../src/yahoo/applyYahooCollectedToStore.ts';
import { collectAll } from '../src/tdx/quoteClient.ts';

const BAR = { date: '2026-11-25', open: 10, close: 11, high: 12, low: 9, volume: 1000, amount: 11_000 };

function cnPayload(over: Partial<CollectedPayload> = {}): CollectedPayload {
  return {
    ticker: '600036',
    name: '招商银行',
    bars: [BAR],
    snapshot: { price: 11, high: 12, low: 9, open: 10, volume: 1000, amount: 11_000 },
    f10Text: '【主要财务指标】\n净资产收益率: 15.2',
    capitalText: '总股本: 100000.0万股\n流通股本: 90000.0万股',
    ...over,
  };
}

function yahooPayload(over: Partial<YahooCollectedPayload> = {}): YahooCollectedPayload {
  return {
    ticker: '0700.HK',
    name: '腾讯控股',
    bars: [{ ...BAR, date: '2026-11-25' }],
    snapshot: { price: 400, high: 405, low: 395, open: 398, volume: 2_000_000, amount: 8e8 },
    overview: { latest_price: 400, pe_dynamic: 20 },
    reports: [],
    profile: null,
    capital: { zongguben: 9_300_000_000, liutongguben: 9_000_000_000 },
    ...over,
  };
}

describe('applyCollected:A4 单一入库入口的跨链不变量', () => {
  it('同日跳过(bars 空)→ 既有日K与 lastDataUpdate 都不被清空(两链)', () => {
    const cn = new InMemoryStore();
    applyCollectedToStore(cn, cnPayload());
    const cnStamp = cn.getStock('600036')?.lastDataUpdate;
    applyCollectedToStore(cn, cnPayload({ bars: [], skipDaily: true }));
    expect(cn.getDatas('600036')).toHaveLength(1);
    expect(cn.getStock('600036')?.lastDataUpdate).toBe(cnStamp);

    const yahoo = new InMemoryStore();
    applyYahooCollectedToStore(yahoo, yahooPayload(), 'hk');
    const yStamp = yahoo.getStock('0700.HK')?.lastDataUpdate;
    applyYahooCollectedToStore(yahoo, yahooPayload({ bars: [], skipDaily: true }), 'hk');
    expect(yahoo.getDatas('0700.HK')).toHaveLength(1);
    expect(yahoo.getStock('0700.HK')?.lastDataUpdate).toBe(yStamp);
  });

  it('幂等:同一 payload 应用两次,日K 不翻倍、业绩报告不重复(两链)', () => {
    const cn = new InMemoryStore();
    applyCollectedToStore(cn, cnPayload());
    const once = cn.getDatas('600036').length;
    applyCollectedToStore(cn, cnPayload());
    expect(cn.getDatas('600036')).toHaveLength(once);

    const yahoo = new InMemoryStore();
    const report = { report_date: '20260930', fields: { net_profit: 1 } };
    applyYahooCollectedToStore(yahoo, yahooPayload({ reports: [report] }), 'hk');
    applyYahooCollectedToStore(yahoo, yahooPayload({ reports: [report] }), 'hk');
    expect(yahoo.getPerformanceReports('0700.HK')).toHaveLength(1);
  });

  it('CN 前复权降级写 unadjusted:(§8 登记项 3 —— 旧实现只 warn,提示词与界面都不报)', () => {
    // 与 hk/us 同键同语义 → pipeline 块 1 与 DataScreen 横幅无需新代码就能报警。
    const store = new InMemoryStore();
    applyCollectedToStore(store, cnPayload({ qfqReason: 'qfq 20260710 除权分母非正(prevClose=0)，该事件价因子置 1.0' }));
    expect(store.getMeta('unadjusted:600036')).toContain('除权分母非正');
    // 已复权(null)→ 写空串清旧标记
    applyCollectedToStore(store, cnPayload({ qfqReason: null }));
    expect(store.getMeta('unadjusted:600036')).toBe('');
    // 字段缺省(跳过日K 未碰 bars)→ 不动既有标记
    applyCollectedToStore(store, cnPayload({ qfqReason: '旧原因' }));
    applyCollectedToStore(store, cnPayload({ qfqReason: undefined }));
    expect(store.getMeta('unadjusted:600036')).toBe('旧原因');
  });

  it('真实日K 入库清 demo 标记;空 bars(跳日采集)不动它(§8 登记项 6)', () => {
    const store = new InMemoryStore();
    // 先当成 demo 数据
    store.setMeta('demo-data:600036', '1');
    applyCollectedToStore(store, cnPayload());
    expect(store.getMeta('demo-data:600036')).toBe('');
    // 跳日采集(无新 bars)→ 不能把标记清掉假的「已采集」
    store.setMeta('demo-data:600036', '1');
    applyCollectedToStore(store, cnPayload({ bars: [], skipDaily: true }));
    expect(store.getMeta('demo-data:600036')).toBe('1');
  });

  // R4-01:skipDaily 本轮没碰 bars,即使输入带 unadjusted:null 也不得清掉
  // 既有未复权警告(旧实现会写空串)。
  it('R4-01:skipDaily 忽略 unadjusted 字段(不清除既有未复权标记,两链)', () => {
    const cn = new InMemoryStore();
    applyCollectedToStore(cn, cnPayload({ qfqReason: '既有未复权原因' }));
    applyCollectedToStore(cn, cnPayload({ bars: [], skipDaily: true, qfqReason: null }));
    expect(cn.getMeta('unadjusted:600036')).toBe('既有未复权原因');

    const yahoo = new InMemoryStore();
    applyYahooCollectedToStore(yahoo, yahooPayload({ unadjusted: '既有未复权原因' }), 'hk');
    applyYahooCollectedToStore(yahoo, yahooPayload({ bars: [], skipDaily: true, unadjusted: null }), 'hk');
    expect(yahoo.getMeta('unadjusted:0700.HK')).toBe('既有未复权原因');
  });

  // R4-02:xdxr 拉取失败与「无事件」必须区分 —— 失败要进 qfqReason 并写成
  // unadjusted: 标记,不能返回 qfqReason:null 冒充已复权。
  it('R4-02:xdxr 拉取失败 → collectAll 返回 qfqReason 非空,入库写 unadjusted 标记', async () => {
    const fakeClient = {
      getQuote: async () => [{ price: 19000, high: 19600, low: 18900, open: 19500, volume: 1200, amount: 22800000 }],
      getKline: async () => ({
        bars: [
          { time: new Date(2026, 6, 9, 15, 0), open: 20000, close: 20000, high: 20500, low: 19800, volume: 1000, amount: 20000000 },
          { time: new Date(2026, 6, 10, 15, 0), open: 19500, close: 19000, high: 19600, low: 18900, volume: 1200, amount: 22800000 },
        ],
        count: 2,
      }),
      getStockList: async () => [{ code: '600036', name: '招商银行' }],
      sendCommand: async () => {
        throw new Error('xdxr 超时');
      },
    } as unknown as TdxClient;
    const collected = await collectAll(fakeClient, '600036', { get: () => null, set: () => {} });
    expect(collected.qfqReason).toContain('除权除息事件拉取失败');
    expect(collected.bars[0].close).toBe(20); // 原样未复权
    const store = new InMemoryStore();
    applyCollectedToStore(store, { ...cnPayload({ bars: collected.bars, snapshot: collected.snapshot }), name: collected.name, qfqReason: collected.qfqReason });
    expect(store.getMeta('unadjusted:600036')).toContain('除权除息事件拉取失败');
  });

  // backlog #2:畸形 Yahoo 载荷缺 capital/reports 不得让 applyCollected 直接
  // 解引用抛 TypeError(webYahooCollect 注释承诺的字段级兜底)。
  it('backlog#2:畸形 Yahoo payload 缺 capital/reports → 不抛错且不写坏 meta', () => {
    const store = new InMemoryStore();
    const malformed = {
      ...yahooPayload(),
      capital: null as unknown as YahooCollectedPayload['capital'],
      reports: null as unknown as YahooCollectedPayload['reports'],
    };
    expect(() => applyYahooCollectedToStore(store, malformed, 'hk')).not.toThrow();
    expect(store.getStock('0700.HK')).not.toBeNull();
    expect(store.getMeta('yahoo-capital:0700.HK')).toBeNull();
    expect(store.getPerformanceReports('0700.HK')).toEqual([]);
  });

  it('meta 面不串:CN 只写 f10:/capital:,HK/US 只写 yahoo-*(两链各自封闭)', () => {
    const cn = new InMemoryStore();
    applyCollectedToStore(cn, cnPayload());
    expect(cn.getMeta('f10:600036')).not.toBeNull();
    expect(cn.getMeta('capital:600036')).not.toBeNull();
    expect(cn.getMeta('yahoo-capital:600036')).toBeNull();
    expect(cn.getMeta('yahoo-profile:600036')).toBeNull();

    const yahoo = new InMemoryStore();
    applyYahooCollectedToStore(yahoo, yahooPayload(), 'hk');
    expect(yahoo.getMeta('yahoo-capital:0700.HK')).not.toBeNull();
    expect(yahoo.getMeta('f10:0700.HK')).toBeNull();
    expect(yahoo.getMeta('capital:0700.HK')).toBeNull();
  });
});
