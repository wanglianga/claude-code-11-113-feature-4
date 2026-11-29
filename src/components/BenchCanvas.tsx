import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { DEVICE_DEFINITIONS, findPort, getPorts, portKey } from '../model/devices';
import {
  MODULE_CARD,
  getModuleDefinition,
  moduleCardHeight,
  moduleInstancePorts,
} from '../model/modules';
import type {
  BenchDevice,
  Device,
  ModuleInstance,
  PlacedPort,
  PortDirection,
  PortRef,
  Signal,
} from '../model/types';
import { isModuleInstance } from '../model/types';
import { CANVAS, clampToCanvas, wireAt, wirePath, wireShape, type Point } from '../model/layout';
import { signalInk } from '../styles/theme';
import type { BenchState, Selection } from '../state/bench';
import { hierPortSignal, instancePortViews, isDanglingWire } from '../state/selectors';
import { AndBody, NotBody, OrBody, ProbeBody, SwitchBody } from './deviceBodies';

interface Props {
  state: BenchState;
  activeTraceDevice: string | null;
  onSelect: (selection: Selection) => void;
  onMove: (deviceId: string, x: number, y: number) => void;
  onToggle: (deviceId: string) => void;
  onConnect: (from: PortRef, to: PortRef) => void;
  onDropDevice: (kind: string, x: number, y: number) => void;
  onDeleteWire?: (wireId: string) => void;
  onDrill?: (instanceId: string) => void;
}

type DragState = {
  deviceId: string;
  pointerId: number;
  startClient: Point;
  origin: Point;
  moved: boolean;
};

type WiringState = {
  anchor: PortRef;
  anchorDirection: 'in' | 'out';
  pointer: Point;
  startClient: Point;
  pointerId: number | null;
  moved: boolean;
};

function effectiveDevices(state: BenchState, positions: Record<string, Point>): Map<string, BenchDevice> {
  const map = new Map<string, BenchDevice>();
  for (const device of state.hier.devices) {
    const override = positions[device.id];
    map.set(device.id, override ? { ...device, x: override.x, y: override.y } : device);
  }
  return map;
}

function resolvePortDirection(state: BenchState, ref: PortRef): PortDirection | null {
  const device = state.hier.devices.find((entry) => entry.id === ref.deviceId);
  if (!device) return null;
  if (!isModuleInstance(device)) return findPort(device, ref.portId)?.direction ?? null;
  const def = getModuleDefinition(state.modules, device.moduleId, device.moduleVersion);
  const port = def?.ports.find((entry) => `p${entry.index}` === ref.portId);
  return port?.direction ?? null;
}

/** 层级端口几何：基础器件查静态定义，实例查钉住版本端口布局。 */
function portOf(state: BenchState, devices: Map<string, BenchDevice>, ref: PortRef): PlacedPort | null {
  const device = devices.get(ref.deviceId);
  if (!device) return null;
  if (!isModuleInstance(device)) return findPort(device, ref.portId);
  const def = getModuleDefinition(state.modules, device.moduleId, device.moduleVersion);
  if (!def) return null;
  return moduleInstancePorts(device, def).find((port) => port.id === ref.portId) ?? null;
}

/** 端口已删除时的兜底锚点：把线收回到实例卡片边缘，保证悬空冲突仍可见。 */
function fallbackPort(state: BenchState, devices: Map<string, BenchDevice>, ref: PortRef): Point {
  const device = devices.get(ref.deviceId);
  if (device && isModuleInstance(device)) {
    const def = getModuleDefinition(state.modules, device.moduleId, device.moduleVersion);
    const index = Number(ref.portId.replace(/^p/, '')) || 0;
    const y = device.y + MODULE_CARD.headerHeight + index * MODULE_CARD.portGap + MODULE_CARD.paddingY / 2;
    const isInput = def?.ports.find((port) => `p${port.index}` === ref.portId)?.direction === 'in';
    return { x: isInput ? device.x : device.x + MODULE_CARD.width, y };
  }
  if (device) return { x: device.x, y: device.y };
  return { x: 40, y: 40 };
}

function usePortHitTest(ref: React.MutableRefObject<SVGSVGElement | null>) {
  return useCallback((clientX: number, clientY: number): PortRef | null => {
    const svg = ref.current;
    if (!svg) return null;
    const elements = document.elementsFromPoint(clientX, clientY);
    for (const element of elements) {
      if (!(element instanceof Element) || !svg.contains(element)) continue;
      const portElement = element.closest('[data-port-id]') as HTMLElement | null;
      if (portElement) {
        const deviceId = portElement.getAttribute('data-device-id');
        const portId = portElement.getAttribute('data-port-id');
        if (deviceId && portId) return { deviceId, portId };
      }
    }
    return null;
  }, [ref]);
}

function toBenchPoint(svg: SVGSVGElement | null, clientX: number, clientY: number): Point {
  if (!svg) return { x: 0, y: 0 };
  const point = svg.createSVGPoint();
  point.x = clientX;
  point.y = clientY;
  const matrix = svg.getScreenCTM();
  if (!matrix) return { x: 0, y: 0 };
  const local = point.matrixTransform(matrix.inverse());
  return { x: local.x, y: local.y };
}

function signalFill(signal: Signal | null) {
  return signal === 1 ? '#dcebe6' : signal === 0 ? '#efe3d3' : '#e8e3f0';
}

export function BenchCanvas(props: Props) {
  const { state, activeTraceDevice } = props;
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [positions, setPositions] = useState<Record<string, Point>>({});
  const [drag, setDrag] = useState<DragState | null>(null);
  const [wiring, setWiring] = useState<WiringState | null>(null);
  const [armed, setArmed] = useState<PortRef | null>(null);
  const [hoverPort, setHoverPort] = useState<PortRef | null>(null);
  const hitPort = usePortHitTest(svgRef);

  const devices = useMemo(() => effectiveDevices(state, positions), [state, positions]);
  const issuePorts = useMemo(() => {
    const keys = new Set<string>();
    if (state.error) for (const ref of state.error.portRefs) keys.add(portKey(ref));
    return keys;
  }, [state.error]);

  const wireView = useMemo(() => state.hier.wires.map((wire) => {
    let from = portOf(state, devices, wire.from);
    let to = portOf(state, devices, wire.to);
    const dangling = isDanglingWire(state, wire.id) || !from || !to;
    if (!from) from = fallbackPort(state, devices, wire.from) as PlacedPort;
    if (!to) to = fallbackPort(state, devices, wire.to) as PlacedPort;
    const signal = hierPortSignal(state.hier, state.flat.manifest, state.values, wire.from);
    return { wire, from, to, signal, dangling };
  }), [state.hier.wires, devices, state, state.values]);

  const finishWiring = useCallback(
    (target: PortRef | null, moved = true) => {
      if (!wiring) return;
      if (target && !moved && target.deviceId === wiring.anchor.deviceId && target.portId === wiring.anchor.portId) {
        setArmed(wiring.anchor);
        setWiring(null);
        setHoverPort(null);
        return;
      }
      if (target) {
        const anchorDirection = wiring.anchorDirection;
        const targetDirection = resolvePortDirection(state, target);
        if (targetDirection) {
          if (anchorDirection === 'out' && targetDirection === 'in') {
            props.onConnect(wiring.anchor, target);
          } else if (anchorDirection === 'in' && targetDirection === 'out') {
            props.onConnect(target, wiring.anchor);
          } else {
            props.onConnect(wiring.anchor, target);
          }
        }
      }
      setWiring(null);
      setArmed(null);
      setHoverPort(null);
    },
    [wiring, props, state],
  );

  useEffect(() => {
    if (!drag) return;
    const move = (event: PointerEvent) => {
      if (event.pointerId !== drag.pointerId) return;
      const dx = event.clientX - drag.startClient.x;
      const dy = event.clientY - drag.startClient.y;
      if (!drag.moved && Math.abs(dx) + Math.abs(dy) > 3) {
        setDrag((current) => (current ? { ...current, moved: true } : current));
      }
      if (!drag.moved && Math.abs(dx) + Math.abs(dy) <= 3) return;
      const svg = svgRef.current;
      if (!svg) return;
      const start = toBenchPoint(svg, drag.startClient.x, drag.startClient.y);
      const current = toBenchPoint(svg, event.clientX, event.clientY);
      const device = state.hier.devices.find((entry) => entry.id === drag.deviceId);
      if (!device) return;
      const width = isModuleInstance(device) ? MODULE_CARD.width : DEVICE_DEFINITIONS[device.kind].width;
      const height = isModuleInstance(device)
        ? moduleCardHeight(getModuleDefinition(state.modules, device.moduleId, device.moduleVersion) ?? { ports: [] } as never)
        : DEVICE_DEFINITIONS[device.kind].height;
      const raw = { x: drag.origin.x + (current.x - start.x), y: drag.origin.y + (current.y - start.y) };
      const clamped = clampToCanvas(raw.x, raw.y, width, height);
      setPositions((previous) => ({ ...previous, [drag.deviceId]: clamped }));
    };
    const up = () => {
      const final = positions[drag.deviceId];
      setDrag(null);
      if (final && drag.moved) {
        props.onMove(drag.deviceId, final.x, final.y);
      } else if (!drag.moved) {
        const device = state.hier.devices.find((entry) => entry.id === drag.deviceId);
        if (device && !isModuleInstance(device) && device.kind === 'switch') props.onToggle(device.id);
        props.onSelect({ deviceId: drag.deviceId });
      }
      setPositions((previous) => {
        if (!previous[drag.deviceId]) return previous;
        const next = { ...previous };
        delete next[drag.deviceId];
        return next;
      });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
  }, [drag, positions, props, state]);

  useEffect(() => {
    if (!wiring) return;
    const move = (event: PointerEvent) => {
      if (wiring.pointerId !== null && event.pointerId !== wiring.pointerId) return;
      const svg = svgRef.current;
      const point = toBenchPoint(svg, event.clientX, event.clientY);
      const hovered = hitPort(event.clientX, event.clientY);
      setHoverPort(hovered);
      setWiring((current) => {
        if (!current) return current;
        const moved = current.moved
          || Math.hypot(event.clientX - current.startClient.x, event.clientY - current.startClient.y) > 6;
        return { ...current, pointer: point, moved };
      });
    };
    const up = (event: PointerEvent) => {
      if (wiring.pointerId !== null && event.pointerId !== wiring.pointerId) return;
      const target = hitPort(event.clientX, event.clientY);
      finishWiring(target, wiring.moved);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
  }, [wiring, hitPort, finishWiring]);

  const onPortPointerDown = (ref: PortRef, direction: 'in' | 'out') => (event: ReactPointerEvent) => {
    event.stopPropagation();
    event.preventDefault();
    if (armed) {
      if (portKey(armed) !== portKey(ref)) {
        const armedDirection = resolvePortDirection(state, armed);
        if (armedDirection === 'out' && direction === 'in') props.onConnect(armed, ref);
        else if (armedDirection === 'in' && direction === 'out') props.onConnect(ref, armed);
        else props.onConnect(armed, ref);
      }
      setArmed(null);
      setWiring(null);
      return;
    }
    const svg = svgRef.current;
    const point = toBenchPoint(svg, event.clientX, event.clientY);
    setWiring({
      anchor: ref,
      anchorDirection: direction,
      pointer: point,
      startClient: { x: event.clientX, y: event.clientY },
      pointerId: event.pointerId,
      moved: false,
    });
  };

  const onDevicePointerDown = (device: BenchDevice) => (event: ReactPointerEvent) => {
    if ((event.target as Element).closest('[data-port-id]')) return;
    event.preventDefault();
    const svg = svgRef.current;
    void toBenchPoint(svg, event.clientX, event.clientY);
    props.onSelect({ deviceId: device.id });
    setDrag({
      deviceId: device.id,
      pointerId: event.pointerId,
      startClient: { x: event.clientX, y: event.clientY },
      origin: { x: device.x, y: device.y },
      moved: false,
    });
  };

  const onCanvasPointerMove = (event: ReactPointerEvent) => {
    if (drag) return;
    const hovered = hitPort(event.clientX, event.clientY);
    if (hovered) setHoverPort(hovered);
    else if (!wiring) setHoverPort(null);
  };

  const onCanvasPointerDown = (event: ReactPointerEvent) => {
    if ((event.target as Element).closest('[data-device-id]')) return;
    if ((event.target as Element).closest('[data-wire-id]')) return;
    props.onSelect({});
    if (armed) setArmed(null);
  };

  const onDrop = (event: React.DragEvent) => {
    event.preventDefault();
    const moduleId = event.dataTransfer.getData('application/x-logic-module');
    const kind = event.dataTransfer.getData('application/x-logic-kind');
    const svg = svgRef.current;
    const point = toBenchPoint(svg, event.clientX, event.clientY);
    if (moduleId) {
      props.onDropDevice(`module:${moduleId}`, point.x, point.y);
      return;
    }
    if (!kind) return;
    const def = DEVICE_DEFINITIONS[kind as Device['kind']];
    const spot = clampToCanvas(point.x - def.width / 2, point.y - def.height / 2, def.width, def.height);
    props.onDropDevice(kind, spot.x, spot.y);
  };

  const ghost = wiring ? portOf(state, devices, wiring.anchor) : null;
  const hoverPoint = useMemo(() => (hoverPort ? portOf(state, devices, hoverPort) : null), [hoverPort, devices, state]);

  return (
    <svg
      ref={svgRef}
      className="bench-svg"
      viewBox={`0 0 ${CANVAS.maxX} ${CANVAS.maxY}`}
      preserveAspectRatio="xMidYMid meet"
      onPointerDown={onCanvasPointerDown}
      onPointerMove={onCanvasPointerMove}
      onPointerLeave={() => { if (!wiring) setHoverPort(null); }}
      onDragOver={(event) => event.preventDefault()}
      onDrop={onDrop}
      role="application"
      aria-label="逻辑实验台画布"
    >
      <defs>
        <pattern id="bench-grid" width="20" height="20" patternUnits="userSpaceOnUse">
          <circle cx="1" cy="1" r="1" fill="#e2dacb" />
        </pattern>
        <filter id="device-shadow" x="-20%" y="-30%" width="140%" height="170%">
          <feDropShadow dx="0" dy="2" stdDeviation="3" floodColor="#2b2a26" floodOpacity="0.09" />
        </filter>
      </defs>
      <rect width={CANVAS.maxX} height={CANVAS.maxY} fill="url(#bench-grid)" opacity={0.85} />
      <rect width={CANVAS.maxX} height={CANVAS.maxY} fill="#fbf8f1" opacity={0.55} />

      {wireView.map((entry) => {
        if (!entry) return null;
        const { wire, from, to, signal, dangling } = entry;
        const selected = state.selection.wireId === wire.id;
        const shape = wireShape(from, to);
        const arrow = wireAt(shape, 0.66);
        const stroke = dangling ? '#a4442e' : selected ? '#b0713c' : signalInk(signal);
        return (
          <g key={wire.id} data-wire-id={wire.id}>
            <path
              d={shape.d}
              fill="none"
              stroke={stroke}
              strokeWidth={selected || dangling ? 3.2 : 2.2}
              strokeLinecap="round"
              strokeDasharray={dangling ? '7 5' : undefined}
              opacity={dangling ? 0.95 : 0.78}
              style={{ cursor: 'pointer' }}
              onPointerDown={(event) => { event.stopPropagation(); props.onSelect({ wireId: wire.id }); }}
            />
            <path d={shape.d} fill="none" stroke="transparent" strokeWidth={18} style={{ cursor: 'pointer' }}
              onPointerDown={(event) => { event.stopPropagation(); props.onSelect({ wireId: wire.id }); }}
            />
            {!dangling ? (
              <g transform={`translate(${arrow.point.x} ${arrow.point.y}) rotate(${arrow.angle})`} pointerEvents="none">
                <path d="M -5 -3.4 L 3.4 0 L -5 3.4 z" fill={stroke} opacity={0.92} />
              </g>
            ) : null}
            <circle cx={from.x} cy={from.y} r={3.2} fill={stroke} />
          </g>
        );
      })}

      {armed ? (() => {
        const anchor = portOf(state, devices, armed);
        return anchor ? (
          <g pointerEvents="none">
            <circle cx={anchor.x} cy={anchor.y} r={11} fill="none" stroke="#b0713c" strokeWidth={2} strokeDasharray="4 3" />
            <text x={anchor.x} y={anchor.y - 18} textAnchor="middle" fontSize="10" fill="#b0713c" fontFamily="'IBM Plex Mono', monospace">
              已选端口，点另一端
            </text>
          </g>
        ) : null;
      })() : null}

      {wiring && ghost ? (
        <g pointerEvents="none">
          <path
            d={wiring.anchorDirection === 'out' ? wirePath(ghost, hoverPoint ?? wiring.pointer) : wirePath(hoverPoint ?? wiring.pointer, ghost)}
            fill="none"
            stroke="#9c968a"
            strokeWidth={2}
            strokeDasharray="5 5"
            strokeLinecap="round"
            opacity={0.85}
          />
        </g>
      ) : null}

      {Array.from(devices.values()).map((device) => (
        isModuleInstance(device) ? (
          <ModuleNode
            key={device.id}
            state={state}
            instance={device}
            selected={state.selection.deviceId === device.id}
            issuePorts={issuePorts}
            hoverPort={hoverPort}
            armedPort={armed}
            onPointerDown={onDevicePointerDown(device)}
            onPortPointerDown={onPortPointerDown}
            onDrill={props.onDrill}
          />
        ) : (
          <PrimitiveNode
            key={device.id}
            state={state}
            device={device}
            selected={state.selection.deviceId === device.id}
            traced={activeTraceDevice === device.id}
            issuePorts={issuePorts}
            hoverPort={hoverPort}
            armedPort={armed}
            onPointerDown={onDevicePointerDown(device)}
            onPortPointerDown={onPortPointerDown}
          />
        )
      ))}

      {state.hier.devices.length === 0 ? (
        <g pointerEvents="none">
          <text x={CANVAS.maxX / 2} y={CANVAS.maxY / 2 - 20} textAnchor="middle" fill="#a39a8a" fontSize="19" fontFamily="Inter, sans-serif">
            从左侧拖入开关、门或模块，开始搭线路
          </text>
          <text x={CANVAS.maxX / 2} y={CANVAS.maxY / 2 + 10} textAnchor="middle" fill="#b7ae9d" fontSize="13" fontFamily="Inter, sans-serif">
            输出端口拖到输入端口即可接线；双击模块实例可下钻查看内部信号
          </text>
        </g>
      ) : null}
    </svg>
  );
}

interface NodeCommonProps {
  state: BenchState;
  issuePorts: Set<string>;
  hoverPort: PortRef | null;
  armedPort: PortRef | null;
  onPointerDown: (event: ReactPointerEvent) => void;
  onPortPointerDown: (ref: PortRef, direction: 'in' | 'out') => (event: ReactPointerEvent) => void;
}

function PrimitiveNode(props: NodeCommonProps & { device: Device; selected: boolean; traced: boolean }) {
  const { device, state } = props;
  const def = DEVICE_DEFINITIONS[device.kind];
  const ports = getPorts(device);
  const value = state.values[device.id];
  const display = value?.display ?? null;

  return (
    <g data-device-id={device.id} onPointerDown={props.onPointerDown} style={{ cursor: 'grab' }}>
      <rect
        x={device.x - 7}
        y={device.y - 7}
        width={def.width + 14}
        height={def.height + 14}
        rx={12}
        fill="#fbf7ee"
        stroke={props.traced ? '#b0713c' : props.selected ? '#d8b48b' : 'transparent'}
        strokeWidth={props.traced ? 2 : 1.4}
        strokeDasharray={props.traced ? '6 3' : undefined}
        opacity={0.92}
        filter="url(#device-shadow)"
      />
      {device.kind === 'switch' ? <SwitchBody device={device} /> : null}
      {device.kind === 'and' ? <AndBody device={device} /> : null}
      {device.kind === 'or' ? <OrBody device={device} /> : null}
      {device.kind === 'not' ? <NotBody device={device} /> : null}
      {device.kind === 'probe' ? <ProbeBody device={device} display={display} /> : null}

      <text x={device.x} y={device.y - 12} fill="#8c8475" fontSize="11" fontFamily="'IBM Plex Mono', monospace" style={{ pointerEvents: 'none', userSelect: 'none' }}>
        {device.name}
      </text>

      {device.kind !== 'probe' && def.outputs.length > 0 ? (
        <g style={{ pointerEvents: 'none' }}>
          <circle cx={device.x + def.width + 20} cy={device.y + def.height / 2} r={9.5} fill={signalFill(value?.output ?? null)} stroke={signalInk(value?.output ?? null)} strokeWidth={1.4} />
          <text x={device.x + def.width + 20} y={device.y + def.height / 2 + 4} textAnchor="middle" fontSize="11" fontWeight="700" fill={signalInk(value?.output ?? null)} fontFamily="'IBM Plex Mono', monospace">
            {value?.output === null || value?.output === undefined ? '·' : value.output}
          </text>
        </g>
      ) : null}

      {ports.map((port) => {
        const key = portKey({ deviceId: device.id, portId: port.id });
        const showLabel = device.kind !== 'switch' && device.kind !== 'probe';
        const signal = port.direction === 'in'
          ? (value?.inputs.find((input) => input.portId === port.id)?.signal ?? 'X')
          : (value?.output ?? null);
        const isIssue = props.issuePorts.has(key);
        const isHover = props.hoverPort?.deviceId === device.id && props.hoverPort.portId === port.id;
        const isArmed = props.armedPort?.deviceId === device.id && props.armedPort.portId === port.id;
        const floating = port.direction === 'in' && (value?.inputs.find((input) => input.portId === port.id)?.floating ?? false);
        return (
          <g key={port.id} data-device-id={device.id} data-port-id={port.id} onPointerDown={props.onPortPointerDown({ deviceId: device.id, portId: port.id }, port.direction)} style={{ cursor: 'crosshair' }}>
            <circle cx={port.x} cy={port.y} r={15} fill="transparent" />
            <circle cx={port.x} cy={port.y} r={isHover || isArmed ? 8.5 : 6.5} fill={port.direction === 'in' ? signalFill(signal) : '#fbf7ee'} stroke={isIssue ? '#a4442e' : isArmed ? '#b0713c' : signalInk(signal)} strokeWidth={isIssue ? 2.4 : isArmed ? 2.2 : 1.5} />
            {showLabel ? (
              <text x={port.x + (port.direction === 'in' ? 12 : -12)} y={port.y + 3.5} textAnchor={port.direction === 'in' ? 'start' : 'end'} fontSize="9.5" fontFamily="'IBM Plex Mono', monospace" fill="#8c8475" style={{ pointerEvents: 'none' }}>
                {port.id.toUpperCase()}
              </text>
            ) : null}
            {floating ? (
              <text x={port.x - 12} y={port.y - 12} textAnchor="end" fontSize="10" fontFamily="'IBM Plex Mono', monospace" fill="#8b7fa8" style={{ pointerEvents: 'none' }}>X</text>
            ) : null}
          </g>
        );
      })}
    </g>
  );
}

function ModuleNode(props: NodeCommonProps & { instance: ModuleInstance; selected: boolean; onDrill?: (id: string) => void }) {
  const { instance, state } = props;
  const def = getModuleDefinition(state.modules, instance.moduleId, instance.moduleVersion);
  const height = def ? moduleCardHeight(def) : MODULE_CARD.minHeight;
  const width = MODULE_CARD.width;
  const portViews = instancePortViews(instance, state.modules, state.flat.manifest, state.values);
  const unresolved = !def;

  return (
    <g data-device-id={instance.id} onPointerDown={props.onPointerDown} onDoubleClick={() => props.onDrill?.(instance.id)} style={{ cursor: 'grab' }}>
      <rect
        x={instance.x - 7}
        y={instance.y - 7}
        width={width + 14}
        height={height + 14}
        rx={12}
        fill={unresolved ? '#f6e7e2' : '#f4efe6'}
        stroke={props.selected ? '#b0713c' : unresolved ? '#a4442e' : '#8c7f6b'}
        strokeWidth={props.selected ? 2 : 1.4}
        strokeDasharray={unresolved ? '6 4' : undefined}
        filter="url(#device-shadow)"
      />
      <rect x={instance.x} y={instance.y} width={width} height={26} rx={8} fill={unresolved ? '#e7c9bf' : '#e3d8c4'} />
      <text x={instance.x + 10} y={instance.y + 17} fontSize="12" fontWeight="700" fill="#5c5446" fontFamily="Inter, sans-serif">
        {def?.name ?? '缺失模块'}
      </text>
      <text x={instance.x + width - 10} y={instance.y + 17} textAnchor="end" fontSize="10" fill="#8c8475" fontFamily="'IBM Plex Mono', monospace">
        v{instance.moduleVersion}
      </text>
      <text x={instance.x} y={instance.y - 12} fill="#8c8475" fontSize="11" fontFamily="'IBM Plex Mono', monospace" style={{ pointerEvents: 'none', userSelect: 'none' }}>
        {instance.name}
      </text>

      {portViews.map((port) => {
        const ref = { deviceId: instance.id, portId: port.id };
        const key = portKey(ref);
        const isIssue = props.issuePorts.has(key);
        const isHover = props.hoverPort?.deviceId === instance.id && props.hoverPort.portId === port.id;
        const isArmed = props.armedPort?.deviceId === instance.id && props.armedPort.portId === port.id;
        return (
          <g key={port.id} data-device-id={instance.id} data-port-id={port.id} onPointerDown={props.onPortPointerDown(ref, port.direction)} style={{ cursor: 'crosshair' }}>
            <circle cx={port.x} cy={port.y} r={15} fill="transparent" />
            <circle cx={port.x} cy={port.y} r={isHover || isArmed ? 8.5 : 6.5} fill={port.direction === 'in' ? signalFill(port.signal) : '#fbf7ee'} stroke={isIssue ? '#a4442e' : signalInk(port.signal)} strokeWidth={isIssue ? 2.4 : 1.5} />
            <text x={port.x + (port.direction === 'in' ? 10 : -10)} y={port.y + 3.5} textAnchor={port.direction === 'in' ? 'start' : 'end'} fontSize="9.5" fontFamily="'IBM Plex Mono', monospace" fill="#8c8475" style={{ pointerEvents: 'none' }}>
              {port.label}
            </text>
          </g>
        );
      })}
      <text x={instance.x + width / 2} y={instance.y + height - 6} textAnchor="middle" fontSize="9.5" fill="#9a9384" fontFamily="Inter, sans-serif" style={{ pointerEvents: 'none' }}>
        双击下钻
      </text>
    </g>
  );
}
