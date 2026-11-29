import { getPortDef, portKey } from '../model/devices';
import {
  getModuleDefinition,
  modulePortByExternalId,
  duplicateInstanceNames,
} from '../model/modules';
import type {
  BenchDevice,
  HierGraph,
  HierWire,
  ModuleConflict,
  ModuleDefinition,
  PortDirection,
  PortRef,
} from '../model/types';
import { isModuleInstance } from '../model/types';
import { flattenCircuit, type FlattenResult } from './flatten';
import { validateGraph, type GraphIssue } from './graph';

export interface HierValidationResult {
  /** 硬错误（方向/重复/多源/环/递归/缺定义）；为 true 时拒绝提交。 */
  valid: boolean;
  errors: GraphIssue[];
  warnings: GraphIssue[];
  /** 保留下来的悬空/坏 bind 冲突（可求值，相关输入按 X），不是硬错误。 */
  conflicts: ModuleConflict[];
  flat: FlattenResult;
}

function findDevice(graph: HierGraph, id: string): BenchDevice | undefined {
  return graph.devices.find((device) => device.id === id);
}

/** 解析层级端口方向；实例查钉住版本定义，缺定义返回 null。 */
export function resolvePortDirection(
  graph: HierGraph,
  modules: ModuleDefinition[],
  ref: PortRef,
): PortDirection | null {
  const device = findDevice(graph, ref.deviceId);
  if (!device) return null;
  if (!isModuleInstance(device)) {
    return getPortDef(device, ref.portId)?.direction ?? null;
  }
  const def = getModuleDefinition(modules, device.moduleId, device.moduleVersion);
  if (!def) return null;
  return modulePortByExternalId(def, ref.portId)?.direction ?? null;
}

function portLabel(graph: HierGraph, modules: ModuleDefinition[], ref: PortRef): string {
  const device = findDevice(graph, ref.deviceId);
  if (!device) return `${ref.deviceId}.${ref.portId}`;
  if (!isModuleInstance(device)) return `${device.name}.${ref.portId}`;
  const def = getModuleDefinition(modules, device.moduleId, device.moduleVersion);
  const port = def ? modulePortByExternalId(def, ref.portId) : null;
  return `${device.name}.${port?.label ?? ref.portId}`;
}

function issue(
  code: GraphIssue['code'],
  message: string,
  portRefs: PortRef[],
  deviceIds: string[],
): GraphIssue {
  return { code, severity: 'error', message, portRefs, deviceIds: Array.from(new Set(deviceIds)) };
}

/** 全库传递闭包：在 body 内放置/保留实例后，是否会让 targetModule 形成递归。 */
export function wouldIntroduceRecursion(
  modules: ModuleDefinition[],
  targetModuleId: string,
  body: HierGraph,
): boolean {
  const stack: string[] = [];
  const visit = (graph: HierGraph): boolean => {
    for (const device of graph.devices) {
      if (!isModuleInstance(device)) continue;
      if (device.moduleId === targetModuleId) return true;
      if (stack.includes(device.moduleId)) continue;
      const def = getModuleDefinition(modules, device.moduleId, device.moduleVersion);
      if (!def) continue;
      stack.push(device.moduleId);
      const nested = visit(def.body);
      stack.pop();
      if (nested) return true;
    }
    return false;
  };
  return visit(body);
}

/** 展平并跑全套层级 + 平坦校验。悬空冲突保留且不阻断，环/递归/缺定义为硬错误。 */
export function validateHierarchical(
  graph: HierGraph,
  modules: ModuleDefinition[],
): HierValidationResult {
  const errors: GraphIssue[] = [];
  const warnings: GraphIssue[] = [];
  const flat = flattenCircuit(graph, modules);

  // 层级层：端点存在、方向、重复接线、输入单源（含实例 p 输入口）。
  const deviceById = new Map(graph.devices.map((device) => [device.id, device]));
  for (const wire of graph.wires) {
    const fromDevice = deviceById.get(wire.from.deviceId);
    const toDevice = deviceById.get(wire.to.deviceId);
    if (!fromDevice || !toDevice) {
      errors.push(issue('invalid-device', `接线引用了不存在的器件：${wire.from.deviceId} / ${wire.to.deviceId}`, [wire.from, wire.to], [wire.from.deviceId, wire.to.deviceId]));
      continue;
    }
    const fromDir = resolvePortDirection(graph, modules, wire.from);
    const toDir = resolvePortDirection(graph, modules, wire.to);
    if (fromDir === null || toDir === null) {
      // 端口无法解析：若是已保留的悬空冲突则交由 conflicts 展示，否则记硬错误。
      const retained = flat.conflicts.some((conflict) => conflict.wireId === wire.id);
      if (!retained) {
        errors.push(issue('invalid-port', `接线端点端口不存在：${portLabel(graph, modules, wire.from)} / ${portLabel(graph, modules, wire.to)}`, [wire.from, wire.to], [wire.from.deviceId, wire.to.deviceId]));
      }
      continue;
    }
    if (fromDir !== 'out' || toDir !== 'in') {
      errors.push(issue('direction', `接线方向无效：${portLabel(graph, modules, wire.from)} 不能连到 ${portLabel(graph, modules, wire.to)}；必须输出→输入。`, [wire.from, wire.to], [wire.from.deviceId, wire.to.deviceId]));
    }
  }

  const pairSeen = new Map<string, HierWire[]>();
  for (const wire of graph.wires) {
    const key = `${portKey(wire.from)}->${portKey(wire.to)}`;
    if (!pairSeen.has(key)) pairSeen.set(key, []);
    pairSeen.get(key)!.push(wire);
  }
  for (const wires of pairSeen.values()) {
    if (wires.length > 1) {
      errors.push(issue('duplicate-wire', `重复接线：${portLabel(graph, modules, wires[0].from)} → ${portLabel(graph, modules, wires[0].to)} 出现 ${wires.length} 次。`, wires.flatMap((wire) => [wire.from, wire.to]), wires.flatMap((wire) => [wire.from.deviceId, wire.to.deviceId])));
    }
  }

  const incoming = new Map<string, HierWire[]>();
  for (const wire of graph.wires) {
    const key = portKey(wire.to);
    if (!incoming.has(key)) incoming.set(key, []);
    incoming.get(key)!.push(wire);
  }
  for (const [, wires] of incoming) {
    if (wires.length > 1) {
      errors.push(issue('multi-source', `输入端口多源：${portLabel(graph, modules, wires[0].to)} 接入了 ${wires.length} 个来源；每个输入只允许一个来源。`, wires.flatMap((wire) => [wire.from, wire.to]), wires.flatMap((wire) => [wire.from.deviceId, wire.to.deviceId])));
    }
  }

  // 递归 / 缺定义：展平阶段已定位为冲突，提升为硬错误。
  for (const conflict of flat.conflicts) {
    if (conflict.code === 'module-recursion' || conflict.code === 'module-unresolved') {
      errors.push(issue(conflict.code, conflict.message, conflict.portRefs, conflict.deviceIds));
    }
  }

  // 平坦层：组合环（跨边界）与残留多源；名称用面包屑路径翻译。
  const flatCheck = validateGraph(flat.graph);
  for (const flatIssue of flatCheck.errors) {
    if (flatIssue.code === 'cycle') {
      const chain = flatIssue.deviceIds.map((id) => flat.manifest.namePath(id)).join(' → ');
      errors.push(issue('cycle', `展平后的组合电路存在反馈环：${chain}。请在提交前断开。`, flatIssue.portRefs, flatIssue.deviceIds));
    } else if (!errors.some((existing) => existing.code === flatIssue.code)) {
      errors.push(flatIssue);
    }
  }

  // 重名实例：同父作用域 warning，不阻断。
  for (const name of duplicateInstanceNames(graph)) {
    warnings.push({
      code: 'duplicate-instance-name',
      severity: 'warning',
      message: `存在重名模块实例「${name}」；电气连接以实例 id 区分，建议改名以便辨认。`,
      portRefs: [],
      deviceIds: graph.devices.filter((device) => isModuleInstance(device) && device.name === name).map((device) => device.id),
    });
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    conflicts: flat.conflicts.filter((conflict) => conflict.code === 'dangling-port' || conflict.code === 'bad-bind'),
    flat,
  };
}

export interface HierWireEditResult {
  ok: boolean;
  graph: HierGraph;
  issues: GraphIssue[];
}

export function hierWireExists(graph: HierGraph, from: PortRef, to: PortRef): boolean {
  return graph.wires.some(
    (wire) =>
      wire.from.deviceId === from.deviceId && wire.from.portId === from.portId
      && wire.to.deviceId === to.deviceId && wire.to.portId === to.portId,
  );
}

/** 提交一条层级接线：先做本地守卫，再展平做全量校验，失败则原图不变。 */
export function addHierWire(
  graph: HierGraph,
  modules: ModuleDefinition[],
  from: PortRef,
  to: PortRef,
  wireId: string,
): HierWireEditResult {
  const fromDevice = findDevice(graph, from.deviceId);
  const toDevice = findDevice(graph, to.deviceId);
  if (!fromDevice || !toDevice) {
    return { ok: false, graph, issues: [issue('invalid-device', '接线端点引用了不存在的器件。', [from, to], [from.deviceId, to.deviceId])] };
  }
  const fromDir = resolvePortDirection(graph, modules, from);
  const toDir = resolvePortDirection(graph, modules, to);
  if (fromDir === null || toDir === null) {
    return { ok: false, graph, issues: [issue('invalid-port', '接线端点端口不存在，接线被拒绝。', [from, to], [from.deviceId, to.deviceId])] };
  }
  if (fromDir !== 'out' || toDir !== 'in') {
    return { ok: false, graph, issues: [issue('direction', '接线方向无效：只能从输出端口连到输入端口。', [from, to], [from.deviceId, to.deviceId])] };
  }
  if (hierWireExists(graph, from, to)) {
    return { ok: false, graph, issues: [issue('duplicate-wire', '重复接线，该连接已经存在。', [from, to], [from.deviceId, to.deviceId])] };
  }
  const existing = graph.wires.filter((wire) => portKey(wire.to) === portKey(to));
  if (existing.length > 0) {
    return { ok: false, graph, issues: [issue('multi-source', `输入端口 ${portLabel(graph, modules, to)} 已有驱动来源；每个输入只允许一个来源。`, [from, to, ...existing.map((wire) => wire.from)], [to.deviceId, from.deviceId])] };
  }
  const candidate: HierGraph = {
    devices: graph.devices,
    wires: [...graph.wires, { id: wireId, from, to }],
  };
  const validation = validateHierarchical(candidate, modules);
  if (!validation.valid) {
    return { ok: false, graph, issues: validation.errors };
  }
  return { ok: true, graph: candidate, issues: [] };
}

export function removeHierWire(graph: HierGraph, wireId: string): HierGraph {
  return { devices: graph.devices, wires: graph.wires.filter((wire) => wire.id !== wireId) };
}

export function removeBenchDevice(graph: HierGraph, deviceId: string): HierGraph {
  return {
    devices: graph.devices.filter((device) => device.id !== deviceId),
    wires: graph.wires.filter(
      (wire) => wire.from.deviceId !== deviceId && wire.to.deviceId !== deviceId,
    ),
  };
}

export function addBenchDevice(graph: HierGraph, device: BenchDevice): HierGraph {
  return { devices: [...graph.devices, device], wires: graph.wires };
}
