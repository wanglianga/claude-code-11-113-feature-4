import { beforeEach, describe, expect, it } from 'vitest';
import 'fake-indexeddb/auto';
import { deleteProject, listProjects, loadProject, saveProject } from '../src/storage/db';
import { demoGraph, documentOf } from '../src/model/document';
import { evaluateFull } from '../src/engine/evaluate';
import { isPrimitiveDevice } from '../src/model/types';
import { sanitizeHierarchical } from '../src/engine/sanitize-hier';
import { flattenCircuit } from '../src/engine/flatten';
import { halfAdderModule } from '../src/model/moduleSamples';
import type { HierGraph } from '../src/model/types';

function freshDoc(id: string, name: string) {
  const graph = demoGraph();
  const full = evaluateFull(graph);
  const doc = documentOf(graph, name, id);
  return { doc: { ...doc, devices: graph.devices, wires: graph.wires }, values: full.values };
}

describe('IndexedDB 工程存储', () => {
  beforeEach(async () => {
    for (const project of await listProjects()) {
      await deleteProject(project.id);
    }
  });

  it('保存后可列出并原样载入', async () => {
    const { doc } = freshDoc('p-1', '测试工程');
    await saveProject(doc);
    const list = await listProjects();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: 'p-1', name: '测试工程', deviceCount: 7, wireCount: 6 });
    const loaded = await loadProject('p-1');
    expect(loaded?.wires).toHaveLength(6);
    const sw = loaded?.devices.find((device) => device.id === 'sw-r');
    expect(sw && isPrimitiveDevice(sw) ? sw.value : undefined).toBe(0);
  });

  it('覆盖保存保留 createdAt 并刷新 updatedAt', async () => {
    const { doc } = freshDoc('p-2', '覆盖测试');
    await saveProject(doc);
    const first = await loadProject('p-2');
    const again = { ...doc, name: '覆盖后的名字' };
    await saveProject(again);
    const second = await loadProject('p-2');
    expect(second?.createdAt).toBe(first?.createdAt);
    expect(second?.updatedAt).toBeGreaterThanOrEqual(first!.updatedAt);
    expect(second?.name).toBe('覆盖后的名字');
  });

  it('删除后列表与载入都为 empty', async () => {
    const { doc } = freshDoc('p-3', '删除测试');
    await saveProject(doc);
    await deleteProject('p-3');
    expect(await listProjects()).toHaveLength(0);
    expect(await loadProject('p-3')).toBeNull();
  });

  it('模块工程保存后重开仍保留定义、实例私有状态与接线', async () => {
    const modules = [halfAdderModule()];
    const hier: HierGraph = {
      devices: [
        { id: 'a1', kind: 'switch', name: 'A1', x: 0, y: 0, value: 1 },
        { id: 'b1', kind: 'switch', name: 'B1', x: 0, y: 60, value: 0 },
        {
          id: 'ha1', kind: 'module', name: '半加器一', x: 300, y: 100,
          moduleId: 'mod-half-adder', moduleVersion: 1, switchValues: {},
        },
      ],
      wires: [
        { id: 't1', from: { deviceId: 'a1', portId: 'q' }, to: { deviceId: 'ha1', portId: 'p0' } },
        { id: 't2', from: { deviceId: 'b1', portId: 'q' }, to: { deviceId: 'ha1', portId: 'p1' } },
      ],
    };
    const doc = documentOf(hier, '模块工程', 'p-mod', modules);
    await saveProject(doc);

    const list = await listProjects();
    expect(list.find((project) => project.id === 'p-mod')?.instanceCount).toBe(1);
    expect(list.find((project) => project.id === 'p-mod')?.moduleCount).toBe(1);

    const loaded = await loadProject('p-mod');
    expect(loaded?.schema).toBe(2);
    expect(loaded?.modules).toHaveLength(1);
    const reloaded = sanitizeHierarchical(loaded ?? {});
    expect(reloaded.hier.wires.map((wire) => wire.id).sort()).toEqual(['t1', 't2']);
    const flat = flattenCircuit(reloaded.hier, reloaded.modules);
    expect(flat.evaluable).toBe(true);
    // 1+0 → SUM=1, CARRY=0
    const values = evaluateFull(flat.graph, {}, '重开重算').values;
    expect(values['ha1/probe-sum'].display).toBe(1);
    expect(values['ha1/probe-carry'].display).toBe(0);
  });
});
