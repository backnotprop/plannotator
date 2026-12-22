/**
 * Text contrast in every built-in theme (WCAG 2.x), computed from the theme files as text.
 *
 * What regresses if this fails:
 * - a theme draws text that is not there: a foreground near-identical to its fill (below 1.5:1), as Simple and
 *   Neutral light's destructive buttons did (the text was the fill's own red, 1:1), or accent-coloured text on the
 *   page in an accent that is a pale fill;
 * - a light theme's muted text goes back below 4.5:1 on its background (an editor's pale comment grey);
 * - a light theme's muted text reads as strong as its body text or stronger, so the two no longer rank (raising
 *   muted text to 4.5:1 did this in themes whose body text sat near 4.5:1 too);
 * - any other solid text pair falls below 4.5:1 where it did not, or a pair already below gets worse.
 *
 * The pairs below 4.5:1 when this guard was written are pinned in themeContrastAllowList.json with their ratio: a
 * new one fails here, and one that is fixed must leave the list. Colours are clipped to sRGB per channel, as an sRGB
 * screen shows out-of-gamut oklch.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compositeOver, contrastRatio, mixOklab, parseCssColor, type RgbColor } from './cssColor';
import { BUILT_IN_THEMES } from './themeRegistry';
import ALLOWED from './themeContrastAllowList.json';
import SPACE_ACCENT from './spaceAccentContrastAllowList.json';

const FLOOR = 4.5;
/** Below this, text and what it sits on are near-identical: the text is not there. */
const INVISIBLE = 1.5;
const UI = join(import.meta.dir, '..');

/** Solid text on its surface. */
const PAIRS: readonly (readonly [string, string])[] = [
  ['--foreground', '--background'],
  ['--muted-foreground', '--background'],
  ['--card-foreground', '--card'],
  ['--popover-foreground', '--popover'],
  ['--primary-foreground', '--primary'],
  ['--secondary-foreground', '--secondary'],
  ['--accent-foreground', '--accent'],
  ['--destructive-foreground', '--destructive'],
  ['--accent-text', '--background'],
];

/** The custom properties of the rule whose selector list names `selector`. */
function rule(css: string, selector: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!m[1]!.split(',').map((s) => s.trim()).includes(selector)) continue;
    for (const d of m[2]!.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[d[1]!] = d[2]!.trim();
  }
  return out;
}

interface Measured {
  theme: string;
  mode: 'dark' | 'light';
  pair: string;
  ratio: number;
}

/** Every offered theme-mode's pairs, as the page paints them: a translucent token over the page's background. */
function measure(): Measured[] {
  const rows: Measured[] = [];
  for (const theme of BUILT_IN_THEMES) {
    const css = readFileSync(join(UI, 'themes', `${theme.id}.css`), 'utf8');
    const dark = rule(css, `.theme-${theme.id}`);
    const modes = { dark, light: { ...dark, ...rule(css, `.theme-${theme.id}.light`) } };
    for (const mode of ['dark', 'light'] as const) {
      if ((theme.modeSupport === 'dark-only' && mode === 'light') || (theme.modeSupport === 'light-only' && mode === 'dark')) continue;
      // theme.css's :root default: accent text is the accent unless the theme sets its own.
      const tokens = { '--accent-text': modes[mode]['--accent'], ...modes[mode] };
      const color = (name: string): RgbColor => {
        const c = parseCssColor(tokens[name]);
        if (!c) throw new Error(`${theme.id} ${mode}: ${name} is missing or unreadable (${tokens[name]})`);
        return c;
      };
      const page = color('--background');
      for (const [fg, bg] of PAIRS) {
        const under = compositeOver(color(bg), page);
        rows.push({ theme: theme.id, mode, pair: `${fg} / ${bg}`, ratio: contrastRatio(compositeOver(color(fg), under), under) });
      }
    }
  }
  return rows;
}

const allowed = ALLOWED as { theme: string; mode: string; pair: string; ratio: number }[];
const key = (r: { theme: string; mode: string; pair: string }) => `${r.theme} ${r.mode} ${r.pair}`;
const lightMuted = (r: { mode: string; pair: string }) => r.mode === 'light' && r.pair === '--muted-foreground / --background';

describe('built-in theme text contrast', () => {
  const rows = measure();

  test('no theme draws text near-identical to what it sits on', () => {
    expect(rows.filter((r) => r.ratio < INVISIBLE).map((r) => `${key(r)} ${r.ratio.toFixed(2)}`)).toEqual([]);
  });

  test('muted text reads at 4.5:1 on the background in every light theme', () => {
    const light = rows.filter(lightMuted);
    expect(light.length).toBeGreaterThan(30);
    expect(light.filter((r) => r.ratio < FLOOR).map(key)).toEqual([]);
  });

  test('body text reads stronger than muted text in every light theme', () => {
    const at = new Map(rows.map((r) => [key(r), r.ratio]));
    const light = rows.filter(lightMuted);
    expect(light.length).toBeGreaterThan(30);
    const flat = light.filter((m) => at.get(key({ ...m, pair: '--foreground / --background' }))! <= m.ratio);
    expect(flat.map((m) => `${m.theme}: body ${at.get(key({ ...m, pair: '--foreground / --background' }))!.toFixed(2)}, muted ${m.ratio.toFixed(2)}`)).toEqual([]);
  });

  test('every other solid text pair reads at 4.5:1, or is pinned and has not got worse', () => {
    const pinned = new Map(allowed.map((a) => [key(a), a.ratio]));
    const fresh: string[] = [];
    const worse: string[] = [];
    for (const r of rows) {
      if (r.ratio >= FLOOR) continue;
      const pin = pinned.get(key(r));
      if (pin === undefined) fresh.push(`${key(r)} ${r.ratio.toFixed(2)}`);
      else if (r.ratio < pin - 0.005) worse.push(`${key(r)} ${r.ratio.toFixed(2)} (pinned ${pin})`);
    }
    expect(fresh).toEqual([]);
    expect(worse).toEqual([]);
  });

  test("the Inbox thread foot's amber words (--ib-st-amber-text) read at 4.5:1 on the card in every theme whose own text does", () => {
    const inbox = readFileSync(join(UI, '..', 'inbox', 'inbox.css'), 'utf8');
    const base = readFileSync(join(UI, 'theme.css'), 'utf8');
    // The warning share, dark then light (`:root.light`): `var(--warning)` alone, or `color-mix(in oklab, var(--warning) N%, var(--foreground))`.
    const values = [...inbox.matchAll(/--ib-st-amber-text:\s*([^;]+);/g)].map((m) => m[1]!.trim());
    expect(values.length).toBe(2);
    const share = (value: string) => Number(/var\(--warning\)\s+(\d+)%/.exec(value)?.[1] ?? (value === 'var(--warning)' ? 100 : NaN)) / 100;
    const shares = { dark: share(values[0]!), light: share(values[1]!) };
    const fallback = { dark: rule(base, ':root')['--warning']!, light: rule(base, '.light')['--warning']! };
    const short: string[] = [];
    for (const theme of BUILT_IN_THEMES) {
      const css = readFileSync(join(UI, 'themes', `${theme.id}.css`), 'utf8');
      const dark = rule(css, `.theme-${theme.id}`);
      const modes = { dark, light: { ...dark, ...rule(css, `.theme-${theme.id}.light`) } };
      for (const mode of ['dark', 'light'] as const) {
        if ((theme.modeSupport === 'dark-only' && mode === 'light') || (theme.modeSupport === 'light-only' && mode === 'dark')) continue;
        const [warning, fg, card] = [modes[mode]['--warning'] ?? fallback[mode], modes[mode]['--foreground'], modes[mode]['--card']].map((v) => parseCssColor(v)!);
        if (contrastRatio(fg!, card!) < FLOOR) continue;
        const ratio = contrastRatio(mixOklab(fg!, warning!, shares[mode]), card!);
        if (ratio < FLOOR) short.push(`${theme.id} ${mode} ${ratio.toFixed(2)}`);
      }
    }
    expect(Number.isFinite(shares.dark) && Number.isFinite(shares.light)).toBe(true);
    expect(short).toEqual([]);
  });

  test("the space panel's status words (--pn-space-*-text) read at 4.5:1 on the card in every theme whose own text does", () => {
    const space = readFileSync(join(UI, 'components', 'space', 'space.css'), 'utf8');
    const base = readFileSync(join(UI, 'theme.css'), 'utf8');
    const tokens = { good: '--success', risk: '--warning', blocked: '--destructive' } as const;
    const short: string[] = [];
    for (const [word, token] of Object.entries(tokens)) {
      // Dark first, then the light rule: `var(--token, …)` alone, or `color-mix(in oklab, var(--token, …) N%, var(--foreground, …))`.
      const values = [...space.matchAll(new RegExp(`--pn-space-${word}-text:\\s*([^;]+);`, 'g'))].map((m) => m[1]!.trim());
      expect(values.length).toBe(2);
      const share = (value: string) =>
        value.startsWith('var(') ? 1 : Number(new RegExp(`var\\(${token}[^)]*\\)\\s+(\\d+)%`).exec(value)?.[1] ?? NaN) / 100;
      const shares = { dark: share(values[0]!), light: share(values[1]!) };
      expect(Number.isFinite(shares.dark) && Number.isFinite(shares.light)).toBe(true);
      const fallback = { dark: rule(base, ':root')[token], light: rule(base, '.light')[token] ?? rule(base, ':root')[token] };
      for (const theme of BUILT_IN_THEMES) {
        const css = readFileSync(join(UI, 'themes', `${theme.id}.css`), 'utf8');
        const dark = rule(css, `.theme-${theme.id}`);
        const modes = { dark, light: { ...dark, ...rule(css, `.theme-${theme.id}.light`) } };
        for (const mode of ['dark', 'light'] as const) {
          if ((theme.modeSupport === 'dark-only' && mode === 'light') || (theme.modeSupport === 'light-only' && mode === 'dark')) continue;
          const [colour, fg, card, page] = [modes[mode][token] ?? fallback[mode], modes[mode]['--foreground'], modes[mode]['--card'], modes[mode]['--background']].map((v) => parseCssColor(v!)!);
          // On the card; the amber also on a row's hover fill (the page's background): "1 question for you".
          for (const [surface, under] of word === 'risk' ? ([['card', card!], ['background', page!]] as const) : ([['card', card!]] as const)) {
            if (contrastRatio(fg!, under) < FLOOR) continue;
            const ratio = contrastRatio(mixOklab(fg!, colour!, shares[mode]), under);
            if (ratio < FLOOR) short.push(`${word} ${theme.id} ${mode} ${surface} ${ratio.toFixed(2)}`);
          }
        }
      }
    }
    expect(short).toEqual([]);
  });

  test("the space thread's amber and quiet counts and accent words read at 4.5:1 on every fill they sit on, in every theme whose own text does there", () => {
    const space = readFileSync(join(UI, 'components', 'space', 'space.css'), 'utf8');
    const base = readFileSync(join(UI, 'theme.css'), 'utf8');
    type Fill = 'card' | 'control' | 'background';
    // Token, the theme colour it mixes into the foreground, and the fills under it: the card, the filter's grey
    // (--pn-space-control: 7% foreground over the card) and the page (a host may lay the thread on it).
    const words = [
      ['--pn-space-risk-text-on-control', '--warning', ['card', 'control']],
      ['--pn-space-text-3-on-control', '--muted-foreground', ['card', 'control']],
      ['--pn-space-accent-text', '--primary', ['card', 'background']],
    ] as const satisfies readonly (readonly [string, string, readonly Fill[]])[];
    const short: string[] = [];
    for (const [name, token, fills] of words) {
      const values = [...space.matchAll(new RegExp(`${name}:\\s*([^;]+);`, 'g'))].map((m) => m[1]!.trim());
      expect(values.length).toBe(2);
      const share = (value: string) => Number(new RegExp(`var\\(${token}[^)]*\\)\\s+(\\d+)%`).exec(value)?.[1] ?? NaN) / 100;
      const shares = { dark: share(values[0]!), light: share(values[1]!) };
      expect(Number.isFinite(shares.dark) && Number.isFinite(shares.light)).toBe(true);
      const fallback = (mode: 'dark' | 'light', t: string) => (mode === 'dark' ? rule(base, ':root')[t] : (rule(base, '.light')[t] ?? rule(base, ':root')[t]));
      for (const theme of BUILT_IN_THEMES) {
        const css = readFileSync(join(UI, 'themes', `${theme.id}.css`), 'utf8');
        const dark = rule(css, `.theme-${theme.id}`);
        const modes = { dark, light: { ...dark, ...rule(css, `.theme-${theme.id}.light`) } };
        for (const mode of ['dark', 'light'] as const) {
          if ((theme.modeSupport === 'dark-only' && mode === 'light') || (theme.modeSupport === 'light-only' && mode === 'dark')) continue;
          const read = (t: string) => parseCssColor((modes[mode][t] ?? fallback(mode, t))!)!;
          const fg = read('--foreground');
          const card = read('--card');
          const under = { card, control: mixOklab(card, fg, 0.07), background: read('--background') };
          for (const fill of fills) {
            if (contrastRatio(fg, under[fill]) < FLOOR) continue;
            const ratio = contrastRatio(mixOklab(fg, read(token), shares[mode]), under[fill]);
            if (ratio < FLOOR) short.push(`${name} ${theme.id} ${mode} on ${fill} ${ratio.toFixed(2)}`);
          }
        }
      }
    }
    expect(short).toEqual([]);
  });

  test("the space panel's accent words (#412, \"10 new\") are pinned where they read below 4.5:1, and the quiet words read as the theme's own muted text", () => {
    const space = readFileSync(join(UI, 'components', 'space', 'space.css'), 'utf8');
    // Pinned below: these mixes, so a change to them is a change to the pins.
    expect(space).toContain('--pn-space-accent-ink: color-mix(in oklab, var(--primary, AccentColor) 82%, var(--foreground, CanvasText));');
    expect(space).toContain('--pn-space-text-3: color-mix(in oklab, var(--muted-foreground, GrayText) 50%, var(--foreground, CanvasText));');
    const pins = new Map(SPACE_ACCENT.map((p) => [`${p.theme} ${p.mode} ${p.surface}`, p.ratio]));
    const fresh: string[] = [];
    const worse: string[] = [];
    const fixed = new Set(pins.keys());
    const quiet: string[] = [];
    for (const theme of BUILT_IN_THEMES) {
      const css = readFileSync(join(UI, 'themes', `${theme.id}.css`), 'utf8');
      const dark = rule(css, `.theme-${theme.id}`);
      const modes = { dark, light: { ...dark, ...rule(css, `.theme-${theme.id}.light`) } };
      for (const mode of ['dark', 'light'] as const) {
        if ((theme.modeSupport === 'dark-only' && mode === 'light') || (theme.modeSupport === 'light-only' && mode === 'dark')) continue;
        const c = (name: string) => parseCssColor(modes[mode][name])!;
        const fg = c('--foreground');
        const card = c('--card');
        const muted = c('--muted-foreground');
        const ink = mixOklab(fg, c('--primary'), 0.82);
        const text3 = mixOklab(fg, muted, 0.5);
        // Where the words sit: the card, a row's hover (the page), a selected tab and a hovered tab.
        const surfaces = [
          ['card', card],
          ['background', c('--background')],
          ['selected', compositeOver({ ...fg, a: 0.12 }, card)],
          ['hover', compositeOver({ ...fg, a: 0.07 }, card)],
        ] as const;
        for (const [surface, under] of surfaces) {
          if (contrastRatio(fg, under) < FLOOR) continue;
          const at = `${theme.id} ${mode} ${surface}`;
          const ratio = contrastRatio(ink, under);
          fixed.delete(at);
          if (ratio >= FLOOR) {
            if (pins.has(at)) fresh.push(`${at} now reads at ${ratio.toFixed(2)}: take it off the list`);
            continue;
          }
          const pin = pins.get(at);
          if (pin === undefined) fresh.push(`${at} ${ratio.toFixed(2)}`);
          else if (ratio < pin - 0.005) worse.push(`${at} ${ratio.toFixed(2)} (pinned ${pin})`);
        }
        for (const [surface, under] of surfaces.slice(0, 2)) {
          const floor = mode === 'light' ? FLOOR : Math.min(FLOOR, contrastRatio(muted, under));
          const ratio = contrastRatio(text3, under);
          if (ratio < floor - 0.005) quiet.push(`${theme.id} ${mode} ${surface} ${ratio.toFixed(2)} < ${floor.toFixed(2)}`);
        }
      }
    }
    expect(fresh).toEqual([]);
    expect(worse).toEqual([]);
    expect([...fixed]).toEqual([]);
    expect(quiet).toEqual([]);
  });

  test('the allow-list holds only pairs that still fail, at the ratio they have, and none the hard rules forbid', () => {
    const now = new Map(rows.map((r) => [key(r), r.ratio]));
    for (const a of allowed) {
      expect(lightMuted(a), `${key(a)}: light muted text has no exceptions`).toBe(false);
      expect(a.ratio, `${key(a)}: near-identical text has no exceptions`).toBeGreaterThanOrEqual(INVISIBLE);
      const ratio = now.get(key(a));
      expect(ratio, `${key(a)} is not a measured pair`).toBeDefined();
      expect(ratio!, `${key(a)} now reads at ${ratio!.toFixed(2)}: take it off the list`).toBeLessThan(FLOOR);
      expect(ratio!, `${key(a)} moved: update its pin`).toBeCloseTo(a.ratio, 2);
    }
  });
});
