// metaKeys 单测 —— 键模板工厂 + demo ticker 单点 + caps 默认值一致性。
// 钉死 wire 格式(demo:f10 / f10:<ticker> / capital:<ticker> / '600036'):
// meta 键是跨会话持久化的读写字面量,键名漂移 → 旧数据读不到;
// caps 默认值两处(settings 面板面与 billionsTools env/兜底面)必须同源同值。
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import {
  capitalKey,
  DEMO_F10_KEY,
  DEMO_TICKER,
  f10Key,
  RUN_HISTORY_MIGRATED_KEY,
} from '../src/metaKeys.ts';
import { LAST_RUN_KEY } from '../src/lastRun.ts';
import { BILLIONS_DEFAULT_MAX } from '../src/billionsTools.ts';
import { defaultSettings } from '../app/lib/settings.ts';
import { WEB_SEARCH_DEFAULT_MAX_CALLS } from '../src/switches.ts';

describe('metaKeys 键模板工厂', () => {
  it('f10Key:每股 F10 meta 键 = f10:<ticker>', () => {
    expect(f10Key('600036')).toBe('f10:600036');
    expect(f10Key('002027')).toBe('f10:002027');
  });

  it('capitalKey:每股股本结构 meta 键 = capital:<ticker>', () => {
    expect(capitalKey('600036')).toBe('capital:600036');
    expect(capitalKey('002027')).toBe('capital:002027');
  });

  it('DEMO_F10_KEY 钉死 wire 格式 demo:f10(跨会话键名不可漂移)', () => {
    expect(DEMO_F10_KEY).toBe('demo:f10');
  });

  // R-34:改名会让「已清空的历史」在下次启动被重新迁移一遍。
  it('RUN_HISTORY_MIGRATED_KEY 钉死 wire 格式 soa:runs-migrated', () => {
    expect(RUN_HISTORY_MIGRATED_KEY).toBe('soa:runs-migrated');
  });

  // CR-47:跨会话键改名会让「上次分析恢复」与首次迁移静默失效(全量测试仍绿)。
  it('LAST_RUN_KEY 钉死 wire 格式 soa:last-run', () => {
    expect(LAST_RUN_KEY).toBe('soa:last-run');
  });
});

describe('DEMO_TICKER 单点', () => {
  it('与 app/data/demo.json 的 ticker 一致(换 demo 票须同步两处)', () => {
    const demo = JSON.parse(fs.readFileSync('app/data/demo.json', 'utf8')) as { ticker: string };
    expect(DEMO_TICKER).toBe(demo.ticker);
  });
});

describe('caps 默认值单一来源', () => {
  it('settings DEFAULT_CAPS 与 billionsTools BILLIONS_DEFAULT_MAX 同源同值', () => {
    const caps = defaultSettings().caps;
    expect(caps).toEqual({
      webSearchMax: WEB_SEARCH_DEFAULT_MAX_CALLS,
      searchMax: BILLIONS_DEFAULT_MAX.SEARCH,
      twitterMax: BILLIONS_DEFAULT_MAX.TWITTER,
      fetchMax: BILLIONS_DEFAULT_MAX.FETCH,
      graphMax: BILLIONS_DEFAULT_MAX.GRAPH,
      entityMax: BILLIONS_DEFAULT_MAX.ENTITY,
    });
  });

  it('业务契约钉死:search 3 / twitter 2 / fetch 3 / graph 2 / entity 2(env BILLIONS_{CAP}_MAX_CALLS 默认面)', () => {
    expect(BILLIONS_DEFAULT_MAX).toEqual({ SEARCH: 3, TWITTER: 2, FETCH: 3, GRAPH: 2, ENTITY: 2 });
  });
});
