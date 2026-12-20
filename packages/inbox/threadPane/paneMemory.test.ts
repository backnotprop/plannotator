/**
 * Unit tests for Work and decisions' initial tab selection (`paneTabFor`).
 * What regresses: a configured default tab (such as "waiting") being overridden by localStorage's last-used tab or
 * ignored when waiting === 0; unset/"last" changing existing behavior; or an unavailable configured tab ("working"
 * when Checklist is off) returning a tab the pane does not render.
 */
import { describe, expect, test } from 'bun:test';
import { paneTabFor } from './paneMemory';

const ALL = ['working', 'waiting', 'decided'] as const;
const NO_CHECKLIST = ['waiting', 'decided'] as const;

describe('paneTabFor', () => {
  test('unset or last default preserves existing last-used and fallback rules', () => {
    expect(paneTabFor(ALL, 1, null)).toBe('waiting');
    expect(paneTabFor(ALL, 0, null)).toBe('working');
    expect(paneTabFor(ALL, 2, 'decided')).toBe('decided');
    expect(paneTabFor(ALL, 2, 'working', 'last')).toBe('working');
    expect(paneTabFor(NO_CHECKLIST, 0, 'working', 'last')).toBe('waiting');
  });

  test('configured waiting default always selects waiting over remembered tab, even with zero waiting items', () => {
    expect(paneTabFor(ALL, 0, 'working', 'waiting')).toBe('waiting');
    expect(paneTabFor(ALL, 0, 'decided', 'waiting')).toBe('waiting');
    expect(paneTabFor(ALL, 3, 'working', 'waiting')).toBe('waiting');
    expect(paneTabFor(NO_CHECKLIST, 0, 'decided', 'waiting')).toBe('waiting');
  });

  test('configured working or decided default opens on that tab when offered and falls back when unavailable', () => {
    expect(paneTabFor(ALL, 2, 'decided', 'working')).toBe('working');
    expect(paneTabFor(ALL, 2, 'working', 'decided')).toBe('decided');
    // Checklist off: "working" is not offered, so fall back to "waiting".
    expect(paneTabFor(NO_CHECKLIST, 1, 'decided', 'working')).toBe('waiting');
    expect(paneTabFor(NO_CHECKLIST, 0, 'decided', 'working')).toBe('waiting');
  });
});
