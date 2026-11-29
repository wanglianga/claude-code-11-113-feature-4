import { getPortDef } from '../model/devices';
import { getModuleDefinition, joinPath, moduleInstancePorts } from '../model/modules';
import type {
  HierGraph,
  ModuleDefinition,
  ModuleInstance,
  PortRef,
  Signal,
} from '../model/types';
import { instancePortId, isModuleInstance } from '../model/types';
import type { FlattenManifest } from '../engine/flatten';
import type { ValueMap } from '../engine/evaluate';
import type { BenchState } from './bench';

function flatSignal(values: ValueMap, ref: PortRef | null): Signal {
  if (!ref) return 'X';
  const value = values[ref.deviceId];
  if (!value) return 'X';
  // 输出端口取器件输出；输入端口取该输入读数。
  const input = value.inputs.find((entry) => entry.portId === ref.portId);
  if (input) return input.signal;
  return value.output ?? 'X';
}

/** 层级端口（基础器件口或实例 p 口）当前信号，经 manifest 投影。 */
export function hierPortSignal(
  hier: HierGraph,
  manifest: FlattenManifest,
  values: ValueMap,
  ref: PortRef,
): Signal {
  const device = hier.devices.find((entry) => entry.id === ref.deviceId);
  if (!device) return 'X';
  if (!isModuleInstance(device)) {
    const def = getPortDef(device, ref.portId);
    const value = values[device.id];
    if (!value || !def) return 'X';
    if (def.direction === 'out') return value.output ?? 'X';
    return value.inputs.find((entry) => entry.portId === ref.portId)?.signal ?? 'X';
  }
  const resolved = manifest.instancePorts.get(joinPath([device.id], ref.portId)) ?? null;
  return flatSignal(values, resolved);
}

/** 实例体内某局部器件的求值结果（下钻视图用），键为局部 id。 */
export function instanceInternalValues(
  instance: ModuleInstance,
  values: ValueMap,
): ValueMap {
  const prefix = `${instance.id}/`;
  const result: ValueMap = {};
  for (const [flatId, value] of Object.entries(values)) {
    if (flatId.startsWith(prefix)) {
      result[flatId.slice(prefix.length)] = value;
    }
  }
  return result;
}

/** 实例对外端口的几何与当前信号，供画布实例节点渲染。 */
export function instancePortViews(
  instance: ModuleInstance,
  modules: ModuleDefinition[],
  manifest: FlattenManifest,
  values: ValueMap,
) {
  const def = getModuleDefinition(modules, instance.moduleId, instance.moduleVersion);
  if (!def) return [];
  return moduleInstancePorts(instance, def).map((placed) => {
    const resolved = manifest.instancePorts.get(joinPath([instance.id], placed.id)) ?? null;
    return {
      ...placed,
      index: def.ports.find((port) => instancePortId(port.index) === placed.id)?.index ?? -1,
      signal: flatSignal(values, resolved),
    };
  });
}

export function isDanglingWire(state: BenchState, wireId: string): boolean {
  if (state.conflicts.some((conflict) => conflict.wireId === wireId)) return true;
  const wire = state.hier.wires.find((entry) => entry.id === wireId);
  return !!(wire?.hints && (wire.hints.from || wire.hints.to));
}

/** 实例是否钉在旧版本（用于只读横幅）。 */
export function instanceVersionLabel(
  instance: ModuleInstance,
  modules: ModuleDefinition[],
): { pinned: number; latest: number | null; outdated: boolean } {
  const defs = modules.filter((module) => module.id === instance.moduleId).map((module) => module.version);
  const latest = defs.length === 0 ? null : Math.max(...defs);
  return {
    pinned: instance.moduleVersion,
    latest,
    outdated: latest !== null && latest > instance.moduleVersion,
  };
}
