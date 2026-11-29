#!/usr/bin/env node
// 把根 `.env` 的 LLM 三键经**设置面板 UI**灌进设备 —— 值全程不打印。
//
// 为什么需要这一层(2026-11-28 实测):
//   应用侧读的是 `EXPO_PUBLIC_LLM_*`,由 babel-preset-expo 在**构建时**内联。web 端
//   走 `expo export`,那一步会加载 `app/.env`,键能进去;Android release 走
//   Gradle 的 `export:embed`,**不加载 .env**(把三个变量 export 进 gradle 进程、
//   `./gradlew --stop` 换新 daemon、`--rerun-tasks --no-build-cache` 全试过,解包
//   后的 bundle 里连自定义 base URL 的 host 都没有,只有库自带的默认域)。
//   所以「烘进包里的键」这条路在 Android 上现在是死的,`tools/sync-app-env.mjs`
//   + 重打 APK 也治不好 —— 那是它的注释里假定成立、实际不成立的前提。
//
//   剩下唯一诚实的路:**走用户真实路径** —— 设置面板输入 + 保存。键落进
//   soa-settings.json,`loadSettings()` 从存储读,与构建方式无关。
//
// 用法:
//   node tools/android-settings-seed.mjs [--serial X] [--clear-first]
//     --clear-first  先 pm clear 清空持久化(字段初始为空,不用逐字删除)
//
// 前置:release APK 已安装;根 `.env` 有 LLM_API_KEY / LLM_BASE_URL / LLM_MODEL。
// 退出码:0 全部灌入且保存后可达性检测未报错;1 任一步失败。
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PKG = 'com.stockoperatoragent.app';
const ACTIVITY = `${PKG}/.MainActivity`;
const ADB = process.env.ADB ?? 'adb';
const args = process.argv.slice(2);
const SERIAL = args.includes('--serial') ? args[args.indexOf('--serial') + 1] : undefined;
const CLEAR_FIRST = args.includes('--clear-first');

function adb(...rest) {
  const argv = SERIAL ? ['-s', SERIAL, ...rest] : rest;
  const r = spawnSync(ADB, argv, { encoding: 'utf8', timeout: 120_000, maxBuffer: 64 * 1024 * 1024 });
  return { code: r.status ?? 1, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (msg) => console.log(`✓ ${msg}`);
function fail(msg, hint) {
  console.error(`✗ ${msg}${hint ? `\n  → ${hint}` : ''}`);
  process.exit(1);
}

/** 根 .env → 三个值。只报「找到/缺失」,任何情况下都不打印值。 */
function readEnv() {
  const path = join(ROOT, '.env');
  let raw = '';
  try {
    raw = readFileSync(path, 'utf8');
  } catch {
    fail(`读不到 ${path}`, '根 .env 是 Node/工具侧的唯一来源');
  }
  const get = (key) => {
    const m = new RegExp(`^${key}=(.*)$`, 'm').exec(raw);
    return (m?.[1] ?? '').trim().replace(/^["']|["']$/g, '');
  };
  const env = {
    model: get('LLM_MODEL'),
    baseUrl: get('LLM_BASE_URL'),
    apiKey: get('LLM_API_KEY'),
  };
  const missing = Object.entries(env).filter(([, v]) => !v).map(([k]) => k);
  if (missing.length) fail(`根 .env 缺 ${missing.join(' / ')}`);
  ok('根 .env 三个键已找到(值不打印)');
  return env;
}

function dumpNodes() {
  adb('shell', 'uiautomator', 'dump', '/sdcard/soa-seed.xml');
  const { out } = adb('shell', 'cat', '/sdcard/soa-seed.xml');
  const nodes = [];
  for (const m of out.matchAll(/<node\b[^>]*>/g)) {
    const tag = m[0];
    const attr = (n) => (new RegExp(`${n}="([^"]*)"`).exec(tag) ?? [])[1];
    const b = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(tag);
    nodes.push({
      text: attr('text'),
      desc: attr('content-desc'),
      bounds: b ? [Number(b[1]), Number(b[2]), Number(b[3]), Number(b[4])] : null,
    });
  }
  return nodes;
}

const center = (n) => [Math.round((n.bounds[0] + n.bounds[2]) / 2), Math.round((n.bounds[1] + n.bounds[3]) / 2)];

/** 按 content-desc 找节点并点击。值里的空格不需转义(本工具灌的三值都不含空格)。 */
async function tapDesc(desc, { required = true } = {}) {
  const node = dumpNodes().find((n) => n.desc === desc && n.bounds);
  if (!node) {
    if (required) fail(`找不到 content-desc="${desc}"`, '无障碍标签回归?或当前不在预期页面');
    return false;
  }
  adb('shell', 'input', 'tap', ...center(node).map(String));
  await sleep(700);
  return true;
}

async function fillField(desc, value) {
  await tapDesc(desc);
  // 光标移到末尾后全清:字段里若已有旧值(未 --clear-first),逐字删除最稳。
  adb('shell', 'input', 'keyevent', 'KEYCODE_MOVE_END');
  const dels = 'KEYCODE_DEL '.repeat(120).trim();
  adb('shell', 'input', 'keyevent', ...dels.split(' '));
  adb('shell', 'input', 'text', value); // 由调用方保证无空格/特殊字符
  await sleep(300);
  ok(`已填 ${desc}`);
}

async function main() {
  const env = readEnv();
  const devices = adb('devices').out.split('\n').filter((l) => l.includes('\tdevice')).length;
  if (!devices) fail('没有已连接的设备', '先起模拟器或接真机(adb devices)');

  if (CLEAR_FIRST) {
    adb('shell', 'pm', 'clear', PKG);
    ok('已清空应用数据(字段初始为空)');
  }

  adb('shell', 'pm', 'grant', PKG, 'android.permission.POST_NOTIFICATIONS');
  adb('shell', 'am', 'force-stop', PKG);
  await sleep(800);
  adb('shell', 'am', 'start', '-n', ACTIVITY);
  await sleep(3000);
  ok('应用已启动');

  await tapDesc('打开菜单');
  await tapDesc('设置');

  await fillField('LLM 模型', env.model);
  await fillField('LLM Base URL', env.baseUrl);
  await fillField('LLM API Key', env.apiKey);

  // 收键盘:三个字段填完后软键盘会盖住保存按钮 —— uiautomator 给的坐标不变,
  // 于是 `input tap` 落在键盘上,「保存」根本没被点到。2026-11-29 实测踩到:
  // 旧脚本在这种情况下仍然打印 ✓(它的断言只在「出现失败文案」时才报错)。
  adb('shell', 'input', 'keyevent', '4');
  await sleep(800);

  // 保存 = 落盘 + 可达性探测。按钮标签见 app/screens/SettingsPanel.tsx。
  await tapDesc('保存 LLM 配置');

  // 探测是真实计费调用(实测 2–15s)。等「有结论」,不再靠固定 6s 偷懒。
  let texts = '';
  let settled = false;
  for (let i = 0; i < 30; i++) {
    await sleep(1000);
    texts = dumpNodes().map((n) => n.text ?? '').join('\n');
    if (/LLM 可达|LLM 不可达/.test(texts)) {
      settled = true;
      break;
    }
  }

  // 断言必须「看见了结论」才算过。只检查「没有失败文案」会把
  // 「探测压根没跑」也变成绿灯 —— 旧版本正是如此。
  if (!settled) {
    const checking = /检测中|正在检测/.test(texts);
    fail(
      checking ? '可达性检测超时:30s 内没有结论' : '没有看到可达性结论(保存可能没被点到)',
      '看设备屏幕:停在「检测中…」= 请求未返回;连结论行都没有 = 按钮没被点到',
    );
  }
  if (/LLM 不可达/.test(texts)) {
    const line = texts.split('\n').find((l) => /LLM 不可达/.test(l)) ?? '';
    fail('可达性检测未通过', line.trim() || '看设备屏幕上的提示');
  }
  const reached = texts.split('\n').find((l) => /LLM 可达/.test(l)) ?? '';
  ok(`已保存,可达性检测通过 —— ${reached.trim()}`);

  const persisted = adb('shell', 'run-as', PKG, 'ls', '/data/data/' + PKG + '/files').out;
  if (/soa-settings\.json/.test(persisted)) ok('设置文件已落盘');
  else console.log('（说明:release 包不可 run-as,设置文件存在性无法直接确认 —— 以可达性检测通过为准）');
}

await main();
