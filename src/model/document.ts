import type {
  BenchDevice,
  Device,
  DeviceGraph,
  HierGraph,
  HierWire,
  ModuleDefinition,
  Wire,
} from './types';
import { isPrimitiveDevice } from './types';

export interface ProjectDocument {
  schema: 1 | 2;
  id: string;
  name: string;
  /** schema 2 起为层级器件（可含模块实例）；schema 1 仅基础器件。 */
  devices: BenchDevice[];
  wires: HierWire[];
  /** 随工程内嵌的模块定义（含全部历史版本快照）；schema 1 迁移后为空。 */
  modules: ModuleDefinition[];
  createdAt: number;
  updatedAt: number;
}

function cloneWires(wires: Wire[]): HierWire[] {
  return wires.map((wire) => ({
    ...wire,
    from: { ...wire.from },
    to: { ...wire.to },
  }));
}

export function documentOf(
  graph: HierGraph,
  name: string,
  id: string,
  modules: ModuleDefinition[] = [],
): ProjectDocument {
  const now = Date.now();
  return {
    schema: 2,
    id,
    name,
    devices: graph.devices.map((device) => ({ ...device })) as BenchDevice[],
    wires: cloneWires(graph.wires),
    modules: modules.map((module) => ({
      ...module,
      body: {
        devices: module.body.devices.map((device) => ({ ...device })) as BenchDevice[],
        wires: cloneWires(module.body.wires),
      },
      ports: module.ports.map((port) => ({ ...port, bind: { ...port.bind } })),
    })),
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * 把任意持久化文档规范化为 schema 2。
 * schema 1 文档只可能含基础器件（当时还没有模块），因此 devices 原样保留、
 * modules 置空；这也保证无模块电路在展平时是恒等映射。
 */
export function migrateDocument(raw: Partial<ProjectDocument> | undefined | null): ProjectDocument {
  if (!raw || typeof raw !== 'object') {
    return {
      schema: 2,
      id: 'project-empty',
      name: '未命名工程',
      devices: [],
      wires: [],
      modules: [],
      createdAt: 0,
      updatedAt: 0,
    };
  }
  const devices: BenchDevice[] = Array.isArray(raw.devices)
    ? (raw.devices.filter((device) => device && typeof device === 'object') as BenchDevice[])
    : [];
  const wires: HierWire[] = Array.isArray(raw.wires) ? cloneWires(raw.wires as Wire[]) : [];
  const modules: ModuleDefinition[] = Array.isArray(raw.modules)
    ? (raw.modules as ModuleDefinition[])
    : [];
  return {
    schema: 2,
    id: typeof raw.id === 'string' && raw.id ? raw.id : 'project-empty',
    name: typeof raw.name === 'string' && raw.name ? raw.name : '未命名工程',
    devices,
    wires,
    modules,
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : 0,
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : 0,
  };
}

/** 仅含基础器件时回退为扁平 DeviceGraph（供旧引擎/测试使用）。 */
export function toFlatGraph(graph: HierGraph): DeviceGraph {
  return {
    devices: graph.devices.filter(isPrimitiveDevice) as Device[],
    wires: graph.wires.map((wire) => ({ id: wire.id, from: { ...wire.from }, to: { ...wire.to } })),
  };
}

/** Demo bench: two independent branches that converge on a final gate.
 * 开关1=1、开关2=1 → 与门1=1；开关3=0 → 非门1=1；汇合与门=1。
 * 拨动任一开关都会改变汇合门，方便对比两种重算模式的拜访范围。
 */
export function demoGraph(): DeviceGraph {
  const devices: Device[] = [
    { id: 'sw-l', kind: 'switch', name: '开关1', x: 60, y: 96, value: 1 },
    { id: 'sw-t', kind: 'switch', name: '开关2', x: 60, y: 236, value: 1 },
    { id: 'and-l', kind: 'and', name: '与门1', x: 300, y: 142, value: 0 },
    { id: 'sw-r', kind: 'switch', name: '开关3', x: 60, y: 430, value: 0 },
    { id: 'not-r', kind: 'not', name: '非门1', x: 306, y: 426, value: 0 },
    { id: 'gate-final', kind: 'and', name: '汇合与门', x: 564, y: 312, value: 0 },
    { id: 'probe-p', kind: 'probe', name: '探针1', x: 836, y: 302, value: 0 },
  ];
  const wires: Wire[] = [
    { id: 'w-1', from: { deviceId: 'sw-l', portId: 'q' }, to: { deviceId: 'and-l', portId: 'b' } },
    { id: 'w-2', from: { deviceId: 'sw-t', portId: 'q' }, to: { deviceId: 'and-l', portId: 'a' } },
    { id: 'w-3', from: { deviceId: 'and-l', portId: 'q' }, to: { deviceId: 'gate-final', portId: 'a' } },
    { id: 'w-4', from: { deviceId: 'sw-r', portId: 'q' }, to: { deviceId: 'not-r', portId: 'a' } },
    { id: 'w-5', from: { deviceId: 'not-r', portId: 'q' }, to: { deviceId: 'gate-final', portId: 'b' } },
    { id: 'w-6', from: { deviceId: 'gate-final', portId: 'q' }, to: { deviceId: 'probe-p', portId: 'a' } },
  ];
  return { devices, wires };
}

export function emptyGraph(): HierGraph {
  return { devices: [], wires: [] };
}
