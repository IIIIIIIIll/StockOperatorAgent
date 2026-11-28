// settings.ts 的**提交语义**(2026-11-28,FR11×DP9)：
// 「什么时候算可以落盘、落盘失败算不算保存成功、数字上限夹到哪」原先散在
// app/screens/SettingsPanel.tsx 里，只能靠跑 Expo 才能验。搬到 settings.ts 之后
// 是纯函数 + 一次存储写，可在 Node 里直接测 —— 这个文件就是那层证明。
//
// 环境:必须在 import settings.ts **之前**装好 window/document/localStorage ——
// settingsStore 的单例在模块加载期按 isWebEnv() 探针分发。
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mem = new Map<string, string>();
let failWrite = false;
let writes = 0;

vi.stubGlobal('window', {});
vi.stubGlobal('document', {});
vi.stubGlobal('localStorage', {
  getItem: (k: string): string | null => mem.get(k) ?? null,
  setItem: (k: string, v: string): void => {
    writes += 1;
    if (failWrite) throw new Error('QuotaExceededError');
    mem.set(k, v);
  },
  removeItem: (k: string): void => {
    mem.delete(k);
  },
});

const { clampWebSearchCalls, commitSettings, defaultSettings } = await import('../app/lib/settings.ts');

const complete = () => {
  const s = defaultSettings();
  return {
    ...s,
    keys: {
      ...s.keys,
      llmApiKey: 'sk-test-key-1234',
      llmModel: 'gpt-4o-mini',
      llmBaseUrl: 'https://api.example.com/v1',
    },
  };
};

beforeEach(() => {
  mem.clear();
  failWrite = false;
  writes = 0;
});

describe('clampWebSearchCalls(FR11×DP9:夹值边界归域层)', () => {
  it('下界 0 → 1,上界 54 → 20', () => {
    expect(clampWebSearchCalls(0)).toBe(1);
    expect(clampWebSearchCalls(-3)).toBe(1);
    expect(clampWebSearchCalls(54)).toBe(20);
    expect(clampWebSearchCalls(21)).toBe(20);
  });

  it('小数向下取整,合法值原样', () => {
    expect(clampWebSearchCalls(5.7)).toBe(5);
    expect(clampWebSearchCalls(5)).toBe(5);
    expect(clampWebSearchCalls(1)).toBe(1);
  });

  it('非有限数 → null(调用方据此放弃这次输入,而不是写个 NaN 进盘)', () => {
    expect(clampWebSearchCalls(Number.NaN)).toBeNull();
    expect(clampWebSearchCalls(Number.POSITIVE_INFINITY)).toBeNull();
    expect(clampWebSearchCalls(Number.NEGATIVE_INFINITY)).toBeNull();
  });
});

describe('commitSettings(FR11×DP9:提交语义归域层)', () => {
  it('缺 key → incomplete-keys,且一个字节都不写盘', () => {
    const out = commitSettings(defaultSettings());
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error('unreachable');
    expect(out.reason).toBe('incomplete-keys');
    expect(out.message).toContain('未保存');
    expect(writes).toBe(0);
    expect(mem.size).toBe(0);
  });

  it('Base URL scheme 不合法 → invalid-base-url,且不写盘', () => {
    const s = complete();
    s.keys.llmBaseUrl = 'ftp://api.example.com/v1';
    const out = commitSettings(s);
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error('unreachable');
    expect(out.reason).toBe('invalid-base-url');
    expect(writes).toBe(0);
    expect(mem.size).toBe(0);
  });

  it('三键齐全 + scheme 合法 → ok,且真的落盘', () => {
    const s = complete();
    expect(commitSettings(s)).toEqual({ ok: true });
    const raw = mem.get('soa:settings');
    expect(raw).toBeTruthy();
    expect(JSON.parse(raw as string).keys.llmModel).toBe('gpt-4o-mini');
  });

  it('存储写失败 → write-failed(而不是悄悄当成功)', () => {
    failWrite = true;
    const out = commitSettings(complete());
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error('unreachable');
    expect(out.reason).toBe('write-failed');
    expect(out.message).toContain('重启后会丢失');
    expect(writes).toBe(1); // 尝试过,但没成功
    expect(mem.size).toBe(0);
  });
});
