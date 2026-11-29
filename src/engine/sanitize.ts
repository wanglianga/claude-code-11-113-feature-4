import { DEVICE_DEFINITIONS, findPort, portKey } from '../model/devices';
import type { Device, DeviceGraph, DeviceKind, Wire } from '../model/types';
import { topologicalOrder, type GraphIssue } from './graph';

export interface SanitizeResult {
  graph: DeviceGraph;
  /** Problems that were fixed by dropping something; each locates ports. */
  rejected: GraphIssue[];
  /** Human-readable summary of what changed while opening. */
  summary: string[];
  evaluable: boolean;
}

const KINDS: DeviceKind[] = ['switch', 'and', 'or', 'not', 'probe'];

function issue(
  code: GraphIssue['code'],
  message: string,
  portRefs: GraphIssue['portRefs'],
  deviceIds: string[] = [],
): GraphIssue {
  return {
    code,
    severity: 'error',
    message,
    portRefs,
    deviceIds: Array.from(new Set(deviceIds)),
  };
}

function nameOf(device?: Device): string {
  return device?.name ?? '?';
}

/**
 * Normalize a persisted graph so that every wire drawn on the canvas is one the
 * evaluator can follow. Unrecoverable wires are removed and reported with the
 * exact port references involved.
 */
export function sanitizeGraph(raw: { devices?: unknown; wires?: unknown }): SanitizeResult {
  const rejected: GraphIssue[] = [];
  const summary: string[] = [];
  const devices: Device[] = [];
  const seenIds = new Set<string>();

  const rawDevices = Array.isArray(raw.devices) ? raw.devices : [];
  rawDevices.forEach((candidate, index) => {
    const device = candidate as Partial<Device> | null;
    if (!device || typeof device !== 'object') {
      rejected.push(issue('invalid-device', `第 ${index + 1} 个器件结构无效，已丢弃。`, [], []));
      return;
    }
    const id = typeof device.id === 'string' && device.id ? device.id : null;
    if (!id) {
      rejected.push(issue('invalid-device', `第 ${index + 1} 个器件缺少 id，已丢弃。`, [], []));
      return;
    }
    if (seenIds.has(id)) {
      rejected.push(issue('invalid-device', `器件 ${id} 重复，后一个已丢弃。`, [{ deviceId: id, portId: '*' }], [id]));
      return;
    }
    if (typeof device.kind !== 'string' || !KINDS.includes(device.kind as DeviceKind)) {
      rejected.push(issue('invalid-device', `器件 ${id} 的类型不受支持，已丢弃。`, [{ deviceId: id, portId: '*' }], [id]));
      return;
    }
    seenIds.add(id);
    const kind = device.kind as DeviceKind;
    const x = Number.isFinite(device.x) ? Number(device.x) : 40;
    const y = Number.isFinite(device.y) ? Number(device.y) : 40;
    devices.push({
      id,
      kind,
      name: typeof device.name === 'string' && device.name.trim() ? device.name : `${DEVICE_DEFINITIONS[kind].label} ${id.slice(-4)}`,
      x,
      y,
      value: kind === 'switch' && device.value === 1 ? 1 : 0,
    });
  });

  const deviceById = new Map(devices.map((device) => [device.id, device]));
  const wires: Wire[] = [];
  const incomingSeen = new Map<string, Wire>();
  const rawWires = Array.isArray(raw.wires) ? raw.wires : [];

  rawWires.forEach((candidate, index) => {
    const wire = candidate as Partial<Wire> | null;
    const label = `第 ${index + 1} 条接线`;
    if (!wire || !wire.from || !wire.to) {
      rejected.push(issue('invalid-port', `${label}结构不完整，已丢弃。`, [], []));
      return;
    }
    const from = wire.from;
    const to = wire.to;
    const fromDevice = deviceById.get(from.deviceId);
    const toDevice = deviceById.get(to.deviceId);
    if (!fromDevice || !toDevice) {
      const missingDevice = !fromDevice ? fromDevice : toDevice;
      const missing = !fromDevice ? from : to;
      rejected.push(issue(
        'invalid-device',
        `${label}引用了${missingDevice ? '' : '已不存在的'}器件 ${missing.deviceId}.${missing.portId}，已移除该接线。`,
        [from, to],
        [missing.deviceId],
      ));
      return;
    }
    const fromPort = findPort(fromDevice, from.portId);
    const toPort = findPort(toDevice, to.portId);
    if (!fromPort || !toPort) {
      const missing = !fromPort ? from : to;
      rejected.push(issue(
        'invalid-port',
        `${label}引用了不存在的端口 ${missing.deviceId}.${missing.portId}，已移除该接线。`,
        [from, to],
        [missing.deviceId],
      ));
      return;
    }
    if (fromPort.direction !== 'out' || toPort.direction !== 'in') {
      rejected.push(issue(
        'direction',
        `${label}方向错误（${nameOf(fromDevice)}.${fromPort.id} → ${nameOf(toDevice)}.${toPort.id}），已移除该接线。`,
        [from, to],
        [from.deviceId, to.deviceId],
      ));
      return;
    }
    const normalized: Wire = {
      id: typeof wire.id === 'string' && wire.id ? wire.id : `${from.deviceId}.${from.portId}>${to.deviceId}.${to.portId}#${index}`,
      from: { deviceId: from.deviceId, portId: from.portId },
      to: { deviceId: to.deviceId, portId: to.portId },
    };
    if (wires.some((existing) => portKey(existing.from) === portKey(from) && portKey(existing.to) === portKey(to))) {
      rejected.push(issue(
        'duplicate-wire',
        `${label}与已有接线重复（${nameOf(fromDevice)}.${fromPort.id} → ${nameOf(toDevice)}.${toPort.id}），已移除。`,
        [from, to],
        [from.deviceId, to.deviceId],
      ));
      return;
    }
    const targetKey = portKey(to);
    const existingSource = incomingSeen.get(targetKey);
    if (existingSource) {
      rejected.push(issue(
        'multi-source',
        `${label}使 ${nameOf(toDevice)}.${toPort.id} 出现多源（${nameOf(deviceById.get(existingSource.from.deviceId))}.${existingSource.from.portId} 与 ${nameOf(fromDevice)}.${fromPort.id}），已保留最早来源并移除本条。`,
        [from, to, existingSource.from],
        [from.deviceId, to.deviceId, existingSource.from.deviceId],
      ));
      return;
    }
    incomingSeen.set(targetKey, normalized);
    wires.push(normalized);
  });

  // Remove wires that close feedback cycles, one at a time, until evaluable.
  const graph: DeviceGraph = { devices, wires };
  for (let guard = 0; guard < 64; guard += 1) {
    if (topologicalOrder(graph) !== null) break;
    const cycleWires = findCycleWires(graph);
    if (!cycleWires || cycleWires.length === 0) break;
    const closing = cycleWires[cycleWires.length - 1];
    const fromDevice = deviceById.get(closing.from.deviceId);
    const toDevice = deviceById.get(closing.to.deviceId);
    const cycleNames = cycleWires.map(
      (wire) => `${nameOf(deviceById.get(wire.from.deviceId))}.${wire.from.portId} → ${nameOf(deviceById.get(wire.to.deviceId))}.${wire.to.portId}`,
    );
    rejected.push(issue(
      'cycle',
      `载入的接线含反馈环（${cycleNames.join('；')}）；已移除最末一段 ${nameOf(fromDevice)}.${closing.from.portId} → ${nameOf(toDevice)}.${closing.to.portId}，确保画面接线与求值一致。`,
      [closing.from, closing.to],
      [closing.from.deviceId, closing.to.deviceId],
    ));
    graph.wires = graph.wires.filter((wire) => wire.id !== closing.id);
  }

  const cycleFree = topologicalOrder(graph) !== null;

  for (const device of devices) {
    const def = DEVICE_DEFINITIONS[device.kind];
    const floating = def.inputs.filter(
      (port) => !graph.wires.some((wire) => wire.to.deviceId === device.id && wire.to.portId === port.id),
    );
    if (floating.length > 0) {
      summary.push(`${device.name} 的 ${floating.map((port) => port.id).join('、')} 悬空，按 X`);
    }
  }

  if (!cycleFree) {
    rejected.push(issue('cycle', '仍存在无法移除的反馈环；已停止求值，请重新接线。', [], []));
  }

  if (rejected.length > 0) {
    summary.unshift(`打开工程时修复了 ${rejected.length} 处问题，只保留可求值的接线。`);
  }

  return { graph, rejected, summary, evaluable: cycleFree };
}

/** Extract a concrete cycle as an ordered list of wires, last one closing it. */
function findCycleWires(graph: DeviceGraph): Wire[] | null {
  const edges: Array<{ from: string; to: string; wire: Wire }> = graph.wires
    .filter((wire) => wire.from.deviceId !== undefined && wire.to.deviceId !== undefined)
    .map((wire) => ({ from: wire.from.deviceId, to: wire.to.deviceId, wire }));
  const adjacency = new Map<string, Array<{ to: string; wire: Wire }>>();
  for (const edge of edges) {
    if (!adjacency.has(edge.from)) adjacency.set(edge.from, []);
    adjacency.get(edge.from)!.push({ to: edge.to, wire: edge.wire });
  }

  for (const start of graph.devices.map((device) => device.id)) {
    const path: Array<{ node: string; via: Wire }> = [];
    const visited = new Set<string>();
    const walk = (node: string): Wire[] | null => {
      for (const edge of adjacency.get(node) ?? []) {
        if (edge.to === start) {
          return [...path.map((step) => step.via), edge.wire];
        }
        if (visited.has(edge.to)) continue;
        visited.add(edge.to);
        path.push({ node: edge.to, via: edge.wire });
        const found = walk(edge.to);
        if (found) return found;
        path.pop();
      }
      return null;
    };
    const found = walk(start);
    if (found) return found;
  }
  return null;
}
