import { useEffect, useMemo, useState } from 'react';
import { DEVICE_DEFINITIONS } from '../model/devices';
import { getModuleDefinition, latestModuleVersion } from '../model/modules';
import type { Device, ModuleInstance, Signal } from '../model/types';
import { isModuleInstance } from '../model/types';
import { buildBasis, explainUnknown, signalLabel, type BasisNode, type ValueMap } from '../engine/evaluate';
import type { DeviceGraph } from '../model/types';
import { analyzeInstanceImpact } from '../engine/moduleOps';
import type { BenchState, Selection } from '../state/bench';
import { isOutdated } from '../state/bench';
import { hierPortSignal } from '../state/selectors';
import { KIND_COLORS } from '../styles/theme';
import { DeviceGlyph, IconUndo, IconRedo } from './icons';

interface Props {
  state: BenchState;
  activeTraceDevice: string | null;
  onSelect: (selection: Selection) => void;
  onToggle: (deviceId: string) => void;
  onDeleteDevice: (deviceId: string) => void;
  onDeleteWire: (wireId: string) => void;
  onRename: (deviceId: string, name: string) => void;
  onTrace: (deviceId: string | null) => void;
  onShowVerification: () => void;
  onDrill: (instanceId: string) => void;
  onMigrate: (instanceId: string, targetVersion: number) => void;
}

function SignalText({ signal }: { signal: Signal | null | undefined }) {
  if (signal === null || signal === undefined) return <span className="signal-text">·</span>;
  const cls = signal === 1 ? 'one' : signal === 0 ? 'zero' : 'x';
  const text = signal === 'X' ? 'X' : String(signal);
  return <span className={`signal-text ${cls}`}>{text}</span>;
}

function devicePorts(device: Device) {
  return DEVICE_DEFINITIONS[device.kind];
}

function RunPanel({
  state,
  onSelect,
  onTrace,
  activeTraceDevice,
}: {
  state: BenchState;
  onSelect: (selection: Selection) => void;
  onTrace: (deviceId: string | null) => void;
  activeTraceDevice: string | null;
}) {
  const changed = new Set(state.run.changed);
  const seeds = new Set(state.run.seeds);
  const modeLabel = {
    full: '全图重算',
    incremental: '增量传播',
    restore: '快照恢复',
    none: '未求值',
  }[state.run.mode] ?? state.run.mode;

  return (
    <section className="panel-section">
      <h3 className="panel-title">
        <span>本轮求值</span>
        <span className="count">{modeLabel}</span>
      </h3>
      <div className="run-meta">
        <span className={`badge mode-${state.run.mode}`}>{modeLabel}</span>
        <span className="badge">拜访 {state.run.visited.length}/{state.run.totalDevices}</span>
        <span className="badge">改动 {state.run.changed.length}</span>
        {state.run.mode === 'incremental' ? (
          <span className="badge">未拜访 {state.run.untouched.length}</span>
        ) : null}
      </div>
      <p className="reason-line">{state.run.reason}</p>

      {state.run.steps.length > 0 ? (
        <div className="step-list" role="list" aria-label="求值轨迹">
          {state.run.steps.map((step, index) => {
            const isChanged = changed.has(step.deviceId);
            const isSeed = seeds.has(step.deviceId);
            return (
              <button
                key={`${step.deviceId}-${index}`}
                type="button"
                className={`step-item ${isChanged ? 'changed' : ''} ${isSeed ? 'seed' : ''} ${activeTraceDevice === step.deviceId ? 'active' : ''}`}
                role="listitem"
                onClick={() => {
                  onSelect({ deviceId: step.deviceId });
                  onTrace(step.deviceId);
                }}
                style={{ textAlign: 'left', width: '100%', cursor: 'pointer', font: 'inherit', color: 'inherit' }}
                title="在画布上高亮该器件"
              >
                <span className="step-order">{String(index + 1).padStart(2, '0')}</span>
                <div className="step-body">
                  <div className="step-name">
                    {step.name}
                    {isSeed ? <span className="badge">变动源</span> : null}
                    {isChanged ? <span className="badge">值变</span> : null}
                  </div>
                  <div className="step-detail">
                    输入 {step.inputs.map((input) => signalLabel(input.signal)).join(' / ') || '—'} → 输出{' '}
                    <SignalText signal={step.display} /> <span className="step-sample">{step.kind}</span>
                  </div>
                  <div className="step-detail">
                    {step.reasons.join('；')} — {step.basis}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      ) : (
        <p className="empty-note">本轮没有重算记录。{state.run.reason}</p>
      )}

      {state.run.untouched.length > 0 ? (
        <div style={{ marginTop: 8 }}>
          <div className="panel-title"><span>本轮未拜访</span><span className="count">独立支路</span></div>
          <div className="visited-chips">
            {state.run.untouched.map((id) => {
              return (
                <span key={id} className="chip">
                  {state.flat.manifest.namePath(id)} {
                    (() => {
                      const display = state.values[id]?.display;
                      if (display === null || display === undefined) return '';
                      return display === 'X' ? '=X' : `=${display}`;
                    })()
                  }
                </span>
              );
            })}
          </div>
        </div>
      ) : null}
    </section>
  );
}

function BasisView({ graph, values, deviceId }: { graph: DeviceGraph; values: ValueMap; deviceId: string }) {
  const basis = useMemo(() => buildBasis(graph, values, deviceId), [graph, values, deviceId]);
  if (!basis) return null;
  const renderNode = (node: BasisNode, depth: number) => (
    <div key={`${node.deviceId}-${depth}-${node.name}`} className={`basis-node ${depth === 0 ? 'root' : ''} ${node.signal === 'X' ? 'basis-empty' : ''}`}>
      <div className="basis-row">
        <b>{node.name}</b>
        <SignalText signal={node.signal} />
        {node.input ? <span className="port-pill">via {node.input.label}</span> : null}
        {node.cycle ? <span className="badge">环</span> : null}
      </div>
      <p className="basis-rule">{node.rule}</p>
      {node.children.map((child) => renderNode(child, depth + 1))}
    </div>
  );
  return <div>{renderNode(basis, 0)}</div>;
}

function RenameRow({ device, onRename }: { device: Device; onRename: (id: string, name: string) => void }) {
  const [draft, setDraft] = useState(device.name);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!editing) setDraft(device.name);
  }, [device.name, editing]);
  const commit = () => {
    setEditing(false);
    const trimmed = draft.trim();
    if (trimmed && trimmed !== device.name) onRename(device.id, trimmed);
    else setDraft(device.name);
  };
  return (
    <div className="rename-row">
      <input
        aria-label="器件名称"
        value={draft}
        onChange={(event) => {
          setEditing(true);
          setDraft(event.target.value);
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.currentTarget.blur();
          }
        }}
        spellCheck={false}
      />
    </div>
  );
}

function DeviceDetail({
  state,
  device,
  onToggle,
  onDelete,
  onRename,
  onTrace,
  activeTraceDevice,
}: {
  state: BenchState;
  device: Device;
  onToggle: (id: string) => void;
  onDelete: (id: string) => void;
  onRename: (id: string, name: string) => void;
  onTrace: (id: string | null) => void;
  activeTraceDevice: string | null;
}) {
  const value = state.values[device.id];
  const def = devicePorts(device);
  const notes = device.kind === 'probe' ? explainUnknown(state.flat.graph, state.values, device.id) : [];
  const incoming = state.hier.wires.filter((wire) => wire.to.deviceId === device.id);
  const outgoing = state.hier.wires.filter((wire) => wire.from.deviceId === device.id);
  const traced = activeTraceDevice === device.id;

  return (
    <section className="panel-section">
      <div className="device-head">
        <span className="swatch" style={{ background: `${KIND_COLORS[device.kind]}1f` }}>
          <DeviceGlyph kind={device.kind} size={26} />
        </span>
        <span>
          <span className="dev-name">{device.name}</span>
          <span className="dev-kind">{def.label} · {def.description}</span>
        </span>
      </div>

      <RenameRow device={device} onRename={onRename} />
      <div className="rename-row">
        {device.kind === 'switch' ? (
          <button className="btn small" onClick={() => onToggle(device.id)} title="切换 0 / 1">
            {device.value === 1 ? '置 0' : '置 1'}
          </button>
        ) : null}
      </div>

      <div className="kv-grid">
        <span className="kv-key">类型</span>
        <span className="kv-val">{def.label}</span>
        {device.kind === 'switch' ? (
          <>
            <span className="kv-key">开关值</span>
            <span className="kv-val">{device.value}</span>
          </>
        ) : null}
        {device.kind !== 'probe' ? (
          <>
            <span className="kv-key">输出</span>
            <span className="kv-val"><SignalText signal={value?.output} /></span>
          </>
        ) : (
          <>
            <span className="kv-key">显示</span>
            <span className="kv-val"><SignalText signal={value?.display} /></span>
          </>
        )}
      </div>

      {def.inputs.length > 0 ? (
        <div>
          <div className="panel-title"><span>输入读数</span><span className="count">{incoming.length} 条线</span></div>
          {value?.inputs.map((input) => (
            <div className="input-row" key={input.portId}>
              <span className="port-pill">{input.portId}</span>
              <span className="input-source">
                {input.floating
                  ? '悬空（X）'
                  : `${state.hier.devices.find((entry) => entry.id === input.source?.deviceId)?.name ?? '?'}.${input.source?.portId}`}
              </span>
              <SignalText signal={input.signal} />
            </div>
          ))}
        </div>
      ) : null}

      {device.kind === 'probe' ? (
        <div style={{ marginTop: 8 }}>
          <div className="panel-title"><span>未知解释</span><span className="count">依据链</span></div>
          <>
            <ul className="note-list">
              {notes.map((note, index) => <li key={index}>{note}</li>)}
            </ul>
            <BasisView graph={state.flat.graph} values={state.values} deviceId={device.id} />
          </>
        </div>
      ) : (
        <div style={{ marginTop: 8 }}>
          <div className="panel-title"><span>值依据</span><span className="count">向上展开</span></div>
          <BasisView graph={state.flat.graph} values={state.values} deviceId={device.id} />
        </div>
      )}

      <div className="trace-controls">
        <button className="btn small" onClick={() => onTrace(traced ? null : device.id)} aria-pressed={traced}>
          {traced ? '取消轨迹高亮' : '高亮访问轨迹'}
        </button>
        <button className="btn small danger" onClick={() => onDelete(device.id)}>
          删除器件
        </button>
      </div>
      <p className="palette-hint" style={{ marginTop: 6 }}>
        出线 {outgoing.length} 条，入线 {incoming.length} 条。删除会同时清除相关接线与探针引用。
      </p>
    </section>
  );
}

function WireDetail({ state, wireId, onDelete }: { state: BenchState; wireId: string; onDelete: (id: string) => void }) {
  const wire = state.hier.wires.find((entry) => entry.id === wireId);
  if (!wire) return null;
  const fromDevice = state.hier.devices.find((device) => device.id === wire.from.deviceId);
  const toDevice = state.hier.devices.find((device) => device.id === wire.to.deviceId);
  const signal = hierPortSignal(state.hier, state.flat.manifest, state.values, wire.from);
  return (
    <section className="panel-section">
      <h3 className="panel-title"><span>接线</span><span className="count">{wire.id.slice(-8)}</span></h3>
      <div className="wire-card">
        <div className="wire-endpoints">
          <span>{fromDevice?.name ?? '?'}.{wire.from.portId}</span>
          <span className="wire-arrow">→</span>
          <span>{toDevice?.name ?? '?'}.{wire.to.portId}</span>
          <SignalText signal={signal} />
        </div>
        <div className="kv-grid" style={{ marginTop: 8 }}>
          <span className="kv-key">来源</span>
          <span className="kv-val">{fromDevice?.name}.{wire.from.portId}（输出）</span>
          <span className="kv-key">目标</span>
          <span className="kv-val">{toDevice?.name}.{wire.to.portId}（输入）</span>
          <span className="kv-key">当前信号</span>
          <span className="kv-val"><SignalText signal={signal} /></span>
        </div>
        <button className="btn small danger" onClick={() => onDelete(wire.id)}>断开这条线</button>
      </div>
      <p className="palette-hint" style={{ marginTop: 8 }}>断开后目标输入端变为悬空，信号按 X 处理。</p>
    </section>
  );
}

function ModuleInstanceDetail({
  state,
  instance,
  onRename,
  onDelete,
  onDrill,
  onMigrate,
}: {
  state: BenchState;
  instance: ModuleInstance;
  onRename: (id: string, name: string) => void;
  onDelete: (id: string) => void;
  onDrill: (id: string) => void;
  onMigrate: (id: string, targetVersion: number) => void;
}) {
  const def = getModuleDefinition(state.modules, instance.moduleId, instance.moduleVersion);
  const latest = latestModuleVersion(state.modules, instance.moduleId);
  const outdated = isOutdated(state, instance);
  const impact = useMemo(
    () => analyzeInstanceImpact(state.hier, state.modules, instance.id),
    [state.hier, state.modules, instance.id],
  );
  const instanceConflicts = state.conflicts.filter(
    (conflict) => conflict.deviceIds.includes(instance.id) || conflict.portRefs.some((ref) => ref.deviceId === instance.id),
  );

  return (
    <section className="panel-section">
      <div className="device-head">
        <span className="swatch" style={{ background: '#efe9dd' }}>
          <span style={{ fontSize: 18 }}>▦</span>
        </span>
        <span>
          <span className="dev-name">{instance.name}</span>
          <span className="dev-kind">{def?.name ?? '缺失模块'} · 模块实例 · v{instance.moduleVersion}</span>
        </span>
      </div>

      <RenameRow device={instance as unknown as Device} onRename={onRename} />

      {outdated && latest !== null ? (
        <div className="warn-card" style={{ borderColor: '#d9b6a9', background: '#fdf1ec', color: '#7d2f1c' }}>
          <b>待验证更新：</b>库内已有 v{latest}，本实例仍钉在 v{instance.moduleVersion}。
          求值继续使用旧版，未混用新版本。迁移前可下钻查看旧版内部。
        </div>
      ) : null}

      <div className="kv-grid">
        <span className="kv-key">模块</span>
        <span className="kv-val">{def?.name ?? instance.moduleId}</span>
        <span className="kv-key">钉住版本</span>
        <span className="kv-val">v{instance.moduleVersion}{outdated ? `（最新 v${latest}）` : ''}</span>
        <span className="kv-key">对外端口</span>
        <span className="kv-val">{def?.ports.length ?? 0} 个（按稳定编号连接）</span>
      </div>

      {impact && impact.portImpacts.length > 0 ? (
        <div>
          <div className="panel-title"><span>迁移影响</span><span className="count">v{impact.fromVersion}→v{impact.toVersion}</span></div>
          <ul className="note-list">
            {impact.portImpacts.map((portImpact) => (
              <li key={portImpact.index}>
                端口 p{portImpact.index}（{portImpact.label}）：
                {portImpact.change === 'removed' ? '已删除' : portImpact.change === 'direction-flipped' ? '方向已改变' : '已改名'}
                {portImpact.change === 'renamed' ? '（同编号，迁移后不掉线）' : '（相关外线将保留为悬空冲突，不自动改接）'}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {instanceConflicts.length > 0 ? (
        <div className="warn-card" style={{ borderColor: '#d9b6a9', background: '#fdf1ec', color: '#7d2f1c' }}>
          该实例有 {instanceConflicts.length} 条悬空/冲突接线，已保留待你处理。
        </div>
      ) : null}

      <div className="trace-controls">
        <button className="btn small" onClick={() => onDrill(instance.id)} disabled={!def}>
          下钻查看内部信号
        </button>
        {outdated && latest !== null ? (
          <button className="btn small primary" onClick={() => onMigrate(instance.id, latest)}>
            迁移到 v{latest}
          </button>
        ) : null}
        <button className="btn small danger" onClick={() => onDelete(instance.id)}>删除实例</button>
      </div>
      <p className="palette-hint" style={{ marginTop: 6 }}>
        实例共享模块定义，但内部开关与探针状态各自独立；删除实例会一并清除它的外线。
      </p>
    </section>
  );
}

function ErrorPanel({
  state,
  onSelect,
  onDismiss,
}: {
  state: BenchState;
  onSelect: (selection: Selection) => void;
  onDismiss: () => void;
}) {
  const { error, warnings } = state;
  return (
    <>
      {state.conflicts.length > 0 ? (
        <section className="panel-section">
          <h3 className="panel-title"><span>待裁决的模块冲突</span><span className="count">{state.conflicts.length}</span></h3>
          <div className="warn-card" style={{ borderColor: '#d9b6a9', background: '#fdf1ec', color: '#7d2f1c' }}>
            <b>这些接线被保留（红色虚线），没有删除或自动改接；相关输入按 X 求值：</b>
            <ul>
              {state.conflicts.map((conflict, index) => (
                <li key={index}>
                  {conflict.message}
                  {conflict.portRefs.length > 0 ? (
                    <span className="error-ports" style={{ display: 'flex', marginTop: 3 }}>
                      {conflict.portRefs.map((ref, i) => (
                        <button
                          key={`${ref.deviceId}:${ref.portId}:${i}`}
                          className="error-port"
                          onClick={() => onSelect({ deviceId: ref.deviceId })}
                        >
                          {ref.deviceId}.{ref.portId}
                        </button>
                      ))}
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        </section>
      ) : null}
      {error ? (
        <section className="panel-section">
          <h3 className="panel-title"><span>最近一次错误</span><span className="count">已拒绝</span></h3>
          <div className="error-card" role="alert">
            <div className="title">⚠ {error.code === 'cycle' ? '反馈环' : error.code === 'multi-source' ? '多源' : error.code === 'duplicate-wire' ? '重复接线' : error.code === 'direction' ? '方向错误' : '端点无效'}</div>
            {error.message}
            {error.portRefs.length > 0 ? (
              <div className="error-ports">
                {error.portRefs.map((ref, index) => (
                  <button
                    key={`${ref.deviceId}:${ref.portId}:${index}`}
                    className="error-port"
                    onClick={() => onSelect({ deviceId: ref.deviceId })}
                    title="定位到该器件"
                  >
                    {ref.deviceId}.{ref.portId}
                  </button>
                ))}
              </div>
            ) : null}
            <div style={{ marginTop: 6 }}>
              <button className="btn small ghost" onClick={onDismiss}>知道了</button>
            </div>
          </div>
        </section>
      ) : null}

      {state.repairs.length > 0 ? (
        <section className="panel-section">
          <h3 className="panel-title"><span>打开时修复</span><span className="count">{state.repairs.length}</span></h3>
          <div className="warn-card" style={{ borderColor: '#d9b6a9', background: '#fdf1ec', color: '#7d2f1c' }}>
            <b>已移除无法求值的接线，画面与求值一致：</b>
            <ul>
              {state.repairs.map((entry, index) => (
                <li key={index}>
                  {entry.message}
                  {entry.portRefs.length > 0 ? (
                    <span className="error-ports" style={{ display: 'flex', marginTop: 3 }}>
                      {entry.portRefs.map((ref, i) => {
                        const device = state.hier.devices.find((candidate) => candidate.id === ref.deviceId);
                        return (
                          <button
                            key={`${ref.deviceId}:${ref.portId}:${i}`}
                            className="error-port"
                            onClick={() => device && onSelect({ deviceId: ref.deviceId })}
                          >
                            {device?.name ?? ref.deviceId}.{ref.portId}
                          </button>
                        );
                      })}
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        </section>
      ) : null}

      {warnings.length > 0 ? (
        <section className="panel-section">
          <h3 className="panel-title"><span>提示</span><span className="count">{warnings.length}</span></h3>
          <div className="warn-card">
            <b>悬空输入按 X 处理（不是错误）：</b>
            <ul>
              {warnings.map((warning, index) => {
                const ref = warning.portRefs[0];
                const device = ref ? state.hier.devices.find((entry) => entry.id === ref.deviceId) : undefined;
                return (
                  <li key={index}>
                    <button
                      className="chip"
                      onClick={() => ref && onSelect({ deviceId: ref.deviceId })}
                      style={{ padding: '1px 5px' }}
                    >
                      {(device?.name ?? ref?.deviceId ?? '?')}.{ref?.portId}
                    </button>{' '}
                    — {warning.message}
                  </li>
                );
              })}
            </ul>
          </div>
        </section>
      ) : null}
    </>
  );
}

export function Inspector(props: Props) {
  const { state, onSelect } = props;
  const selectedDevice = state.selection.deviceId
    ? state.hier.devices.find((device) => device.id === state.selection.deviceId) ?? null
    : null;
  const selectedWireId = state.selection.wireId ?? null;

  return (
    <aside className="card inspector" aria-label="检视面板">
      {selectedDevice && isModuleInstance(selectedDevice) ? (
        <ModuleInstanceDetail
          state={state}
          instance={selectedDevice}
          onRename={props.onRename}
          onDelete={props.onDeleteDevice}
          onDrill={props.onDrill}
          onMigrate={props.onMigrate}
        />
      ) : selectedDevice ? (
        <DeviceDetail
          state={state}
          device={selectedDevice as Device}
          onToggle={props.onToggle}
          onDelete={props.onDeleteDevice}
          onRename={props.onRename}
          onTrace={props.onTrace}
          activeTraceDevice={props.activeTraceDevice}
        />
      ) : selectedWireId ? (
        <WireDetail state={state} wireId={selectedWireId} onDelete={props.onDeleteWire} />
      ) : (
        <section className="panel-section">
          <h3 className="panel-title"><span>检视</span></h3>
          <p className="empty-note">
            选择画布上的<b>器件</b>或<b>接线</b>查看输入读数、值依据与错误定位。探针会展开未知 X 的来源。
          </p>
          <p className="empty-note">
            切换上方求值模式，观察左侧「本轮求值」里拜访范围的变化：<b>全图</b>每次拜访所有器件，<b>增量</b>只沿变动输出向下游传播。
          </p>
        </section>
      )}

      <RunPanel
        state={state}
        onSelect={onSelect}
        onTrace={props.onTrace}
        activeTraceDevice={props.activeTraceDevice}
      />

      <ErrorPanel
        state={state}
        onSelect={onSelect}
        onDismiss={() => props.onSelect({})}
      />

      <section className="panel-section">
        <div className="panel-title"><span>自检</span><span className="count">可复现</span></div>
        <p className="empty-note">
          用同一张样例依次改左、改右、断输入并撤销，核对重算范围、探针结果与 X 解释。
        </p>
        <div className="trace-controls">
          <button className="btn small" onClick={props.onShowVerification}>运行自检报告</button>
          <span className="chip">撤销 {state.past.length}</span>
          <span className="chip">重做 {state.future.length}</span>
        </div>
        <div className="trace-controls">
          <span className="chip"><IconUndo /> Ctrl+Z</span>
          <span className="chip"><IconRedo /> Ctrl+Shift+Z</span>
        </div>
      </section>
    </aside>
  );
}
