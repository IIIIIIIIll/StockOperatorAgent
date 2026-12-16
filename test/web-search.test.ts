import { describe, expect, it, vi } from 'vitest';
import { HumanMessage } from '@langchain/core/messages';
import { ChatOpenAI } from '@langchain/openai';
import {
  ddgSearcher,
  decodeDdgUrl,
  decodeEntities,
  defaultSearcher,
  makeProxySearcher,
  makeWebSearchTool,
  parseDdgHtml,
  stripTags,
} from '../src/webSearch.ts';
import { fromEnv, setCapabilitySwitches } from '../src/switches.ts';
import { prefetchMaterials } from '../src/prefetch.ts';

const WEB_SEARCH_DESCRIPTION =
  '联网搜索(DuckDuckGo 中文财经源,cn-zh),可验证行业与市场的最新论据(如新闻、公告、政策)。查询失败时返回占位文本。';
const WEB_SEARCH_PARAMETERS = {
  type: 'object',
  properties: { query: { type: 'string', description: '搜索查询词' } },
  required: ['query'],
};

const SAMPLE_HTML = `
<div class="result results_links results_links_deep web-result ">
  <div class="links_main links_deep result__body">
    <h2 class="result__title">
      <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fnews%3Fid%3D1">招商银行 &amp; 业绩</a>
    </h2>
    <a class="result__snippet" href="//duckduckgo.com/l/?uddg=...">净利润 <b>增长 10%</b>，营收创纪录</a>
  </div>
</div>
<div class="result results_links results_links_deep web-result ">
  <h2 class="result__title">
    <a rel="nofollow" class="result__a" href="https://plain.example/2">第二条结果</a>
  </h2>
  <a class="result__snippet" href="...">摘要二</a>
</div>
`;

describe('DDG html 解析(免 key 联网搜索,对齐 Python ddgs)', () => {
  it('提取标题/链接/摘要;实体与标签清理', () => {
    const results = parseDdgHtml(SAMPLE_HTML);
    expect(results).toHaveLength(2);
    expect(results[0].title).toBe('招商银行 & 业绩'); // &amp; 解码
    expect(results[0].link).toBe('https://example.com/news?id=1'); // uddg 解码
    expect(results[0].snippet).toBe('净利润 增长 10%，营收创纪录'); // <b> 剥离
    expect(results[1].link).toBe('https://plain.example/2');
  });

  it('空 HTML → 空数组', () => {
    expect(parseDdgHtml('<html><body></body></html>')).toHaveLength(0);
    expect(parseDdgHtml('')).toHaveLength(0);
  });

  it('无 snippet 的条目 → 空摘要', () => {
    const html = '<a class="result__a" href="https://x/1">标题</a>';
    expect(parseDdgHtml(html)[0].snippet).toBe('');
  });

  it('old #5:前一条缺 result__snippet 时摘要不错位（按节点顺序而非全局下标配对）', () => {
    const html = `
      <a class="result__a" href="https://x/1">第一条</a>
      <a class="result__a" href="https://x/2">第二条</a>
      <a class="result__snippet" href="...">第二条摘要</a>
      <a class="result__a" href="https://x/3">第三条</a>
      <a class="result__snippet" href="...">第三条摘要</a>
    `;
    expect(parseDdgHtml(html).map((r) => [r.title, r.snippet])).toEqual([
      ['第一条', ''],
      ['第二条', '第二条摘要'],
      ['第三条', '第三条摘要'],
    ]);
  });

  it('old #5:摘要节点在标题前 → 不归属任何条目;同一条目重复摘要只取首条', () => {
    const html = `
      <a class="result__snippet" href="...">孤立摘要</a>
      <a class="result__a" href="https://x/1">标题</a>
      <a class="result__snippet" href="...">首条摘要</a>
      <a class="result__snippet" href="...">重复摘要</a>
    `;
    expect(parseDdgHtml(html).map((r) => [r.title, r.snippet])).toEqual([['标题', '首条摘要']]);
  });
});

describe('HTML 工具', () => {
  it('decodeEntities 覆盖常见实体', () => {
    expect(decodeEntities('a &amp; b &lt;c&gt; &quot;q&quot; &#39;x&#39;')).toBe('a & b <c> "q" \'x\'');
  });

  it('stripTags 剥标签 + 归一空白', () => {
    expect(stripTags('<b>净</b>利<i>润</i>  增长')).toBe('净利润 增长');
    expect(stripTags('<b>净</b> 利 <i>润</i>')).toBe('净 利 润'); // 原文空格保留
  });

  it('decodeDdgUrl 解析 uddg 重定向;普通 URL 原样', () => {
    expect(decodeDdgUrl('//duckduckgo.com/l/?uddg=https%3A%2F%2Fa.com%2Fp%3Fx%3D1%26y%3D2')).toBe('https://a.com/p?x=1&y=2');
    expect(decodeDdgUrl('https://plain.example/2')).toBe('https://plain.example/2');
  });

  it('F25:uddg 只解码一层(searchParams 已表单解码;二次 decode 毁 URL 内 % 序列)', () => {
    // 目标 URL 自身含编码斜杠 %2F:旧实现二次 decodeURIComponent → '/x' 字面损坏
    expect(decodeDdgUrl('//duckduckgo.com/l/?uddg=https%3A%2F%2Fa.com%2Fpath%252Fx')).toBe(
      'https://a.com/path%2Fx',
    );
  });
});

describe('makeProxySearcher（同源 /web-search 代理 searcher）', () => {
  it('URL 含 web-search?q= + 编码;{results} 归一化返回', async () => {
    let url = '';
    const fakeFetch = (async (u: string) => {
      url = u;
      return { ok: true, json: async () => ({ results: [{ title: 't', link: 'l', snippet: 's' }] }) };
    }) as unknown as typeof fetch;
    const search = makeProxySearcher('http://localhost:8090', fakeFetch);
    const results = await search('招商银行 最新新闻');
    expect(url).toBe(`http://localhost:8090/web-search?q=${encodeURIComponent('招商银行 最新新闻')}`);
    expect(results).toEqual([{ title: 't', link: 'l', snippet: 's' }]);
  });

  it('非 ok → throw 带 HTTP 状态', async () => {
    const fakeFetch = async () => ({ ok: false, status: 502 }) as Response;
    const search = makeProxySearcher('http://x', fakeFetch);
    await expect(search('q')).rejects.toThrow(/502/);
  });

  it('results 缺失 → throw', async () => {
    const fakeFetch = async () => ({ ok: true, json: async () => ({}) }) as Response;
    const search = makeProxySearcher('http://x', fakeFetch);
    await expect(search('q')).rejects.toThrow(/无返回结果/);
  });

  it('空 results → throw', async () => {
    const fakeFetch = async () => ({ ok: true, json: async () => ({ results: [] }) }) as Response;
    const search = makeProxySearcher('http://x', fakeFetch);
    await expect(search('q')).rejects.toThrow(/无返回结果/);
  });

  it('S6:EXPO_PUBLIC_SOA_ACCESS_TOKEN 已设 → /web-search 请求带 X-SOA-Token;未设 → 无 init', async () => {
    const inits: Array<RequestInit | undefined> = [];
    const fn = (async (_url: string, init?: RequestInit) => {
      inits.push(init);
      return {
        ok: true,
        json: async () => ({ results: [{ title: 't', link: 'l', snippet: 's' }] }),
      } as Response;
    }) as unknown as typeof fetch;
    const old = process.env.EXPO_PUBLIC_SOA_ACCESS_TOKEN;
    try {
      process.env.EXPO_PUBLIC_SOA_ACCESS_TOKEN = 'sekrit';
      await makeProxySearcher('http://x', fn)('q');
      expect((inits[0]?.headers as Record<string, string> | undefined)?.['X-SOA-Token']).toBe('sekrit');
    } finally {
      if (old === undefined) delete process.env.EXPO_PUBLIC_SOA_ACCESS_TOKEN;
      else process.env.EXPO_PUBLIC_SOA_ACCESS_TOKEN = old;
    }
    // 未设 token → 单参调用,不带头(回环逐字节不变)
    inits.length = 0;
    await makeProxySearcher('http://x', fn)('q');
    expect(inits[0]).toBeUndefined();
  });

  it('old #4:非默认 region 追加 &region=;默认 cn-zh 不附加', async () => {
    const urls: string[] = [];
    const fn = (async (u: string) => {
      urls.push(u);
      return { ok: true, json: async () => ({ results: [{ title: 't', link: 'l', snippet: 's' }] }) };
    }) as unknown as typeof fetch;
    await makeProxySearcher('http://x', fn, 'us-en')('AAPL');
    await makeProxySearcher('http://x', fn, 'hk-tc')('0700.HK');
    await makeProxySearcher('http://x', fn)('q');
    expect(urls).toEqual([
      'http://x/web-search?q=AAPL&region=us-en',
      'http://x/web-search?q=0700.HK&region=hk-tc',
      'http://x/web-search?q=q',
    ]);
  });
});

describe('defaultSearcher web 分支(同源代理)region 透传(旧 bug #4)', () => {
  it('defaultSearcher(\'us-en\') 在 web 环境把 region 送到 /web-search', async () => {
    const urls: string[] = [];
    const fn = (async (u: string) => {
      urls.push(u);
      return { ok: true, json: async () => ({ results: [{ title: 't', link: 'l', snippet: 's' }] }) };
    }) as unknown as typeof fetch;
    vi.stubGlobal('window', { location: { origin: 'http://localhost:8090' } });
    vi.stubGlobal('document', {});
    vi.stubGlobal('fetch', fn);
    try {
      const results = await defaultSearcher('us-en')('AAPL');
      expect(results).toEqual([{ title: 't', link: 'l', snippet: 's' }]);
      expect(urls).toEqual(['http://localhost:8090/web-search?q=AAPL&region=us-en']);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('defaultSearcher 惰性(调用时重读 env,非模块级单例)', () => {
  it('env 在两次调用间变化 → 每次调用重读;无 key → ddgSearcher,有 key → 新 Tavily 闭包', () => {
    const saved = {
      EXPO_PUBLIC_TAVILY_API_KEY: process.env.EXPO_PUBLIC_TAVILY_API_KEY,
      TAVILY_API_KEY: process.env.TAVILY_API_KEY,
    };
    try {
      delete process.env.EXPO_PUBLIC_TAVILY_API_KEY;
      delete process.env.TAVILY_API_KEY;
      const ddg = defaultSearcher();
      expect(ddg).toBe(ddgSearcher); // 无 key → 免 key 兜底(模块函数恒等)

      process.env.TAVILY_API_KEY = 'k1';
      const tavily1 = defaultSearcher();
      expect(tavily1).not.toBe(ddg); // 有 key → Tavily 路径

      process.env.TAVILY_API_KEY = 'k2';
      const tavily2 = defaultSearcher();
      expect(tavily2).not.toBe(tavily1); // 每次调用重新构造闭包(惰性,无模块级缓存)
    } finally {
      if (saved.EXPO_PUBLIC_TAVILY_API_KEY === undefined) delete process.env.EXPO_PUBLIC_TAVILY_API_KEY;
      else process.env.EXPO_PUBLIC_TAVILY_API_KEY = saved.EXPO_PUBLIC_TAVILY_API_KEY;
      if (saved.TAVILY_API_KEY === undefined) delete process.env.TAVILY_API_KEY;
      else process.env.TAVILY_API_KEY = saved.TAVILY_API_KEY;
    }
  });
});

describe('web_search 工具 schema 序列化（AC1：bindTools 请求体 OpenAI function 形态）', () => {
  it('makeWebSearchTool 自带 description/schema（离线形状契约）', () => {
    const tool = makeWebSearchTool();
    expect(tool.name).toBe('web_search');
    expect(tool.description).toBe(WEB_SEARCH_DESCRIPTION);
    expect(tool.schema).toEqual(WEB_SEARCH_PARAMETERS);
  });

  it('ChatOpenAI.bindTools 请求体 tools[0] = {type:function,...}（不再缺 type 字段）', async () => {
    let body: unknown = null;
    const fakeFetch = (async (_url: unknown, init?: RequestInit) => {
      body = JSON.parse(String(init?.body));
      return new Response(
        JSON.stringify({
          id: 'chatcmpl-test',
          object: 'chat.completion',
          created: 0,
          model: 'test-model',
          choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const llm = new ChatOpenAI({
      model: 'test-model',
      apiKey: 'k',
      configuration: { baseURL: 'https://llm.test/v1', fetch: fakeFetch },
    });
    const bound = llm.bindTools([makeWebSearchTool()]);
    await bound.invoke([new HumanMessage('hi')]);

    expect(body).not.toBeNull();
    const tools =
      body && typeof body === 'object' && 'tools' in body && Array.isArray(body.tools) ? body.tools : undefined;
    if (!tools) throw new Error('请求体缺少 tools 字段');
    expect(tools).toHaveLength(1);
    expect(tools[0]).toEqual({
      type: 'function',
      function: {
        name: 'web_search',
        description: WEB_SEARCH_DESCRIPTION,
        parameters: WEB_SEARCH_PARAMETERS,
      },
    });
  });
});

describe('web_search 调用预算(CR-24)', () => {
  it('超过 maxCalls → 占位;同参重复命中缓存不计数', async () => {
    let calls = 0;
    const tool = makeWebSearchTool(
      async (q) => {
        calls += 1;
        return [{ title: q, link: 'https://example.com', snippet: 's' }];
      },
      { maxCalls: 2 },
    );
    await tool.invoke({ query: 'a' });
    await tool.invoke({ query: 'a' }); // 缓存命中:不消耗预算
    expect(calls).toBe(1);
    await tool.invoke({ query: 'b' });
    expect(calls).toBe(2);
    const capped = await tool.invoke({ query: 'c' });
    expect(String(capped)).toContain('上限');
    expect(calls).toBe(2);
  });
});

describe('R5-02: prefetch 联网回退按市场传 DDG region', () => {
  it('market=us → defaultSearcher(us-en) → DDG 请求体 kl=us-en', async () => {
    const base = fromEnv();
    setCapabilitySwitches({ ...base, billions: false, webSearch: true });
    const savedTavily = process.env.TAVILY_API_KEY;
    const savedExpo = process.env.EXPO_PUBLIC_TAVILY_API_KEY;
    delete process.env.TAVILY_API_KEY;
    delete process.env.EXPO_PUBLIC_TAVILY_API_KEY;
    const bodies: string[] = [];
    vi.stubGlobal('fetch', (async (_url: unknown, init?: RequestInit) => {
      bodies.push(String(init?.body ?? ''));
      return new Response(
        '<a class="result__a" href="https://x/1">t</a><a class="result__snippet" href="...">s</a>',
        { status: 200 },
      );
    }) as unknown as typeof fetch);
    try {
      const sections = await prefetchMaterials('AAPL', { market: 'us' });
      expect(bodies).toHaveLength(1);
      expect(bodies[0]).toContain('kl=us-en');
      expect(sections.join('\n')).toContain('【联网搜索结果】');
    } finally {
      vi.unstubAllGlobals();
      setCapabilitySwitches(base);
      if (savedTavily === undefined) delete process.env.TAVILY_API_KEY;
      else process.env.TAVILY_API_KEY = savedTavily;
      if (savedExpo === undefined) delete process.env.EXPO_PUBLIC_TAVILY_API_KEY;
      else process.env.EXPO_PUBLIC_TAVILY_API_KEY = savedExpo;
    }
  });
});

describe('免 key 搜索链回退（DDG 403 → Google News RSS → Bing News RSS）', () => {
  const GNEWS_RSS = `<?xml version="1.0"?><rss version="2.0"><channel>
<item><title>招商银行中期分红 - 证券时报</title><link>https://news.google.com/rss/articles/AAA</link><pubDate>Tue, 16 Dec 2026 01:00:00 GMT</pubDate><source>证券时报</source></item>
</channel></rss>`;
  const BING_RSS = `<?xml version="1.0"?><rss version="2.0"><channel>
<item><title>招商银行融资余额最新数据</title><link>http://www.bing.com/news/apiclick.aspx?ref=FexRss&amp;url=https%3a%2f%2fstock.10jqka.com.cn%2fa.html</link><description>融资余额 93.69 亿元</description><pubDate>Tue, 01 Dec 2026 12:50:00 GMT</pubDate></item>
</channel></rss>`;

  function stubFetchByHost(routes: Record<string, () => Response>): void {
    vi.stubGlobal(
      'fetch',
      (async (url: unknown) => {
        const u = String(url);
        for (const [needle, make] of Object.entries(routes)) {
          if (u.includes(needle)) return make();
        }
        return new Response('blocked', { status: 403 });
      }) as unknown as typeof fetch,
    );
  }

  it('DDG 403 后回退 Google News RSS：结果映射为本地区搜结果', async () => {
    stubFetchByHost({
      'news.google.com': () => new Response(GNEWS_RSS, { status: 200 }),
    });
    try {
      const results = await ddgSearcher('招商银行 最新新闻');
      expect(results).toEqual([
        {
          title: '招商银行中期分红',
          link: 'https://news.google.com/rss/articles/AAA',
          snippet: '来源：证券时报',
          date: '2026-12-16',
        },
      ]);
      expect(results).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('回退保留市场 region：hk-tc/us-en → Google News 本地化参数', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', (async (url: unknown) => {
      const u = String(url);
      if (u.includes('news.google.com')) {
        urls.push(u);
        return new Response(GNEWS_RSS, { status: 200 });
      }
      return new Response('blocked', { status: 403 });
    }) as unknown as typeof fetch);
    try {
      await ddgSearcher('0700.HK', 'hk-tc');
      await ddgSearcher('AAPL', 'us-en');
      expect(urls[0]).toContain('hl=zh-HK');
      expect(urls[1]).toContain('hl=en-US');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('Google News 也失败 → 回退 Bing News RSS（链接解码/摘要可用）', async () => {
    stubFetchByHost({
      'news.google.com': () => new Response('blocked', { status: 403 }),
      'bing.com/news': () => new Response(BING_RSS, { status: 200 }),
    });
    try {
      const results = await ddgSearcher('招商银行 最新新闻');
      expect(results).toEqual([
        {
          title: '招商银行融资余额最新数据',
          link: 'https://stock.10jqka.com.cn/a.html',
          snippet: '融资余额 93.69 亿元',
          date: '2026-12-01',
        },
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('全部来源失败 → 抛汇总错误（含各源原因）', async () => {
    stubFetchByHost({});
    try {
      await expect(ddgSearcher('招商银行')).rejects.toThrow(/联网搜索全部来源失败：.*DuckDuckGo HTTP 403.*Google News HTTP 403.*Bing News HTTP 403/);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('web_search 上限可配置(CR-24)', () => {
  it('能力开关注入的 maxCalls 生效(面板/环境配置路径)', async () => {
    const base = fromEnv();
    setCapabilitySwitches({ ...base, webSearchMaxCalls: 1 });
    try {
      let calls = 0;
      const tool = makeWebSearchTool(async (q) => {
        calls += 1;
        return [{ title: q, link: 'https://example.com', snippet: 's' }];
      });
      await tool.invoke({ query: 'a' });
      const capped = await tool.invoke({ query: 'b' });
      expect(String(capped)).toContain('上限');
      expect(calls).toBe(1);
    } finally {
      setCapabilitySwitches(base);
    }
  });
});
