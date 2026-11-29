import { DEVICE_DEFINITIONS, findPort, getPortDef, portKey } from '../model/devices';
import type {
  Device,
  DeviceGraph,
  PortRef,
  Wire,
} from '../model/types';

export type GraphErrorCode =
  | 'invalid-device'
  | 'invalid-port'
  | 'direction'
  | 'duplicate-wire'
  | 'multi-source'
  | 'cycle'
  | 'floating-input'
  | 'module-recursion'
  | 'module-unresolved'
  | 'dangling-port'
  | 'bad-bind'
  | 'duplicate-instance-name';

export interface GraphIssue {
  code: GraphErrorCode;
  severity: 'error' | 'warning';
  message: string;
  portRefs: PortRef[];
  deviceIds: string[];
}

export interface GraphIndex {
  deviceById: Map<string, Device>;
  /** Wires attached to each input port, keyed by `deviceId:portId`. */
  incoming: Map<string, Wire[]>;
  /** Wires leaving each output port, keyed by `deviceId:portId`. */
  outgoing: Map<string, Wire[]>;
  /** Wires that touch a device (either endpoint), for drawing/deletion. */
  byDevice: Map<string, Wire[]>;
  topoOrder: string[];
}

export interface ValidationResult {
  valid: boolean;
  errors: GraphIssue[];
  warnings: GraphIssue[];
  index: GraphIndex | null;
}

export function buildGraphIndex(graph: DeviceGraph): Omit<GraphIndex, 'topoOrder'> {
  const deviceById = new Map(graph.devices.map((device) => [device.id, device]));
  const incoming = new Map<string, Wire[]>();
  const outgoing = new Map<string, Wire[]>();
  const byDevice = new Map<string, Wire[]>();
  for (const wire of graph.wires) {
    const fromKey = portKey(wire.from);
    const toKey = portKey(wire.to);
    if (!outgoing.has(fromKey)) outgoing.set(fromKey, []);
    outgoing.get(fromKey)!.push(wire);
    if (!incoming.has(toKey)) incoming.set(toKey, []);
    incoming.get(toKey)!.push(wire);
    for (const deviceId of [wire.from.deviceId, wire.to.deviceId]) {
      if (!byDevice.has(deviceId)) byDevice.set(deviceId, []);
      byDevice.get(deviceId)!.push(wire);
    }
  }
  return { deviceById, incoming, outgoing, byDevice };
}

/** Deterministic Kahn topological order over devices. Returns null on a cycle. */
export function topologicalOrder(graph: DeviceGraph): string[] | null {
  const index = buildGraphIndex(graph);
  const order = new Map<string, number>();
  graph.devices.forEach((device, position) => order.set(device.id, position));

  const indegree = new Map<string, number>();
  const adjacency = new Map<string, Set<string>>();
  for (const device of graph.devices) {
    indegree.set(device.id, 0);
    adjacency.set(device.id, new Set());
  }
  for (const wire of graph.wires) {
    const from = wire.from.deviceId;
    const to = wire.to.deviceId;
    if (!index.deviceById.has(from) || !index.deviceById.has(to)) continue;
    // Multiple ports between the same pair of devices are one dependency edge.
    if (adjacency.get(from)!.has(to)) continue;
    adjacency.get(from)!.add(to);
    indegree.set(to, (indegree.get(to) ?? 0) + 1);
  }

  const ready = graph.devices
    .filter((device) => indegree.get(device.id) === 0)
    .map((device) => device.id);
  const result: string[] = [];
  while (ready.length > 0) {
    ready.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
    const id = ready.shift()!;
    result.push(id);
    for (const next of adjacency.get(id) ?? []) {
      const remaining = (indegree.get(next) ?? 0) - 1;
      indegree.set(next, remaining);
      if (remaining === 0) ready.push(next);
    }
  }
  if (result.length !== graph.devices.length) return null;
  return result;
}

function portName(devices: Map<string, Device>, ref: PortRef): string {
  const device = devices.get(ref.deviceId);
  if (!device) return `未知器件 ${ref.deviceId}.${ref.portId}`;
  const def = getPortDef(device, ref.portId);
  if (!def) return `${device.name}.${ref.portId}（端口缺失）`;
  return `${device.name}.${ref.portId}（${def.direction === 'in' ? '输入' : '输出'}）`;
}

/** Extract one concrete cycle from a strongly connected component. */
function findCycle(
  component: Set<string>,
  edges: Array<{ from: string; to: string; wire: Wire }>,
): Array<{ from: string; to: string; wire: Wire }> | null {
  for (const start of component) {
    const stack: Array<{ node: string; path: Array<{ from: string; to: string; wire: Wire }> }> = [
      { node: start, path: [] },
    ];
    const seen = new Set<string>();
    while (stack.length > 0) {
      const { node, path } = stack.pop()!;
      if (seen.has(node)) continue;
      seen.add(node);
      for (const edge of edges) {
        if (edge.from !== node) continue;
        if (edge.to === start) return [...path, edge];
        if (component.has(edge.to) && !seen.has(edge.to)) {
          stack.push({ node: edge.to, path: [...path, edge] });
        }
      }
    }
  }
  return null;
}

export function validateGraph(graph: DeviceGraph): ValidationResult {
  const errors: GraphIssue[] = [];
  const warnings: GraphIssue[] = [];
  const deviceById = new Map(graph.devices.map((device) => [device.id, device]));

  const invalidRefs: GraphIssue[] = [];
  for (const wire of graph.wires) {
    const fromDevice = deviceById.get(wire.from.deviceId);
    const toDevice = deviceById.get(wire.to.deviceId);
    if (!fromDevice || !toDevice) {
      const missing = !fromDevice ? wire.from : wire.to;
      invalidRefs.push({
        code: 'invalid-device',
        severity: 'error',
        message: `接线端点引用了不存在的器件：${missing.deviceId}.${missing.portId}`,
        portRefs: [wire.from, wire.to],
        deviceIds: [wire.from.deviceId, wire.to.deviceId],
      });
      continue;
    }
    const fromPort = findPort(fromDevice, wire.from.portId);
    const toPort = findPort(toDevice, wire.to.portId);
    if (!fromPort || !toPort) {
      const missing = !fromPort ? wire.from : wire.to;
      invalidRefs.push({
        code: 'invalid-port',
        severity: 'error',
        message: `接线端点引用了不存在的端口：${portName(deviceById, missing)}`,
        portRefs: [wire.from, wire.to],
        deviceIds: [wire.from.deviceId, wire.to.deviceId],
      });
      continue;
    }
    if (fromPort.direction !== 'out' || toPort.direction !== 'in') {
      errors.push({
        code: 'direction',
        severity: 'error',
        message: `接线方向无效：${portName(deviceById, wire.from)} 不能连到 ${portName(deviceById, wire.to)}；必须由输出连到输入。`,
        portRefs: [wire.from, wire.to],
        deviceIds: [wire.from.deviceId, wire.to.deviceId],
      });
    }
  }
  errors.push(...invalidRefs);

  // Duplicate wires between exactly the same pair of ports.
  const pairSeen = new Map<string, Wire[]>();
  for (const wire of graph.wires) {
    const key = `${portKey(wire.from)}->${portKey(wire.to)}`;
    if (!pairSeen.has(key)) pairSeen.set(key, []);
    pairSeen.get(key)!.push(wire);
  }
  for (const [key, wires] of pairSeen) {
    if (wires.length > 1) {
      const refs = wires.flatMap((wire) => [wire.from, wire.to]);
      errors.push({
        code: 'duplicate-wire',
        severity: 'error',
        message: `重复接线：${portName(deviceById, wires[0].from)} → ${portName(deviceById, wires[0].to)} 出现 ${wires.length} 次。`,
        portRefs: refs,
        deviceIds: new Set(refs.map((ref) => ref.deviceId)).size
          ? Array.from(new Set(refs.map((ref) => ref.deviceId)))
          : [],
      });
      void key;
    }
  }

  // At most one source per input port.
  const incoming = new Map<string, Wire[]>();
  for (const wire of graph.wires) {
    const key = portKey(wire.to);
    if (!incoming.has(key)) incoming.set(key, []);
    incoming.get(key)!.push(wire);
  }
  for (const [key, wires] of incoming) {
    if (wires.length > 1) {
      const sources = wires.map((wire) => portName(deviceById, wire.from));
      errors.push({
        code: 'multi-source',
        severity: 'error',
        message: `输入端口多源：${portName(deviceById, wires[0].to)} 同时接入了 ${sources.join('、')}；每个输入端口只允许一个来源。`,
        portRefs: wires.flatMap((wire) => [wire.from, wire.to]),
        deviceIds: Array.from(new Set(wires.flatMap((wire) => [wire.from.deviceId, wire.to.deviceId]))),
      });
      void key;
    }
  }

  // Cycles: strongly connected components over devices.
  const adjacency = new Map<string, Array<{ from: string; to: string; wire: Wire }>>();
  for (const device of graph.devices) adjacency.set(device.id, []);
  const allEdges: Array<{ from: string; to: string; wire: Wire }> = [];
  for (const wire of graph.wires) {
    if (!deviceById.has(wire.from.deviceId) || !deviceById.has(wire.to.deviceId)) continue;
    const edge = { from: wire.from.deviceId, to: wire.to.deviceId, wire };
    allEdges.push(edge);
    adjacency.get(edge.from)!.push(edge);
  }

  const tarjanIndex = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  let nextIndex = 0;
  const components: Array<Set<string>> = [];

  const strongConnect = (node: string) => {
    tarjanIndex.set(node, nextIndex);
    low.set(node, nextIndex);
    nextIndex += 1;
    stack.push(node);
    onStack.add(node);
    for (const edge of adjacency.get(node) ?? []) {
      if (!tarjanIndex.has(edge.to)) {
        strongConnect(edge.to);
        low.set(node, Math.min(low.get(node)!, low.get(edge.to)!));
      } else if (onStack.has(edge.to)) {
        low.set(node, Math.min(low.get(node)!, tarjanIndex.get(edge.to)!));
      }
    }
    if (low.get(node) === tarjanIndex.get(node)) {
      const component = new Set<string>();
      let member: string;
      do {
        member = stack.pop()!;
        onStack.delete(member);
        component.add(member);
      } while (member !== node);
      components.push(component);
    }
  };

  for (const device of graph.devices) {
    if (!tarjanIndex.has(device.id)) strongConnect(device.id);
  }

  for (const component of components) {
    const selfLoop = allEdges.some((edge) => edge.from === edge.to && component.has(edge.from));
    if (component.size <= 1 && !selfLoop) continue;
    const cycle = findCycle(component, allEdges);
    if (!cycle) continue;
    const wireRefs = cycle.flatMap((edge) => [edge.wire.from, edge.wire.to]);
    const portChain = cycle
      .map((edge) => `${portName(deviceById, edge.wire.from)} → ${portName(deviceById, edge.wire.to)}`)
      .join('；');
    errors.push({
      code: 'cycle',
      severity: 'error',
      message: `组合图存在反馈环：${portChain}。请在提交接线前断开该环。`,
      portRefs: wireRefs,
      deviceIds: Array.from(component),
    });
  }

  // Floating inputs are legal (they read X), but we point at the exact port.
  for (const device of graph.devices) {
    const def = DEVICE_DEFINITIONS[device.kind];
    for (const port of def.inputs) {
      const key = portKey({ deviceId: device.id, portId: port.id });
      if (!incoming.has(key) || incoming.get(key)!.length === 0) {
        warnings.push({
          code: 'floating-input',
          severity: 'warning',
          message: `悬空输入：${device.name}.${port.id} 未接线，按 X 处理。`,
          portRefs: [{ deviceId: device.id, portId: port.id }],
          deviceIds: [device.id],
        });
      }
    }
  }

  const topoOrder = errors.length > 0 ? null : topologicalOrder(graph);
  if (topoOrder === null && !errors.some((error) => error.code === 'cycle')) {
    errors.push({
      code: 'cycle',
      severity: 'error',
      message: '无法建立拓扑顺序，组合图中存在无法解释的环。',
      portRefs: [],
      deviceIds: [],
    });
  }

  const index: GraphIndex | null = topoOrder
    ? {
        ...buildGraphIndex(graph),
        topoOrder,
      }
    : null;

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    index,
  };
}

export interface WireEditResult {
  ok: boolean;
  graph: DeviceGraph;
  issues: GraphIssue[];
}

export function wireExists(graph: DeviceGraph, from: PortRef, to: PortRef): boolean {
  return graph.wires.some(
    (wire) =>
      wire.from.deviceId === from.deviceId
      && wire.from.portId === from.portId
      && wire.to.deviceId === to.deviceId
      && wire.to.portId === to.portId,
  );
}

export function addWire(
  graph: DeviceGraph,
  from: PortRef,
  to: PortRef,
  wireId: string,
): WireEditResult {
  const deviceById = new Map(graph.devices.map((device) => [device.id, device]));
  const fromDevice = deviceById.get(from.deviceId);
  const toDevice = deviceById.get(to.deviceId);

  if (!fromDevice || !toDevice) {
    const ref = !fromDevice ? from : to;
    const device = !fromDevice ? fromDevice : toDevice;
    return {
      ok: false,
      graph,
      issues: [{
        code: 'invalid-device',
        severity: 'error',
        message: `接线端点引用了不存在的器件：${ref.deviceId}.${ref.portId}${device ? '' : '（器件可能已被删除）'}`,
        portRefs: [from, to],
        deviceIds: [from.deviceId, to.deviceId],
      }],
    };
  }

  const fromDef = getPortDef(fromDevice, from.portId);
  const toDef = getPortDef(toDevice, to.portId);
  if (!fromDef || !toDef) {
    const ref = !fromDef ? from : to;
    return {
      ok: false,
      graph,
      issues: [{
        code: 'invalid-port',
        severity: 'error',
        message: `接线端点端口不存在：${portName(deviceById, ref)}`,
        portRefs: [from, to],
        deviceIds: [from.deviceId, to.deviceId],
      }],
    };
  }
  if (fromDef.direction !== 'out' || toDef.direction !== 'in') {
    return {
      ok: false,
      graph,
      issues: [{
        code: 'direction',
        severity: 'error',
        message: `接线方向无效：只能从输出端口连到输入端口。${portName(deviceById, from)} → ${portName(deviceById, to)} 被拒绝。`,
        portRefs: [from, to],
        deviceIds: [from.deviceId, to.deviceId],
      }],
    };
  }
  if (wireExists(graph, from, to)) {
    return {
      ok: false,
      graph,
      issues: [{
        code: 'duplicate-wire',
        severity: 'error',
        message: `重复接线：${portName(deviceById, from)} → ${portName(deviceById, to)} 已经存在。`,
        portRefs: [from, to],
        deviceIds: [from.deviceId, to.deviceId],
      }],
    };
  }
  const targetKey = portKey(to);
  const candidate: DeviceGraph = {
    devices: graph.devices,
    wires: [...graph.wires, { id: wireId, from, to }],
  };
  const existing = candidate.wires.filter((wire) => portKey(wire.to) === targetKey && wire.id !== wireId);
  if (existing.length > 0) {
    return {
      ok: false,
      graph,
      issues: [{
        code: 'multi-source',
        severity: 'error',
        message: `输入端口多源：${portName(deviceById, to)} 已由 ${existing.map((wire) => portName(deviceById, wire.from)).join('、')} 驱动；每个输入只允许一个来源。原图保持不变。`,
        portRefs: [from, to, ...existing.map((wire) => wire.from)],
        deviceIds: Array.from(new Set([to.deviceId, from.deviceId, ...existing.map((wire) => wire.from.deviceId)])),
      }],
    };
  }
  const validation = validateGraph(candidate);
  if (!validation.valid) {
    return { ok: false, graph, issues: validation.errors };
  }
  return { ok: true, graph: candidate, issues: [] };
}

export function removeWire(graph: DeviceGraph, wireId: string): DeviceGraph {
  return {
    devices: graph.devices,
    wires: graph.wires.filter((wire) => wire.id !== wireId),
  };
}

export function removeDevice(graph: DeviceGraph, deviceId: string): DeviceGraph {
  return {
    devices: graph.devices.filter((device) => device.id !== deviceId),
    wires: graph.wires.filter(
      (wire) => wire.from.deviceId !== deviceId && wire.to.deviceId !== deviceId,
    ),
  };
}

export function addDevice(graph: DeviceGraph, device: Device): DeviceGraph {
  return { devices: [...graph.devices, device], wires: graph.wires };
}

export function updateDevice(
  graph: DeviceGraph,
  deviceId: string,
  patch: Partial<Pick<Device, 'x' | 'y' | 'name' | 'value'>>,
): DeviceGraph {
  return {
    devices: graph.devices.map((device) =>
      device.id === deviceId ? { ...device, ...patch } : device,
    ),
    wires: graph.wires,
  };
}

