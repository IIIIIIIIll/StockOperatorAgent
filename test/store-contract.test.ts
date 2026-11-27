// StoreLike 持久化诊断面契约(§9.1,2026-11-26)。
//
// 背景:ready/flush/getLastPersistError/getLastLoadError 曾是**可选**成员,唯一
// 可观察效果就是让某个后端默默不实现 —— DesktopStore 因此把桌面端的保存失败
// 永久藏了起来(写穿失败无人上报,lastDataUpdate 已推进 → freshness 门跳过重采
// → 重启后数据没了)。升为必选后,漏实现一个 = 编译错误。
//
// 为什么还要这个运行时测试:
//   1. 根 tsconfig 的 include 只覆盖 src/test/tools,**app/** 走自己的
//      app/tsconfig.json**;本文件 import DesktopStore 会把该文件拉进根 tsc 的
//      依赖图,让「漏实现就编译失败」这条性质真的覆盖到 app/ 侧。
//   2. 断言落在原型上:不需要构造实例(FileStore/IdbStore 构造要 fs/IDB 假件)。
import { describe, expect, it } from 'vitest';
import { Store } from '../src/store.ts';
import { InMemoryStore } from '../src/store-memory.ts';
import { IdbStore } from '../src/store-idb.ts';
import { FileStore } from '../src/store-file.ts';
import { DesktopStore } from '../app/lib/desktopBridge.ts';

const DIAGNOSTICS = ['ready', 'flush', 'getLastPersistError', 'getLastLoadError'] as const;

const IMPLS: Array<[string, { prototype: object }]> = [
  ['Store(sqlite)', Store],
  ['InMemoryStore', InMemoryStore],
  ['IdbStore', IdbStore],
  ['FileStore', FileStore],
  ['DesktopStore', DesktopStore],
];

describe('StoreLike 持久化诊断面(四个必选成员)', () => {
  for (const [name, cls] of IMPLS) {
    it(`${name}:四个成员都是实现体,不是继承来的空壳`, () => {
      for (const member of DIAGNOSTICS) {
        const desc = Object.getOwnPropertyDescriptor(cls.prototype, member);
        expect(desc, `${name}.${member} 未实现`).toBeDefined();
        expect(typeof desc?.value).toBe('function');
      }
    });
  }

  it('同步后端(Store / InMemoryStore)的诊断 getter 恒 null,ready/flush 立即 resolve', async () => {
    for (const store of [new InMemoryStore(), new Store()]) {
      // 平凡实现:null = 无失败记录(它们没有失败通道,不伪造检测)
      expect(store.getLastPersistError()).toBeNull();
      expect(store.getLastLoadError()).toBeNull();
      await expect(store.ready()).resolves.toBeUndefined();
      await expect(store.flush()).resolves.toBeUndefined();
    }
  });
});
