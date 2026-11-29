import type {
  HierGraph,
  ModuleDefinition,
  ModuleInstance,
  ModulePort,
  PlacedPort,
  PortDirection,
  PortRef,
} from './types';
import { instancePortId, isModuleInstance } from './types';

/** 模块实例卡片的固定几何（端口在左右两侧按 index 等距排布）。 */
export const MODULE_CARD = {
  width: 168,
  headerHeight: 30,
  portGap: 34,
  minHeight: 96,
  paddingY: 24,
};

export function moduleCardHeight(def: Pick<ModuleDefinition, 'ports'>): number {
  const sideCount = Math.max(
    def.ports.filter((port) => port.direction === 'in').length,
    def.ports.filter((port) => port.direction === 'out').length,
    1,
  );
  return Math.max(
    MODULE_CARD.minHeight,
    MODULE_CARD.headerHeight + sideCount * MODULE_CARD.portGap + MODULE_CARD.paddingY,
  );
}

/** 精确取某个模块的钉住版本；缺失返回 null（调用方按 unresolved 处理，禁止猜最新版）。 */
export function getModuleDefinition(
  modules: ModuleDefinition[],
  moduleId: string,
  version: number,
): ModuleDefinition | null {
  return (
    modules.find((module) => module.id === moduleId && module.version === version) ?? null
  );
}

/** 某模块 id 当前最新版本号；无定义返回 null。 */
export function latestModuleVersion(modules: ModuleDefinition[], moduleId: string): number | null {
  const versions = modules
    .filter((module) => module.id === moduleId)
    .map((module) => module.version);
  return versions.length === 0 ? null : Math.max(...versions);
}

export function listModuleIds(modules: ModuleDefinition[]): string[] {
  return Array.from(new Set(modules.map((module) => module.id)));
}

/** 实例钉住版本是否落后于库内最新版（outdated 派生，不存储）。 */
export function isInstanceOutdated(
  instance: ModuleInstance,
  modules: ModuleDefinition[],
): boolean {
  const latest = latestModuleVersion(modules, instance.moduleId);
  return latest !== null && latest > instance.moduleVersion;
}

function portY(startIndex: number): number {
  return MODULE_CARD.headerHeight + startIndex * MODULE_CARD.portGap + MODULE_CARD.paddingY / 2;
}

/** 模块实例对外端口的画布坐标（输入在左、输出在右，各自按 index 顺序等距）。 */
export function moduleInstancePorts(
  instance: ModuleInstance,
  def: ModuleDefinition,
): PlacedPort[] {
  let inOrdinal = 0;
  let outOrdinal = 0;
  return def.ports.map((port) => {
    const ordinal = port.direction === 'in' ? inOrdinal++ : outOrdinal++;
    const y = instance.y + portY(ordinal);
    const x = port.direction === 'in' ? instance.x : instance.x + MODULE_CARD.width;
    return {
      id: instancePortId(port.index),
      label: port.label,
      direction: port.direction,
      x,
      y,
    };
  });
}

export function findInstancePort(
  instance: ModuleInstance,
  def: ModuleDefinition,
  portId: string,
): PlacedPort | null {
  return moduleInstancePorts(instance, def).find((port) => port.id === portId) ?? null;
}

/** 由外部端口 id（p<index>）反查模块端口定义。 */
export function modulePortByExternalId(
  def: ModuleDefinition,
  portId: string,
): ModulePort | null {
  const match = /^p(\d+)$/.exec(portId);
  if (!match) return null;
  const index = Number(match[1]);
  return def.ports.find((port) => port.index === index) ?? null;
}

export function modulePortByIndex(def: ModuleDefinition, index: number): ModulePort | null {
  return def.ports.find((port) => port.index === index) ?? null;
}

/** 路径分隔符；存储 id 一律不得包含它，避免 flat id 冲突。 */
export const PATH_SEP = '/';

export function isValidStoredId(id: string): boolean {
  return typeof id === 'string' && id.length > 0 && !id.includes(PATH_SEP);
}

/** flat 器件/接线 id：实例 id 路径 + 局部 id。 */
export function joinPath(prefix: string[], localId: string): string {
  return prefix.length === 0 ? localId : `${prefix.join(PATH_SEP)}${PATH_SEP}${localId}`;
}

export function isInstanceRef(ref: PortRef, devices: HierGraph['devices']): boolean {
  const device = devices.find((entry) => entry.id === ref.deviceId);
  return !!device && isModuleInstance(device);
}

export function directionOfPort(
  def: ModuleDefinition,
  portId: string,
): PortDirection | null {
  return modulePortByExternalId(def, portId)?.direction ?? null;
}

/** 同一父作用域内的重名实例检测（warning，不阻断）。 */
export function duplicateInstanceNames(graph: HierGraph): string[] {
  const counts = new Map<string, number>();
  for (const device of graph.devices) {
    if (!isModuleInstance(device)) continue;
    counts.set(device.name, (counts.get(device.name) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .filter(([, count]) => count > 1)
    .map(([name]) => name);
}
