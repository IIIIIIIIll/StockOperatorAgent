// 报告内容 —— 按角色 key 渲染(观点 expander / 非观点平铺 / 最终结论)
// 由 App 的主 Tab 条驱动,对齐 Python report_tabs 渲染 dispatch。
// 08-11-ts-streaming-output:打字机增量接入——每槽位 partial ?? report(最终
// 内容权威),running 且 partial 非空时尾部渲染光标「▍」;流式中的槽位默认展开。
import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useTheme, type Theme } from '../theme';
import MarkdownText from './MarkdownText';
import type { RoleStatus } from '../../src/progress.ts';
import { useThrottledText } from '../hooks/useThrottledText';

const CURSOR = '▍';

interface Props {
  roleKey: string; // stateKey(final_decision / bullish_opinions / ...)
  opinion: boolean; // 观点 key → expander
  tabTitle: string;
  reports: Array<{ key: string; content: string }>; // 已过滤该 key 的报告事件
  finalDecision: string;
  partials: Record<string, string>; // node → 流式增量缓冲
  statuses: Record<string, RoleStatus>; // node → 角色生命周期状态
  nodeName: string; // 该 tab 的初稿/主节点
  reviseNodeName?: string; // opinion 修订节点
}

/** 槽位渲染:{node} partial ?? fallback(报告);streaming(running 且 partial 非空)
 *  → 尾部光标。stale = 无报告且非运行中（取消/失败后留下的半截草稿）——
 *  取消保留分片是既定设计（test/analysis-controller-history 钉死），但必须
 *  在 UI 上标明它是未完成草稿，不能当报告展示（评审 2026-11-19 L6-2）。 */
function streamText(
  partials: Record<string, string>,
  statuses: Record<string, RoleStatus>,
  node: string,
  fallback: string | undefined,
): { text: string; streaming: boolean; stale: boolean } {
  const partial = partials[node] ?? '';
  const streaming = statuses[node] === 'running' && partial.length > 0;
  const text = partial || fallback || '';
  const stale = partial.length > 0 && !streaming && !fallback;
  return { text: streaming ? text + CURSOR : text, streaming, stale };
}

export default React.memo(function ReportContent({
  roleKey, opinion, tabTitle, reports, finalDecision, partials, statuses, nodeName, reviseNodeName,
}: Props) {
  const theme = useTheme();
  const styles = React.useMemo(() => makeStyles(theme), [theme]);
  // 展开态按槽位索引记录;跨角色泄漏由 App.tsx 的 key={stateKey} remount 兜底
  const [expanded, setExpanded] = React.useState<Record<number, boolean>>({});
  // 节点 live 文本(partial 优先),节流后再交给 markdown 解析 —— 见 useThrottledText:
  // 快照 120ms 一帧,而全量重解析每帧都是数百节点,安卓表现为打字卡顿。
  const liveNode = partials[reviseNodeName ?? ''] ? (reviseNodeName as string) : nodeName;
  const throttledNode = useThrottledText(partials[liveNode] ?? '');
  const throttledPartials = React.useMemo(
    () => (throttledNode ? { ...partials, [liveNode]: throttledNode } : partials),
    [partials, liveNode, throttledNode],
  );

  if (roleKey === 'final_decision') {
    const { text, stale } = streamText(throttledPartials, statuses, nodeName, finalDecision);
    return (
      <ScrollView style={styles.container}>
        {text ? (
          <View style={styles.finalCard}>
            {/* P1（评审 2026-11-21）：此处旧实现只取 text、丢掉 stale，于是取消/失败/看门狗
                中断后的半截草稿会以 finalCard（主色、权威感）直接渲染成"最终投资决策"，
                没有任何提示。观点槽（:99）与非观点（:120）都早已就地标注，只漏了这一支。 */}
            {stale ? <Text style={styles.staleNotice}>已中断：以下是未完成的草稿，非最终内容。</Text> : null}
            <MarkdownText content={text} />
          </View>
        ) : (
          <Text style={styles.muted}>分析完成后此处显示最终投资决策。</Text>
        )}
      </ScrollView>
    );
  }

  // 观点 key → 初稿/修订两槽位(partial ?? 对应 report;report 事件按序)。
  // 提升到 hooks 区:下面的锁存 effect 要用它，而 hooks 不能写在条件分支里。
  const slots = React.useMemo(
    () =>
      opinion
        ? [
            { node: nodeName, title: '初稿', fallback: reports[0]?.content },
            { node: reviseNodeName ?? nodeName, title: '对抗修订', fallback: reports[1]?.content },
          ]
        : [],
    [opinion, nodeName, reviseNodeName, reports],
  );

  /** P2（评审 2026-11-21）：把「这次运行里出现过流式」的槽位锁存为展开。
   *  report 事件会删掉 partial(eventReduce)，于是 streaming 由 true 变 false ——
   *  旧实现 `open = expanded[i] ?? streaming` 就让卡片在正文写完的那一刻自己折叠。
   *  这里只在 expanded[i] 还是 undefined 时写入，用户手动收起不会被覆盖。 */
  React.useEffect(() => {
    if (!slots.length) return;
    setExpanded((prev) => {
      let changed = false;
      const next = { ...prev };
      slots.forEach((slot, i) => {
        const streaming = statuses[slot.node] === 'running' && (partials[slot.node] ?? '').length > 0;
        if (streaming && next[i] === undefined) {
          next[i] = true;
          changed = true;
        }
      });
      return changed ? next : prev;
    });
  }, [slots, statuses, partials]);

  if (opinion) {
    const hasAny = reports.length > 0 || slots.some((s) => (partials[s.node] ?? '') !== '');
    if (!hasAny) {
      return (
        <ScrollView style={styles.container}>
          <Text style={styles.muted}>{tabTitle}报告尚未产生(对抗修订后同 key 含初稿与修订版,可展开)。</Text>
        </ScrollView>
      );
    }
    return (
      <ScrollView style={styles.container}>
        {slots.map((slot, i) => {
          const { text, streaming, stale } = streamText(throttledPartials, statuses, slot.node, slot.fallback);
          if (!text) return null; // 槽位暂无内容(如修订尚未开始)
          // P2（评审 2026-11-21）：流式时立刻展开（无闪烁），并由上面的 effect
          // 把「曾经流式过」锁存进 expanded —— 否则 report 事件删掉 partial 后
          // streaming 变 false，正文刚写完的瞬间卡片会自己折叠。
          const open = expanded[i] ?? streaming;
          return (
            <View key={slot.title} style={styles.opinionCard}>
              <Pressable onPress={() => setExpanded((s) => ({ ...s, [i]: !open }))} accessibilityRole="button" aria-expanded={open}>
                <Text style={styles.opinionTitle}>{slot.title} {open ? '▾' : '▸'}</Text>
              </Pressable>
              {open && stale ? <Text style={styles.staleNotice}>已中断：以下是未完成的草稿，非最终内容。</Text> : null}
              {open ? <MarkdownText content={text} /> : null}
            </View>
          );
        })}
      </ScrollView>
    );
  }

  // 非观点 → 平铺:partial ?? 最新报告(最终内容权威)
  const { text, stale } = streamText(throttledPartials, statuses, nodeName, reports[reports.length - 1]?.content);
  if (!text) {
    return (
      <ScrollView style={styles.container}>
        <Text style={styles.muted}>{tabTitle}报告尚未产生。</Text>
      </ScrollView>
    );
  }
  return (
    <ScrollView style={styles.container}>
      <View style={styles.opinionCard}>
        {stale ? <Text style={styles.staleNotice}>已中断：以下是未完成的草稿，非最终内容。</Text> : null}
        <MarkdownText content={text} />
      </View>
    </ScrollView>
  );
});

function makeStyles(theme: Theme) {
  return StyleSheet.create({
    container: { flex: 1, padding: theme.spacing.md },
    opinionCard: { backgroundColor: theme.colors.surface, borderRadius: theme.radius.md, padding: theme.spacing.md, marginBottom: theme.spacing.sm, borderWidth: 1, borderColor: theme.colors.border },
    opinionTitle: { fontSize: 13, fontWeight: '600', color: theme.colors.primary },
    finalCard: { backgroundColor: theme.colors.surface, borderRadius: theme.radius.md, padding: theme.spacing.md, borderWidth: 1, borderColor: theme.colors.primary },
    muted: { color: theme.colors.textSecondary, fontSize: 13 },
    staleNotice: { color: theme.colors.warn, fontSize: 12, fontWeight: '600', marginBottom: theme.spacing.xs },
  });
}
