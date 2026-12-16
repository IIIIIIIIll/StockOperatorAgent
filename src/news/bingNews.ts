// Bing News RSS —— 免 key 的新闻检索兜底（Google News RSS 之后的第二层）。
// 实测（2026-12-16）本机网络下 DuckDuckGo 全端点 403，而 Bing News RSS 200
// 且返回相关中文/港股/美股新闻。仍是「新闻搜索」而非通用网页搜索：与
// web_search 的「行业/市场最新论据（新闻、公告、政策）」定位一致。
//
// 纯 TS + fetch-only，解析用正则（RN/Hermes 无 DOMParser）；Bing 的 <link>
// 是 apiclick 跳转包装，解码 `url=` 参数拿真实链接。
import { fetchWithTimeout, readBodyWithTimeout } from '../yahoo/yahooClient.ts';
import { decodeEntities } from '../htmlEntities.ts';

const BING_NEWS_TIMEOUT_MS = 20_000;
export const BING_NEWS_LIMIT = 5;

export interface BingNewsItem {
  title: string;
  link: string;
  snippet: string;
  published: string;
}

export function bingNewsUrl(query: string): string {
  return `https://www.bing.com/news/search?q=${encodeURIComponent(query)}&format=rss`;
}

const TAG_RES = {
  title: /<title(?:\s[^>]*)?>([\s\S]*?)<\/title>/,
  link: /<link(?:\s[^>]*)?>([\s\S]*?)<\/link>/,
  description: /<description(?:\s[^>]*)?>([\s\S]*?)<\/description>/,
  pubDate: /<pubDate(?:\s[^>]*)?>([\s\S]*?)<\/pubDate>/,
} as const;

function tagText(block: string, name: keyof typeof TAG_RES): string {
  const m = TAG_RES[name].exec(block);
  if (!m) return '';
  return (m[1] ?? '').replace(/^<!\[CDATA\[/, '').replace(/\]\]>$/, '').trim();
}

/** apiclick 包装链接 → 真实 URL；非包装链接原样返回。 */
export function decodeBingLink(link: string): string {
  const full = link.startsWith('//') ? `https:${link}` : link;
  try {
    const u = new URL(full);
    if (u.hostname.endsWith('bing.com') && u.pathname.includes('/news/apiclick')) {
      const real = u.searchParams.get('url');
      if (real) return real;
    }
  } catch {
    /* 非法 URL：原样返回 */
  }
  return full;
}

/** Bing News RSS XML → 条目数组（最多 limit；无 <item> → []，不抛）。 */
export function parseBingNewsRss(xml: string, limit: number = BING_NEWS_LIMIT): BingNewsItem[] {
  const items: BingNewsItem[] = [];
  const blocks = xml.split(/<item(?:\s[^>]*)?>/).slice(1);
  for (const raw of blocks) {
    if (items.length >= limit) break;
    const block = raw.split('</item>')[0] ?? '';
    const title = decodeEntities(tagText(block, 'title'));
    if (title === '') continue;
    const snippet = decodeEntities(tagText(block, 'description')).replace(/\s+/g, ' ').slice(0, 240);
    items.push({
      title,
      link: decodeBingLink(decodeEntities(tagText(block, 'link'))),
      snippet,
      published: tagText(block, 'pubDate'),
    });
  }
  return items;
}

/** 拉取 Bing News RSS（失败抛错，调用方降级）。 */
export async function fetchBingNews(
  query: string,
  opts?: { fetchImpl?: typeof fetch; limit?: number },
): Promise<BingNewsItem[]> {
  const fetchImpl = opts?.fetchImpl ?? fetch;
  const resp = await fetchWithTimeout(
    fetchImpl,
    bingNewsUrl(query),
    {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
      },
    },
    BING_NEWS_TIMEOUT_MS,
    'Bing News',
  );
  if (!resp.ok) throw new Error(`Bing News HTTP ${resp.status}`);
  const xml = await readBodyWithTimeout(() => resp.text(), BING_NEWS_TIMEOUT_MS, 'Bing News');
  return parseBingNewsRss(xml, opts?.limit ?? BING_NEWS_LIMIT);
}
