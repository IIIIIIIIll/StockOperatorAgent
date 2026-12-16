// IdbStore 单测:fake-indexeddb 注入 factory(设计 §5/§7 决策 C)。
// 语义断言对齐 store-gates.test.ts 既有约定(addDatas 去重 / replaceDatas 空
// 早退 / 新数组 / 业绩去重 / meta);跨实例持久化覆盖 hydrate。
import { describe, expect, it } from 'vitest';
import 'fake-indexeddb/auto'; // 安装 globalThis.indexedDB/IDBKeyRange(fake-indexeddb 6.2.5)
import { IDBFactory } from 'fake-indexeddb';
import { IdbStore, type IdbDatabaseLike, type IdbFactoryLike, type IdbObjectStoreLike, type IdbOpenRequestLike, type IdbRequestLike, type IdbTransactionLike } from '../src/store-idb.ts';
import type { DailyBar } from '../src/store.ts';

function bars(dates: string[]): DailyBar[] {
  return dates.map((date) => ({ date, open: 1, close: 2, high: 3, low: 0.5, volume: 100 }));
}

const dbName = 'soa-store-test';

/** 每用例独立 factory(互不串库);同 factory 同库名 = 跨实例共享同一落盘。
 *  根 tsconfig 带 DOM lib 后 fake-indexeddb 的 IDBFactory 不再结构匹配
 *  手写 IdbFactoryLike(仅测试面差异,运行时不变),统一经此适配。 */
function makeIdbFactory(): IdbFactoryLike {
  return new (IDBFactory as unknown as new () => IdbFactoryLike)();
}

function newStore(factory: IdbFactoryLike = makeIdbFactory()): IdbStore {
  return new IdbStore(factory, dbName);
}

/** F04:首次 open 抛错(factory.open 同步抛 → openDb Promise 拒绝),此后正常。 */
function flakyFactory(): IdbFactoryLike {
  const real = makeIdbFactory();
  let failures = 1;
  return {
    open(name, version) {
      if (failures > 0) {
        failures -= 1;
        throw new Error('IndexedDB blocked (fake)');
      }
      return real.open(name, version);
    },
  };
}

/** R4-27:首次 open 只触 onblocked(永不 success),之后走真实 factory。 */
function blockedOnceFactory(): IdbFactoryLike {
  const real = makeIdbFactory();
  let blocked = true;
  return {
    open(name, version) {
      if (!blocked) return real.open(name, version);
      blocked = false;
      const req = {
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
        onblocked: null,
        error: null,
        result: undefined,
      } as unknown as IdbOpenRequestLike & { onblocked: ((ev: unknown) => void) | null };
      queueMicrotask(() => req.onblocked?.(null));
      return req;
    },
  };
}

/** L4-3:首次 readwrite 事务 abort(不写入真实 DB),之后事务委派真实 IDB。
 *  用于验证 delta 写失败后,后续成功写能把内存中所有 bar 全量补落盘。 */
function failFirstWriteFactory(): IdbFactoryLike {
  const real = makeIdbFactory();
  let failedWrite = false;
  const failingTx = (): IdbTransactionLike => {
    const doneReq = <T,>(result: T): IdbRequestLike<T> => {
      const req: IdbRequestLike<T> = { onsuccess: null, onerror: null, result, error: null };
      queueMicrotask(() => req.onsuccess?.(null as unknown as Event));
      return req;
    };
    const stubStore: IdbObjectStoreLike = {
      put: () => doneReq(null),
      delete: () => doneReq(null),
      getAll: () => doneReq<unknown[]>([]),
    };
    const tx: IdbTransactionLike = {
      objectStore: () => stubStore,
      oncomplete: null,
      onerror: null,
      onabort: null,
      error: null,
    };
    setTimeout(() => tx.onerror?.(null as unknown as Event), 0);
    return tx;
  };
  return {
    open(name, version) {
      const realReq = real.open(name, version);
      let wrappedDb: IdbDatabaseLike | null = null;
      const wrapDb = (db: IdbDatabaseLike): IdbDatabaseLike => {
        if (wrappedDb) return wrappedDb;
        wrappedDb = {
          objectStoreNames: db.objectStoreNames,
          createObjectStore: (n, o) => db.createObjectStore(n, o),
          close: () => db.close(),
          transaction(names, mode) {
            if (mode === 'readwrite' && !failedWrite) {
              failedWrite = true;
              return failingTx();
            }
            return db.transaction(names, mode);
          },
        };
        return wrappedDb;
      };
      return new Proxy(realReq, {
        get(target, prop) {
          const value = Reflect.get(target, prop) as unknown;
          return prop === 'result' ? wrapDb(value as IdbDatabaseLike) : value;
        },
        set(target, prop, value) {
          return Reflect.set(target, prop, value);
        },
      });
    },
  };
}

describe('IdbStore 内存镜像语义(对齐 InMemoryStore/Store)', () => {
  it('F04 ready 打开失败清 memo:首次 reject → 重试成功,写入照常落盘', async () => {
    const s = newStore(flakyFactory());
    await expect(s.ready()).rejects.toThrow('IndexedDB blocked (fake)');
    await s.ready(); // 重试:拒绝未被永久缓存,新 open 成功
    s.putStock({ ticker: 'T', name: 'n', overview: null, overviewLastUpdate: null, lastDataUpdate: null });
    await s.flush(); // 写穿透队列照常排空
    expect(s.getStock('T')?.ticker).toBe('T');
  });

  it('addDatas:增量去重(date<=last 拒绝) + lastDataUpdate 更新', async () => {
    const s = newStore();
    await s.ready();
    s.putStock({ ticker: 'T', name: 'n', overview: null, overviewLastUpdate: null, lastDataUpdate: null });
    expect(s.addDatas('T', bars(['2026-01-01', '2026-01-02']))).toBe(2);
    expect(s.getDatas('T')).toHaveLength(2);
    expect(s.addDatas('T', bars(['2026-01-01', '2026-01-02']))).toBe(0); // 全部重复 → 0 不写
    expect(s.getDatas('T')).toHaveLength(2);
    expect(s.addDatas('T', bars(['2026-01-02', '2026-01-03']))).toBe(1); // 部分新增
    expect(s.getDatas('T')).toHaveLength(3);
    expect(s.getStock('T')?.lastDataUpdate).toBe('2026-01-03');
  });

  it('L4-3 addDatas 事务失败后,后续成功写全量补落盘(重载后不丢)', async () => {
    const factory = failFirstWriteFactory();
    const a = newStore(factory);
    await a.ready();
    a.addDatas('T', bars(['2026-01-01', '2026-01-02']));
    await a.flush();
    expect(a.getLastPersistError()).not.toBeNull(); // op1 readwrite 事务失败
    a.addDatas('T', bars(['2026-01-03']));
    await a.flush();
    expect(a.getLastPersistError()).toBeNull(); // op2 成功写清掉该 ticker 记账

    const b = newStore(factory);
    await b.ready();
    // 关键断言落在磁盘重载(旧 delta-only 实现下 B 只能看到 2026-01-03)
    expect(b.getDatas('T').map((x) => x.date)).toEqual(['2026-01-01', '2026-01-02', '2026-01-03']);
  });

  it('L4-4 hydrate 后 bars 不带多余的 ticker 主键键', async () => {
    const factory = makeIdbFactory();
    const a = newStore(factory);
    await a.ready();
    const input = bars(['2026-01-01']);
    a.addDatas('T', input);
    await a.flush();

    const b = newStore(factory);
    await b.ready();
    expect(b.getDatas('T')).toEqual(input);
    expect('ticker' in b.getDatas('T')[0]).toBe(false);
  });

  it('R4-27 openBlocked 时 ready 拒绝(不永久挂起),重试成功', async () => {
    const s = newStore(blockedOnceFactory());
    await expect(s.ready()).rejects.toThrow(/blocked/i);
    await s.ready(); // 拒绝不入 memo,重试走第二次 open
    s.addDatas('T', bars(['2026-01-01']));
    await s.flush();
    expect(s.getDatas('T').map((x) => x.date)).toEqual(['2026-01-01']);
  });

  it('R4-27 打开成功后注册 onversionchange:其他标签页升级时关闭旧连接', async () => {
    let closeCalls = 0;
    const stubStore = (): IdbObjectStoreLike => ({
      put: () => ({ onsuccess: null, onerror: null, result: null, error: null }),
      delete: () => ({ onsuccess: null, onerror: null, result: null, error: null }),
      getAll: () => {
        const req: IdbRequestLike<unknown[]> = { onsuccess: null, onerror: null, result: [], error: null };
        queueMicrotask(() => req.onsuccess?.(null as unknown as Event));
        return req;
      },
    });
    const stubTx = (): IdbTransactionLike => {
      const tx: IdbTransactionLike = {
        objectStore: () => stubStore(),
        oncomplete: null,
        onerror: null,
        onabort: null,
        error: null,
      };
      setTimeout(() => tx.oncomplete?.(null as unknown as Event), 0);
      return tx;
    };
    const stubDb = {
      objectStoreNames: { contains: () => false },
      createObjectStore: () => stubStore(),
      transaction: () => stubTx(),
      close: () => {
        closeCalls += 1;
      },
      onversionchange: null as ((ev: unknown) => void) | null,
    } as IdbDatabaseLike & { onversionchange: ((ev: unknown) => void) | null };
    let opens = 0;
    const factory: IdbFactoryLike = {
      open() {
        opens += 1;
        const req: IdbOpenRequestLike = {
          onupgradeneeded: null,
          onsuccess: null,
          onerror: null,
          result: stubDb,
          error: null,
        };
        queueMicrotask(() => req.onsuccess?.(null as unknown as Event));
        return req;
      },
    };
    const s = new IdbStore(factory, 'soa-versionchange-test');
    await s.ready();
    expect(typeof stubDb.onversionchange).toBe('function');
    stubDb.onversionchange?.(null);
    expect(closeCalls).toBe(1);
    // R5-08：versionchange 后 memo 必须清空 —— 后续写重新 open，而不是拿已关闭句柄。
    s.setMeta('k', 'v');
    await s.flush();
    expect(opens).toBe(2);
  });

  it('replaceDatas:空输入早退不清库;非空全量替换(旧行不残留)', async () => {
    const s = newStore();
    await s.ready();
    s.putStock({ ticker: 'T', name: 'n', overview: null, overviewLastUpdate: null, lastDataUpdate: null });
    s.addDatas('T', bars(['2026-01-01']));
    expect(s.replaceDatas('T', [])).toBe(0);
    expect(s.getDatas('T')).toHaveLength(1); // 空输入不清库
    expect(s.replaceDatas('T', bars(['2026-02-01', '2026-02-02']))).toBe(2);
    const got = s.getDatas('T');
    expect(got).toHaveLength(2);
    expect(got[0].date).toBe('2026-02-01'); // 旧 01-01 不残留
    expect(s.getStock('T')?.lastDataUpdate).toBe('2026-02-02');
  });

  it('getDatas 返回新数组:外部改不影响镜像', async () => {
    const s = newStore();
    await s.ready();
    s.addDatas('T', bars(['2026-01-01', '2026-01-02']));
    const got = s.getDatas('T');
    got[0].close = 999;
    expect(s.getDatas('T')).not.toBe(got);
    expect(s.getDatas('T')[0].close).toBe(2);
  });

  it('addPerformanceReports:按 report_date 去重', async () => {
    const s = newStore();
    await s.ready();
    s.addPerformanceReports('T', [
      { report_date: '20260331', fields: { net_profit: 1 } },
      { report_date: '20260630', fields: { net_profit: 2 } },
    ]);
    expect(
      s.addPerformanceReports('T', [
        { report_date: '20260331', fields: { net_profit: 99 } }, // 重复
        { report_date: '20260930', fields: { net_profit: 3 } },
      ]),
    ).toBe(1);
    const reports = s.getPerformanceReports('T');
    expect(reports.map((r) => r.report_date)).toEqual(['20260331', '20260630', '20260930']);
    expect(reports[0].fields).toEqual({ net_profit: 1 });
  });

  it('meta get/set', async () => {
    const s = newStore();
    await s.ready();
    expect(s.getMeta('x')).toBeNull();
    s.setMeta('x', 'v');
    expect(s.getMeta('x')).toBe('v');
  });
});

describe('IdbStore 跨实例持久化(hydrate)', () => {
  it('flush 后新实例(同 factory/库名)hydrate 同数据', async () => {
    const factory = makeIdbFactory();
    const a = newStore(factory);
    await a.ready();
    a.putStock({
      ticker: '600036',
      name: '招商银行',
      overview: { latest_price: 38.8 },
      overviewLastUpdate: '2026-08-07',
      lastDataUpdate: '2026-08-14',
    });
    a.addDatas('600036', bars(['2026-08-13', '2026-08-14']));
    a.addPerformanceReports('600036', [{ report_date: '20260630', fields: { net_profit: 1 } }]);
    a.setMeta('f10:600036', '【主要财务指标】\n净资产收益率: 15.2');
    await a.flush();

    const b = newStore(factory);
    await b.ready();
    expect(b.getStock('600036')?.name).toBe('招商银行');
    expect(b.getStock('600036')?.overview).toEqual({ latest_price: 38.8 });
    expect(b.getStock('600036')?.lastDataUpdate).toBe('2026-08-14');
    expect(b.getDatas('600036').map((x) => x.date)).toEqual(['2026-08-13', '2026-08-14']);
    expect(b.getPerformanceReports('600036').map((r) => r.report_date)).toEqual(['20260630']);
    expect(b.getMeta('f10:600036')).toContain('净资产收益率');
  });

  it('replaceDatas 持久化:旧行落盘清除,新实例只看到替换后数据', async () => {
    const factory = makeIdbFactory();
    const a = newStore(factory);
    await a.ready();
    a.addDatas('T', bars(['2026-01-01']));
    a.replaceDatas('T', bars(['2026-02-01', '2026-02-02']));
    await a.flush();

    const b = newStore(factory);
    await b.ready();
    expect(b.getDatas('T').map((x) => x.date)).toEqual(['2026-02-01', '2026-02-02']);
  });
});

describe('IdbStore 写穿透队列(决策 C:失败仅记录不阻断后续写)', () => {
  it('单 op 落盘失败(事务 abort)→ 后续 op 继续执行,内存镜像不受影响', async () => {
    // 手工 stub factory:readonly(hydrate)恒成功;首个 readwrite 事务 abort,之后成功。
    // put 调用数即「op 确实执行」证据——op1 失败若阻断队列,op2 的 put 不会发生。
    let failNextTx = true;
    const puts: unknown[] = [];
    const stubRequest = <T,>(result: T): IdbRequestLike<T> => {
      const req: IdbRequestLike<T> = { onsuccess: null, onerror: null, result, error: null };
      queueMicrotask(() => req.onsuccess?.(null as unknown as Event));
      return req;
    };
    const stubStore = (): IdbObjectStoreLike => ({
      put(value) {
        puts.push(value);
        return stubRequest(null);
      },
      delete() {
        return stubRequest(null);
      },
      getAll() {
        return stubRequest<unknown[]>([]);
      },
    });
    const stubTx = (mode?: string): IdbTransactionLike => {
      const tx: IdbTransactionLike = {
        objectStore: () => stubStore(),
        oncomplete: null,
        onerror: null,
        onabort: null,
        error: null,
      };
      // macrotask:须在 txDone 同步赋值 oncomplete/onerror 之后再触发
      setTimeout(() => {
        if (mode === 'readwrite' && failNextTx) {
          failNextTx = false;
          tx.onerror?.(null as unknown as Event);
        } else {
          tx.oncomplete?.(null as unknown as Event);
        }
      }, 0);
      return tx;
    };
    const stubDb: IdbDatabaseLike = {
      objectStoreNames: { contains: () => false },
      createObjectStore: () => stubStore(),
      transaction: (_names: string | string[], mode?: string) => stubTx(mode),
      close() {},
    };
    const factory: IdbFactoryLike = {
      open() {
        const req: IdbOpenRequestLike = {
          onsuccess: null,
          onerror: null,
          onupgradeneeded: null,
          result: stubDb,
          error: null,
        };
        queueMicrotask(() => req.onsuccess?.(null as unknown as Event));
        return req;
      },
    };

    const s = new IdbStore(factory, 'soa-queue-fail-test');
    await s.ready(); // hydrate 走 readonly 事务,恒成功
    s.addDatas('T', bars(['2026-01-01', '2026-01-02'])); // op1 → readwrite 事务 abort → 落盘失败
    s.addDatas('T', bars(['2026-01-03', '2026-01-04'])); // op2 → 事务成功
    await s.flush();
    // 内存镜像不受落盘失败影响(同步语义,与 InMemoryStore 一致)
    expect(s.getDatas('T').map((x) => x.date)).toEqual(['2026-01-01', '2026-01-02', '2026-01-03', '2026-01-04']);
    // op1 失败后 op2 仍执行(每次按内存全量重写:op1 4 条 + op2 4 条)
    expect(puts).toHaveLength(8);
  });
});

describe('IdbStore close() 排空写穿队列(close 不丢 pending 写)', () => {
  it('enqueue 后立即 close(不显式 flush)→ 未落盘写全部已提交,新实例 hydrate 可见', async () => {
    const factory = makeIdbFactory();
    const a = newStore(factory);
    await a.ready();
    a.putStock({
      ticker: '600036',
      name: '招商银行',
      overview: { latest_price: 38.8 },
      overviewLastUpdate: '2026-08-07',
      lastDataUpdate: '2026-08-14',
    });
    a.addDatas('600036', bars(['2026-08-13', '2026-08-14']));
    a.setMeta('k', 'v');
    // replaceDatas 的落盘 op 在执行时读 bars 内存镜像:close 若先清内存则写 0 行丢数据
    a.replaceDatas('T2', bars(['2026-09-01', '2026-09-02']));
    a.close(); // 无显式 flush;close 实现:清理挂队列尾(先排空 pending 写再清理/关连接)
    await a.flush(); // 队列尾 = close 清理任务;resolve 即 pending 写已提交 + 连接已关
    expect(a.getDatas('T2')).toHaveLength(0); // 清理已随队列执行:内存镜像已清

    const b = newStore(factory);
    await b.ready();
    expect(b.getStock('600036')?.name).toBe('招商银行');
    expect(b.getDatas('600036').map((x) => x.date)).toEqual(['2026-08-13', '2026-08-14']);
    expect(b.getMeta('k')).toBe('v');
    expect(b.getDatas('T2').map((x) => x.date)).toEqual(['2026-09-01', '2026-09-02']);
  });

  it('close 后 enqueue 被阻止:close 之后的改动不再落盘', async () => {
    const factory = makeIdbFactory();
    const a = newStore(factory);
    await a.ready();
    a.close();
    await a.flush();
    a.putStock({
      ticker: 'B',
      name: '复活',
      overview: { latest_price: 1 },
      overviewLastUpdate: '2026-08-07',
      lastDataUpdate: '2026-08-14',
    }); // close 后:enqueue no-op(写穿禁用)
    a.addDatas('B', bars(['2026-08-13']));
    const b = newStore(factory);
    await b.ready();
    expect(b.getStock('B')).toBeNull();
    expect(b.getDatas('B')).toHaveLength(0);
  });
});
