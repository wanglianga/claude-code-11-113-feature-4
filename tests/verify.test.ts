import { describe, expect, it } from 'vitest';
import { runVerification } from '../src/engine/verify';

describe('自检报告', () => {
  it('全部断言通过', () => {
    const report = runVerification();
    expect(report.allPassed).toBe(true);
    expect(report.steps).toHaveLength(6);
    for (const step of report.steps) {
      expect(step.assertions.length).toBeGreaterThan(0);
    }
  });

  it('改左步骤确实未拜访右支路，改右步骤确实未拜访左支路', () => {
    const report = runVerification();
    const left = report.steps.find((step) => step.id === 'left');
    const right = report.steps.find((step) => step.id === 'right');
    expect(left?.visited).not.toContain('非门1');
    expect(right?.visited).not.toContain('与门1');
  });

  it('悬空步骤探针为 X 且解释含悬空', () => {
    const report = runVerification();
    const disconnect = report.steps.find((step) => step.id === 'disconnect');
    expect(disconnect?.probe).toBe('X');
    expect(disconnect?.notes.some((note) => note.includes('悬空'))).toBe(true);
  });

  it('撤销步骤为快照恢复', () => {
    const report = runVerification();
    const undo = report.steps.find((step) => step.id === 'undo');
    expect(undo?.assertions.find((entry) => entry.label.includes('恢复'))?.pass).toBe(true);
  });

  it('重开工程检查可求值并移除坏线', () => {
    const report = runVerification();
    expect(report.sanitize.evaluable).toBe(true);
    expect(report.sanitize.assertions.every((entry) => entry.pass)).toBe(true);
  });

  it('模块库自检全部通过：双实例独立、版本治理与悬空保留', () => {
    const report = runVerification();
    expect(report.modules.assertions.length).toBeGreaterThan(0);
    expect(report.modules.assertions.every((entry) => entry.pass)).toBe(true);
    expect(report.allPassed).toBe(true);
  });
});
