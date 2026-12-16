// Bing News RSS 兜底解析与拉取单测（2026-12-16 新增免 key 稳定搜索源）。
import { describe, expect, it } from 'vitest';
import {
  BING_NEWS_LIMIT,
  bingNewsUrl,
  decodeBingLink,
  fetchBingNews,
  parseBingNewsRss,
} from '../src/news/bingNews.ts';

const BING_RSS = `<?xml version="1.0" encoding="utf-8" ?><rss version="2.0"><channel>
<title>600036 招商银行 - BingNews</title>
<item><title>招商银行融资余额最新数据</title><link>http://www.bing.com/news/apiclick.aspx?ref=FexRss&amp;aid=&amp;url=https%3a%2f%2fstock.10jqka.com.cn%2f20261201%2fx.html</link><description>招商银行融资余额 93.69 亿元</description><pubDate>Tue, 01 Dec 2026 12:50:00 GMT</pubDate></item>
<item><title>招商银行拟中期派现</title><link>https://example.com/direct</link><description><![CDATA[分红率 35%]]></description><pubDate>Mon, 07 Dec 2026 04:50:00 GMT</pubDate></item>
<item><title>  </title><link>L3</link></item>
</channel></rss>`;

describe('Bing News RSS 解析', () => {
  it('解析标题/摘要/日期；apiclick 链接解码出真实 URL；空标题丢弃', () => {
    const items = parseBingNewsRss(BING_RSS);
    expect(items).toHaveLength(2);
    expect(items[0]).toEqual({
      title: '招商银行融资余额最新数据',
      link: 'https://stock.10jqka.com.cn/20261201/x.html',
      snippet: '招商银行融资余额 93.69 亿元',
      published: 'Tue, 01 Dec 2026 12:50:00 GMT',
    });
    expect(items[1]!.link).toBe('https://example.com/direct');
    expect(items[1]!.snippet).toBe('分红率 35%');
  });

  it('limit 生效；空/非 RSS → []', () => {
    expect(parseBingNewsRss(BING_RSS, 1)).toHaveLength(1);
    expect(parseBingNewsRss('')).toEqual([]);
    expect(parseBingNewsRss('<html>nope</html>')).toEqual([]);
    expect(BING_NEWS_LIMIT).toBe(5);
  });

  it('decodeBingLink：非 bing 链接原样、非法 URL 不抛', () => {
    expect(decodeBingLink('https://example.com/a?b=1')).toBe('https://example.com/a?b=1');
    expect(decodeBingLink('not a url')).toBe('not a url');
  });
});

describe('fetchBingNews', () => {
  it('URL 含 query 与 format=rss；200 → 条目列表', async () => {
    let seenUrl = '';
    const items = await fetchBingNews('600036 招商银行', {
      fetchImpl: (async (url: unknown) => {
        seenUrl = String(url);
        return new Response(BING_RSS, { status: 200 });
      }) as unknown as typeof fetch,
    });
    expect(seenUrl).toBe(bingNewsUrl('600036 招商银行'));
    expect(items).toHaveLength(2);
  });

  it('非 2xx → 抛（由 ddgSearcher 汇总降级）', async () => {
    await expect(
      fetchBingNews('x', {
        fetchImpl: (async () => new Response('blocked', { status: 403 })) as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/Bing News HTTP 403/);
  });
});
