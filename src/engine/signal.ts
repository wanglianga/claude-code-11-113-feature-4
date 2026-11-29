import type { Signal } from '../model/types';

export function andSignals(inputs: Signal[]): Signal {
  if (inputs.some((signal) => signal === 0)) return 0;
  if (inputs.every((signal) => signal === 1)) return 1;
  return 'X';
}

export function orSignals(inputs: Signal[]): Signal {
  if (inputs.some((signal) => signal === 1)) return 1;
  if (inputs.every((signal) => signal === 0)) return 0;
  return 'X';
}

export function notSignal(input: Signal): Signal {
  if (input === 'X') return 'X';
  return input === 0 ? 1 : 0;
}

