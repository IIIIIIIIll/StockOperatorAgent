// §8 登记项 6:demo 数据用**真 ticker**(600036)入库 —— 屏幕上与真实行情同形。
// 这里钉两件事,任一丢失都会让用户把演示价当行情:
//   ① 有 demo 标记(提示词/UI 据此报警);
//   ② lastDataUpdate 为 null —— 它是 dailyFresh 的唯一依据,demo 末根日期一旦
//      与真实交易日相同,freshness 门就会判「今日已采」并跳过真实采集。
import { describe, expect, it } from 'vitest';
import { loadDemoData, setStore } from '../app/lib/runner.ts';
import { InMemoryStore } from '../src/store-memory.ts';
import { DEMO_TICKER, demoDataKey } from '../src/metaKeys.ts';
import { demoDataWarning } from '../src/degradation.ts';
import { resolveSkipGates } from '../src/collector.ts';
import { marketToday } from '../src/gates.ts';

describe('loadDemoData · 演示数据不得伪装成采集结果', () => {
  it('写 demo 标记,且 lastDataUpdate 为 null(freshness 门永不当它已采)', () => {
    const s = new InMemoryStore();
    setStore(s);
    expect(loadDemoData()).toBe(true);
    expect(s.getMeta(demoDataKey(DEMO_TICKER))).toBe('1');
    expect(s.getStock(DEMO_TICKER)?.lastDataUpdate).toBeNull();
    expect(s.getDatas(DEMO_TICKER).length).toBeGreaterThan(0);
    expect(s.getMeta(demoDataKey(DEMO_TICKER))).not.toBe('');
  });

  it('已有真实数据 → 不载 demo,也不打标记', () => {
    const s = new InMemoryStore();
    s.putStock({
      ticker: DEMO_TICKER, name: '真实名', overview: null,
      overviewLastUpdate: null, lastDataUpdate: '2026-11-25',
    });
    s.addDatas(DEMO_TICKER, [{ date: '2026-11-25', open: 1, close: 1, high: 1, low: 1, volume: 1, amount: 1 }]);
    setStore(s);
    expect(loadDemoData()).toBe(false);
    expect(s.getMeta(demoDataKey(DEMO_TICKER))).toBeNull();
    expect(s.getStock(DEMO_TICKER)?.name).toBe('真实名');
  });

  it('警句本身:说清「不是真实行情」(不藏在脚注里)', () => {
    expect(demoDataWarning()).toContain('演示数据');
    expect(demoDataWarning()).toContain('非真实行情');
  });

  it('双保险:freshness 门即使看到「今天已采」也不放行 demo 票', () => {
    // 这是本项真正的危险场景 —— demo 末根日期恰好是今天。loadDemoData 不写戳,
    // 但别的写入路径(或未来改动)可能又给戳;门必须自己看标记。
    const s = new InMemoryStore();
    const today = marketToday('cn');
    s.putStock({
      ticker: DEMO_TICKER, name: '招商银行', overview: null,
      overviewLastUpdate: today, lastDataUpdate: today, // 全部假装「刚采过」
    });
    s.addDatas(DEMO_TICKER, [{ date: today, open: 1, close: 1, high: 1, low: 1, volume: 1, amount: 1 }]);
    // 未打 demo 标记 → 门判定同日已采(对照基线,防“永远不跳过”式假绿)
    expect(resolveSkipGates(s, DEMO_TICKER).skipDaily).toBe(true);
    // 打上 demo 标记 → 必须重采
    s.setMeta(demoDataKey(DEMO_TICKER), '1');
    expect(resolveSkipGates(s, DEMO_TICKER).skipDaily).toBe(false);
  });
});
