// DP7 = JSON blob 的形状边界(2026-11-28,blob owners)。
//
// 为什么要这一层:四个 JSON blob 曾经「DP2 写、DP7 原样转、DP3 解」,形状没有主。
// 现在解析发生在 DP7,消费者拿到的是类型值 —— 本文件钉的就是这一步的**降级语义**:
// 坏 JSON / 错形状 / 缺键 一律退到安全值,绝不抛,也绝不伪造。
import { describe, expect, it } from 'vitest';
import { Store } from '../src/store.ts';
import { encodeMeta, overviewStaleKey, yahooAnnualKey, yahooProfileKey } from '../src/metaKeys.ts';
import {
  readOverviewStale,
  readStockInputs,
  readYahooAnnualRows,
  readYahooProfile,
} from '../src/storeInputs.ts';

const T = '0700.HK';

describe('overview-stale', () => {
  it('合法 JSON → 槽/日期表', () => {
    const s = new Store();
    s.setMeta(overviewStaleKey(T), '{"volume":"2026-08-21"}');
    expect(readOverviewStale(s, T)).toEqual({ volume: '2026-08-21' });
  });

  it.each([
    ['缺键', null],
    ['空串', ''],
    ['坏 JSON', '{oops'],
    ['数组', '["x"]'],
    ['null 字面量', 'null'],
  ])('%s → {} (不伪造陈旧)', (_label, raw) => {
    const s = new Store();
    if (raw !== null) s.setMeta(overviewStaleKey(T), raw);
    expect(readOverviewStale(s, T)).toEqual({});
  });

  it('非字符串值被丢弃(契约:槽 → 日期字符串)', () => {
    const s = new Store();
    s.setMeta(overviewStaleKey(T), '{"volume":42,"pe_dynamic":"2026-08-20"}');
    expect(readOverviewStale(s, T)).toEqual({ pe_dynamic: '2026-08-20' });
  });
});

describe('yahoo-profile', () => {
  it('合法 JSON → 对象', () => {
    const s = new Store();
    s.setMeta(yahooProfileKey(T), '{"industry":"Banks","returnOnEquity":0.12}');
    const p = readYahooProfile(s, T);
    expect(p?.industry).toBe('Banks');
    expect(p?.returnOnEquity).toBe(0.12);
  });

  it.each([
    ['缺键', null],
    ['坏 JSON', '{oops'],
  ])('%s → null', (_label, raw) => {
    const s = new Store();
    if (raw !== null) s.setMeta(yahooProfileKey(T), raw);
    expect(readYahooProfile(s, T)).toBeNull();
  });
});

describe('yahoo-annual', () => {
  it('坏项被丢弃,合法行按 report_date 升序', () => {
    const s = new Store();
    s.setMeta(
      yahooAnnualKey(T),
      JSON.stringify([
        { report_date: '20241231', fields: { eps: 2 } },
        { report_date: 'bad', fields: {} },
        'not-an-object',
        { report_date: '20231231', fields: { eps: 1 } },
      ]),
    );
    const rows = readYahooAnnualRows(s, T);
    expect(rows.map((r) => r.report_date)).toEqual(['20231231', '20241231']);
  });

  it.each([
    ['缺键', null],
    ['坏 JSON', '{oops'],
    ['非数组', '{"report_date":"20241231"}'],
  ])('%s → []', (_label, raw) => {
    const s = new Store();
    if (raw !== null) s.setMeta(yahooAnnualKey(T), raw);
    expect(readYahooAnnualRows(s, T)).toEqual([]);
  });
});

describe('readStockInputs:出口是类型值,不是原串', () => {
  it('三个 blob 都已被解析', () => {
    const s = new Store();
    s.setMeta(yahooProfileKey(T), '{"industry":"Banks"}');
    s.setMeta(yahooAnnualKey(T), '[{"report_date":"20241231","fields":{}}]');
    s.setMeta(overviewStaleKey(T), '{"volume":"2026-08-21"}');
    const inputs = readStockInputs(s, T);
    expect(inputs.yahooProfile?.industry).toBe('Banks');
    expect(inputs.annualReports).toHaveLength(1);
    expect(inputs.overviewStale).toEqual({ volume: '2026-08-21' });
  });

  it('空 store → null / [] / {} (不是 undefined)', () => {
    const inputs = readStockInputs(new Store(), T);
    expect(inputs.yahooProfile).toBeNull();
    expect(inputs.annualReports).toEqual([]);
    expect(inputs.overviewStale).toEqual({});
  });

  it('信封与旧版裸载荷读出来一样(存量不用迁移)', () => {
    const legacy = new Store();
    legacy.setMeta(overviewStaleKey(T), '{"volume":"2026-08-21"}');
    const wrapped = new Store();
    wrapped.setMeta(overviewStaleKey(T), encodeMeta({ volume: '2026-08-21' }));
    expect(readOverviewStale(wrapped, T)).toEqual(readOverviewStale(legacy, T));
  });

  it('版本高于本端 → 拒读(null / [] / {}),不把新形状当旧形状解', () => {
    const s = new Store();
    s.setMeta(yahooProfileKey(T), '{"v":99,"data":{"industry":"Banks"}}');
    s.setMeta(yahooAnnualKey(T), '{"v":99,"data":[{"report_date":"20241231","fields":{}}]}');
    s.setMeta(overviewStaleKey(T), '{"v":99,"data":{"volume":"2026-08-21"}}');
    expect(readYahooProfile(s, T)).toBeNull();
    expect(readYahooAnnualRows(s, T)).toEqual([]);
    expect(readOverviewStale(s, T)).toEqual({});
  });
});
