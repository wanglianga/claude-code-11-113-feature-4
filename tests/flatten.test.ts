import { describe, expect, it } from 'vitest';
import { flattenCircuit } from '../src/engine/flatten';
import { evaluateGraph } from '../src/engine/evaluate';
import { halfAdderModule } from '../src/model/moduleSamples';
import type { HierGraph, ModuleDefinition, ModuleInstance } from '../src/model/types';

function instance(partial: Partial<ModuleInstance> & Pick<ModuleInstance, 'id' | 'moduleId' | 'moduleVersion'>): ModuleInstance {
  return {
    kind: 'module',
    name: partial.id,
    x: 300,
    y: 100,
    switchValues: {},
    ...partial,
  };
}

describe('展平恒等性', () => {
  it('无模块电路展平后器件 id/顺序与接线 id 完全不变', () => {
    const hier: HierGraph = {
      devices: [
        { id: 's', kind: 'switch', name: '开关', x: 0, y: 0, value: 1 },
        { id: 'n', kind: 'not', name: '非门', x: 10, y: 10, value: 0 },
        { id: 'p', kind: 'probe', name: '探针', x: 20, y: 20, value: 0 },
      ],
      wires: [{ id: 'w-5', from: { deviceId: 's', portId: 'q' }, to: { deviceId: 'n', portId: 'a' } }],
    };
    const result = flattenCircuit(hier, []);
    expect(result.evaluable).toBe(true);
    expect(result.graph.devices.map((d) => d.id)).toEqual(['s', 'n', 'p']);
    expect(result.graph.wires.map((w) => w.id)).toEqual(['w-5']);
    expect(result.graph.wires[0]).toEqual({
      id: 'w-5',
      from: { deviceId: 's', portId: 'q' },
      to: { deviceId: 'n', portId: 'a' },
    });
  });

  it('重复展平得到完全相同的 id 与顺序（确定性）', () => {
    const modules = [halfAdderModule()];
    const hier: HierGraph = {
      devices: [
        { id: 'sw1', kind: 'switch', name: '开关1', x: 0, y: 0, value: 1 },
        instance({ id: 'ha1', moduleId: 'mod-half-adder', moduleVersion: 1 }),
      ],
      wires: [{ id: 'top-w', from: { deviceId: 'sw1', portId: 'q' }, to: { deviceId: 'ha1', portId: 'p0' } }],
    };
    const a = flattenCircuit(hier, modules);
    const b = flattenCircuit(hier, modules);
    expect(a.graph.devices.map((d) => d.id)).toEqual(b.graph.devices.map((d) => d.id));
    expect(a.graph.wires.map((w) => w.id)).toEqual(b.graph.wires.map((w) => w.id));
  });
});

describe('双实例独立（半加器）', () => {
  function build(): { hier: HierGraph; modules: ModuleDefinition[] } {
    const modules = [halfAdderModule()];
    const hier: HierGraph = {
      devices: [
        { id: 'sw-a1', kind: 'switch', name: 'A1', x: 0, y: 0, value: 1 },
        { id: 'sw-b1', kind: 'switch', name: 'B1', x: 0, y: 60, value: 0 },
        { id: 'sw-a2', kind: 'switch', name: 'A2', x: 0, y: 200, value: 1 },
        { id: 'sw-b2', kind: 'switch', name: 'B2', x: 0, y: 260, value: 1 },
        instance({ id: 'ha1', name: '半加器一', moduleId: 'mod-half-adder', moduleVersion: 1 }),
        instance({ id: 'ha2', name: '半加器二', moduleId: 'mod-half-adder', moduleVersion: 1 }),
        { id: 'probe-out1', kind: 'probe', name: '外探针1', x: 700, y: 120, value: 0 },
        { id: 'probe-out2', kind: 'probe', name: '外探针2', x: 700, y: 320, value: 0 },
      ],
      wires: [
        { id: 't1', from: { deviceId: 'sw-a1', portId: 'q' }, to: { deviceId: 'ha1', portId: 'p0' } },
        { id: 't2', from: { deviceId: 'sw-b1', portId: 'q' }, to: { deviceId: 'ha1', portId: 'p1' } },
        { id: 't3', from: { deviceId: 'sw-a2', portId: 'q' }, to: { deviceId: 'ha2', portId: 'p0' } },
        { id: 't4', from: { deviceId: 'sw-b2', portId: 'q' }, to: { deviceId: 'ha2', portId: 'p1' } },
        { id: 't5', from: { deviceId: 'ha1', portId: 'p2' }, to: { deviceId: 'probe-out1', portId: 'a' } },
        { id: 't6', from: { deviceId: 'ha2', portId: 'p2' }, to: { deviceId: 'probe-out2', portId: 'a' } },
      ],
    };
    return { hier, modules };
  }

  it('两份实例的内部器件路径前缀不同、互不共享 id', () => {
    const { hier, modules } = build();
    const { graph } = flattenCircuit(hier, modules);
    expect(graph.devices.some((d) => d.id === 'ha1/and-ha')).toBe(true);
    expect(graph.devices.some((d) => d.id === 'ha2/and-ha')).toBe(true);
    expect(new Set(graph.devices.map((d) => d.id)).size).toBe(graph.devices.length);
  });

  it('接不同开关时两实例的和/进位与内部探针各自独立', () => {
    const { hier, modules } = build();
    const { graph } = flattenCircuit(hier, modules);
    const values = evaluateGraph(graph);
    // ha1: 1+0 → SUM=1, CARRY=0；ha2: 1+1 → SUM=0, CARRY=1
    expect(values['ha1/probe-sum'].display).toBe(1);
    expect(values['ha1/probe-carry'].display).toBe(0);
    expect(values['ha2/probe-sum'].display).toBe(0);
    expect(values['ha2/probe-carry'].display).toBe(1);
    expect(values['probe-out1'].display).toBe(1);
    expect(values['probe-out2'].display).toBe(0);
  });

  it('实例私有 switchValues 盖到各自的内部开关，互不影响', () => {
    const mod: ModuleDefinition = {
      id: 'mod-inv',
      name: '内置开关反相',
      version: 1,
      createdAt: 0,
      body: {
        devices: [
          { id: 's', kind: 'switch', name: '内开关', x: 0, y: 0, value: 0 },
          { id: 'n', kind: 'not', name: '非门', x: 10, y: 10, value: 0 },
          { id: 'pp', kind: 'probe', name: '内探针', x: 20, y: 20, value: 0 },
        ],
        wires: [
          { id: 'i1', from: { deviceId: 's', portId: 'q' }, to: { deviceId: 'n', portId: 'a' } },
          { id: 'i2', from: { deviceId: 'n', portId: 'q' }, to: { deviceId: 'pp', portId: 'a' } },
        ],
      },
      ports: [
        { index: 0, label: 'Q', direction: 'out', bind: { deviceId: 'n', portId: 'q' } },
      ],
    };
    const hier: HierGraph = {
      devices: [
        instance({ id: 'k1', moduleId: 'mod-inv', moduleVersion: 1, switchValues: { s: 1 } }),
        instance({ id: 'k2', moduleId: 'mod-inv', moduleVersion: 1, switchValues: { s: 0 } }),
      ],
      wires: [],
    };
    const { graph } = flattenCircuit(hier, [mod]);
    const values = evaluateGraph(graph);
    // 开关 1 → 非门 0；开关 0 → 非门 1
    expect(values['k1/pp'].display).toBe(0);
    expect(values['k2/pp'].display).toBe(1);
    expect(graph.devices.find((d) => d.id === 'k1/s')?.value).toBe(1);
    expect(graph.devices.find((d) => d.id === 'k2/s')?.value).toBe(0);
  });
});

describe('嵌套与递归', () => {
  it('嵌套实例的 bind 链被逐层解析到基础器件', () => {
    const inner: ModuleDefinition = {
      id: 'mod-inner',
      name: '内层反相',
      version: 1,
      createdAt: 0,
      body: {
        devices: [{ id: 'n', kind: 'not', name: '内非门', x: 0, y: 0, value: 0 }],
        wires: [],
      },
      ports: [
        { index: 0, label: 'A', direction: 'in', bind: { deviceId: 'n', portId: 'a' } },
        { index: 1, label: 'Q', direction: 'out', bind: { deviceId: 'n', portId: 'q' } },
      ],
    };
    const outer: ModuleDefinition = {
      id: 'mod-outer',
      name: '外层',
      version: 1,
      createdAt: 0,
      body: {
        devices: [instance({ id: 'in1', name: '内层实例', moduleId: 'mod-inner', moduleVersion: 1 })],
        wires: [],
      },
      ports: [
        { index: 0, label: 'A', direction: 'in', bind: { deviceId: 'in1', portId: 'p0' } },
        { index: 1, label: 'Q', direction: 'out', bind: { deviceId: 'in1', portId: 'p1' } },
      ],
    };
    const hier: HierGraph = {
      devices: [
        { id: 'sw', kind: 'switch', name: '开关', x: 0, y: 0, value: 1 },
        instance({ id: 'o1', moduleId: 'mod-outer', moduleVersion: 1 }),
        { id: 'pp', kind: 'probe', name: '探针', x: 500, y: 0, value: 0 },
      ],
      wires: [
        { id: 'c1', from: { deviceId: 'sw', portId: 'q' }, to: { deviceId: 'o1', portId: 'p0' } },
        { id: 'c2', from: { deviceId: 'o1', portId: 'p1' }, to: { deviceId: 'pp', portId: 'a' } },
      ],
    };
    const result = flattenCircuit(hier, [inner, outer]);
    expect(result.evaluable).toBe(true);
    expect(result.graph.devices.map((d) => d.id)).toContain('o1/in1/n');
    const flatWire = result.graph.wires.find((w) => w.to.deviceId === 'o1/in1/n');
    expect(flatWire?.from).toEqual({ deviceId: 'sw', portId: 'q' });
    const values = evaluateGraph(result.graph);
    expect(values['pp'].display).toBe(0); // 1 → NOT → 0
  });

  it('直接/间接递归被标记为冲突且不可求值', () => {
    const modA: ModuleDefinition = {
      id: 'mod-a', name: 'A', version: 1, createdAt: 0,
      body: { devices: [instance({ id: 'b-in-a', moduleId: 'mod-b', moduleVersion: 1 })], wires: [] },
      ports: [],
    };
    const modB: ModuleDefinition = {
      id: 'mod-b', name: 'B', version: 1, createdAt: 0,
      body: { devices: [instance({ id: 'a-in-b', moduleId: 'mod-a', moduleVersion: 1 })], wires: [] },
      ports: [],
    };
    const hier: HierGraph = {
      devices: [instance({ id: 'top', moduleId: 'mod-a', moduleVersion: 1 })],
      wires: [],
    };
    const result = flattenCircuit(hier, [modA, modB]);
    expect(result.evaluable).toBe(false);
    expect(result.conflicts.some((c) => c.code === 'module-recursion')).toBe(true);
  });

  it('引用缺失定义的实例标 unresolved，绝不静默取最新版', () => {
    const hier: HierGraph = {
      devices: [instance({ id: 'ghost-inst', moduleId: 'mod-missing', moduleVersion: 3 })],
      wires: [],
    };
    const result = flattenCircuit(hier, []);
    expect(result.evaluable).toBe(false);
    expect(result.conflicts.some((c) => c.code === 'module-unresolved')).toBe(true);
    expect(result.graph.devices).toHaveLength(0);
  });
});

describe('悬空冲突保留', () => {
  it('指向已删除端口的接线保留为冲突、不发 flat 接线、不重接', () => {
    const hier: HierGraph = {
      devices: [
        { id: 's', kind: 'switch', name: '开关', x: 0, y: 0, value: 1 },
        { id: 'g', kind: 'and', name: '与门', x: 10, y: 10, value: 0 },
      ],
      wires: [
        { id: 'dangling', from: { deviceId: 's', portId: 'q' }, to: { deviceId: 'g', portId: 'zz' } },
      ],
    };
    const result = flattenCircuit(hier, []);
    expect(result.conflicts.some((c) => c.wireId === 'dangling' && c.code === 'dangling-port')).toBe(true);
    expect(result.graph.wires).toHaveLength(0);
  });
});
