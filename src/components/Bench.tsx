import { useCallback, useMemo, useState } from 'react';
import { DEVICE_DEFINITIONS } from '../model/devices';
import type { DeviceKind } from '../model/types';
import { isModuleInstance } from '../model/types';
import { findFreeSpot } from '../model/layout';
import type { ModuleDraft } from '../engine/moduleOps';
import { BenchCanvas } from './BenchCanvas';
import { Palette } from './Palette';
import { Inspector } from './Inspector';
import { VerificationModal } from './VerificationModal';
import { ProjectsDialog } from './ProjectsDialog';
import { DrillView } from './DrillView';
import { ModuleEditorDialog } from './ModuleEditorDialog';
import { BrandGlyph, IconRedo, IconUndo } from './icons';
import type { BenchState } from '../state/bench';
import type { SampleId } from '../model/samples';

interface Props {
  state: BenchState;
  activeTraceDevice: string | null;
  onSelect: (selection: { deviceId?: string; wireId?: string }) => void;
  onMove: (deviceId: string, x: number, y: number) => void;
  onToggle: (deviceId: string) => void;
  onToggleInternalSwitch: (instanceId: string, localId: string) => void;
  onConnect: (from: { deviceId: string; portId: string }, to: { deviceId: string; portId: string }) => void;
  onDeleteWire: (wireId: string) => void;
  onDeleteDevice: (deviceId: string) => void;
  onRename: (deviceId: string, name: string) => void;
  onDropDevice: (kindOrModule: string, x: number, y: number) => void;
  onSetMode: (mode: 'incremental' | 'full') => void;
  onUndo: () => void;
  onRedo: () => void;
  onRecompute: () => void;
  onNewProject: () => void;
  onLoadSample: (sampleId: SampleId) => void;
  onSave: (name: string) => void;
  onLoadProject: (id: string) => void;
  onDeleteProject: (id: string) => void;
  onOpenProjects: () => void;
  onCloseProjects: () => void;
  projectsOpen: boolean;
  onTrace: (deviceId: string | null) => void;
  onRenameProject: (name: string) => void;
  storageReady: boolean;
  onAddInstance: (moduleId: string) => void;
  onEncapsulate: (selectedIds: string[], name: string, origin: { x: number; y: number }) => void;
  onCommitModule: (draft: ModuleDraft) => string | null;
  onMigrate: (instanceId: string, targetVersion: number) => void;
}

export function Bench(props: Props) {
  const { state } = props;
  const [verificationOpen, setVerificationOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [drillInstanceId, setDrillInstanceId] = useState<string | null>(null);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [editingModuleId, setEditingModuleId] = useState<string | undefined>(undefined);

  const openVerification = useCallback(() => setVerificationOpen(true), []);

  const addToSpot = useCallback(
    (kind: DeviceKind) => {
      const def = DEVICE_DEFINITIONS[kind];
      const spot = findFreeSpot(def.width, def.height, state.hier.devices);
      props.onDropDevice(kind, spot.x, spot.y);
    },
    [props, state.hier.devices],
  );

  const addInstanceToSpot = useCallback(
    (moduleId: string) => {
      props.onAddInstance(moduleId);
    },
    [props],
  );

  const handleEncapsulate = useCallback(() => {
    const selectedId = state.selection.deviceId;
    const device = selectedId ? state.hier.devices.find((entry) => entry.id === selectedId) : undefined;
    if (!device || isModuleInstance(device)) return;
    props.onEncapsulate([device.id], `${device.name}子电路`, { x: device.x, y: device.y });
  }, [props, state.selection.deviceId, state.hier.devices]);

  const openLibraryNew = useCallback(() => {
    setEditingModuleId(undefined);
    setLibraryOpen(true);
  }, []);

  const handleEditModule = useCallback((moduleId: string) => {
    setEditingModuleId(moduleId);
    setLibraryOpen(true);
  }, []);

  const selectedName = useMemo(() => {
    if (state.selection.deviceId) {
      return state.hier.devices.find((device) => device.id === state.selection.deviceId)?.name ?? null;
    }
    return null;
  }, [state.selection, state.hier.devices]);

  const mode = state.mode;
  const latestStep = state.run.steps[state.run.steps.length - 1] ?? null;
  const instanceCount = state.hier.devices.filter(isModuleInstance).length;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark"><BrandGlyph /></span>
          <span>
            <span className="brand-title">逻辑实验台</span>
            <span className="brand-sub">Logic Bench · 本地模拟 · 支持子电路模块</span>
          </span>
        </div>

        <div className="project-field">
          <span className={state.dirty ? 'dot-dirty' : 'dot-clean'} title={state.dirty ? '有未保存改动' : '已保存'} />
          <input
            value={state.projectName}
            onChange={(event) => props.onRenameProject(event.target.value)}
            aria-label="工程名称"
            spellCheck={false}
          />
        </div>

        <div className="toolbar-cluster">
          <button className="btn" onClick={props.onUndo} disabled={state.past.length === 0} title="撤销 (Ctrl+Z)">
            <IconUndo /> 撤销
          </button>
          <button className="btn" onClick={props.onRedo} disabled={state.future.length === 0} title="重做 (Ctrl+Shift+Z)">
            <IconRedo /> 重做
          </button>
          <button className="btn ghost" onClick={props.onRecompute} title="按拓扑顺序全图重算（不改动图）">
            全部重算
          </button>
        </div>

        <div className="toolbar-spacer" />

        <div className="mode-switch" role="group" aria-label="求值模式">
          <button
            className="mode-option"
            aria-pressed={mode === 'incremental'}
            onClick={() => props.onSetMode('incremental')}
            title="改动后只沿接线向下游传播"
          >
            增量传播
          </button>
          <button
            className="mode-option"
            aria-pressed={mode === 'full'}
            onClick={() => props.onSetMode('full')}
            title="每次改动都按拓扑顺序拜访全图"
          >
            全图重算
          </button>
        </div>
        <span className="mode-note">
          {mode === 'incremental' ? '只算变动可达的下游' : '每轮遍历全图'}
        </span>

        <div className="window-controls">
          <button className="btn" onClick={() => setHelpOpen(true)}>说明</button>
          <button className="btn" onClick={props.onOpenProjects} title="打开 / 保存工程">
            工程
          </button>
          <button className="btn primary" onClick={() => props.onSave(state.projectName)} disabled={!props.storageReady}>
            保存
          </button>
        </div>
      </header>

      <div className="hint-strip">
        <span className="signal-key"><span className="signal-chip one">1</span> 高</span>
        <span className="signal-key"><span className="signal-chip zero">0</span> 低</span>
        <span className="signal-key"><span className="signal-chip x">X</span> 未知（悬空或无法确定）</span>
        <span className="hint-sep" />
        <span className="hint-item">模块实例<b>共享定义、各自独立状态</b>；双击实例下钻</span>
        <span className="hint-sep" />
        <span className="hint-item">端口按<b>稳定编号</b>连接，删口保留悬空红线、不自动改接</span>
      </div>

      <div className="workspace">
        <Palette
          onAdd={addToSpot}
          onLoadSample={props.onLoadSample}
          modules={state.modules}
          onAddInstance={addInstanceToSpot}
          onEncapsulate={handleEncapsulate}
          onOpenLibrary={openLibraryNew}
          onEditModule={handleEditModule}
          hasSelection={(() => {
            const selected = state.selection.deviceId
              ? state.hier.devices.find((d) => d.id === state.selection.deviceId)
              : undefined;
            return !!selected && !isModuleInstance(selected);
          })()}
        />

        <div className="canvas-shell">
          <div className="canvas-wrap">
            <BenchCanvas
              state={state}
              activeTraceDevice={props.activeTraceDevice}
              onSelect={props.onSelect}
              onMove={props.onMove}
              onToggle={props.onToggle}
              onConnect={props.onConnect}
              onDropDevice={props.onDropDevice}
              onDeleteWire={props.onDeleteWire}
              onDrill={setDrillInstanceId}
            />
          </div>
          <div className="canvas-overlay">
            <div className="canvas-badge run">
              <span className={`badge mode-${state.run.mode}`}>
                {state.run.mode === 'full' ? '全图' : state.run.mode === 'incremental' ? '增量' : state.run.mode === 'restore' ? '快照' : '待求值'}
              </span>
              <span>
                最后：<strong>{state.run.reason}</strong>
              </span>
            </div>
            {latestStep ? (
              <div className="canvas-badge">
                探针与门输出均为<b>稳定值</b>；模块实例的内部信号在「下钻」里按实例独立查看
              </div>
            ) : null}
          </div>
        </div>

        <Inspector
          state={state}
          activeTraceDevice={props.activeTraceDevice}
          onSelect={props.onSelect}
          onToggle={props.onToggle}
          onDeleteDevice={props.onDeleteDevice}
          onDeleteWire={props.onDeleteWire}
          onRename={props.onRename}
          onTrace={props.onTrace}
          onShowVerification={openVerification}
          onDrill={setDrillInstanceId}
          onMigrate={props.onMigrate}
        />
      </div>

      <div className="statusbar">
        <span className={`status-main ${state.error ? 'error' : state.warnings.length > 0 || state.conflicts.length > 0 ? 'warn' : ''}`}>
          {state.error
            ? `接线被拒绝：${state.error.message}`
            : state.hint ?? (state.conflicts.length > 0
              ? `${state.conflicts.length} 个模块悬空冲突待处理（红色虚线，按 X 求值）。`
              : state.warnings.length > 0 ? `${state.warnings.length} 个悬空输入按 X 处理。` : '就绪。')}
        </span>
        <span className="spacer" />
        {selectedName ? <span className="crumb">选中 {selectedName}</span> : null}
        <span className="crumb">v{state.revision}</span>
        <span className="crumb">器件 {state.hier.devices.length - instanceCount} · 实例 {instanceCount} · 展开 {state.flat.graph.devices.length} · 接线 {state.hier.wires.length}</span>
        <span className="crumb">{props.storageReady ? 'IndexedDB 可用' : 'IndexedDB 不可用'}</span>
      </div>

      {verificationOpen ? <VerificationModal onClose={() => setVerificationOpen(false)} /> : null}

      {props.projectsOpen ? (
        <ProjectsDialog
          currentName={state.projectName}
          currentDirty={state.dirty}
          onClose={props.onCloseProjects}
          onSave={props.onSave}
          onLoad={props.onLoadProject}
          onDelete={props.onDeleteProject}
          onNew={props.onNewProject}
        />
      ) : null}

      {drillInstanceId ? (
        <DrillView
          state={state}
          instanceId={drillInstanceId}
          onClose={() => setDrillInstanceId(null)}
          onToggleInternalSwitch={props.onToggleInternalSwitch}
        />
      ) : null}

      {libraryOpen ? (
        <ModuleEditorDialog
          modules={state.modules}
          editingModuleId={editingModuleId}
          onCommit={props.onCommitModule}
          onClose={() => setLibraryOpen(false)}
        />
      ) : null}

      {helpOpen ? (
        <div className="modal" onClick={() => setHelpOpen(false)}>
          <div className="modal-sheet" onClick={(event) => event.stopPropagation()} role="dialog" aria-label="使用说明">
            <div className="modal-head">
              <h2>使用说明</h2>
              <button className="btn small ghost" onClick={() => setHelpOpen(false)}>关闭</button>
            </div>
            <div className="modal-body">
              <p className="local-note">
                <b>基础搭建：</b>从左侧点击或拖入开关、与门、或门、非门、探针；从输出端口拖到输入端口提交接线。
              </p>
              <p className="local-note">
                <b>子电路模块：</b>选中器件后点「封装选中器件」可生成模块并替换为实例；或用「新建/编辑」从半加器模板建模块。
                模块出现在模块库，点击或拖入即可放置多份实例；<b>共享同一份定义，但每份实例的内部开关、探针与输出各自独立</b>。
              </p>
              <p className="local-note">
                <b>下钻：</b>双击模块实例（或检视面板「下钻查看内部信号」）进入该实例私有的内部电路，可拨动它自己的内部开关；面包屑可返回上层。
              </p>
              <p className="local-note">
                <b>版本治理：</b>模块每次保存生成新版本，旧实例钉在旧版本并提示「待验证更新」，不会静默混用新版。
                端口改名因编号不变而不掉线；删口或改方向会在迁移时把受影响外线<b>保留为悬空红线</b>，绝不按排列改接到别的口；显式迁移后才采用新版。
              </p>
              <p className="local-note">
                <b>嵌套与递归：</b>模块内可再放模块实例；直接或间接自引用在保存时拒绝，展平后的组合环在接线提交时拒绝。
              </p>
              <p className="local-note">
                <b>持久化：</b>工程（含模块全部版本、实例私有开关值、悬空冲突）存入 IndexedDB；重开后接线、独立状态与版本提示都保留。
              </p>
            </div>
          </div>
        </div>
      ) : null}

      <div className="footer-note">所有计算在浏览器本地完成，无后端、无预画真值表；模块经确定性展平后复用同一套三值引擎。</div>
    </div>
  );
}
