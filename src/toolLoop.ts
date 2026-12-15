// 节点内工具调用循环 —— 移植自 Python core/llms/tool_loop.py
// 契约：≤15 轮；LLM 返回带 tool_calls → 执行工具 → ToolMessage 回流；
// 轮数耗尽且仍在要工具 → 追加"收尾轮"（强约束不再调用；若仍要工具或内容
// 为空 → 两态占位兜底,不执行该轮工具——AL2）；未知工具占位；
// 工具异常 → 占位不 raise（图不中断）；空 tools → 单轮直调
// 08-11-ts-streaming-output:每轮(含收尾轮)改 streamWithRetry 流式;轮末
// tool_calls 非空 → onReset(回滚该轮已流出文本,UI 清 partial)。
import { ToolMessage, type BaseMessage } from '@langchain/core/messages';
import { invokeWithRetry, streamWithRetry, type StreamableLlm } from './retry.ts';
import { safeProgress, type ProgressUpdater } from './progress.ts';
import { isAbortError, raceAbort, throwIfAborted } from './timeout.ts';
import { error, warn } from './log.ts';

export const MAX_TOOL_ROUNDS = 15;

const FINAL_ROUND_INSTRUCTION =
  '工具调用轮数已用尽。请基于以上全部信息（包括联网搜索结果）直接给出完整、明确的最终回答，不要再调用任何工具。';

/** 消息 content → 文本。数组内容块取文本段 join(与 retry.extractDeltaText 同口径);
 *  null/undefined → 空串(不得产出 "undefined");对象无 text 字段 → 空串
 *  (不再盲 String() 成 "[object Object]")。 */
export function contentToText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (content === null || content === undefined) return '';
  if (Array.isArray(content)) {
    return content
      .map((block) => {
        if (typeof block === 'string') return block;
        if (typeof block === 'object' && block !== null && 'text' in block) {
          const text = (block as { text?: unknown }).text;
          return typeof text === 'string' ? text : '';
        }
        return '';
      })
      .join('');
  }
  if (typeof content === 'object') {
    const text = (content as { text?: unknown }).text;
    return typeof text === 'string' ? text : '';
  }
  return String(content);
}

export interface ToolLike {
  name: string;
  /** 工具返回值契约:**字符串**(或它的 Promise)。所有现行工具(web_search /
   *  亿信三件套 / MCP)都返回已格式化的文本,由调用方直接作为 ToolMessage content。
   *  2026-11-28:由 `unknown` 收窄 —— 原来那个 `unknown` 是让调用方无从判断类型,
   *  只剩下 `String(content)` 一条路。若将来真出现 content_and_artifact 的元组形态,
   *  在这里把返回类型放宽即可(toolLoop 的 Array.isArray 分支仍保留)。 */
  invoke(args: Record<string, unknown>): string | Promise<string>;
  /** JSON Schema(OpenAI function parameters 形态;bindTools 序列化用,可选——现有 fake/调用方零改动)。 */
  schema?: Record<string, unknown>;
  /** OpenAI function description(bindTools 序列化用,可选)。 */
  description?: string;
}

export interface InvokeWithToolsOptions {
  tools: ToolLike[];
  maxToolRounds?: number;
  progressUpdater?: ProgressUpdater | null;
  /** 每轮文本增量(逐 chunk 透传;UI 按 token 序追加)。 */
  onDelta?: (delta: string) => void;
  /** 每轮 LLM 重试(退避前回调;调用方转 roleStatus 'retry' 复位)。 */
  onRetry?: (attempt: number, err: unknown) => void;
  /** 轮末 tool_calls 非空 → 回滚该轮已流出文本(调用方经 'retry' 通道清 partial)。 */
  onReset?: () => void;
}

export type LlmCallable =
  | {
      invoke(payload: unknown, config?: unknown): Promise<{ content: unknown }>;
      stream?(payload: unknown, config?: unknown): Promise<AsyncIterable<unknown>> | AsyncIterable<unknown>;
    }
  | ((payload: unknown, config?: unknown) => Promise<{ content: unknown }>);

// 2026-11-28(FR5×DP6):「本轮没产出结论」的三个串与 promptReportText 已搬到
// src/degradation.ts(措辞面,不是 DP)。工具层自己不再用它们做文本替换 ——
// 它只报 closingFallback 这个事实。此处 re-export 只为兼容既有 import。
export {
  EXHAUSTED_NO_ANSWER_TEXT,
  MISSING_DISCIPLINE_TEXT,
  NO_CONCLUSION_TEXT,
  promptReportText,
} from './degradation.ts';

/** invokeWithTools 结果:response 是对外结论载体(content 恒可用——收尾轮非合规
 *  时已替换为占位文案);messages 是真实对话轨迹(真实消息实例,LangGraph 消息
 *  coercion 依赖,不做占位改写)。 */
export interface InvokeWithToolsResult {
  response: { content: unknown };
  messages: Array<[string, string] | BaseMessage>;
  /** AL2 兜底标记:'tool_calls'=收尾轮仍请求工具;'empty'=内容为空(trim 归一);
   *  null=正常结束(轮内自然终止/空 tools 直调/合规收尾)。 */
  closingFallback: 'tool_calls' | 'empty' | null;
}

export async function invokeWithTools(
  llm: LlmCallable,
  query: string,
  config: unknown,
  { tools, maxToolRounds = MAX_TOOL_ROUNDS, progressUpdater, onDelta, onRetry, onReset }: InvokeWithToolsOptions,
): Promise<InvokeWithToolsResult> {
  // Python 以 ("human", query) tuple 起始；后续追加 AIMessage/ToolMessage 对象
  const messages: Array<[string, string] | BaseMessage> = [['human', query]];
  let response: { content: string; tool_calls?: unknown } | null = null;

  /** 单轮 LLM 调用:有 .stream() → streamWithRetry(逐 chunk onDelta);
   *  无 .stream()(离线测试脚本式假件)→ invokeWithRetry + 单次全量 delta。 */
  const roundCall = async (payload: unknown): Promise<{ content: unknown; tool_calls?: unknown }> => {
    // 取消信号必须传到 retry 层：否则退避计时器与「发起新请求前」的 throwIfAborted
    // 全成死代码，取消后仍会再打满 1s/2s/4s 三次上游（评审 2026-11-19 C2）。
    const signal = (config as { signal?: AbortSignal } | undefined)?.signal;
    const streamable = (llm as { stream?: StreamableLlm['stream'] }).stream;
    if (typeof streamable === 'function') {
      return streamWithRetry(llm as StreamableLlm, payload, config, { onDelta, onRetry, signal });
    }
    const out = (await invokeWithRetry(llm, payload, config, { signal })) as { content: unknown; tool_calls?: unknown };
    const text = contentToText(out.content);
    if (text) onDelta?.(text);
    return out;
  };

  for (let round = 0; round < maxToolRounds; round++) {
    response = (await roundCall({ query: messages })) as { content: string; tool_calls?: unknown };
    const toolCalls = response.tool_calls as
      | Array<{ name: string; args: Record<string, unknown>; id: string }>
      | undefined;
    if (!toolCalls?.length) {
      return { response, messages: [...messages, response as BaseMessage], closingFallback: null };
    }
    // 轮末 tool_calls 非空 → 回滚该轮已流出文本(经 roleStatus 'retry' 通道清 partial);
    // 先 warn 记录原因(轮次 + 该轮全部工具名,逗号连接),对齐 retry warn 可读性
    const toolNames = toolCalls.map((c) => c.name).join(', ');
    warn(`工具轮 ${round + 1}:模型请求工具 ${toolNames},回滚该轮中间文本`);
    onReset?.();
    // 进度文案不能写死「联网搜索」:工具集里还有 f10/股东/技术面等非搜索工具,
    // 用户会看到与实际动作无关的进度(P2 评审 2026-11-19)。
    safeProgress(progressUpdater, '正在调用工具。。。');
    messages.push(response as BaseMessage);
    const toolByName = new Map(tools.map((t) => [t.name, t]));
    // P2（评审 2026-11-21）：单个工具调用必须可被取消。旧实现直接
    // `await tool.invoke(...)`：用户取消后 web_search 可能卡在响应体读取
    // （fetchWithTimeout 在收到 header 时就清了计时器，src/webSearch.ts 随后
    // await resp.text() 无超时）—— run() 一直不结算、socket 不放，UI 却早已
    // 报「已取消」。用 race 把 invoke 与 abort 信号挂在一起。
    const signal = (config as { signal?: AbortSignal } | undefined)?.signal;
    for (const call of toolCalls) {
      const tool = toolByName.get(call.name);
      let content: unknown;
      if (tool) {
        try {
          // 工具 invoke 可为 async(如 web_search 的 fetch searcher)——必须 await,
          // 否则 Promise 未解包直接 String() 成 "[object Promise]";rejection 同样
          // 在此 catch(异步工具异常 → 占位不 raise,对齐 Python try/except 语义)。
          // P2(评审 2026-11-21):降级前必须留痕 —— 旧实现默默换成占位文本,
          // 工具全挂时报告建立在占位符上而日志一片干净,无从诊断
          //(.trellis/spec/error-handling.md「Log first, degrade second」).
          throwIfAborted(signal);
          // invoke 可能是同步值也可能返回 Promise → 统一包成 Promise 再与取消信号 race
          content = await raceAbort(Promise.resolve(tool.invoke(call.args)), signal);
          if (Array.isArray(content)) content = content[0]; // content_and_artifact 形态
        } catch (err) {
          // 取消 ≠ 工具失败:AbortError 必须原样上抛,不得写成占位 ToolMessage
          // 污染对话轨迹(R4-06)。
          if (isAbortError(err)) throw err;
          warn(`工具 ${call.name} 执行失败,已降级为占位文本: ${(err as Error).message}`);
          // 占位文本必须带工具名:写死「联网搜索失败」时,模型看到的是「web_search
          // 失败」而调用的其实是别的工具 → 会换工具重试、白烧轮次与 token
          // (P2 评审 2026-11-19)。
          content = `（${call.name} 执行失败：${(err as Error).message}）`;
        }
      } else {
        // 模型点名了一个不存在的工具:同样留痕(占位文本会进下一轮上下文,
        // 没日志时看起来就像模型自己在胡说)
        warn(`工具 ${call.name} 未注册,已降级为占位文本`);
        content = `（未找到工具 ${call.name}）`;
      }
      messages.push(new ToolMessage({ content: contentToText(content), tool_call_id: call.id }));
    }
    safeProgress(progressUpdater, '工具执行完成。。。');
  }

  // 轮数耗尽且模型仍在要工具：追加收尾轮（有界 +1 次 LLM 调用,同样流式）。
  // 收尾轮不执行任何工具——执行会突破「+1 次」上界(整改审计否决)。模型不服从
  // 强约束(仍返 tool_calls)或交白卷(content 经 String().trim() 归一后为空,
  // 覆盖空白串/非字符串形态)→ 两态占位兜底(AL2):error 先记录再降级,onReset
  // 清该轮已流出文本('retry' 通道),以占位 content 替代 response(messages
  // 保持真实轨迹),closingFallback 标记供调用方调整 roleStatus(agents.ts
  // 非合规终态不再无条件标 'done')。
  if (response !== null && ((response as { tool_calls?: Array<unknown> }).tool_calls?.length ?? 0) > 0) {
    safeProgress(progressUpdater, '搜索轮数已用尽，正在整理最终回答。。。');
    messages.push(['human', FINAL_ROUND_INSTRUCTION]);
    const final = await roundCall({ query: messages });
    const finalToolCalls = final.tool_calls as Array<{ name: string }> | undefined;
    const finalText = contentToText(final.content);
    const disobeyed = (finalToolCalls?.length ?? 0) > 0;
    const names = (finalToolCalls ?? []).map((c) => c.name).join(', ');
    if (disobeyed || !finalText.trim()) {
      error(
        `收尾轮未产出最终回答(${disobeyed ? `仍请求工具:${names}` : '内容为空'}),已以占位文案兜底`,
      );
      onReset?.();
      return {
        // 2026-11-28(FR5×DP6):不替换文案。工具层只报「为什么没拿到回答」,
        // 写哪句话归调用方(DP5 角色层)决定 —— 那一格由此消失。
        response: { content: '' },
        messages: [...messages, final as BaseMessage],
        closingFallback: disobeyed ? 'tool_calls' : 'empty',
      };
    }
    return { response: final, messages: [...messages, final as BaseMessage], closingFallback: null };
  }
  return { response: response as { content: string }, messages, closingFallback: null };
}
