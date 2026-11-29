import type { DeviceKind, Signal } from '../model/types';

/** Muted engineering-paper palette, one accent per signal. */
export const SIGNAL_COLORS: Record<string, string> = {
  '0': '#9a6b3f',
  '1': '#2f6f67',
  X: '#8b7fa8',
  idle: '#9c968a',
};

export const KIND_COLORS: Record<DeviceKind, string> = {
  switch: '#7a5a3a',
  and: '#2f6f67',
  or: '#3f6478',
  not: '#86566b',
  probe: '#5d6050',
};

export const UI = {
  paper: '#f3efe6',
  panel: '#faf7f0',
  ink: '#2b2a26',
  softInk: '#6c675c',
  line: '#d8d0c1',
  grid: '#e6dfd1',
  selected: '#b0713c',
  error: '#a4442e',
  warning: '#a6802f',
  shadow: '0 1px 2px rgba(43,42,38,0.08), 0 8px 24px rgba(43,42,38,0.06)',
};

export function signalInk(signal: Signal | null | undefined): string {
  if (signal === 1) return SIGNAL_COLORS['1'];
  if (signal === 0) return SIGNAL_COLORS['0'];
  if (signal === 'X') return SIGNAL_COLORS.X;
  return SIGNAL_COLORS.idle;
}

export function deviceName(kind: DeviceKind): string {
  return {
    switch: '开关',
    and: '与门',
    or: '或门',
    not: '非门',
    probe: '探针',
  }[kind];
}
