import type { DeviceKind } from '../model/types';
import { KIND_COLORS } from '../styles/theme';

export function BrandGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M3 12h4l2-6 4 12 3-6h5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function DeviceGlyph({ kind, size = 36 }: { kind: DeviceKind; size?: number }) {
  const color = KIND_COLORS[kind];
  const common = { stroke: color, fill: 'none', strokeWidth: 1.6, strokeLinecap: 'round' as const };
  if (kind === 'switch') {
    return (
      <svg width={size} height={size * 0.8} viewBox="0 0 36 28" aria-hidden="true">
        <rect x="1" y="6" width="34" height="16" rx="8" fill="none" stroke={color} strokeWidth="1.4" />
        <circle cx="9" cy="14" r="5" fill={color} opacity="0.85" />
        <path d="M24 14h6" stroke={color} strokeWidth="1.6" strokeLinecap="round" />
        <path d="M27 10v8" stroke={color} strokeWidth="1.2" opacity="0.55" />
      </svg>
    );
  }
  if (kind === 'and') {
    return (
      <svg width={size} height={size * 0.78} viewBox="0 0 36 28" aria-hidden="true">
        <path d="M4 4h10c11 0 11 20 0 20H4z" {...common} />
        <path d="M0 9h4M0 19h4M28 14h8" {...common} strokeWidth="1.3" />
      </svg>
    );
  }
  if (kind === 'or') {
    return (
      <svg width={size} height={size * 0.78} viewBox="0 0 36 28" aria-hidden="true">
        <path d="M4 4c7 0 12 5 18 10-6 5-11 10-18 10 5-3 5-17 0-20z" {...common} />
        <path d="M0 9h5M0 19h5M28 14h8" {...common} strokeWidth="1.3" />
      </svg>
    );
  }
  if (kind === 'not') {
    return (
      <svg width={size} height={size * 0.78} viewBox="0 0 36 28" aria-hidden="true">
        <path d="M6 5l17 9-17 9z" {...common} />
        <circle cx="27" cy="14" r="3" fill="none" stroke={color} strokeWidth="1.4" />
        <path d="M0 14h6M30 14h6" {...common} strokeWidth="1.3" />
      </svg>
    );
  }
  return (
    <svg width={size} height={size * 0.8} viewBox="0 0 36 28" aria-hidden="true">
      <rect x="2" y="5" width="32" height="18" rx="4" fill="none" stroke={color} strokeWidth="1.4" />
      <circle cx="18" cy="14" r="4.4" fill={color} opacity="0.18" />
      <circle cx="18" cy="14" r="1.7" fill={color} />
    </svg>
  );
}

export function IconUndo() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M6 3L2 6.5 6 10" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <path d="M2.5 6.5H9a4 4 0 010 8h-1" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" opacity="0.75" />
    </svg>
  );
}

export function IconRedo() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M10 3L14 6.5 10 10" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <path d="M13.5 6.5H7a4 4 0 000 8h1" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" opacity="0.75" />
    </svg>
  );
}

export function IconCheck({ pass }: { pass: boolean }) {
  return pass ? (
    <span className="mark" aria-label="通过">✓</span>
  ) : (
    <span className="mark" aria-label="未通过">✗</span>
  );
}
