import { DEVICE_DEFINITIONS, getPorts } from '../model/devices';
import { getModuleDefinition } from '../model/modules';
import type { ModuleInstance } from '../model/types';
import { isModuleInstance } from '../model/types';
import type { BenchState } from '../state/bench';
import { instanceInternalValues, instanceVersionLabel } from '../state/selectors';
import { signalInk } from '../styles/theme';
import { AndBody, NotBody, OrBody, ProbeBody, SwitchBody } from './deviceBodies';

interface Props {
  state: BenchState;
  instanceId: string;
  onClose: () => void;
  onToggleInternalSwitch: (instanceId: string, localId: string) => void;
}

/** 下钻视图：只读查看实例钉住版本的内部电路与该实例私有的信号/开关状态。 */
export function DrillView({ state, instanceId, onClose, onToggleInternalSwitch }: Props) {
  const instance = state.hier.devices.find(
    (device) => device.id === instanceId && isModuleInstance(device),
  ) as ModuleInstance | undefined;
  if (!instance) return null;
  const def = getModuleDefinition(state.modules, instance.moduleId, instance.moduleVersion);
  const versionInfo = instanceVersionLabel(instance, state.modules);
  const internal = instanceInternalValues(instance, state.values);

  return (
    <div className="modal" onClick={onClose}>
      <div className="modal-sheet drill-sheet" onClick={(event) => event.stopPropagation()} role="dialog" aria-label={`下钻 ${instance.name}`}>
        <div className="modal-head">
          <div>
            <h2>下钻 · {instance.name}</h2>
            <div className="drill-crumb">
              <span className="chip">顶层画布</span>
              <span className="crumb-sep">/</span>
              <span className="chip">{def?.name ?? '缺失模块'} v{instance.moduleVersion}</span>
              <span className="crumb-sep">/</span>
              <span className="chip">{instance.id}</span>
            </div>
          </div>
          <button className="btn small ghost" onClick={onClose}>返回上层</button>
        </div>

        <div className="modal-body">
          {versionInfo.outdated ? (
            <div className="warn-card" style={{ borderColor: '#d9b6a9', background: '#fdf1ec', color: '#7d2f1c' }}>
              该实例仍钉在 <b>v{versionInfo.pinned}</b>，库内已有 <b>v{versionInfo.latest}</b>。
              当前展示的是旧版内部电路与信号；在你显式迁移前，不会采用新版，也不会把旧版冒称为新版。
            </div>
          ) : null}
          {!def ? (
            <div className="error-card">模块定义 {instance.moduleId}@v{instance.moduleVersion} 缺失，无法展开内部；该子树按 X 处理。</div>
          ) : (
            <div className="drill-canvas-wrap">
              <svg className="bench-svg drill-svg" viewBox="0 0 1000 520" role="img" aria-label="模块内部电路">
                {def.body.wires.map((wire) => {
                  const fromDevice = def.body.devices.find((device) => device.id === wire.from.deviceId);
                  const toDevice = def.body.devices.find((device) => device.id === wire.to.deviceId);
                  if (!fromDevice || !toDevice || isModuleInstance(fromDevice) || isModuleInstance(toDevice)) {
                    return null;
                  }
                  const from = getPorts(fromDevice).find((port) => port.id === wire.from.portId);
                  const to = getPorts(toDevice).find((port) => port.id === wire.to.portId);
                  if (!from || !to) return null;
                  const value = internal[wire.from.deviceId];
                  const signal = value?.output ?? 'X';
                  return (
                    <g key={wire.id}>
                      <path
                        d={`M ${from.x} ${from.y} C ${from.x + 60} ${from.y}, ${to.x - 60} ${to.y}, ${to.x} ${to.y}`}
                        fill="none"
                        stroke={signalInk(signal)}
                        strokeWidth={2.2}
                        opacity={0.8}
                      />
                      <circle cx={from.x} cy={from.y} r={3.2} fill={signalInk(signal)} />
                    </g>
                  );
                })}

                {def.body.devices.filter((device) => !isModuleInstance(device)).map((device) => {
                  const value = internal[device.id];
                  const display = value?.display ?? null;
                  const effective = device.kind === 'switch'
                    ? { ...device, value: instance.switchValues[device.id] ?? device.value }
                    : device;
                  return (
                    <g
                      key={device.id}
                      onPointerDown={() => {
                        if (device.kind === 'switch') onToggleInternalSwitch(instance.id, device.id);
                      }}
                      style={{ cursor: device.kind === 'switch' ? 'pointer' : 'default' }}
                    >
                      {device.kind === 'switch' ? <SwitchBody device={effective} /> : null}
                      {device.kind === 'and' ? <AndBody device={device} /> : null}
                      {device.kind === 'or' ? <OrBody device={device} /> : null}
                      {device.kind === 'not' ? <NotBody device={device} /> : null}
                      {device.kind === 'probe' ? <ProbeBody device={device} display={display} /> : null}
                      <text x={device.x} y={device.y - 12} fill="#8c8475" fontSize="11" fontFamily="'IBM Plex Mono', monospace">
                        {device.name}
                      </text>
                      {device.kind !== 'probe' ? (
                        <text x={device.x + DEVICE_DEFINITIONS[device.kind].width / 2} y={device.y + DEVICE_DEFINITIONS[device.kind].height + 18} textAnchor="middle" fontSize="11" fill={signalInk(value?.output ?? null)} fontFamily="'IBM Plex Mono', monospace">
                          {value?.output ?? 'X'}
                        </text>
                      ) : null}
                    </g>
                  );
                })}
              </svg>
            </div>
          )}

          <p className="palette-hint">
            这里的开关与探针读数属于实例 <b>{instance.name}</b> 自己；同一模块的其它实例各有一份独立状态。
            点击内部开关可改变该实例的私有输入并重新传播。
          </p>
        </div>
      </div>
    </div>
  );
}
