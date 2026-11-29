import { describe, expect, it } from 'vitest';
import { andSignals, notSignal, orSignals } from '../src/engine/signal';
import { demoGraph } from '../src/model/document';
import { evaluateFull, evaluateIncremental, evaluateGraph, explainUnknown } from '../src/engine/evaluate';
import { addWire, removeWire, removeDevice, topologicalOrder } from '../src/engine/graph';
import { sanitizeGraph } from '../src/engine/sanitize';
import type { DeviceGraph, Signal } from '../src/model/types';

function allCombos(): Array<[Signal, Signal]> {
  const signals: Signal[] = [0, 1, 'X'];
  return signals.flatMap((a) => signals.map((b) => [a, b] as [Signal, Signal]));
}

describe('三值逻辑真值', () => {
  it('与门：遇 0 得 0，双 1 得 1，其余 X', () => {
    for (const [a, b] of allCombos()) {
      const expected = a === 0 || b === 0 ? 0 : a === 1 && b === 1 ? 1 : 'X';
      expect(andSignals([a, b])).toBe(expected);
    }
  });

  it('或门：遇 1 得 1，双 0 得 0，其余 X', () => {
    for (const [a, b] of allCombos()) {
      const expected = a === 1 || b === 1 ? 1 : a === 0 && b === 0 ? 0 : 'X';
      expect(orSignals([a, b])).toBe(expected);
    }
  });

  it('非门：0→1、1→0、X→X', () => {
    expect(notSignal(0)).toBe(1);
    expect(notSignal(1)).toBe(0);
    expect(notSignal('X')).toBe('X');
  });

  it('样例求值不使用预置真值表：改变开关会改变读数', () => {
    const graph = demoGraph();
    const before = evaluateGraph(graph);
    expect(before['and-l'].output).toBe(1);
    expect(before['not-r'].output).toBe(1);
    expect(before['probe-p'].display).toBe(1);

    const rightOff: DeviceGraph = {
      ...graph,
      devices: graph.devices.map((device) =>
        device.id === 'sw-r' ? { ...device, value: 1 } : device,
      ),
    };
    expect(evaluateGraph(rightOff)['not-r'].output).toBe(0);
    expect(evaluateGraph(rightOff)['probe-p'].display).toBe(0);

    const leftOff: DeviceGraph = {
      ...graph,
      devices: graph.devices.map((device) =>
        device.id === 'sw-l' ? { ...device, value: 0 } : device,
      ),
    };
    expect(evaluateGraph(leftOff)['and-l'].output).toBe(0);
    expect(evaluateGraph(leftOff)['probe-p'].display).toBe(0);
  });
});

describe('全图重算与增量传播范围', () => {
  it('全图重算按拓扑顺序拜访每个器件且只拜访一次', () => {
    const run = evaluateFull(demoGraph());
    expect(run.run.mode).toBe('full');
    expect(run.run.visited).toHaveLength(demoGraph().devices.length);
    expect(new Set(run.run.visited).size).toBe(run.run.visited.length);
    expect(topologicalOrder(demoGraph())).not.toBeNull();
  });

  it('改左侧只重算左支路与汇合下游，不访问右侧支路', () => {
    const graph = demoGraph();
    const previous = evaluateGraph(graph);
    const next: DeviceGraph = {
      ...graph,
      devices: graph.devices.map((device) =>
        device.id === 'sw-l' ? { ...device, value: 0 } : device,
      ),
    };
    const result = evaluateIncremental(next, previous, [
      { deviceId: 'sw-l', reason: '开关1 1→0' },
    ], '改左侧');
    expect(result.run.visited).toContain('sw-l');
    expect(result.run.visited).toContain('and-l');
    expect(result.run.visited).toContain('gate-final');
    expect(result.run.visited).toContain('probe-p');
    expect(result.run.visited).not.toContain('not-r');
    expect(result.run.visited).not.toContain('sw-r');
    expect(result.run.untouched).toContain('not-r');
    expect(result.values['not-r'].output).toBe(previous['not-r'].output);
    expect(result.values['probe-p'].display).toBe(0);
  });

  it('改右侧只重算右侧与汇合下游，左侧保持', () => {
    const graph = demoGraph();
    const previous = evaluateGraph(graph);
    const next: DeviceGraph = {
      ...graph,
      devices: graph.devices.map((device) =>
        device.id === 'sw-r' ? { ...device, value: 1 } : device,
      ),
    };
    const result = evaluateIncremental(next, previous, [
      { deviceId: 'sw-r', reason: '开关3 0→1' },
    ], '改右侧');
    expect(result.run.visited).toEqual(expect.arrayContaining(['sw-r', 'not-r', 'gate-final', 'probe-p']));
    expect(result.run.visited).not.toContain('and-l');
    expect(result.run.visited).not.toContain('sw-l');
    expect(result.values['probe-p'].display).toBe(0);
  });

  it('两路同时变：汇合门只拜访一次', () => {
    const graph = demoGraph();
    const previous = evaluateGraph(graph);
    const next: DeviceGraph = {
      ...graph,
      devices: graph.devices.map((device) =>
        device.id === 'sw-l' || device.id === 'sw-r'
          ? { ...device, value: device.value === 1 ? 0 : 1 }
          : device,
      ),
    };
    const result = evaluateIncremental(next, previous, [
      { deviceId: 'sw-l', reason: '同时改左' },
      { deviceId: 'sw-r', reason: '同时改右' },
    ], '两路同时变');
    expect(result.run.visited.filter((id) => id === 'gate-final')).toHaveLength(1);
    expect(result.run.visited.filter((id) => id === 'probe-p')).toHaveLength(1);
    expect(result.values['probe-p'].display).toBe(0);
  });

  it('悬空输入按 X，与门遇 0 仍得 0', () => {
    const graph = removeWire(demoGraph(), 'w-5');
    const values = evaluateGraph(graph);
    expect(values['gate-final'].inputs[1].floating).toBe(true);
    expect(values['gate-final'].inputs[1].signal).toBe('X');
    expect(values['and-l'].output).toBe(1);
    expect(values['gate-final'].output).toBe('X');
    expect(values['probe-p'].display).toBe('X');
    const notes = explainUnknown(graph, values, 'probe-p');
    expect(notes.some((n) => n.includes('悬空'))).toBe(true);

    const zero: DeviceGraph = {
      ...graph,
      devices: graph.devices.map((d) => (d.id === 'sw-l' ? { ...d, value: 0 } : d)),
    };
    const zeroValues = evaluateGraph(zero);
    expect(zeroValues['and-l'].output).toBe(0);
    expect(zeroValues['probe-p'].display).toBe(0);
  });
});

describe('接线守卫', () => {
  it('拒绝方向错误并保留原图', () => {
    const graph = demoGraph();
    const result = addWire(graph, { deviceId: 'and-l', portId: 'a' }, { deviceId: 'gate-final', portId: 'b' }, 'w-x');
    expect(result.ok).toBe(false);
    expect(result.issues[0].code).toBe('direction');
    expect(result.graph.wires).toHaveLength(graph.wires.length);
    expect(result.issues[0].portRefs.length).toBeGreaterThan(0);
  });

  it('拒绝重复接线', () => {
    const graph = demoGraph();
    const result = addWire(graph, { deviceId: 'sw-l', portId: 'q' }, { deviceId: 'and-l', portId: 'b' }, 'w-dup');
    expect(result.ok).toBe(false);
    expect(result.issues[0].code).toBe('duplicate-wire');
  });

  it('拒绝输入多源', () => {
    const graph = demoGraph();
    const result = addWire(graph, { deviceId: 'sw-r', portId: 'q' }, { deviceId: 'gate-final', portId: 'b' }, 'w-multi');
    expect(result.ok).toBe(false);
    expect(result.issues[0].code).toBe('multi-source');
    expect(result.issues[0].portRefs.some((ref) => ref.deviceId === 'gate-final' && ref.portId === 'b')).toBe(true);
  });

  it('拒绝反馈环并在错误里给出环路端口', () => {
    const graph = removeWire(demoGraph(), 'w-2');
    const result = addWire(graph, { deviceId: 'gate-final', portId: 'q' }, { deviceId: 'and-l', portId: 'a' }, 'w-loop');
    expect(result.ok).toBe(false);
    expect(result.issues[0].code).toBe('cycle');
    expect(result.issues[0].portRefs.length).toBeGreaterThan(0);
    expect(result.graph.wires).toHaveLength(graph.wires.length);
  });

  it('扇出：同一输出可以驱动多个输入，但每个输入仍需单源', () => {
    const graph: DeviceGraph = {
      devices: [
        { id: 'f-sw', kind: 'switch', name: '扇出开关', x: 40, y: 100, value: 1 },
        { id: 'f-g', kind: 'or', name: '扇出或门', x: 240, y: 80, value: 0 },
        { id: 'f-p', kind: 'probe', name: '扇出探针', x: 440, y: 70, value: 0 },
      ],
      wires: [],
    };
    const a = addWire(graph, { deviceId: 'f-sw', portId: 'q' }, { deviceId: 'f-g', portId: 'a' }, 'w-fa');
    expect(a.ok).toBe(true);
    const b = addWire(a.graph, { deviceId: 'f-sw', portId: 'q' }, { deviceId: 'f-g', portId: 'b' }, 'w-fb');
    expect(b.ok).toBe(true);
    const c = addWire(b.graph, { deviceId: 'f-g', portId: 'q' }, { deviceId: 'f-p', portId: 'a' }, 'w-fc');
    expect(c.ok).toBe(true);
    const values = evaluateGraph(c.graph);
    expect(values['f-p'].display).toBe(1);
    const other: DeviceGraph = {
      ...c.graph,
      devices: [...c.graph.devices, { id: 'f-sw2', kind: 'switch', name: '扇出开关2', x: 40, y: 300, value: 0 }],
    };
    const multi = addWire(other, { deviceId: 'f-sw2', portId: 'q' }, { deviceId: 'f-g', portId: 'a' }, 'w-fd');
    expect(multi.ok).toBe(false);
    expect(multi.issues[0].code).toBe('multi-source');
  });
});

describe('删除与快照', () => {
  it('删除器件同时清除它的接线，探针输入悬空', () => {
    const graph = removeDevice(demoGraph(), 'not-r');
    expect(graph.wires.every((w) => w.from.deviceId !== 'not-r' && w.to.deviceId !== 'not-r')).toBe(true);
    const values = evaluateGraph(graph);
    expect(values['gate-final'].inputs[1].floating).toBe(true);
    expect(values['probe-p'].display).toBe('X');
  });
});

describe('重开工程校正', () => {
  it('载入时移除坏线并保持求值一致', () => {
    const raw = {
      devices: [
        { id: 's', kind: 'switch', name: '开关R', x: 40, y: 60, value: 1 },
        { id: 'n1', kind: 'not', name: '非门R1', x: 220, y: 40, value: 0 },
        { id: 'n2', kind: 'not', name: '非门R2', x: 400, y: 40, value: 0 },
      ],
      wires: [
        { id: 'ok-1', from: { deviceId: 's', portId: 'q' }, to: { deviceId: 'n1', portId: 'a' } },
        { id: 'ok-2', from: { deviceId: 'n1', portId: 'q' }, to: { deviceId: 'n2', portId: 'a' } },
        { id: 'bad-cycle', from: { deviceId: 'n2', portId: 'q' }, to: { deviceId: 'n1', portId: 'a' } },
        { id: 'bad-dup', from: { deviceId: 's', portId: 'q' }, to: { deviceId: 'n1', portId: 'a' } },
        { id: 'bad-port', from: { deviceId: 'n1', portId: 'zz' }, to: { deviceId: 'n2', portId: 'a' } },
        { id: 'bad-dir', from: { deviceId: 'n1', portId: 'a' }, to: { deviceId: 'n2', portId: 'q' } },
        { id: 'bad-dev', from: { deviceId: 'ghost', portId: 'q' }, to: { deviceId: 'n2', portId: 'a' } },
      ],
    };
    const result = sanitizeGraph(raw);
    expect(result.evaluable).toBe(true);
    expect(result.graph.wires.map((w) => w.id).sort()).toEqual(['ok-1', 'ok-2']);
    expect(result.rejected.every((entry) => entry.portRefs.length > 0)).toBe(true);
    const values = evaluateGraph(result.graph);
    expect(values['n2'].output).toBe(1);
    expect(topologicalOrder(result.graph)).not.toBeNull();
  });
});
