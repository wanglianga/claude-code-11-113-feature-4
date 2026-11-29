import type { HierGraph, ModuleDefinition } from './types';

/**
 * 内置半加器模板。基础器件没有 XOR，用 OR + AND + NOT 组合出异或：
 * SUM = (A OR B) AND NOT(A AND B)，CARRY = A AND B。
 * 输入端口用 extraBinds 把 A/B 同时扇出到与门和或门；内部两个探针给出
 * 每份实例各自独立的和/进位读数。
 */
export function halfAdderModule(id = 'mod-half-adder', version = 1): ModuleDefinition {
  const body: HierGraph = {
    devices: [
      { id: 'and-ha', kind: 'and', name: '进位与门', x: 260, y: 70, value: 0 },
      { id: 'or-ha', kind: 'or', name: '异或或门', x: 260, y: 210, value: 0 },
      { id: 'not-ha', kind: 'not', name: '异或非门', x: 470, y: 200, value: 0 },
      { id: 'and-xor', kind: 'and', name: '求和与门', x: 660, y: 150, value: 0 },
      { id: 'probe-sum', kind: 'probe', name: '和探针', x: 860, y: 130, value: 0 },
      { id: 'probe-carry', kind: 'probe', name: '进位探针', x: 480, y: 40, value: 0 },
    ],
    wires: [
      // 异或第二段：OR 与 “AND 取反” 再 AND。这里用 NOT(AND) 与 OR 汇合。
      { id: 'hw-1', from: { deviceId: 'and-ha', portId: 'q' }, to: { deviceId: 'not-ha', portId: 'a' } },
      { id: 'hw-2', from: { deviceId: 'or-ha', portId: 'q' }, to: { deviceId: 'and-xor', portId: 'a' } },
      { id: 'hw-3', from: { deviceId: 'not-ha', portId: 'q' }, to: { deviceId: 'and-xor', portId: 'b' } },
      { id: 'hw-4', from: { deviceId: 'and-xor', portId: 'q' }, to: { deviceId: 'probe-sum', portId: 'a' } },
      { id: 'hw-5', from: { deviceId: 'and-ha', portId: 'q' }, to: { deviceId: 'probe-carry', portId: 'a' } },
    ],
  };
  return {
    id,
    name: '半加器',
    version,
    createdAt: 0,
    body,
    ports: [
      {
        index: 0,
        label: 'A',
        direction: 'in',
        bind: { deviceId: 'and-ha', portId: 'a' },
        extraBinds: [{ deviceId: 'or-ha', portId: 'a' }],
      },
      {
        index: 1,
        label: 'B',
        direction: 'in',
        bind: { deviceId: 'and-ha', portId: 'b' },
        extraBinds: [{ deviceId: 'or-ha', portId: 'b' }],
      },
      { index: 2, label: 'SUM', direction: 'out', bind: { deviceId: 'and-xor', portId: 'q' } },
      { index: 3, label: 'CARRY', direction: 'out', bind: { deviceId: 'and-ha', portId: 'q' } },
    ],
  };
}
