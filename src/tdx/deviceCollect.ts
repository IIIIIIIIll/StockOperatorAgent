// 真机采集接线 —— collectForWeb 的 Android 对应物:浏览器无原始 TCP,web 走
// server /tdx-collect 代理(Node 侧跑 node-tdx-market);真机 node-tdx-market
// 直接经 RN TCP(react-native-tcp-socket shim)连 TDX。契约同 web:输入
// CollectSkipOpts、输出 WebCollectResult、freshness 门同 collectForWeb
// (store 现状自动判定,显式布尔覆盖);失败抛错 → App 层 describeError 明确
// 报错并中止(不喂空数据)。store 由 App 启动时经 setDeviceStore 注入。
import { TdxClient } from 'node-tdx-market';
import type { StoreLike } from '../store.ts';
import type { CollectSkipOpts, CollectedPayload, WebCollectResult } from '../webCollect.ts';
import { applyCollectedToStore } from '../webCollect.ts';
import { resolveSkipGates } from '../collector.ts';
import { warn } from '../log.ts';
import { envValue } from '../env.ts';
import { collectAll } from './quoteClient.ts';
import { f10MarketFor, getCompanyInfoCategory, getCompanyInfoContent, type F10Category } from './f10Client.ts';
import { f10Key } from '../metaKeys.ts';

// ─── store 注入 ──────────────────────────────────────────────────────────────
// collectForDevice 签名固定(ticker+opts,对齐 collectForWeb 输入形),store 由
// App 启动时注入(runner.ts 的 FileStore 实例)。未注入即调用 → 明确抛错,不静默
// (接线遗漏可定位)。
let deviceStore: StoreLike | null = null;

export function setDeviceStore(store: StoreLike): void {
  deviceStore = store;
}

// 实测可达节点(2026-08-15 WSL2 网络 5/5 连通;真机移动网络同网段预期可达)。
// 顺序尝试 + TDX_HOST env 覆盖(服务器漂移兜底)。
// EXPO_PUBLIC_TDX_HOST 必须直接成员访问(真机 release 经 babel-preset-expo 静态
// 内联——architecture 契约 6 豁免);TDX_HOST(Node/server 路径)经 envValue 单点。
// 本模块仅真机/Node 路径动态加载(web 不评估,见 collectorSelection),process 恒存在。
export const DEVICE_TDX_HOSTS: string[] = [
  process.env.EXPO_PUBLIC_TDX_HOST ?? envValue('TDX_HOST') ?? '150.158.160.2',
  '124.71.187.122',
  '101.35.121.35',
  '122.51.120.217',
  '111.229.247.189',
];

// CR-09:采集链依赖注入面(house style:测试注入 fake,而非 vi.mock 整个模块)。
export interface DeviceCollectDeps {
  makeClient?: (opts: ConstructorParameters<typeof TdxClient>[0]) => TdxClient;
  collectAll?: typeof collectAll;
  getCompanyInfoCategory?: typeof getCompanyInfoCategory;
  getCompanyInfoContent?: typeof getCompanyInfoContent;
  f10MarketFor?: typeof f10MarketFor;
}

/** F10 节文本拉取(组装序对齐 proxies.cjs fetchF10Section);节缺失 → '' 。 */
async function fetchF10Section(
  client: TdxClient,
  ticker: string,
  cats: F10Category[],
  namePart: string,
  getContent: typeof getCompanyInfoContent,
  marketFor: typeof f10MarketFor,
): Promise<string> {
  const section = cats.find((c) => c.name.includes(namePart));
  if (!section) return '';
  return getContent(client, marketFor(ticker), ticker, section.filename, section.start, section.length);
}

/** 真机采集:单连接内拉 F10(财务分析 + 股本结构)+ collectAll(日K qfq/快照/
 *  名称/xdxr)→ applyCollectedToStore 写 FileStore → WebCollectResult。
 *  freshness 门对齐 collectForWeb:opts 缺省按 store 现状判定(skipDaily 同日、
 *  skipF10 同季),显式布尔覆盖;同季跳过 F10 → 缓存 f10:ticker meta 顶替。
 *  失败抛错(可读中文,对齐 web「不喂空数据」语义);结束 disconnect()。 */
export async function collectForDevice(
  ticker: string,
  opts?: CollectSkipOpts,
  deps: DeviceCollectDeps = {},
): Promise<WebCollectResult> {
  const makeClient = deps.makeClient ?? ((o: ConstructorParameters<typeof TdxClient>[0]) => new TdxClient(o));
  const runCollectAll = deps.collectAll ?? collectAll;
  const getCategory = deps.getCompanyInfoCategory ?? getCompanyInfoCategory;
  const getContent = deps.getCompanyInfoContent ?? getCompanyInfoContent;
  const marketFor = deps.f10MarketFor ?? f10MarketFor;
  if (!deviceStore) {
    throw new Error('真机采集未就绪:store 未注入(需先调 setDeviceStore)');
  }
  const store = deviceStore;
  // skip 判定共用 resolveSkipGates(store 现状自动判定,opts 显式布尔覆盖;
  // 原 freshnessGates 逐行逻辑已抽共享,见 src/collector.ts)
  const { skipDaily, skipF10 } = resolveSkipGates(store, ticker, opts);

  // host 顺序尝试(设计决策:真机冷启动不做 getFastestHost 并发测速——省
  // 连接与延迟;列表为实测可达节点,TDX_HOST env 可覆盖)。每 host 一次完整
  // 采集,失败切下一个;全部失败抛错(调用方中止,不喂空数据)。
  const hosts = DEVICE_TDX_HOSTS;
  let lastErr: unknown = null;
  for (const host of hosts) {
    const client = makeClient({ host, connectTimeout: 8000, requestTimeout: 12000 });
    client.on('error', () => {}); // 必挂监听(EventEmitter 无 error 监听者即抛)
    try {
      // 组装序对齐 proxies.cjs doCollect:connect → category → 财务分析节(可跳过)
      // → 股本结构节(恒拉,capital 不缺失)→ collectAll(skipDaily 跳过日K+xdxr)
      await client.connect();
      const cats = await getCategory(client, marketFor(ticker), ticker);
      const f10Text = skipF10 ? '' : await fetchF10Section(client, ticker, cats, '财务分析', getContent, marketFor);
      const capitalText = await fetchF10Section(client, ticker, cats, '股本结构', getContent, marketFor);
      const collected = await runCollectAll(
        client,
        ticker,
        { get: (k) => store.getMeta(k), set: (k, v) => store.setMeta(k, v) },
        { skipDaily: skipDaily === true },
      );
      const payload: CollectedPayload = {
        ticker,
        name: collected.name,
        bars: collected.bars,
        snapshot: collected.snapshot,
        f10Text,
        capitalText,
        skipDaily: skipDaily === true,
        // 前复权降级原因(§8 登记项 3):undefined = 跳过日K 未碰 bars → 不动既有标记
        qfqReason: collected.qfqReason,
      };
      // 同季跳过 F10:未拉文本 → 缓存文本顶替(applyCollectedToStore 幂等重写)
      if (skipF10 && !payload.f10Text) {
        payload.f10Text = store.getMeta(f10Key(ticker)) ?? '';
      }
      return applyCollectedToStore(store, payload);
    } catch (err) {
      lastErr = err;
      warn(`TDX host ${host} 采集失败:${String((err as Error)?.message ?? err)}——尝试下一个`);
    } finally {
      // destroy() 而非 disconnect():node-tdx-market 的 disconnect() 只 cleanup,
      // 不置 destroyed 标志(client.js:213-215)。socket 若在采集中途断开(移动网络常态),
      // scheduleReconnect 的守卫 `if (destroyed || connected) return`(client.js:344-346)
      // 拦不住 → 会以 30s 心跳 + 指数退避永久重连一个没人持有的客户端。
      // 每次掉线泄漏一个长连接,随运行次数累积 → 「跑几次之后才卡死」的漂移来源。
      client.destroy();
    }
  }
  // 可读中文,对齐 proxies.cjs 代理错误文案;调用方中止分析,不喂空数据
  throw new Error(`TDX 采集失败:${String((lastErr as Error)?.message ?? lastErr)}`);
}
