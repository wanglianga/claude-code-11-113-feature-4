import { describe, expect, it } from 'vitest';
import { sanitizeHierarchical } from '../src/engine/sanitize-hier';
import { migrateDocument } from '../src/model/document';
import { halfAdderModule } from '../src/model/moduleSamples';
import type { ModuleInstance } from '../src/model/types';

const instance = (partial: Partial<ModuleInstance> & Pick<ModuleInstance, 'id' | 'moduleId' | 'moduleVersion'>): ModuleInstance => ({
  kind: 'module',
  name: partial.id,
  x: 100,
  y: 100,
  switchValues: {},
  ...partial,
});

describe('文档迁移', () => {
  it('schema1 纯基础文档迁移为 schema2 且 modules 为空、器件原样', () => {
    const doc = migrateDocument({
      schema: 1,
      id: 'old',
      name: '老工程',
      devices: [{ id: 's', kind: 'switch', name: '开关', x: 0, y: 0, value: 1 }],
      wires: [],
    } as never);
    expect(doc.schema).toBe(2);
    expect(doc.modules).toEqual([]);
    expect(doc.devices).toHaveLength(1);
  });
});

describe('层级化载入校正', () => {
  it('缺定义的实例标 unresolved 且不猜测新版本', () => {
    const result = sanitizeHierarchical({
      devices: [instance({ id: 'g1', moduleId: 'mod-gone', moduleVersion: 2 })],
      wires: [],
      modules: [],
    });
    expect(result.evaluable).toBe(false);
    expect(result.hier.devices).toHaveLength(1); // 实例保留
    expect(result.conflicts.some((c) => c.code === 'module-unresolved')).toBe(true);
  });

  it('删口后的模块接线保留为悬空冲突，不删除也不重接', () => {
    const modules = [halfAdderModule()];
    const result = sanitizeHierarchical({
      devices: [
        { id: 's', kind: 'switch', name: '开关', x: 0, y: 0, value: 1 },
        instance({ id: 'ha1', moduleId: 'mod-half-adder', moduleVersion: 1 }),
      ],
      wires: [
        // p9 在半加器里不存在（只有 p0..p3）→ 悬空，必须保留
        { id: 'kept', from: { deviceId: 's', portId: 'q' }, to: { deviceId: 'ha1', portId: 'p9' } },
      ],
      modules,
    });
    const kept = result.hier.wires.find((wire) => wire.id === 'kept');
    expect(kept).toBeDefined();
    expect(kept?.hints?.to?.portId).toBe('p9');
    expect(result.conflicts.some((c) => c.wireId === 'kept' && c.code === 'dangling-port')).toBe(true);
  });

  it('基础器件的坏线仍走 legacy 自动移除，与模块冲突分开报告', () => {
    const result = sanitizeHierarchical({
      devices: [
        { id: 's', kind: 'switch', name: '开关', x: 0, y: 0, value: 1 },
        { id: 'g', kind: 'and', name: '与门', x: 10, y: 10, value: 0 },
      ],
      wires: [
        { id: 'bad', from: { deviceId: 's', portId: 'q' }, to: { deviceId: 'g', portId: 'zz' } },
      ],
      modules: [],
    });
    expect(result.hier.wires.some((wire) => wire.id === 'bad')).toBe(false);
    expect(result.repairs.length).toBeGreaterThan(0);
    expect(result.evaluable).toBe(true);
  });

  it('实例 switchValues 裁剪到当前定义内仍存在的开关', () => {
    const modules = [{
      ...halfAdderModule(),
      body: {
        devices: [
          { id: 'sw', kind: 'switch', name: '内开关', x: 0, y: 0, value: 0 },
          { id: 'n', kind: 'not', name: '非门', x: 10, y: 10, value: 0 },
        ],
        wires: [],
      },
    }];
    const result = sanitizeHierarchical({
      devices: [
        instance({
          id: 'k1',
          moduleId: 'mod-half-adder',
          moduleVersion: 1,
          switchValues: { sw: 1, ghost: 1 } as never,
        }),
      ],
      wires: [],
      modules,
    });
    const kept = result.hier.devices.find((device) => device.id === 'k1') as ModuleInstance;
    expect(kept.switchValues.sw).toBe(1);
    expect(kept.switchValues.ghost).toBeUndefined();
  });

  it('含非法分隔符的器件 id 被重映射且引用同步更新', () => {
    const result = sanitizeHierarchical({
      devices: [
        { id: 'a/b', kind: 'switch', name: '开关', x: 0, y: 0, value: 1 },
        { id: 'n', kind: 'not', name: '非门', x: 10, y: 10, value: 0 },
      ],
      wires: [{ id: 'w', from: { deviceId: 'a/b', portId: 'q' }, to: { deviceId: 'n', portId: 'a' } }],
      modules: [],
    });
    expect(result.hier.devices.every((device) => !device.id.includes('/'))).toBe(true);
    expect(result.hier.wires[0].from.deviceId).not.toBe('a/b');
  });
});
