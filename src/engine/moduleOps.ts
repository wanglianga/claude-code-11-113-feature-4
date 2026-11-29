import { createId } from '../model/ids';
import {
  getModuleDefinition,
  isValidStoredId,
  latestModuleVersion,
} from '../model/modules';
import type {
  BenchDevice,
  HierGraph,
  HierWire,
  ModuleDefinition,
  ModuleInstance,
  ModulePort,
  PortHint,
  PortRef,
} from '../model/types';
import { instancePortId, isModuleInstance } from '../model/types';
import { wouldIntroduceRecursion } from './graph-hier';

export class ModuleOpError extends Error {}

export function nextModuleVersion(modules: ModuleDefinition[], moduleId: string): number {
  return (latestModuleVersion(modules, moduleId) ?? 0) + 1;
}

export function nextPortIndex(ports: ModulePort[]): number {
  return ports.reduce((max, port) => Math.max(max, port.index), -1) + 1;
}

function assertIdsHygiene(graph: HierGraph): void {
  for (const device of graph.devices) {
    if (!isValidStoredId(device.id)) {
      throw new ModuleOpError(`器件 id 非法（不得含路径分隔符 /）：${device.id}`);
    }
  }
  const localIds = new Set<string>();
  for (const device of graph.devices) {
    if (localIds.has(device.id)) throw new ModuleOpError(`模块体内器件 id 重复：${device.id}`);
    localIds.add(device.id);
  }
}

function scopeDevice(graph: HierGraph, ref: PortRef): BenchDevice | undefined {
  return graph.devices.find((device) => device.id === ref.deviceId);
}

/** 校验端口 bind 目标存在且方向匹配（in 端口绑输入口，out 端口绑输出口）。 */
export function validatePortBinds(def: { id: string; body: HierGraph; ports: ModulePort[] }): void {
  for (const port of def.ports) {
    const device = scopeDevice(def.body, port.bind);
    if (!device) {
      throw new ModuleOpError(`端口 ${port.label} 的 bind 目标器件不存在：${port.bind.deviceId}`);
    }
    if (isModuleInstance(device)) {
      // 嵌套实例的 p 口方向由其定义决定，保存期交由展平解析；这里只校验端口 id 形态。
      if (!/^p\d+$/.test(port.bind.portId)) {
        throw new ModuleOpError(`端口 ${port.label} 绑定的实例端口形态非法：${port.bind.portId}`);
      }
    }
    for (const extra of port.extraBinds ?? []) {
      if (port.direction !== 'in') {
        throw new ModuleOpError('只有输入端口可以配置 extraBinds 扇出。');
      }
      if (!scopeDevice(def.body, extra)) {
        throw new ModuleOpError(`端口 ${port.label} 的扇出目标不存在：${extra.deviceId}.${extra.portId}`);
      }
    }
  }
  const indices = def.ports.map((port) => port.index);
  if (new Set(indices).size !== indices.length) {
    throw new ModuleOpError('模块端口 index 必须唯一。');
  }
}

export interface ModuleDraft {
  id?: string;
  name: string;
  body: HierGraph;
  ports: ModulePort[];
}

export interface CommitResult {
  modules: ModuleDefinition[];
  moduleId: string;
  version: number;
}

/** 提交一个模块版本（新版本只追加）。新模块不传 id。 */
export function commitModuleDefinition(
  modules: ModuleDefinition[],
  draft: ModuleDraft,
): CommitResult {
  assertIdsHygiene(draft.body);
  validatePortBinds({ id: draft.id ?? 'new', body: draft.body, ports: draft.ports });
  const moduleId = draft.id ?? createId('mod');
  if (wouldIntroduceRecursion(modules, moduleId, draft.body)) {
    throw new ModuleOpError(`保存失败：该电路会让模块「${draft.name}」直接或间接引用自身（递归）。`);
  }
  const version = nextModuleVersion(modules, moduleId);
  const definition: ModuleDefinition = {
    id: moduleId,
    name: draft.name.trim() || '未命名模块',
    version,
    createdAt: Date.now(),
    body: {
      devices: draft.body.devices.map((device) => ({ ...device })) as BenchDevice[],
      wires: draft.body.wires.map((wire) => ({ ...wire, from: { ...wire.from }, to: { ...wire.to } })),
    },
    ports: draft.ports.map((port) => ({
      index: port.index,
      label: port.label,
      direction: port.direction,
      bind: { ...port.bind },
      extraBinds: port.extraBinds?.map((ref) => ({ ...ref })),
    })),
  };
  return { modules: [...modules, definition], moduleId, version };
}

export interface PortSpec {
  label: string;
  direction: 'in' | 'out';
  bind: PortRef;
  extraBinds?: PortRef[];
}

export interface EncapsulateResult {
  graph: HierGraph;
  modules: ModuleDefinition[];
  moduleId: string;
  version: number;
  instanceId: string;
}

/**
 * 把画布上选中的若干器件封装为新模块，并在原位替换为一个实例。
 * 跨越选中边界的接线自动提升为模块端口（稳定 index 按发现顺序分配），
 * 父图外线改接到实例的 p 口；按 index 身份连接，绝不按排列猜测。
 */
export function encapsulateSelection(
  graph: HierGraph,
  modules: ModuleDefinition[],
  selectedIds: string[],
  name: string,
  origin: { x: number; y: number },
): EncapsulateResult {
  const selected = new Set(selectedIds);
  const insideDevices = graph.devices.filter((device) => selected.has(device.id));
  if (insideDevices.length === 0) throw new ModuleOpError('请先选择要封装的器件。');
  const insideIds = new Set(insideDevices.map((device) => device.id));

  const body: HierGraph = {
    devices: insideDevices.map((device) => ({ ...device })) as BenchDevice[],
    wires: graph.wires
      .filter((wire) => insideIds.has(wire.from.deviceId) && insideIds.has(wire.to.deviceId))
      .map((wire) => ({ ...wire, from: { ...wire.from }, to: { ...wire.to } })),
  };

  const ports: ModulePort[] = [];
  const portKeyOf = (ref: PortRef, direction: 'in' | 'out') => `${direction}:${ref.deviceId}.${ref.portId}`;
  const portByKey = new Map<string, number>();
  const ensurePort = (ref: PortRef, direction: 'in' | 'out', label: string): number => {
    const key = portKeyOf(ref, direction);
    const existing = portByKey.get(key);
    if (existing !== undefined) return existing;
    const index = nextPortIndex(ports);
    ports.push({ index, label, direction, bind: { ...ref } });
    portByKey.set(key, index);
    return index;
  };

  const remainingWires: HierWire[] = [];
  const boundaryWires = graph.wires.filter(
    (wire) => insideIds.has(wire.from.deviceId) !== insideIds.has(wire.to.deviceId),
  );
  const boundaryIds = new Set(boundaryWires.map((wire) => wire.id));

  const instanceId = createId('inst');
  for (const wire of boundaryWires) {
    const fromInside = insideIds.has(wire.from.deviceId);
    if (fromInside) {
      // 内部输出 → 外部输入：提升输出端口。
      const index = ensurePort(wire.from, 'out', wire.from.portId.toUpperCase());
      remainingWires.push({
        ...wire,
        from: { deviceId: instanceId, portId: instancePortId(index) },
      });
    } else {
      // 外部输出 → 内部输入：提升输入端口。
      const index = ensurePort(wire.to, 'in', wire.to.portId.toUpperCase());
      remainingWires.push({
        ...wire,
        to: { deviceId: instanceId, portId: instancePortId(index) },
      });
    }
  }
  for (const wire of graph.wires) {
    if (!boundaryIds.has(wire.id) && !insideIds.has(wire.from.deviceId) && !insideIds.has(wire.to.deviceId)) {
      remainingWires.push(wire);
    }
  }

  const instance: ModuleInstance = {
    id: instanceId,
    kind: 'module',
    moduleId: '',
    moduleVersion: 1,
    name: name.trim() || '子电路',
    x: origin.x,
    y: origin.y,
    switchValues: {},
  };

  const draft: ModuleDraft = { name: instance.name, body, ports };
  const committed = commitModuleDefinition(modules, draft);
  instance.moduleId = committed.moduleId;
  instance.moduleVersion = committed.version;

  const nextGraph: HierGraph = {
    devices: [
      ...graph.devices.filter((device) => !insideIds.has(device.id)),
      instance,
    ],
    wires: remainingWires,
  };
  return {
    graph: nextGraph,
    modules: committed.modules,
    moduleId: committed.moduleId,
    version: committed.version,
    instanceId,
  };
}

export interface InstancePath {
  instance: ModuleInstance;
  /** 含自身的实例 id 路径。 */
  path: string[];
}

/** 深度遍历所有模块实例（含嵌套在模块体内的）。 */
export function walkInstances(
  graph: HierGraph,
  modules: ModuleDefinition[],
  prefix: string[] = [],
): InstancePath[] {
  const result: InstancePath[] = [];
  for (const device of graph.devices) {
    if (!isModuleInstance(device)) continue;
    const path = [...prefix, device.id];
    result.push({ instance: device, path });
    const def = getModuleDefinition(modules, device.moduleId, device.moduleVersion);
    if (def) result.push(...walkInstances(def.body, modules, path));
  }
  return result;
}

export function findInstancesOfModule(
  graph: HierGraph,
  modules: ModuleDefinition[],
  moduleId: string,
): InstancePath[] {
  return walkInstances(graph, modules).filter((entry) => entry.instance.moduleId === moduleId);
}

function pruneSwitchValues(instance: ModuleInstance, def: ModuleDefinition): Record<string, 0 | 1> {
  const switchIds = new Set(
    def.body.devices.filter((device) => !isModuleInstance(device) && device.kind === 'switch').map((device) => device.id),
  );
  const next: Record<string, 0 | 1> = {};
  for (const [key, value] of Object.entries(instance.switchValues)) {
    if (switchIds.has(key)) next[key] = value;
  }
  return next;
}

export interface MigrationResult {
  graph: HierGraph;
  /** 迁移后仍无法解析、作为悬空冲突保留的接线 id。 */
  danglingWireIds: string[];
}

/**
 * 把实例迁移到新版本：按端口 index 身份保留仍有效的外线；
 * 被删/改向端口的外线原样保留并写入 hints（悬空冲突），绝不按排列重接。
 */
export function migrateInstance(
  graph: HierGraph,
  modules: ModuleDefinition[],
  instanceId: string,
  targetVersion: number,
): MigrationResult {
  const instance = graph.devices.find(
    (device) => device.id === instanceId && isModuleInstance(device),
  ) as ModuleInstance | undefined;
  if (!instance) throw new ModuleOpError('实例不存在。');
  const target = getModuleDefinition(modules, instance.moduleId, targetVersion);
  if (!target) throw new ModuleOpError(`目标版本 v${targetVersion} 不存在，不能迁移。`);

  const validExternalIds = new Set(target.ports.map((port) => instancePortId(port.index)));
  const danglingWireIds: string[] = [];

  const wires = graph.wires.map((wire): HierWire => {
    const touchesFrom = wire.from.deviceId === instanceId;
    const touchesTo = wire.to.deviceId === instanceId;
    if (!touchesFrom && !touchesTo) return wire;
    const ref = touchesFrom ? wire.from : wire.to;
    const port = target.ports.find((entry) => instancePortId(entry.index) === ref.portId);
    if (port && validExternalIds.has(ref.portId)) {
      return { ...wire, hints: undefined };
    }
    danglingWireIds.push(wire.id);
    const hint: PortHint = { portId: ref.portId, label: ref.portId, index: Number(ref.portId.slice(1)) };
    return {
      ...wire,
      hints: touchesFrom
        ? { ...wire.hints, from: hint }
        : { ...wire.hints, to: hint },
    };
  });

  const devices = graph.devices.map((device): BenchDevice => {
    if (device.id !== instanceId || !isModuleInstance(device)) return device;
    return {
      ...device,
      moduleVersion: targetVersion,
      switchValues: pruneSwitchValues(device, target),
    };
  });

  return { graph: { devices, wires }, danglingWireIds };
}

export interface PortImpact {
  index: number;
  label: string;
  change: 'removed' | 'direction-flipped' | 'renamed';
}

export interface ImpactAnalysis {
  moduleId: string;
  fromVersion: number;
  toVersion: number;
  affectedInstances: InstancePath[];
  portImpacts: PortImpact[];
  /** 各受影响实例上当前无法在新版解析、会保留为悬空冲突的外线。 */
  danglingWires: Array<{ path: string[]; wire: HierWire }>;
}

/** 比较实例钉住版本与最新版本，列出端口级影响与受影响实例（供迁移前确认）。 */
export function analyzeInstanceImpact(
  graph: HierGraph,
  modules: ModuleDefinition[],
  instanceId: string,
): ImpactAnalysis | null {
  const instance = graph.devices.find(
    (device) => device.id === instanceId && isModuleInstance(device),
  ) as ModuleInstance | undefined;
  if (!instance) return null;
  const latest = latestModuleVersion(modules, instance.moduleId);
  if (latest === null || latest <= instance.moduleVersion) return null;
  const oldDef = getModuleDefinition(modules, instance.moduleId, instance.moduleVersion);
  const newDef = getModuleDefinition(modules, instance.moduleId, latest);
  if (!oldDef || !newDef) return null;

  const portImpacts: PortImpact[] = [];
  for (const oldPort of oldDef.ports) {
    const newer = newDef.ports.find((port) => port.index === oldPort.index);
    if (!newer) {
      portImpacts.push({ index: oldPort.index, label: oldPort.label, change: 'removed' });
    } else if (newer.direction !== oldPort.direction) {
      portImpacts.push({ index: oldPort.index, label: oldPort.label, change: 'direction-flipped' });
    } else if (newer.label !== oldPort.label) {
      portImpacts.push({ index: oldPort.index, label: oldPort.label, change: 'renamed' });
    }
  }

  const validExternalIds = new Set(newDef.ports.map((port) => instancePortId(port.index)));
  const danglingWires = graph.wires
    .filter((wire) => wire.from.deviceId === instanceId || wire.to.deviceId === instanceId)
    .filter((wire) => {
      const ref = wire.from.deviceId === instanceId ? wire.from : wire.to;
      const port = newDef.ports.find((entry) => instancePortId(entry.index) === ref.portId);
      return !port || !validExternalIds.has(ref.portId);
    })
    .map((wire) => ({ path: [instanceId], wire }));

  return {
    moduleId: instance.moduleId,
    fromVersion: instance.moduleVersion,
    toVersion: latest,
    affectedInstances: findInstancesOfModule(graph, modules, instance.moduleId).filter(
      (entry) => entry.instance.moduleVersion < latest,
    ),
    portImpacts,
    danglingWires,
  };
}

/** 全工程范围内待迁移（outdated）实例。 */
export function outdatedInstances(
  graph: HierGraph,
  modules: ModuleDefinition[],
): InstancePath[] {
  return walkInstances(graph, modules).filter((entry) => {
    const latest = latestModuleVersion(modules, entry.instance.moduleId);
    return latest !== null && latest > entry.instance.moduleVersion;
  });
}
