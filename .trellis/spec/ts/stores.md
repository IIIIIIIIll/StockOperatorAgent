---
description: 存储契约与持久化(StoreLike 10 同步方法 + 4 诊断面、四族实现、写穿队列、上次分析缓存、分析历史归档、meta 键单源、runner 启动链)
paths:
  - src/store.ts
  - src/store-idb.ts
  - src/store-file.ts
  - src/store-memory.ts
  - src/store-node.ts
  - src/lastRun.ts
  - src/runHistory.ts
  - src/metaKeys.ts
  - app/lib/runner.ts
  - app/lib/runArchive.ts
  - app/lib/settingsStore.ts
---

# 存储与持久化(08-14-ts-persistence)

## StoreLike 契约(src/store.ts)

业务层只依赖 `StoreLike` 接口面(**10 个同步方法 + 4 个持久化诊断面**;H1 已移除
零生产调用者的 `updateOverview`)。四族实现与 `DesktopStore` 均**必须**实现
全部 14 个成员 —— 诊断面自 2026-11-26(§9.1)起是必选,不再有 `?`:

```ts
export interface StoreLike {
  close(): void;
  getStock(ticker): StockRecord | null;
  putStock(record): void;
  addDatas(ticker, bars): number;                 // 拒绝 date <= lastDataUpdate
  addPerformanceReports(ticker, reports): number; // report_date 去重,单事务
  getDatas(ticker): DailyBar[];                   // 每次返回新数组
  replaceDatas(ticker, bars): number;             // 全量替换(web 采集 IPO 全量语义)
  getPerformanceReports(ticker): PerformanceReport[];
  getMeta(key): string | null;
  setMeta(key, value): void;
  // ─── 持久化诊断面(必选) ───
  ready(): Promise<void>;              // IDB open + hydrate / 文件读回 / 桌面桥快照
  flush(): Promise<void>;              // 等写穿队列排空(读错误前必 await)
  getLastPersistError(): string | null; // 落盘失败;成功写入后清空;null = 无失败
  getLastLoadError(): string | null;    // hydrate 跳过的文件;null = 全部读到
}
```

实现侧语义:addDatas 拒旧 + 升序去重、addPerformanceReports 按 report_date
去重、getDatas/getPerformanceReports 返回副本(勿持引用)。**Store 值 import
会把 better-sqlite3 拖进 web/RN bundle**——src/app 消费方必须
`import type { StoreLike }`(architecture 契约 3 强制,测试除外)。

### 为何诊断面必须必选(§9.1,2026-11-26)

可选声明没做任何解耦:5 个实现里 4 个本来就实现。唯一可观察效果是**允许**某个
后端默默不实现 —— `DesktopStore` 正是如此,于是桌面端的保存失败永远不可见
(镜像已更新、`lastDataUpdate` 已推进、freshness 门跳过重采、重启后数据没了)。
必选后,漏实现 = `tsc` 报错。调用侧同步去探针:`app/lib/analysisController.ts`
不再写 `getLastPersistError?.()` / `typeof store.flush === 'function'`,
`app/lib/runner.ts` 删掉了只为摸到 `ready()` 而存在的局部 `PersistentStore`
类型与 `as` 投射。

**同步后端**(`Store`/`InMemoryStore`)四个面全平凡实现:两个 getter 恒 `null`
——null 是诚实值(它们没有失败通道),不伪造检测。`IdbStore`/`DesktopStore` 的
`getLastLoadError` 也恒 `null`:它们的 hydrate 要么整份成功、要么直接抛
(可重试),不存在「跳过单文件」形态。

**回归门**:`test/store-contract.test.ts` 对五个实现的四个成员做原位断言(不需要
构造实例),并 import `app/lib/desktopBridge.ts` 把该文件拉进根 `tsc` 依赖图 ——
根 tsconfig 的 include 不含 `app/**`,否则「漏实现就编译失败」在 app 侧不成立。

## 四族实现与写穿队列

- `Store`(better-sqlite3,WAL)——Node 唯一实现;`store-idb.ts` IdbStore(web
  生产 IndexedDB)、`store-file.ts` FileStore(RN expo-file-system)、
  `store-memory.ts` InMemoryStore(测试/回退;语义对齐 Store)。
- **写穿队列**:同步改内存 → 串行 Promise 链落盘;mutator 同步方法内不 await。
- **持久化健壮性(F1,08-23-review-remediation)**:文件后端落盘一律**同目录
  tmp + 原子替换**(node 适配器 fsRename / expo 适配器 moveSync({overwrite:true});
  tmp 后缀不以 .json 结尾 → hydrate 目录扫描天然跳过崩溃残留);hydrate
  **逐文件容错**——单个损坏文件跳过该文件并 logError,不中断其余文件加载。
- **freshness 跨会话生效**:gates.ts `dailyFresh`/`reportsFresh` 读持久化的
  `lastDataUpdate`/最新 `report_date` → 同日跳过日K / 同季跳过 F10 的判定
  跨重启成立(非仅当次会话)。App 启动链 `await storeReady()`(IndexedDB 打开
  + hydrate / 文件读回)后 `loadDemoData()`(仅空库载入 demo,有跨会话持久化
  数据则跳过)。

## 上次分析缓存(08-16-cache-last-run)

`src/lastRun.ts` 纯函数 `saveLastRun`/`loadLastRun`:最近一次成功分析的
`FinalReport`(done 事件完整结果 + ISO 完成时间 + `real|demo` 运行模式)写入
meta 键 `soa:last-run`(JSON 串,对齐 `soa:llm-config` 前缀惯例;**仅 done 写,
error 不写** → 旧缓存保留)。App 启动链 `loadLastRun` 命中 → 播种各报告
Tab/最终决策/采集数据 ticker 与股票信息/角色 chips(经理角色按非空
`final_decision` 置 done——经理报告只进 `final_decision` 字段不在 opinions);
未命中/损坏 JSON → 静默降级 demo 路径。恢复内容带时间+模式标记("已显示上次
分析结果"),防误当实时新分析;四平台共用同一 meta 面。

## 分析历史归档(11-04-analysis-run-history)

与 lastRun 并列的**展示层归档**:每次 `done` 落一条完整记录(采集数据快照
`stock_information` + 各角色 `opinions` + `final_decision` + 时间/模式/市场),
支持按本地日分组浏览、单条/批量/全清删除。

- **不进 StoreLike**:历史不是采集数据,四族同步契约与桌面 IPC 协议零改动
  (不拖累 `storeReady` 的 hydrate 成本,不随历史体积变慢启动)。
- `src/runHistory.ts` 纯契约:`AnalysisRun`/`RunSummary`、`parse*` 校验、
  `toSummary`(结论首行预览)、`groupRunsByDay`(今天/昨天/MM-DD 周X,本地日)、
  `formatRunClock/formatRunTime`。零平台依赖,UI 与存储共用。
- `app/lib/runArchive.ts` 三后端:`createIdbRunArchive`(web/桌面渲染进程,
  `soa-runs` DB:正文 `runs` + 摘要 `summaries` 两个 store)、
  `createFileRunArchive`(RN,`soa-runs/` 目录:正文 `<id>.json` + `index.json`
  摘要;tmp + 原子替换;索引损坏或少于正文数从正文重建)。内存后端实体在
  `test/fixtures/memoryRunArchive.ts`(R-18 已迁出生产文件)。
  `list` 只读摘要,正文 `load` 按需 → 不限条数也不拖启动。
- 接线:`analysisController.recordRun`(done 落档;失败只 log + 抽屉错误)、
  `refreshHistory/openRun/closeRun/deleteRuns/clearHistory`;`openRun` 暂存实时态
  并在 `closeRun` 逐字段写回,**运行中拒绝打开**(事件流不混写)。
- 首次升级迁移:`soa:last-run` → 第一条历史(id 固定 `-legacy`),迁移标记
  `RUN_HISTORY_MIGRATED_KEY`(`soa:runs-migrated`)置位后不再触发 —— 用户清空
  历史后不复活。
- 删除动作要求 UI 行内二次确认(Web/Android 的 Alert 多按钮行为不一致)。

## 常量/键名单源(08-16-audit-remediation)

meta 键与模板集中在 `src/metaKeys.ts`(`DEMO_F10_KEY`/`f10Key`/`capitalKey`/
`yahooCapitalKey`/`yahooProfileKey`/`yahooAnnualKey`/`nameKey`/`unadjustedKey`;
`unadjustedKey(ticker)` 存前复权降级原因,空串=已复权;
`DEMO_TICKER`;LAST_RUN_KEY 仍属 lastRun.ts 单点,不重复导出)。禁裸字面量
meta 键与 '600036' 硬编码(architecture 契约 5)。

## Node 侧接线

- `src/store-node.ts` —— 唯一 node:fs 豁免(**凡进 metro 图的文件禁 node:fs**,
  静态/动态都禁;适配器经注入传入,architecture 契约 1)。
- `runner.setStore()` 注入点(`export let store` ESM live binding);
  settingsStore node 分支经 `_fs` 注入(nodeSettingsFileSystem)。接线示范
  `tools/desktop-probe.mts`。
- 桌面 store 走**快照镜像 + 写穿串行队列**(`storeInit` 全量快照一次 hydrate,
  10 个同步方法读本地镜像,mutator 按序 invoke `store-op`;
  `FileStore.listStocks()/listMetaKeys()` 是 **Node 侧具体类方法**(不在
  StoreLike 契约里),供快照枚举)——详见 [desktop-ci.md](./desktop-ci.md)。
- 采集 freshness 门(`gates.ts` dailyFresh/reportsFresh + resolveSkipGates,
  部分 fresh 不整体短路)见 [tdx-data.md](./tdx-data.md)。
