let counter = 0;

/** Stable-enough unique id for in-browser graph objects. */
export function createId(prefix: string): string {
  counter += 1;
  const rand = typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID().slice(0, 8)
    : Math.random().toString(36).slice(2, 10);
  return `${prefix}-${rand}-${counter}`;
}
