// 架构静态断言(design.md 契约 3 的 7 条 + 后续 9 条,共 16 条)—— 读源码文本,零运行时依赖。
// 目的:把"隐形约定"(08-16-modularity-audit 结论)变成可执行回归门,防 bundle
// 污染(node:/react-native/better-sqlite3 值 import)、防 meta 键名漂移、防
// process.env 直读扩散、防旧 app/lib/log 双入口回潮。
// 实现:node:fs 读文件 + 文本断言(test/ 在 Node 侧,node:fs 合法;同
// metaKeys.test.ts 的 fs 用法先例)。白名单只放行"当前合法用例",每条注释说明
// 理由;新增例外必须同时改这里并说明。
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// ─── 文件收集 ───────────────────────────────────────────────────────────────
const SKIP_DIRS: Record<string, true> = {
  node_modules: true,
  dist: true,
  build: true,
  '.expo': true,
  android: true,
  ios: true,
};
function collectFiles(dir: string, exts: string[]): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name in SKIP_DIRS) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectFiles(full, exts));
    else if (exts.some((e) => entry.name.endsWith(e))) out.push(full);
  }
  return out.sort();
}

const SRC_TS = collectFiles('src', ['.ts']);
const APP_TS = collectFiles('app', ['.ts', '.tsx']);
const TOOLS_MTS = collectFiles('tools', ['.mts']);
const TEST_TS = collectFiles('test', ['.ts']);

// ─── 收集守卫(评审 2026-11-08 S7-4)────────────────────────────────────
// 下面所有契约都是 `expect(violations).toEqual([])` 形:一旦 collectFiles 返回空
// 数组(工作目录不对、目录改名、SKIP_DIRS 误伤),每条都因「零违规」而全绿——
// 门禁静默失效。先把收集规模钉住,让空收集变成显式红。
const COLLECT_FLOORS: Array<[string, number, number]> = [
  // [面, 实测值(2026-11-08), 下限]——下限留重构余量,只拦「大规模丢失/归零」
  ['src', SRC_TS.length, 35],
  ['app', APP_TS.length, 20],
  ['tools', TOOLS_MTS.length, 3],
  ['test', TEST_TS.length, 50],
];

describe('文件收集守卫(防零文件静默全绿)', () => {
  it('四个收集面规模均在下限之上', () => {
    for (const [surface, actual, floor] of COLLECT_FLOORS) {
      expect(actual, `${surface} 收集面文件数(${surface}=${actual})`).toBeGreaterThanOrEqual(floor);
    }
  });
});

// ─── 文本工具 ───────────────────────────────────────────────────────────────
interface StrippedLine {
  lineNo: number;
  text: string; // 已剥注释(保留字符串字面量——import specifier 是字符串,不能剥)
  raw: string; // 原始行(失败信息展示用)
}

/** 剥掉 // 行注释与块注释(跨行状态机;字符串字面量内的 // 与注释记号不误判;
 *  模板字符串 ${} 插值不解析——现状无 process.env 插值,属已知边界)。 */
function stripComments(file: string): StrippedLine[] {
  const src = fs.readFileSync(file, 'utf8');
  const lines = src.split('\n');
  const out: StrippedLine[] = [];
  let inBlock = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let res = '';
    let quote: string | null = null;
    let j = 0;
    while (j < line.length) {
      const c = line[j];
      if (inBlock) {
        if (c === '*' && line[j + 1] === '/') {
          inBlock = false;
          j += 2;
        } else j++;
        continue;
      }
      if (quote !== null) {
        res += c;
        if (c === '\\') {
          res += line[j + 1] ?? '';
          j += 2;
          continue;
        }
        if (c === quote) quote = null;
        j++;
        continue;
      }
      if (c === '/' && line[j + 1] === '/') break; // 行注释 → 丢弃余下
      if (c === '/' && line[j + 1] === '*') {
        inBlock = true;
        j += 2;
        continue;
      }
      if (c === '"' || c === "'" || c === '`') {
        quote = c;
        res += c;
        j++;
        continue;
      }
      res += c;
      j++;
    }
    out.push({ lineNo: i + 1, text: res, raw: line });
  }
  return out;
}

function fmt(v: StrippedLine, file: string): string {
  return `${file}:${v.lineNo}: ${v.raw.trim()}`;
}

/** 扫描文件集合,断言每条违规(返回违规描述数组,空 = 通过)。 */
function scan(
  files: string[],
  test: (t: string, file: string) => boolean,
  skipFile?: (file: string) => boolean,
): string[] {
  const out: string[] = [];
  for (const file of files) {
    if (skipFile?.(file)) continue;
    for (const line of stripComments(file)) {
      if (test(line.text, file)) out.push(fmt(line, file));
    }
  }
  return out;
}

/** R5-20:整文件扫描（剥注释后按行拼回）—— 捕获跨行调用，如
 *  `envValue(\n  'EXPO_PUBLIC_...'\n)`；逐行 scan 会漏掉这类形态。 */
function scanJoined(
  files: string[],
  test: (text: string, file: string) => boolean,
  skipFile?: (file: string) => boolean,
): string[] {
  const out: string[] = [];
  for (const file of files) {
    if (skipFile?.(file)) continue;
    const text = stripComments(file)
      .map((l) => l.text)
      .join('\n');
    if (test(text, file)) out.push(file);
  }
  return out;
}

/** 静态白名单表(ts-set-map 规则:静态 string 键查找用 Record,不用 Set)。 */
type Whitelist = Record<string, true>;

// ─── 断言 1:src 无 node: 内置 import ────────────────────────────────────────
// 白名单 src/store-node.ts:Node-only 桌面后端适配器(仅 tools/desktop-probe.mts
// / 桌面主进程 import,不进 metro 图——metro 无 fs shim,静态即炸、动态同样解析
// 失败;设计契约 1 明文豁免)。其余 src 文件禁 node: 前缀(含动态 import)。
const NODE_WHITELIST: Whitelist = { 'src/store-node.ts': true };

describe('契约 1:src 无 node: 内置 import(store-node.ts 白名单)', () => {
  it('src/**/*.ts 禁静态/动态 node: import(metro 无 fs shim)', () => {
    const violations = scan(
      SRC_TS,
      (t) => /(?:from\s*|require\(\s*|import\(\s*|^\s*import\s+)['"]node:/.test(t),
      (f) => f in NODE_WHITELIST,
    );
    expect(violations, `node: import 仅限 ${Object.keys(NODE_WHITELIST).join(', ')}(Node-only,不进 metro 图)`).toEqual([]);
  });
});

// ─── 断言 2:src 无 react-native import ─────────────────────────────────────
// 无白名单:src 是 web/RN/node 三端共享业务层,任何 react-native import 都会把
// RN 平台符号静态拉进 web/node 编译面(08-16 audit B 结论)。
describe('契约 2:src 无 react-native import(平台纯净)', () => {
  it('src/**/*.ts 禁 from/react-native', () => {
    const violations = scan(
      SRC_TS,
      (t) => /(?:from\s*|require\(\s*|import\(\s*|^\s*import\s+)['"]react-native(\/|['"])/.test(t),
    );
    expect(violations, 'react-native import 只允许出现在 app/(RN 专属层)').toEqual([]);
  });
});

// ─── 断言 3:better-sqlite3 仅 type import ──────────────────────────────────
// 白名单:
// - src/store.ts:better-sqlite3 的**实现本体**(SQLite 仓储;Node-only,消费方
//   全部 import type { StoreLike },故 store.ts 永不进 metro 图——08-16 audit
//   实证"值 import 仅 4 处全在 Node 侧")。实现面必须有值 import,这是唯一例外。
// - tools/probe.mts + test/**:Node 侧探针/测试环境(设计契约 3 明文白名单;
//   值 import Store 拖 better-sqlite3 链,仅 Node 运行时可达)。
// 断言:src/ 与 app/ 无 better-sqlite3 / Store 值 import(必须 type-only)。
const BS3_DIRECT_WHITELIST: Whitelist = { 'src/store.ts': true, 'tools/probe.mts': true };
const STORE_VALUE_WHITELIST: Whitelist = { 'tools/probe.mts': true };

/** 逐条剔掉纯类型 import **语句**(不是整文件豁免)。
 *
 *  2026-11-28(审计):原判定写的是 `!/import\s+type\b/.test(整文件文本)` ——
 *  只要文件里**任意一处**出现 `import type`,整个文件就被跳过。本仓几乎每个文件
 *  都有类型导入,于是这两道“值 import”门几乎是空的(实测:同文件里一句
 *  `import type { Market }` 就能把 `import { Store } from './store.ts'` 放过去)。
 *  现在按语句剔除 —— 类型导入只豁免它自己。 */
function stripTypeImports(text: string): string {
  return text.replace(/^[ \t]*import\s+type\s[\s\S]*?from\s*['"][^'"]+['"]\s*;?/gm, '');
}

/** better-sqlite3 直接值 import(逐语句判定)。 */
function hasBetterSqlite3ValueImport(text: string): boolean {
  return /(?:from\s*|require\(\s*|import\(\s*|^\s*import\s+)['"]better-sqlite3['"]/m.test(
    stripTypeImports(text),
  );
}

/** store.ts 的 `Store` 值 import(逐语句判定;`StoreLike` 不算)。 */
function hasStoreValueImport(text: string): boolean {
  const code = stripTypeImports(text);
  return (
    /import\s+\{[^}]*\bStore\b[^}]*\}\s*from\s*['"][^'"]*store\.ts['"]/.test(code) ||
    /import\s+Store\s+from\s*['"][^'"]*store\.ts['"]/.test(code)
  );
}

describe('契约 3 的判定本身:类型导入只豁免它自己那一条语句', () => {
  it('同一文件里有 import type 也有值 import → 必须算违规', () => {
    const sample = "import type { Market } from './market.ts';\nimport { Store } from './store.ts';";
    expect(hasStoreValueImport(sample)).toBe(true);
  });

  it('只有类型导入 → 不算违规', () => {
    expect(hasStoreValueImport("import type { Store, StoreLike } from './store.ts';")).toBe(false);
  });

  it('多行的 value import 也要抓到', () => {
    const sample = "import {\n  Store,\n  type StoreLike,\n} from '../src/store.ts';";
    expect(hasStoreValueImport(sample)).toBe(true);
  });

  it('better-sqlite3 同理(type 豁免只到语句边界)', () => {
    expect(
      hasBetterSqlite3ValueImport("import type { X } from './x.ts';\nimport Database from 'better-sqlite3';"),
    ).toBe(true);
    expect(hasBetterSqlite3ValueImport("import type Database from 'better-sqlite3';")).toBe(false);
  });
});

describe('契约 3:better-sqlite3 仅 type import(值 import 白名单 probe/test)', () => {
  it('better-sqlite3 直接值 import 仅限实现面 store.ts 与 Node 侧白名单', () => {
    const all = [...SRC_TS, ...APP_TS, ...TOOLS_MTS, ...TEST_TS];
    const violations = scan(
      all,
      hasBetterSqlite3ValueImport,
      (f) => f in BS3_DIRECT_WHITELIST || f.startsWith('test/'),
    );
    expect(violations, 'better-sqlite3 值 import 仅限 src/store.ts(实现本体)+ tools/probe.mts + test/*').toEqual([]);
  });

  it('src/app 无 Store 值 import(store.ts 消费方必须 type-only)', () => {
    const violations = scan([...SRC_TS, ...APP_TS], hasStoreValueImport, (f) =>
      f in STORE_VALUE_WHITELIST || f.startsWith('test/'),
    );
    expect(violations, 'Store 值 import 会把 better-sqlite3 拖进 web/RN bundle——必须 import type { StoreLike }').toEqual([]);
  });
});

// ─── 断言 4:src 无 declare global 含 DOM 名 ─────────────────────────────────
// 仅检查 `declare global { ... }` 块内容:window/document/navigator/location 是
// 双 tsconfig(根 node-only vs app DOM lib)冲突面,禁止 global 增强;自定义名
// (如 __SOA_DEBUG)允许。模块级 `declare const window`(log.ts/webSearch.ts 的
// typeof 守卫探针)不是 global 增强、运行时守卫,属 spec 认可先例,不在断言面。
const DOM_GLOBALS = /\b(window|document|navigator|location)\b/;

describe('契约 4:src 无 declare global 含 DOM 全局名(允许自定义名)', () => {
  it('declare global 块内容不得含 window/document/navigator/location', () => {
    const violations: string[] = [];
    for (const file of SRC_TS) {
      const lines = stripComments(file);
      const text = lines.map((l) => l.text).join('\n');
      // 找每个 `declare global` 后的平衡花括号块
      const re = /declare\s+global\s*\{/g;
      for (let m = re.exec(text); m !== null; m = re.exec(text)) {
        let depth = 1;
        let i = m.index + m[0].length;
        while (i < text.length && depth > 0) {
          if (text[i] === '{') depth++;
          else if (text[i] === '}') depth--;
          i++;
        }
        const block = text.slice(m.index + m[0].length, i - 1);
        if (DOM_GLOBALS.test(block)) {
          const lineNo = text.slice(0, m.index).split('\n').length;
          violations.push(`${file}:${lineNo}: ${lines[lineNo - 1].raw.trim()}`);
        }
        re.lastIndex = i;
      }
    }
    expect(violations, 'declare global 内禁 DOM 名(双 tsconfig 冲突面);DOM 探针用模块级 declare const + typeof 守卫').toEqual([]);
  });
});

// ─── 断言 5:src+app 无 meta 键裸字面量 ─────────────────────────────────────
// 白名单:
// - src/metaKeys.ts:键名/模板的**唯一定义面**(08-16-audit-remediation 契约:
//   demo:f10 / f10:${ticker} / capital:${ticker} / name:${ticker} /
//   DEMO_TICKER 全部 const/模板化于此;换键名/换 demo 票只改一处)。整文件豁免
//   (注释也在解释这些键)。name:${ticker} 于 08-27-golive-cleanup-nits F36 并入
//   (quoteClient 曾裸写该模板,META_PATTERNS 原为 4 条不覆盖 → 审计漏网)。
// - app/data/demo.json:demo 数据集文件(ticker 数据本身,非代码字面量)。
// 断言:src/app 其余文件不得再裸写这些跨会话持久化键(键漂移 → 旧数据读不到)。
const META_WHITELIST: Whitelist = { 'src/metaKeys.ts': true, 'app/data/demo.json': true };
// yahoo-capital:${t} 已由 /capital:\$\{/ 子串覆盖；补齐其余五个模板（R4-20）。
// R5-20：补字面量前缀模式（`'unadjusted:' + ticker` 拼接不走模板插值）。
const META_PATTERNS = [
  /demo:f10/,
  /f10:\$\{/,
  /capital:\$\{/,
  /name:\$\{/,
  /yahoo-profile:\$\{/,
  /yahoo-annual:\$\{/,
  /unadjusted:\$\{/,
  /overview-stale:\$\{/,
  /demo-data:\$\{/,
  /['"`](?:f10|capital|name|yahoo-profile|yahoo-annual|yahoo-capital|unadjusted|overview-stale|demo-data):/,
  /600036/,
];

describe('契约 5:src+app 无 meta 键裸字面量(metaKeys.ts 定义面 + demo.json 白名单)', () => {
  it('src/app 其余文件禁裸写 demo:f10 / f10:${ / capital:${ / name:${ / yahoo-profile:${ / yahoo-annual:${ / unadjusted:${ / overview-stale:${ / demo-data:${ / 600036', () => {
    const files = [...SRC_TS, ...APP_TS, 'app/data/demo.json'].filter((f) => fs.existsSync(f));
    const violations = scan(
      files,
      (t) => META_PATTERNS.some((p) => p.test(t)),
      (f) => f in META_WHITELIST,
    );
    expect(violations, 'meta 键与 demo ticker 一律经 src/metaKeys.ts 引用(键名单源)').toEqual([]);
  });

  it('每个 meta 键模板正例均被 META_PATTERNS 命中(防正则漏项)', () => {
    const samples = [
      'demo:f10', 'f10:${t}', 'capital:${t}', 'yahoo-capital:${t}',
      'yahoo-profile:${t}', 'yahoo-annual:${t}', 'name:${t}', 'unadjusted:${t}',
      'overview-stale:${t}', 'demo-data:${t}', '600036',
      "'unadjusted:' + ticker", '"yahoo-profile:" + ticker', "`f10:${ticker}`",
    ];
    for (const sample of samples) {
      expect(META_PATTERNS.some((p) => p.test(sample)), `未命中: ${sample}`).toBe(true);
    }
  });
});

// ─── 断言 6:process.env 零写入;读取仅 src/env.ts + EXPO_PUBLIC 直读 ────────
// 白名单:
// - src/env.ts:envValue 守卫单点(契约 2,自 log.ts 提升;typeof process 守卫,
//   web 无 process 返回 undefined)。src 下非 EXPO_PUBLIC 读取一律经它。
// - process.env.EXPO_PUBLIC_* 直接成员访问:任意文件豁免(babel-preset-expo
//   只静态内联**直接成员访问**,别名读取逃逸 → release 运行时缺失;现行直接
//   读取点(2026-12-15):llm.ts×2 / mcp.ts / news/googleNews.ts / webCollect.ts /
//   yahoo/webYahooCollect.ts / billionsClient.ts / log.ts×2
//   (EXPO_PUBLIC_LOG_ENDPOINT、EXPO_PUBLIC_SOA_ACCESS_TOKEN)/ webSearch.ts×2 /
//   tdx/deviceCollect.ts;另 app/lib/settings.ts 3 键)。其余任意读取 = 违规；
//   `envValue('EXPO_PUBLIC_…')` 动态查表同样逃逸内联(契约 6 增禁,R4-17)。
// - 扫描面 = src/**/*.ts + app/**/*.{ts,tsx}(metro 图可达代码)。app/*.mjs 与
//   app/lib/*.cjs(server.mjs / logs-server.cjs 等)是 Node-only 服务端基建,
//   不入 metro 图,读 PORT/HOST/SOA_LOG_DIR 属合法 Node 配置,不在断言面。
const ENV_SINGLE_POINT: Whitelist = { 'src/env.ts': true };
const ENV_WRITE_RE = /process\.env(\[[^\]]*\]|\.[A-Za-z_$][\w$]*)?\s*=(?!=)/;
const ENV_DELETE_RE = /delete\s+process\.env/;
const isEnvWriteLine = (t: string): boolean => ENV_WRITE_RE.test(t) || ENV_DELETE_RE.test(t);
/** 逐 occurrence 判断:剔除 EXPO_PUBLIC_* 直接成员访问后仍有 process.env → 违规。 */
const isEnvReadViolation = (t: string): boolean => {
  if (isEnvWriteLine(t)) return false;
  const withoutExpo = t.replace(/process\.env\.EXPO_PUBLIC_[A-Za-z0-9_]+/g, '');
  return /process\.env/.test(withoutExpo);
};
const DYNAMIC_EXPO_RE = /envValue\(\s*['\"`]EXPO_PUBLIC_/;

describe('契约 6:process.env 零写入;读取仅 src/env.ts + EXPO_PUBLIC 直读', () => {
  it('process.env 赋值/delete 零处(src+app TS/TSX)', () => {
    const violations = scan([...SRC_TS, ...APP_TS], (t) => isEnvWriteLine(t));
    expect(violations, 'process.env 写入零容忍(配置经 setCapabilitySwitches/envValue 显式通道)').toEqual([]);
  });

  it('process.env 读取仅 src/env.ts 与 EXPO_PUBLIC_* 直接成员访问', () => {
    const violations = scan([...SRC_TS, ...APP_TS], (t) => isEnvReadViolation(t), (f) => f in ENV_SINGLE_POINT);
    expect(violations, 'process.env 读取收敛到 src/env.ts envValue 单点(EXPO_PUBLIC_* 直接成员访问除外)').toEqual([]);
  });

  it("envValue('EXPO_PUBLIC_*') 动态读取同样违规(babel 无法内联,含跨行调用)", () => {
    const violations = scanJoined(
      [...SRC_TS, ...APP_TS],
      (t) => DYNAMIC_EXPO_RE.test(t),
      (f) => f in ENV_SINGLE_POINT,
    );
    expect(violations, 'EXPO_PUBLIC_* 必须是直接成员访问 process.env.EXPO_PUBLIC_*;envValue 查表逃逸 babel 静态内联').toEqual([]);
  });

  it('正例样本:直接 EXPO_PUBLIC 豁免、其他 process.env 违规、跨行 envValue 能抓', () => {
    expect(isEnvReadViolation('const k = process.env.EXPO_PUBLIC_TAVILY_API_KEY;')).toBe(false);
    expect(isEnvReadViolation('const k = process.env.LLM_API_KEY;')).toBe(true);
    expect(isEnvReadViolation('process.env.FOO = process.env.EXPO_PUBLIC_BAR;')).toBe(false); // 写入行单列
    expect(DYNAMIC_EXPO_RE.test("envValue('EXPO_PUBLIC_LOG_ENDPOINT')")).toBe(true);
    const multiline = ["const v = envValue(", "  'EXPO_PUBLIC_LOG_ENDPOINT',", ');'].join('\n');
    expect(DYNAMIC_EXPO_RE.test(multiline)).toBe(true);
    expect(DYNAMIC_EXPO_RE.test('envValue(process.env.EXPO_PUBLIC_LOG_ENDPOINT)')).toBe(false);
  });
});

// ─── 断言 7:app 无 app/lib/log 双入口残留 ───────────────────────────────────
// 无白名单:app/lib/log.ts 旧 shim(重导出 src/log.ts)已删,useAnalysis 等已
// 直连 src/log.ts(useAnalysis.ts:41 实证)。禁相对路径回归(任意 ../ 深度)。
describe('契约 7:app 无 lib/log 相对 import 残留(双日志入口已收敛)', () => {
  it('app/**/*.{ts,tsx} 禁 from \'../lib/log\' / from \'./lib/log\'(含更深相对路径)', () => {
    const violations = scan(
      APP_TS,
      (t) => /from\s*['"]((\.\.\/)+|\.\/)lib\/log['"]/.test(t),
    );
    expect(violations, '日志入口统一 src/log.ts;app/lib/log 旧 shim 已删除,禁回潮').toEqual([]);
  });
});

// ─── 契约 8:Android release bundle 依赖守卫 ─────────────────────────────────
// 08-29 上线实证:9007185 依赖清理误删根依赖 string_decoder,Android release
// bundle(createBundleReleaseJsAndAssets)里 iconv-lite(deviceCollect→f10Client
// 链,仅 native 动态 import)裸 require('string_decoder') 无法被 Metro 解析 →
// gradle 构建必败;web expo export 与 vitest 均不覆盖该链(平台门),故此前
// 完全隐形。根 package.json 必须保持该显式依赖(iconv-lite 的非 node 运行
// 环境解析唯一来源)。
describe('契约 8:Android release bundle 的 node 内建垫依赖在根 package.json 显式声明', () => {
  it('根 package.json dependencies 含 string_decoder(iconv-lite 裸 require 解析)', () => {
    const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
    expect(pkg.dependencies?.string_decoder, 'string_decoder 被 9007185 误删导致 android release 构建失败(08-29 实证),禁回删').toBeTruthy();
  });
});

// ─── 契约 9:降级标记必须到达每个渲染面 ─────────────────────────────────────
// 08-29 之外第二个「标记存在但没人读」实证(2026-11-27 分析 §9.1b):
// 7c37f3d 把前复权失败写进 `unadjusted:` meta,但只有 pipeline 块 1 读它 ——
// DataScreen 仍用未复权 bars 现算涨跌幅/图/表并当成事实渲染。同一份入库日K
// 在提示词里是「含除权缺口」、在界面上是真实涨跌 = **拆分的系统范围**
// (Axiom 2 违例),且两面各自可单独演进、无人报错。
//
// 两条断言防的是这种形态:
//   1. UI 消费面真的读了这个键(而不只是纯函数存在);
//   2. 警句字面量只有一个来源 —— 第二个渲染面 import 函数,不手写文案。
// 任一条失败,都说明「同一份数据两个事实」回来了。
describe('契约 9:前复权降级标记须在提示词与 UI 两个渲染面间单源', () => {
  // 2026-11-28(FR9×DP7):DataScreen 不再自己拼 meta 键。键名与存储形状归 DP7 的
  // 读取面(`src/storeInputs.ts`)。断言相应改成三层:
  //   ① 负向:UI 里不得出现任何 `*Key(` 构造函数(否则它又在拼键名);
  //   ② 正向:读取面真的存在且被 UI 调用(防“把断言删掉就好”的空转);
  //   ③ 行为:横幅仍走 degradation 的单源措辞。
  const dataScreen = fs.readFileSync('app/screens/DataScreen.tsx', 'utf8');
  const readers = fs.readFileSync('src/storeInputs.ts', 'utf8');

  it('DataScreen 不直接拼 meta 键(降级标记经读取面)', () => {
    // 只扫**代码**,不扫注释:文件头注释里解释历史时会提到 capitalKey(ticker),
    // 那是说明而不是调用。本仓的契约历来栽在“扫原文”上(见契约 12 的 stripComments)。
    const codeOnly = dataScreen.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(
      codeOnly,
      'DataScreen 里出现 *Key( 说明它又在拼键名 —— 键名是 DP7 的词表,请用 storeInputs 的读取函数',
    ).not.toMatch(/\b(f10Key|capitalKey|yahooCapitalKey|yahooProfileKey|yahooAnnualKey|unadjustedKey|overviewStaleKey|demoDataKey)\(/);
    for (const fn of ['readUnadjustedReason', 'readOverviewStale', 'readCapitalStructure', 'readF10Text']) {
      expect(readers, `读取面缺 ${fn}`).toContain(`export function ${fn}`);
      expect(dataScreen, `DataScreen 没调 ${fn}`).toContain(`${fn}(store, ticker)`);
    }
  });

  it('DataScreen 读前复权标记并渲染同一句警句(pipeline 块 1 之外的第二渲染面)', () => {
    expect(dataScreen, '横幅必须调用 unadjustedWarning(措辞单源)').toContain(
      'unadjustedWarning(unadjustedReason)',
    );
  });

  it('警句字面量只在 src/degradation.ts 出现(禁第二处手写)', () => {
    // 用「缺口」所在的半句做哨兵:整句在 degradation.ts 的注释与实现出现两次,
    // 注释里的短语「前复权失败」在 pipeline/DataScreen 解释上下文时合法存在。
    const SENTINEL = '以下涨跌幅含除权/拆股缺口';
    const offenders = [...SRC_TS, ...APP_TS]
      .filter((f) => fs.readFileSync(f, 'utf8').includes(SENTINEL))
      .filter((f) => !f.endsWith(path.join('src', 'degradation.ts')));
    expect(offenders, '警句改字只改 src/degradation.ts;其余处一律 import unadjustedWarning').toEqual([]);
  });

  it('概览陈旧槽同样到达 UI(§8 登记项 2 —— 同一类「标记存在但没人读」)', () => {
    // 同一形态的第三个实例:mergeOverview 的“保留旧值”如果只落库不告知读者,
    // 界面就把几天前的 volume/PE 当成当日值渲染。
    const src = fs.readFileSync('app/screens/DataScreen.tsx', 'utf8');
    expect(src, 'DataScreen 必须经读取面拿陈陋标记').toContain('readOverviewStale(store, ticker)');
    expect(src, 'DataScreen 横幅必须调 staleOverviewText(措辞单源)').toContain('staleOverviewText(numbers.overviewStale)');
    const pipe = fs.readFileSync('src/pipeline.ts', 'utf8');
    expect(pipe, '提示词侧同样要报(否则又是两个系统范围)').toContain('staleOverviewText(numbers.overviewStale)');
  });
});

// ─── 契约 10:展示层不得直接 import 组装/时钟模块 ──────────────────────────
// 2026-11-27 公理化分析 §2.2:DataScreen/LevelsScreen 为了算一串百分数就 import
// `src/pipeline.ts`(组装分析上下文)与 `src/gates.ts`(市场日历时钟),于是 DP4
// 与 DP8 各多了一行 X —— 两处「同一份数据」的消费方必须手动保持一致。
// 2026-11-28 把纯函数下沉到叶子模块 src/format.ts 与 src/stockNumbers.ts,
// UI 只依赖叶子。本契约钉的是那个结果:
//   ① screens/components 不再 import pipeline(否则 FR9×DP4 回归);
//   ② screens/components 不读时钟(否则 FR9×DP8 回归;today 由数据/调用方传入)。
// app/lib/analysisController.ts 故意不在扫描面内 —— 它是 FR4 的组装入口,
// import buildStockInformation 是它的本职(FR4×DP2 已计入)。
describe('契约 10:展示层不得直接 import 组装/时钟模块(FR9×DP4 / FR9×DP8)', () => {
  // collectFiles 返回的是相对路径(如 `app/screens/DataScreen.tsx`),开头没有分隔符
  // —— 正则必须允许「串首或分隔符」(上一次写成 `/[\\/]app[\\/]/` 就漏掉了串首,
  // 被下面那条非空断言当场抓到)。
  const UI = APP_TS.filter((f) => /(^|[\\/])app[\\/](screens|components)[\\/]/.test(f));

  it('扫描面非空(防零文件静默全绿)', () => {
    expect(UI.length).toBeGreaterThan(5);
  });

  it('app/screens + app/components 不得 import src/pipeline.ts', () => {
    const offenders = UI.filter((f) => /from '[^']*src\/pipeline\.ts'/.test(fs.readFileSync(f, 'utf8')));
    expect(offenders, '展示层请从 src/format.ts / src/stockNumbers.ts 取纯函数; import 组装模块会让 FR9×DP4 回归').toEqual([]);
  });

  it('app/screens + app/components 不得 import src/gates.ts(时钟只由调用方传入)', () => {
    const offenders = UI.filter((f) => /from '[^']*src\/gates\.ts'/.test(fs.readFileSync(f, 'utf8')));
    expect(offenders, 'UI 不读时钟:today 由 bars 或调用方传入(marketToday 属 FR4×DP8 面)').toEqual([]);
  });
});

// ─── 契约 11:组装提示词不得认识仓储(FR4×DP7) ────────────────────────────
// 2026-11-28(重构 ranking §5 第 1 步):读者从 `src/stockInputs.ts` 搬到
// `src/storeInputs.ts`。原来只拆一半 —— 读者住在 DP4 自己的文件里,所以
// `stockInputs.ts` import metaKeys 就等于 **FR4 认识仓储**,格子依然成立。
// 现在切干净:`stockInputs.ts` 只剩**类型**,对 metaKeys/store 的值 import 为零。
//
// 本契约钉三层:组装层不碰仓储;读者只有一份;类型文件不许长回值 import 来。
describe('契约 11:提示词组装不得直接读仓储(FR4×DP7)', () => {
  const pipe = fs.readFileSync('src/pipeline.ts', 'utf8');

  it('src/pipeline.ts 不引用 StoreLike(仓储接口)', () => {
    expect(pipe, '要数据请让调用方 readStockInputs 后传 inputs;自己拿 StoreLike 就把格子加回来了')
      .not.toMatch(/\bStoreLike\b/);
  });

  it('src/pipeline.ts 不出现任何 store.xxx( 调用', () => {
    expect(pipe, '组装层出现 store.* 即 FR4×DP7 回归').not.toMatch(/\bstore\.\w+\s*\(/);
  });

  it('读取单源存在且被调用方使用(否则上面两条可静默空转)', () => {
    const reader = fs.readFileSync('src/storeInputs.ts', 'utf8');
    expect(reader).toContain('export function readStockInputs');
    // 两个生产调用方:事件流入口与 App 控制器。都不许再自己 store.get*(ticker)。
    for (const f of ['src/events.ts', 'app/lib/analysisController.ts']) {
      expect(fs.readFileSync(f, 'utf8'), `${f} 必须先 readStockInputs 再 buildStockInformation`)
        .toMatch(/readStockInputs\(/);
    }
  });

  it('src/stockInputs.ts 只留类型:不得再 import metaKeys/store 的值', () => {
    const types = fs.readFileSync('src/stockInputs.ts', 'utf8');
    const valueImports = [...types.matchAll(/^import\s+([\s\S]*?)\s*from\s*['"]([^'"]+)['"]/gm)]
      .filter((m) => !/^type\s/.test(m[1]))
      .map((m) => m[2]);
    expect(valueImports, 'FR4 的实现面里再出现值 import,DP7 那格就回来了').toEqual([]);
  });
});

// ─── 契约 12:角色不得自己拓数据(FR4×DP5) ─────────────────────────────
// 2026-11-28:素材预抓的**发起位置**从角色搬到编排层 —— events.ts 在建图前起
// promise,经 CommitteeDeps.materials 透传,角色只 await。本契约钉的是那个结果:
// 角色内部再出现「自己发起拓取」的路径,FR4×DP5 那一格就回来了。
describe('契约 12:角色不得自己拓数据(FR4×DP5)', () => {
  it('src/agents.ts 不引用预抓实现 / 亿信 client / 检索器', () => {
    const agents = fs.readFileSync('src/agents.ts', 'utf8');
    expect(agents, '素材由编排层拓好传入;角色自己发起预抓即 FR4×DP5 回归')
      .not.toMatch(/\bprefetchMaterials\b/);
    expect(agents, '角色不持有亿信 client(它只会拿去发请求)').not.toMatch(/\bBillionsClient\b/);
    expect(agents, '角色不持有检索器(同上)').not.toMatch(/\bdefaultSearcher\b/);
  });

  it('发起位置唯一(events.ts);委员会只透传', () => {
    const events = fs.readFileSync('src/events.ts', 'utf8');
    expect(events, '编排层是唯一的发起人(建图前起 promise,与专家并行)').toMatch(/prefetchMaterials\(/);
    const committee = fs.readFileSync('src/committee.ts', 'utf8');
    expect(committee, '委员会装配角色,不发起网络拓取').not.toMatch(/\bprefetchMaterials\b/);
    expect(committee, 'CommitteeDeps 的 client 字段已移除(2026-11-28)').not.toMatch(/\.billionsClient\b/);
  });
});

// ─── 契约 13:组装上下文不得读时钟(FR4×DP8) ────────────────────────
// 2026-11-28:`buildStockInformation` 的 `deps.today ?? marketToday(market)` 被删。
// `today` 不只是日期标签:它还决定「最后一根 bar 是不是今天」(成交量/额)、
// YTD 基准年、52 周高低 —— 一个静默默认值就是一组静默错数字,而那个默认值
// 此前**没有任何测试**覆盖。现在必填,由入口(analysisController / probe)读表。
describe('契约 13:提示词组装不得读时钟(FR4×DP8)', () => {
  const pipe = fs.readFileSync('src/pipeline.ts', 'utf8');

  it('src/pipeline.ts 不 import gates.ts / 不出现 marketToday', () => {
    expect(pipe, 'today 由调用方传入;组装层自己读表即 FR4×DP8 回归').not.toMatch(/from '\.\/gates\.ts'/);
    expect(pipe).not.toMatch(/\bmarketToday\b/);
  });

  it('PipelineDeps.today 必填(不再允许缺省)', () => {
    expect(pipe, 'today?: string 会让调用方静默落回未知日期').toMatch(/\btoday: string;/);
  });
});

// ─── 契约 14:角色不得读时钟(FR5×DP8) ─────────────────────────────────
// 2026-11-28:`{current_date}` 的值从 `getLastBusinessDay(marketToday(market))`
// 改为由编排层经 config 递入(events.ts 算好 biz-day 回溯)。本契约钉两半:
//   ① src/agents.ts 不得再从 gates.ts 拿时钟(否则 FR5×DP8 回归);
//   ② 编排层必须真的施加回溯 —— 否则周末会静默变成「今天」,而没有任何测试会红
//      (test/events.test.ts 的周日用例是那条的正面证据)。
describe('契约 14:角色不得读时钟(FR5×DP8)', () => {
  const agents = stripComments('src/agents.ts').map((l) => l.text).join('\n');

  it('src/agents.ts 不 import gates.ts,也不调 marketToday/getLastBusinessDay', () => {
    expect(agents, 'today 由编排层经 config 递入;角色自己读表即 FR5×DP8 回归')
      .not.toMatch(/from '\.\/gates\.ts'/);
    expect(agents).not.toMatch(/\bmarketToday\b/);
    expect(agents).not.toMatch(/\bgetLastBusinessDay\b/);
  });

  it('编排层是唯一施加业务日回溯的地方', () => {
    const events = fs.readFileSync('src/events.ts', 'utf8');
    expect(events, 'events.ts 必须把 getLastBusinessDay(opts.today) 放进 config')
      .toMatch(/getLastBusinessDay\(\s*opts\.today\s*\)/);
  });
});

// ─── 契约 15:归档记录形状由 FR8 自己定义(FR8×DP10 词表异议)───────────
// 2026-11-29(§12.30):上一轮留的异议是「`parseAnalysisRun` 硬编码读
// `stock_information` / `final_decision` —— 那是 `FinalReport`(DP10)的词表」。
// 裁定:不成立,且两条理由都能被机器检查 ——
//   ① 两个字段名由 FR8 自己在 `AnalysisRun` 里声明(存储契约,不是借 DP10 的),
//      读者从不认识 `FinalReport`:`runHistory.ts` 对 `events.ts` 只有 `import type`;
//   ② 唯一耦合是写侧 `historyController` 的一次显式赋值 —— 给 FinalReport 改名会在
//      那里**编译报错**,而不是在归档里静默错读。消费词表的真依赖是②那个形状。
describe('契约 15:归档记录形状由 FR8 自己定义(FR8×DP10 词表异议)', () => {
  const runHistory = fs.readFileSync('src/runHistory.ts', 'utf8');

  it('runHistory 对 events.ts 只有 import type(读者不认识 FinalReport)', () => {
    const valueImports = stripTypeImports(runHistory)
      .split('\n')
      .filter((l) => /from\s*['"][^'"]*events\.ts['"]/.test(l));
    expect(valueImports, 'runHistory 值 import events.ts 会把归档契约绑到 DP10').toEqual([]);
  });

  it('两个字段名在 AnalysisRun 里自己声明', () => {
    expect(runHistory).toMatch(/stock_information:\s*string/);
    expect(runHistory).toMatch(/final_decision:\s*string/);
  });

  it('写侧是一次显式赋值(改名在那里编译报错)', () => {
    const hc = fs.readFileSync('app/lib/historyController.ts', 'utf8');
    expect(hc).toMatch(/stock_information:\s*report\.stock_information/);
    expect(hc).toMatch(/final_decision:\s*report\.final_decision/);
  });
});

// ─── 契约 16:LLM 传输单点(FR11×DP6 的机制面)──────────────────────────
// 2026-11-29:设置页曾自己实现第二套 chat/completions 传输(proxy 路径、X-SOA-Token
// 门头、状态码分类),与 src/llm.ts 的 createLlm 各自维护 —— 改一处不提醒另一处。
// 实现在 probeLlmReachability 搬进 DP6 之后单点;app 侧只能把探测函数当值收下。
// 三条断言缺一不可:
//   ① 负向:展示面/装配根不得再出现 '/llm-proxy' fetch —— 第二套传输的最小指纹;
//   ② 负向:app/lib/settings.ts 不再导出探测/分类函数 —— 旧的第二住户;
//   ③ 正向:装配根确实注入了探测函数 —— 否则 ①② 可静默空转(契约 9 的教训)。
// 边界:本契约只钉“再长一套传输”;它不断言 FR11×DP6 那格消失 ——
// 那格仍靠 app/lib/settings.ts → src/llm.ts 的纯函数 import 活着(待裁定)。
describe('契约 16:LLM 传输单点(FR11×DP6)', () => {
  const PRESENTATION = APP_TS.filter(
    (f) => /^app\/(screens|components)\//.test(f) || f === 'app/App.tsx',
  );

  it('扫描面非空(防零文件静默全绿)', () => {
    expect(PRESENTATION.length).toBeGreaterThan(5);
  });

  it("展示面与装配根不出现 '/llm-proxy' 字面量", () => {
    const violations = PRESENTATION.filter((f) =>
      /['\"`]\/llm-proxy/.test(stripComments(f).map((l) => l.text).join('\n')),
    );
    expect(violations, 'LLM 传输住在 DP6(src/llm.ts);面板再写一条就又是两套').toEqual([]);
  });

  it('app/lib/settings.ts 不再导出探测/分类函数', () => {
    const text = stripComments('app/lib/settings.ts')
      .map((l) => l.text)
      .join('\n');
    expect(text).not.toMatch(
      /export\s+(async\s+)?function\s+(probeLlmReachability|classifyChatResponse|checkLlmReachability)/,
    );
  });

  it('装配根注入探测函数(SettingsPanel 拿的是值)', () => {
    const app = fs.readFileSync('app/App.tsx', 'utf8');
    expect(app, 'App 必须从 src/llm.ts 取实现并当值注入').toMatch(/from '\.\.\/src\/llm\.ts'/);
    expect(app).toMatch(/probeReachability=\{probeLlmReachability\}/);
  });
});

// ─── R5-10:STALE_CELLS 三键与 L6-8 useMemo 包装契约 ──────────────────────
// 删掉这些实现仍会全绿 —— 用源码契约把它们钉住（R4-25 / L6-8 的回归护栏）。
describe('R5-10:概览陈旧标记与 styles useMemo 契约', () => {
  it('DataScreen 的 STALE_CELLS 映射覆盖 change_percent / 60d / ytd', () => {
    const dataScreen = fs.readFileSync('app/screens/DataScreen.tsx', 'utf8');
    expect(dataScreen).toMatch(/change_percent:\s*\['涨跌幅'\]/);
    expect(dataScreen).toMatch(/change_percent_60d:\s*\['60日'\]/);
    expect(dataScreen).toMatch(/change_percent_ytd:\s*\['YTD'\]/);
  });

  it('L6-8 样式表经 React.useMemo 稳定引用（每次渲染不重建）', () => {
    const files = [
      'app/components/ReportContent.tsx',
      'app/screens/DataScreen.tsx',
      'app/screens/HistoryPanel.tsx',
      'app/screens/SettingsPanel.tsx',
    ];
    for (const file of files) {
      const src = fs.readFileSync(file, 'utf8');
      expect(src, `${file} 的 styles 必须用 React.useMemo 包住`).toMatch(
        /const styles = React\.useMemo\(\(\) => makeStyles\(theme\), \[theme\]\);/,
      );
    }
  });
});
