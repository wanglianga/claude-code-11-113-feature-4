import type {
  Device,
  DeviceDefinition,
  DeviceKind,
  PlacedPort,
  PortDef,
  PortRef,
} from './types';
import { createId } from './ids';

const IN = (id: string, label: string): PortDef => ({ id, label, direction: 'in' });
const OUT = (id: string, label: string): PortDef => ({ id, label, direction: 'out' });

export const DEVICE_DEFINITIONS: Record<DeviceKind, DeviceDefinition> = {
  switch: {
    kind: 'switch',
    label: '开关',
    description: '手动输入 0 / 1',
    width: 140,
    height: 70,
    inputs: [],
    outputs: [OUT('q', 'Q')],
  },
  and: {
    kind: 'and',
    label: '与门',
    description: '全 1 才输出 1',
    width: 118,
    height: 84,
    inputs: [IN('a', 'A'), IN('b', 'B')],
    outputs: [OUT('q', 'Q')],
  },
  or: {
    kind: 'or',
    label: '或门',
    description: '见 1 即输出 1',
    width: 118,
    height: 84,
    inputs: [IN('a', 'A'), IN('b', 'B')],
    outputs: [OUT('q', 'Q')],
  },
  not: {
    kind: 'not',
    label: '非门',
    description: '反相，X 保留',
    width: 108,
    height: 78,
    inputs: [IN('a', 'A')],
    outputs: [OUT('q', 'Q')],
  },
  probe: {
    kind: 'probe',
    label: '探针',
    description: '显示当前稳定值',
    width: 124,
    height: 100,
    inputs: [IN('a', 'A')],
    outputs: [],
  },
};

export const DEVICE_KINDS = Object.keys(DEVICE_DEFINITIONS) as DeviceKind[];

const AUTO_PREFIX: Record<DeviceKind, string> = {
  switch: '开关',
  and: '与门',
  or: '或门',
  not: '非门',
  probe: '探针',
};

export function nextDeviceName(kind: DeviceKind, devices: Device[]): string {
  const prefix = AUTO_PREFIX[kind];
  let max = 0;
  for (const device of devices) {
    if (device.kind !== kind) continue;
    const match = new RegExp(`^${prefix}(\\d+)$`).exec(device.name);
    if (match) max = Math.max(max, Number(match[1]));
  }
  return `${prefix}${max + 1}`;
}

export function createDevice(
  kind: DeviceKind,
  x: number,
  y: number,
  devices: Device[],
  overrides: Partial<Pick<Device, 'name' | 'value' | 'id'>> = {},
): Device {
  return {
    id: overrides.id ?? createId(kind),
    kind,
    name: overrides.name ?? nextDeviceName(kind, devices),
    x,
    y,
    value: overrides.value ?? 0,
  };
}

/** All ports of a device, in bench coordinates. */
export function getPorts(device: Device): PlacedPort[] {
  const def = DEVICE_DEFINITIONS[device.kind];
  const inputs = def.inputs.map((port, index) => {
    const y = def.inputs.length === 1
      ? device.y + def.height / 2
      : device.y + def.height * ((index + 1) / (def.inputs.length + 1));
    return { ...port, x: device.x, y };
  });
  const outputs = def.outputs.map((port) => ({
    ...port,
    x: device.x + def.width,
    y: device.y + def.height / 2,
  }));
  return [...inputs, ...outputs];
}

export function findPort(device: Device, portId: string): PlacedPort | null {
  return getPorts(device).find((port) => port.id === portId) ?? null;
}

export function getPortDef(device: Device, portId: string): PortDef | null {
  const def = DEVICE_DEFINITIONS[device.kind];
  return (
    def.inputs.find((port) => port.id === portId)
    ?? def.outputs.find((port) => port.id === portId)
    ?? null
  );
}

export function portKey(ref: PortRef): string {
  return `${ref.deviceId}:${ref.portId}`;
}

export function findDevice(devices: Device[], id: string): Device | undefined {
  return devices.find((device) => device.id === id);
}

