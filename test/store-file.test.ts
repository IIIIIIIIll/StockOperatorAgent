// FileStore 单测:node fs 适配器 + os.tmpdir 子目录(设计 §5;RN 无模拟器,
// 以单测 + 类型检查覆盖,真机待验证)。语义断言同 store-gates/store-idb 约定;
// 覆盖落盘/读回、去重、新数组、replaceDatas、meta;测试后清理目录。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile as fsReadFile, readdir, rm, writeFile as fsWriteFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileStore, type FileFsAdapter } from '../src/store-file.ts';
import type { DailyBar } from '../src/store.ts';

function bars(dates: string[]): DailyBar[] {
  return dates.map((date) => ({ date, open: 1, close: 2, high: 3, low: 0.5, volume: 100 }));
}

/** node fs 适配器:readFile 缺文件返回 null(listDir 之前文件不存在时用)。 */
function nodeAdapter(baseDir: string): FileFsAdapter {
  return {
    async readFile(path) {
      try {
        return await fsReadFile(path, 'utf8');
      } catch {
        return null;
      }
    },
    async writeFile(path, data) {
      await fsWriteFile(path, data, 'utf8');
    },
    async listDir() {
      return readdir(baseDir);
    },
  };
}

let baseDir: string;
let store: FileStore;

beforeEach(async () => {
  baseDir = await mkdtemp(join(tmpdir(), 'soa-store-test-'));
  store = new FileStore(baseDir, nodeAdapter(baseDir));
});

afterEach(async () => {
  await store.flush(); // 等写队列排空再清理目录(避免与异步落盘竞争)
  await rm(baseDir, { recursive: true, force: true });
});

describe('FileStore 内存镜像语义(对齐 InMemoryStore/Store)', () => {
  it('F04 ready 失败清 memo:listDir 首调抛错 → 重试成功,写入照常落盘', async () => {
    let calls = 0;
    const flaky: FileFsAdapter = {
      ...nodeAdapter(baseDir),
      async listDir() {
        calls += 1;
        if (calls === 1) throw new Error('fs listDir boom');
        return readdir(baseDir);
      },
    };
    const s = new FileStore(baseDir, flaky);
    await expect(s.ready()).rejects.toThrow('fs listDir boom');
    await s.ready(); // 重试:拒绝未被永久缓存,hydrate 成功
    s.putStock({ ticker: 'T', name: 'n', overview: null, overviewLastUpdate: null, lastDataUpdate: null });
    await s.flush(); // 写队列照常排空
    expect(s.getStock('T')?.ticker).toBe('T');
  });

  it('F10:close 排空 pending 写(不丢已 ack 变更);幂等;close 后写穿不排队', async () => {
    const s = new FileStore(baseDir, nodeAdapter(baseDir));
    await s.ready();
    s.putStock({ ticker: 'T', name: 'n', overview: null, overviewLastUpdate: null, lastDataUpdate: null });
    s.addDatas('T', bars(['2026-01-01', '2026-01-02']));
    s.close(); // 立即返回;清理挂队列尾 —— 先排空 pending 写,不丢已 ack 变更
    s.close(); // 幂等
    await s.flush(); // 队列排空(含 close 清理),无悬挂 promise
    // 落盘已排空 → 新实例 hydrate 读回全部变更(旧实现 close 丢弃队列 → 部分/全丢)
    const s2 = new FileStore(baseDir, nodeAdapter(baseDir));
    await s2.ready();
    expect(s2.getStock('T')?.ticker).toBe('T');
    expect(s2.getDatas('T')).toHaveLength(2);
    // close 后 mutator:内存镜像仍同步更新(读面可用),写穿不排队 → 不落盘
    s.putStock({ ticker: 'B', name: 'n2', overview: null, overviewLastUpdate: null, lastDataUpdate: null });
    expect(s.getStock('B')?.ticker).toBe('B');
    await s.flush();
    const s3 = new FileStore(baseDir, nodeAdapter(baseDir));
    await s3.ready();
    expect(s3.getStock('B')).toBeNull(); // close 后写穿禁用 → B 未落盘
  });

  it('addDatas:增量去重(date<=last 拒绝) + lastDataUpdate 更新', async () => {
    await store.ready();
    expect(store.addDatas('T', bars(['2026-01-01', '2026-01-02']))).toBe(2);
    expect(store.addDatas('T', bars(['2026-01-01', '2026-01-02']))).toBe(0); // 全部重复 → 0 不写
    expect(store.getDatas('T')).toHaveLength(2);
    expect(store.addDatas('T', bars(['2026-01-02', '2026-01-03']))).toBe(1); // 部分新增
    expect(store.getDatas('T')).toHaveLength(3);
    store.putStock({ ticker: 'T', name: 'n', overview: null, overviewLastUpdate: null, lastDataUpdate: '2026-01-01' });
    store.addDatas('T', bars(['2026-01-03', '2026-01-04']));
    expect(store.getStock('T')?.lastDataUpdate).toBe('2026-01-04');
  });

  it('replaceDatas:空输入早退不清库;非空全量替换(旧行不残留)', async () => {
    await store.ready();
    store.putStock({ ticker: 'T', name: 'n', overview: null, overviewLastUpdate: null, lastDataUpdate: null });
    store.addDatas('T', bars(['2026-01-01']));
    expect(store.replaceDatas('T', [])).toBe(0);
    expect(store.getDatas('T')).toHaveLength(1); // 空输入不清库
    expect(store.replaceDatas('T', bars(['2026-02-01', '2026-02-02']))).toBe(2);
    const got = store.getDatas('T');
    expect(got).toHaveLength(2);
    expect(got[0].date).toBe('2026-02-01'); // 旧 01-01 不残留
    expect(store.getStock('T')?.lastDataUpdate).toBe('2026-02-02');
  });

  it('getDatas 返回新数组:外部改不影响镜像', async () => {
    await store.ready();
    store.addDatas('T', bars(['2026-01-01', '2026-01-02']));
    const got = store.getDatas('T');
    got[0].close = 999;
    expect(store.getDatas('T')).not.toBe(got);
    expect(store.getDatas('T')[0].close).toBe(2);
  });

  it('addPerformanceReports:按 report_date 去重', async () => {
    await store.ready();
    store.addPerformanceReports('T', [
      { report_date: '20260331', fields: { net_profit: 1 } },
      { report_date: '20260630', fields: { net_profit: 2 } },
    ]);
    expect(
      store.addPerformanceReports('T', [
        { report_date: '20260331', fields: { net_profit: 99 } }, // 重复
        { report_date: '20260930', fields: { net_profit: 3 } },
      ]),
    ).toBe(1);
    const reports = store.getPerformanceReports('T');
    expect(reports.map((r) => r.report_date)).toEqual(['20260331', '20260630', '20260930']);
    expect(reports[0].fields).toEqual({ net_profit: 1 });
  });
});

describe('FileStore 落盘/读回(跨实例 hydrate)', () => {
  it('mutator → flush → 文件真实存在,新实例读回同数据', async () => {
    await store.ready();
    store.putStock({
      ticker: '600036',
      name: '招商银行',
      overview: { latest_price: 38.8 },
      overviewLastUpdate: '2026-08-07',
      lastDataUpdate: '2026-08-14',
    });
    store.addDatas('600036', bars(['2026-08-13', '2026-08-14']));
    store.addPerformanceReports('600036', [{ report_date: '20260630', fields: { net_profit: 1 } }]);
    await store.flush();

    // 文件真实落盘(<ticker>.json 含 {stock,bars,reports})
    const raw = JSON.parse(await fsReadFile(join(baseDir, '600036.json'), 'utf8')) as {
      stock: { name: string };
      bars: DailyBar[];
      reports: Array<{ report_date: string }>;
    };
    expect(raw.stock.name).toBe('招商银行');
    expect(raw.bars).toHaveLength(2);
    expect(raw.reports).toHaveLength(1);

    const s2 = new FileStore(baseDir, nodeAdapter(baseDir));
    await s2.ready();
    expect(s2.getStock('600036')?.overview).toEqual({ latest_price: 38.8 });
    expect(s2.getStock('600036')?.lastDataUpdate).toBe('2026-08-14');
    expect(s2.getDatas('600036').map((x) => x.date)).toEqual(['2026-08-13', '2026-08-14']);
    expect(s2.getPerformanceReports('600036').map((r) => r.report_date)).toEqual(['20260630']);
  });

  it('replaceDatas 落盘:新实例只看到替换后数据', async () => {
    await store.ready();
    store.addDatas('T', bars(['2026-01-01']));
    store.replaceDatas('T', bars(['2026-02-01', '2026-02-02']));
    await store.flush();

    const s2 = new FileStore(baseDir, nodeAdapter(baseDir));
    await s2.ready();
    expect(s2.getDatas('T').map((x) => x.date)).toEqual(['2026-02-01', '2026-02-02']);
  });

  it('hk/us ticker 文件名往返:0700.HK(含点)与大写 AAPL 互不碰撞', async () => {
    // 旧链无任何港美夹具 → 这两类文件名(带 '.' 的后缀码机、大写美股码)正是
    // src/store-file.ts:8-13 重写的动机;不钉住就会静默回归
    await store.ready();
    store.replaceDatas('0700.HK', bars(['2026-08-13', '2026-08-14']));
    store.replaceDatas('AAPL', bars(['2026-08-13']));
    store.setMeta('yahoo-profile:0700.HK', '{"industry":"Internet Content"}');
    store.setMeta('yahoo-profile:AAPL', '{"industry":"Consumer Electronics"}');
    await store.flush();

    const s2 = new FileStore(baseDir, nodeAdapter(baseDir));
    await s2.ready();
    expect(s2.getDatas('0700.HK').map((x) => x.date)).toEqual(['2026-08-13', '2026-08-14']);
    expect(s2.getDatas('AAPL').map((x) => x.date)).toEqual(['2026-08-13']);
    expect(s2.getMeta('yahoo-profile:0700.HK')).toContain('Internet Content');
    expect(s2.getMeta('yahoo-profile:AAPL')).toContain('Consumer Electronics');
  });

  it('meta 落盘/读回(_meta.json 为 Record<string,string>)', async () => {
    await store.ready();
    store.setMeta('f10:600036', '【主要财务指标】\n净资产收益率: 15.2');
    store.setMeta('capital:600036', '总股本: 100000.0万股\n流通股本: 90000.0万股');
    await store.flush();

    const raw = JSON.parse(await fsReadFile(join(baseDir, '_meta.json'), 'utf8')) as Record<string, string>;
    expect(raw['f10:600036']).toContain('净资产收益率');
    expect(raw['capital:600036']).toContain('流通股本');

    const s2 = new FileStore(baseDir, nodeAdapter(baseDir));
    await s2.ready();
    expect(s2.getMeta('capital:600036')).toContain('流通股本');
    expect(s2.getMeta('missing')).toBeNull();
  });

  it('L4-5 同一批 setMeta 合并为一次 _meta.json 写入(最终态完整)', async () => {
    const base = nodeAdapter(baseDir);
    let metaWrites = 0;
    const counting: FileFsAdapter = {
      ...base,
      async writeFile(path, data) {
        if (path.endsWith('_meta.json')) metaWrites += 1;
        await base.writeFile(path, data);
      },
    };
    const s = new FileStore(baseDir, counting);
    await s.ready();
    for (let i = 0; i < 7; i++) s.setMeta(`k${i}`, `v${i}`);
    s.setMeta('k0', 'latest');
    await s.flush();
    expect(metaWrites).toBe(1);
    const raw = JSON.parse(await fsReadFile(join(baseDir, '_meta.json'), 'utf8')) as Record<string, string>;
    expect(raw).toMatchObject({ k0: 'latest', k1: 'v1', k6: 'v6' });
  });

  it('L4-5 写入进行中再次 setMeta 不会被合并吞掉(补写最终值)', async () => {
    const base = nodeAdapter(baseDir);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    let metaWrites = 0;
    const blocking: FileFsAdapter = {
      ...base,
      async writeFile(path, data) {
        if (path.endsWith('_meta.json')) {
          metaWrites += 1;
          if (metaWrites === 1) {
            started();
            await gate;
          }
        }
        await base.writeFile(path, data);
      },
    };
    const s = new FileStore(baseDir, blocking);
    await s.ready();
    s.setMeta('a', '1');
    await firstStarted;
    s.setMeta('b', '2'); // 第一笔写已进入 await,但尚未完成
    release();
    await s.flush();
    expect(metaWrites).toBe(2);
    const raw = JSON.parse(await fsReadFile(join(baseDir, '_meta.json'), 'utf8')) as Record<string, string>;
    expect(raw).toEqual({ a: '1', b: '2' });
  });

  // F1(评审 2026-11-08 ):ticker META 与 meta KV 曾共用 '<name>.json' 命名空间。
  // 美股 ticker 强制大写,大小写不敏感卷(Windows nsis / macOS dmg)上 'META.json'
  // 与 'meta.json' 是同一个文件 → 两边互相覆盖。现 meta 固定 '_meta.json'。
  it('F1:meta 写 _meta.json,与 ticker META 的 META.json 互不覆盖', async () => {
    await store.ready();
    store.putStock({ ticker: 'META', name: 'Meta Platforms', overview: null, overviewLastUpdate: null, lastDataUpdate: '2026-11-07' });
    store.addDatas('META', bars(['2026-11-06', '2026-11-07']));
    store.setMeta('soa:last-run', '{"hasDone":true}');
    await store.flush();

    expect((await readdir(baseDir)).sort()).toEqual(['META.json', '_meta.json']);
    const metaRaw = JSON.parse(await fsReadFile(join(baseDir, '_meta.json'), 'utf8')) as Record<string, string>;
    expect(metaRaw['soa:last-run']).toContain('hasDone');
    const tickerRaw = JSON.parse(await fsReadFile(join(baseDir, 'META.json'), 'utf8')) as { bars: DailyBar[] };
    expect(tickerRaw.bars).toHaveLength(2);

    // 重启后两边都还在
    const s2 = new FileStore(baseDir, nodeAdapter(baseDir));
    await s2.ready();
    expect(s2.getDatas('META')).toHaveLength(2);
    expect(s2.getMeta('soa:last-run')).toContain('hasDone');
  });

  it('F1 迁移:只有旧 meta.json 时照常读入,下次 setMeta 写新名且旧键保留', async () => {
    await fsWriteFile(join(baseDir, 'meta.json'), JSON.stringify({ 'f10:600036': '净资产收益率 15.2' }), 'utf8');
    const s1 = new FileStore(baseDir, nodeAdapter(baseDir));
    await s1.ready();
    expect(s1.getMeta('f10:600036')).toContain('净资产收益率');

    s1.setMeta('capital:600036', '总股本: 100000');
    await s1.flush();
    expect(await readdir(baseDir)).toContain('_meta.json');
    const raw = JSON.parse(await fsReadFile(join(baseDir, '_meta.json'), 'utf8')) as Record<string, string>;
    expect(raw['capital:600036']).toContain('总股本');
    expect(raw['f10:600036']).toContain('净资产收益率'); // 旧键随内存态一并落盘,未丢
  });

  it('F1 迁移:_meta.json 存在时压过遗留的 meta.json', async () => {
    await fsWriteFile(join(baseDir, 'meta.json'), JSON.stringify({ 'soa:last-run': 'legacy' }), 'utf8');
    await fsWriteFile(join(baseDir, '_meta.json'), JSON.stringify({ 'soa:last-run': 'current' }), 'utf8');
    const s1 = new FileStore(baseDir, nodeAdapter(baseDir));
    await s1.ready();
    expect(s1.getMeta('soa:last-run')).toBe('current');
  });
});

describe('FileStore 写队列错误隔离(决策 C:失败仅记录不阻断后续写)', () => {
  it('单 op 落盘失败 → 后续 op 继续,最终状态完整落盘', async () => {
    const base = nodeAdapter(baseDir);
    let failNext = true;
    const flaky = new FileStore(baseDir, {
      ...base,
      async writeFile(path, data) {
        if (failNext) {
          failNext = false;
          throw new Error('disk full');
        }
        await base.writeFile(path, data);
      },
    });
    await flaky.ready();
    flaky.addDatas('T', bars(['2026-01-01'])); // op1 → 写文件失败
    flaky.addDatas('T', bars(['2026-01-02'])); // op2 → 写文件成功
    await flaky.flush();
    // 内存镜像不受落盘失败影响(同步语义,与 InMemoryStore 一致)
    expect(flaky.getDatas('T').map((x) => x.date)).toEqual(['2026-01-01', '2026-01-02']);
    // op2 的整文件重写(执行时读内存最新态)把 op1 的数据一并落盘 → 跨实例读回完整
    const s2 = new FileStore(baseDir, nodeAdapter(baseDir));
    await s2.ready();
    expect(s2.getDatas('T').map((x) => x.date)).toEqual(['2026-01-01', '2026-01-02']);
  });

  it('R4-28 `_meta` ticker 被拒时记 persistError,内存/磁盘分叉可见', async () => {
    await store.ready();
    store.putStock({ ticker: '_meta', name: 'x', overview: null, overviewLastUpdate: null, lastDataUpdate: null });
    expect(store.getStock('_meta')?.name).toBe('x'); // 内存镜像仍同步更新
    await store.flush();
    expect(store.getLastPersistError()).toContain('_meta'); // 旧实现只 logError,此处恒 null
    expect(await readdir(baseDir)).not.toContain('_meta.json');

    const s2 = new FileStore(baseDir, nodeAdapter(baseDir));
    await s2.ready();
    expect(s2.getStock('_meta')).toBeNull(); // 重启后不在盘上
  });

  it('R5-14 大小写变体 `_META`/`_Meta` 同样被拒（不产生与 _meta.json 冲突的文件）', async () => {
    for (const ticker of ['_META', '_Meta']) {
      store.putStock({ ticker, name: 'x', overview: null, overviewLastUpdate: null, lastDataUpdate: null });
      await store.flush();
      expect(store.getLastPersistError()).toContain(ticker);
      expect((await readdir(baseDir)).map((n) => n.toLowerCase())).not.toContain('_meta.json');
    }
  });

  it('R5-13:meta 写失败期间新 setMeta 的版本会被补写落盘', async () => {
    const base = nodeAdapter(baseDir);
    const gate = Promise.withResolvers<void>();
    let metaWrites = 0;
    const flaky = new FileStore(baseDir, {
      ...base,
      async writeFile(path, data) {
        if (path.endsWith('_meta.json')) {
          metaWrites += 1;
          if (metaWrites === 1) {
            await gate.promise;
            throw new Error('disk full');
          }
        }
        await base.writeFile(path, data);
      },
    });
    await flaky.ready();
    flaky.setMeta('a', '1');
    await vi.waitFor(() => expect(metaWrites).toBe(1));
    flaky.setMeta('b', '2'); // 在飞写期间到达（metaWriteScheduled 已 true）
    gate.resolve();
    await flaky.flush();
    expect(metaWrites).toBe(2);
    const raw = JSON.parse(await fsReadFile(join(baseDir, '_meta.json'), 'utf8')) as Record<string, string>;
    expect(raw).toEqual({ a: '1', b: '2' });
    expect(flaky.getLastPersistError()).toBeNull(); // 补写成功清掉失败记账
  });

  // CR-28:写穿透失败不再只有日志 —— 诊断面暴露最近错误,下次成功写入清除。
  it('CR-28:落盘失败暴露 getLastPersistError,下次成功写入清除', async () => {
    const base = nodeAdapter(baseDir);
    let failNow = true;
    const flaky = new FileStore(baseDir, {
      ...base,
      async writeFile(path, data) {
        if (failNow) {
          failNow = false;
          throw new Error('disk full');
        }
        await base.writeFile(path, data);
      },
    });
    await flaky.ready();
    flaky.addDatas('T', bars(['2026-01-01']));
    await flaky.flush();
    expect(flaky.getLastPersistError()).toContain('disk full');
    flaky.addDatas('T', bars(['2026-01-02']));
    await flaky.flush();
    expect(flaky.getLastPersistError()).toBeNull();
  });
});

describe('FileStore 读侧失败信号(§3 未验项:getLastLoadError)', () => {
  it('健康库返回 null(不是空串)', async () => {
    store.addDatas('T', bars(['2026-01-01']));
    await store.flush();
    const s2 = new FileStore(baseDir, nodeAdapter(baseDir));
    await s2.ready();
    expect(s2.getLastLoadError()).toBeNull();
    expect(s2.getDatas('T')).toHaveLength(1);
  });

  it('损坏 ticker 文件:记录文件名,且不阻断其余文件加载', async () => {
    store.addDatas('HEALTHY', bars(['2026-01-01']));
    store.addDatas('BROKEN', bars(['2026-01-02']));
    await store.flush();
    await fsWriteFile(join(baseDir, 'BROKEN.json'), '{"stock":', 'utf8');

    const s2 = new FileStore(baseDir, nodeAdapter(baseDir));
    await s2.ready();
    // 单文件容错仍在(这是本信号存在的理由:坏文件被跳过后看起来像新股票)
    expect(s2.getDatas('HEALTHY')).toHaveLength(1);
    expect(s2.getDatas('BROKEN')).toEqual([]);
    expect(s2.getLastLoadError()).toContain('BROKEN.json');
    expect(s2.getLastLoadError()).not.toContain('HEALTHY.json');
  });

  it('多个坏文件 + 损坏 meta 逐条累积', async () => {
    store.addDatas('A', bars(['2026-01-01']));
    store.addDatas('B', bars(['2026-01-02']));
    store.setMeta('k', 'v');
    await store.flush();
    await fsWriteFile(join(baseDir, 'A.json'), 'nope', 'utf8');
    await fsWriteFile(join(baseDir, 'B.json'), 'nope', 'utf8');
    await fsWriteFile(join(baseDir, '_meta.json'), 'nope', 'utf8');

    const s2 = new FileStore(baseDir, nodeAdapter(baseDir));
    await s2.ready();
    const err = s2.getLastLoadError();
    expect(err).toContain('A.json');
    expect(err).toContain('B.json');
    expect(err).toContain('_meta.json');
  });

  // B3(1.0.0 评审):hydrate 只在 ready() 跑一次,而控制器每个 done 都重读
  // getLastLoadError —— 写成功不清的话,一次坏文件会把此后每一轮分析都标成
  // 「数据损坏」。粒度是文件(写 A 只清 A),否则会掩盖别的股票仍坏着。
  it('写成功后只清该股票的读侧记账,其余坏文件仍保留', async () => {
    store.addDatas('A', bars(['2026-01-01']));
    store.addDatas('B', bars(['2026-01-02']));
    await store.flush();
    await fsWriteFile(join(baseDir, 'A.json'), 'nope', 'utf8');
    await fsWriteFile(join(baseDir, 'B.json'), 'nope', 'utf8');

    const s2 = new FileStore(baseDir, nodeAdapter(baseDir));
    await s2.ready();
    expect(s2.getLastLoadError()).toContain('A.json');
    expect(s2.getLastLoadError()).toContain('B.json');

    // 重新采集 A → 该文件被内存镜像整文件覆盖,警告已兑现
    s2.addDatas('A', bars(['2026-01-03']));
    await s2.flush();
    expect(s2.getLastLoadError()).not.toContain('A.json');
    expect(s2.getLastLoadError()).toContain('B.json');

    s2.addDatas('B', bars(['2026-01-04']));
    await s2.flush();
    expect(s2.getLastLoadError()).toBeNull();
  });

  it('文件修好后重新 hydrate 清回 null(每次从磁盘重新推导,不复用旧结果)', async () => {
    store.addDatas('T', bars(['2026-01-01']));
    await store.flush();
    const good = await fsReadFile(join(baseDir, 'T.json'), 'utf8');
    await fsWriteFile(join(baseDir, 'T.json'), 'broken', 'utf8');

    const s2 = new FileStore(baseDir, nodeAdapter(baseDir));
    await s2.ready();
    expect(s2.getLastLoadError()).toContain('T.json');

    await fsWriteFile(join(baseDir, 'T.json'), good, 'utf8');
    const s3 = new FileStore(baseDir, nodeAdapter(baseDir));
    await s3.ready();
    expect(s3.getLastLoadError()).toBeNull();
    expect(s3.getDatas('T')).toHaveLength(1);
  });

  it('R5-15:损坏的 _meta.json 写成功后清 readFailures，不再永久报旧错', async () => {
    store.addDatas('A', bars(['2026-01-01']));
    await store.flush();
    await fsWriteFile(join(baseDir, '_meta.json'), 'nope', 'utf8');

    const s2 = new FileStore(baseDir, nodeAdapter(baseDir));
    await s2.ready();
    expect(s2.getLastLoadError()).toContain('_meta.json');

    s2.setMeta('k', 'v');
    await s2.flush();
    expect(s2.getLastLoadError()).toBeNull();
  });

  it('ready 失败(整库不可读)时返回 null —— 拒绝已直接抛出,不重复记账', async () => {
    const base = nodeAdapter(baseDir);
    const s2 = new FileStore(baseDir, {
      ...base,
      async listDir() {
        throw new Error('EACCES: 目录不可读');
      },
    });
    await expect(s2.ready()).rejects.toThrow('EACCES');
    expect(s2.getLastLoadError()).toBeNull();
  });
});

describe('FileStore × CR-25:volume null 跨 JSON 落盘可耐久', () => {
  it('null 落盘读回仍为 null(不被 JSON 变 0,也不被 hydrate 丢弃)', async () => {
    const s = new FileStore(baseDir, nodeAdapter(baseDir));
    await s.ready();
    // 停牌/半日市:量未知。NaN 经 JSON.stringify 会变 null,故 null 是唯一耐久表示
    const unknown: DailyBar[] = [
      { date: '2026-08-21', open: 10, close: 10, high: 10, low: 10, volume: null, amount: null },
      { date: '2026-08-22', open: 10, close: 10, high: 10, low: 10, volume: 0, amount: null },
    ];
    s.addDatas('T', unknown);
    await s.flush();
    const raw = JSON.parse(await fsReadFile(join(baseDir, 'T.json'), 'utf8')) as { bars: DailyBar[] };
    expect(raw.bars.map((b) => b.volume)).toEqual([null, 0]); // 未知与真零成交可区分
    const s2 = new FileStore(baseDir, nodeAdapter(baseDir));
    await s2.ready();
    const back = s2.getDatas('T');
    expect(back.map((b) => b.volume)).toEqual([null, 0]);
  });
});
