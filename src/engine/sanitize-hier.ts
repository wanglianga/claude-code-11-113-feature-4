import { createId } from '../model/ids';
import { getModuleDefinition } from '../model/modules';
import type {
  BenchDevice,
  Device,
  HierGraph,
  HierWire,
  ModuleConflict,
  ModuleDefinition,
  ModuleInstance,
  PortHint,
  Wire,
} from '../model/types';
import { isModuleInstance, MODULE_KIND } from '../model/types';
import { flattenCircuit } from './flatten';
import { sanitizeGraph } from './sanitize';
import type { GraphIssue } from './graph';

export interface HierSanitizeResult {
  hier: HierGraph;
  modules: ModuleDefinition[];
  /** 旧式自动修复（仅基础器件的坏线被移除），每条定位到端口。 */
  repairs: GraphIssue[];
  /** 模块相关、按要求保留下来的悬空/递归/缺定义冲突（不删除、不重接）。 */
  conflicts: ModuleConflict[];
  summary: string[];
  evaluable: boolean;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function normalizeModules(raw: unknown): ModuleDefinition[] {
  if (!Array.isArray(raw)) return [];
  const modules: ModuleDefinition[] = [];
  for (const candidate of raw) {
    if (!isObject(candidate) || typeof candidate.id !== 'string' || typeof candidate.version !== 'number') continue;
    const body = isObject(candidate.body) ? candidate.body : {};
    modules.push({
      id: candidate.id,
      name: typeof candidate.name === 'string' ? candidate.name : candidate.id,
      version: candidate.version,
      createdAt: typeof candidate.createdAt === 'number' ? candidate.createdAt : 0,
      body: {
        devices: Array.isArray(body.devices) ? (body.devices as BenchDevice[]) : [],
        wires: Array.isArray(body.wires) ? (body.wires as HierWire[]) : [],
      },
      ports: Array.isArray(candidate.ports) ? (candidate.ports as ModuleDefinition['ports']) : [],
    });
  }
  return modules;
}

function looksLikeModuleInstance(value: unknown): value is ModuleInstance {
  return isObject(value) && value.kind === MODULE_KIND && typeof value.moduleId === 'string';
}

/** 修复非法 id（缺失或含路径分隔符），返回归一化器件与 id 重映射表。 */
function remapIllegalIds(devices: BenchDevice[]): { devices: BenchDevice[]; idMap: Map<string, string> } {
  const idMap = new Map<string, string>();
  const next = devices.map((device) => {
    if (typeof device.id !== 'string' || device.id.length === 0 || device.id.includes('/')) {
      const fresh = createId(isModuleInstance(device) ? 'inst' : device.kind);
      if (typeof device.id === 'string' && device.id.length > 0) idMap.set(device.id, fresh);
      return { ...device, id: fresh };
    }
    return device;
  });
  return { devices: next, idMap };
}

function applyIdMap(ref: Wire['from'], idMap: Map<string, string>): Wire['from'] {
  return idMap.has(ref.deviceId) ? { ...ref, deviceId: idMap.get(ref.deviceId)! } : ref;
}

/**
 * 层级化载入校正：
 * - 基础器件之间的坏线沿用旧 sanitizeGraph 自动移除（legacy 修复）；
 * - 任何触及模块实例的接线一律保留，端口失效时只挂悬空提示，绝不删除或按排列重接；
 * - 递归 / 缺定义由展平阶段标记为冲突，相关子树不参与求值（输出 X）。
 */
export function sanitizeHierarchical(raw: {
  devices?: unknown;
  wires?: unknown;
  modules?: unknown;
}): HierSanitizeResult {
  const modules = normalizeModules(raw.modules);
  const rawDevices: BenchDevice[] = Array.isArray(raw.devices) ? (raw.devices as BenchDevice[]) : [];
  const rawWires: HierWire[] = Array.isArray(raw.wires) ? (raw.wires as HierWire[]) : [];

  const { devices: idCleanDevices, idMap } = remapIllegalIds(rawDevices);
  const moduleIds = new Set(
    idCleanDevices.filter(isModuleInstance).map((device) => device.id),
  );

  // 归一化模块实例（坐标 / 名称 / switchValues）。
  const instances: ModuleInstance[] = [];
  for (const device of idCleanDevices) {
    if (!looksLikeModuleInstance(device)) continue;
    const def = getModuleDefinition(modules, device.moduleId, device.moduleVersion);
    const allowedSwitches = new Set(
      def?.body.devices
        .filter((entry) => !isModuleInstance(entry) && entry.kind === 'switch')
        .map((entry) => entry.id) ?? [],
    );
    const switchValues: Record<string, 0 | 1> = {};
    if (isObject(device.switchValues)) {
      for (const [key, value] of Object.entries(device.switchValues)) {
        if (allowedSwitches.has(key) && (value === 0 || value === 1)) switchValues[key] = value;
      }
    }
    instances.push({
      id: device.id,
      kind: MODULE_KIND,
      moduleId: device.moduleId,
      moduleVersion: typeof device.moduleVersion === 'number' ? device.moduleVersion : 0,
      name: typeof device.name === 'string' && device.name ? device.name : '子电路',
      x: Number.isFinite(device.x) ? Number(device.x) : 40,
      y: Number.isFinite(device.y) ? Number(device.y) : 40,
      switchValues,
    });
  }

  // 分区接线：两端都是基础器件 → 走 legacy 修复；触及实例 → 原样保留。
  const primitiveWires: Wire[] = [];
  const retainedModuleWires: HierWire[] = [];
  for (const candidate of rawWires) {
    if (!isObject(candidate) || !isObject(candidate.from) || !isObject(candidate.to)) continue;
    const wire: HierWire = {
      id: typeof candidate.id === 'string' && candidate.id ? candidate.id : createId('wire'),
      from: applyIdMap(candidate.from as Wire['from'], idMap),
      to: applyIdMap(candidate.to as Wire['to'], idMap),
      hints: candidate.hints,
    };
    if (moduleIds.has(wire.from.deviceId) || moduleIds.has(wire.to.deviceId)) {
      retainedModuleWires.push(wire);
    } else {
      primitiveWires.push({ id: wire.id, from: wire.from, to: wire.to });
    }
  }

  const primitiveDevices = idCleanDevices.filter((device): device is Device => !isModuleInstance(device));
  const legacy = sanitizeGraph({ devices: primitiveDevices, wires: primitiveWires });

  // 给保留下来但端口已失效的模块接线补渲染 hints。
  const instanceById = new Map(instances.map((instance) => [instance.id, instance]));
  for (const wire of retainedModuleWires) {
    for (const side of ['from', 'to'] as const) {
      const ref = wire[side];
      const instance = instanceById.get(ref.deviceId);
      if (!instance) continue;
      const def = getModuleDefinition(modules, instance.moduleId, instance.moduleVersion);
      const portExists = def?.ports.some((port) => `p${port.index}` === ref.portId) ?? false;
      if (!portExists) {
        const hint: PortHint = { portId: ref.portId, index: Number(ref.portId.replace(/^p/, '')) || undefined };
        wire.hints = { ...wire.hints, [side]: hint };
      }
    }
  }

  const hier: HierGraph = {
    devices: [...legacy.graph.devices, ...instances],
    wires: [...legacy.graph.wires.map((wire) => ({ ...wire })), ...retainedModuleWires],
  };

  const flat = flattenCircuit(hier, modules);
  const conflicts = flat.conflicts;
  const summary: string[] = [];
  if (legacy.rejected.length > 0) {
    summary.push(`打开工程时修复了 ${legacy.rejected.length} 处基础器件接线问题，只保留可求值接线。`);
  }
  const retainedCount = conflicts.filter((conflict) => conflict.code === 'dangling-port').length;
  if (retainedCount > 0) {
    summary.push(`保留了 ${retainedCount} 处模块端口悬空冲突（未删除、未改接），相关输入按 X 求值。`);
  }
  if (conflicts.some((conflict) => conflict.code === 'module-recursion')) {
    summary.push('检测到模块递归引用，相关子树已停止展开并保留。');
  }
  if (conflicts.some((conflict) => conflict.code === 'module-unresolved')) {
    summary.push('存在找不到定义版本的模块实例，未猜测新版本；该子树按 X 处理。');
  }

  return {
    hier,
    modules,
    repairs: legacy.rejected,
    conflicts,
    summary,
    evaluable: legacy.evaluable && flat.evaluable,
  };
}
