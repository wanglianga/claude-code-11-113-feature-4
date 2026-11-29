import { DEVICE_DEFINITIONS } from '../model/devices';
import type { Device, Signal } from '../model/types';

/** 开关图形体（纯展示）。 */
export function SwitchBody({ device }: { device: Device }) {
  const width = DEVICE_DEFINITIONS.switch.width;
  const height = DEVICE_DEFINITIONS.switch.height;
  const on = device.value === 1;
  return (
    <g style={{ pointerEvents: 'none' }}>
      <rect x={device.x} y={device.y} width={width} height={height} rx={15} fill="#efe8da" stroke="#c3b8a3" strokeWidth={1.4} />
      <rect x={device.x + 11} y={device.y + 25} width={78} height={22} rx={11} fill={on ? '#2f6f67' : '#d8cfbe'} />
      <circle cx={on ? device.x + 72 : device.x + 28} cy={device.y + 36} r={10} fill="#fbf7ee" stroke={on ? '#2f6f67' : '#a89d88'} strokeWidth={1.5} />
      <text
        x={device.x + 52}
        y={device.y + 41}
        textAnchor="middle"
        fontSize="13"
        fontWeight="700"
        fontFamily="'IBM Plex Mono', monospace"
        fill={on ? '#f6f2e8' : '#8c8475'}
      >
        {on ? '1' : '0'}
      </text>
      <text x={device.x + 101} y={device.y + 31} fontSize="10" fill="#9a9384" fontFamily="Inter, sans-serif">拨动</text>
      <text x={device.x + 101} y={device.y + 45} fontSize="10" fill="#9a9384" fontFamily="Inter, sans-serif">输入</text>
    </g>
  );
}

export function AndBody({ device }: { device: Device }) {
  const w = DEVICE_DEFINITIONS.and.width;
  const h = DEVICE_DEFINITIONS.and.height;
  const x = device.x;
  const y = device.y;
  const d = `M ${x} ${y} H ${x + 44} C ${x + 90} ${y + 6}, ${x + w} ${y + 26}, ${x + w} ${y + h / 2} C ${x + w} ${y + h - 26}, ${x + 90} ${y + h - 6}, ${x + 44} ${y + h} H ${x} Z`;
  return (
    <g style={{ pointerEvents: 'none' }}>
      <path d={d} fill="#dcebe6" stroke="#5d857d" strokeWidth={1.6} />
      <text x={x + 44} y={y + h / 2 + 6} textAnchor="middle" fontSize="19" fontWeight="700" fill="#2f6f67" fontFamily="'IBM Plex Mono', monospace">&amp;</text>
    </g>
  );
}

export function OrBody({ device }: { device: Device }) {
  const w = DEVICE_DEFINITIONS.or.width;
  const h = DEVICE_DEFINITIONS.or.height;
  const x = device.x;
  const y = device.y;
  const d = `M ${x} ${y} C ${x + 40} ${y + 2}, ${x + 76} ${y + 22}, ${x + w} ${y + h / 2} C ${x + 76} ${y + h - 22}, ${x + 40} ${y + h - 2}, ${x} ${y + h} C ${x + 16} ${y + h - 18}, ${x + 16} ${y + 18}, ${x} ${y} Z`;
  return (
    <g style={{ pointerEvents: 'none' }}>
      <path d={d} fill="#e2ecf0" stroke="#6e8c9c" strokeWidth={1.6} />
      <text x={x + 48} y={y + h / 2 + 6} textAnchor="middle" fontSize="16" fontWeight="700" fill="#3f6478" fontFamily="'IBM Plex Mono', monospace">≥1</text>
    </g>
  );
}

export function NotBody({ device }: { device: Device }) {
  const w = DEVICE_DEFINITIONS.not.width;
  const h = DEVICE_DEFINITIONS.not.height;
  const x = device.x;
  const y = device.y;
  const d = `M ${x + 6} ${y + 8} L ${x + w - 24} ${y + h / 2} L ${x + 6} ${y + h - 8} Z`;
  return (
    <g style={{ pointerEvents: 'none' }}>
      <path d={d} fill="#efe4e8" stroke="#9b7885" strokeWidth={1.6} />
      <circle cx={x + w - 17} cy={y + h / 2} r={7} fill="#fbf7ee" stroke="#9b7885" strokeWidth={1.6} />
      <text x={x + 40} y={y + h / 2 + 5} textAnchor="middle" fontSize="13" fontWeight="700" fill="#86566b" fontFamily="'IBM Plex Mono', monospace">¬</text>
    </g>
  );
}

export function ProbeBody({ device, display }: { device: Device; display: Signal | null }) {
  const w = DEVICE_DEFINITIONS.probe.width;
  const h = DEVICE_DEFINITIONS.probe.height;
  const usingText = display === null || display === undefined ? '—' : display === 'X' ? 'X' : String(display);
  const ink = display === 1 ? '#2f6f67' : display === 0 ? '#9a6b3f' : '#8b7fa8';
  const bg = display === 1 ? '#dcebe6' : display === 0 ? '#efe3d3' : '#e8e3f0';
  return (
    <g style={{ pointerEvents: 'none' }}>
      <rect x={device.x} y={device.y} width={w} height={h} rx={10} fill="#f7f2e8" stroke="#c3b8a3" strokeWidth={1.4} />
      <rect x={device.x + 11} y={device.y + 20} width={w - 22} height={46} rx={8} fill={bg} />
      <text
        x={device.x + w / 2}
        y={device.y + 53}
        textAnchor="middle"
        fontSize="30"
        fontWeight="700"
        fontFamily="'IBM Plex Mono', monospace"
        fill={ink}
      >
        {usingText}
      </text>
      <text x={device.x + w / 2} y={device.y + 84} textAnchor="middle" fontSize="10" fill="#9a9384" fontFamily="Inter, sans-serif">
        稳定值
      </text>
    </g>
  );
}
