export type Point = { x: number; y: number };

/** Cubic bezier with horizontal tangents, suitable for a wire. */
export interface WireShape {
  d: string;
  from: Point;
  c1: Point;
  c2: Point;
  to: Point;
}

export function wireShape(from: Point, to: Point): WireShape {
  const direction = to.x >= from.x ? 1 : -1;
  const dx = Math.max(48, Math.abs(to.x - from.x) * 0.45) * direction;
  const c1 = { x: from.x + dx, y: from.y };
  const c2 = { x: to.x - dx, y: to.y };
  return {
    d: `M ${from.x} ${from.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${to.x} ${to.y}`,
    from,
    c1,
    c2,
    to,
  };
}

export function wirePath(from: Point, to: Point): string {
  return wireShape(from, to).d;
}

/** Point and heading at parameter t of the wire curve, for direction chevrons. */
export function wireAt(shape: WireShape, t: number): { point: Point; angle: number } {
  const { from, c1, c2, to } = shape;
  const mt = 1 - t;
  const a = mt * mt * mt;
  const b = 3 * mt * mt * t;
  const c = 3 * mt * t * t;
  const d = t * t * t;
  const point = {
    x: a * from.x + b * c1.x + c * c2.x + d * to.x,
    y: a * from.y + b * c1.y + c * c2.y + d * to.y,
  };
  const tangent = {
    x: 3 * mt * mt * (c1.x - from.x) + 6 * mt * t * (c2.x - c1.x) + 3 * t * t * (to.x - c2.x),
    y: 3 * mt * mt * (c1.y - from.y) + 6 * mt * t * (c2.y - c1.y) + 3 * t * t * (to.y - c2.y),
  };
  return { point, angle: (Math.atan2(tangent.y, tangent.x) * 180) / Math.PI };
}

export const CANVAS = {
  minX: 0,
  minY: 0,
  maxX: 1250,
  maxY: 760,
  snap: 10,
};

export function clampToCanvas(x: number, y: number, width: number, height: number): Point {
  const snappedX = Math.round(x / CANVAS.snap) * CANVAS.snap;
  const snappedY = Math.round(y / CANVAS.snap) * CANVAS.snap;
  return {
    x: Math.max(CANVAS.minX, Math.min(CANVAS.maxX - width, snappedX)),
    y: Math.max(CANVAS.minY, Math.min(CANVAS.maxY - height, snappedY)),
  };
}

export function findFreeSpot(
  width: number,
  height: number,
  devices: ReadonlyArray<{ x: number; y: number }>,
): Point {
  // Keep a comfortable gutter so freshly added parts do not touch existing
  // cards or their port hit areas.
  const padX = 34;
  const padY = 46;
  for (let y = 40; y < CANVAS.maxY - height; y += 112) {
    for (let x = 40; x < CANVAS.maxX - width; x += 156) {
      const overlaps = devices.some(
        (device) =>
          Math.abs((device.x + 52) - (x + width / 2)) < width / 2 + 52 + padX
          && Math.abs((device.y + 37) - (y + height / 2)) < height / 2 + 37 + padY,
      );
      if (!overlaps) return { x, y };
    }
  }
  const baseX = 60 + (devices.length % 4) * 190;
  const baseY = 60 + Math.floor(devices.length / 4) * 150;
  return {
    x: Math.min(CANVAS.maxX - width, baseX),
    y: Math.min(CANVAS.maxY - height, baseY),
  };
}
