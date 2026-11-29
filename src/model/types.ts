/** A three-valued logic signal. */
export type Signal = 0 | 1 | 'X';

export type SwitchValue = 0 | 1;

export type DeviceKind = 'switch' | 'and' | 'or' | 'not' | 'probe';

export type PortDirection = 'in' | 'out';

export interface Device {
  id: string;
  kind: DeviceKind;
  name: string;
  /** Top-left corner in bench coordinates. */
  x: number;
  y: number;
  /** Only meaningful for switches. */
  value: SwitchValue;
}

export interface PortRef {
  deviceId: string;
  portId: string;
}

export interface Wire {
  id: string;
  /** Must reference an output port. */
  from: PortRef;
  /** Must reference an input port. */
  to: PortRef;
}

export interface PortDef {
  id: string;
  label: string;
  direction: PortDirection;
}

export interface PlacedPort extends PortDef {
  x: number;
  y: number;
}

export interface DeviceDefinition {
  kind: DeviceKind;
  label: string;
  description: string;
  width: number;
  height: number;
  inputs: PortDef[];
  outputs: PortDef[];
}

export interface DeviceGraph {
  devices: Device[];
  wires: Wire[];
}

// ---------------------------------------------------------------------------
// 子电路模块（module library）
//
// 关键约束：模块实例用独立字面量 kind:'module'，且刻意不并入 DeviceKind。
// 因此所有 Record<DeviceKind, …> 与只面向基础器件的引擎 switch 都无需改动；
// 展平后的网表仍是仅含基础器件的 DeviceGraph。
// ---------------------------------------------------------------------------

/** 模块实例的判别字面量；不是 DeviceKind 的成员。 */
export const MODULE_KIND = 'module' as const;

/**
 * 模块对外端口。`index` 是永不复用的稳定编号（删口后该编号不再分配），
 * 端口改名只改 label、不动 index，因此实例外线按 index 身份保持连接。
 * 实例侧外部端口 id 约定为 `p<index>`。
 */
export interface ModulePort {
  index: number;
  label: string;
  direction: PortDirection;
  /** 该外部端口绑定到的模块内部端口（基础器件口或嵌套实例的 p 口）。 */
  bind: PortRef;
  /**
   * 仅输入端口使用：外部信号除主 bind 外还要扇出到的其它内部输入口。
   * 展平时一条外部接线会被复制为到 bind 与各 extraBind 的多条合法扇出接线；
   * 实例输入悬空时这些口一并悬空（X）。
   */
  extraBinds?: PortRef[];
}

/** 一份模块定义的某个不可变版本快照。 */
export interface ModuleDefinition {
  id: string;
  name: string;
  /** 同一模块 id 下单调递增、只追加不复用的版本号。 */
  version: number;
  createdAt: number;
  /** 模块内部电路，可继续嵌套其他模块实例。 */
  body: HierGraph;
  ports: ModulePort[];
}

/** 模块实例：钉住具体定义版本，持有私有的内部开关覆盖值。 */
export interface ModuleInstance {
  id: string;
  kind: typeof MODULE_KIND;
  moduleId: string;
  /** 钉住的定义版本；求值永远用它，绝不静默取最新版。 */
  moduleVersion: number;
  name: string;
  /** 左上角画布坐标。 */
  x: number;
  y: number;
  /**
   * 实例私有的内部开关值，键为模块体内的局部器件 id；未覆盖时用定义默认值。
   * 共享定义但不共享输入：两份实例各自维护这份映射。
   */
  switchValues: Record<string, SwitchValue>;
}

/** 画布上的一个器件：基础器件或模块实例。 */
export type BenchDevice = Device | ModuleInstance;

/** 悬空/冲突接线端的末知信息，仅用于在端口已删除后仍能渲染红线锚点。 */
export interface PortHint {
  portId: string;
  label?: string;
  direction?: PortDirection;
  index?: number;
}

/** 层级接线；相比扁平 Wire 额外携带悬空端渲染提示。 */
export interface HierWire extends Wire {
  hints?: {
    from?: PortHint;
    to?: PortHint;
  };
}

/** 层级电路图：器件可含模块实例，接线可引用实例的 p 口。 */
export interface HierGraph {
  devices: BenchDevice[];
  wires: HierWire[];
}

export function isModuleInstance(device: BenchDevice): device is ModuleInstance {
  return device.kind === MODULE_KIND;
}

export function isPrimitiveDevice(device: BenchDevice): device is Device {
  return device.kind !== MODULE_KIND;
}

/** 模块实例外部端口 id 约定。 */
export function instancePortId(index: number): string {
  return `p${index}`;
}

/** 层级展平 / 载入过程中保留下来的冲突，只标记、不静默删除或重接。 */
export type ModuleConflictCode =
  | 'module-unresolved'
  | 'module-recursion'
  | 'dangling-port'
  | 'bad-bind';

export interface ModuleConflict {
  code: ModuleConflictCode;
  message: string;
  /** 层级端口引用（可能指向已不存在的端口）。 */
  portRefs: PortRef[];
  deviceIds: string[];
  /** 作为冲突保留下来的接线 id（如适用）。 */
  wireId?: string;
}
