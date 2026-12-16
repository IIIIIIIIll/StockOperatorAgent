// HTML 实体解码（无 DOM 依赖，浏览器/RN/Node 通用）。
// 独立成模块是为了打破 webSearch ↔ news/googleNews 的循环依赖
// （webSearch 的搜索回退链要 import googleNews；googleNews 解析 RSS 要解码实体）。
export function decodeEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&ndash;/g, '–')
    .replace(/&mdash;/g, '—')
    .replace(/&hellip;/g, '…')
    .replace(/&#(\d+);/g, (_m, code: string) => String.fromCharCode(Number(code)));
}
