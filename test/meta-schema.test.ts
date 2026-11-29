// meta 载荷信封(2026-11-28,§12.26)。
//
// 四个 JSON blob 从「裸存」改成 `{"v":1,"data":…}`。本文件钉三件事:
//   1. 写出的永远是信封,版本号来自 META_SCHEMA_VERSION(单源);
//   2. **旧版裸载荷继续可读**(存量不需要迁移脚本);
//   3. 版本高于本端 → 拒读,不猜 —— 这是信封存在的全部理由。
import { describe, expect, it } from 'vitest';
import { decodeMeta, encodeMeta, META_SCHEMA_VERSION, metaPayloadJson } from '../src/metaKeys.ts';

describe('encodeMeta', () => {
  it('值被包进 {v,data}', () => {
    expect(JSON.parse(encodeMeta({ a: 1 }))).toEqual({ v: META_SCHEMA_VERSION, data: { a: 1 } });
  });

  it('数组与 null 同样成信封', () => {
    expect(JSON.parse(encodeMeta([1, 2]))).toEqual({ v: META_SCHEMA_VERSION, data: [1, 2] });
    expect(JSON.parse(encodeMeta(null))).toEqual({ v: META_SCHEMA_VERSION, data: null });
  });
});

describe('decodeMeta', () => {
  it('信封 → data 的 JSON 文本', () => {
    const p = decodeMeta(encodeMeta({ industry: 'Banks' }));
    expect(p).toEqual({ kind: 'ok', json: '{"industry":"Banks"}', version: META_SCHEMA_VERSION });
  });

  it('旧版裸载荷 → legacy(原串透传)', () => {
    expect(decodeMeta('{"volume":"2026-08-21"}')).toEqual({
      kind: 'legacy',
      json: '{"volume":"2026-08-21"}',
    });
    expect(decodeMeta('[{"report_date":"20241231"}]')).toEqual({
      kind: 'legacy',
      json: '[{"report_date":"20241231"}]',
    });
  });

  it('版本高于本端 → future(拒读)', () => {
    expect(decodeMeta('{"v":99,"data":{}}')).toEqual({ kind: 'future', version: 99 });
    expect(metaPayloadJson('{"v":99,"data":{"industry":"Banks"}}')).toBeNull();
  });

  it('缺键/空串 → empty', () => {
    expect(decodeMeta(null)).toEqual({ kind: 'empty' });
    expect(decodeMeta(undefined)).toEqual({ kind: 'empty' });
    expect(decodeMeta('')).toEqual({ kind: 'empty' });
    expect(decodeMeta('   ')).toEqual({ kind: 'empty' });
  });

  it.each([
    ['坏 JSON', '{oops'],
    ['有 v 没 data', '{"v":1}'],
    ['v 非数字', '{"v":"1","data":{}}'],
  ])('坏信封(%s) → corrupt', (_label, raw) => {
    expect(decodeMeta(raw)).toEqual({ kind: 'corrupt' });
  });

  it('数组即使首元素像信封也不算信封(annual 本身就是数组)', () => {
    expect(decodeMeta('[{"v":1,"data":{}}]').kind).toBe('legacy');
  });
});

describe('metaPayloadJson', () => {
  it('有负载 → JSON 文本;其余 → null', () => {
    expect(metaPayloadJson(encodeMeta(1))).toBe('1');
    expect(metaPayloadJson('{"a":1}')).toBe('{"a":1}');
    expect(metaPayloadJson('{oops')).toBeNull();
    expect(metaPayloadJson(null)).toBeNull();
  });
});
