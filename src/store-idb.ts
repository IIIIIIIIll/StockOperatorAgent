// IndexedDB 仓储 —— web 端 StoreLike 持久化后端(设计 §7 决策 C,禁止更改)
// 语义对齐 InMemoryStore/Store:addDatas 拒绝 date <= lastDataUpdate;业绩按
// report_date 去重;replaceDatas 全量替换(空输入早退不清库);getDatas 返回新数组。
// 架构:自维护内存镜像同步读 + 写穿透队列(Promise 链串行落盘,写序保证;
// 崩溃丢最近写入可接受——采集即落盘)。mutator 同步更新内存 → enqueue 落盘,
// 同步方法内不做任何异步等待;getters 同步读内存副本。
import type { DailyBar, PerformanceReport, StockRecord, StoreLike } from './store.ts';
import { mergeDailyBars, unionDailyBars } from './dailyBars.ts';
import { error as logError } from './log.ts';

// ─── IndexedDB 最小类型面(R-12:单源在 src/idbUtil.ts)─────────────────────
import {
  requestResult,
  txDone,
  type IdbDatabaseLike,
  type IdbFactoryLike,
  type IdbKeyRangeLike,
  type IdbObjectStoreLike,
  type IdbOpenRequestLike,
  type IdbRequestLike,
  type IdbTransactionLike,
} from './idbUtil.ts';

// 保持既有 import 路径(测试按 ../src/store-idb.ts 取类型)。
export type {
  IdbDatabaseLike,
  IdbFactoryLike,
  IdbKeyRangeLike,
  IdbObjectStoreLike,
  IdbOpenRequestLike,
  IdbRequestLike,
  IdbTransactionLike,
};

// ts/ 为 node-only lib(根 tsconfig lib=ES2024+DOM,见 src/log.ts 注释;app/ 亦
// 带 DOM lib)——不 declare global
// (双 tsconfig 冲突),运行时经 globalThis 探针取浏览器/fake-indexeddb 全局
// (同 runner.ts `location` 探针、log.ts 环境全局先例)。
interface IdbKeyRangeCtorLike {
  bound(lower: unknown, upper: unknown, lowerOpen?: boolean, upperOpen?: boolean): IdbKeyRangeLike;
}

function globalIndexedDB(): IdbFactoryLike | undefined {
  // SAFETY: 运行时探针 —— globalThis 在 node/Rn 无 indexedDB 类型,只读可选字段;
  // 浏览器/fake-indexeddb 的实现结构上满足 IdbFactoryLike。
  return (globalThis as unknown as { indexedDB?: IdbFactoryLike }).indexedDB;
}

function globalIDBKeyRange(): IdbKeyRangeCtorLike {
  // SAFETY: 同上探针;缺失时下面显式抛错,不会把 undefined 当构造器用。
  const range = (globalThis as unknown as { IDBKeyRange?: IdbKeyRangeCtorLike }).IDBKeyRange;
  if (!range) throw new Error('IDBKeyRange 不可用:浏览器/fake-indexeddb 全局缺失');
  return range;
}

// ─── DB 结构与 Promise 包装 ──────────────────────────────────────────────
// 表结构与 Store SCHEMA 对齐(stocks/daily_bars/performance_reports/meta)。
const DB_VERSION = 1;
const STORES: Array<[string, string | string[]]> = [
  ['stocks', 'ticker'],
  ['daily_bars', ['ticker', 'date']],
  ['performance_reports', ['ticker', 'report_date']],
  ['meta', 'key'],
];

type IdbOpenRequestWithBlocked = IdbOpenRequestLike & {
  onblocked?: ((ev: unknown) => void) | null;
};
type IdbDatabaseWithVersionChange = IdbDatabaseLike & {
  onversionchange?: ((ev: unknown) => void) | null;
};

function openDb(
  factory: IdbFactoryLike | undefined,
  dbName: string,
  onVersionChange?: () => void,
): Promise<IdbDatabaseLike> {
  return new Promise<IdbDatabaseLike>((resolve, reject) => {
    if (!factory) {
      reject(new Error('IndexedDB 不可用:web 外无 indexedDB 全局(测试需注入 fake-indexeddb factory)'));
      return;
    }
    const req = factory.open(dbName, DB_VERSION) as IdbOpenRequestWithBlocked;
    let settled = false;
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const [name, keyPath] of STORES) {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath });
      }
    };
    req.onblocked = () => {
      if (settled) return;
      settled = true;
      reject(new Error('IndexedDB open blocked:升级被其他标签页阻塞(请关闭其他窗口后重试)'));
    };
    req.onsuccess = () => {
      const db = req.result as IdbDatabaseWithVersionChange;
      if (settled) {
        // blocked 已拒绝(ready 会清 memo 重试)—— 迟到的连接立即关闭,避免泄漏。
        try {
          db.close();
        } catch {
          /* 关闭失败不阻断重试 */
        }
        return;
      }
      settled = true;
      db.onversionchange = () => {
        try {
          db.close();
        } catch {
          /* 旧连接关闭失败不阻断其他标签页升级 */
        }
        // R5-08:连接被其他标签页升级关闭后必须清 memo —— 旧实现只 close,
        // 后续 ready()/open() 拿回已关闭句柄,所有写事务失败直到刷新页面。
        onVersionChange?.();
      };
      resolve(db);
    };
    req.onerror = () => {
      if (settled) return;
      settled = true;
      reject(req.error ?? new Error('IndexedDB open failed'));
    };
  });
}

async function getAllRows(db: IdbDatabaseLike, storeName: string): Promise<unknown[]> {
  const tx = db.transaction(storeName, 'readonly');
  const rows = await requestResult(tx.objectStore(storeName).getAll());
  await txDone(tx);
  return rows;
}

export class IdbStore implements StoreLike {
  private stocks = new Map<string, StockRecord>();
  private bars = new Map<string, DailyBar[]>();
  private reports = new Map<string, PerformanceReport[]>();
  /** P2（评审 2026-11-21）：ready() 之前的日K写按 ticker 记语义 —— append 可与
   *  磁盘历史并集，replace 使磁盘历史按语义作废。 */
  private readonly preReadyBars = new Map<string, 'append' | 'replace'>();
  private hydrated = false;
  private meta = new Map<string, string>();
  private readonly factory: IdbFactoryLike | undefined;
  private readonly dbName: string;
  private queue: Promise<void> = Promise.resolve();
  private closed = false;
  /** P1(评审 2026-11-19):按写入目标记账,不再用单一 flag —— 旧实现在任何后续写
   *  成功时置 null,ticker 写失败会被后面的 setMeta 成功掩盖。 */
  private readonly persistErrors = new Map<string, string>();
  private dbPromise: Promise<IdbDatabaseLike> | null = null;
  private readyPromise: Promise<void> | null = null;

  constructor(factory?: IdbFactoryLike, dbName = 'soa-store') {
    this.factory = factory ?? globalIndexedDB();
    this.dbName = dbName;
  }

  /** 打开 DB + 从落盘 hydrate 内存镜像(内存已有键优先——先写后 ready 的变更不丢)。 */
  async ready(): Promise<void> {
    // F04:打开失败清 memo——拒绝不永久缓存(如 IndexedDB blocked/upgrade 失败后
    // 可重试),成功则持久缓存
    try {
      this.readyPromise ??= this.open().then(() => undefined);
      return await this.readyPromise;
    } catch (err) {
      this.readyPromise = null;
      throw err;
    }
  }

  /** 等待写穿透队列排空(测试断言前调用;失败仅记录不抛出,排空即返回)。 */
  async flush(): Promise<void> {
    await this.queue;
  }

  private async open(): Promise<IdbDatabaseLike> {
    // F04:与 ready() 同款 memo 复位——open 失败可重试,不缓存拒绝
    try {
      this.dbPromise ??= openDb(this.factory, this.dbName, () => {
        this.dbPromise = null;
        this.readyPromise = null;
      }).then(async (db) => {
        await this.hydrate(db);
        return db;
      });
      return await this.dbPromise;
    } catch (err) {
      this.dbPromise = null;
      throw err;
    }
  }

  private async hydrate(db: IdbDatabaseLike): Promise<void> {
    const stockRows = (await getAllRows(db, 'stocks')) as StockRecord[];
    for (const row of stockRows) {
      if (!this.stocks.has(row.ticker)) this.stocks.set(row.ticker, { ...row });
    }
    const barRows = (await getAllRows(db, 'daily_bars')) as Array<DailyBar & { ticker: string }>;
    const barsByTicker = new Map<string, DailyBar[]>();
    for (const b of barRows) {
      // 行内 ticker 只是主键组成;内存镜像的 bar 不得带这个多余键(同会话新写入的
      // bar 没有它,hydrate 后留在 getDatas 里会让 toEqual/JSON 比对只在重载后炸)。
      const { ticker, ...bar } = b;
      const list = barsByTicker.get(ticker) ?? [];
      list.push(bar);
      barsByTicker.set(ticker, list);
    }
    for (const [ticker, list] of barsByTicker) {
      const diskBars = [...list].sort((a, b) => a.date.localeCompare(b.date));
      const memoryBars = this.bars.get(ticker);
      if (!memoryBars?.length) {
        this.bars.set(ticker, diskBars);
      } else if (this.preReadyBars.get(ticker) !== 'replace') {
        // P2（评审 2026-11-21）：ready() 之前的增量写与磁盘历史并集（内存修正胜）。
        // 旧实现 `!this.bars.has` 把磁盘那半边整段丢掉，下一轮写穿再整库覆盖。
        this.bars.set(ticker, unionDailyBars(diskBars, memoryBars));
      }
    }
    const reportRows = (await getAllRows(db, 'performance_reports')) as Array<
      PerformanceReport & { ticker: string }
    >;
    const reportsByTicker = new Map<string, PerformanceReport[]>();
    for (const r of reportRows) {
      const list = reportsByTicker.get(r.ticker) ?? [];
      list.push(r);
      reportsByTicker.set(r.ticker, list);
    }
    for (const [ticker, list] of reportsByTicker) {
      const diskReports = [...list].sort((a, b) => a.report_date.localeCompare(b.report_date));
      const memoryReports = this.reports.get(ticker);
      if (memoryReports?.length) {
        // 业绩报表 PK 幂等追加，无替换语义 → 永远并集，内存胜
        const byDate = new Map<string, PerformanceReport>();
        for (const r of diskReports) byDate.set(r.report_date, r);
        for (const r of memoryReports) byDate.set(r.report_date, r);
        this.reports.set(
          ticker,
          [...byDate.values()].sort((a, b) => a.report_date.localeCompare(b.report_date)),
        );
      } else {
        this.reports.set(ticker, diskReports);
      }
    }
    const metaRows = (await getAllRows(db, 'meta')) as Array<{ key: string; value: string }>;
    for (const row of metaRows) {
      if (!this.meta.has(row.key)) this.meta.set(row.key, row.value);
    }
    this.hydrated = true;
  }

  /** 写穿透队列:单 Promise 链串行保证写序;失败仅记录,不阻断后续写(决策 C)。
   *  close() 后不再入队(store 已关闭,写穿禁用;见 close 注释)。 */
  /** CR-28:异步写穿透的失败(同一写入目标成功后才清除)。 */
  getLastPersistError(): string | null {
    if (this.persistErrors.size === 0) return null;
    return [...this.persistErrors.values()].join('；');
  }

  /** 读侧对偶(§9.1 必选成员):本后端 hydrate 走 IndexedDB 事务,
   *  单文件损坏概念不存在 —— 打开失败直接抛(ready 可重试),不静默跳过。
   *  故恒 null:null = 无失败记录,不是「没检测」。 */
  getLastLoadError(): string | null {
    return null;
  }

  private enqueue(key: string, op: () => Promise<void>): void {
    if (this.closed) return;
    this.queue = this.queue
      .then(() => this.ready())
      .then(op)
      .then(() => {
        this.persistErrors.delete(key);
      })
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        this.persistErrors.set(key, msg);
        logError(`IdbStore 落盘失败(${key}):${msg}`);
      });
  }

  private enqueuePersistBars(ticker: string, updatedStock?: StockRecord): void {
    this.enqueue(`ticker:${ticker}`, async () => {
      const db = await this.open();
      const tx = db.transaction(['daily_bars', 'stocks'], 'readwrite');
      const barsStore = tx.objectStore('daily_bars');
      // 按执行时的内存全量重写(put 幂等):若此前一次 addDatas 的 delta 事务
      // 失败,那批 bar 已在内存但未落盘;只发 delta 会让它们永久缺失(没有后续
      // 写入会重发)。全量重写对齐 FileStore 整文件重写,下次成功写即自愈。
      for (const b of this.bars.get(ticker) ?? []) barsStore.put({ ...b, ticker });
      if (updatedStock) tx.objectStore('stocks').put({ ...updatedStock });
      await txDone(tx);
    });
  }

  private enqueuePersistReplace(ticker: string, updatedStock?: StockRecord): void {
    this.enqueue(`ticker:${ticker}`, async () => {
      const db = await this.open();
      const tx = db.transaction(['daily_bars', 'stocks'], 'readwrite');
      const barsStore = tx.objectStore('daily_bars');
      // 清该 ticker 全部旧行(复合键 [ticker,date] range 删除)后按内存全量重写
      barsStore.delete(globalIDBKeyRange().bound([ticker, ''], [ticker, '\uffff']));
      for (const b of this.bars.get(ticker) ?? []) barsStore.put({ ...b, ticker });
      if (updatedStock) tx.objectStore('stocks').put({ ...updatedStock });
      await txDone(tx);
    });
  }

  private enqueuePersistReports(ticker: string, fresh: PerformanceReport[]): void {
    this.enqueue(`ticker:${ticker}`, async () => {
      const db = await this.open();
      const tx = db.transaction('performance_reports', 'readwrite');
      const store = tx.objectStore('performance_reports');
      for (const r of fresh) store.put({ ...r, ticker });
      await txDone(tx);
    });
  }

  private enqueuePersistStock(record: StockRecord): void {
    this.enqueue(`ticker:${record.ticker}`, async () => {
      const db = await this.open();
      const tx = db.transaction('stocks', 'readwrite');
      tx.objectStore('stocks').put({ ...record });
      await txDone(tx);
    });
  }

  private enqueuePersistMeta(key: string, value: string): void {
    this.enqueue(`meta:${key}`, async () => {
      const db = await this.open();
      const tx = db.transaction('meta', 'readwrite');
      tx.objectStore('meta').put({ key, value });
      await txDone(tx);
    });
  }

  /** 关闭仓储:先排空写穿队列(所有 pending 写落盘)再清内存镜像、释放连接,不丢写。
   *  接口契约为同步 close(): void(StoreLike 10 同步方法),无法在 close 内 await
   *  队列——实现:本方法同步置 closed(阻止后续 enqueue,close 后不再排队/落盘),
   *  并把「等待队列排空 → 清内存 + 关连接」挂到队列尾:队列尾任务按序排在前序
   *  pending 写之后执行,等效于先 flush 后清理。队列可由 flush() 观察排空时机。 */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.queue = this.queue.then(async () => {
      this.stocks.clear();
      this.bars.clear();
      this.reports.clear();
      this.meta.clear();
      try {
        const db = await (this.dbPromise ?? Promise.resolve(null));
        if (db) db.close();
      } catch (err: unknown) {
        logError(`IdbStore 关闭连接失败:${err instanceof Error ? err.message : String(err)}`);
      }
      this.readyPromise = null;
      this.dbPromise = null;
    });
  }

  getStock(ticker: string): StockRecord | null {
    return this.stocks.get(ticker) ?? null;
  }

  putStock(record: StockRecord): void {
    this.stocks.set(record.ticker, { ...record });
    this.enqueuePersistStock(record);
  }

  /** 批量追加日K:拒绝 date <= 既有末根日期;升序契约 + 同日期去重(keep last)。 */
  /** 记录 ready() 之前的日K写语义（append 可并集；replace 使磁盘历史作废）。 */
  private notePreReadyBars(ticker: string, kind: 'append' | 'replace'): void {
    if (kind === 'replace' || !this.preReadyBars.has(ticker)) {
      this.preReadyBars.set(ticker, kind);
    }
  }

  addDatas(ticker: string, bars: DailyBar[]): number {
    if (bars.length && !this.hydrated) this.notePreReadyBars(ticker, 'append');
    if (!bars.length) return 0;
    const { fresh, updatedStock } = this.mergeBars(ticker, bars);
    if (!fresh.length) return 0;
    this.enqueuePersistBars(ticker, updatedStock);
    return fresh.length;
  }

  /** 全量替换该 ticker 日K(空输入早退不清库)——web 采集语义:代理返回 IPO 全量历史。 */
  replaceDatas(ticker: string, bars: DailyBar[]): number {
    if (bars.length && !this.hydrated) this.notePreReadyBars(ticker, 'replace');
    if (!bars.length) return 0;
    this.bars.delete(ticker);
    const { fresh, updatedStock } = this.mergeBars(ticker, bars);
    if (!fresh.length) return 0;
    this.enqueuePersistReplace(ticker, updatedStock);
    return fresh.length;
  }

  /** 合并 + 计算待落库的 stock 镜像。契约单源:src/dailyBars.ts */
  private mergeBars(
    ticker: string,
    bars: DailyBar[],
  ): { fresh: DailyBar[]; updatedStock: StockRecord | undefined } {
    const { merged, fresh } = mergeDailyBars(this.bars.get(ticker) ?? [], bars);
    if (!fresh.length) return { fresh, updatedStock: undefined };
    this.bars.set(ticker, merged);
    const stock = this.stocks.get(ticker);
    const updatedStock = stock ? { ...stock, lastDataUpdate: fresh[fresh.length - 1].date } : undefined;
    if (updatedStock) this.stocks.set(ticker, updatedStock);
    return { fresh, updatedStock };
  }

  /** 批量追加业绩报告:按 report_date 去重。 */
  addPerformanceReports(ticker: string, reports: PerformanceReport[]): number {
    if (!reports.length) return 0;
    const existing = this.reports.get(ticker) ?? [];
    const known = new Set(existing.map((r) => r.report_date));
    const fresh = reports.filter((r) => !known.has(r.report_date));
    if (!fresh.length) return 0;
    this.reports.set(
      ticker,
      [...existing, ...fresh].sort((a, b) => a.report_date.localeCompare(b.report_date)),
    );
    this.enqueuePersistReports(ticker, fresh);
    return fresh.length;
  }

  getDatas(ticker: string): DailyBar[] {
    return (this.bars.get(ticker) ?? []).map((b) => ({ ...b }));
  }

  getPerformanceReports(ticker: string): PerformanceReport[] {
    return (this.reports.get(ticker) ?? []).map((r) => ({ report_date: r.report_date, fields: { ...r.fields } }));
  }

  getMeta(key: string): string | null {
    return this.meta.get(key) ?? null;
  }

  setMeta(key: string, value: string): void {
    this.meta.set(key, value);
    this.enqueuePersistMeta(key, value);
  }
}
