import { createDevice } from '../model/devices';
import {
  emptyRun,
  evaluateFull,
  evaluateIncremental,
  pruneValues,
  type EvalRun,
  type ValueMap,
} from '../engine/evaluate';
import {
  addBenchDevice,
  addHierWire,
  removeBenchDevice,
  removeHierWire,
  validateHierarchical,
  type HierValidationResult,
} from '../engine/graph-hier';
import { flattenCircuit, type FlattenResult } from '../engine/flatten';
import type { GraphIssue } from '../engine/graph';
import {
  commitModuleDefinition,
  encapsulateSelection,
  migrateInstance,
  type ModuleDraft,
} from '../engine/moduleOps';
import type {
  BenchDevice,
  Device,
  DeviceKind,
  HierGraph,
  ModuleConflict,
  ModuleDefinition,
  ModuleInstance,
  PortRef,
} from '../model/types';
import { isModuleInstance, MODULE_KIND } from '../model/types';
import { getModuleDefinition, joinPath, latestModuleVersion } from '../model/modules';
import { createId } from '../model/ids';

export type SimMode = 'incremental' | 'full';

export interface Selection {
  deviceId?: string;
  wireId?: string;
}

export interface Snapshot {
  hier: HierGraph;
  modules: ModuleDefinition[];
  values: ValueMap;
  label: string;
}

export interface BenchState {
  hier: HierGraph;
  modules: ModuleDefinition[];
  /** 最近一次展平结果（含 manifest），纯派生缓存，不入历史、不持久化。 */
  flat: FlattenResult;
  values: ValueMap;
  run: EvalRun;
  mode: SimMode;
  past: Snapshot[];
  future: Snapshot[];
  projectId: string;
  projectName: string;
  dirty: boolean;
  error: GraphIssue | null;
  warnings: GraphIssue[];
  /** 载入时修复的问题与保留下来的模块冲突。 */
  repairs: GraphIssue[];
  conflicts: ModuleConflict[];
  selection: Selection;
  hint: string | null;
  revision: number;
}

export type BenchAction =
  | {
      type: 'load';
      hier: HierGraph;
      modules: ModuleDefinition[];
      values: ValueMap;
      run: EvalRun;
      projectId: string;
      projectName: string;
      hint?: string;
      repairs?: GraphIssue[];
      conflicts?: ModuleConflict[];
    }
  | { type: 'new-project' }
  | { type: 'add-device'; kind: DeviceKind; x: number; y: number }
  | { type: 'add-instance'; moduleId: string; x: number; y: number }
  | { type: 'move-device'; deviceId: string; x: number; y: number }
  | { type: 'toggle-switch'; deviceId: string }
  | { type: 'toggle-internal-switch'; instanceId: string; localId: string }
  | { type: 'toggle-many'; deviceIds: string[] }
  | { type: 'connect'; from: PortRef; to: PortRef }
  | { type: 'delete-wire'; wireId: string }
  | { type: 'delete-device'; deviceId: string }
  | { type: 'rename-device'; deviceId: string; name: string }
  | { type: 'apply-structure'; hier: HierGraph; modules: ModuleDefinition[]; reason: string; label: string }
  | { type: 'commit-module'; draft: ModuleDraft }
  | { type: 'encapsulate'; selectedIds: string[]; name: string; origin: { x: number; y: number } }
  | { type: 'migrate-instance'; instanceId: string; targetVersion: number }
  | { type: 'undo' }
  | { type: 'redo' }
  | { type: 'set-mode'; mode: SimMode }
  | { type: 'recompute' }
  | { type: 'select'; selection: Selection }
  | { type: 'saved'; projectName?: string }
  | { type: 'set-project-name'; name: string }
  | { type: 'dismiss-error' }
  | { type: 'set-hint'; hint: string | null };

const HISTORY_LIMIT = 100;

function derive(hier: HierGraph, modules: ModuleDefinition[]): FlattenResult {
  return flattenCircuit(hier, modules);
}

function wrapRun(flat: FlattenResult, run: EvalRun): BenchState['run'] {
  return { ...run, totalDevices: flat.graph.devices.length };
}

function warningsOf(validation: HierValidationResult): GraphIssue[] {
  return validation.warnings;
}

function snapshotOf(state: BenchState, label: string): Snapshot {
  return { hier: state.hier, modules: state.modules, values: state.values, label };
}

function withHistory(state: BenchState, label: string): BenchState {
  return {
    ...state,
    past: [...state.past, snapshotOf(state, label)].slice(-HISTORY_LIMIT),
    future: [],
    dirty: true,
    revision: state.revision + 1,
  };
}

function restoreRun(flat: FlattenResult, values: ValueMap, reason: string): EvalRun {
  const steps = flat.graph.devices
    .filter((device) => values[device.id])
    .map((device) => {
      const value = values[device.id];
      return {
        deviceId: device.id,
        name: flat.manifest.namePath(device.id),
        kind: device.kind,
        inputs: value.inputs,
        output: value.output,
        display: value.display,
        previousOutput: value.output,
        previousDisplay: value.display,
        changed: false,
        isSeed: false,
        reasons: ['快照恢复，未重算'],
        basis: '来自历史快照的稳定值',
      };
    });
  return {
    mode: 'restore',
    reason,
    seeds: [],
    visited: steps.map((step) => step.deviceId),
    changed: [],
    steps,
    totalDevices: flat.graph.devices.length,
    untouched: [],
  };
}

function emptyHier(): HierGraph {
  return { devices: [], wires: [] };
}

/** 普通接线/器件编辑：保留增量语义（带显式种子），全量模式则全图重算。 */
function applyGraphChange(
  state: BenchState,
  hier: HierGraph,
  modules: ModuleDefinition[],
  seeds: Array<{ deviceId: string; reason: string }>,
  reason: string,
  force: boolean,
  label: string,
): BenchState {
  const base = withHistory(state, label);
  const validation = validateHierarchical(hier, modules);
  if (!validation.valid) {
    return {
      ...state,
      error: {
        code: 'cycle',
        severity: 'error',
        message: '内部一致性检查未通过，改动已回滚。',
        portRefs: [],
        deviceIds: [],
      },
    };
  }
  const flat = validation.flat;
  if (state.mode === 'full') {
    const result = evaluateFull(flat.graph, state.values, reason);
    return {
      ...base,
      hier,
      modules,
      flat,
      values: result.values,
      run: { ...wrapRun(flat, result.run), reason: `${reason}（全图重算，拜访全部 ${flat.graph.devices.length} 个展开器件）` },
      warnings: warningsOf(validation),
      conflicts: validation.conflicts,
      error: null,
    };
  }
  const result = evaluateIncremental(flat.graph, state.values, seeds, reason, { force });
  const values = pruneValues(flat.graph, result.values);
  return {
    ...base,
    hier,
    modules,
    flat,
    values,
    run: wrapRun(flat, result.run),
    warnings: warningsOf(validation),
    conflicts: validation.conflicts,
    error: null,
  };
}

/** 模块定义/迁移/封装等子树重建：结构变更，强制全量、previous 传空，杜绝复用旧值。 */
function applyStructural(
  state: BenchState,
  hier: HierGraph,
  modules: ModuleDefinition[],
  reason: string,
  label: string,
): BenchState {
  const base = withHistory(state, label);
  const validation = validateHierarchical(hier, modules);
  if (!validation.valid) {
    return {
      ...state,
      error: validation.errors[0] ?? {
        code: 'cycle',
        severity: 'error',
        message: '结构变更未通过校验，已回滚。',
        portRefs: [],
        deviceIds: [],
      },
    };
  }
  const flat = validation.flat;
  const result = evaluateFull(flat.graph, {}, reason);
  return {
    ...base,
    hier,
    modules,
    flat,
    values: result.values,
    run: wrapRun(flat, result.run),
    warnings: warningsOf(validation),
    conflicts: validation.conflicts,
    error: null,
  };
}

export function initialState(hier: HierGraph, modules: ModuleDefinition[], values: ValueMap, run: EvalRun): BenchState {
  const flat = derive(hier, modules);
  return {
    hier,
    modules,
    flat,
    values,
    run,
    mode: 'incremental',
    past: [],
    future: [],
    projectId: createId('project'),
    projectName: '未命名工程',
    dirty: false,
    error: null,
    warnings: validateHierarchical(hier, modules).warnings,
    repairs: [],
    conflicts: [],
    selection: {},
    hint: null,
    revision: 0,
  };
}

function createModuleInstance(moduleId: string, modules: ModuleDefinition[], x: number, y: number): ModuleInstance | null {
  const version = latestModuleVersion(modules, moduleId);
  if (version === null) return null;
  const def = getModuleDefinition(modules, moduleId, version);
  return {
    id: createId('inst'),
    kind: MODULE_KIND,
    moduleId,
    moduleVersion: version,
    name: def?.name ?? '子电路',
    x,
    y,
    switchValues: {},
  };
}

export function benchReducer(state: BenchState, action: BenchAction): BenchState {
  switch (action.type) {
    case 'load': {
      const flat = derive(action.hier, action.modules);
      return {
        ...state,
        hier: action.hier,
        modules: action.modules,
        flat,
        values: action.values,
        run: action.run,
        projectId: action.projectId,
        projectName: action.projectName,
        dirty: false,
        error: null,
        warnings: validateHierarchical(action.hier, action.modules).warnings,
        repairs: action.repairs ?? [],
        conflicts: action.conflicts ?? flat.conflicts,
        selection: {},
        past: [],
        future: [],
        hint: action.hint ?? '工程已加载',
        revision: state.revision + 1,
      };
    }

    case 'new-project': {
      const hier = emptyHier();
      const flat = derive(hier, []);
      return {
        ...state,
        hier,
        modules: [],
        flat,
        values: {},
        run: emptyRun(flat.graph, '空白工程，等待放置器件'),
        projectId: createId('project'),
        projectName: '未命名工程',
        dirty: false,
        past: [],
        future: [],
        error: null,
        warnings: [],
        repairs: [],
        conflicts: [],
        selection: {},
        hint: '已新建空白工程',
        revision: state.revision + 1,
      };
    }

    case 'add-device': {
      const primitives = state.hier.devices.filter((device): device is Device => !isModuleInstance(device));
      const device = createDevice(action.kind, action.x, action.y, primitives);
      const hier = addBenchDevice(state.hier, device);
      const base = withHistory({ ...state, error: null }, `放置${device.name}`);
      const validation = validateHierarchical(hier, state.modules);
      const flat = validation.flat;
      if (state.mode === 'full') {
        const result = evaluateFull(flat.graph, state.values, `放置${device.name}`);
        return {
          ...base, hier, flat, values: result.values, run: wrapRun(flat, result.run),
          warnings: warningsOf(validation), conflicts: validation.conflicts, selection: { deviceId: device.id },
        };
      }
      const result = evaluateIncremental(
        flat.graph,
        state.values,
        [{ deviceId: device.id, reason: `新器件 ${device.name} 加入` }],
        `放置${device.name}`,
        { force: true },
      );
      const values = pruneValues(flat.graph, result.values);
      return {
        ...base, hier, flat, values, run: wrapRun(flat, result.run),
        warnings: warningsOf(validation), conflicts: validation.conflicts, selection: { deviceId: device.id },
      };
    }

    case 'add-instance': {
      const instance = createModuleInstance(action.moduleId, state.modules, action.x, action.y);
      if (!instance) {
        return { ...state, error: { code: 'module-unresolved', severity: 'error', message: '模块定义不存在，无法放置实例。', portRefs: [], deviceIds: [] } };
      }
      const hier: HierGraph = { devices: [...state.hier.devices, instance], wires: state.hier.wires };
      return applyStructural(state, hier, state.modules, `放置模块实例 ${instance.name}`, `放置${instance.name}`);
    }

    case 'move-device': {
      const current = state.hier.devices.find((device) => device.id === action.deviceId);
      if (!current || (current.x === action.x && current.y === action.y)) return state;
      const hier: HierGraph = {
        devices: state.hier.devices.map((device) =>
          device.id === action.deviceId ? { ...device, x: action.x, y: action.y } : device,
        ),
        wires: state.hier.wires,
      };
      return {
        ...withHistory(state, `移动 ${current.name}`),
        hier,
        flat: derive(hier, state.modules),
        run: emptyRun(state.flat.graph, '仅移动布局，未改动任何接线；保留上一轮稳定值'),
        hint: '拖动只改变画面位置，不影响电气连接。',
        revision: state.revision + 1,
      };
    }

    case 'toggle-switch': {
      const device = state.hier.devices.find((entry) => entry.id === action.deviceId);
      if (!device || isModuleInstance(device) || device.kind !== 'switch') return state;
      const hier: HierGraph = {
        devices: state.hier.devices.map((entry) =>
          entry.id === device.id && !isModuleInstance(entry) && entry.kind === 'switch'
            ? { ...entry, value: entry.value === 1 ? 0 : 1 }
            : entry,
        ),
        wires: state.hier.wires,
      };
      return applyGraphChange(
        state,
        hier,
        state.modules,
        [{ deviceId: device.id, reason: `${device.name} ${device.value}→${device.value === 1 ? 0 : 1}` }],
        `${device.name} 改输入`,
        false,
        `改 ${device.name}`,
      );
    }

    case 'toggle-internal-switch': {
      // 仅支持顶层实例的直接内部开关（独立 switchValues）；嵌套内部开关跟随定义默认值。
      const instance = state.hier.devices.find(
        (entry) => entry.id === action.instanceId && isModuleInstance(entry),
      ) as ModuleInstance | undefined;
      if (!instance) return state;
      const def = getModuleDefinition(state.modules, instance.moduleId, instance.moduleVersion);
      const localSwitch = def?.body.devices.find(
        (entry) => entry.id === action.localId && !isModuleInstance(entry) && entry.kind === 'switch',
      );
      if (!localSwitch || isModuleInstance(localSwitch)) return state;
      const current = instance.switchValues[action.localId] ?? localSwitch.value;
      const nextValue = current === 1 ? 0 : 1;
      const hier: HierGraph = {
        devices: state.hier.devices.map((entry) =>
          entry.id === instance.id && isModuleInstance(entry)
            ? { ...entry, switchValues: { ...entry.switchValues, [action.localId]: nextValue } }
            : entry,
        ),
        wires: state.hier.wires,
      };
      const seedId = joinPath([instance.id], action.localId);
      return applyGraphChange(
        state,
        hier,
        state.modules,
        [{ deviceId: seedId, reason: `实例 ${instance.name} 内 ${localSwitch.name} ${current}→${nextValue}` }],
        `${instance.name}/${localSwitch.name} 改输入`,
        false,
        `改实例内开关`,
      );
    }

    case 'toggle-many': {
      const switches = state.hier.devices.filter(
        (device) => !isModuleInstance(device) && device.kind === 'switch' && action.deviceIds.includes(device.id),
      ) as Device[];
      if (switches.length === 0) return state;
      const ids = new Set(switches.map((device) => device.id));
      const hier: HierGraph = {
        devices: state.hier.devices.map((device) =>
          !isModuleInstance(device) && ids.has(device.id) && device.kind === 'switch'
            ? { ...device, value: device.value === 1 ? 0 : 1 }
            : device,
        ),
        wires: state.hier.wires,
      };
      return applyGraphChange(
        state,
        hier,
        state.modules,
        switches.map((device) => ({ deviceId: device.id, reason: `${device.name} ${device.value}→${device.value === 1 ? 0 : 1}` })),
        `${switches.map((device) => device.name).join('、')} 同时改输入`,
        false,
        '同时拨动多个开关',
      );
    }

    case 'connect': {
      const candidateId = createId('wire');
      const result = addHierWire(state.hier, state.modules, action.from, action.to, candidateId);
      if (!result.ok) {
        return {
          ...state,
          error: result.issues[0] ?? {
            code: 'direction', severity: 'error', message: '接线被拒绝。',
            portRefs: [action.from, action.to], deviceIds: [],
          },
          hint: '接线未提交，原图保持不变。',
          revision: state.revision + 1,
        };
      }
      const touchesInstance = [action.from.deviceId, action.to.deviceId].some((id) => {
        const device = state.hier.devices.find((entry) => entry.id === id);
        return device && isModuleInstance(device);
      });
      if (touchesInstance) {
        // 跨模块边界的接线增删会改变实例子树，强制全量，避免增量种子落在实例 id 上失配。
        const structural = applyStructural(state, result.graph, state.modules, '提交跨模块接线', '新增接线');
        return { ...structural, selection: { wireId: candidateId }, hint: '接线已提交，端口方向、单源与无环检查通过。' };
      }
      const target = state.hier.devices.find((device) => device.id === action.to.deviceId);
      return {
        ...applyGraphChange(
          state,
          result.graph,
          state.modules,
          [{ deviceId: action.to.deviceId, reason: `新增接线到 ${target?.name ?? action.to.deviceId}.${action.to.portId}` }],
          '提交接线',
          true,
          '新增接线',
        ),
        selection: { wireId: candidateId },
        hint: '接线已提交，端口方向、单源与无环检查通过。',
      };
    }

    case 'delete-wire': {
      const wire = state.hier.wires.find((entry) => entry.id === action.wireId);
      if (!wire) return state;
      const hier = removeHierWire(state.hier, action.wireId);
      const touchesInstance = [wire.from.deviceId, wire.to.deviceId].some((id) => {
        const device = state.hier.devices.find((entry) => entry.id === id);
        return device && isModuleInstance(device);
      });
      if (touchesInstance) {
        const structural = applyStructural(state, hier, state.modules, '断开跨模块接线', '删除接线');
        return { ...structural, selection: {}, hint: '已断开一条跨模块接线，相关实例输入按 X 处理。' };
      }
      const target = state.hier.devices.find((device) => device.id === wire.to.deviceId);
      const result = applyGraphChange(
        state,
        hier,
        state.modules,
        [{ deviceId: wire.to.deviceId, reason: `${target?.name ?? wire.to.deviceId}.${wire.to.portId} 断开` }],
        '断开接线',
        true,
        '删除接线',
      );
      return { ...result, selection: {}, hint: `已断开 ${target?.name ?? wire.to.deviceId}.${wire.to.portId} 的输入。` };
    }

    case 'delete-device': {
      const device = state.hier.devices.find((entry) => entry.id === action.deviceId);
      if (!device) return state;
      const hier = removeBenchDevice(state.hier, device.id);
      const base = withHistory({ ...state, error: null, selection: {} }, `删除 ${device.name}`);
      const validation = validateHierarchical(hier, state.modules);
      const flat = validation.flat;
      const result = evaluateFull(flat.graph, {}, `删除 ${device.name}`);
      return {
        ...base,
        hier,
        flat,
        modules: state.modules,
        values: result.values,
        run: wrapRun(flat, result.run),
        warnings: warningsOf(validation),
        conflicts: validation.conflicts,
        hint: `已删除 ${device.name}：相关接线与探针引用一并清除。`,
      };
    }

    case 'rename-device': {
      const device = state.hier.devices.find((entry) => entry.id === action.deviceId);
      const name = action.name.trim();
      if (!device || !name || name === device.name) return state;
      const hier: HierGraph = {
        devices: state.hier.devices.map((entry) => (entry.id === device.id ? { ...entry, name } : entry)),
        wires: state.hier.wires,
      };
      const flat = derive(hier, state.modules);
      return {
        ...withHistory(state, `重命名 ${device.name} → ${name}`),
        hier,
        flat,
        run: {
          ...state.run,
          steps: state.run.steps.map((step) =>
            step.deviceId === device.id ? { ...step, name } : step,
          ),
          totalDevices: flat.graph.devices.length,
        },
        warnings: validateHierarchical(hier, state.modules).warnings,
      };
    }

    case 'apply-structure':
      return applyStructural(state, action.hier, action.modules, action.reason, action.label);

    case 'commit-module': {
      try {
        const committed = commitModuleDefinition(state.modules, action.draft);
        // 定义变更不改顶层接线，但实例子树语义可能变化 → 结构变更，强制全量。
        return applyStructural(
          state,
          state.hier,
          committed.modules,
          `模块「${action.draft.name}」已保存为 v${committed.version}；实例仍钉在旧版本，待显式迁移`,
          `提交模块 v${committed.version}`,
        );
      } catch (error) {
        return {
          ...state,
          error: {
            code: 'module-recursion',
            severity: 'error',
            message: error instanceof Error ? error.message : '模块保存失败。',
            portRefs: [],
            deviceIds: [],
          },
        };
      }
    }

    case 'encapsulate': {
      try {
        const result = encapsulateSelection(
          state.hier,
          state.modules,
          action.selectedIds,
          action.name,
          action.origin,
        );
        const next = applyStructural(
          state,
          result.graph,
          result.modules,
          `已封装为模块「${action.name}」并替换为实例`,
          '封装子电路',
        );
        return { ...next, selection: { deviceId: result.instanceId } };
      } catch (error) {
        return {
          ...state,
          error: {
            code: 'invalid-device',
            severity: 'error',
            message: error instanceof Error ? error.message : '封装失败。',
            portRefs: [],
            deviceIds: [],
          },
        };
      }
    }

    case 'migrate-instance': {
      try {
        const result = migrateInstance(state.hier, state.modules, action.instanceId, action.targetVersion);
        const applied = applyStructural(
          state,
          result.graph,
          state.modules,
          `实例已迁移到 v${action.targetVersion}；${result.danglingWireIds.length} 条接线保留为悬空冲突`,
          '迁移模块实例',
        );
        return {
          ...applied,
          hint: result.danglingWireIds.length > 0
            ? `迁移完成：${result.danglingWireIds.length} 条指向已删/改向端口的接线已保留为悬空冲突（红色虚线），未自动改接。`
            : '迁移完成：端口按编号身份保持连接。',
        };
      } catch (error) {
        return {
          ...state,
          error: {
            code: 'module-unresolved',
            severity: 'error',
            message: error instanceof Error ? error.message : '迁移失败。',
            portRefs: [],
            deviceIds: [],
          },
        };
      }
    }

    case 'undo': {
      const previous = state.past[state.past.length - 1];
      if (!previous) return state;
      const current = snapshotOf(state, previous.label);
      const flat = derive(previous.hier, previous.modules);
      const validation = validateHierarchical(previous.hier, previous.modules);
      return {
        ...state,
        hier: previous.hier,
        modules: previous.modules,
        flat,
        values: previous.values,
        run: restoreRun(flat, previous.values, `已撤销「${previous.label}」，直接还原当时的稳定结果（未重算）`),
        past: state.past.slice(0, -1),
        future: [current, ...state.future].slice(0, HISTORY_LIMIT),
        warnings: validation.warnings,
        conflicts: validation.conflicts,
        error: null,
        dirty: true,
        selection: {},
        hint: `已撤销：${previous.label}`,
        revision: state.revision + 1,
      };
    }

    case 'redo': {
      const next = state.future[0];
      if (!next) return state;
      const current = snapshotOf(state, '重做前');
      const flat = derive(next.hier, next.modules);
      const validation = validateHierarchical(next.hier, next.modules);
      return {
        ...state,
        hier: next.hier,
        modules: next.modules,
        flat,
        values: next.values,
        run: restoreRun(flat, next.values, `已重做「${next.label}」，直接还原当时的稳定结果（未重算）`),
        past: [...state.past, current].slice(-HISTORY_LIMIT),
        future: state.future.slice(1),
        warnings: validation.warnings,
        conflicts: validation.conflicts,
        error: null,
        dirty: true,
        selection: {},
        hint: `已重做：${next.label}`,
        revision: state.revision + 1,
      };
    }

    case 'set-mode': {
      if (action.mode === state.mode) return state;
      return {
        ...state,
        mode: action.mode,
        run: emptyRun(
          state.flat.graph,
          action.mode === 'incremental'
            ? '已切换到增量传播：下一次改动只沿接线向下游传播。'
            : '已切换到全量重算：下一次改动用拓扑顺序遍历全图。',
        ),
        hint: action.mode === 'incremental'
          ? '增量模式：只重算变动可达的器件。'
          : '全量模式：每轮按拓扑顺序拜访全图。',
      };
    }

    case 'recompute': {
      const result = evaluateFull(state.flat.graph, state.values, '手动全量重算');
      return {
        ...state,
        values: result.values,
        run: wrapRun(state.flat, result.run),
        error: null,
        hint: '已按拓扑顺序重算全图。',
        revision: state.revision + 1,
      };
    }

    case 'select':
      return { ...state, selection: action.selection };

    case 'saved':
      return { ...state, dirty: false, projectName: action.projectName ?? state.projectName, hint: '工程已保存到 IndexedDB。' };

    case 'set-project-name':
      return { ...state, projectName: action.name, dirty: true };

    case 'dismiss-error':
      return { ...state, error: null };

    case 'set-hint':
      return { ...state, hint: action.hint };

    default:
      return state;
  }
}

export function selectedDevice(state: BenchState): BenchDevice | null {
  if (!state.selection.deviceId) return null;
  return state.hier.devices.find((device) => device.id === state.selection.deviceId) ?? null;
}

/** 派生：实例是否落后于库内最新版本（不存储，撤销定义提交后自动回正）。 */
export function isOutdated(state: BenchState, instance: ModuleInstance): boolean {
  const latest = latestModuleVersion(state.modules, instance.moduleId);
  return latest !== null && latest > instance.moduleVersion;
}
