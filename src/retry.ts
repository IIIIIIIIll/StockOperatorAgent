// LLM 调用重试 —— 移植自 Python core/llms/retry.py
// 可恢复：429/500/502/503/504/连接/超时 → 指数退避 ×3（1s 起，上限 8s）
// 业务错误（400/认证）直抛零延迟；耗尽 reraise 原异常
// 每次退避前 warn(attempt/异常类型/下次间隔),对齐 Python before_sleep。
// 08-11-ts-streaming-output:streamWithRetry —— invokeWithRetry 的流式孪生,
// 同退避/可恢复判定/警告模式;迭代 llm.stream() + concat 聚合,onDelta/onRetry 回调。
// CR-23(2026-11-07):本模块**不接收 AbortSignal** —— cancel()/看门狗只复位 UI 并发
// 守卫,不中断在飞 LLM 请求(退避计时器也不可取消)。后台运行由上游 SDK 超时兜底;
// 需要真取消时先给 invoke/stream 加 signal 参数,再在 events.abort 传播。
//
// → 已于 2026-11 整改:signal 已贯通(retry → ChatOpenAI RunnableConfig →
//   OpenAI SDK),events.abort() 现在会真正中断在飞请求与退避计时器。
//   取消 ≠ 失败:统一抛 name='AbortError' 的错误(src/timeout.ts abortError),
//   上层据此不弹错误条、不重试(AbortError 不命中 isRetryable)。
import { concat } from '@langchain/core/utils/stream';
import { sleepWithAbort, throwIfAborted } from './timeout.ts';
import { warn } from './log.ts';

const ATTEMPTS = 3;
const BASE_DELAY = 1.0;
const MAX_DELAY = 8.0;
const RETRYABLE_STATUS: Record<number, boolean> = {
  429: true,
  500: true,
  502: true,
  503: true,
  504: true,
};

function isRetryable(exc: unknown): boolean {
  if (typeof exc !== 'object' || exc === null) return false;
  const e = exc as { status?: unknown; message?: string };
  if (typeof e.status === 'number' && RETRYABLE_STATUS[e.status]) return true;
  const msg = typeof e.message === 'string' ? e.message.toLowerCase() : '';
  return /connection|connect error|timeout|timed out|network/i.test(msg);
}

/** 退避前 warn 文案:异常类型 + 可恢复错误的 HTTP status 数字码(OpenAI SDK
 *  APIError 带 status;无 status → 维持类名格式)。invoke/stream 两路径共用,
 *  保证文案一致(R2)。 */
function retryWarnMessage(kind: 'invoke' | 'stream', attempt: number, err: unknown, delay: number): string {
  // 异常类型探针:任意 throw 值,运行时 shape 不可静态化(非 Error 实例也取 constructor.name)
  let errType = 'Error';
  if (err && typeof err === 'object' && 'constructor' in err) {
    const ctor = err.constructor;
    if (typeof ctor === 'function' && ctor.name) errType = ctor.name;
  }
  let statusSuffix = '';
  if (err && typeof err === 'object') {
    const status = (err as { status?: unknown }).status;
    if (typeof status === 'number') statusSuffix = ` (HTTP ${status})`;
  }
  return `LLM ${kind} attempt ${attempt} failed with ${errType}${statusSuffix}; retrying in ${delay}s`;
}

export type LlmCallable =
  | { invoke(payload: unknown, config?: unknown): Promise<unknown> }
  | ((payload: unknown, config?: unknown) => Promise<unknown>);

export interface RetryOptions {
  attempts?: number;
  baseDelay?: number;
  /** 取消信号:退避计时器可中断;已取消则不再发起新一轮请求。 */
  signal?: AbortSignal;
}

export async function invokeWithRetry(
  llm: LlmCallable,
  payload: unknown,
  config?: unknown,
  opts?: RetryOptions,
): Promise<unknown> {
  const attempts = opts?.attempts ?? ATTEMPTS;
  const baseDelay = opts?.baseDelay ?? BASE_DELAY;
  const signal = opts?.signal;
  let lastErr: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    throwIfAborted(signal);
    try {
      return typeof llm === 'function' ? await llm(payload, config) : await llm.invoke(payload, config);
    } catch (err) {
      lastErr = err;
      if (!isRetryable(err) || attempt === attempts) throw err;
      const delay = Math.min(baseDelay * 2 ** (attempt - 1), MAX_DELAY);
      warn(retryWarnMessage('invoke', attempt, err, delay));
      await sleepWithAbort(delay * 1000, signal);
    }
  }
  throw lastErr;
}

// ─── 流式调用 + 重试（方案 B agent 级流式,design.md §3） ──────────────────

export interface StreamableLlm {
  stream(payload: unknown, config?: unknown): Promise<AsyncIterable<unknown>> | AsyncIterable<unknown>;
}

export interface StreamWithRetryOptions extends RetryOptions {
  /** 每文本 chunk 增量实时回调(空/工具轮 chunk 不回调)。 */
  onDelta?: (delta: string) => void;
  /** 退避前回调(attempt 从 1 计)。 */
  onRetry?: (attempt: number, err: unknown) => void;
  /** 单次尝试的**空闲**上限(毫秒;默认 IDLE_TIMEOUT_MS,0 = 关)。测试里调小。 */
  idleTimeoutMs?: number;
}

/** 单次尝试的**空闲**上限(连续这么久没有新 chunk 就认定连接已死)。
 *
 *  为什么不是「总时长上限」:`src/llm.ts:85` 刻意没设请求级 timeout —— 基本面
 *  分析师的长 prompt / 长生成可达数分钟,总时长超时会误杀**正常**生成。
 *  但「连续两分钟一个字节都没有」不是长生成,是死 socket。
 *
 *  2026-11-28 Android 真机实测(真实 LLM E2E):多头交易员的请求挂死 → 整个分析
 *  被 RunWatchdog 在 300s 处中止,7 个角色白跑 6 个。加上空闲上限后,挂死的那次
 *  尝试在 120s 抛可重试错误 → 进入下一次尝试(connection/timeout 命中
 *  isRetryable),不再拖死整轮。 */
const IDLE_TIMEOUT_MS = 120_000;

/** 空闲超时错误。消息里带 `timeout` 字样 —— isRetryable 的正则靠它识别。 */
function idleTimeoutError(ms: number): Error & { code: string } {
  const err = new Error(`LLM stream idle timeout: ${Math.round(ms / 1000)}s 无新数据(连接可能已死)`) as Error & {
    code: string;
  };
  err.code = 'STREAM_IDLE_TIMEOUT';
  return err;
}

/** chunk 文本增量提取:content 为 string 直接取;数组取文本段 join;
 *  空/undefined 跳过(工具轮 chunk content 为空,天然过滤)。 */
function extractDeltaText(chunk: unknown): string {
  if (typeof chunk !== 'object' || chunk === null || !('content' in chunk)) return '';
  const content = chunk.content; // unknown:经 'content' in 收窄
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((block) => {
        if (typeof block === 'string') return block;
        if (typeof block === 'object' && block !== null && 'text' in block) return block.text;
        return undefined;
      })
      .filter((t): t is string => typeof t === 'string')
      .join('');
  }
  return '';
}

/** 流式 LLM 调用 + 重试:迭代 llm.stream(),文本增量实时 onDelta;聚合用
 *  @langchain/core/utils/stream 的 concat(正确处理 content 数组/
 *  tool_call_chunks → tool_calls);失败(含流中途断)同 invokeWithRetry
 *  语义(1s 起 ×2 上限 8s ≤3 次),退避前 warn 照 invokeWithRetry 模式,
 *  耗尽 reraise。返回聚合后消息({content, tool_calls})。 */
/** 迭代一次,带**空闲**上限:连续 idleMs 没有新 chunk → 拆流 + 抛可重试错误。
 *  idleMs=0 时退化为普通 next()(测试/关闭空闲检测用)。 */
async function nextIdle(
  iterator: AsyncIterator<unknown>,
  idleMs: number,
): Promise<IteratorResult<unknown>> {
  if (!idleMs) return iterator.next();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const idle = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(idleTimeoutError(idleMs)), idleMs);
    // SAFETY: setTimeout 在 Node 返 Timeout 对象带 unref(),在 RN/browser 返
    // number 没有该成员 —— 两边共用一份代码,只能运行时探。这里只是「别拖住
    // 进程退出」的优化,缺失就跳过,不影响定时器本身。
    (timer as unknown as { unref?: () => void }).unref?.();
  });
  try {
    return await Promise.race([iterator.next(), idle]);
  } catch (err) {
    // 死流:主动拆掉底层连接,否则它会继续占着 socket。
    // **不能 await** —— 卡在 pending await 里的生成器要处理 return() 也得等那个
    // await 先结束(实测:await 会把 40ms 的空闲超时变成永不返回)。发出去即可。
    void Promise.resolve(iterator.return?.()).catch(() => {});
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function streamWithRetry(
  llm: StreamableLlm,
  payload: unknown,
  config?: unknown,
  opts?: StreamWithRetryOptions,
): Promise<{ content: unknown; tool_calls?: unknown }> {
  const attempts = opts?.attempts ?? ATTEMPTS;
  const baseDelay = opts?.baseDelay ?? BASE_DELAY;
  const signal = opts?.signal;
  const idleMs = opts?.idleTimeoutMs ?? IDLE_TIMEOUT_MS;
  let lastErr: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    throwIfAborted(signal);
    try {
      let aggregated: unknown;
      const iterator = (await llm.stream(payload, config))[Symbol.asyncIterator]();
      try {
        for (;;) {
          // 每个 chunk 重新起表:有数据就不算空闲(长生成合法)。
          const step = await nextIdle(iterator, idleMs);
          if (step.done) break;
          const chunk = step.value;
          // 每个 chunk 查一次:上游 SDK 的取消生效有延迟(已开始的 SSE 帧仍会到),
          // 这里保证取消后不再往下游多推一个 token。
          throwIfAborted(signal);
          const text = extractDeltaText(chunk);
          if (text) opts?.onDelta?.(text);
          aggregated = aggregated === undefined ? chunk : concat(aggregated as never, chunk as never);
        }
      } finally {
        // 正常结束 / 抛错都要关迭代器(已关时 return() 返回 done,幂等)。
        // 同样不 await:错误路径上生成器可能还卡在 pending await 里。
        void Promise.resolve(iterator.return?.()).catch(() => {});
      }
      if (aggregated === undefined) return { content: '' }; // 空流(零 chunk)
      if (typeof aggregated === 'object' && aggregated !== null) {
        // 已知:langchain stream chunk 均为消息对象(AIMessageChunk/AIMessage),
        // concat 聚合后仍是消息——原样返回(调用方读 content/tool_calls,且
        // state 消息通道需要真实消息实例,重建 {content,tool_calls} 会破坏
        // LangGraph 消息 coercion)。
        return aggregated as { content: unknown; tool_calls?: unknown };
      }
      // 非对象聚合(如纯字符串 chunk 的假件):不丢文本,原样作为 content 返回。
      return { content: aggregated };
    } catch (err) {
      lastErr = err;
      if (!isRetryable(err) || attempt === attempts) throw err;
      const delay = Math.min(baseDelay * 2 ** (attempt - 1), MAX_DELAY);
      warn(retryWarnMessage('stream', attempt, err, delay));
      opts?.onRetry?.(attempt, err);
      await sleepWithAbort(delay * 1000, signal);
    }
  }
  throw lastErr;
}
