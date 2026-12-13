// 亿信(search / twitter)响应 → Markdown 片段的单源格式化层。
//
// 为什么单独成文件(P3,评审 2026-11-09):这三段逻辑此前在两处各存一份 ——
// src/billionsTools.ts(工具侧,有单测)与 src/agents.ts(信息面分析师的预抓路径),
// 且已经双向分叉:
//   - agents 版对非数组 result 返回 []，billionsTools 版会直接抛;
//   - billionsTools 版拒收数组型 entry/item，agents 版会收;
//   - date 判断一处用真值、一处用 `!== undefined/null/''`。
// 抽到这里后两处共用同一份"最保守"的实现(所有守卫取并集),避免改一处漏一处。
//
// 字段契约(对齐 Python billions_search._format_item / billions_twitter._format_tweet):
//   search: title / link / snippet(≤500) / date(YYYY-MM-DD 可空)
//           / extra{institution(仅 report), doc_id(仅 announcement)}
//   tweet : title("@user: 正文预览") / link / snippet(正文) / date
//           / extra{username, view_count, post_id, ...}
// 字段允许缺失,脏条目跳过(返回 null)。

/** 响应体 result[].content[] → 扁平条目数组。
 *  取两版守卫的并集:非数组 result → [];数组型 entry / item 一律跳过。 */
export function collectContentItems(data: Record<string, unknown>): Array<Record<string, unknown>> {
  const items: Array<Record<string, unknown>> = [];
  const result = data.result;
  if (!Array.isArray(result)) return items;
  for (const entry of result) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue;
    const content = (entry as Record<string, unknown>).content;
    if (!Array.isArray(content)) continue;
    for (const item of content) {
      if (typeof item === 'object' && item !== null && !Array.isArray(item)) {
        items.push(item as Record<string, unknown>);
      }
    }
  }
  return items;
}

function _extra(item: Record<string, unknown>): Record<string, unknown> {
  const e = item.extra;
  return typeof e === 'object' && e !== null && !Array.isArray(e) ? (e as Record<string, unknown>) : {};
}

function _str(v: unknown): string {
  return v === undefined || v === null ? '' : String(v);
}

/** 单条检索结果 → Markdown 行;无有效字段(无标题且无链接)→ null。 */
export function formatSearchItem(item: Record<string, unknown>): string | null {
  const title = _str(item.title);
  const link = _str(item.link);
  if (!(title || link)) return null;
  const extra = _extra(item);
  const parts: string[] = [];
  if (title && link) parts.push(`[${title}](${link})`);
  else if (link) parts.push(link);
  else parts.push(title);
  const date = _str(item.date);
  if (date) parts.push(date);
  if (extra.institution) parts.push(String(extra.institution)); // 研报机构名
  if (extra.doc_id) parts.push(`doc_id: ${extra.doc_id}`); // 公告全文 id
  let line = parts.join(' — ');
  if (item.snippet) line += `(${item.snippet})`;
  return `- ${line}`;
}

/** 单条推文 → Markdown 行;无正文 → null。
 *  title 形如 "@user: 正文预览" —— extra.username 缺失时取 @ 前缀兜底。 */
export function formatTweetItem(item: Record<string, unknown>): string | null {
  const snippet = _str(item.snippet);
  if (!snippet) return null;
  const extra = _extra(item);
  let username = _str(extra.username);
  if (!username) {
    const title = _str(item.title);
    // split 结果首段必然存在(split 至少返回一项),取 [0] 前后都不为空
    const head = title.split(':', 1)[0];
    if (title.startsWith('@') && head) username = head;
  }
  if (username && !username.startsWith('@')) username = `@${username}`;
  const parts: string[] = [];
  if (username) parts.push(username);
  if (extra.view_count !== undefined && extra.view_count !== null) parts.push(`${extra.view_count} 次浏览`);
  const date = _str(item.date);
  if (date) parts.push(date);
  let line = `${parts.join(' — ')} — ${snippet}`;
  if (item.link) line += ` [${item.link}]`;
  return `- ${line}`;
}

// ─── 产业图谱（ominigraphsearch）与实体抽取（findataea）───────────────────────
// 两者与检索结果的 result[].content[] 形状完全不同：图谱是 columns/rows 表格 +
// data.status 状态机，findataea 是 result[] 实体 + norm 对齐候选。
// 共同原则：脏条目不抛错（与上面两个格式化函数同口径），信息不足时返回可读
// 占位文本，让模型知道“拿到了但不可用”与“什么都没拿到”的区别。

/** 表格单元格上限：图谱列可能带长品类名/公司全名，不截断会把上下文吃满。 */
const GRAPH_CELL_MAX = 40;
/** 表格行上限：上游默认 100 行，全量渲染对提示词太重（= 白烧 token）。 */
const GRAPH_MAX_ROWS = 20;

function _cell(v: unknown): string {
  const s = v === undefined || v === null ? '' : String(v);
  // 表格分隔符必须转义，否则一行把整张表冲成两列。
  const safe = s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
  return safe.length > GRAPH_CELL_MAX ? `${safe.slice(0, GRAPH_CELL_MAX)}…` : safe;
}

function _obj(v: unknown): Record<string, unknown> | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function _arr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

/** 产业图谱响应 → 可读文本。**必须先看 data.status**：
 *  ok 出表格；clarification_needed 出候选主体（让模型换个说法重问，而不是
 *  盲目重复同一问题）；其余状态出原因。
 *
 *  对齐规范：`data.status` ∈ ok / clarification_needed / unsupported /
 *  rejected / failed；`data.candidates` 形如 `{mention: [{vid, name, stock_code}]}`。 */
export function formatIndustryGraph(data: Record<string, unknown>): string {
  const inner = _obj(data['data']);
  if (inner === null) {
    return '（亿信产业图谱失败：响应缺少 data）';
  }
  const status = typeof inner['status'] === 'string' ? inner['status'] : '';
  const module = typeof inner['module'] === 'string' ? inner['module'] : '';
  const message = typeof inner['message'] === 'string' && inner['message'].trim() ? inner['message'].trim() : null;
  const head = module ? `【亿信产业图谱·${module}】` : '【亿信产业图谱】';

  if (status === 'clarification_needed') {
    const groups = _obj(inner['candidates']) ?? {};
    const lines: string[] = [];
    for (const [mention, list] of Object.entries(groups)) {
      const names = _arr(list)
        .map((c) => _obj(c))
        .filter((c): c is Record<string, unknown> => c !== null)
        .map((c) => {
          const name = c['name'] === undefined ? '' : String(c['name']);
          const code = c['stock_code'] === undefined || c['stock_code'] === null ? '' : String(c['stock_code']);
          return code ? `${name}(${code})` : name;
        })
        .filter((s) => s !== '');
      if (names.length) lines.push(`- ${mention}：${names.join(' / ')}`);
    }
    const body = lines.length ? lines.join('\n') : '（未返回候选主体）';
    return `${head}实体不唯一，需澄清：\n${body}\n请用更具体的主体名（或带上证券代码）重问。`;
  }

  if (status !== '' && status !== 'ok') {
    return `${head}${status}${message ? `：${message}` : ''}`;
  }

  const columns = _arr(inner['columns']).map((c) => _cell(c));
  const rows = _arr(inner['rows']).filter((r) => Array.isArray(r)) as unknown[][];
  if (columns.length === 0 || rows.length === 0) {
    return `${head}查询成功但无数据行${message ? `（${message}）` : ''}`;
  }

  const shown = rows.slice(0, GRAPH_MAX_ROWS);
  const table = [
    `| ${columns.join(' | ')} |`,
    `| ${columns.map(() => '---').join(' | ')} |`,
    ...shown.map((r) => `| ${columns.map((_, i) => _cell(r[i])).join(' | ')} |`),
  ].join('\n');

  const notes: string[] = [];
  if (rows.length > shown.length) notes.push(`共 ${rows.length} 行，仅显示前 ${shown.length} 行`);
  if (inner['truncated'] === true) notes.push('上游已按行数上限截断');
  const periods = _arr(inner['periods']).map((p) => String(p)).filter((p) => p !== '');
  if (periods.length) notes.push(`报告期 ${periods.join(' / ')}`);
  notes.push('金额为披露原值，币种看同行 currency/<字段>_currency 列；无币种列时币种未知');

  return `${head}${message ? `${message}\n` : ''}${table}\n（${notes.join('；')}）`;
}

/** norm 结构在规范里是可扩展对象（实测 `[{名称: [{wind_code, ...}]}]`），
 *  这里按“认得主数据字段的对象即为候选”递归收集，不绑死某一层。 */
function _normCandidates(norm: unknown): Array<Record<string, unknown>> {
  const found: Array<Record<string, unknown>> = [];
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) {
      for (const x of v) walk(x);
      return;
    }
    const rec = _obj(v);
    if (rec === null) return;
    if (Object.hasOwn(rec, 'wind_code') || Object.hasOwn(rec, 'company_id') || Object.hasOwn(rec, 'lseg_code')) {
      found.push(rec);
      return;
    }
    for (const inner of Object.values(rec)) walk(inner);
  };
  walk(norm);
  return found;
}

/** findataea 响应 → 实体列表文本。空 result 是合法结果（未识别到实体），
 *  与失败区分开：前者让模型知道“文本里没东西”，后者是错误占位。 */
export function formatEntities(data: Record<string, unknown>): string {
  const result = data['result'];
  if (!Array.isArray(result)) return '（亿信实体抽取失败：result 非数组）';
  if (result.length === 0) return '（亿信实体抽取：未识别到实体）';

  const lines: string[] = [];
  for (const item of result) {
    const rec = _obj(item);
    if (rec === null) continue;
    const mention = rec['mention'] === undefined ? '' : String(rec['mention']);
    if (!mention) continue;
    const type = rec['type'] === undefined ? '' : String(rec['type']);
    const cands = _normCandidates(rec['norm']);
    const detail = cands
      .map((c) => {
        const parts: string[] = [];
        const code = c['wind_code'] ?? c['company_id'];
        if (code !== undefined && code !== null && code !== '') parts.push(String(code));
        const industry = c['industry'];
        if (typeof industry === 'string' && industry) parts.push(industry);
        return parts.join(' · ');
      })
      .filter((s) => s !== '')
      .slice(0, 3);
    const suffix = detail.length ? `→ ${detail.join(' / ')}` : '（未对齐到标准主数据）';
    lines.push(`- ${mention}${type ? `（${type}）` : ''}${suffix}`);
  }
  if (!lines.length) return '（亿信实体抽取：未识别到实体）';
  return `【亿信实体抽取】\n${lines.join('\n')}`;
}

