// R5-01 / R5-09：桌面设置加密 key 的加载/重建与 child 明文回退备份护栏。
// loadOrCreateSettingsKey 抽成无 Electron 依赖的纯模块 → 注入 fake safeStorage
// 直接测 ENOENT 重建 vs 读取/解密失败保留原文件；child.mjs 的加密信封识别
// 用源码契约钉住（child 依赖 argv + Electron IPC，无法直接 import）。
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  SETTINGS_KEY_FILE,
  classifySettingsKeyReadError,
  loadOrCreateSettingsKey,
} from '../desktop/settings-key.mjs';
import { isSettingsEnvelope } from '../src/store-node.ts';

interface Deps {
  safeStorage: {
    isAsyncEncryptionAvailable(): Promise<boolean>;
    getSelectedStorageBackend(): string;
    encryptStringAsync(text: string): Promise<Buffer>;
    decryptStringAsync(blob: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }>;
  };
  userDataDir: string;
  platform?: string;
  readFileSync?: (path: string) => Buffer;
  writeFileSync?: (path: string, data: Buffer, opts?: { mode?: number }) => void;
  randomBytes?: (n: number) => Buffer;
  log?: { log(): void; error(): void };
}

function fakeSafeStorage(overrides: Partial<Deps['safeStorage']> = {}): Deps['safeStorage'] {
  return {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptStringAsync: async (text: string) => Buffer.from(`enc:${text}`),
    decryptStringAsync: async (blob: Buffer) => {
      const text = blob.toString('utf8');
      if (!text.startsWith('enc:')) throw new Error('decrypt failed');
      return { result: text.slice(4), shouldReEncrypt: false };
    },
    ...overrides,
  };
}

function baseDeps(overrides: Partial<Deps> = {}): Deps {
  return {
    safeStorage: fakeSafeStorage(),
    userDataDir: '/tmp/soa-settings-key-test',
    platform: 'darwin',
    log: { log() {}, error() {} },
    ...overrides,
  };
}

describe('desktop settings key load/create (R5-01/R5-09)', () => {
  it('classifySettingsKeyReadError：仅 ENOENT 可重建，其余（含解密失败无 code）不可读', () => {
    expect(classifySettingsKeyReadError(Object.assign(new Error('missing'), { code: 'ENOENT' }))).toBe('missing');
    expect(classifySettingsKeyReadError(Object.assign(new Error('denied'), { code: 'EACCES' }))).toBe('unreadable');
    expect(classifySettingsKeyReadError(new Error('GCM tag mismatch'))).toBe('unreadable');
  });

  it('无安全存储 → unavailable，不读不写', async () => {
    let wrote = false;
    const out = await loadOrCreateSettingsKey(
      baseDeps({
        safeStorage: fakeSafeStorage({ isAsyncEncryptionAvailable: async () => false }),
        writeFileSync: () => {
          wrote = true;
        },
      }),
    );
    expect(out).toEqual({ key: null, reason: 'unavailable' });
    expect(wrote).toBe(false);
  });

  it('key 文件 ENOENT → 生成新 key 并落盘', async () => {
    const writes: Array<{ path: string; data: Buffer }> = [];
    const out = await loadOrCreateSettingsKey(
      baseDeps({
        readFileSync: () => {
          throw Object.assign(new Error('missing'), { code: 'ENOENT' });
        },
        writeFileSync: (path, data) => {
          writes.push({ path, data });
        },
        randomBytes: (n) => Buffer.alloc(n, 7),
      }),
    );
    expect(out).toEqual({ key: Buffer.alloc(32, 7).toString('base64'), reason: 'ok' });
    expect(writes).toHaveLength(1);
    expect(writes[0].path).toContain(SETTINGS_KEY_FILE);
    expect(writes[0].data.toString('utf8')).toBe(`enc:${out.key}`);
  });

  it('key 文件读取失败（EACCES）→ read-failed，保留原文件不重建', async () => {
    let wrote = false;
    const out = await loadOrCreateSettingsKey(
      baseDeps({
        readFileSync: () => {
          throw Object.assign(new Error('denied'), { code: 'EACCES' });
        },
        writeFileSync: () => {
          wrote = true;
        },
      }),
    );
    expect(out).toEqual({ key: null, reason: 'read-failed' });
    expect(wrote).toBe(false);
  });

  it('key 解密失败 → read-failed，不覆盖旧 key', async () => {
    let wrote = false;
    const out = await loadOrCreateSettingsKey(
      baseDeps({
        readFileSync: () => Buffer.from('corrupted-ciphertext'),
        writeFileSync: () => {
          wrote = true;
        },
      }),
    );
    expect(out).toEqual({ key: null, reason: 'read-failed' });
    expect(wrote).toBe(false);
  });

  it('child.mjs：明文回退读到加密信封时先备份（R5-01 回归护栏）', () => {
    const child = readFileSync('desktop/child.mjs', 'utf8');
    expect(child).toMatch(/!settingsEncrypted && isSettingsEnvelope\(raw\)/);
    expect(child).toMatch(/backupUnreadableSettings\(/);
    const main = readFileSync('desktop/main.mjs', 'utf8');
    expect(main).toMatch(/reason:\s*settingsKeyReason/);
  });

  it('打包配置与发布烟测都包含 settings-key.mjs（防再次漏打包）', () => {
    const builder = readFileSync('desktop/electron-builder.yml', 'utf8');
    expect(builder).toMatch(/^\s*-\s*settings-key\.mjs\s*$/m);
    const workflow = readFileSync('.github/workflows/release.yml', 'utf8');
    expect(workflow).toContain('app/settings-key.mjs');
  });

  it('isSettingsEnvelope 区分加密信封与明文 JSON', () => {
    expect(isSettingsEnvelope('{"soa_enc":"aes-256-gcm","v":1}')).toBe(true);
    expect(isSettingsEnvelope('  {"soa_enc": "aes-256-gcm"}')).toBe(true);
    expect(isSettingsEnvelope('{"llm":{"apiKey":"k"}}')).toBe(false);
  });
});
