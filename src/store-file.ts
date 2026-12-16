// 文件仓储 —— RN 端 StoreLike 持久化后端(expo-file-system;设计 §7 决策 C,禁止更改)
// 语义对齐 InMemoryStore/Store(同 IdbStore):addDatas 增量去重、replaceDatas 空输入
// 早退不清库、业绩 report_date 去重、getDatas/getPerformanceReports 返回副本。
// 架构:自维护内存缓存双写(内存同步读 + 异步整文件重写,串行队列保证写序;
// 落盘 = 同目录 tmp 文件 + 原子替换,进程中断只留无害 tmp 或旧文件完整态,
// 不产生半截 JSON);ready() 读全部文件 hydrate(单文件损坏仅跳过该文件并记
// error,不中断其余文件加载);getters 同步读内存副本。
// 布局:<baseDir>/<ticker>.json({stock,bars,reports}) + <baseDir>/_meta.json
// (Record<string,string>)。meta 文件名必须与 <ticker>.json 命名空间不相交:
// 美股 ticker 强制大写(market.ts),旧名 'meta.json' 在大小写不敏感卷
// (Windows nsis / macOS dmg)上会被 ticker META 覆盖 → 双向静默丢数据。生产默认适配器 expo-file-system(documentDirectory 下
// 解析,惰性动态 import,同 log.ts RN 分支先例);测试注入 node fs 适配器。
import type { DailyBar, PerformanceReport, StockRecord, StoreLike } from './store.ts';
import { mergeDailyBars, unionDailyBars } from './dailyBars.ts';
import { error as logError } from './log.ts';

export interface FileFsAdapter {
  readFile(path: string): Promise<string | null>;
  writeFile(path: string, data: string): Promise<void>;
  listDir(): Promise<string[]>;
}

interface TickerFile {
  stock: StockRecord | null;
  bars: DailyBar[];
  reports: PerformanceReport[];
}

const META_FILE = '_meta.json';
// F1 迁移:旧版本把 meta KV 写在 'meta.json'。新名缺失时回退读旧名(见
// hydrateMeta),下次 setMeta 落盘即写新名;旧文件保留无害。
const LEGACY_META_FILE = 'meta.json';
const DEFAULT_BASE_DIR = 'soa-store';

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** meta KV 形状门:普通对象且所有值都是字符串。旧 'meta.json' 在大小写不敏感卷上
 *  可能已被行情写入({stock,bars,reports}),那种文件必须交回 ticker 分支解析。 */
function isMetaMap(v: unknown): v is Record<string, string> {
  return (
    v !== null &&
    typeof v === 'object' &&
    !Array.isArray(v) &&
    Object.values(v as Record<string, unknown>).every((x) => typeof x === 'string')
  );
}

function joinPath(baseDir: string, name: string): string {
  return baseDir.endsWith('/') ? baseDir + name : `${baseDir}/${name}`;
}

// ─── 生产默认后端:expo-file-system(惰性解析一次;仅 RN 运行时可达)─────────
interface ExpoBackend {
  fs: FileFsAdapter;
  baseDir: string;
}

const expoBackends = new Map<string, Promise<ExpoBackend>>();

function getExpoBackend(relBaseDir: string): Promise<ExpoBackend> {
  // CR-31:按目录缓存——旧实现单 Promise 只记首个入参,第二个不同 baseDir 的
  // FileStore 会静默读写第一个目录(生产单例无影响,注入场景错位)。
  const cached = expoBackends.get(relBaseDir);
  if (cached) return cached;
  const pending = (async () => {
    try {
      // 动态 import 边界(类型见 expo-file-system.d.ts):web/Node 包不含该模块,
      // 仅 RN 运行时触发;vitest(ts/ 根)解析失败 → 上层 catch 降级
      const { File, Directory, Paths } = await import('expo-file-system');
      const root = new Directory(Paths.document, relBaseDir);
      if (!root.exists) root.create({ intermediates: true, idempotent: true });
      const baseDir = root.uri;
      return {
        baseDir,
        fs: {
          async readFile(path: string): Promise<string | null> {
            const f = new File(path);
            return f.exists ? await f.text() : null;
          },
          async writeFile(path: string, data: string): Promise<void> {
            // 原子写:先写同目录 tmp(后缀不以 .json 结尾 → hydrate 扫描天然跳过
            // 崩溃残留),再 moveSync 原子替换目标。SDK 57 moveSync 默认不覆盖已存在
            // 目标(RelocationOptions.overwrite 默认 false),必须显式传 overwrite:true。
            const dest = new File(path);
            const tmp = new File(`${path}.tmp.${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
            if (!tmp.exists) tmp.create();
            // SDK 58:`write` 是异步的 —— 不 await 就 moveSync,目标会是空文件
            // (见 src/fsWrite.ts 头注释的安卓实测)。
            await tmp.write(data);
            tmp.moveSync(dest, { overwrite: true });
          },
          async listDir(): Promise<string[]> {
            return new Directory(baseDir).list().map((e: { name: string }) => e.name);
          },
        },
      };
    } catch (err) {
      // F04:动态 import/初始化失败清 memo——拒绝不永久缓存,后续可重试
      expoBackends.delete(relBaseDir);
      throw err;
    }
  })();
  expoBackends.set(relBaseDir, pending);
  return pending;
}

export class FileStore implements StoreLike {
  private stocks = new Map<string, StockRecord>();
  private bars = new Map<string, DailyBar[]>();
  private reports = new Map<string, PerformanceReport[]>();
  private meta = new Map<string, string>();
  private readonly baseDir: string;
  private readonly fs: FileFsAdapter | undefined;
  private queue: Promise<void> = Promise.resolve();
  private readyPromise: Promise<void> | null = null;
  private closed = false;
  /** P2（评审 2026-11-21）：ready() 之前发生的日K写，按 ticker 记账。
   *  hydrate 旧实现对「内存已有该 ticker 的 bars」一律整段丢弃磁盘历史（`!this.bars.has`），
   *  而接口注释承诺「先写后 ready 的变更不丢」—— 丢掉的其实是**磁盘那一半**。
   *  区分两种语义：append（增量，可与磁盘并集）/ replace（全量替换，磁盘历史
   *  按语义作废，保留旧行为）。 */
  private readonly preReadyBars = new Map<string, 'append' | 'replace'>();
  private hydrated = false;

  /** baseDir:测试传 os.tmpdir 子目录;生产省略 → 'soa-store' 由 expo 适配器在 documentDirectory 下解析。 */
  constructor(baseDir?: string, fs?: FileFsAdapter) {
    this.baseDir = baseDir ?? DEFAULT_BASE_DIR;
    this.fs = fs;
  }

  /** 读全部文件 hydrate 内存镜像(内存已有键优先——先写后 ready 的变更不丢)。 */
  async ready(): Promise<void> {
    // F04:hydrate 失败清 memo——拒绝不永久缓存(如后端 fs 暂时不可用),可重试
    try {
      this.readyPromise ??= this.hydrate();
      return await this.readyPromise;
    } catch (err) {
      this.readyPromise = null;
      throw err;
    }
  }

  /** 等待写队列排空(测试断言前调用;失败仅记录不抛出,排空即返回)。 */
  async flush(): Promise<void> {
    await this.queue;
  }

  private async backend(): Promise<{ fs: FileFsAdapter; baseDir: string }> {
    if (this.fs) return { fs: this.fs, baseDir: this.baseDir };
    return getExpoBackend(this.baseDir);
  }

  /** F1:meta KV 载入(新名优先,旧名兼容。consumed = 该文件名已按 meta 认领,
   *  主循环据此跳过它,避免同一文件被二次当日志文件解析。 */
  private async hydrateMeta(
    fs: FileFsAdapter,
    baseDir: string,
    names: string[],
  ): Promise<{ consumed: boolean }> {
    // R5-14:Windows/macOS 大小写不敏感卷上 `_META.json` 就是 `_meta.json`；
    // 按小写匹配，否则 meta 会被当 ticker 读入。
    // 旧名 meta.json 保持精确匹配 —— 合法的 ticker「META」落盘就是 META.json，
    // 大小写不敏感匹配会把它的数据吞掉。
    const source =
      names.find((n) => n.toLowerCase() === META_FILE) ??
      (names.includes(LEGACY_META_FILE) ? LEGACY_META_FILE : null);
    if (source === null) return { consumed: false };
    let text: string | null;
    try {
      text = await fs.readFile(joinPath(baseDir, source));
    } catch (err) {
      logError(`FileStore 跳过 meta 文件(不可读):${source}(${errText(err)})`);
      this.noteLoadFailure(source, errText(err));
      return { consumed: true };
    }
    if (text == null) return { consumed: true };
    let rows: unknown;
    try {
      rows = JSON.parse(text);
    } catch (err) {
      logError(`FileStore 跳过 meta 文件(损坏):${source}(${errText(err)})`);
      this.noteLoadFailure(source, errText(err));
      return { consumed: true };
    }
    if (!isMetaMap(rows)) {
      // 新名不是 meta 形状 = 真损坏;旧名可能是被覆盖的行情文件 → 交回 ticker
      // 分支再试一次(否则那条 ticker 的历史会连同旧 meta 一起被丢掉)。
      if (source.toLowerCase() === META_FILE) {
        logError(`FileStore 跳过 meta 文件(形状不符):${source}`);
        this.noteLoadFailure(source, '形状不符');
        return { consumed: true };
      }
      return { consumed: false };
    }
    for (const [k, v] of Object.entries(rows)) {
      if (!this.meta.has(k)) this.meta.set(k, v);
    }
    return { consumed: true };
  }

  /** 读侧对偶:记录 hydrate 期间被跳过的文件(CR-28 写侧 `getLastPersistError` 的
   *  镜像)。单文件名 + 原因,多个用 '；' 串起 —— 与写侧同样返回人可读串。 */
  private noteLoadFailure(name: string, detail: string): void {
    this.readFailures.set(name, detail);
  }

  private async hydrate(): Promise<void> {
    // 每次 hydrate 重新从磁盘推导诊断,不复用上一次的结果(文件可能已修好)。
    // 放在最前:后端/目录列举失败时返回 null,与「整库不可读已直接抛出」一致。
    this.readFailures.clear();
    const { fs, baseDir } = await this.backend();
    const names = await fs.listDir();
    // F1:meta 先认领文件名(新名优先),主循环不再判断 meta 名称。
    const meta = await this.hydrateMeta(fs, baseDir, names);
    // 单文件容错(评审 08-23 F1):单个坏文件只跳过自身并 logError,不中断其余
    // 文件加载 —— 此前首个坏文件的解析异常会沿 readyPromise 缓存 rejection,
    // 全库不可读直至手工删除该文件。非 .json 后缀的崩溃残留 tmp(原子写中间态)
    // 走不进下方分支,由命名契约天然跳过。
    for (const name of names) {
      try {
        if (name.toLowerCase() === META_FILE) continue;
        if (meta.consumed && name === LEGACY_META_FILE) continue;
        if (name.endsWith('.json')) {
          const ticker = name.slice(0, -'.json'.length);
          const text = await fs.readFile(joinPath(baseDir, name));
          if (text == null) continue;
          this.hydrateTickerFile(ticker, JSON.parse(text) as TickerFile);
        }
      } catch (err) {
        // F12:hydrate 逐文件兜底 —— 损坏 JSON 或不可读(EACCES 等,store-node
        // 适配器上抛非 ENOENT 错误)都只跳过该文件并记录,不中断其余文件
        logError(`FileStore 跳过文件(损坏或不可读):${name}(${errText(err)})`);
        this.noteLoadFailure(name, errText(err));
      }
    }
    this.hydrated = true;
  }

  /** 串行写队列:整文件重写(执行时读内存最新态 → 幂等);失败仅记录不阻断(决策 C)。
   *  P1(评审 2026-11-19):按**写入目标**记账,不再用单一 flag —— 旧实现在任何
   *  后续写成功时置 null,于是一次分析 6+ 次写中 ticker 文件写失败会被后面的
   *  setMeta 成功掩盖,analysisController 读完 flush 拿到 null,用户被告知已保存
   *  而盘上是旧数据。现在只有「同一 ticker」再次写成功才清掉该 ticker 的错。 */
  private readonly persistErrors = new Map<string, string>();

  /** 读侧对偶(§3 P3 未验项):hydrate 期间被跳过的文件,与写侧
   *  `getLastPersistError` 同构。此前只有 logError —— 损坏文件读不出来就等于
   *  「这只股票不存在」,下一轮采集会把它当新股票整文件重写,原历史静默丢失。
   *  null = 本次 hydrate 全部文件读取成功;`ready()` 重复调用会重新推导。 */
  private readonly readFailures = new Map<string, string>();

  /** CR-28:异步写穿透的失败(同一写入目标成功后才清除)。写事件不返回 Promise,
   *  调用方(analysisController)在 done 时自检并告知用户。 */
  getLastPersistError(): string | null {
    if (this.persistErrors.size === 0) return null;
    return [...this.persistErrors.values()].join('；');
  }

  /** 读侧诊断:本次 hydrate 跳过的文件清单(空 = 全部读取成功)。调用方在
   *  `ready()` 之后读才有效;`ready()` 失败时返回 null(整库不可读已直接抛出)。 */
  getLastLoadError(): string | null {
    if (this.readFailures.size === 0) return null;
    return [...this.readFailures].map(([name, detail]) => `${name}(${detail})`).join('；');
  }

  private enqueue(key: string, op: () => Promise<void>): void {
    if (this.closed) return; // F10:close 后写穿禁用(与 IdbStore 同款 fail-fast)
    this.queue = this.queue
      .then(() => this.ready())
      .then(op)
      .then(() => {
        this.persistErrors.delete(key);
      })
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        this.persistErrors.set(key, msg);
        logError(`FileStore 落盘失败(${key}):${msg}`);
      });
  }

  private enqueuePersistTicker(ticker: string): void {
    const fileName = `${ticker}.json`;
    // F1 纵深:合法 ticker 不可能生成 '_meta.json'(market.ts 正则 ^[A-Za-z]…),
    // 但 storeOps.isTicker 只拒路径分隔符 —— 若注入路径传来 '_meta' 会覆写
    // meta KV,此处硬拦并记录,不排队。
    if (fileName.toLowerCase() === META_FILE) {
      const msg = `FileStore 拒绝写入与 meta 同名的 ticker:${ticker}`;
      this.persistErrors.set(`ticker:${ticker}`, msg);
      logError(msg);
      return;
    }
    this.enqueue(`ticker:${ticker}`, async () => {
      const { fs, baseDir } = await this.backend();
      const payload: TickerFile = {
        stock: this.stocks.get(ticker) ?? null,
        bars: this.bars.get(ticker) ?? [],
        reports: this.reports.get(ticker) ?? [],
      };
      await fs.writeFile(joinPath(baseDir, fileName), JSON.stringify(payload));
      // B3(1.0.0 评审):该股票历史已被内存镜像整文件覆盖 —— 读侧「已跳过」
      // 的记账随之失效。不清会让一次坏文件把此后每一轮分析都标成「数据损坏」
      // (hydrate 只在 ready() 跑一次,控制器却在每个 done 重读)。
      this.readFailures.delete(fileName);
    });
  }

  /** meta 单文件整写;同一批(setMeta 连续调用)合并为一次写,而不是每次重写
   *  全文件。写入执行时读内存最新态;写完前若又有 setMeta,循环补写一次直到
   *  版本追平(flush 等队列排空 = 最终值必已落盘)。closed 后不再排新写。 */
  private metaVersion = 0;
  private metaWriteScheduled = false;

  private enqueuePersistMeta(): void {
    if (this.closed) return;
    this.metaVersion += 1;
    if (this.metaWriteScheduled) return;
    this.metaWriteScheduled = true;
    this.enqueue('meta', async () => {
      try {
        let writtenVersion = -1;
        do {
          writtenVersion = this.metaVersion;
          const { fs, baseDir } = await this.backend();
          try {
            await fs.writeFile(joinPath(baseDir, META_FILE), JSON.stringify(Object.fromEntries(this.meta)));
          } catch (err) {
            // R5-13:写失败且在飞期间又有新 setMeta（版本落后）→ 用最新内存态
            // 再试一次；无新版本则上抛让 enqueue 记账。
            if (this.metaVersion !== writtenVersion) continue;
            throw err;
          }
          // R5-15:meta 已被重写覆盖 —— 读侧「已跳过 _meta.json」的记账失效。
          // 清掉大小写变体与旧名，避免 getLastLoadError 永久返回旧错。
          for (const name of [...this.readFailures.keys()]) {
            if (name.toLowerCase() === META_FILE || name === LEGACY_META_FILE) this.readFailures.delete(name);
          }
        } while (this.metaVersion !== writtenVersion);
      } finally {
        this.metaWriteScheduled = false;
      }
    });
  }

  /** F10:关闭仓储 —— 先排空 pending 写(队列尾追加清理,等效先 flush 后清内存)
   *  再清内存镜像、复位 memo(对齐 IdbStore :262-285 先例)。旧实现直接丢弃
   *  队列 + 清内存:已 ack 的写(如 addDatas 已返回计数但整文件重写仍 pending)
   *  永久丢失;且无 closed 标志 → close 后仍可排队、ready() 从半落盘状态复活。
   *  close() 幂等;close 后 mutator 写穿 fail-fast 不再排队(enqueue 直接 return),
   *  drain 排空已 ack 的排队写后清空内存镜像 —— close 后的内存更新不再承诺生效。 */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.queue = this.queue.then(async () => {
      this.stocks.clear();
      this.bars.clear();
      this.reports.clear();
      this.meta.clear();
      this.readyPromise = null;
    });
  }

  getStock(ticker: string): StockRecord | null {
    return this.stocks.get(ticker) ?? null;
  }

  putStock(record: StockRecord): void {
    this.stocks.set(record.ticker, { ...record });
    this.enqueuePersistTicker(record.ticker);
  }

  /** 批量追加日K:拒绝 date <= 既有末根日期;升序契约 + 同日期去重(keep last)。 */
  addDatas(ticker: string, bars: DailyBar[]): number {
    if (!bars.length) return 0;
    if (!this.hydrated) this.notePreReadyBars(ticker, 'append');
    const fresh = this.mergeBars(ticker, bars);
    if (!fresh) return 0;
    this.enqueuePersistTicker(ticker);
    return fresh;
  }

  /** 全量替换该 ticker 日K(空输入早退不清库)——web 采集语义:代理返回 IPO 全量历史。 */
  replaceDatas(ticker: string, bars: DailyBar[]): number {
    if (!bars.length) return 0;
    if (!this.hydrated) this.notePreReadyBars(ticker, 'replace');
    this.bars.delete(ticker);
    const fresh = this.mergeBars(ticker, bars);
    if (!fresh) return 0;
    this.enqueuePersistTicker(ticker);
    return fresh;
  }

  /** 记录 ready() 之前的日K写语义（append 可与磁盘并集；replace 使磁盘历史作废）。 */
  private notePreReadyBars(ticker: string, kind: 'append' | 'replace'): void {
    if (kind === 'replace' || !this.preReadyBars.has(ticker)) {
      this.preReadyBars.set(ticker, kind);
    }
  }

  /** 单个 `<ticker>.json` → 内存镜像（P2 评审 2026-11-21）。
   *
   *  stock:内存有则保留（putStock 是整记录替换，内存那份更新更完整）。
   *  bars :按 preReadyBars 记录的写语义对账 —— 增量写与磁盘并集（内存修正胜），
   *         全量替换则磁盘历史按语义作废（保持旧行为，避免把 replace 掉的
   *         demo/旧链数据复活）。
   *  reports:PK 幂等追加，无替换语义 → 永远并集，内存胜。 */
  private hydrateTickerFile(ticker: string, data: TickerFile): void {
    if (data.stock && !this.stocks.has(ticker)) this.stocks.set(ticker, { ...data.stock });
    if (data.bars?.length) {
      const diskBars = [...data.bars].sort((a, b) => a.date.localeCompare(b.date));
      const memoryBars = this.bars.get(ticker);
      if (!memoryBars?.length) {
        this.bars.set(ticker, diskBars);
      } else if (this.preReadyBars.get(ticker) !== 'replace') {
        this.bars.set(ticker, unionDailyBars(diskBars, memoryBars));
      }
    }
    if (data.reports?.length) {
      const diskReports = [...data.reports].sort((a, b) =>
        a.report_date.localeCompare(b.report_date),
      );
      const memoryReports = this.reports.get(ticker);
      if (!memoryReports?.length) {
        this.reports.set(ticker, diskReports);
      } else {
        const byDate = new Map<string, PerformanceReport>();
        for (const r of diskReports) byDate.set(r.report_date, r);
        for (const r of memoryReports) byDate.set(r.report_date, r);
        this.reports.set(
          ticker,
          [...byDate.values()].sort((a, b) => a.report_date.localeCompare(b.report_date)),
        );
      }
    }
  }

  /** 返回实际追加数;0 = 全部重复不写。契约单源:src/dailyBars.ts */
  private mergeBars(ticker: string, bars: DailyBar[]): number {
    const existing = this.bars.get(ticker) ?? [];
    const { merged, fresh } = mergeDailyBars(existing, bars);
    if (!fresh.length) return 0;
    this.bars.set(ticker, merged);
    const stock = this.stocks.get(ticker);
    if (stock) {
      this.stocks.set(ticker, { ...stock, lastDataUpdate: fresh[fresh.length - 1].date });
    }
    return fresh.length;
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
    this.enqueuePersistTicker(ticker);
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
    this.enqueuePersistMeta();
  }

  /** 已 putStock 的全部 ticker(桌面桥 StoreSnapshot 枚举用;具体类方法,
   *  不进 StoreLike 接口 —— 仅桌面 Node 后端消费)。 */
  listStocks(): string[] {
    return [...this.stocks.keys()];
  }

  /** 已 setMeta 的全部键(桌面桥 StoreSnapshot 枚举用;具体类方法,
   *  不进 StoreLike 接口 —— 仅桌面 Node 后端消费)。 */
  listMetaKeys(): string[] {
    return [...this.meta.keys()];
  }
}
