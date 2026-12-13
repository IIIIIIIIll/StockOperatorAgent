// 亿信工具三件套测试 —— bills_search / bills_twitter / bills_fetch
// 离线 fake client 注入（house style 无 mock 框架），钉死：
// 开关关/无 key → undefined、调用上限、格式化、失败降级、url 协议校验。
import { beforeEach, describe, expect, it } from 'vitest';
import {
  collectContentItems,
  formatEntities,
  formatFetch,
  formatIndustryGraph,
  formatSearchItem,
  formatTweetItem,
  makeBillionsEntityTool,
  makeBillionsFetchTool,
  makeBillionsIndustryGraphTool,
  makeBillionsSearchTool,
  makeBillionsTools,
  makeBillionsTwitterTool,
  summarizeSearchResults,
  summarizeTweets,
} from '../src/billionsTools.ts';
import type { BillionsClient } from '../src/billionsClient.ts';
import { fromEnv, setCapabilitySwitches } from '../src/switches.ts';
import { assembleTools } from '../app/lib/runner.ts';

// 能力开关面读 config(getCapabilitySwitches,未注入时 fromEnv 反推 DISABLED
// 键)。用例修改 env 后须同步;beforeEach 从干净 env 反推全开默认态。
function syncSwitches(): void {
  setCapabilitySwitches(fromEnv());
}
beforeEach(() => {
  syncSwitches(); // 全开默认态基线(避免显式注入跨用例残留)
});

const KEY = 'test-billions-key';

function fakeClient(overrides: Partial<BillionsClient> = {}): BillionsClient {
  return {
    finDb: async () => ({ result: [] }),
    search: async () => ({
      result: [{
        content: [
          { title: '紫金矿业公告', link: 'https://example.com/1', date: '2026-08-01', extra: { doc_id: 'doc1' } },
          { title: '无链接标题', snippet: '只有标题', date: '' },
          { link: 'https://example.com/2', snippet: '只有链接', extra: { institution: '国泰君安' } },
          { title: '', link: '', snippet: '脏条目' }, // 无标题无链接 → 跳过
        ],
      }],
    }),
    twitterSearch: async () => ({
      result: [{
        content: [
          { title: '@trader1: 看多！', snippet: '该股业绩超预期', date: '2026-08-02', extra: { username: 'trader1', view_count: 1234 } },
          { snippet: '无用户名推文', extra: {} },
          { snippet: '', title: '无正文' }, // 无正文 → 跳过
        ],
      }],
    }),
    fetchDoc: async () => ({ title: '公告全文', content: '这是全文内容。'.repeat(200) }),
    ominigraphSearch: async () => ({
      success: true,
      data: {
        status: 'ok',
        module: 'supply',
        columns: ['供应商', '销售额', '币种'],
        rows: [['宁德时代', 100, 'CNY'], ['比亚迪', 50, 'CNY']],
        periods: ['2024-12-31'],
        truncated: false,
      },
    }),
    extractAndAlign: async () => ({
      success: true,
      result: [
        { type: '机构-公司', mention: '宁德时代', norm: [{ '宁德时代': [{ wind_code: '300750.SZ', industry: '电力设备-电池' }] }] },
        { type: '自然人', mention: '曾毓群', norm: [] },
      ],
    }),
    ...overrides,
  } as unknown as BillionsClient;
}

describe('collectContentItems', () => {
  it('收集 result[].content[] 的 dict 条目，跳过非 dict 脏条目', () => {
    const data = {
      result: [
        { content: [{ a: 1 }, 'skip', [1], null] },
        'skip-entry',
        { content: [{ b: 2 }] },
      ],
    };
    expect(collectContentItems(data)).toEqual([{ a: 1 }, { b: 2 }]);
  });

  it('result 缺失 → 空数组', () => {
    expect(collectContentItems({})).toEqual([]);
  });
});

describe('formatSearchItem / summarizeSearchResults', () => {
  it('格式化：标题链接/机构/doc_id/snippet，脏条目跳过', () => {
    const items = [
      { title: '紫金矿业公告', link: 'https://example.com/1', date: '2026-08-01', extra: { doc_id: 'doc1' } },
      { title: '', link: '', snippet: 'x' },
    ];
    expect(formatSearchItem(items[0])).toContain('[紫金矿业公告](https://example.com/1)');
    expect(formatSearchItem(items[0])).toContain('doc_id: doc1');
    expect(formatSearchItem(items[1])).toBeNull();
  });

  it('summarizeSearchResults：无有效条目 → 占位文本', () => {
    expect(summarizeSearchResults({ result: [{ content: [{ title: '', link: '' }] }] }))
      .toBe('（亿信检索失败：无返回结果）');
  });

  it('summarizeSearchResults：有效条目 → 【亿信检索结果】', () => {
    const out = summarizeSearchResults({
      result: [{ content: [{ title: 't', link: 'https://x' }] }],
    });
    expect(out.startsWith('【亿信检索结果】')).toBe(true);
    expect(out).toContain('- [t](https://x)');
  });
});

describe('formatTweetItem / summarizeTweets', () => {
  it('格式化：@username 归一 + 浏览数 + 日期 + 链接', () => {
    const line = formatTweetItem({
      snippet: '正文', date: '2026-08-02', link: 'https://x.com/1', extra: { username: 'trader1', view_count: 99 },
    });
    expect(line).toBe('- @trader1 — 99 次浏览 — 2026-08-02 — 正文 [https://x.com/1]');
  });

  it('title 兜底取 @ 前缀；无正文 → null', () => {
    expect(formatTweetItem({ title: '@user2: 预览', snippet: '正文' })).toContain('@user2');
    expect(formatTweetItem({ snippet: '' })).toBeNull();
  });

  it('summarizeTweets：无有效条目 → 占位', () => {
    expect(summarizeTweets({ result: [{ content: [{ snippet: '' }] }] }))
      .toBe('（亿信推特检索失败：无返回结果）');
  });
});

describe('formatFetch', () => {
  it('标题 + 正文；无正文 → 占位；超长截断', () => {
    expect(formatFetch({ title: 'T', content: 'abc' })).toBe('【亿信网页全文】T\nabc');
    expect(formatFetch({ content: '' })).toBe('（亿信全文抓取失败：无返回内容）');
    const long = formatFetch({ title: 'T', content: 'x'.repeat(4000) });
    expect(long).toContain('（内容过长，已截断至前 3000 字符；如需后续内容，再调一次并传 page=<下一页>）');
    expect(long.length).toBeLessThan(4000);
  });
});

describe('makeBillionsSearchTool', () => {
  it('开关关（BILLIONS_DISABLED=1）→ undefined', () => {
    const prev = process.env.BILLIONS_DISABLED;
    process.env.BILLIONS_DISABLED = '1';
    syncSwitches();
    try {
      expect(makeBillionsSearchTool({ apiKey: KEY })).toBeUndefined();
    } finally {
      if (prev === undefined) delete process.env.BILLIONS_DISABLED;
      else process.env.BILLIONS_DISABLED = prev;
    }
  });

  it('无 key → undefined（主闸）', () => {
    const prev = process.env.BILLIONS_API_KEY;
    delete process.env.BILLIONS_API_KEY;
    try {
      expect(makeBillionsSearchTool()).toBeUndefined();
    } finally {
      if (prev !== undefined) process.env.BILLIONS_API_KEY = prev;
    }
  });

  it('成功检索 → 格式化结果；注入 client 直达', async () => {
    const tool = makeBillionsSearchTool({ apiKey: KEY, client: fakeClient() })!;
    expect(tool.name).toBe('billions_search');
    const out = await tool.invoke({ query: '紫金矿业' }) as string;
    expect(out.startsWith('【亿信检索结果】')).toBe(true);
    expect(out).toContain('doc_id: doc1');
    expect(out).not.toContain('脏条目');
  });

  it('调用硬上限：超限 → 占位，不再发请求', async () => {
    let calls = 0;
    const client = fakeClient({
      search: async () => { calls += 1; return { result: [{ content: [{ title: 't', link: 'https://x' }] }] }; },
    });
    const tool = makeBillionsSearchTool({ apiKey: KEY, client, maxCalls: 2 })!;
    await tool.invoke({ query: 'q1' });
    await tool.invoke({ query: 'q2' });
    const third = await tool.invoke({ query: 'q3' }) as string;
    expect(calls).toBe(2);
    expect(third).toContain('已达本次运行检索上限（2 次）');
  });

  it('查询失败 → 占位文本（不 raise）', async () => {
    const client = fakeClient({ search: async () => { throw new Error('上游 500'); } });
    const tool = makeBillionsSearchTool({ apiKey: KEY, client })!;
    const out = await tool.invoke({ query: 'q' }) as string;
    expect(out).toBe('（亿信检索失败：上游 500）');
  });

  it('新增可选面 snake_case 透传：source 传闻/社交 + timeout + published_* + content_type/channel', async () => {
    const seen: Record<string, unknown>[] = [];
    const client = fakeClient({
      search: async (_q: string, o: any) => { seen.push(o); return { result: [{ content: [{ title: 't', link: 'https://x' }] }] }; },
    });
    const tool = makeBillionsSearchTool({ apiKey: KEY, client })!;
    await tool.invoke({
      query: 'q', source: 'rumour', timeout: '90',
      published_after: '2026-11-01', published_before: '2026-11-30', content_type: 'answer', channel: '@chan',
    });
    expect(seen[0]).toMatchObject({
      source: 'rumour', timeoutSeconds: 90,
      publishedAfter: '2026-11-01', publishedBefore: '2026-11-30', contentType: 'answer', channel: '@chan',
    });
  });

  it('schema source 枚举含 18 值（含 rumour 与社交平台）', () => {
    const tool = makeBillionsSearchTool({ apiKey: KEY, client: fakeClient() })!;
    const enumVals = (tool.schema as any).properties.source.enum as string[];
    expect(enumVals).toHaveLength(18);
    for (const v of ['rumour', 'twitter', 'weibo', 'zhihu', 'wechat_mp', 'reddit', 'lemon8']) {
      expect(enumVals).toContain(v);
    }
  });
});

describe('makeBillionsTwitterTool', () => {
  it('成功 → 【亿信推特结果】；无正文条目跳过', async () => {
    const tool = makeBillionsTwitterTool({ apiKey: KEY, client: fakeClient() })!;
    expect(tool.name).toBe('billions_twitter');
    const out = await tool.invoke({ query: '紫金矿业' }) as string;
    expect(out.startsWith('【亿信推特结果】')).toBe(true);
    expect(out).toContain('@trader1');
    expect(out).toContain('1234 次浏览');
    expect(out).not.toContain('无正文');
  });
});

describe('makeBillionsFetchTool', () => {
  it('成功 → 标题 + 正文', async () => {
    const tool = makeBillionsFetchTool({ apiKey: KEY, client: fakeClient() })!;
    expect(tool.name).toBe('billions_fetch');
    const out = await tool.invoke({ doc_id: 'doc1' }) as string;
    expect(out.startsWith('【亿信网页全文】公告全文')).toBe(true);
  });

  it('url 非 http(s) → 协议校验占位，不触达 client', async () => {
    let hit = false;
    const client = fakeClient({ fetchDoc: async () => { hit = true; return {}; } });
    const tool = makeBillionsFetchTool({ apiKey: KEY, client })!;
    const out = await tool.invoke({ url: 'file:///etc/passwd' }) as string;
    expect(out).toContain('url 仅支持 http(s) 协议');
    expect(hit).toBe(false);
  });

  it('抓取失败 → 占位（不 raise）', async () => {
    const client = fakeClient({ fetchDoc: async () => { throw new Error('403 SOURCE_NOT_LICENSED'); } });
    const tool = makeBillionsFetchTool({ apiKey: KEY, client })!;
    const out = await tool.invoke({ doc_id: 'x' }) as string;
    expect(out).toBe('（亿信全文抓取失败：403 SOURCE_NOT_LICENSED）');
  });

  it('研报/纪要全文：doc_id + source + keyword + public_image_url 透传', async () => {
    let seen: Record<string, unknown> = {};
    const client = fakeClient({
      fetchDoc: async (o: any) => { seen = o; return { title: '研报', content: '正文' }; },
    });
    const tool = makeBillionsFetchTool({ apiKey: KEY, client })!;
    const out = await tool.invoke({
      doc_id: '42', source: 'report', keyword: '产能', public_image_url: true,
    }) as string;
    expect(seen).toMatchObject({ docId: '42', source: 'report', keyword: '产能', publicImageUrl: true });
    expect(out).toContain('【亿信网页全文】研报');
  });

  it('public_image_url 非布尔 → 不透传（避免字符串 "1" 入 payload）', async () => {
    let seen: Record<string, unknown> = {};
    const client = fakeClient({
      fetchDoc: async (o: any) => { seen = o; return { content: '正文' }; },
    });
    const tool = makeBillionsFetchTool({ apiKey: KEY, client })!;
    await tool.invoke({ doc_id: '42', source: 'report', public_image_url: '1' });
    expect(seen['publicImageUrl']).toBeUndefined();
  });

  it('分页参数：page/max_chars 在 schema 且透传（此前 client 支持但工具层不可达）', async () => {
    let seen: Record<string, unknown> = {};
    const client = fakeClient({
      fetchDoc: async (o: any) => { seen = o; return { content: '正文' }; },
    });
    const tool = makeBillionsFetchTool({ apiKey: KEY, client })!;
    const props = (tool.schema as any).properties;
    expect(props).toHaveProperty('page');
    expect(props).toHaveProperty('max_chars');
    await tool.invoke({ doc_id: '42', source: 'report', page: '2', max_chars: '6000' });
    expect(seen).toMatchObject({ page: 2, maxChars: 6000 });
  });
});

describe('formatIndustryGraph（产业图谱表格 + status 状态机）', () => {
  const okBody = {
    success: true,
    data: {
      status: 'ok', module: 'supply',
      columns: ['供应商', '销售额'], rows: [['宁德时代', 100], ['比亚迪', 50]],
      periods: ['2024-12-31'], truncated: false,
    },
  };

  it('ok → 分节头带 module + Markdown 表格 + 口径脚注', () => {
    const out = formatIndustryGraph(okBody);
    expect(out).toContain('【亿信产业图谱·supply】');
    expect(out).toContain('| 供应商 | 销售额 |');
    expect(out).toContain('| 宁德时代 | 100 |');
    expect(out).toContain('报告期 2024-12-31');
    expect(out).toContain('币种');
  });

  it('行数超上限 → 只画前 20 行并注明总数', () => {
    const rows = Array.from({ length: 30 }, (_, i) => [`c${i}`, i]);
    const out = formatIndustryGraph({ data: { status: 'ok', module: 'supply', columns: ['名', '值'], rows } });
    expect(out).toContain('c19');
    expect(out).not.toContain('c20');
    expect(out).toContain('共 30 行，仅显示前 20 行');
  });

  it('单元格里的竖线与换行被转义（不破表）', () => {
    const out = formatIndustryGraph({ data: { status: 'ok', columns: ['a', 'b'], rows: [['x|y', 'p\nq']] } });
    expect(out).toContain('x\\|y');
    expect(out).not.toContain('p\nq');
  });

  it('clarification_needed → 列出候选主体 + 提示重问（不是表格）', () => {
    const out = formatIndustryGraph({
      success: false,
      data: { status: 'clarification_needed', module: 'supply', candidates: { 宁德: [{ name: '宁德时代', stock_code: '300750.SZ' }] } },
    });
    expect(out).toContain('实体不唯一');
    expect(out).toContain('宁德时代(300750.SZ)');
    expect(out).toContain('证券代码');
    expect(out).not.toContain('|');
  });

  it('unsupported / rejected / failed → 带原因，不出表格', () => {
    for (const status of ['unsupported', 'rejected', 'failed']) {
      const out = formatIndustryGraph({ data: { status, module: 'capacity', message: '超出图谱范围' } });
      expect(out).toContain(status);
      expect(out).toContain('超出图谱范围');
      expect(out).not.toContain('|');
    }
  });

  it('缺 data / 无行 → 可读占位（不 raise）', () => {
    expect(formatIndustryGraph({})).toContain('响应缺少 data');
    expect(formatIndustryGraph({ data: { status: 'ok', columns: ['a'], rows: [] } })).toContain('无数据行');
    expect(formatIndustryGraph({ data: { status: 'ok', columns: [], rows: [['x']] } })).toContain('无数据行');
  });
});

describe('formatEntities（findataea 实体列表）', () => {
  it('实体 + 代码 + 行业；norm 空数组 → 标注未对齐', () => {
    const out = formatEntities({
      result: [
        { type: '机构-公司', mention: '宁德时代', norm: [{ 宁德时代: [{ wind_code: '300750.SZ', industry: '电力设备-电池' }] }] },
        { type: '自然人', mention: '曾毓群', norm: [] },
      ],
    });
    expect(out.startsWith('【亿信实体抽取】')).toBe(true);
    expect(out).toContain('宁德时代（机构-公司）→ 300750.SZ · 电力设备-电池');
    expect(out).toContain('曾毓群（自然人）（未对齐到标准主数据）');
  });

  it('空 result 是合法空结果（与失败区分）；result 非数组 → 失败占位', () => {
    expect(formatEntities({ result: [] })).toContain('未识别到实体');
    expect(formatEntities({ result: null })).toContain('失败');
  });

  it('脏条目（非 dict / 缺 mention）跳过', () => {
    const out = formatEntities({ result: ['junk', null, { type: '行业' }, { mention: '银行', type: '行业' }] });
    expect(out).toContain('银行（行业）');
    expect(out).not.toContain('junk');
  });
});

describe('makeBillionsIndustryGraphTool', () => {
  it('成功 → 【亿信产业图谱】；默认 module=auto、limit=20 透传', async () => {
    const seen: Array<Record<string, unknown>> = [];
    const client = fakeClient({
      ominigraphSearch: async (_q: string, o: any) => {
        seen.push(o);
        return { data: { status: 'ok', module: 'supply', columns: ['供应商'], rows: [['宁德时代']] } };
      },
    });
    const tool = makeBillionsIndustryGraphTool({ apiKey: KEY, client })!;
    expect(tool.name).toBe('billions_industry_graph');
    const out = await tool.invoke({ question: '宁德时代的上游供应商' }) as string;
    expect(out).toContain('【亿信产业图谱');
    expect(seen[0]).toMatchObject({ module: undefined, limit: 20 });
  });

  it('module 白名单外的值 → 不透传（避免上游 422）', async () => {
    const seen: Array<Record<string, unknown>> = [];
    const client = fakeClient({
      ominigraphSearch: async (_q: string, o: any) => { seen.push(o); return { data: { status: 'ok', columns: ['a'], rows: [['x']] } }; },
    });
    const tool = makeBillionsIndustryGraphTool({ apiKey: KEY, client })!;
    await tool.invoke({ question: 'q', module: 'bogus' });
    expect(seen[0].module).toBeUndefined();
  });

  it('调用硬上限 + 失败降级占位', async () => {
    const client = fakeClient({ ominigraphSearch: async () => ({ data: { status: 'ok', columns: ['a'], rows: [['x']] } }) });
    const tool = makeBillionsIndustryGraphTool({ apiKey: KEY, client, maxCalls: 1 })!;
    await tool.invoke({ question: 'q1' });
    const second = await tool.invoke({ question: 'q2' }) as string;
    expect(second).toContain('已达本次运行产业图谱查询上限（1 次）');

    const bad = makeBillionsIndustryGraphTool({
      apiKey: KEY, client: fakeClient({ ominigraphSearch: async () => { throw new Error('超时'); } }),
    })!;
    expect(await bad.invoke({ question: 'q' })).toBe('（亿信产业图谱失败：超时）');
  });

  it('开关关（GRAPH disabled）→ undefined', () => {
    process.env.BILLIONS_GRAPH_DISABLED = '1';
    try {
      syncSwitches();
      expect(makeBillionsIndustryGraphTool({ apiKey: KEY, client: fakeClient() })).toBeUndefined();
    } finally {
      delete process.env.BILLIONS_GRAPH_DISABLED;
      syncSwitches();
    }
  });
});

describe('makeBillionsEntityTool', () => {
  it('成功 → 【亿信实体抽取】；entity_list 透传', async () => {
    const seen: Array<Record<string, unknown>> = [];
    const client = fakeClient({
      extractAndAlign: async (_q: string, o: any) => {
        seen.push(o);
        return { result: [{ type: '机构-公司', mention: '宁德时代', norm: [] }] };
      },
    });
    const tool = makeBillionsEntityTool({ apiKey: KEY, client })!;
    expect(tool.name).toBe('billions_entity');
    const out = await tool.invoke({ query: '宁德时代公告', entity_list: ['机构-公司', ''] }) as string;
    expect(out).toContain('【亿信实体抽取】');
    expect(out).toContain('宁德时代');
    expect(seen[0]).toMatchObject({ entityList: ['机构-公司'] });
  });

  it('非数组 entity_list → 不透传；不传 → undefined', async () => {
    const seen: Array<Record<string, unknown>> = [];
    const client = fakeClient({
      extractAndAlign: async (_q: string, o: any) => { seen.push(o); return { result: [] }; },
    });
    const tool = makeBillionsEntityTool({ apiKey: KEY, client })!;
    await tool.invoke({ query: 'q', entity_list: '机构-公司' });
    await tool.invoke({ query: 'q' });
    expect(seen[0].entityList).toBeUndefined();
    expect(seen[1].entityList).toBeUndefined();
  });

  it('调用硬上限 + 失败降级占位', async () => {
    const client = fakeClient({ extractAndAlign: async () => ({ result: [] }) });
    const tool = makeBillionsEntityTool({ apiKey: KEY, client, maxCalls: 1 })!;
    await tool.invoke({ query: 'q1' });
    expect(await tool.invoke({ query: 'q2' })).toContain('已达本次运行实体抽取上限（1 次）');

    const bad = makeBillionsEntityTool({
      apiKey: KEY, client: fakeClient({ extractAndAlign: async () => { throw new Error('429'); } }),
    })!;
    expect(await bad.invoke({ query: 'q' })).toBe('（亿信实体抽取失败：429）');
  });
});

describe('assembleTools 亿信工具接线（trader 绑定面）', () => {
  it('有 key + 开关全开 → 五件套全部进工具列表', () => {
    const names = assembleTools({ billionsApiKey: 'k' })
      .map((t) => t.name)
      .filter((n) => n.startsWith('billions_'));
    expect(names).toEqual([
      'billions_search', 'billions_twitter', 'billions_fetch',
      'billions_industry_graph', 'billions_entity',
    ]);
  });

  it('无 key → 亿信工具全不出现（主闸）', () => {
    const names = assembleTools({}).map((t) => t.name);
    expect(names.filter((n) => n.startsWith('billions_'))).toEqual([]);
  });

  it('caps 注入到 GRAPH/ENTITY（上限并非只有 env 一条路）', async () => {
    let graphCalls = 0;
    const client = fakeClient({
      ominigraphSearch: async () => {
        graphCalls += 1;
        return { data: { status: 'ok', columns: ['a'], rows: [['x']] } };
      },
    });
    // assembleTools 不接受 client 注入，这里直接验证工厂的 cap 路径
    const { makeBillionsIndustryGraphTool } = await import('../src/billionsTools.ts');
    const tool = makeBillionsIndustryGraphTool({ apiKey: KEY, client, maxCallsByCap: { GRAPH: 1 } })!;
    await tool.invoke({ question: 'q1' });
    await tool.invoke({ question: 'q2' });
    expect(graphCalls).toBe(1);
  });
});

describe('makeBillionsTools', () => {
  it('三件套按开关过滤；无 key → 空数组', () => {
    const prevKey = process.env.BILLIONS_API_KEY;
    delete process.env.BILLIONS_API_KEY;
    try {
      expect(makeBillionsTools()).toEqual([]);
    } finally {
      if (prevKey !== undefined) process.env.BILLIONS_API_KEY = prevKey;
    }
  });

  it('有 key 且开关开 → 5 个工具', () => {
    const tools = makeBillionsTools({ apiKey: KEY, client: fakeClient() });
    expect(tools.map((t) => t.name)).toEqual([
      'billions_search', 'billions_twitter', 'billions_fetch',
      'billions_industry_graph', 'billions_entity',
    ]);
  });
});

// caps 接线（settings.caps → assembleTools → maxCallsByCap）：注入优先于 env、
// env 优先于默认；非法值（NaN/<=0/非数字）回退；三 cap 独立计数。
describe('调用上限注入（caps 接线）', () => {
  const ENV = {
    SEARCH: 'BILLIONS_SEARCH_MAX_CALLS',
    TWITTER: 'BILLIONS_TWITTER_MAX_CALLS',
    FETCH: 'BILLIONS_FETCH_MAX_CALLS',
  };

  /** 临时覆盖 env（undefined = 删除），返回恢复函数。 */
  function withEnv(patch: Record<string, string | undefined>): () => void {
    const prev: Record<string, string | undefined> = {};
    for (const key of Object.keys(patch)) {
      prev[key] = process.env[key];
      if (patch[key] === undefined) delete process.env[key];
      else process.env[key] = patch[key]!;
    }
    return () => {
      for (const key of Object.keys(prev)) {
        if (prev[key] === undefined) delete process.env[key];
        else process.env[key] = prev[key];
      }
    };
  }

  it('caps 注入优先于 env：注入 1 次、env 7 次 → 按 1 次封顶', async () => {
    const restore = withEnv({ [ENV.SEARCH]: '7' });
    try {
      let calls = 0;
      const client = fakeClient({
        search: async () => {
          calls += 1;
          return { result: [{ content: [{ title: 't', link: 'https://x' }] }] };
        },
      });
      const tool = makeBillionsSearchTool({ apiKey: KEY, client, maxCallsByCap: { SEARCH: 1 } })!;
      await tool.invoke({ query: 'q1' });
      const second = await tool.invoke({ query: 'q2' }) as string;
      expect(calls).toBe(1);
      expect(second).toContain('已达本次运行检索上限（1 次）');
    } finally {
      restore();
    }
  });

  it('未注入时 env 覆盖仍生效：env 4 次 → 按 4 次封顶', async () => {
    const restore = withEnv({ [ENV.SEARCH]: '4' });
    try {
      let calls = 0;
      const client = fakeClient({
        search: async () => {
          calls += 1;
          return { result: [{ content: [{ title: 't', link: 'https://x' }] }] };
        },
      });
      const tool = makeBillionsSearchTool({ apiKey: KEY, client })!;
      for (let i = 0; i < 4; i += 1) await tool.invoke({ query: `q${i}` });
      const fifth = await tool.invoke({ query: 'q4' }) as string;
      expect(calls).toBe(4);
      expect(fifth).toContain('已达本次运行检索上限（4 次）');
    } finally {
      restore();
    }
  });

  it('非法值回退：无 env 回默认（0 → 3），有 env 回 env（NaN → 4），负数回默认（-5 → 3）', async () => {
    // 0 且无 env → 默认 SEARCH=3
    const restore1 = withEnv({ [ENV.SEARCH]: undefined });
    try {
      let calls = 0;
      const client = fakeClient({
        search: async () => {
          calls += 1;
          return { result: [{ content: [{ title: 't', link: 'https://x' }] }] };
        },
      });
      const tool = makeBillionsSearchTool({ apiKey: KEY, client, maxCallsByCap: { SEARCH: 0 } })!;
      for (let i = 0; i < 3; i += 1) await tool.invoke({ query: `q${i}` });
      const fourth = await tool.invoke({ query: 'q3' }) as string;
      expect(calls).toBe(3);
      expect(fourth).toContain('已达本次运行检索上限（3 次）');
    } finally {
      restore1();
    }

    // NaN 且有 env=4（默认 TWITTER=2，区分 env 与默认）→ 回退 env 4
    const restore2 = withEnv({ [ENV.TWITTER]: '4' });
    try {
      let calls = 0;
      const client = fakeClient({
        twitterSearch: async () => {
          calls += 1;
          return { result: [{ content: [{ snippet: 't' }] }] };
        },
      });
      const tool = makeBillionsTwitterTool({ apiKey: KEY, client, maxCallsByCap: { TWITTER: NaN } })!;
      for (let i = 0; i < 4; i += 1) await tool.invoke({ query: `q${i}` });
      const fifth = await tool.invoke({ query: 'q4' }) as string;
      expect(calls).toBe(4);
      expect(fifth).toContain('已达本次运行推特检索上限（4 次）');
    } finally {
      restore2();
    }

    // -5 且无 env → 默认 FETCH=3
    const restore3 = withEnv({ [ENV.FETCH]: undefined });
    try {
      let calls = 0;
      const client = fakeClient({
        fetchDoc: async () => {
          calls += 1;
          return { title: 'T', content: 'x' };
        },
      });
      const tool = makeBillionsFetchTool({ apiKey: KEY, client, maxCallsByCap: { FETCH: -5 } })!;
      for (let i = 0; i < 3; i += 1) await tool.invoke({ doc_id: `d${i}` });
      const fourth = await tool.invoke({ doc_id: 'd3' }) as string;
      expect(calls).toBe(3);
      expect(fourth).toContain('已达本次运行全文抓取上限（3 次）');
    } finally {
      restore3();
    }
  });

  it('三 cap 各自生效：makeBillionsTools 注入 1/2/3，独立计数互不干扰', async () => {
    const restore = withEnv({ [ENV.SEARCH]: undefined, [ENV.TWITTER]: undefined, [ENV.FETCH]: undefined });
    try {
      let searchCalls = 0;
      let twitterCalls = 0;
      let fetchCalls = 0;
      const client = fakeClient({
        search: async () => {
          searchCalls += 1;
          return { result: [{ content: [{ title: 't', link: 'https://x' }] }] };
        },
        twitterSearch: async () => {
          twitterCalls += 1;
          return { result: [{ content: [{ snippet: 't' }] }] };
        },
        fetchDoc: async () => {
          fetchCalls += 1;
          return { title: 'T', content: 'x' };
        },
      });
      const tools = makeBillionsTools({
        apiKey: KEY,
        client,
        maxCallsByCap: { SEARCH: 1, TWITTER: 2, FETCH: 3 },
      });
      const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
      // search：第 2 次即封顶（上限 1）
      await byName.billions_search.invoke({ query: 'q' });
      const search2 = await byName.billions_search.invoke({ query: 'q' }) as string;
      expect(searchCalls).toBe(1);
      expect(search2).toContain('已达本次运行检索上限（1 次）');
      // twitter：search 封顶后仍独立计数，第 3 次封顶（上限 2）
      await byName.billions_twitter.invoke({ query: 'q' });
      await byName.billions_twitter.invoke({ query: 'q' });
      const twitter3 = await byName.billions_twitter.invoke({ query: 'q' }) as string;
      expect(twitterCalls).toBe(2);
      expect(twitter3).toContain('已达本次运行推特检索上限（2 次）');
      // fetch：3 次内正常，第 4 次封顶（上限 3）
      for (let i = 0; i < 3; i += 1) await byName.billions_fetch.invoke({ doc_id: `d${i}` });
      const fetch4 = await byName.billions_fetch.invoke({ doc_id: 'd3' }) as string;
      expect(fetchCalls).toBe(3);
      expect(fetch4).toContain('已达本次运行全文抓取上限（3 次）');
    } finally {
      restore();
    }
  });
});
