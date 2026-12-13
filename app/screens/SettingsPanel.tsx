// 设置面板 —— 分类重排 + LLM 可达性监测 + 缺键红色禁用
// 分节:1) LLM(大模型:模型/BaseURL/Key + 保存 + 可达性)
//       2) 外部服务密钥(TDX/亿信) 3) LangSmith 4) 能力开关 5) 调用上限
import React from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import {
  clampWebSearchCalls,
  commitSettings,
  loadSettings,
  missingLlmKeys,
  toLlmConfig,
  type SettingsState,
  cleartextHint,
} from '../lib/settings';
import type { ReachabilityResult, probeLlmReachability } from '../../src/llm.ts';
import { useTheme, type Theme } from '../theme';

interface Props {
  onSettingsChange: (s: SettingsState) => void;
  /** LLM 可达性探测 —— 实现住在 DP6(src/llm.ts),本屏幕只把结果画出来。
   *  由装配根(App.tsx)注入:设置面拿到的是一个「值」,不是一次自己发的请求。
   *  类型直接取实现签名(typeof):实现日后加参数时这里会跟着变,不用手抄。 */
  probeReachability: typeof probeLlmReachability;
}

const SWITCH_ROWS: Array<{ key: keyof SettingsState['switches']; label: string; group: 'master' | 'capability' }> = [
  { key: 'tdxMcp', label: '通达信 MCP(实时市场情报)', group: 'master' },
  { key: 'webSearch', label: '联网搜索(DDG 免 key/Tavily 优先)', group: 'master' },
  { key: 'billionsMaster', label: '亿信总闸', group: 'master' },
  { key: 'findb', label: '亿信 · 金融问数(FINDB)', group: 'capability' },
  { key: 'search', label: '亿信 · 搜索(SEARCH)', group: 'capability' },
  { key: 'twitter', label: '亿信 · 社交平台(TWITTER)', group: 'capability' },
  { key: 'fetch', label: '亿信 · 数据抓取(FETCH)', group: 'capability' },
  { key: 'graph', label: '亿信 · 产业图谱(GRAPH)', group: 'capability' },
  { key: 'entity', label: '亿信 · 实体抽取(ENTITY)', group: 'capability' },
  { key: 'analyst', label: '亿信 · 信息面分析师(ANALYST)', group: 'capability' },
];

const CAP_ROWS: Array<{ key: keyof SettingsState['caps']; label: string }> = [
  { key: 'webSearchMax', label: '联网搜索(WEB_SEARCH)调用上限' },
  { key: 'searchMax', label: '亿信搜索(SEARCH)调用上限' },
  { key: 'twitterMax', label: '亿信社交(TWITTER)调用上限' },
  { key: 'fetchMax', label: '亿信抓取(FETCH)调用上限' },
  { key: 'graphMax', label: '亿信产业图谱(GRAPH)调用上限' },
  { key: 'entityMax', label: '亿信实体抽取(ENTITY)调用上限' },
];

export default function SettingsPanel({ onSettingsChange, probeReachability }: Props) {
  const theme = useTheme();
  const styles = makeStyles(theme);
  const [settings, setSettings] = React.useState<SettingsState>(() => loadSettings());
  const [reach, setReach] = React.useState<ReachabilityResult | 'idle' | 'checking'>('idle');
  // 数字输入框的本地草稿串（input 只改这里，失焦时 commitCap 才夹值提交）
  const [capDrafts, setCapDrafts] = React.useState<Partial<Record<keyof SettingsState['caps'], string>>>({});

  // 卸载守卫 + 请求序号:probeReachability 完成回调落地前,若组件已卸载或
  // 已有更新的检查/配置变更,则丢弃结果,防止过期 promise 覆盖新状态。
  const mountedRef = React.useRef(true);
  const seqRef = React.useRef(0);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const missing = missingLlmKeys(settings.keys);
  const keysComplete = missing.length === 0;

  function update(patch: Partial<SettingsState>): void {
    if (!mountedRef.current) return; // 防御:卸载后不再写入
    const next = { ...settings, ...patch };
    setSettings(next);
    onSettingsChange(next);
    seqRef.current += 1; // 使进行中的检测结果过期(旧 promise 不得覆盖新状态)
    setReach('idle'); // 配置变化 → 旧检测结果失效
  }

  function updateSwitch(key: keyof SettingsState['switches'], value: boolean): void {
    update({ switches: { ...settings.switches, [key]: value } });
  }

  function updateCap(key: keyof SettingsState['caps'], value: number): void {
    // 输入即夹到 1..20:越界值此前会原样落盘,运行时又被 normalizeMaxCalls
    // 回退默认值(54 → 实际 5),面板显示与生效值不一致。
    // 2026-11-28(FR11×DP9):夹值边界搬到 settings.clampWebSearchCalls ——
    // 「什么值允许被写进设置文件」是持久化语义,不是本屏幕的绘制细节。
    const n = clampWebSearchCalls(value);
    if (n === null) return;
    update({ caps: { ...settings.caps, [key]: n } });
  }

  function updateKey(key: keyof SettingsState['keys'], value: string | boolean): void {
    update({ keys: { ...settings.keys, [key]: value } });
  }

  /** 保存 + LLM 可达性监测。
   *  2026-11-28(FR11×DP9):「能不能落盘、落盘失败怎么算」全部在
   *  settings.commitSettings 里;本函数只负责把结果画出来并发一次探测。 */
  async function saveAndCheck(): Promise<void> {
    const commit = commitSettings(settings);
    if (!commit.ok) {
      // 缺键时按钮本来就是禁用态,这里是双保险;其余两态是真的失败提示
      setReach({ ok: false, latencyMs: 0, message: commit.message });
      return;
    }
    const seq = ++seqRef.current; // 本次检测的请求序号(新检查/新配置会使其过期)
    setReach('checking');
    let result: ReachabilityResult;
    try {
      result = await probeReachability(toLlmConfig(settings.keys));
    } catch (err) {
      // 注入点允许抛(实现可换):不能把异常吞掉后永远停在 'checking'。
      result = { ok: false, latencyMs: 0, message: err instanceof Error ? err.message : String(err) };
    }
    if (!mountedRef.current || seq !== seqRef.current) return; // 已卸载或已有更新的检查 → 丢弃过期结果
    // S8-6:安卓发布版禁明文 http,失败时只有裸 Network request failed —— 补一句
    // 能指向原因/出路的提示(桌面与 iOS 不受影响,helper 内部按平台短路)。
    setReach({ ...result, message: `${result.message}${cleartextHint(settings.keys.llmBaseUrl, Platform.OS)}` });
  }

  const billionsGreyed = !settings.keys.billionsApiKey.trim() || !settings.switches.billionsMaster;
  // P2（评审 2026-11-21）：数字输入框需要本地草稿串。旧实现 value 直接绑
  // String(settings.caps[...])，且 onChangeText 对空串提前 return —— 退格退不掉
  // （受控值立刻被真值跳回），“5”再敲“1”直接得到“51”再被夹成 20 写进盘里。
  // 现在：输入只改草稿，失焦时才夹值并提交；空草稿 = 放弃修改（回到现值）。
  const commitCap = (key: keyof SettingsState['caps']): void => {
    const draft = capDrafts[key];
    setCapDrafts((s) => {
      if (!(key in s)) return s;
      const next = { ...s };
      delete next[key];
      return next;
    });
    if (draft === undefined || draft.trim() === '') return;
    updateCap(key, Number(draft));
  };

  // keyboardShouldPersistTaps='handled':键盘弹出时第一次点保存/开关会被 RN 默认
  // 'never' 吞掉去收键盘(用户以为按钮坏了);web 端 RNW 无此分支,原生才生效。
  // 评审 2026-11-09 P2。
  //
  // 渲染派生值:纯计算,输出与原嵌套三元逐字一致 —— 拆平只为避开三层嵌套与
  // 否定包裹的 JSX 分支（可读性）。
  let saveLabel = '保存配置';
  if (reach === 'checking') saveLabel = '检测中…';
  else if (!keysComplete) saveLabel = `缺少 ${missing.join('/')}`;

  let reachLine: React.ReactElement | null = null;
  if (reach === 'checking') {
    reachLine = <Text style={styles.muted}>正在检测 LLM 可达性…</Text>;
  } else if (reach !== 'idle') {
    reachLine = reach.ok
      ? <Text style={styles.ok}>✓ LLM 可达({reach.message})</Text>
      : <Text style={styles.error}>✗ LLM 不可达:{reach.message}</Text>;
  }

  return (
    <ScrollView style={styles.container} keyboardShouldPersistTaps="handled">
      {/* 标题不在此渲染:抽屉二级页标题栏已给「← 设置 ✕」,再写一遍就是重复 */}

      {/* ── 1. LLM(大模型)────────────────────────────────────── */}
      <View style={styles.section}>
        <Text style={styles.sectionTitle}>LLM(大模型)</Text>
        <Text style={styles.muted}>OpenAI 兼容;三键必填。保存时自动检测可达性。</Text>
        <Text style={styles.label}>LLM 模型</Text>
        <TextInput style={styles.input} value={settings.keys.llmModel} onChangeText={(v) => updateKey('llmModel', v)} placeholder="deepseek-v4-flash" autoCapitalize="none" accessibilityLabel="LLM 模型" />
        <Text style={styles.label}>LLM Base URL</Text>
        <TextInput style={styles.input} value={settings.keys.llmBaseUrl} onChangeText={(v) => updateKey('llmBaseUrl', v)} placeholder="https://api.example.com/v1" autoCapitalize="none" autoCorrect={false} accessibilityLabel="LLM Base URL" />
        <Text style={styles.label}>LLM API Key</Text>
        <TextInput style={styles.input} value={settings.keys.llmApiKey} onChangeText={(v) => updateKey('llmApiKey', v)} placeholder="sk-..." autoCapitalize="none" secureTextEntry accessibilityLabel="LLM API Key" />

        {/* 保存按钮:缺键 → 红色禁用 + 点名;齐全 → 正常 + 可达性检测 */}
        <Pressable
          style={[styles.button, keysComplete ? styles.buttonPrimary : styles.buttonError, reach === 'checking' && styles.buttonDisabled]}
          disabled={!keysComplete || reach === 'checking'}
          onPress={() => void saveAndCheck()}
          accessibilityRole="button"
          accessibilityLabel="保存 LLM 配置"
          accessibilityState={{ disabled: !keysComplete || reach === 'checking' }}
        >
          <Text style={styles.buttonText}>{saveLabel}</Text>
        </Pressable>
        {keysComplete ? null : (
          <Text style={styles.error}>✗ 三键不齐——无法保存,LLM 不可用。缺失:{missing.join(' / ')}</Text>
        )}

        {/* 可达性监测结果 */}
        {reachLine}
      </View>

      {/* ── 2. 外部服务密钥(可选)──────────────────────────────── */}
      <View style={styles.section}>
        <Text style={styles.sectionTitle}>外部服务密钥(可选)</Text>
        <Text style={styles.muted}>未配置时对应能力自动降级占位,不影响分析。</Text>
        <Text style={styles.label}>通达信 TDX API Key</Text>
        <TextInput style={styles.input} value={settings.keys.tdxApiKey} onChangeText={(v) => updateKey('tdxApiKey', v)} placeholder="未配置" autoCapitalize="none" secureTextEntry accessibilityLabel="通达信 TDX API Key" />
        <Text style={styles.label}>亿信 API Key</Text>
        <TextInput style={styles.input} value={settings.keys.billionsApiKey} onChangeText={(v) => updateKey('billionsApiKey', v)} placeholder="未配置" autoCapitalize="none" secureTextEntry accessibilityLabel="亿信 API Key" />
      </View>

      {/* ── 3. LangSmith(遥测)─────────────────────────────────── */}
      <View style={styles.section}>
        <Text style={styles.sectionTitle}>LangSmith(遥测)</Text>
        <Text style={styles.muted}>开发者追踪配置;TS 侧未接入,仅持久化。</Text>
        <View style={styles.toggleRow}>
          <Text style={styles.label}>启用追踪</Text>
          <Switch value={settings.keys.langsmithTracing} onValueChange={(v) => updateKey('langsmithTracing', v)} accessibilityLabel="启用 LangSmith 追踪" />
        </View>
        <Text style={styles.label}>API Key</Text>
        <TextInput style={styles.input} value={settings.keys.langsmithKey} onChangeText={(v) => updateKey('langsmithKey', v)} placeholder="留空表示不修改" autoCapitalize="none" secureTextEntry accessibilityLabel="LangSmith API Key" />
        <Text style={styles.label}>项目名</Text>
        <TextInput style={styles.input} value={settings.keys.langsmithProject} onChangeText={(v) => updateKey('langsmithProject', v)} placeholder="soa-ts" autoCapitalize="none" accessibilityLabel="LangSmith 项目名" />
      </View>

      {/* ── 4. 能力开关────────────────────────────────────────── */}
      <View style={styles.section}>
        <Text style={styles.sectionTitle}>能力开关</Text>
        <Text style={styles.muted}>下次分析生效;设置自动保存,重启后保留。</Text>
        {settings.keys.billionsApiKey.trim() ? null : <Text style={styles.warn}>未配置亿信 API Key —— 亿信能力不可用,能力开关置灰。</Text>}
        {settings.keys.billionsApiKey.trim() && !settings.switches.billionsMaster ? <Text style={styles.warn}>亿信总闸已关 —— 能力开关置灰。</Text> : null}
        {SWITCH_ROWS.map((row) => {
          const disabled = row.group === 'capability' && billionsGreyed;
          return (
            <View key={row.key} style={[styles.toggleRow, disabled && styles.rowDisabled]}>
              <Text style={[styles.label, { flex: 1 }]}>{row.label}</Text>
              <Switch
                value={settings.switches[row.key]}
                onValueChange={(v) => updateSwitch(row.key, v)}
                disabled={disabled}
                accessibilityLabel={row.label}
                accessibilityState={{ checked: settings.switches[row.key], disabled }}
              />
            </View>
          );
        })}
      </View>

      {/* ── 5. 工具调用上限────────────────────────────────────── */}
      <View style={styles.section}>
        <Text style={styles.sectionTitle}>工具调用上限</Text>
        <Text style={styles.muted}>单次分析内工具调用上限(联网搜索/亿信各能力);设置自动保存,重启后保留。</Text>
        {CAP_ROWS.map((row) => (
          <View key={row.key} style={styles.capRow}>
            <Text style={[styles.label, { flex: 1 }]}>{row.label}</Text>
            <TextInput
              style={[styles.input, { width: 72, textAlign: 'center' }]}
              value={capDrafts[row.key] ?? String(settings.caps[row.key])}
              keyboardType="numeric"
              accessibilityLabel={row.label}
              onChangeText={(v) => setCapDrafts((s) => ({ ...s, [row.key]: v }))}
              onBlur={() => commitCap(row.key)}
              onSubmitEditing={() => commitCap(row.key)}
            />
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

function makeStyles(theme: Theme) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: theme.colors.background, padding: theme.spacing.md },
    section: { marginBottom: theme.spacing.lg, paddingBottom: theme.spacing.md, borderBottomWidth: 1, borderBottomColor: theme.colors.border },
    sectionTitle: { fontSize: 14, fontWeight: '700', color: theme.colors.primary, marginBottom: 2 },
    muted: { fontSize: 11, color: theme.colors.textSecondary, marginBottom: theme.spacing.sm },
    label: { fontSize: 12, color: theme.colors.textSecondary, marginTop: theme.spacing.sm, marginBottom: 3 },
    input: { backgroundColor: theme.colors.surface, borderWidth: 1, borderColor: theme.colors.border, borderRadius: theme.radius.sm, paddingHorizontal: 10, paddingVertical: 8, fontSize: 13, color: theme.colors.text },
    button: { borderRadius: theme.radius.sm, paddingVertical: 10, alignItems: 'center', marginTop: theme.spacing.md },
    buttonPrimary: { backgroundColor: theme.colors.primary },
    buttonError: { backgroundColor: theme.colors.error, opacity: 0.7 },
    buttonDisabled: { opacity: 0.5 },
    buttonText: { color: theme.colors.onPrimary, fontWeight: '600', fontSize: 14 },
    toggleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 4 },
    rowDisabled: { opacity: 0.4 },
    capRow: { flexDirection: 'row', alignItems: 'center', marginTop: theme.spacing.sm },
    warn: { color: theme.colors.warn, fontSize: 12, marginTop: theme.spacing.sm },
    error: { color: theme.colors.error, fontSize: 12, marginTop: theme.spacing.sm },
    ok: { color: theme.colors.ok, fontSize: 12, marginTop: theme.spacing.sm, fontWeight: '600' },
  });
}
