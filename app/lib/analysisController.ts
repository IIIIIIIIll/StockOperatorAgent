// 分析编排控制器 —— useAnalysis 的可测核心(E1 整改,08-22-repo-review-remediation U13)
// 职责:启动链(bootstrap)、lastRun 恢复、runner 事件归约(events/partials/statuses/
// done 写缓存/错误横幅)、start(ticker, market) 编排、设置变更。
//
// 纯 TS 可注入:零 react-native、零 app/lib/runner 静态依赖 —— runner/store/
// 设置读写/采集/intel/keepalive/log/clock 全部经 AnalysisDeps 注入(签名不设
// 默认实现,对齐 collectorSelection 注入先例),vitest 以假 runner(emit 事件)+
// InMemoryStore 直接驱动(仿 events.test.ts 的 runner 测试模式)。useAnalysis 只剩
// React 状态桥接(deps 接线 + 快照订阅 + start/onSettingsChange 转发)。
//
// 行为等价基线 = 抽取前 useAnalysis.ts(08-16-app-analysis-hook 版),差异仅:
// - D9:onSettingsChange 仅非运行态清错误横幅(运行中保留);
// - D15:新增 hasDone(done → true;start()/error → false;lastRun 恢复按
//   final_decision 非空同步),App「✓分析完成」横幅消费(D15 整体门);
// - C1 侧:「分析结束:耗时」仅在 runner.run resolve 出报告时打(U1 契约:runner
//   不越过事件边界抛错,失败 resolve(undefined)——不再打印误导性成功耗时);
//   catch 为防御性兜底,单 banner 来源仍是 error 事件监听。
import { describeError, type FinalReport, type PipelineEvent, type PipelineRunner } from '../../src/events.ts';
import type { StoreLike } from '../../src/store.ts';
import type { Market } from '../../src/market.ts';
import { marketOfStoreTicker } from '../../src/market.ts';
import type { RoleStatus } from '../../src/progress.ts';
import type { Platform } from '../../src/log.ts';
import { enabledRoles } from '../../src/committee.ts';
import { buildStockInformation } from '../../src/pipeline.ts';
import { readStockInputs } from '../../src/storeInputs.ts';
import { asiaToday, marketToday } from '../../src/gates.ts';
import type { WebCollectResult } from '../../src/webCollect.ts';
import { loadLastRun, saveLastRun } from '../../src/lastRun.ts';
import { DEMO_F10_KEY, DEMO_TICKER } from '../../src/metaKeys.ts';
import type { RunSummary } from '../../src/runHistory.ts';
import type { RunArchive } from './runArchive.ts';
// B6(评审 2026-11-09):看门狗抽成独立单元(注入时钟/回调,可直接单测边界)。
import { RunWatchdog, RUN_IDLE_TIMEOUT_MS } from './runWatchdog.ts';
// B6(评审 2026-11-09):快照广播器抽成独立单元(泛型 T,不反向依赖控制器类型)。
import { AnalysisNotifier } from './analysisNotifier.ts';
// B6(评审 2026-11-09):事件归约抽成纯函数(字段改写 + 日志),副作用留在本类。
import { reduceEvent, type ReducibleState } from './eventReduce.ts';
// B6(评审 2026-11-09):输入校验抽成纯函数(北交所/格式文案是契约,可逐字单测)。
import { checkStartInput } from './startGuards.ts';
// B6(评审 2026-11-09):历史域整块迁出(history 两套代数 + liveStash 一并带走)。
import { RunHistoryController } from './historyController.ts';
import { envValue } from '../../src/env.ts';
import type { BillionsClient } from '../../src/billionsClient.ts';
import type { LlmConfig } from '../../src/llm.ts';
import type { ToolLike } from '../../src/toolLoop.ts';
import {
  describeLlmKeys,
  llmConfigured,
  missingLlmKeys,
  toLlmConfig,
  type CapsState,
  type KeysState,
  type SettingsState,
} from './settings.ts';

/** 平台形态:web → 同源代理(/llm-proxy、采集代理);native(RN 真机/桌面壳)→ 设备链直连。 */
/** 运行空闲看门狗:超过该时长没有任何事件(含 token)即判定连接已死。
 *  真机锁屏后基站/NAT 会静默丢弃 TCP(无 FIN/RST),而 RN 侧 OkHttp 的
 *  connect/read/write 超时全是 0(无限)、LLM 客户端也刻意不设 timeout
 *  (src/llm.ts:~69)→ await 永不返回,running 卡在 true、保活通知不落,
 *  用户唯一出路是重启 App。300s 远大于最长正常停顿(单次 LLM 调用可达
 *  数分钟,但期间工具轮/进度事件不断流,不会触发)。 */

/** token 合并广播窗口:一次分析上万个 delta,每个都全量快照 + React 重渲染
 *  会把 JS 线程打满(快照里 events 数组的拷贝是 O(n²))。120ms ≈ 8fps,
 *  肉眼仍是流式。 */
const TOKEN_NOTIFY_MS = 120;

export type ControllerPlatform = Extract<Platform, 'web' | 'rn'>;

/** 日志面(src/log info/warn/error 同形;测试以捕获数组替换)。 */
export interface AnalysisLog {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

/** 亿信/MCP 实时情报闭包(makeBillionsIntel/makeMcpIntel 产物)。 */
export type IntelProvider = (ticker: string) => string;

/** 上次分析结果标记(start 清除;done 恢复/写入)。
 *  已收归 app/lib/analysisState.ts —— 此处仅 re-export 保持现有 import 不断。 */
export type { LastRunMarker, ViewingRunMarker } from './analysisState.ts';
import type { AnalysisState, LastRunMarker, ViewingRunMarker } from './analysisState.ts';

/** 对外状态快照 —— 与抽取前 useAnalysis 返回字段逐一对应,+hasDone(D15)。 */
export interface AnalysisSnapshot {
  readonly events: PipelineEvent[];
  readonly finalDecision: string;
  readonly stockInformation: string;
  readonly running: boolean;
  readonly error: string | null;
  readonly partials: Record<string, string>;
  readonly statuses: Record<string, RoleStatus>;
  readonly dataVersion: number;
  readonly lastRunTicker: string;
  readonly lastRunAt: LastRunMarker | null;
  readonly market: Market;
  readonly settings: SettingsState;
  /** D15:done 事件后 true;新 start()/error 事件后 false;lastRun 恢复按
   *  final_decision 非空同步(App「✓分析完成」横幅消费)。 */
  readonly hasDone: boolean;
  /** 历史归档摘要列表(时间倒序;正文按需 openRun 加载 —— 启动不背历史体积)。 */
  readonly history: RunSummary[];
  /** 历史列表读写进行中(抽屉 spinner / 行禁用)。 */
  readonly historyLoading: boolean;
  /** 历史读写错误(抽屉内展示;与运行错误横幅 error 分渠道)。 */
  readonly historyError: string | null;
  /** 正在查看的历史条目;null = 看实时结果。顶部横幅 + 「返回最新」消费。 */
  readonly viewingRun: ViewingRunMarker | null;
}

/** 正在查看的历史条目标记 —— 定义见 analysisState.ts(与 historyController 共用一份)。 */

/** 注入依赖面:生产由 useAnalysis 接线(app/lib/runner + settings + keepalive +
 *  src/log),测试以假实现替换。全部必填,无默认实现。 */
export interface AnalysisDeps {
  /** 持久化后端(与 runner 同实例;lastRun 读写/demo 数据查询共用)。 */
  readonly store: StoreLike;
  /** 历史归档后端(runArchive.ts;web/桌面 IndexedDB、RN 文件、测试内存)。
   *  不进 StoreLike —— 展示层归档,四族同步契约与桌面 IPC 协议不动。 */
  readonly runArchive: RunArchive;
  /** 事件源 runner(createPipelineRunner 单例;测试用假 runner emit 驱动)。 */
  readonly runner: PipelineRunner;
  readonly platform: ControllerPlatform;
  // ── 启动链(bootstrap)───────────────────────────────────────────────
  readonly storeReady: () => Promise<void>;
  readonly loadDemoData: () => boolean;
  /** native 启动链设备注入(setDeviceStore(store);web 不调用;缺省 no-op)。 */
  readonly injectDeviceStore?: () => Promise<void> | void;
  // ── 设置 ────────────────────────────────────────────────────────────
  readonly loadSettings: () => SettingsState;
  readonly saveSettings: (next: SettingsState) => void;
  /** 面板开关 → 能力开关注入(setCapabilitySwitches ∘ switchesToCapabilities)。 */
  readonly applyCapabilitySwitches: (settings: SettingsState) => void;
  // ── start() 编排 ────────────────────────────────────────────────────
  readonly buildLlm: (cfg: LlmConfig | null, proxyBase?: string) => unknown;
  /** 平台+市场采集分派(web 代理/selectCollector/真机桥);
   *  失败抛错 → start() 以「行情采集失败」横幅短路(与抽取前一致)。 */
  readonly collect: (
    ticker: string,
    market: Market,
  ) => Promise<WebCollectResult>;
  /** 亿信/MCP/新闻 情报预查询(实现侧门控:mcp 仅 cn、news 仅 hk/us)。 */
  readonly fetchIntel: (
    ticker: string,
    market: Market,
    keys: KeysState,
    /** 本代取销信号:cancel()/看门狗到期即 abort —— 预查询不得在取消后继续发
     *  外网请求(§9.4 子改动 3)。实现侧只需「发起前 + 回包后」各查一次。 */
    signal?: AbortSignal,
  ) => Promise<{ billions?: IntelProvider; mcp?: IntelProvider; news?: IntelProvider }>;
  /** 亿信 client 工厂(key 存在 → new BillionsClient;否则 undefined 零网络)。 */
  readonly makeBillionsClient: (apiKey: string | null) => BillionsClient | undefined;
  readonly assembleTools: (keys: KeysState, caps?: Partial<CapsState>, market?: Market) => ToolLike[];
  readonly keepAliveStart: (title: string, body: string) => void;
  readonly stopKeepAlive: () => void;
  // ── 环境 ────────────────────────────────────────────────────────────
  readonly log: AnalysisLog;
  readonly nowMs: () => number;
  readonly isoNow: () => string;
}

/** 内部可变状态(形状单源见 analysisState.ts;snapshot() 浅拷贝外发)。 */
type MutableState = AnalysisState;

export class AnalysisController {
  private readonly deps: AnalysisDeps;
  private readonly st: MutableState;
  /** 快照广播器(订阅集合 + token 合并窗口);构造函数里注入 getSnapshot。 */
  private readonly notifier: AnalysisNotifier<AnalysisSnapshot>;
  /** 历史域(刷新/打开/退出/删除/清空/迁移/落档);自带 history 两套代数与 liveStash。 */
  private readonly history: RunHistoryController;
  // 上次分析运行模式(real|demo):done 写缓存/标记时以 start() 时刻模式为准
  private mode: 'real' | 'demo' = 'demo';
  /** 运行代数:每次 start/取消/新一轮都递增。事件订阅、catch/finally、看门狗均按
   *  「是否仍是当前代」作用域化 —— 否则被取消/中止的孤儿运行迟到 settle 时会停掉
   *  新一轮的保活与看门狗,把新一轮重新打回 cached 冻结(正是要修的那个假死)。 */
  private runSeq = 0;
  /** 本代取消信号(§9.4 子改动 3):cancel()/看门狗/新一代启动都会 abort。
   *  目前只接情报预查询链(fetchIntel → 亿信/mcp/news) —— 那三段是「发了就是
   *  白烧额度」的外网请求,也是取消后唯一还会继续发请求的路径。
   *  runner.run 仍走自己的 abort 通道(取消不强行打断 LLM 流,语义不变)。 */
  private runAbort: AbortController | null = null;
  /** 当前代的事件处理器(构造时只订阅一次,按代分派)。 */
  private runHandler: ((e: PipelineEvent) => void) | null = null;
  /** 看门狗已中止但底层 pipeline 可能仍在跑:此时只接受 done(真跑完的结果不该丢)。 */
  private timedOut = false;
  /** 空闲看门狗(独立单元;this.deps 就绪后在构造函数里实例化)。 */
  private readonly watchdog: RunWatchdog;
  /** runner 事件订阅的退订函数(dispose/effect 重挂释放;null = 未订阅)。 */
  private runnerUnsub: (() => void) | null = null;
  /** 启动前置(storeReady → native 设备注入)的单飞 promise: bootstrap 与
   *  native start() 共用同一次执行;失败后清空,下一次调用可重试。 */
  private storeReadyPromise: Promise<void> | null = null;

  constructor(deps: AnalysisDeps) {
    this.deps = deps;
    // 看门狗:到期即中止本轮(不递增运行代数 —— 真跑完的 done 仍要落地,见 timedOut 门)
    this.watchdog = new RunWatchdog({
      nowMs: () => this.deps.nowMs(),
      onTimeout: () => {
        if (!this.st.running) return;
        const msg = `分析已 ${Math.round(RUN_IDLE_TIMEOUT_MS / 1000)} 秒无任何进展,已中止等待(网络可能在锁屏期间断开)`;
        this.deps.log.error(msg);
        this.timedOut = true;
        this.runAbort?.abort(); // 同上:看门狗到期 = 本代作废,预查询不再发请求
        // 复位并发守卫,让用户能立即重试(孤儿 pipeline 继续跑,事件由 timedOut 门过滤)
        this.deps.runner.abort?.();
        this.st.error = msg;
        this.st.statuses = {};
        this.finishRun();
        this.notifier.notify();
      },
    });
    this.notifier = new AnalysisNotifier<AnalysisSnapshot>({
      getSnapshot: () => this.snapshot(),
      windowMs: TOKEN_NOTIFY_MS,
    });
    this.st = {
      events: [],
      finalDecision: '',
      stockInformation: '',
      running: false,
      error: null,
      partials: {},
      statuses: {},
      dataVersion: 0,
      lastRunTicker: DEMO_TICKER,
      lastRunAt: null,
      market: 'cn',
      settings: deps.loadSettings(),
      hasDone: false,
      history: [],
      historyLoading: false,
      historyError: null,
      viewingRun: null,
    };
    this.history = new RunHistoryController({
      state: this.st,
      runArchive: deps.runArchive,
      store: deps.store,
      log: deps.log,
      notify: () => this.notifier.notify(),
      isRunning: () => this.st.running,
    });
    // runner 订阅随控制器生命周期存在(构造即订阅)。按代分派:换 runHandler
    // 即隔离孤儿运行的事件;无运行时的游离事件(测试/探针直推)仍交给
    // handleEvent,保持旧行为。
    // P1-1(评审 2026-11-09):runHandler 的闭包比的是「处理器自己的 seq」,只要
    // 新一轮 start() 装了新闭包,孤儿运行的事件也会匹配 —— 必须在派发前按事件
    // 自带的 runTag 判来源。runTag 缺省 = 未经 runner 的直推事件,照旧放行。
    this.attachRunner();
  }

  /** 订阅 runner 事件(幂等):dispose 后由 subscribe/effect 重挂恢复。 */
  private attachRunner(): void {
    if (this.runnerUnsub) return;
    this.runnerUnsub = this.deps.runner.subscribe((e) => {
      if (e.runTag !== undefined && e.runTag !== this.runSeq) return;
      if (this.runHandler) this.runHandler(e);
      else this.handleEvent(e);
    });
  }

  /** 释放控制器持有的 runner 订阅与计时器(hook 卸载时调用)。
   *  幂等;之后再次 subscribe() 会重新接上 runner(Fast Refresh/StrictMode
   *  effect 重跑时同一实例仍可继续消费事件)。
   *  R5-04:卸载时有在飞运行 → 作废本代并中止/收尾，不留 running 卡 true、
   *  保活不停、看门狗已清而重挂后无人重 arm 的孤儿。 */
  dispose(): void {
    this.runnerUnsub?.();
    this.runnerUnsub = null;
    if (this.st.running) {
      this.runSeq += 1;
      this.runAbort?.abort();
      this.deps.runner.abort?.();
      this.finishRun();
      this.notifier.notify();
    } else {
      this.watchdog.clear();
    }
    this.notifier.clear();
  }

  /** ── 取消当前分析 ──────────────────────────────────────────────────────
   *  只把 UI/状态拉回可用,不打断 runner 内部的 promise(LLM 客户端未接 abort
   *  通道),孤儿运行的事件由 cancelled 门丢弃。价值:任何卡住的运行都能自己停,
   *  不必重启 App —— 这是「假死」体验的死因(开始按钮 running 时 disabled,
   *  且原来没有第二种出口)。 */
  cancel(): void {
    const s = this.st;
    if (!s.running) return;
    this.deps.log.warn('用户取消分析');
    // 作废当前代:孤儿运行的迟到事件全部丢弃,其 catch/finally 也不再收尾
    // (runHandler 保留旧代闭包:它的 seq 已不匹配 → 事件自然被丢弃)
    this.runSeq += 1;
    // 作废本代预查询:已发出的情报请求不再回注,未发出的不再发(§9.4)
    this.runAbort?.abort();
    // 复位 runner 的并发守卫 —— 否则永不 settle 的运行会让后续 run() 被
    // 「上一次分析仍在进行中」永久拒绝,取消等于什么都没解决
    this.deps.runner.abort?.();
    s.error = '已取消分析';
    s.statuses = {};
    // 分片有意保留(实时视图显示最后进度，test/analysis-controller-history 钉死)；
    // 「半截草稿当报告显示」的诚实性问题改在 UI 侧，见 ReportContent 的 staleNotice。
    this.finishRun();
    this.notifier.notify();
  }

  /** 回到前台时补一次广播:锁屏期间压下的 token 合并帧可能在后台被节流,
   *  回前台刷新一次让用户看到最新进度,而不是等下一个事件。 */
  refresh(): void {
    this.notifier.clear();
    this.notifier.notify();
  }

  // ─── 分析历史归档(展示层;不进 StoreLike)───────────────────────────────
  // B6(评审 2026-11-09):整块历史域已迁到 app/lib/historyController.ts ——
  // historySeq / historyListSeq / liveStash 三份可变状态随之迁出,本类不再需要
  // 同时推理「运行代数」与「历史代数」两套门。以下仅保留公开 API 的薄委托。

  async refreshHistory(migrateLastRun = false): Promise<void> {
    return this.history.refreshHistory(migrateLastRun);
  }

  async openRun(id: string): Promise<boolean> {
    return this.history.openRun(id);
  }

  closeRun(): void {
    this.history.closeRun();
  }

  async deleteRuns(ids: string[]): Promise<void> {
    return this.history.deleteRuns(ids);
  }

  async clearHistory(): Promise<void> {
    return this.history.clearHistory();
  }

  /** bootstrap(lastRun 恢复)与 openRun 共用的正文映射;实现在 historyController。 */
  private applyReportBody(body: Parameters<RunHistoryController['applyReportBody']>[0]): void {
    this.history.applyReportBody(body);
  }

  private recordRun(report: FinalReport, at: string): void {
    this.history.recordRun(report, at, this.mode);
  }

  /** 结束运行态:先释放保活(可能同步抛错)再清标志 —— 否则保活的同步异常会
   *  逃出 finally,让 running 永远停在 true、按钮永远「分析中…」。 */
  private finishRun(): void {
    this.watchdog.clear();
    this.notifier.clear();
    this.st.running = false;
    try {
      this.deps.stopKeepAlive();
    } catch (err) {
      this.deps.log.warn(`释放保活失败:${describeError(err)}`);
    }
  }

  /** UI 快照订阅(hook 挂载 effect 调用;返回退订函数,同 runner.subscribe 契约)。 */
  subscribe(fn: (s: AnalysisSnapshot) => void): () => void {
    this.attachRunner();
    return this.notifier.subscribe(fn);
  }

  snapshot(): AnalysisSnapshot {
    const s = this.st;
    return {
      events: [...s.events],
      finalDecision: s.finalDecision,
      stockInformation: s.stockInformation,
      running: s.running,
      error: s.error,
      partials: { ...s.partials },
      statuses: { ...s.statuses },
      dataVersion: s.dataVersion,
      lastRunTicker: s.lastRunTicker,
      lastRunAt: s.lastRunAt ? { ...s.lastRunAt } : null,
      market: s.market,
      settings: s.settings,
      hasDone: s.hasDone,
      // P2(评审 2026-11-09):直接交回内部数组 —— s.history 只做整替换
      // (:298/:400/:422/:527 全是赋值,无就地修改),每帧拷贝会让 HistoryPanel 的
      // memo 恒失效(快照 120ms 一帧,抽屉开着跑分析时整列表重渲染)。
      history: s.history,
      historyLoading: s.historyLoading,
      historyError: s.historyError,
      viewingRun: s.viewingRun ? { ...s.viewingRun } : null,
    };
  }

  /** 启动链:storeReady → (native 设备注入)→ demo 载入 → lastRun 恢复/演示上下文
   *  → 设置加载 → dataVersion=1。时序与抽取前逐点等价;storeReady 挂起期间
   *  start() 已启动时,恢复段整体跳过(N-2,start() 优先)。 */
  async bootstrap(): Promise<void> {
    // S5-2(评审 2026-11-08):旧实现的 storeReady 之后的半段(injectDeviceStore /
    // loadDemoData / buildStockInformation …)都在 try 外,而调用点是
    // `void ctrl.bootstrap()` —— 任何抛出都是未处理 rejection,启动链静默半截
    // 而 UI 无任何提示。包一层:记日志 + 错误横幅,不再静默。
    try {
      await this.bootstrapInner();
    } catch (err) {
      const msg = describeError(err);
      this.deps.log.error(`启动链异常:${msg}`);
      this.st.error = `启动失败:${msg}`;
      this.notifier.notify();
    }
  }

  private async bootstrapInner(): Promise<void> {
    const d = this.deps;
    const s = this.st;
    const t0 = d.nowMs();
    d.log.info(`应用启动:TS 版投资委员会(web)`);
    // 持久化后端就绪(IndexedDB 打开 + 内存 hydrate / 文件读回)后再加载——
    // freshness 门(同日跳过)需读跨会话 lastDataUpdate/report_date;native 采集
    // 注入先于任何采集(与 start() 共用同一次前置,见 ensureStoreReady)。
    try {
      await this.ensureStoreReady();
    } catch (err) {
      const msg = describeError(err);
      d.log.error(`存储就绪失败:${msg}`);
      s.error = msg;
      this.notifier.notify();
      return;
    }
    // N-2:start() 优先 —— storeReady 挂起期间用户已点「开始分析」(UI 仅按
    // running 禁用按钮),若继续载入 demo / 恢复 lastRun 缓存,会把上次会话的
    // events/statuses/hasDone 覆盖进运行中的会话。守卫:运行中 → bootstrap 到此
    // 为止(设置/数据版本由 start()/构造路径负责);bootstrap 先行完成时 running
    // 恒 false,恢复行为与抽取前逐点等价。
    if (s.running) {
      // 运行中的会话也应该能看到/打开旧记录(openRun 自身有 running 门)
      void this.refreshHistory(true);
      return;
    }
    // 仅空库时载入 demo(有跨会话持久化数据则跳过);日志只在真正写入时打
    // (旧实现无论是否载入都打,真实库下数字误导)。
    if (d.loadDemoData()) {
      d.log.info(`演示数据载入:${d.store.getDatas(DEMO_TICKER).length} 根日K + F10,耗时 ${d.nowMs() - t0}ms`);
    }
    // 上次分析缓存恢复:有缓存 → 恢复展示(报告 Tab/最终决策/采集数据/状态 chips),
    // 不再展示 demo 占位;无缓存 → 现状 demo 上下文(loadDemoData 已无条件调用)
    const last = loadLastRun(d.store);
    if (last) {
      // 恢复展示:报告 Tab/最终决策/采集数据/状态 chips(映射集中在 applyReportBody)
      this.applyReportBody({
        ticker: last.ticker,
        stock_information: last.stock_information,
        final_decision: last.final_decision,
        opinions: last.opinions,
        // 2026-11-28(重构 step 2):经理快照随记录落下,回放不再查注册表
        managerNode: last.managerNode,
        // 恢复路径同步市场:lastRun ticker 即 store 键(规范化产物),反推市场 →
        // 徽标/DataScreen 单位/下拉初始值一致(手动市场时代,恢复不停留默认 cn)
        market: marketOfStoreTicker(last.ticker) ?? s.market,
      });
      s.lastRunAt = { at: last.at, mode: last.mode };
    } else {
      // 演示上下文:预载数据立即生成(采集数据 Tab 运行前有内容;真实运行后覆盖)
      const demoF10 = d.store.getMeta(DEMO_F10_KEY);
      s.stockInformation = buildStockInformation(DEMO_TICKER, {
        inputs: readStockInputs(d.store, DEMO_TICKER),
        f10Text: demoF10,
        today: asiaToday(), // F20:北京日历日(pipeline 缺省同源;UTC 日清晨会差一天)
      });
    }
    // R-20:历史摘要载入不在启动关键路径上(PRD R4「启动零额外开销」/
    // 「启动成本不随历史增长」)——恢复完 lastRun 再后台发一次(带首次迁移),
    // 不 await。写穿异步语义同 recordRun;失败只落 historyError。
    void this.refreshHistory(true);
    this.notifier.notify();
    const loaded = d.loadSettings(); // 与面板保存同步(用户已保存的三键立即生效)
    s.settings = loaded;
    const miss = missingLlmKeys(loaded.keys);
    // F17:指向真实分节名(SettingsPanel「LLM(大模型)」/「外部服务密钥(可选)」;
    // 旧文「模型与密钥」无此节)
    if (miss.length) d.log.warn(`LLM 三键未配置——${describeLlmKeys(loaded.keys)};缺失键请见侧边栏「LLM(大模型)」/「外部服务密钥(可选)」或 app/.env 的 EXPO_PUBLIC_LLM_*`);
    else d.log.info(`LLM 已配置:${describeLlmKeys(loaded.keys)}`);
    d.log.info(`联网搜索供应商:${envValue('TAVILY_API_KEY') ? 'Tavily(优先)' : 'DuckDuckGo(免 key)'}`);
    s.dataVersion = 1; // store 为模块级对象:显式触发重渲染
    this.notifier.notify();
  }

  /** 启动前置单飞:storeReady → native 设备注入(幂等)。bootstrap 与 native
   *  start() 都 await 同一 promise,冷启动首次点击不再早于注入;失败清空缓存,
   *  下一次调用重新尝试(否则一次 storeReady 失败会让会话永不注入)。 */
  private ensureStoreReady(): Promise<void> {
    if (this.storeReadyPromise) return this.storeReadyPromise;
    const p = (async () => {
      await this.deps.storeReady();
      if (this.deps.platform !== 'web') await this.deps.injectDeviceStore?.();
    })();
    this.storeReadyPromise = p;
    void p.catch(() => {
      if (this.storeReadyPromise === p) this.storeReadyPromise = null;
    });
    return p;
  }

  /** 设置面板变更:更新状态 + 持久化 + 能力开关注入。D9:错误横幅仅在非运行态
   *  清空——运行中编辑设置不再掩盖进行中/刚发生的错误。 */
  onSettingsChange(next: SettingsState): void {
    this.st.settings = next;
    this.deps.saveSettings(next);
    this.deps.applyCapabilitySwitches(next);
    if (!this.st.running) this.st.error = null;
    this.notifier.notify();
  }

  /** 分析编排(ticker 由调用方传入,market 由下拉选择):重置 → 北交所拦截 →
   *  市场归一校验 → 保活 → 采集 → intel 预查询 → 上下文组装 → runner.run。 */
  async start(ticker: string, market: Market): Promise<void> {
    // F01 重入守卫:运行中再次 start 直接返回——不清已运行状态
    // (events/decision/statuses/hasDone),不重复启保活/采集/run
    if (this.st.running) return;
    // 新一代:递增代数 + 安装本代处理器。旧代(取消/看门狗中止的孤儿运行)的
    // 事件与 settle 此后一律被代数门丢弃。
    const seq = ++this.runSeq;
    // 新一代:上一代(若还在世)的取消信号作废 —— 它的预查询不该再往上下文里投
    this.runAbort?.abort();
    const runAbort = new AbortController();
    this.runAbort = runAbort;
    // 查看历史中发起新分析 → 先退出查看态(否则新一轮 events 会与历史正文混写)
    this.closeRun();
    this.runHandler = (e) => {
      if (seq === this.runSeq) this.handleEvent(e);
    };    this.timedOut = false;
    const d = this.deps;
    const s = this.st;
    // 输入校验(北交所拦截 + 市场格式归一)已抽成纯函数 app/lib/startGuards.ts:
    // 文案是 UI/PRD 契约,单测可逐字钉住,不必搭起整个控制器。
    // P2（评审 2026-11-21）：校验必须**在重置之前**。旧实现先把 events/
    // finalDecision/partials 等全部清空再校验,于是敲错一个代码就把屏幕上
    // 上一次的分析结果抹掉,只留一条格式错误 —— 而历史里明明还有那份记录,
    // 用户却以为丢了。
    const guard = checkStartInput(ticker, market);
    if (!guard.ok) {
      s.error = guard.message;
      // CR-36:格式错误时徽标与文案同源,不显示上一次的市场(北交所分支不改市场)
      if (guard.market !== null) s.market = guard.market;
      this.notifier.notify();
      return;
    }
    // 校验通过 → 新分析开始:全量重置(R4:lastRun 标记清除;hasDone 撤销——D15)
    s.events = [];
    s.finalDecision = '';
    s.stockInformation = '';
    s.error = null;
    s.partials = {};
    s.statuses = {};
    s.lastRunAt = null;
    s.hasDone = false;
    this.notifier.notify();
    const m = guard.market;
    // S2-2:采集阶段可能把代码解析成另一形式(请求 9988.HK、落库 09988.HK),
    // 后续读 store / 拼上下文 / 跑 runner 都用实际落库值 → 必须是 let。
    let nt = guard.ticker;
    s.market = m;
    // 能力开关经显式注入(settings 面板语义 enabled → 直映;消费点惰性读 config)
    d.applyCapabilitySwitches(s.settings);
    const modeLabel = llmConfigured(s.settings.keys) ? '真实 LLM' : '演示占位 LLM';
    this.mode = llmConfigured(s.settings.keys) ? 'real' : 'demo'; // 缓存/标记以 start() 时刻模式为准
    d.log.info(`开始分析 ${nt}(市场:${m},模式:${modeLabel})`);
    const t0 = d.nowMs();
    s.running = true;
    this.notifier.notify();
    // 看门狗早于采集启动:卡死也可能发生在 collect/intel 阶段(锁屏后 socket 静默死掉)
    this.watchdog.arm();
    // 前台服务保活:分析分钟级,切后台/锁屏保持进程前台;结束在 finally 停止
    d.keepAliveStart(`正在分析 ${nt}`, 'AI 分析进行中,可切到后台等待完成');
    try {
      // R4-12 / R5-05:每次 collect 前无条件等待与 bootstrap 共用的 storeReady
      // (+ native 设备注入由 ensureStoreReady 内部按平台门控)。桌面渲染层
      // platform === 'web'(hasDom),旧实现按 platform 跳过 → 冷启动在
      // storeInit 返回前点击仍会绕过 storeReady。
      try {
        await this.ensureStoreReady();
      } catch (err) {
        // R5-03:看门狗已中止后的迟到拒绝不得覆盖「无任何进展」横幅。
        if (seq !== this.runSeq || this.timedOut) return;
        const msg = describeError(err);
        d.log.error(`启动前置失败:${msg}`);
        s.error = `启动失败:${msg}`;
        this.notifier.notify();
        return;
      }
      if (this.timedOut || seq !== this.runSeq) return;
      // web 走同源代理(绕开 CORS;绝对 URL——SDK 的 new URL 不接受相对路径);
      // Node/真机直连。代理前缀不含 /v1(SDK 自行拼接路径)
      const proxyOrigin = globalThis.location?.origin;
      const proxyBase =
        d.platform === 'web' && proxyOrigin ? `${proxyOrigin}/llm-proxy` : undefined;
      const llm = llmConfigured(s.settings.keys)
        ? d.buildLlm(toLlmConfig(s.settings.keys), proxyBase)
        : d.buildLlm(null);
      let f10Text: string | undefined;
      let snapshot: { price: number; high: number; low: number; open: number } | null = null;
      let stockName: string | null = null;
      let capital: { zongguben: number; liutongguben: number } | null = null;
      const collectSource = m === 'cn' ? 'TDX' : 'Yahoo';
      const collectChannel = d.platform === 'web' ? '代理' : '直连';
      const collectKind = `${collectSource} ${collectChannel}`;
      d.log.info(`正在采集 ${nt} 的真实行情(${collectKind})...`);
      try {
        // web 走同源代理(collectForWeb 市场分派:cn → /tdx-collect;hk/us →
        // /yahoo-collect);真机经 selectCollector/真机桥动态加载(S5:market 由
        // start() 归一化结果分派)——平台接线在 glue 层 collect 注入内
        const collected = await d.collect(nt, m);
        // 阶段边界中止:用户已取消/已被新一轮取代 → 不再往下跑 LLM(不白烧时间和 token)
        // B2(1.0.0 评审):看门狗在采集/情报段到期时也不得继续 —— onTimeout 刻意
        // 不递增 runSeq(已起跑的 pipeline 要允许真 done 落地),所以那两段静默
        // 阶段超时后必须靠 timedOut 自己挡住,否则会「已中止」之后照跑一整轮 LLM。
        if (this.timedOut || seq !== this.runSeq) return;
        // S2-2(评审 2026-11-08):候选解析可能落成另一个形式(请求 9988.HK、命中
        // 09988.HK)。下面读 store / 拼上下文 / 跑 runner 必须用实际落库的 ticker,
        // 否则静默读到空行情出一份空报告。
        if (collected.ticker && collected.ticker !== nt) {
          d.log.info(`代码解析为 ${collected.ticker}(请求 ${nt})`);
          nt = collected.ticker;
        }
        f10Text = collected.f10Text ?? undefined;
        snapshot = collected.snapshot;
        stockName = collected.name;
        capital = collected.capital;
        d.log.info(`采集完成:${d.store.getDatas(nt).length} 根日K${m === 'cn' ? ' + F10' : ''}`);
        s.dataVersion += 1; // 采集数据 Tab 立即刷新
        // 采集阶段不发任何事件(TDX 逐 host 重试可能合法地跑几分钟)→ 阶段边界重置
        // 看门狗,避免把慢但健康的采集误判为死连接
        if (this.runSeq === seq) this.watchdog.arm();
        this.notifier.notify();
      } catch (err) {
        // R4-03:旧代(已取消/新一轮/看门狗已中止)的采集失败不得写进当前会话
        if (seq !== this.runSeq || this.timedOut) return;
        const detail = describeError(err);
        d.log.error(`采集失败:${detail}`);
        s.error = `行情采集失败:${detail}`;
        this.notifier.notify();
        return;
      }
      s.lastRunTicker = nt;
      // 亿信/mcp 情报段(phase out 能力补齐):预查询一次 → 缓存闭包,供
      // buildStockInformation 与 runner.run 双算共享(不重复触发网络)
      const intel = await d.fetchIntel(nt, m, s.settings.keys, runAbort.signal);
      // 同上:取消后不再进 runner.run(B2:看门狗已中止同理)
      if (this.timedOut || seq !== this.runSeq) return;
      // 同上:intel 预查询也是事件静默段
      if (this.runSeq === seq) this.watchdog.arm();
      // 亿信预抓 client 注入(phaseout C1):带 key → 信息面分析师预抓三源+twitter
      // 生效;无 key → undefined(现状 DDG 回退不变)。安全:key 仅进 client 私有
      // 字段——不打印/不落日志/不经服务端代理。
      const billionsClient = d.makeBillionsClient(s.settings.keys.billionsApiKey || null);
      // 采集完成立即生成上下文(委员会真 LLM 需数分钟——不等 done 才显示;
      // runner.run 内部同源重算,结果一致,双算成本 ~ms)
      s.stockInformation = buildStockInformation(nt, {
        inputs: readStockInputs(d.store, nt),
        f10Text,
        snapshot,
        name: stockName,
        capital,
        market: m,
        today: marketToday(m), // 2026-11-19:按市场本地日历日(旧值恒北京 → 美股差一天);cn 与原 asiaToday 等价
        ...(intel.billions ? { billions: intel.billions } : {}),
        ...(intel.mcp ? { mcp: intel.mcp } : {}),
        ...(intel.news ? { news: intel.news } : {}),
      });
      this.notifier.notify();
      const report = await d.runner.run(nt, {
        // P1-1(评审 2026-11-09):把本代标签交给 runner，它会给本运行的每个事件
        // 回填 runTag；订阅侧据此丢弃孤儿运行的迟到事件。
        runTag: seq,
        llm, f10Text, snapshot, name: stockName, capital, market: m, today: marketToday(m), // 2026-11-19 市场本地日历日
        tools: d.assembleTools(s.settings.keys, s.settings.caps, m),
        ...(intel.billions ? { billions: intel.billions } : {}),
        ...(intel.mcp ? { mcp: intel.mcp } : {}),
        ...(intel.news ? { news: intel.news } : {}),
        ...(billionsClient ? { billionsClient } : {}),
      });
      // C1 侧:「分析结束:耗时」仅在成功路径(resolve 出报告)打;失败路径
      // runner 已 emit error 且 resolve(undefined)(U1 契约)——不再打印误导性的
      // 成功耗时信息。
      if (report) d.log.info(`分析结束:耗时 ${((d.nowMs() - t0) / 1000).toFixed(1)}s`);
    } catch (err) {
      // 旧代(已取消/被新一轮取代)或看门狗已中止的异常不得写进当前会话（R5-03）
      if (seq !== this.runSeq || this.timedOut) return;
      // C1:防御性兜底 —— runner 契约(error-handling.md「runner never throws past
      // event boundary」)失败信号唯一通道是 error 事件(单 banner),此处只接
      // runner.run 之外的意外异常(intel/client 组装等),非第二横幅来源。
      const detail = describeError(err);
      d.log.error(`分析失败:${detail}`);
      s.error = detail;
      this.notifier.notify();
    } finally {
      // 只有当前代才收尾:取消/新一轮之后,旧运行的 settle 不得停掉新一轮的
      // 保活与看门狗(那会把新一轮重新打回 cached 冻结的假死)
      if (seq === this.runSeq) {
        // finishRun 内部 try/catch 保活释放:同步异常不得让 running 卡在 true
        this.finishRun();
        this.notifier.notify();
      }
    }
  }

  // ─── runner 事件归约(与抽取前逐条等价;每事件追加 events 并广播快照)─────

  private handleEvent = (e: PipelineEvent): void => {
    const d = this.deps;
    const s = this.st;
    // 任何事件都算「有进展」→ 重置看门狗(节流 ≥1s,见 RunWatchdog)
    if (s.running) this.watchdog.rearm();
    // 纯折叠在 eventReduce.ts:字段改写 + 日志文本;副作用(持久化/广播)留在本类
    const { outcome, logs } = reduceEvent(s as ReducibleState, e, {
      timedOut: this.timedOut,
      roleNodesFor: (key) =>
        enabledRoles()
          .filter((r) => r.stateKey === key)
          .flatMap((r) => [r.nodeName, r.reviseNodeName].filter((n): n is string => !!n)),
    });
    for (const line of logs) {
      if (line.level === 'error') d.log.error(line.message);
      else d.log.info(line.message);
    }
    if (outcome.kind === 'dropped') return;
    if (outcome.kind === 'applied') {
      if (outcome.notify === 'coalesced') this.notifier.scheduleNotify();
      else this.notifier.notify();
      return;
    }
    // done:状态已由归约写入,这里做持久化副作用
    this.finishDone(outcome.report);
    this.notifier.notify();
  };

  /** done 的副作用段(降级判定 / lastRun / 历史归档 / 落盘失败可见 / 撤中止横幅)。 */
  private finishDone(report: FinalReport): void {
    const d = this.deps;
    const s = this.st;
    // 上次分析缓存:仅 done(成功)写;error 不写 → 旧缓存保留(R4)
    // CR-21 + 评审 S1-1/S10-2:降级报告(收尾轮占位/空结论)不算成功 —— 不写
    // lastRun、不进历史归档、不置 hasDone。旧实现先写后判,重启与历史抽屉里会
    // 留下「✓分析完成」的空壳(LastRunRecord 无 degraded 字段,事后无法回辨)。
    const at = d.isoNow();
    if (report.degraded) {
      d.log.error('分析未产出有效最终结论(降级:不写 lastRun / 历史归档)');
      s.hasDone = false;
    } else {
      // 写盘异常(配额满/存储损坏)不得吞掉 done:否则 hasDone 与报告都不落地,
      // 用户看到的是「分析完成但没有结果」且没有任何日志
      try {
        saveLastRun(d.store, report, this.mode, at);
        s.lastRunAt = { at, mode: this.mode };
      } catch (err) {
        d.log.error(`写上次分析缓存失败:${describeError(err)}`);
      }
      // 历史归档(展示层，独立后端)：与 lastRun 并行留档
      this.recordRun(report, at);
      s.hasDone = true; // D15
      // CR-28 + 评审 S3-2:写穿透是异步的,同步读 getLastPersistError 只能看到
      // 「上一次」失败(该次写还在队列里排)。等队列排空后再读并告知用户;
      // flush 自 2026-11-26 起是 StoreLike 必选成员(同步后端平凡 resolve),
      // 旧的可选链/typeof 探针已删 —— 探针当年放跑的就是「后端不实现也不报错」。
      const store = d.store;
      const seqAtDone = this.runSeq;
      // 读侧对偶(§3 未验项):hydrate 跳过过的文件 = 这只股票的本地历史不全,
      // 下一轮采集会把它当新股票整文件重写。与写侧同款「完成了但本地数据有问题」
      // 横幅;写侧错误更紧急,稍后覆盖本条。
      const loadError = store.getLastLoadError();
      if (loadError && this.runSeq === seqAtDone) {
        d.log.error(`本地数据读取失败:${loadError}`);
        s.error = `本地数据部分损坏（已跳过，下次采集可能覆盖该股票历史）：${loadError}`;
      }
      const reportPersistError = (): void => {
        const persistError = store.getLastPersistError();
        if (!persistError || this.runSeq !== seqAtDone) return;
        d.log.error(`本地落盘失败:${persistError}`);
        s.error = `本地保存失败（重启后可能丢失本次结果）：${persistError}`;
        this.notifier.notify();
      };
      void store.flush().then(reportPersistError, () => {});
    }
    // 看门狗已中止但真实结果仍到达:撤掉「已中止」横幅 —— 否则会同时显示
    // 「✗ 分析已 300 秒…已中止」与完成态(S5-5)。降级 done 不撤:它不写 lastRun/
    // 历史、不置 hasDone,撤掉横幅会留下「无结果、无错误、无完成」的空屏(S5 复验)。
    if (this.timedOut && !report.degraded) {
      this.timedOut = false;
      s.error = null;
      d.log.info('看门狗中止后收到完整结果:撤销中止提示');
    }
  }

}
