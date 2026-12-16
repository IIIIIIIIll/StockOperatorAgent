// 进程环境读取单点 —— 自 log.ts 提升(2026-08-16 config-injection)
// 全端共用:web 无 process(守卫返回 undefined)、RN 为 Metro polyfill、Node 原生。
// 纪律(architecture 契约 6):src 下 process.env 访问一律经本文件;EXPO_PUBLIC_*
// 直接成员访问均豁免（凡 process.env.EXPO_PUBLIC_* 的直接成员访问，无人工白名单；
// 见 .trellis/spec/ts/env-switches.md）。babel-preset-expo 仅静态内联直接成员
// 访问；envValue('EXPO_PUBLIC_…') 动态查表逃逸内联，release 运行时恒空，禁止。
export function envValue(name: string): string | undefined {
  if (typeof process === 'undefined') return undefined;
  return process.env[name];
}
