import type { DeviceGraph } from './types';
import { demoGraph } from './document';

export type SampleId = 'fna' | 'or-clash' | 'not-x' | 'float';

export interface Sample {
  id: SampleId;
  title: string;
  detail: string;
  graph: DeviceGraph;
}

/** 1 XOR 1 = 0 keeps the demo so learners can watch both branches. */
export function sampleFna(): DeviceGraph {
  return demoGraph();
}

/** OR gate: one branch gives 1, the other unknown -> 1. */
export function sampleOrClash(): DeviceGraph {
  return {
    devices: [
      { id: 'oa', kind: 'switch', name: '开关A', x: 60, y: 150, value: 1 },
      { id: 'ob', kind: 'not', name: '非门B', x: 250, y: 340, value: 0 },
      { id: 'og', kind: 'or', name: '或门1', x: 470, y: 205, value: 0 },
      { id: 'op', kind: 'probe', name: '探针1', x: 700, y: 195, value: 0 },
    ],
    wires: [
      { id: 'ow-1', from: { deviceId: 'oa', portId: 'q' }, to: { deviceId: 'og', portId: 'a' } },
      { id: 'ow-2', from: { deviceId: 'ob', portId: 'q' }, to: { deviceId: 'og', portId: 'b' } },
      { id: 'ow-3', from: { deviceId: 'og', portId: 'q' }, to: { deviceId: 'op', portId: 'a' } },
    ],
  };
}

/** 1 -> NOT -> NOT: X propagates through both. */
export function sampleNotX(): DeviceGraph {
  return {
    devices: [
      { id: 'xs', kind: 'switch', name: '开关X', x: 60, y: 165, value: 1 },
      { id: 'x1', kind: 'not', name: '非门X1', x: 270, y: 160, value: 0 },
      { id: 'x2', kind: 'not', name: '非门X2', x: 450, y: 160, value: 0 },
      { id: 'xp', kind: 'probe', name: '探针X', x: 650, y: 160, value: 0 },
    ],
    wires: [
      { id: 'xw-1', from: { deviceId: 'xs', portId: 'q' }, to: { deviceId: 'x1', portId: 'a' } },
      { id: 'xw-2', from: { deviceId: 'x1', portId: 'q' }, to: { deviceId: 'x2', portId: 'a' } },
      { id: 'xw-3', from: { deviceId: 'x2', portId: 'q' }, to: { deviceId: 'xp', portId: 'a' } },
    ],
  };
}

/** Left feeds an AND with a floating right input: 0 wins, 1 and X stay X. */
export function sampleFloat(): DeviceGraph {
  return {
    devices: [
      { id: 'fa', kind: 'switch', name: '左开关', x: 60, y: 170, value: 0 },
      { id: 'fb', kind: 'switch', name: '右开关', x: 60, y: 340, value: 1 },
      { id: 'fg', kind: 'and', name: '与门F', x: 320, y: 215, value: 0 },
      { id: 'fp', kind: 'probe', name: '探针F', x: 570, y: 205, value: 0 },
    ],
    wires: [
      { id: 'fw-1', from: { deviceId: 'fa', portId: 'q' }, to: { deviceId: 'fg', portId: 'a' } },
      { id: 'fw-2', from: { deviceId: 'fg', portId: 'q' }, to: { deviceId: 'fp', portId: 'a' } },
    ],
  };
}

export const SAMPLES: Sample[] = [
  { id: 'fna', title: '左右双支路', detail: '与门 + 非门汇合，验证改一侧不重算另一侧', graph: sampleFna() },
  { id: 'or-clash', title: '或门带悬空', detail: '一路 1、一路悬空 X → 输出 1', graph: sampleOrClash() },
  { id: 'not-x', title: '非门串联', detail: 'X 经两级非门仍是 X', graph: sampleNotX() },
  { id: 'float', title: '与门遇 0', detail: '悬空 X 遇到 0 仍得 0', graph: sampleFloat() },
];
