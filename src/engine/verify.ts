import { demoGraph } from '../model/document';
import type { DeviceGraph, HierGraph, ModuleDefinition, ModuleInstance, PortRef } from '../model/types';
import { benchReducer, initialState, isOutdated, type BenchState } from '../state/bench';
import { evaluateFull, explainUnknown } from './evaluate';
import { addWire, removeWire, validateGraph } from './graph';
import { sanitizeGraph } from './sanitize';
import { flattenCircuit } from './flatten';
import { commitModuleDefinition, migrateInstance } from './moduleOps';
import { halfAdderModule } from '../model/moduleSamples';

export interface Assertion {
  label: string;
  pass: boolean;
  detail: string;
}

export interface VerifyStep {
  id: string;
  title: string;
  detail: string;
  mode: string;
  visited: string[];
  untouched: string[];
  probe: string;
  notes: string[];
  assertions: Assertion[];
}

export interface SanitizeCheck {
  title: string;
  detail: string;
  repairs: string[];
  evaluable: boolean;
  assertions: Assertion[];
}

export interface VerificationReport {
  steps: VerifyStep[];
  guards: VerifyStep;
  sanitize: SanitizeCheck;
  modules: VerifyStep;
  allPassed: boolean;
}

function assert(label: string, pass: boolean, detail: string): Assertion {
  return { label, pass, detail };
}

/** 模块库自检：双实例独立、版本钉住/迁移、删口保悬空、撤销回正、递归拒绝。 */
export function runModuleVerification(): VerifyStep {
  const step: VerifyStep = {
    id: 'modules',
    title: '子电路模块库',
    detail: '同一半加器放两份实例接不同开关，核对输出与内部探针独立；再走版本更新、迁移与悬空保留。',
    mode: 'module',
    visited: [],
    untouched: [],
    probe: '',
    notes: [],
    assertions: [],
  };
  const v1 = halfAdderModule();
  const inst = (id: string): ModuleInstance => ({
    id, kind: 'module', name: id, x: 300, y: 100,
    moduleId: v1.id, moduleVersion: 1, switchValues: {},
  });
  const hier: HierGraph = {
    devices: [
      { id: 'a1', kind: 'switch', name: 'A1', x: 0, y: 0, value: 1 },
      { id: 'b1', kind: 'switch', name: 'B1', x: 0, y: 60, value: 0 },
      { id: 'a2', kind: 'switch', name: 'A2', x: 0, y: 200, value: 1 },
      { id: 'b2', kind: 'switch', name: 'B2', x: 0, y: 260, value: 1 },
      inst('ha1'), inst('ha2'),
      { id: 'p1', kind: 'probe', name: '外探针1', x: 720, y: 120, value: 0 },
      { id: 'p2', kind: 'probe', name: '外探针2', x: 720, y: 320, value: 0 },
    ],
    wires: [
      { id: 't1', from: { deviceId: 'a1', portId: 'q' }, to: { deviceId: 'ha1', portId: 'p0' } },
      { id: 't2', from: { deviceId: 'b1', portId: 'q' }, to: { deviceId: 'ha1', portId: 'p1' } },
      { id: 't3', from: { deviceId: 'a2', portId: 'q' }, to: { deviceId: 'ha2', portId: 'p0' } },
      { id: 't4', from: { deviceId: 'b2', portId: 'q' }, to: { deviceId: 'ha2', portId: 'p1' } },
      { id: 't5', from: { deviceId: 'ha1', portId: 'p2' }, to: { deviceId: 'p1', portId: 'a' } },
      { id: 't6', from: { deviceId: 'ha2', portId: 'p2' }, to: { deviceId: 'p2', portId: 'a' } },
    ],
  };

  const flat0 = flattenCircuit(hier, [v1]);
  const full0 = evaluateFull(flat0.graph, {}, '模块自检初始化');
  let state: BenchState = { ...initialState(hier, [v1], full0.values, full0.run), projectName: '模块自检' };

  step.assertions.push(assert('两份实例内部器件 id 互不共享',
    flat0.graph.devices.some((d) => d.id === 'ha1/probe-sum') && flat0.graph.devices.some((d) => d.id === 'ha2/probe-sum'),
    'ha1/probe-sum 与 ha2/probe-sum 同时存在'));
  step.assertions.push(assert('实例一 1+0：和=1、进位=0',
    state.values['ha1/probe-sum'].display === 1 && state.values['ha1/probe-carry'].display === 0,
    `sum=${state.values['ha1/probe-sum'].display}, carry=${state.values['ha1/probe-carry'].display}`));
  step.assertions.push(assert('实例二 1+1：和=0、进位=1',
    state.values['ha2/probe-sum'].display === 0 && state.values['ha2/probe-carry'].display === 1,
    `sum=${state.values['ha2/probe-sum'].display}, carry=${state.values['ha2/probe-carry'].display}`));
  step.assertions.push(assert('两份外探针读数各自独立',
    state.values['p1'].display === 1 && state.values['p2'].display === 0,
    `p1=${state.values['p1'].display}, p2=${state.values['p2'].display}`));

  // 内部开关私有状态：通用反相模块，两实例各一份 switchValues。
  const innerMod: ModuleDefinition = {
    id: 'm-inv', name: '内开关反相', version: 1, createdAt: 0,
    body: {
      devices: [
        { id: 's', kind: 'switch', name: '内开关', x: 0, y: 0, value: 0 },
        { id: 'n', kind: 'not', name: '非门', x: 120, y: 0, value: 0 },
      ],
      wires: [{ id: 'w', from: { deviceId: 's', portId: 'q' }, to: { deviceId: 'n', portId: 'a' } }],
    },
    ports: [{ index: 0, label: 'Q', direction: 'out', bind: { deviceId: 'n', portId: 'q' } }],
  };
  const invHier: HierGraph = {
    devices: [
      { id: 'k1', kind: 'module', name: 'k1', x: 0, y: 0, moduleId: 'm-inv', moduleVersion: 1, switchValues: {} },
      { id: 'k2', kind: 'module', name: 'k2', x: 0, y: 0, moduleId: 'm-inv', moduleVersion: 1, switchValues: {} },
    ],
    wires: [],
  };
  const invFlat = flattenCircuit(invHier, [innerMod]);
  const invRun = evaluateFull(invFlat.graph, {}, '内部开关自检初始化');
  let invState: BenchState = { ...initialState(invHier, [innerMod], invRun.values, invRun.run) };
  invState = benchReducer(invState, { type: 'toggle-internal-switch', instanceId: 'k1', localId: 's' });
  step.assertions.push(assert('下钻拨内部开关只改该实例状态',
    (invState.hier.devices.find((d) => d.id === 'k1') as ModuleInstance).switchValues.s === 1
    && invState.values['k1/n'].output === 0 && invState.values['k2/n'].output === 1,
    `k1/n=${invState.values['k1/n'].output}, k2/n=${invState.values['k2/n'].output}`));

  // 提交 v2（仅改名，index 不变）→ outdated 派生、仍钉 v1、迁移不掉线。
  const renamedPorts = v1.ports.map((p) => (p.index === 0 ? { ...p, label: '输入甲' } : p));
  const renamed = commitModuleDefinition([v1], { id: v1.id, name: v1.name, body: v1.body, ports: renamedPorts });
  state = benchReducer(state, { type: 'commit-module', draft: { id: v1.id, name: v1.name, body: v1.body, ports: renamedPorts } });
  const ha1 = state.hier.devices.find((d) => d.id === 'ha1') as ModuleInstance;
  step.assertions.push(assert('定义更新后实例派生为待验证（outdated）', isOutdated(state, ha1),
    `ha1 钉 v${ha1.moduleVersion}，库最新 v${renamed.version}`));
  step.assertions.push(assert('迁移确认前仍用旧版本，未静默采用新版', ha1.moduleVersion === 1, `moduleVersion=${ha1.moduleVersion}`));
  const renamedMigration = migrateInstance(state.hier, state.modules, 'ha1', 2);
  step.assertions.push(assert('端口改名（同 index）迁移后接线不掉线',
    renamedMigration.danglingWireIds.length === 0 && renamedMigration.graph.wires.some((w) => w.id === 't1' && w.to.portId === 'p0'),
    `悬空数=${renamedMigration.danglingWireIds.length}`));

  // 删口 v2：迁移保留悬空冲突、不重接。
  const deleted = commitModuleDefinition([v1], {
    id: v1.id, name: v1.name, body: v1.body,
    ports: v1.ports.filter((p) => p.index !== 1),
  });
  const delMigration = migrateInstance(hier, deleted.modules, 'ha1', 2);
  const t2 = delMigration.graph.wires.find((w) => w.id === 't2');
  step.assertions.push(assert('删口后外线保留为悬空且不按排列重接',
    delMigration.danglingWireIds.includes('t2') && t2?.to.portId === 'p1' && !!t2?.hints?.to,
    `t2 仍指向 ${t2?.to.deviceId}.${t2?.to.portId}，hint=${t2?.hints?.to?.portId ?? '无'}`));

  // 撤销定义提交 → outdated 自动回正。
  state = benchReducer(state, { type: 'undo' });
  const ha1AfterUndo = state.hier.devices.find((d) => d.id === 'ha1') as ModuleInstance;
  step.assertions.push(assert('撤销接口修订后 outdated 回正、旧版仍是当前版', !isOutdated(state, ha1AfterUndo),
    `库最新版本回退，ha1 v${ha1AfterUndo.moduleVersion}`));

  // 直接递归保存被拒。
  let recursionRejected = false;
  try {
    commitModuleDefinition([], {
      id: 'self', name: '自引用',
      body: {
        devices: [{ id: 'me', kind: 'module', name: 'me', x: 0, y: 0, moduleId: 'self', moduleVersion: 1, switchValues: {} }],
        wires: [],
      },
      ports: [],
    });
  } catch {
    recursionRejected = true;
  }
  step.assertions.push(assert('直接递归的模块保存被拒绝', recursionRejected, 'commitModuleDefinition 抛出 ModuleOpError'));

  step.probe = `p1=${state.values['p1']?.display ?? '—'} / p2=${state.values['p2']?.display ?? '—'}`;
  return step;
}

function stateFrom(graph: DeviceGraph, name: string): BenchState {
  const full = evaluateFull(graph, {}, '自检初始化：全图重算');
  return {
    ...initialState(graph, [], full.values, full.run),
    projectName: name,
    dirty: false,
  };
}

function nameOf(state: BenchState, ids: string[]): string[] {
  return ids
    .map((id) => state.flat.graph.devices.find((device) => device.id === id)?.name ?? id)
    .filter((name, index, all) => all.indexOf(name) === index);
}

function probeValue(state: BenchState, probeId = 'probe-p'): string {
  const display = state.values[probeId]?.display;
  return display === 'X' ? 'X' : String(display ?? '—');
}

function describeScope(state: BenchState, step: VerifyStep) {
  step.mode = state.run.mode;
  step.visited = nameOf(state, state.run.visited);
  step.untouched = nameOf(state, state.run.untouched);
  step.probe = probeValue(state);
}

function makeStep(
  state: BenchState,
  id: string,
  title: string,
  detail: string,
  extraNotes: string[] = [],
): VerifyStep {
  const step: VerifyStep = {
    id,
    title,
    detail,
    mode: state.run.mode,
    visited: [],
    untouched: [],
    probe: '',
    notes: extraNotes,
    assertions: [],
  };
  describeScope(state, step);
  step.assertions.push({
    label: '本轮重算范围有记录',
    pass: state.run.visited.length > 0 || state.run.mode === 'restore',
    detail: `visited ${state.run.visited.length} / total ${state.flat.graph.devices.length}`,
  });
  return step;
}

function gateVisitedTwice(state: BenchState): boolean {
  return state.run.visited.filter((id) => id === 'gate-final').length > 1;
}

export function runVerification(): VerificationReport {
  const graph = demoGraph();
  let state = stateFrom(graph, '自检工程');
  const steps: VerifyStep[] = [];

  // Step 1: change left branch only.
  state = benchReducer(state, { type: 'toggle-switch', deviceId: 'sw-l' });
  const leftStep = makeStep(
    state,
    'left',
    '先改左侧：拨动开关1（1→0）',
    '只应重算左支路与汇合门之后，右侧非门与开关3不应被拜访。',
  );
  leftStep.notes.push(
    `左支路 与门1 = ${state.values['and-l']?.output}，探针 = ${leftStep.probe}；右侧非门1 = ${state.values['not-r']?.output} 保持 ${leftStep.untouched.includes('非门1') ? '（未拜访）' : '（被拜访）'}`,
  );
  leftStep.assertions.push({
    label: '改左时右支路未被拜访',
    pass: !state.run.visited.includes('not-r') && !state.run.visited.includes('sw-r'),
    detail: `本次拜访：${leftStep.visited.join('、')}`,
  });
  leftStep.assertions.push({
    label: '探针反映左支路新稳定值',
    pass: leftStep.probe === '0',
    detail: `探针 = ${leftStep.probe}（与门1 得 0）`,
  });
  steps.push(leftStep);

  // Step 2: change right branch.
  state = benchReducer(state, { type: 'toggle-switch', deviceId: 'sw-r' });
  const rightStep = makeStep(
    state,
    'right',
    '再改右侧：拨动开关3（0→1）',
    '只应重算右支路与汇合门之后；左支路本次不应被拜访。',
  );
  rightStep.assertions.push({
    label: '改右时左支路未被拜访',
    pass: !state.run.visited.includes('and-l') && !state.run.visited.includes('sw-l'),
    detail: `本次拜访：${rightStep.visited.join('、')}`,
  });
  rightStep.assertions.push({
    label: '汇合门只拜访一次',
    pass: !gateVisitedTwice(state),
    detail: `汇合门出现 ${state.run.visited.filter((id) => id === 'gate-final').length} 次`,
  });
  steps.push(rightStep);

  // Step 3: set up an unknown: left AND = 1 while final input floats.
  state = benchReducer(state, { type: 'toggle-switch', deviceId: 'sw-l' });
  const setupStep = makeStep(
    state,
    'setup-x',
    '把左侧恢复为 1，右侧非门为 0',
    '为下一步悬空输入制造「与门遇 0 得 0、另一路 X」的对照，先让左侧为 1。',
  );
  setupStep.assertions.push({
    label: '左支路回到 1',
    pass: state.values['and-l']?.output === 1,
    detail: `与门1 = ${state.values['and-l']?.output}`,
  });
  steps.push(setupStep);

  // Step 4: disconnect final input -> X.
  state = benchReducer(state, { type: 'delete-wire', wireId: 'w-5' });
  const disconnectStep = makeStep(
    state,
    'disconnect',
    '断开非门1 → 汇合门的输入',
    '探针应显示 X；解释必须指到悬空端口，而不是把途中态当成完成。',
  );
  disconnectStep.notes.push(...explainUnknown(state.flat.graph, state.values, 'probe-p'));
  disconnectStep.assertions.push({
    label: '探针显示未知 X',
    pass: disconnectStep.probe === 'X',
    detail: `探针 = ${disconnectStep.probe}（与门 1 与 X）`,
  });
  disconnectStep.assertions.push({
    label: '未知解释指到悬空端口',
    pass: explainUnknown(state.flat.graph, state.values, 'probe-p').some((note) => note.includes('悬空')),
    detail: explainUnknown(state.flat.graph, state.values, 'probe-p').join('；'),
  });
  disconnectStep.assertions.push({
    label: '汇合门输入仅本侧改变',
    pass: !state.run.visited.includes('and-l'),
    detail: `本次拜访：${disconnectStep.visited.join('、')}`,
  });
  steps.push(disconnectStep);

  // Step 5: undo restore.
  state = benchReducer(state, { type: 'undo' });
  const undoStep = makeStep(
    state,
    'undo',
    '撤销断开',
    '必须直接还原断开前的稳定值，不做重算，且运行记录注明快照恢复。',
  );
  undoStep.assertions.push({
    label: '撤销直接恢复稳定值',
    pass: undoStep.probe === '0' && state.run.mode === 'restore',
    detail: `探针 = ${undoStep.probe}，run.mode = ${state.run.mode}`,
  });
  undoStep.assertions.push({
    label: '撤销恢复的是原接线',
    pass: state.flat.graph.wires.some((wire) => wire.id === 'w-5'),
    detail: 'w-5 接线已回到图中',
  });
  steps.push(undoStep);

  // Step 6: simultaneous changes at both branches.
  state = benchReducer(state, { type: 'toggle-many', deviceIds: ['sw-l', 'sw-r'] });
  const mergeStep = makeStep(
    state,
    'merge',
    '两路同时变：同时拨动开关1和开关3',
    '汇合门即使两条入边都变，也只重算一次；探针只显示最终稳定值。',
  );
  mergeStep.assertions.push({
    label: '汇合门只重算一次',
    pass: !gateVisitedTwice(state),
    detail: `汇合门出现 ${state.run.visited.filter((id) => id === 'gate-final').length} 次`,
  });
  mergeStep.assertions.push({
    label: '探针只给出稳定值',
    pass: mergeStep.probe !== '搜索中',
    detail: `探针 = ${mergeStep.probe}`,
  });
  steps.push(mergeStep);

  // Guard checks on an isolated copy.
  const guardGraph = demoGraph();
  const guardStep: VerifyStep = {
    id: 'guards',
    title: '接线守卫',
    detail: '方向错误、重复接线、多源、反馈环必须在提交时拒绝，并保留原图，错误指到端口。',
    mode: 'validate',
    visited: [],
    untouched: [],
    probe: '',
    notes: [],
    assertions: [],
  };
  const before = guardGraph.wires.length;

  const direction = addWire(
    guardGraph,
    { deviceId: 'and-l', portId: 'a' },
    { deviceId: 'gate-final', portId: 'b' },
    'guard-direction',
  );
  guardStep.assertions.push({
    label: '方向错误被拒绝',
    pass: !direction.ok && direction.issues.some((entry) => entry.code === 'direction'),
    detail: direction.issues[0]?.message ?? '未被拒绝',
  });
  guardStep.notes.push(...direction.issues.map((entry) => entry.message));

  const duplicate = addWire(
    guardGraph,
    { deviceId: 'sw-l', portId: 'q' },
    { deviceId: 'and-l', portId: 'b' },
    'guard-duplicate',
  );
  guardStep.assertions.push({
    label: '重复接线被拒绝',
    pass: !duplicate.ok && duplicate.issues.some((entry) => entry.code === 'duplicate-wire'),
    detail: duplicate.issues[0]?.message ?? '未被拒绝',
  });
  guardStep.notes.push(...duplicate.issues.map((entry) => entry.message));

  const multi = addWire(
    guardGraph,
    { deviceId: 'sw-r', portId: 'q' },
    { deviceId: 'gate-final', portId: 'b' },
    'guard-multi',
  );
  guardStep.assertions.push({
    label: '多源被拒绝',
    pass: !multi.ok && multi.issues.some((entry) => entry.code === 'multi-source'),
    detail: multi.issues[0]?.message ?? '未被拒绝',
  });
  guardStep.notes.push(...multi.issues.map((entry) => entry.message));

  const preCycle: DeviceGraph = {
    devices: guardGraph.devices,
    wires: removeWire(guardGraph, 'w-2').wires,
  };
  const cycle = addWire(
    preCycle,
    { deviceId: 'gate-final', portId: 'q' },
    { deviceId: 'and-l', portId: 'a' },
    'guard-cycle',
  );
  guardStep.assertions.push({
    label: '反馈环被拒绝',
    pass: !cycle.ok && cycle.issues.some((entry) => entry.code === 'cycle'),
    detail: cycle.issues[0]?.message ?? '未被拒绝',
  });
  guardStep.notes.push(...cycle.issues.map((entry) => entry.message));
  guardStep.assertions.push({
    label: '失败后原图不变',
    pass: guardGraph.wires.length === before,
    detail: `原图 ${before} 条线，检查后仍为 ${guardGraph.wires.length} 条`,
  });
  guardStep.assertions.push({
    label: '错误均带端口定位',
    pass: [direction, duplicate, multi, cycle]
      .flatMap((attempt) => attempt.issues)
      .every((entry) => entry.portRefs.length > 0),
    detail: '每条错误的 portRefs 非空',
  });
  const guardValidation = validateGraph(guardGraph);
  guardStep.assertions.push({
    label: '原图仍可求值',
    pass: guardValidation.valid,
    detail: `${guardValidation.errors.length} 个错误`,
  });
  const guards = guardStep;

  // Reopen / sanitize check.
  const rawDevices = [
    { id: 's', kind: 'switch', name: '开关R', x: 40, y: 60, value: 1 },
    { id: 'n1', kind: 'not', name: '非门R1', x: 220, y: 40, value: 0 },
    { id: 'n2', kind: 'not', name: '非门R2', x: 400, y: 40, value: 0 },
  ];
  const rawWires = [
    { id: 'ok-1', from: { deviceId: 's', portId: 'q' }, to: { deviceId: 'n1', portId: 'a' } },
    { id: 'ok-2', from: { deviceId: 'n1', portId: 'q' }, to: { deviceId: 'n2', portId: 'a' } },
    { id: 'bad-cycle', from: { deviceId: 'n2', portId: 'q' }, to: { deviceId: 'n1', portId: 'a' } },
    { id: 'bad-dup', from: { deviceId: 's', portId: 'q' }, to: { deviceId: 'n1', portId: 'a' } },
    { id: 'bad-port', from: { deviceId: 'n1', portId: 'zz' }, to: { deviceId: 'n2', portId: 'a' } },
    { id: 'bad-direction', from: { deviceId: 'n1', portId: 'a' }, to: { deviceId: 'n2', portId: 'q' } },
    { id: 'bad-device', from: { deviceId: 'ghost', portId: 'q' }, to: { deviceId: 'n2', portId: 'a' } },
  ];
  const sanitized = sanitizeGraph({ devices: rawDevices, wires: rawWires });
  const sanitizeCheck: SanitizeCheck = {
    title: '重开工程校验',
    detail: '载入一份含无效端口、重复、多源/方向错误与反馈环的工程，修复后画面接线必须与求值一致。',
    repairs: sanitized.rejected.map((entry) => entry.message),
    evaluable: sanitized.evaluable,
    assertions: [
      {
        label: '报告定位到端口',
        pass: sanitized.rejected.every((entry) => entry.portRefs.length > 0),
        detail: `${sanitized.rejected.length} 条修复提示，均含端口引用`,
      },
      {
        label: '去掉无法求值的接线',
        pass: !sanitized.graph.wires.some((wire) => wire.id.startsWith('bad')),
        detail: `保留 ${sanitized.graph.wires.length} 条可求值接线`,
      },
      {
        label: '画面接线可被求值',
        pass: sanitized.evaluable,
        detail: sanitized.evaluable ? '拓扑顺序可建立' : '仍有环',
      },
      {
        label: '无悬空端口引用',
        pass: sanitized.graph.wires.every((wire) => {
          const fromDevice = sanitized.graph.devices.find((device) => device.id === wire.from.deviceId);
          const toDevice = sanitized.graph.devices.find((device) => device.id === wire.to.deviceId);
          return !!fromDevice && !!toDevice;
        }),
        detail: '所有线两端器件都存在',
      },
    ],
  };
  // The check intentionally exercises the sanitizer directly; this also
  // confirms a repaired document can be evaluated end to end.
  const repairedRun = evaluateFull(sanitized.graph, {}, '载入重算');
  sanitizeCheck.assertions.push({
    label: '修复后工程可重算',
    pass: repairedRun.run.steps.length === sanitized.graph.devices.length,
    detail: `${repairedRun.run.steps.length} 个器件完成求值`,
  });

  const moduleCheck = runModuleVerification();

  const allPassed =
    [...steps, guards, moduleCheck].every((step) => step.assertions.every((entry) => entry.pass))
    && sanitizeCheck.assertions.every((entry) => entry.pass);

  return { steps, guards, sanitize: sanitizeCheck, modules: moduleCheck, allPassed };
}

/** Exposed for tests that need the demo port refs. */
export const DEMO_PORTS = {
  leftSwitchOut: { deviceId: 'sw-l', portId: 'q' } as PortRef,
  finalGateOut: { deviceId: 'gate-final', portId: 'q' } as PortRef,
  finalGateInB: { deviceId: 'gate-final', portId: 'b' } as PortRef,
};
