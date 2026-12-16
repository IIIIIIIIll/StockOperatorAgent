// renderer 桌面桥 —— Electron 壳的 window.__soaDesktop 接线面(design 决策 4)
// 职责:isDesktopBridge 探针 + getBridge + DesktopStore(StoreLike 同步镜像 +
// 写穿串行队列)+ settingsStore 桥接(bridgeStorage)。
// 镜像语义与 src/store-file.ts FileStore 完全一致(addDatas 增量去重、
// replaceDatas 空输入早退、业绩 report_date 去重、getDatas/getPerformanceReports
// 返回副本);mutator 本地应用后按调用序
// 入队列逐条 invoke desktop:store-op(前一个完成后才发下一个),失败仅
// console.error 不抛、不阻断后续(对齐 FileStore 写穿队列语义)。
// 平台安全:不做任何 declare global(architecture 测试禁 DOM 名 global 增强;
// 根 tsconfig 亦无 DOM lib)——经 globalThis 局部类型断言读 window.__soaDesktop。
// 浏览器中 globalThis === window,读 globalThis.window 与 typeof window 守卫
// 等价;Node/RN/vitest 无 window 成员 → 探针 false,web/Android 路径零行为变化。
import type { DailyBar, PerformanceReport, StockRecord, StoreLike } from '../../src/store.ts';
import type { SettingsStorageLike } from './settingsStore.ts';
import { error as logError } from '../../src/log.ts';

/** 桌面壳全量快照(child 侧经 FileStore getter 序列化;JSON 安全,均纯对象)。 */
export interface StoreSnapshot {
  stocks: Record<string, StockRecord>;
  datas: Record<string, DailyBar[]>;
  reports: Record<string, PerformanceReport[]>;
  meta: Record<string, string>;
  /** child 侧 FileStore hydrate 跳过的文件诊断(空 = 全部读到)。 */
  loadError: string | null;
}

/** 桌面壳 renderer 桥面(preload contextBridge 暴露 window.__soaDesktop)。
 *  Electron IPC:store-init/store-op 走 invoke(异步);settings-load 走
 *  sendSync(仅冷路径:模块挂载/分析启动,实证可靠),settings-save 走
 *  invoke(异步)——sendSync 在 React 事件处理路径内会间歇性死锁
 *  (原生 pthread_cond_wait 同步 Mojo 等待;08-16-desktop-app 实证
 *  点击开关 3/5 挂起、直接调用 2/2 通过;Electron 文档亦禁用事件路径
 *  sendSync)。 */
export interface SoaDesktopBridge {
  readonly isDesktop: true;
  storeInit(): Promise<StoreSnapshot>;
  storeOp(op: string, args: unknown[]): Promise<void>;
  settingsLoad(): string | null;
  settingsSaveAsync(json: string): Promise<void>;
}

/** renderer 全局上桥面形状(局部类型断言,非 global 增强)。 */
interface DesktopGlobal {
  window?: { __soaDesktop?: SoaDesktopBridge };
}

function readBridge(): SoaDesktopBridge | null {
  const w = (globalThis as unknown as DesktopGlobal).window;
  if (typeof w === 'undefined') return null;
  const bridge = w.__soaDesktop;
  return bridge && bridge.isDesktop === true ? bridge : null;
}

/** 桌面壳探针:仅 window.__soaDesktop.isDesktop === true 时为真。 */
export function isDesktopBridge(): boolean {
  return readBridge() !== null;
}

/** 当前桌面桥实例;无桥 → null。 */
export function getBridge(): SoaDesktopBridge | null {
  return readBridge();
}

/** 桌面后端:本地同步镜像 + 写穿串行队列(保持 StoreLike 同步契约,消费方零改动)。
 *  读方法纯本地镜像同步返回;mutator 先本地应用(语义与 FileStore 逐项一致)
 *  再按调用序入队列 storeOp,失败仅记录不抛出。 */
export class DesktopStore implements StoreLike {
  private stocks = new Map<string, StockRecord>();
  private datas = new Map<string, DailyBar[]>();
  private reports = new Map<string, PerformanceReport[]>();
  private meta = new Map<string, string>();
  private queue: Promise<void> = Promise.resolve();
  private readyPromise: Promise<void> | null = null;
  /** P2（评审 2026-11-21）：写穿失败的按目标记账（与 FileStore/IdbStore 同构）。
   *  旧实现只 logError，而 analysisController 的用户可见上报走
   *  `store.getLastPersistError?.()` / `typeof store.flush === 'function'` ——
   *  DesktopStore 两个都没实现，于是**桌面端的保存失败永远不可见**：镜像里已经有
   *  新 bar、lastDataUpdate 也已推进，freshness 门据此跳过重采，重启后数据没了。
   *  2026-11-26（§9.1）：四个诊断面已升为 StoreLike 必选成员，调用方的可选链与
   *  `typeof` 探针全部删除 —— 再漏实现一个就是编译错误，不再是运行时静默。 */
  private readonly persistErrors = new Map<string, string>();
  /** 快照携带的读侧失败(FileStore.getLastLoadError 透传);null = 全部读到。 */
  private loadError: string | null = null;

  constructor(private readonly bridge: SoaDesktopBridge) {}

  /** 写穿透落盘失败（同一写入目标成功后才清除）；null = 当前全部成功。 */
  getLastPersistError(): string | null {
    if (this.persistErrors.size === 0) return null;
    return [...this.persistErrors.values()].join('；');
  }

  /** 读侧对偶（§9.1 必选成员）：透传快照的 loadError —— child 侧就是 FileStore，
   *  其 hydrate 会跳过损坏文件并记 readFailures；此前只传四个 Record，桌面端
   *  损坏历史静默消失且此 getter 恒 null。null = 全部读到。 */
  getLastLoadError(): string | null {
    return this.loadError;
  }

  /** S3-2:等待写穿队列排空 —— 调用方在读 getLastPersistError 前 await，
   *  否则只能看到「上一次」的失败。 */
  async flush(): Promise<void> {
    await this.queue;
  }

  /** 拉全量快照 hydrate 镜像(内存已有键优先——先写后 ready 的变更不丢,同 FileStore)。 */
  async ready(): Promise<void> {
    // F04:storeInit 失败清 memo——拒绝不永久缓存(桥未就绪时可重试)
    try {
      this.readyPromise ??= this.hydrate();
      return await this.readyPromise;
    } catch (err) {
      this.readyPromise = null;
      throw err;
    }
  }

  private async hydrate(): Promise<void> {
    const snapshot = await this.bridge.storeInit();
    this.loadError = typeof snapshot.loadError === 'string' ? snapshot.loadError : null;
    for (const [ticker, srec] of Object.entries(snapshot.stocks)) {
      if (srec && !this.stocks.has(ticker)) this.stocks.set(ticker, { ...srec });
    }
    for (const [ticker, bars] of Object.entries(snapshot.datas)) {
      if (bars.length && !this.datas.has(ticker)) {
        this.datas.set(ticker, [...bars].sort((a, b) => a.date.localeCompare(b.date)));
      }
    }
    for (const [ticker, reports] of Object.entries(snapshot.reports)) {
      if (reports.length && !this.reports.has(ticker)) {
        this.reports.set(ticker, [...reports].sort((a, b) => a.report_date.localeCompare(b.report_date)));
      }
    }
    for (const [k, v] of Object.entries(snapshot.meta)) {
      if (!this.meta.has(k)) this.meta.set(k, v);
    }
  }

  /** 串行写穿队列:前一个 storeOp 完成才发下一个(顺序 = 调用序,对齐 FileStore
   *  队列语义);失败仅 console.error 不抛、不阻断后续(op 已本地生效)。 */
  private enqueueOp(op: string, args: unknown[]): void {
    // 记账粒度对齐 FileStore：ticker 写失败不能被后续 meta 写成功掩盖。
    // putStock/replaceDatas/addPerformanceReports 都落在 ticker:<t> 上。
    const ticker = typeof args[0] === 'string' ? args[0] : (args[0] as { ticker?: unknown } | null)?.ticker;
    const key = op === 'setMeta' ? 'meta' : `ticker:${typeof ticker === 'string' ? ticker : '?'}`;
    this.queue = this.queue
      .then(() => this.ready())
      .then(() => this.bridge.storeOp(op, args))
      .then(() => {
        this.persistErrors.delete(key);
        this.clearLoadErrorForOp(op, typeof ticker === 'string' ? ticker : null);
      })
      .catch((err: unknown) => {
        this.persistErrors.set(key, `${op}: ${err instanceof Error ? err.message : String(err)}`);
        // F37:全端日志统一经 src/log.ts(禁 console 直出)
        logError(`DesktopStore ${op} 写穿失败:${err instanceof Error ? err.message : String(err)}`);
      });
  }

  /** R5-11:child 已重写修复后的文件并清掉 readFailures；renderer 的快照
   *  loadError 也必须同步清除对应条目，否则 done 之后永远报「本地数据部分损坏」。 */
  private clearLoadErrorForOp(op: string, ticker: string | null): void {
    if (!this.loadError) return;
    let files: string[] = [];
    if (op === 'setMeta') files = ['_meta.json', 'meta.json'];
    else if (ticker) files = [`${ticker}.json`];
    if (!files.length) return;
    const remaining = this.loadError
      .split('；')
      .filter((entry) => !files.some((name) => entry.startsWith(`${name}(`)));
    this.loadError = remaining.length ? remaining.join('；') : null;
  }

  close(): void {
    // 镜像与队列随实例回收;桥生命周期由壳管理,无需释放(空实现契约)。
  }

  getStock(ticker: string): StockRecord | null {
    return this.stocks.get(ticker) ?? null;
  }

  /** 整记录替换(与 FileStore putStock 一致:存副本、覆盖旧值)。 */
  putStock(record: StockRecord): void {
    this.stocks.set(record.ticker, { ...record });
    this.enqueueOp('putStock', [record]);
  }

  /** 批量追加日K:拒绝 date <= 既有末根日期;升序契约 + 同日期去重(keep last)。
   *  返回实际追加数;0 = 全部重复不写不排队。 */
  addDatas(ticker: string, bars: DailyBar[]): number {
    if (!bars.length) return 0;
    const fresh = this.mergeDatas(ticker, bars);
    if (!fresh) return 0;
    this.enqueueOp('addDatas', [ticker, bars]);
    return fresh;
  }

  /** 全量替换该 ticker 日K(空输入早退不清库)——web 采集语义,同 FileStore。 */
  replaceDatas(ticker: string, bars: DailyBar[]): number {
    if (!bars.length) return 0;
    this.datas.delete(ticker);
    const fresh = this.mergeDatas(ticker, bars);
    if (!fresh) return 0;
    this.enqueueOp('replaceDatas', [ticker, bars]);
    return fresh;
  }

  /** 镜像合并核心(与 FileStore.mergeBars 逐行一致):过滤 date > 末根、排序、
   *  同日期 keep last、同步 stock.lastDataUpdate。 */
  private mergeDatas(ticker: string, bars: DailyBar[]): number {
    const existing = this.datas.get(ticker) ?? [];
    const last = existing.length ? existing[existing.length - 1].date : null;
    const fresh = bars.filter((b) => last === null || b.date > last);
    if (!fresh.length) return 0;
    const merged = [...existing, ...fresh].sort((a, b) => a.date.localeCompare(b.date));
    const seen = new Map<string, DailyBar>();
    for (const b of merged) seen.set(b.date, b);
    this.datas.set(ticker, [...seen.values()].sort((a, b) => a.date.localeCompare(b.date)));
    const stock = this.stocks.get(ticker);
    if (stock) {
      this.stocks.set(ticker, { ...stock, lastDataUpdate: fresh[fresh.length - 1].date });
    }
    return fresh.length;
  }

  /** 批量追加业绩报告:按 report_date 去重;返回实际追加数;0 = 全重复不排队。 */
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
    this.enqueueOp('addPerformanceReports', [ticker, reports]);
    return fresh.length;
  }

  getDatas(ticker: string): DailyBar[] {
    return (this.datas.get(ticker) ?? []).map((b) => ({ ...b }));
  }

  getPerformanceReports(ticker: string): PerformanceReport[] {
    return (this.reports.get(ticker) ?? []).map((r) => ({ report_date: r.report_date, fields: { ...r.fields } }));
  }

  getMeta(key: string): string | null {
    return this.meta.get(key) ?? null;
  }

  setMeta(key: string, value: string): void {
    this.meta.set(key, value);
    this.enqueueOp('setMeta', [key, value]);
  }
}

/** settingsStore 桥接(getItem/setItem 映射桥的 settingsLoad /
 *  settingsSaveAsync;忽略键名——单键语义与 web localStorage 分支一致)。
 *  setItem 先写本地镜像(getItem 立即可见)再异步落盘(invoke,不阻塞
 *  renderer 事件路径);失败仅 console.error(对齐 FileStore 写穿语义)。
 *  仅 isDesktopBridge() 为真时调用;无桥调用属接线错误,直接抛出。 */
export function bridgeStorage(): SettingsStorageLike {
  const bridge = getBridge();
  if (!bridge) throw new Error('bridgeStorage() 需先有 window.__soaDesktop');
  // 构造时预热一次。settingsStore.ts:165 在**模块挂载期**调 bridgeStorage ——
  // 正是 desktop-ci.md 允许 settingsLoad(sendSync)的冷路径。
  // 2026-11 整改:此前 mirror 恒 null 直到第一次 setItem,而 getItem 的
  // `mirror ?? settingsLoad()` 每次都跨 IPC。于是「☰ → 设置」这个 click 会走
  // click → setState → 同步 flush 期间拿 sendSync 等主进程 —— 即 spec 明确
  // 记录过的 3/5 死锁路径。预热后 getItem 纯内存,不再有任何同步 Mojo 等待。
  let mirror: string | null = bridge.settingsLoad();
  return {
    getItem(): string | null {
      return mirror;
    },
    setItem(_key: string, value: string): void {
      mirror = value;
      void bridge.settingsSaveAsync(value).catch((err) => {
        logError(`[desktop] settings 异步落盘失败: ${String(err)}`); // F37 同上
      });
    },
  };
}
