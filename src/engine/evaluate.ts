import { DEVICE_DEFINITIONS } from '../model/devices';
import type { Device, DeviceGraph, DeviceKind, PortRef, Signal } from '../model/types';
import { andSignals, notSignal, orSignals } from './signal';
import { buildGraphIndex, topologicalOrder } from './graph';

export interface InputReadout {
  portId: string;
  label: string;
  signal: Signal;
  /** Source output port when wired; null when floating. */
  source: PortRef | null;
  floating: boolean;
}

export interface DeviceValue {
  deviceId: string;
  kind: DeviceKind;
  inputs: InputReadout[];
  /** Switch/gate output; null for probes. */
  output: Signal | null;
  /** Probe reading, or output for everything else. */
  display: Signal | null;
}

export type ValueMap = Record<string, DeviceValue>;

export interface EvalStep {
  deviceId: string;
  name: string;
  kind: DeviceKind;
  inputs: InputReadout[];
  output: Signal | null;
  display: Signal | null;
  previousOutput: Signal | null | undefined;
  previousDisplay: Signal | null | undefined;
  changed: boolean;
  isSeed: boolean;
  reasons: string[];
  basis: string;
}

export type EvalMode = 'full' | 'incremental' | 'restore' | 'none';

export interface EvalRun {
  mode: EvalMode;
  reason: string;
  seeds: string[];
  visited: string[];
  changed: string[];
  steps: EvalStep[];
  totalDevices: number;
  /** Devices not visited in incremental mode (independent branches). */
  untouched: string[];
}

export function signalLabel(signal: Signal): string {
  return signal === 'X' ? 'X' : String(signal);
}

export function deviceOutput(kind: DeviceKind, deviceValue: 0 | 1, inputSignals: Signal[]): Signal | null {
  switch (kind) {
    case 'switch':
      return deviceValue;
    case 'and':
      return andSignals(inputSignals.length >= 2 ? inputSignals : ['X', 'X']);
    case 'or':
      return orSignals(inputSignals.length >= 2 ? inputSignals : ['X', 'X']);
    case 'not':
      return notSignal(inputSignals[0] ?? 'X');
    case 'probe':
      return null;
    default:
      return null;
  }
}

export function basisFor(device: Device, inputs: Signal[]): string {
  const text = inputs.map(signalLabel);
  switch (device.kind) {
    case 'switch':
      return `开关值 = ${device.value}`;
    case 'and':
      if (inputs.some((signal) => signal === 0)) return `输入 ${text.join('、')}，遇 0 → 0`;
      if (inputs.every((signal) => signal === 1)) return `输入 ${text.join('、')}，双 1 → 1`;
      return `输入 ${text.join('、')}，无 0 且有 X → X`;
    case 'or':
      if (inputs.some((signal) => signal === 1)) return `输入 ${text.join('、')}，遇 1 → 1`;
      if (inputs.every((signal) => signal === 0)) return `输入 ${text.join('、')}，双 0 → 0`;
      return `输入 ${text.join('、')}，无 1 且有 X → X`;
    case 'not':
      if (inputs[0] === 'X') return '输入 X，非门保留 X';
      return `输入 ${text[0]}，取反 → ${inputs[0] === 0 ? 1 : 0}`;
    case 'probe':
      return `探针读取稳定值 ${text[0] ?? 'X'}`;
    default:
      return '';
  }
}

function readInputs(
  device: Device,
  incoming: ReturnType<typeof buildGraphIndex>['incoming'],
  values: ValueMap,
): InputReadout[] {
  const def = DEVICE_DEFINITIONS[device.kind];
  return def.inputs.map((port) => {
    const wire = incoming.get(`${device.id}:${port.id}`)?.[0];
    if (!wire) {
      return { portId: port.id, label: port.label, signal: 'X' as const, source: null, floating: true };
    }
    const sourceValue = values[wire.from.deviceId];
    return {
      portId: port.id,
      label: port.label,
      signal: sourceValue?.output ?? ('X' as const),
      source: wire.from,
      floating: false,
    };
  });
}

function makeStep(
  device: Device,
  inputs: InputReadout[],
  output: Signal | null,
  previous: DeviceValue | undefined,
  isSeed: boolean,
  reasons: string[],
): EvalStep {
  const display: Signal | null = device.kind === 'probe' ? (inputs[0]?.signal ?? 'X') : output;
  const previousDisplay =
    previous === undefined
      ? undefined
      : device.kind === 'probe'
        ? (previous.inputs[0]?.signal ?? 'X')
        : previous.output;
  const inputChanged = previous
    ? inputs.some((input, index) => previous.inputs[index]?.signal !== input.signal)
      || previous.inputs.length !== inputs.length
    : true;
  const changed = previous === undefined || previousDisplay !== display || inputChanged;
  return {
    deviceId: device.id,
    name: device.name,
    kind: device.kind,
    inputs,
    output,
    display,
    previousOutput: previous?.output,
    previousDisplay,
    changed,
    isSeed,
    reasons,
    basis: basisFor(device, inputs.map((input) => input.signal)),
  };
}

function runFromValues(
  graph: DeviceGraph,
  mode: EvalMode,
  reason: string,
  seeds: string[],
  visited: string[],
  steps: EvalStep[],
): EvalRun {
  const touched = new Set(visited);
  const changed = steps.filter((step) => step.changed).map((step) => step.deviceId);
  return {
    mode,
    reason,
    seeds,
    visited,
    changed,
    steps,
    totalDevices: graph.devices.length,
    untouched: graph.devices.filter((device) => !touched.has(device.id)).map((device) => device.id),
  };
}

/** Recompute every device in topological order. */
export function evaluateFull(
  graph: DeviceGraph,
  previous: ValueMap = {},
  reason = '按拓扑顺序全图重算',
): { run: EvalRun; values: ValueMap } {
  const topo = topologicalOrder(graph);
  if (!topo) {
    return {
      run: {
        mode: 'none',
        reason: `${reason}：图中存在环，已停止求值`,
        seeds: [],
        visited: [],
        changed: [],
        steps: [],
        totalDevices: graph.devices.length,
        untouched: graph.devices.map((device) => device.id),
      },
      values: {},
    };
  }
  const incoming = buildGraphIndex(graph).incoming;
  const deviceById = new Map(graph.devices.map((device) => [device.id, device]));
  const values: ValueMap = {};
  const steps: EvalStep[] = [];
  for (const id of topo) {
    const device = deviceById.get(id)!;
    const inputs = readInputs(device, incoming, values);
    const output = deviceOutput(device.kind, device.value, inputs.map((input) => input.signal));
    const display = device.kind === 'probe' ? (inputs[0]?.signal ?? 'X') : output;
    values[id] = { deviceId: id, kind: device.kind, inputs, output, display };
    steps.push(makeStep(device, inputs, output, previous[id], false, ['全图重算']));
  }
  return { run: runFromValues(graph, 'full', reason, [], topo, steps), values };
}

/** Convenience: just the stable values. */
export function evaluateGraph(graph: DeviceGraph): ValueMap {
  return evaluateFull(graph).values;
}

export interface PropagationSeed {
  deviceId: string;
  reason: string;
}

/**
 * Propagate only downstream of the seeds. Devices on unaffected branches keep
 * their previous value and are reported in `untouched`.
 */
export function evaluateIncremental(
  graph: DeviceGraph,
  previous: ValueMap,
  seeds: PropagationSeed[],
  reason: string,
  options: { force?: boolean; mode?: EvalMode } = {},
): { run: EvalRun; values: ValueMap } {
  const topo = topologicalOrder(graph);
  if (!topo) {
    return {
      run: {
        mode: 'none',
        reason: `${reason}：图中存在环，已停止求值`,
        seeds: seeds.map((seed) => seed.deviceId),
        visited: [],
        changed: [],
        steps: [],
        totalDevices: graph.devices.length,
        untouched: graph.devices.map((device) => device.id),
      },
      values: previous,
    };
  }
  const deviceById = new Map(graph.devices.map((device) => [device.id, device]));
  const index = buildGraphIndex(graph);

  const values: ValueMap = {};
  for (const device of graph.devices) {
    const prior = previous[device.id];
    if (prior && prior.kind === device.kind) values[device.id] = prior;
  }

  const adjacency = new Map<string, string[]>();
  for (const device of graph.devices) adjacency.set(device.id, []);
  for (const wire of graph.wires) {
    if (adjacency.has(wire.from.deviceId) && adjacency.has(wire.to.deviceId)) {
      adjacency.get(wire.from.deviceId)!.push(wire.to.deviceId);
    }
  }

  const reachable = new Set<string>();
  const queue: string[] = [];
  for (const seed of seeds) {
    if (deviceById.has(seed.deviceId) && !reachable.has(seed.deviceId)) {
      reachable.add(seed.deviceId);
      queue.push(seed.deviceId);
    }
  }
  while (queue.length > 0) {
    const id = queue.shift()!;
    for (const next of adjacency.get(id) ?? []) {
      if (!reachable.has(next)) {
        reachable.add(next);
        queue.push(next);
      }
    }
  }

  const orderIndex = new Map(topo.map((id, position) => [id, position]));
  const affected = Array.from(reachable).sort(
    (a, b) => (orderIndex.get(a) ?? 0) - (orderIndex.get(b) ?? 0),
  );
  const seedMap = new Map(seeds.map((seed) => [seed.deviceId, seed.reason]));
  const changedOutputs = new Set<string>();

  const visited: string[] = [];
  const steps: EvalStep[] = [];

  for (const id of affected) {
    const device = deviceById.get(id)!;
    const previousValue = previous[id];
    const seedReason = seedMap.get(id);
    const upstreamChanged = DEVICE_DEFINITIONS[device.kind].inputs.some((port) =>
      (index.incoming.get(`${id}:${port.id}`) ?? []).some((wire) => changedOutputs.has(wire.from.deviceId)),
    );

    if (!options.force && seedReason === undefined && previousValue !== undefined && !upstreamChanged) {
      continue;
    }

    const inputs = readInputs(device, index.incoming, values);
    const output = deviceOutput(device.kind, device.value, inputs.map((input) => input.signal));
    const display = device.kind === 'probe' ? (inputs[0]?.signal ?? 'X') : output;

    const reasons: string[] = [];
    if (seedReason) reasons.push(seedReason);
    for (const input of inputs) {
      if (!input.source) continue;
      const oldInput = previousValue?.inputs.find((entry) => entry.portId === input.portId);
      if (!oldInput) {
        reasons.push(`输入 ${input.label} 新接入 ${signalLabel(input.signal)}`);
      } else if (oldInput.signal !== input.signal) {
        const sourceName = deviceById.get(input.source.deviceId)?.name ?? '?';
        reasons.push(
          `上游 ${sourceName}.${input.source.portId} ${signalLabel(oldInput.signal)}→${signalLabel(input.signal)}`,
        );
      } else if (oldInput.source?.deviceId !== input.source.deviceId) {
        const sourceName = deviceById.get(input.source.deviceId)?.name ?? '?';
        reasons.push(`输入 ${input.label} 改接自 ${sourceName}.${input.source.portId}（值同为 ${signalLabel(input.signal)}）`);
      }
    }
    if (reasons.length === 0) reasons.push('上游确认');

    const step = makeStep(device, inputs, output, previousValue, seedReason !== undefined, reasons);
    values[id] = { deviceId: id, kind: device.kind, inputs, output, display };
    visited.push(id);
    steps.push(step);
    if (output !== null) {
      const oldOutput = previousValue?.output;
      if (previousValue === undefined || oldOutput !== output) changedOutputs.add(id);
    }
  }

  return {
    run: runFromValues(
      graph,
      options.mode ?? 'incremental',
      reason,
      seeds.map((seed) => seed.deviceId),
      visited,
      steps,
    ),
    values,
  };
}

export function pruneValues(graph: DeviceGraph, values: ValueMap): ValueMap {
  const next: ValueMap = {};
  for (const device of graph.devices) {
    if (values[device.id]) next[device.id] = values[device.id];
  }
  return next;
}

export interface BasisNode {
  deviceId: string;
  name: string;
  kind: DeviceKind;
  signal: Signal | null;
  rule: string;
  input?: InputReadout;
  children: BasisNode[];
  cycle: boolean;
}

/** Expand the derivation of one device's stable value, recursively upstream. */
export function buildBasis(
  graph: DeviceGraph,
  values: ValueMap,
  deviceId: string,
): BasisNode | null {
  const device = graph.devices.find((candidate) => candidate.id === deviceId);
  if (!device) return null;
  const seen = new Set<string>();

  const visit = (id: string, input?: InputReadout, depth = 0): BasisNode | null => {
    const current = graph.devices.find((candidate) => candidate.id === id);
    const currentValue = values[id];
    if (!current || !currentValue) return null;
    const cycle = seen.has(id) || depth > 40;
    const node: BasisNode = {
      deviceId: id,
      name: current.name,
      kind: current.kind,
      signal: current.kind === 'probe' ? (currentValue.inputs[0]?.signal ?? 'X') : currentValue.output,
      rule: basisFor(current, currentValue.inputs.map((entry) => entry.signal)),
      input,
      children: [],
      cycle,
    };
    if (cycle) return node;
    seen.add(id);
    for (const entry of currentValue.inputs) {
      if (!entry.source) continue;
      const child = visit(entry.source.deviceId, entry, depth + 1);
      if (child) node.children.push(child);
    }
    seen.delete(id);
    return node;
  };

  return visit(deviceId);
}

/** Human-readable explanation for an X at a probe. */
export function explainUnknown(
  graph: DeviceGraph,
  values: ValueMap,
  deviceId: string,
): string[] {
  const basis = buildBasis(graph, values, deviceId);
  if (!basis) return ['器件不存在，无法解释'];
  if (basis.signal !== 'X' && !basis.children.some((child) => child.signal === 'X')) {
    return ['当前没有未知值'];
  }
  const notes: string[] = [];
  const walk = (node: BasisNode, depth: number) => {
    if (depth > 8) return;
    const value = values[node.deviceId];
    const floatingInputs = value?.inputs.filter((input) => input.floating) ?? [];
    if (node.kind === 'probe' && node.signal === 'X') {
      if (floatingInputs.length > 0) {
        notes.push(`${node.name}：输入 ${floatingInputs.map((input) => input.label).join('、')} 悬空，按 X（不是求值失败）`);
      } else {
        notes.push(`${node.name} 读到 X，来自上游 ${node.children.map((child) => child.name).join('、')}`);
      }
    }
    if (node.kind !== 'probe' && node.signal === 'X' && node.kind !== 'switch') {
      notes.push(`${node.name} 输出 X —— ${node.rule}`);
      for (const input of floatingInputs) {
        notes.push(`${node.name}.${input.label} 端口悬空（未接线），按 X 参与运算`);
      }
      if (node.children.length === 0 && floatingInputs.length === 0) {
        notes.push(`${node.name}：无输入，按 X`);
      }
    }
    node.children.forEach((child) => walk(child, depth + 1));
  };
  walk(basis, 0);
  return notes.length > 0 ? notes : ['未知值来自悬空输入'];
}

export function emptyRun(graph: DeviceGraph, reason: string): EvalRun {
  return {
    mode: 'none',
    reason,
    seeds: [],
    visited: [],
    changed: [],
    steps: [],
    totalDevices: graph.devices.length,
    untouched: graph.devices.map((device) => device.id),
  };
}
