// 分析历史归档纯契约单测 —— 摘要派生/校验/本地日分组(PRD R3/R4)。
// 时间一律用本地 Date 构造再 toISOString,分组结果与设备时区无关(实现按本地日)。
import { describe, expect, it } from 'vitest';
import {
  archiveRecordOf,
  ARCHIVE_SCHEMA_VERSION,
  decisionPreview,
  decodeArchiveValue,
  encodeArchiveRun,
  formatRunClock,
  formatRunTime,
  groupRunsByDay,
  localDayKey,
  mergeRunSummaries,
  newRunId,
  parseAnalysisRun,
  parseRunSummary,
  parseRunSummaries,
  sortSummaries,
  toSummary,
  type AnalysisRun,
  type RunSummary,
} from '../src/runHistory.ts';

function run(over: Partial<AnalysisRun> = {}): AnalysisRun {
  return {
    id: '2026-11-04T09-30-00-000Z-aaaaaa',
    at: '2026-11-04T01:30:00.000Z',
    mode: 'real',
    ticker: '600036',
    market: 'cn',
    stock_information: '【采集数据】招商银行',
    final_decision: '买入并持有',
    opinions: [{ key: 'fundamental_analysis', tabTitle: '基本面分析', content: '稳健' }],
    ...over,
  };
}

function summary(over: Partial<RunSummary> = {}): RunSummary {
  return {
    id: 'r1',
    at: '2026-11-04T01:30:00.000Z',
    mode: 'real',
    ticker: '600036',
    market: 'cn',
    decisionPreview: '买入',
    ...over,
  };
}

describe('newRunId', () => {
  it('去掉 ISO 里的 : 与 .(文件名/索引键安全),salt 决定后缀', () => {
    const id = newRunId('2026-11-04T01:30:00.000Z', 'abc123');
    expect(id).toBe('2026-11-04T01-30-00-000Z-abc123');
    expect(id).not.toMatch(/[:.]/);
  });

  it('无 salt 也生成非空唯一后缀', () => {
    const a = newRunId('2026-11-04T01:30:00.000Z');
    const b = newRunId('2026-11-04T01:30:00.000Z');
    expect(a).not.toBe(b);
  });
});

describe('decisionPreview', () => {
  it('取首个非空行并剥行首 Markdown 记号/强调符,压缩空白', () => {
    expect(decisionPreview('\n\n## **买入**，目标价 42\n次行')).toBe('买入，目标价 42');
    expect(decisionPreview('> `持有`   观察')).toBe('持有 观察');
  });

  it('L4-8 行首负号数字不被当列表记号剥掉', () => {
    expect(decisionPreview('-5.2% 才止损')).toBe('-5.2% 才止损');
    expect(decisionPreview('## -5.2% 才止损')).toBe('-5.2% 才止损');
    expect(decisionPreview('- 列表项')).toBe('列表项');
    expect(decisionPreview('* 列表项')).toBe('列表项');
  });

  it('超长截断并加省略号', () => {
    const long = 'A'.repeat(120);
    const out = decisionPreview(long, 10);
    expect(out).toBe('AAAAAAAAAA…');
  });

  it('空正文 → 空串(列表行留空,不崩)', () => {
    expect(decisionPreview('   \n\n')).toBe('');
  });
});

describe('toSummary', () => {
  it('字段投影正确(正文不进摘要)', () => {
    const r = run({ final_decision: '# 结论\n买入' });
    expect(toSummary(r)).toEqual({
      id: r.id,
      at: r.at,
      mode: 'real',
      ticker: '600036',
      market: 'cn',
      decisionPreview: '结论',
    });
  });
});

describe('parseAnalysisRun', () => {
  it('合法记录 round-trip', () => {
    const r = run();
    expect(parseAnalysisRun(JSON.parse(JSON.stringify(r)))).toEqual(r);
  });

  it('缺字段 / 非法枚举 / opinions 形状错 → null(不抛)', () => {
    const base = run() as unknown as Record<string, unknown>;
    expect(parseAnalysisRun(null)).toBeNull();
    expect(parseAnalysisRun('x')).toBeNull();
    expect(parseAnalysisRun({ ...base, id: '' })).toBeNull();
    expect(parseAnalysisRun({ ...base, mode: 'live' })).toBeNull();
    expect(parseAnalysisRun({ ...base, market: 'jp' })).toBeNull();
    expect(parseAnalysisRun({ ...base, opinions: [{ key: 1 }] })).toBeNull();
    expect(parseAnalysisRun({ ...base, final_decision: 42 })).toBeNull();
  });
});

describe('parseRunSummaries', () => {
  it('坏条目逐条跳过,结果按时间倒序', () => {
    const out = parseRunSummaries([
      summary({ id: 'old', at: '2026-11-01T00:00:00.000Z' }),
      { id: 'bad' },
      summary({ id: 'new', at: '2026-11-04T00:00:00.000Z' }),
    ]);
    expect(out.map((s) => s.id)).toEqual(['new', 'old']);
    expect(parseRunSummaries(null)).toEqual([]);
    expect(parseRunSummaries({})).toEqual([]);
  });
});

describe('sortSummaries', () => {
  it('时间倒序;同刻按 id 倒序(稳定)', () => {
    const at = '2026-11-04T00:00:00.000Z';
    const out = sortSummaries([
      summary({ id: 'a', at }),
      summary({ id: 'c', at: '2026-11-05T00:00:00.000Z' }),
      summary({ id: 'b', at }),
    ]);
    expect(out.map((s) => s.id)).toEqual(['c', 'b', 'a']);
    // 不改入参
    expect(sortSummaries([summary({ id: 'x' }), summary({ id: 'y' })])).toHaveLength(2);
  });
});

describe('mergeRunSummaries', () => {
  it('磁盘快照为权威;保留刷新期间新落档的条目(R-03)', () => {
    const fresh = [summary({ id: 'old', decisionPreview: '磁盘新预览' })];
    // state 里既有旧条目(已被磁盘覆盖)也有刷新期间新完成的 'new'
    const state = [
      summary({ id: 'new', at: '2026-11-05T00:00:00.000Z' }),
      summary({ id: 'old', decisionPreview: '内存旧预览' }),
    ];
    const out = mergeRunSummaries(fresh, state);
    expect(out.map((s) => s.id)).toEqual(['new', 'old']);
    // 同 id 取磁盘版,不用内存版覆盖
    expect(out[1].decisionPreview).toBe('磁盘新预览');
    // 不改入参
    expect(fresh).toHaveLength(1);
    expect(state).toHaveLength(2);
  });

  it('空 state / 空 fresh 两侧都成立', () => {
    expect(mergeRunSummaries([summary({ id: 'a' })], [])).toHaveLength(1);
    expect(mergeRunSummaries([], [summary({ id: 'a' })])).toHaveLength(1);
    expect(mergeRunSummaries([], [])).toEqual([]);
  });
});

describe('parseRunSummary', () => {
  // R-23:PRD R9「所有失败静默降级」—— preview 坏掉只降级成空串,不整条丢弃。
  it('preview 缺失/非字符串 → 空串补齐,id/其余字段保留', () => {
    for (const bad of [undefined, null, 42, {}, ['x']]) {
      const parsed = parseRunSummary({ ...summary(), decisionPreview: bad });
      expect(parsed?.id).toBe('r1');
      expect(parsed?.decisionPreview).toBe('');
    }
  });

  it('其余必填字段坏 → 仍然 null(不放过真损坏的条目)', () => {
    expect(parseRunSummary({ ...summary(), id: '' })).toBeNull();
    expect(parseRunSummary({ ...summary(), at: '' })).toBeNull();
    expect(parseRunSummary({ ...summary(), mode: 'live' })).toBeNull();
    expect(parseRunSummary({ ...summary(), market: 'jp' })).toBeNull();
    expect(parseRunSummary(null)).toBeNull();
  });
});

describe('formatRunClock / formatRunTime', () => {
  // R-33:本地时钟格式化与非法时间戳(NaN → 空串)零覆盖。
  const at = new Date(2026, 10, 4, 9, 5).toISOString(); // 本地 11-04 09:05

  it('本地 HH:MM 与 MM-DD HH:MM(零填充)', () => {
    expect(formatRunClock(at)).toBe('09:05');
    expect(formatRunTime(at)).toBe('11-04 09:05');
  });

  it('非法时间戳 → 空串(不抛、不显示 Invalid Date)', () => {
    for (const bad of ['', 'not-a-date', '2026-13-45T00:00:00.000Z']) {
      expect(formatRunClock(bad)).toBe('');
      expect(formatRunTime(bad)).toBe('');
    }
  });
});

describe('localDayKey', () => {
  it('按本地日历日零填充', () => {
    expect(localDayKey(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
  });
});

describe('groupRunsByDay', () => {
  // 本地时间构造:分组是本地日语义,测试不依赖运行环境时区
  const now = new Date(2026, 10, 4, 20, 0); // 2026-11-04 20:00 local
  const atLocal = (y: number, mo: number, d: number, h = 10) =>
    new Date(y, mo - 1, d, h, 0).toISOString();

  it('今天/昨天/同日多条的标签与组内倒序', () => {
    const groups = groupRunsByDay(
      [
        summary({ id: 'today-early', at: atLocal(2026, 11, 4, 9) }),
        summary({ id: 'today-late', at: atLocal(2026, 11, 4, 15) }),
        summary({ id: 'yesterday', at: atLocal(2026, 11, 3, 11) }),
      ],
      now,
    );
    expect(groups.map((g) => g.label)).toEqual(['今天 · 11-04', '昨天 · 11-03']);
    expect(groups[0].runs.map((r) => r.id)).toEqual(['today-late', 'today-early']);
  });

  it('同年更早 → MM-DD 周X;跨年 → YYYY-MM-DD 周X', () => {
    const groups = groupRunsByDay(
      [
        summary({ id: 'older', at: atLocal(2026, 10, 21, 11) }),
        summary({ id: 'last-year', at: atLocal(2025, 12, 31, 11) }),
      ],
      now,
    );
    expect(groups[0].label).toBe('10-21 周三');
    expect(groups[1].label).toBe('2025-12-31 周三');
  });

  it('空列表 → [];非法时间戳不丢条目(退化到前 10 位日期键)', () => {
    expect(groupRunsByDay([], now)).toEqual([]);
    const groups = groupRunsByDay([summary({ id: 'broken', at: 'not-a-date' })], now);
    expect(groups).toHaveLength(1);
    expect(groups[0].runs[0].id).toBe('broken');
  });

  it('组间按日期倒序(与输入顺序无关)', () => {
    const groups = groupRunsByDay(
      [
        summary({ id: 'd1', at: atLocal(2026, 11, 1, 9) }),
        summary({ id: 'd3', at: atLocal(2026, 11, 3, 9) }),
        summary({ id: 'd2', at: atLocal(2026, 11, 2, 9) }),
      ],
      now,
    );
    expect(groups.map((g) => g.key)).toEqual(['2026-11-03', '2026-11-02', '2026-11-01']);
  });
});

describe('归档正文信封(§12.27)', () => {
  const runRecord = (over: Partial<AnalysisRun> = {}): AnalysisRun => ({
    id: 'r1',
    at: '2026-11-04T01:30:00.000Z',
    mode: 'real',
    ticker: '600036',
    market: 'cn',
    stock_information: 'x',
    final_decision: 'y',
    opinions: [{ key: 'k', tabTitle: 't', content: 'c' }],
    ...over,
  });

  it('encode:信封带 id(供 IDB keyPath)+ v + data', () => {
    const env = encodeArchiveRun(runRecord());
    expect(env).toEqual({ id: 'r1', v: ARCHIVE_SCHEMA_VERSION, data: runRecord() });
  });

  it('decode:信封 → ok;无 v → legacy;v>本端 → future', () => {
    expect(decodeArchiveValue(encodeArchiveRun(runRecord()))).toEqual({
      kind: 'ok',
      value: runRecord(),
      version: ARCHIVE_SCHEMA_VERSION,
    });
    expect(decodeArchiveValue(runRecord())).toEqual({ kind: 'legacy', value: runRecord() });
    expect(decodeArchiveValue({ v: 99, data: runRecord() })).toEqual({ kind: 'future', version: 99 });
  });

  it.each([
    ['非对象', 'str'],
    ['数组', []],
    ['null', null],
    ['有 v 没 data', { v: 1 }],
    ['v 非数字', { v: '1', data: {} }],
  ])('%s → corrupt', (_label, parsed) => {
    expect(decodeArchiveValue(parsed)).toEqual({ kind: 'corrupt' });
  });

  it('archiveRecordOf:能读 → 记录;读不懂 → null', () => {
    expect(archiveRecordOf(encodeArchiveRun(runRecord()))).toEqual(runRecord());
    expect(archiveRecordOf(runRecord())).toEqual(runRecord());
    expect(archiveRecordOf({ v: 99, data: runRecord() })).toBeNull();
    expect(archiveRecordOf('nope')).toBeNull();
  });
});
