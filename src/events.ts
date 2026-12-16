// 事件流 runner —— ProgressUpdater 协议 → 订阅事件(Node 与 App 共用)
// run(ticker):采集(可注入 client)→ buildStockInformation → 委员会 →
// 最终报告;progress/report/done/error 事件按序发射。
// 08-11-ts-streaming-output:新增 token(流式文本增量)/roleStatus(角色生命周期)
// —— node 为图节点名(区分初稿/修订轮),roleKey 为 stateKey(经 ROLES 查表映射)。
import { HumanMessage } from '@langchain/core/messages';
import type { StoreLike } from './store.ts';
import { buildStockInformation } from './pipeline.ts';
import { readStockInputs } from './storeInputs.ts';
import { enabledRoles, makeInvestmentCommittee, type Role } from './committee.ts';
import { makeLlm } from './llm.ts';
import type { BillionsClient } from './billionsClient.ts';
import { prefetchMaterials } from './prefetch.ts';
import { getLastBusinessDay } from './gates.ts';
import type { Market } from './market.ts';
import type { ProgressUpdater, RoleStatus } from './progress.ts';
import type { PipelineDeps } from './pipeline.ts';
import { EXHAUSTED_NO_ANSWER_TEXT, NO_CONCLUSION_TEXT, type ToolLike } from './toolLoop.ts';
import { isAbortError, throwIfAborted } from './timeout.ts';
import { warn } from './log.ts';

/** 单个运行内发生的事件体。与 PipelineEvent 分开,便于 run() 统一追盖 runTag。 */
type PipelineEventBody =
  | { type: 'progress'; message: string }
  | { type: 'report'; key: string; tabTitle: string; content: string }
  | { type: 'token'; roleKey: string; node: string; delta: string }
  | { type: 'roleStatus'; roleKey: string; node: string; status: RoleStatus }
  | { type: 'done'; report: FinalReport }
  | { type: 'error'; error: string };

/** runTag:发起该事件的运行标签(调用方经 RunOptions.runTag 提供)。
 *  用途(评审 2026-11-09 P1-1):取消/看门狗中止后的孤儿 pipeline 仍在 emit,
 *  而订阅集合是共享的、事件本身不带来源 —— 没有标签时控制器无法把孤儿事件
 *  与当前运行分开(旧代 token 会混进新运行的 partials、旧 done 会被当新运行归档)。
 *  缺省 undefined = 未经 runner 的直推事件(测试/探针),消费方保持旧行为。 */
export type PipelineEvent = PipelineEventBody & { runTag?: number };

export interface Opinion {
  key: string;
  tabTitle: string;
  content: string;
  /** 归档回放用的角色快照(2026-11-28,重构 step 2)。
   *
   *  为什么写进数据里:历史回放原先拿 `key` 去**当前**角色注册表查 `stateKey`,
   *  再写 nodeName —— 那就是矩阵里的 `FR8×DP5`。改一个角色的 stateKey,
   *  旧归档的状态芯片会静默消失。现在装配层(events.ts,手里本来就有注册表)
   *  把词汇**快照**写进记录;回放只读数据。
   *  旧归档没有这两个字段 → 回放不猜(状态留空),不抛错。 */
  nodeName?: string;
  reviseNodeName?: string;
}

export interface FinalReport {
  ticker: string;
  stock_information: string; // build_stock_information 输出（采集数据 Tab）
  final_decision: string;
  opinions: Opinion[]; // 各角色报告（含多空初稿+修订版）
  /** 经理节点的归档快照(2026-11-28):回放“done 标记”不再读注册表。 */
  managerNode?: string;
  /** true = 最终结论为空或占位兜底（收尾轮失败/空流）；消费方不得当作成功。 */
  degraded?: boolean;
}

export interface RunOptions extends Omit<PipelineDeps, 'inputs' | 'progress'> {
  llm?: unknown; // 注入;缺省 makeLlm()
  config?: unknown;
  /** 运行标签(评审 2026-11-09 P1-1):由控制器的运行代数提供,回填到本运行
   *  发出的每个事件的 runTag 上 —— 订阅方据此丢弃孤儿运行的迟到事件。 */
  runTag?: number;
  /** 工具注入（亿信三件套 + web_search；App 层组装，web 端 key 在 localStorage）。 */
  tools?: ToolLike[];
  /** 亿信客户端注入（web 端 localStorage key → 信息面分析师预抓三源+twitter；
   *  缺省 → 现状：分析师内部回退无 key client，亿信路径静默关闭、DDG 兜底）。 */
  billionsClient?: BillionsClient;
  /** 市场（S4，继承自 PipelineDeps）：提示词/日期/管道块分支；缺省 cn。 */
  market?: Market;
  /** 外部取消信号(可选):探针/桌面侧甲方可自己控取消 —— 与 runner.abort()
   *  等效,只是源头在调用方。已取消 → 不发把干运行(直接 resolve undefined)。 */
  signal?: AbortSignal;
}

export interface PipelineRunner {
  subscribe(listener: (e: PipelineEvent) => void): () => void;
  /** `opts` **必填**:`today`(市场本地日历日)自 2026-11-28 起是必填项
   *  (FR4×DP8 —— pipeline 不再读时钟)。以前 `opts?` 允许 `run(ticker)`,
   *  那会让 `today` 落回一个未被测的默认值。 */
  run(ticker: string, opts: RunOptions): Promise<FinalReport | undefined>;
  /** 取消当前运行:复位并发守卫 **并** 中断在飞 LLM 请求。
   *  没有它,看门狗/用户取消后任何后续 run() 都会被 C2 守卫永久拒绝
   *  ("上一次分析仍在进行中"),而 await 永不返回的运行根本不会复位。
   *  2026-11:不再只是「复位标志」—— AbortController 经 RunnableConfig 下传到
   *  ChatOpenAI / OpenAI SDK(含退避计时器),真取消 socket 与流。 */
  abort?(): void;
}

/** LangGraph 聚合异常(如 superstep 并行节点全失败)含 errors[]——提取具体原因。 */
export function describeError(err: unknown): string {
  if (typeof err === 'object' && err !== null) {
    const e = err as { message?: unknown; errors?: unknown };
    if (Array.isArray(e.errors) && e.errors.length) {
      const parts = e.errors.map((x) => {
        const m = (x as { message?: unknown })?.message;
        if (typeof m === 'string') return m;
        let s: string | undefined;
        try {
          s = JSON.stringify(x);
        } catch {
          s = undefined;
        }
        return s ? s.slice(0, 200) : String(x);
      });
      return parts.join('; ');
    }
    if (typeof e.message === 'string') return e.message;
  }
  return String(err);
}

/** 创建 pipeline runner（Node 探针与 App 共用）。 */
export function createPipelineRunner(store: StoreLike): PipelineRunner {
  const listeners = new Set<(e: PipelineEvent) => void>();
  // C2 并发守卫:实例级(模块单例 app/lib/runner.ts:77 与探针 runner 各自独立)。
  // 入口同步置位(先于任何 await),done/catch 两路径复位;busy 拒绝不改状态。
  let running = false;
  // 当前运行的取消控制器(abort() 与外部 opts.signal 都汇到这里)
  let currentAbort: AbortController | null = null;
  // 运行代数:abort() 与每次 run() 都递增。孤儿 pipeline 迟到结束时只在自己
  // 仍是当前代时才复位 running —— 否则会把新一轮的 running 清掉(同 tick 可重入)。
  let runSeq = 0;

  // S1-4(评审 2026-11-08):订阅者抛错仍不阻断其余订阅者,但不再完全静默 ——
  // emit 每个 delta 都调,全量打日志会涨掉输出,故前 5 次记 warn + 累计计数留痕。
  let subscriberErrors = 0;
  function emit(e: PipelineEvent): void {
    for (const fn of listeners) {
      try {
        fn(e);
      } catch (err) {
        subscriberErrors += 1;
        if (subscriberErrors <= 5) {
          warn(
            `事件订阅者抛错(已忽略,累计 ${subscriberErrors} 次,事件 ${e.type}):${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    }
  }

  // node → roleKey 映射契约:初稿节点查 nodeName,修订节点查 reviseNodeName
  // (同 stateKey);查不到 → 原样用 node(events 仍可消费)。
  // 按运行构造(评审 2026-11-09 P1-1):每个运行必须把自己的 runTag 刷到事件上,
  // 共享一份 updater 就只能盖最近一次 run 的标签 —— 那正是孤儿事件被误收的成因。
  function makeUpdater(emitRun: (e: PipelineEventBody) => void, roles: Role[]): ProgressUpdater {
    return {
      info: (message) => emitRun({ type: 'progress', message }),
      pushReport: (key, content) => {
        const role = roles.find((r) => r.stateKey === key);
        emitRun({ type: 'report', key, tabTitle: role?.tabTitle ?? key, content });
      },
      pushDelta: (node, delta) => {
        const role = roles.find((r) => r.nodeName === node || r.reviseNodeName === node);
        emitRun({ type: 'token', roleKey: role?.stateKey ?? node, node, delta });
      },
      pushStatus: (node, status) => {
        const role = roles.find((r) => r.nodeName === node || r.reviseNodeName === node);
        emitRun({ type: 'roleStatus', roleKey: role?.stateKey ?? node, node, status });
      },
    };
  }

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /** 放弃当前运行:只复位并发守卫,不中断底层 pipeline(LLM 客户端未接 abort)。
     *  没有它,取消/看门狗中止后任何后续 run() 都会被 C2 守卫永久拒绝
     *  ("上一次分析仍在进行中"),而 await 永不返回的运行根本不会复位。 */
    abort() {
      runSeq += 1;
      running = false;
      const ac = currentAbort;
      currentAbort = null;
      ac?.abort();
    },

    async run(ticker, opts) {
      // C2 守卫:入口(任何 await 之前)同步检查+置位 —— 同 tick 二次调用(如
      // __soa.start 直调)即可见 running=true,以 error 事件(busy 语义)拒绝并
      // resolve(undefined);不得启动第二个 pipeline、不得交错事件。
      if (running) {
        emit({ type: 'error', error: '上一次分析仍在进行中,请等待完成后再试', ...(opts.runTag === undefined ? {} : { runTag: opts.runTag }) });
        return undefined;
      }
      running = true;
      const mySeq = ++runSeq;
      // 本次运行的事件标签:调用方给定优先(控制器用自己的运行代数),否则用
      // runner 内部代数 —— 两者都只用于“把事件归到哪一次运行”,不参与并发守卫判定。
      const runTag = opts.runTag ?? mySeq;
      const emitRun = (e: PipelineEventBody): void => emit({ ...e, runTag });
      // 取消控制：外部 signal 与 run 自己的 controller **两者都必须生效**。
      // P1（评审 2026-11-21）：旧实现 `signal = opts.signal ?? ownAbort.signal`，
      // 有外部 signal 时本次运行只监听外部那个 —— `abort()` 于是 abort 了一个
      // 没人监听的 controller，却仍把 running 置 false。后果：守卫已释放、调用方
      // 可再启一轮，而旧 pipeline 继续打到上游直到 600–900s 结束（双跑 + 双份
      // LLM 花费）。`RunOptions.signal` 文档说它与 abort() 等效，等效必须是双向的。
      // controller 必须在任何可能抛错的初始化之前就位，且 signal 先取内部那个，
      // 否则 `AbortSignal.any` 在 try 外抛错会把 running 永久留在 true。
      const ownAbort = new AbortController();
      currentAbort = ownAbort;
      let signal: AbortSignal = ownAbort.signal;
      // 仅当自己仍是当前代时才复位(abort()/新一轮会让旧代失效)
      const releaseRunning = () => {
        if (mySeq === runSeq) running = false;
      };
      try {
        if (opts.signal) signal = AbortSignal.any([opts.signal, ownAbort.signal]);
        // 角色表一次定型(2026-11 整改):此前 makeUpdater 每个事件都调
        // enabledRoles() —— 该函数读**实时**开关,而图在 committee.ts:163 已按
        // 构图时刻的快照定型。运行中切开关 → 同一节点的 roleKey 中途变名,
        // 流式文本从 tab 里丢失、完成时角色进不了 opinions。
        // P2(评审 2026-11-21):这两行必须在 try 内 —— 旧实现只把 running = true
        // 放在 try 外、把它俩放在 try 外，一旦 enabledRoles() 抛错就没人 reset，
        // 后续 run 全被"上一次分析仍在进行中"永久拒绝直到重启。
        const roles = enabledRoles();
        const updater = makeUpdater(emitRun, roles);
        throwIfAborted(signal); // 已取消 → 不发把干运行
        emitRun({ type: 'progress', message: `开始分析 ${ticker}...` });

        // S4:市场线程(缺省 cn 逐字节不变)。mcp 情报注入点在 App 层
        // (runner.makeMcpIntel → deps.mcp)——本文件不调 makeMcpIntel,
        // hk/us 跳过注入由 App 层按 market 决定;pipeline 块 4 占位兜底。
        const market = opts.market ?? 'cn';

        // 1. 组装 stock_information(图前 enrichment 唯一组装点;数据已由
        //    Node 侧采集写入 store —— 见 tools/probe.mts;App 端注入/预载)
        const info = buildStockInformation(ticker, {
          ...opts,
          inputs: readStockInputs(store, ticker),
          progress: updater,
          market,
        });

        // 2. 委员会(事件经 updater 实时发射)
        // signal 进 RunnableConfig:ChatOpenAI 从 runnableConfig.signal 取信号
        // (@langchain/core chat_models) → OpenAI SDK 取消 socket。
        // 2026-11-28(FR5×DP8):`today` 也走这条口子 —— 角色系统提示里的
        // {current_date} 要的是**已过 biz-day 回溯**的日期(周六/周日 → 周五),
        // 而 pipeline 要的是当天;两个值不同,所以在这里分开算。
        const config = {
          ...(opts.config as Record<string, unknown> | undefined ?? { configurable: { thread_id: '1' } }),
          signal,
          today: getLastBusinessDay(opts.today),
        };
        const llm = opts.llm ?? makeLlm();
        // 信息面素材预抓:在**建图前**起 promise —— 抓取发生在编排层,不在角色里
        // (2026-11-28,FR4×DP5)。仍然与其它专家的 LLM 调用并行:promise 立刻启程,
        // 信息面节点只是 await 它。角色未注册 → 不起(不要白烧额度)。
        // .catch 仅防「图早退/节点未跑到」时的 unhandled rejection;取消语义不变
        // —— 角色 await 同一个 promise,仍会收到 AbortError。
        const materials = roles.some((r) => r.nodeName === 'information_analyst')
          ? prefetchMaterials(ticker, { client: opts.billionsClient, signal, market })
          : undefined;
        materials?.catch(() => {});
        const graph = makeInvestmentCommittee(config, updater, llm as never, opts.tools, { materials, market, roles });
        const initial = {
          messages: [new HumanMessage(`请帮我分析一下 ${ticker}`)],
          target_stock_ticker: ticker,
          stock_information: info,
          market,
        };
        // 迭代流以执行图（LangGraph JS 惰性执行;事件经 updater 实时发射）
        for await (const _chunk of await graph.stream(initial, config as never)) {
          /* 节点已完成;报告已由 pushReport 事件发出 */
        }
        // 取消后不再拼报告(同上:取消不是成功,不能 emit done)
        throwIfAborted(signal);
        const state = await graph.getState(config as never);
        const values = state.values as Record<string, unknown>;

        // 3. 最终报告对象
        const opinions: Opinion[] = [];
        for (const r of roles) {
          const v = values[r.stateKey ?? ''];
          if (Array.isArray(v)) {
            for (const m of v as Array<{ content?: unknown }>) {
              if (typeof m?.content === 'string') {
                opinions.push({
                  key: r.stateKey!,
                  tabTitle: r.tabTitle!,
                  content: m.content,
                  nodeName: r.nodeName,
                  reviseNodeName: r.reviseNodeName,
                });
              }
            }
          } else if (typeof v === 'string' && r.kind !== 'manager') {
            opinions.push({
              key: r.stateKey!,
              tabTitle: r.tabTitle!,
              content: v,
              nodeName: r.nodeName,
              reviseNodeName: r.reviseNodeName,
            });
          }
        }
        const finalDecision = typeof values.final_decision === 'string' ? values.final_decision : '';
        const report: FinalReport = {
          ticker,
          stock_information: info,
          final_decision: finalDecision,
          // CR-21:占位/空结论不算成功——消费方(历史缓存/UI)据此区分降级终态
          degraded:
            finalDecision.trim() === '' ||
            finalDecision === EXHAUSTED_NO_ANSWER_TEXT ||
            finalDecision === NO_CONCLUSION_TEXT,
          opinions,
          managerNode: roles.find((r) => r.kind === 'manager')?.nodeName,
        };
        emitRun({ type: 'done', report });
        releaseRunning(); // done 路径复位:状态变可用,后续 run 正常执行
        return report;
      } catch (err) {
        if (isAbortError(err) || signal.aborted) {
          // 取消 ≠ 失败：不 emit error(控制器已自己复位 UI)，也不把
          // "The operation was aborted" 当故障弹红条。
          // 但守卫必须释放：外部 opts.signal 取消时没人调 runner.abort()，
          // 不在这里复位会让 running 恒 true，后续 run 全被"上一次分析仍在
          // 进行中"永久拒绝(评审 2026-11-19 L10-3/C1)。
          releaseRunning();
          return undefined;
        }
        // 契约(error-handling.md「runner never throws past event boundary」):
        // 运行期/配置期失败一律以 `error` 事件(携带 describeError 消息文本)
        // 上报,run() resolve(undefined)而非 rethrow —— 失败信号唯一通道是
        // 事件,UI/探针经 subscribe 消费,不越过事件边界抛错。
        const message = describeError(err);
        emitRun({ type: 'error', error: message });
        releaseRunning(); // catch 路径复位:失败终态后 runner 回到可用状态
        return undefined;
      } finally {
        if (currentAbort === ownAbort) currentAbort = null;
      }
    },
  };
}
