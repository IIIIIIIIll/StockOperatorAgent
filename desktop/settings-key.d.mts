// 供 vitest(test/desktop-settings-key.test.ts)类型引用;运行时由 Node 直接加载 .mjs。
export declare const SETTINGS_KEY_FILE: string;

export type SettingsKeyReason = 'ok' | 'unavailable' | 'read-failed' | 'write-failed';

export declare function classifySettingsKeyReadError(err: unknown): 'missing' | 'unreadable';

export interface SettingsKeyDeps {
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
  log?: { log(message?: string): void; error(message?: string): void };
}

export declare function loadOrCreateSettingsKey(
  deps: SettingsKeyDeps,
): Promise<{ key: string | null; reason: SettingsKeyReason }>;
