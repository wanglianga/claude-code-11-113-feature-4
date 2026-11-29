import { describe, expect, it } from 'vitest';
import { benchReducer, initialState, isOutdated } from '../src/state/bench';
import { evaluateFull } from '../src/engine/evaluate';
import { flattenCircuit } from '../src/engine/flatten';
import {
  commitModuleDefinition,
  encapsulateSelection,
  migrateInstance,
  analyzeInstanceImpact,
  ModuleOpError,
} from '../src/engine/moduleOps';
import { halfAdderModule } from '../src/model/moduleSamples';
import type { HierGraph, ModuleDefinition, ModuleInstance, ModulePort } from '../src/model/types';

function boot(hier: HierGraph, modules: ModuleDefinition[]) {
  const flat = flattenCircuit(hier, modules);
  const full = evaluateFull(flat.graph, {}, '初始化');
  return initialState(hier, modules, full.values, full.run);
}

const inst = (partial: Partial<ModuleInstance> & Pick<ModuleInstance, 'id' | 'moduleId' | 'moduleVersion'>): ModuleInstance => ({
  kind: 'module',
  name: partial.id,
  x: 300,
  y: 100,
  switchValues: {},
  ...partial,
});

function twoInstanceGraph(): { hier: HierGraph; modules: ModuleDefinition[] } {
  return {
    modules: [halfAdderModule()],
    hier: {
      devices: [
        { id: 'a1', kind: 'switch', name: 'A1', x: 0, y: 0, value: 1 },
        { id: 'b1', kind: 'switch', name: 'B1', x: 0, y: 60, value: 0 },
        { id: 'a2', kind: 'switch', name: 'A2', x: 0, y: 200, value: 1 },
        { id: 'b2', kind: 'switch', name: 'B2', x: 0, y: 260, value: 1 },
        inst({ id: 'ha1', name: '半加器一', moduleId: 'mod-half-adder', moduleVersion: 1 }),
        inst({ id: 'ha2', name: '半加器二', moduleId: 'mod-half-adder', moduleVersion: 1 }),
        { id: 'p1', kind: 'probe', name: '外探针1', x: 700, y: 120, value: 0 },
        { id: 'p2', kind: 'probe', name: '外探针2', x: 700, y: 320, value: 0 },
      ],
      wires: [
        { id: 't1', from: { deviceId: 'a1', portId: 'q' }, to: { deviceId: 'ha1', portId: 'p0' } },
        { id: 't2', from: { deviceId: 'b1', portId: 'q' }, to: { deviceId: 'ha1', portId: 'p1' } },
        { id: 't3', from: { deviceId: 'a2', portId: 'q' }, to: { deviceId: 'ha2', portId: 'p0' } },
        { id: 't4', from: { deviceId: 'b2', portId: 'q' }, to: { deviceId: 'ha2', portId: 'p1' } },
        { id: 't5', from: { deviceId: 'ha1', portId: 'p2' }, to: { deviceId: 'p1', portId: 'a' } },
        { id: 't6', from: { deviceId: 'ha2', portId: 'p2' }, to: { deviceId: 'p2', portId: 'a' } },
      ],
    },
  };
}

describe('双实例在 reducer 层独立', () => {
  it('两份实例输出与内部探针各自独立', () => {
    const { hier, modules } = twoInstanceGraph();
    const state = boot(hier, modules);
    expect(state.values['ha1/probe-sum'].display).toBe(1);
    expect(state.values['ha2/probe-sum'].display).toBe(0);
    expect(state.values['p1'].display).toBe(1);
    expect(state.values['p2'].display).toBe(0);
  });

  it('下钻拨实例内开关只改该实例的 switchValues 与子树值', () => {
    const mod: ModuleDefinition = {
      id: 'm', name: '内开关', version: 1, createdAt: 0,
      body: {
        devices: [
          { id: 's', kind: 'switch', name: '内开关', x: 0, y: 0, value: 0 },
          { id: 'n', kind: 'not', name: '非门', x: 10, y: 10, value: 0 },
        ],
        wires: [{ id: 'w', from: { deviceId: 's', portId: 'q' }, to: { deviceId: 'n', portId: 'a' } }],
      },
      ports: [{ index: 0, label: 'Q', direction: 'out', bind: { deviceId: 'n', portId: 'q' } }],
    };
    const hier: HierGraph = { devices: [inst({ id: 'k1', moduleId: 'm', moduleVersion: 1 }), inst({ id: 'k2', moduleId: 'm', moduleVersion: 1 })], wires: [] };
    let state = boot(hier, [mod]);
    expect(state.values['k1/n'].output).toBe(1); // 默认开关 0 → 非门 1
    state = benchReducer(state, { type: 'toggle-internal-switch', instanceId: 'k1', localId: 's' });
    const k1 = state.hier.devices.find((d) => d.id === 'k1') as ModuleInstance;
    expect(k1.switchValues.s).toBe(1);
    expect(state.values['k1/n'].output).toBe(0);
    expect(state.values['k2/n'].output).toBe(1); // 另一实例不受影响
  });

  it('增量模式下拨外部开关能穿过实例边界传播到内部与外探针', () => {
    const { hier, modules } = twoInstanceGraph();
    let state = boot(hier, modules); // 默认增量模式
    expect(state.mode).toBe('incremental');
    // ha1 当前 A1=1,B1=0 → SUM=1；把 B1 拨成 1 → 1+1 → SUM=0
    state = benchReducer(state, { type: 'toggle-switch', deviceId: 'b1' });
    expect(state.run.mode).toBe('incremental');
    // 种子 b1 的下游应穿过 ha1 到达内部求和与门、和探针与外探针
    expect(state.run.visited).toContain('ha1/and-xor');
    expect(state.values['ha1/probe-sum'].display).toBe(0);
    expect(state.values['p1'].display).toBe(0);
    // 另一实例不受影响
    expect(state.values['ha2/probe-sum'].display).toBe(0);
  });
});

describe('版本治理', () => {
  it('提交新版本后实例派生为 outdated，撤销定义提交后自动回正', () => {
    const { hier, modules } = twoInstanceGraph();
    let state = boot(hier, modules);
    const v1 = halfAdderModule();
    const committed = commitModuleDefinition(modules, {
      id: v1.id,
      name: v1.name,
      body: v1.body,
      ports: v1.ports,
    });
    expect(committed.version).toBe(2);
    state = benchReducer(state, {
      type: 'apply-structure',
      hier: state.hier,
      modules: committed.modules,
      reason: '模块定义已更新',
      label: '提交半加器 v2',
    });
    const ha1 = state.hier.devices.find((d) => d.id === 'ha1') as ModuleInstance;
    expect(isOutdated(state, ha1)).toBe(true);
    // 求值仍钉在 v1，未静默采用 v2
    expect(ha1.moduleVersion).toBe(1);
    // 撤销定义提交
    state = benchReducer(state, { type: 'undo' });
    const ha1After = state.hier.devices.find((d) => d.id === 'ha1') as ModuleInstance;
    expect(isOutdated(state, ha1After)).toBe(false);
  });

  it('端口改名（同 index）迁移后外线不掉线', () => {
    const v1 = halfAdderModule();
    const renamedPorts: ModulePort[] = v1.ports.map((port) =>
      port.index === 0 ? { ...port, label: '输入甲' } : port,
    );
    const committed = commitModuleDefinition([v1], { id: v1.id, name: v1.name, body: v1.body, ports: renamedPorts });
    const { hier } = twoInstanceGraph();
    const migration = migrateInstance(hier, committed.modules, 'ha1', 2);
    const t1 = migration.graph.wires.find((w) => w.id === 't1');
    expect(t1?.to).toEqual({ deviceId: 'ha1', portId: 'p0' });
    expect(migration.danglingWireIds).toHaveLength(0);
  });

  it('删口后迁移：受影响外线保留为悬空冲突且不按排列重接', () => {
    const v1 = halfAdderModule();
    // v2 删除 index 1（B 口）
    const portsV2 = v1.ports.filter((port) => port.index !== 1);
    const committed = commitModuleDefinition([v1], { id: v1.id, name: v1.name, body: v1.body, ports: portsV2 });
    const { hier } = twoInstanceGraph();
    const impact = analyzeInstanceImpact(hier, committed.modules, 'ha1');
    expect(impact?.portImpacts.some((p) => p.change === 'removed' && p.index === 1)).toBe(true);
    const migration = migrateInstance(hier, committed.modules, 'ha1', 2);
    const t2 = migration.graph.wires.find((w) => w.id === 't2');
    expect(t2).toBeDefined(); // 线还在
    expect(t2?.to).toEqual({ deviceId: 'ha1', portId: 'p1' }); // 未被改接到别的口
    expect(t2?.hints?.to?.portId).toBe('p1');
    expect(migration.danglingWireIds).toContain('t2');
    // 不受影响的 t1 仍干净
    const t1 = migration.graph.wires.find((w) => w.id === 't1');
    expect(t1?.hints).toBeUndefined();
  });

  it('封装选中器件：生成模块 v1 并把边界接线改接到实例 p 口，结果可求值', () => {
    const hier: HierGraph = {
      devices: [
        { id: 's', kind: 'switch', name: '开关', x: 0, y: 0, value: 1 },
        { id: 'n', kind: 'not', name: '非门', x: 200, y: 0, value: 0 },
        { id: 'p', kind: 'probe', name: '探针', x: 420, y: 0, value: 0 },
      ],
      wires: [
        { id: 'w1', from: { deviceId: 's', portId: 'q' }, to: { deviceId: 'n', portId: 'a' } },
        { id: 'w2', from: { deviceId: 'n', portId: 'q' }, to: { deviceId: 'p', portId: 'a' } },
      ],
    };
    const result = encapsulateSelection(hier, [], ['n'], '反相块', { x: 200, y: 0 });
    expect(result.version).toBe(1);
    const instanceNode = result.graph.devices.find((d) => d.id === result.instanceId) as ModuleInstance;
    expect(instanceNode.moduleId).toBe(result.moduleId);
    // 原非门已移出顶层，边界线改接实例
    expect(result.graph.devices.some((d) => d.id === 'n')).toBe(false);
    const w1 = result.graph.wires.find((w) => w.id === 'w1');
    const w2 = result.graph.wires.find((w) => w.id === 'w2');
    expect(w1?.to.deviceId).toBe(result.instanceId);
    expect(w2?.from.deviceId).toBe(result.instanceId);
    const flat = flattenCircuit(result.graph, result.modules);
    expect(flat.evaluable).toBe(true);
    const values = evaluateFull(flat.graph, {}, '封装后求值').values;
    expect(values['p'].display).toBe(0); // 1 → NOT → 0
  });

  it('保存会形成递归的模块时拒绝', () => {
    // A v1 体内放一个 B 实例；B v1 为空，此时 A→B 无环，可以保存。
    const modA: ModuleDefinition = {
      id: 'a', name: 'A', version: 1, createdAt: 0,
      body: { devices: [inst({ id: 'b-in-a', moduleId: 'b', moduleVersion: 1 })], wires: [] },
      ports: [],
    };
    const modB: ModuleDefinition = {
      id: 'b', name: 'B', version: 1, createdAt: 0,
      body: { devices: [], wires: [] },
      ports: [],
    };
    // 提交 B v2，体内引用 A：B→A→B 形成间接递归，必须拒绝。
    expect(() =>
      commitModuleDefinition([modA, modB], {
        id: 'b',
        name: 'B',
        body: { devices: [inst({ id: 'a-in-b', moduleId: 'a', moduleVersion: 1 })], wires: [] },
        ports: [],
      }),
    ).toThrow(ModuleOpError);

    // 直接自引用也要拒绝。
    expect(() =>
      commitModuleDefinition([], {
        id: 'self',
        name: '自引用',
        body: { devices: [inst({ id: 'me', moduleId: 'self', moduleVersion: 1 })], wires: [] },
        ports: [],
      }),
    ).toThrow(ModuleOpError);
  });
});
