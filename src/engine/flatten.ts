import { getPortDef } from '../model/devices';
import { getModuleDefinition, joinPath } from '../model/modules';
import type {
  BenchDevice,
  Device,
  DeviceGraph,
  HierGraph,
  ModuleConflict,
  ModuleDefinition,
  ModuleInstance,
  PortRef,
  Wire,
} from '../model/types';
import { instancePortId, isModuleInstance } from '../model/types';

export interface FlatDeviceOrigin {
  flatId: string;
  /** 实例 id 路径（不含局部器件 id）；顶层器件为空。 */
  path: string[];
  localId: string;
  moduleId?: string;
  moduleVersion?: number;
  localName: string;
}

export interface FlatWireOrigin {
  flatId: string;
  sourceWireId: string;
  path: string[];
}

export interface InstanceNodeInfo {
  instanceId: string;
  /** 含自身的实例 id 路径。 */
  path: string[];
  moduleId: string;
  moduleVersion: number;
  name: string;
  flatDeviceIds: string[];
  unresolved: boolean;
  recursive: boolean;
}

export interface FlattenManifest {
  deviceOrigins: Map<string, FlatDeviceOrigin>;
  wireOrigins: Map<string, FlatWireOrigin>;
  instances: InstanceNodeInfo[];
  /** key = 实例路径 + 外部端口 id（p<index>）→ 解析到的 flat  primitive 端口；未解析为 null。 */
  instancePorts: Map<string, PortRef | null>;
  /** flat 器件 id → 带实例名的面包屑路径。 */
  namePath: (flatId: string) => string;
}

export interface FlattenResult {
  graph: DeviceGraph;
  manifest: FlattenManifest;
  conflicts: ModuleConflict[];
  /** 不存在 unresolved / 递归实例；组合环仍由 flat validateGraph 另行检测。 */
  evaluable: boolean;
}

interface EmitState {
  devices: Device[];
  wires: Wire[];
  deviceOrigins: Map<string, FlatDeviceOrigin>;
  wireOrigins: Map<string, FlatWireOrigin>;
  instances: InstanceNodeInfo[];
  instancePorts: Map<string, PortRef | null>;
  conflicts: ModuleConflict[];
  /** 当前展开栈上的模块 id，用于直接/间接递归检测。 */
  moduleStack: string[];
  seenFlatDeviceIds: Set<string>;
  /** 实例 id 路径 → 实例名，供 namePath 使用。 */
  instanceNames: Map<string, string>;
}

function conflict(
  state: EmitState,
  code: ModuleConflict['code'],
  message: string,
  portRefs: PortRef[],
  deviceIds: string[],
  wireId?: string,
): void {
  state.conflicts.push({ code, message, portRefs, deviceIds: Array.from(new Set(deviceIds)), wireId });
}

function findScopeDevice(scope: HierGraph, id: string): BenchDevice | undefined {
  return scope.devices.find((device) => device.id === id);
}

/**
 * 把一个层级端口引用解析到最终的基础器件端口，逐层穿过嵌套实例的 bind。
 * 仅用于：输出链路（实例输出口）或输入 bind 的叶子定位。
 */
function resolveThrough(
  ref: PortRef,
  scope: HierGraph,
  path: string[],
  modules: ModuleDefinition[],
  state: EmitState,
): PortRef | null {
  const device = findScopeDevice(scope, ref.deviceId);
  if (!device) return null;
  if (!isModuleInstance(device)) {
    if (!getPortDef(device, ref.portId)) return null;
    return { deviceId: joinPath(path, device.id), portId: ref.portId };
  }
  const def = getModuleDefinition(modules, device.moduleId, device.moduleVersion);
  if (!def) return null;
  const port = def.ports.find((entry) => instancePortId(entry.index) === ref.portId);
  if (!port) return null;
  const childPath = [...path, device.id];
  // 继续在该实例的定义体内解析 bind，递归栈由 emitScope 的展开过程兜底。
  return resolveThrough(port.bind, def.body, childPath, modules, state);
}

/** 解析接线的驱动端（必须是输出）：基础输出口或实例输出口的 bind 链。 */
function resolveDriver(
  ref: PortRef,
  scope: HierGraph,
  path: string[],
  modules: ModuleDefinition[],
  state: EmitState,
): PortRef | null {
  const device = findScopeDevice(scope, ref.deviceId);
  if (!device) return null;
  if (!isModuleInstance(device)) {
    const def = getPortDef(device, ref.portId);
    if (!def || def.direction !== 'out') return null;
    return { deviceId: joinPath(path, device.id), portId: ref.portId };
  }
  const def = getModuleDefinition(modules, device.moduleId, device.moduleVersion);
  if (!def) return null;
  const port = def.ports.find((entry) => instancePortId(entry.index) === ref.portId);
  if (!port || port.direction !== 'out') return null;
  return resolveThrough(port.bind, def.body, [...path, device.id], modules, state);
}

/** 解析接线的接收端（必须是输入）；实例输入口经 bind/extraBinds 扇出为多个内部输入。 */
function resolveTargets(
  ref: PortRef,
  scope: HierGraph,
  path: string[],
  modules: ModuleDefinition[],
  state: EmitState,
): PortRef[] {
  const device = findScopeDevice(scope, ref.deviceId);
  if (!device) return [];
  if (!isModuleInstance(device)) {
    const def = getPortDef(device, ref.portId);
    if (!def || def.direction !== 'in') return [];
    return [{ deviceId: joinPath(path, device.id), portId: ref.portId }];
  }
  const def = getModuleDefinition(modules, device.moduleId, device.moduleVersion);
  if (!def) return [];
  const port = def.ports.find((entry) => instancePortId(entry.index) === ref.portId);
  if (!port || port.direction !== 'in') return [];
  const childPath = [...path, device.id];
  const binds = [port.bind, ...(port.extraBinds ?? [])];
  const targets: PortRef[] = [];
  for (const bind of binds) {
    const resolved = resolveThrough(bind, def.body, childPath, modules, state);
    if (resolved) targets.push(resolved);
  }
  return targets;
}

function emitPrimitive(device: Device, path: string[], enclosing: ModuleInstance | null, state: EmitState): void {
  const flatId = joinPath(path, device.id);
  if (state.seenFlatDeviceIds.has(flatId)) {
    conflict(state, 'dangling-port', `展平发现重复的器件路径 ${flatId}，已跳过后者。`, [{ deviceId: device.id, portId: '*' }], [device.id]);
    return;
  }
  state.seenFlatDeviceIds.add(flatId);
  const value = enclosing ? (enclosing.switchValues[device.id] ?? device.value) : device.value;
  state.devices.push({ ...device, id: flatId, value });
  state.deviceOrigins.set(flatId, {
    flatId,
    path: [...path],
    localId: device.id,
    localName: device.name,
  });
}

function emitScope(
  scope: HierGraph,
  path: string[],
  enclosing: ModuleInstance | null,
  modules: ModuleDefinition[],
  state: EmitState,
): void {
  // 1) 器件：按数组序，遇实例原地递归展开（确定性 DFS 前序）。
  for (const device of scope.devices) {
    if (!isModuleInstance(device)) {
      emitPrimitive(device, path, enclosing, state);
      continue;
    }
    const childPath = [...path, device.id];
    state.instanceNames.set(childPath.join('/'), device.name);
    const def = getModuleDefinition(modules, device.moduleId, device.moduleVersion);
    const info: InstanceNodeInfo = {
      instanceId: device.id,
      path: childPath,
      moduleId: device.moduleId,
      moduleVersion: device.moduleVersion,
      name: device.name,
      flatDeviceIds: [],
      unresolved: false,
      recursive: false,
    };
    const before = state.devices.length;
    if (!def) {
      info.unresolved = true;
      conflict(
        state,
        'module-unresolved',
        `实例 ${device.name} 引用的模块 ${device.moduleId}@v${device.moduleVersion} 不存在；该子树不参与求值，外线保留为冲突。`,
        [{ deviceId: device.id, portId: '*' }],
        [device.id],
      );
    } else if (state.moduleStack.includes(device.moduleId)) {
      info.recursive = true;
      conflict(
        state,
        'module-recursion',
        `模块 ${device.moduleId} 存在直接或间接自引用（实例 ${device.name}）；已停止展开该子树并保留接线。`,
        [{ deviceId: device.id, portId: '*' }],
        [device.id],
      );
    } else {
      state.moduleStack.push(device.moduleId);
      emitScope(def.body, childPath, device, modules, state);
      state.moduleStack.pop();
      // 记录该实例对外端口解析结果。
      for (const port of def.ports) {
        const externalId = instancePortId(port.index);
        const key = joinPath(childPath, externalId);
        const resolved = resolveThrough(
          port.bind,
          def.body,
          childPath,
          modules,
          state,
        );
        state.instancePorts.set(key, resolved);
      }
    }
    info.flatDeviceIds = state.devices.slice(before).map((entry) => entry.id);
    state.instances.push(info);
  }

  // 2) 接线：解析两端，实例输入扇出为多条 flat 接线；任一端无法解析则保留为冲突、不发线。
  for (const wire of scope.wires) {
    const driver = resolveDriver(wire.from, scope, path, modules, state);
    const targets = resolveTargets(wire.to, scope, path, modules, state);
    if (!driver || targets.length === 0) {
      const code = hasMissingModuleRef(wire, scope, modules)
        ? 'module-unresolved'
        : 'dangling-port';
      conflict(
        state,
        code,
        `接线 ${wire.id} 的端点无法解析（端口可能已删除或模块缺失）；已保留该悬空冲突，不参与求值、也不重接到别的端口。`,
        [wire.from, wire.to],
        [wire.from.deviceId, wire.to.deviceId],
        wire.id,
      );
      continue;
    }
    for (const target of targets) {
      // 顶层且无扇出时保留原接线 id，保证无模块电路展平恒等。
      const flatId = path.length === 0 && targets.length === 1
        ? wire.id
        : joinPath(path, `${wire.id}__${target.deviceId}__${target.portId}`);
      state.wires.push({ id: flatId, from: driver, to: target });
      state.wireOrigins.set(flatId, { flatId, sourceWireId: wire.id, path: [...path] });
    }
  }
}

function hasMissingModuleRef(wire: Wire, scope: HierGraph, modules: ModuleDefinition[]): boolean {
  for (const ref of [wire.from, wire.to]) {
    const device = findScopeDevice(scope, ref.deviceId);
    if (device && isModuleInstance(device)) {
      const def = getModuleDefinition(modules, device.moduleId, device.moduleVersion);
      if (!def) return true;
    }
  }
  return false;
}

/** 展平层级电路为仅含基础器件的确定性平坦网表，并产出投影清单。 */
export function flattenCircuit(hier: HierGraph, modules: ModuleDefinition[]): FlattenResult {
  const state: EmitState = {
    devices: [],
    wires: [],
    deviceOrigins: new Map(),
    wireOrigins: new Map(),
    instances: [],
    instancePorts: new Map(),
    conflicts: [],
    moduleStack: [],
    seenFlatDeviceIds: new Set(),
    instanceNames: new Map(),
  };
  emitScope(hier, [], null, modules, state);

  const namePath = (flatId: string): string => {
    const origin = state.deviceOrigins.get(flatId);
    if (!origin) return flatId;
    const segNames = origin.path.map(
      (_, index) => state.instanceNames.get(origin.path.slice(0, index + 1).join('/')) ?? origin.path[index],
    );
    return [...segNames, origin.localName].join(' / ');
  };

  const manifest: FlattenManifest = {
    deviceOrigins: state.deviceOrigins,
    wireOrigins: state.wireOrigins,
    instances: state.instances,
    instancePorts: state.instancePorts,
    namePath,
  };
  const blocked = state.instances.some((info) => info.unresolved || info.recursive);
  return {
    graph: { devices: state.devices, wires: state.wires },
    manifest,
    conflicts: state.conflicts,
    evaluable: !blocked,
  };
}

/** 无模块时展平必须恒等：同 id、同器件顺序、接线 id 保持不变。 */
export function isFlatIdentity(hier: HierGraph, result: FlattenResult): boolean {
  if (hier.devices.some((device) => isModuleInstance(device))) return false;
  if (result.graph.devices.length !== hier.devices.length) return false;
  return result.graph.devices.every((device, index) => device.id === hier.devices[index]?.id);
}
