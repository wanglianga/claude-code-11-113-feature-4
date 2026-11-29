import { describe, expect, it } from 'vitest';
import { benchReducer, initialState } from '../src/state/bench';
import { demoGraph } from '../src/model/document';
import { evaluateFull } from '../src/engine/evaluate';

function boot() {
  const graph = demoGraph();
  const full = evaluateFull(graph);
  return initialState(graph, [], full.values, full.run);
}

describe('实验台 reducer', () => {
  it('改左侧后状态里的未拜访集合是独立右支路', () => {
    const state = benchReducer(boot(), { type: 'toggle-switch', deviceId: 'sw-l' });
    expect(state.run.mode).toBe('incremental');
    expect(state.run.untouched).toEqual(expect.arrayContaining(['sw-r', 'not-r']));
    expect(state.run.visited).toEqual(expect.arrayContaining(['sw-l', 'and-l', 'gate-final', 'probe-p']));
    expect(state.values['probe-p'].display).toBe(0);
  });

  it('撤销直接还原稳定值且标注快照恢复', () => {
    let state = boot();
    state = benchReducer(state, { type: 'delete-wire', wireId: 'w-5' });
    expect(state.values['probe-p'].display).toBe('X');
    state = benchReducer(state, { type: 'undo' });
    expect(state.run.mode).toBe('restore');
    expect(state.values['probe-p'].display).toBe(1);
    expect(state.flat.graph.wires.some((wire) => wire.id === 'w-5')).toBe(true);
    state = benchReducer(state, { type: 'redo' });
    expect(state.values['probe-p'].display).toBe('X');
  });

  it('拖动只改布局，不重算也不改接线', () => {
    let state = boot();
    const wiresBefore = state.flat.graph.wires.length;
    state = benchReducer(state, { type: 'move-device', deviceId: 'gate-final', x: 600, y: 420 });
    expect(state.flat.graph.wires.length).toBe(wiresBefore);
    expect(state.run.mode).toBe('none');
    expect(state.values['probe-p'].display).toBe(1);
    const moved = state.flat.graph.devices.find((device) => device.id === 'gate-final');
    expect(moved?.x).toBe(600);
    expect(moved?.y).toBe(420);
  });

  it('同时拨动两个开关时探针只取最终稳定值', () => {
    let state = boot();
    state = benchReducer(state, { type: 'toggle-many', deviceIds: ['sw-l', 'sw-r'] });
    expect(state.run.visited.filter((id) => id === 'gate-final')).toHaveLength(1);
    expect(state.values['probe-p'].display).toBe(0);
  });

  it('非法接线被拒绝时保留原图并给出端口错误', () => {
    const state = benchReducer(boot(), {
      type: 'connect',
      from: { deviceId: 'and-l', portId: 'a' },
      to: { deviceId: 'gate-final', portId: 'b' },
    });
    expect(state.flat.graph.wires).toHaveLength(demoGraph().wires.length);
    expect(state.error?.code).toBe('direction');
    expect(state.error?.portRefs.length).toBeGreaterThan(0);
  });

  it('删除器件清除接线并让下游输入悬空', () => {
    let state = boot();
    state = benchReducer(state, { type: 'delete-device', deviceId: 'not-r' });
    expect(state.flat.graph.devices.some((device) => device.id === 'not-r')).toBe(false);
    expect(state.flat.graph.wires.some((wire) => wire.to.deviceId === 'not-r' || wire.from.deviceId === 'not-r')).toBe(false);
    expect(state.values['gate-final'].inputs[1].floating).toBe(true);
    expect(state.values['probe-p'].display).toBe('X');
  });

  it('切换到全图模式后每次改动都拜访所有器件', () => {
    let state = benchReducer(boot(), { type: 'set-mode', mode: 'full' });
    state = benchReducer(state, { type: 'toggle-switch', deviceId: 'sw-l' });
    expect(state.run.mode).toBe('full');
    expect(state.run.visited).toHaveLength(state.flat.graph.devices.length);
    expect(state.run.untouched).toHaveLength(0);
  });

  it('新增接线后汇合门与探针只各拜访一次', () => {
    let state = boot();
    state = benchReducer(state, { type: 'delete-wire', wireId: 'w-5' });
    state = benchReducer(state, {
      type: 'connect',
      from: { deviceId: 'not-r', portId: 'q' },
      to: { deviceId: 'gate-final', portId: 'b' },
    });
    expect(state.run.visited.filter((id) => id === 'gate-final')).toHaveLength(1);
    expect(state.run.visited.filter((id) => id === 'probe-p')).toHaveLength(1);
    // 重连后：与门1 = 1、非门1 = 1 → 汇合与门 = 1
    expect(state.values['probe-p'].display).toBe(1);
  });
});
