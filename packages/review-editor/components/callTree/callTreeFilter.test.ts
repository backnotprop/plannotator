/**
 * The Call tree's "Changes only" switch must look different on and off. What regressed: on was a `--muted` fill,
 * which in dark palettes sits within a hair of the panel's own colour, so on and off looked the same.
 *
 * The stylesheet is read as shipped and both states are painted over the panel (`--background`) in every shipped
 * palette, both halves, comparing OKLab lightness: the on state must stand apart from the off state everywhere.
 * Also off while hovered: after a click turns it off the pointer is still on it (and hover sticks on touch), so a
 * hover fill close to on's made it still read as on.
 */
import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseSheet } from '../../../ui/scripts/build-inbox-thread-css';

const sheet = parseSheet(readFileSync(resolve(import.meta.dir, 'callTree.css'), 'utf8'));
const THEMES = resolve(import.meta.dir, '../../../ui/themes');

/** The last background any rule naming one of `selectors` sets (media rules included), in source order. */
function lastBackground(selectors: string[]): string | undefined {
  let value: string | undefined;
  sheet.walkRules((rule) => {
    if (!rule.selectors.some((s) => selectors.includes(s.trim().replace(/"/g, "'")))) return;
    rule.walkDecls(/^background(-color)?$/, (decl) => { value = decl.value.trim(); });
  });
  return value;
}

function backgroundOf(selector: string): string {
  const value = lastBackground([selector]);
  if (value === undefined) throw new Error(`no background for ${selector}`);
  return value;
}

/** OKLab lightness of a palette colour: hex, rgb() or oklch(). Null for anything else. */
function lightness(color: string): number | null {
  const oklch = color.match(/^oklch\(\s*([\d.]+)(%?)/);
  if (oklch) return Number(oklch[1]) / (oklch[2] ? 100 : 1);
  let rgb: number[] | null = null;
  const hex = color.match(/^#([0-9a-f]{3,8})$/i)?.[1];
  if (hex) {
    const full = hex.length <= 4 ? [...hex.slice(0, 3)].map((c) => c + c).join('') : hex.slice(0, 6);
    rgb = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
  }
  const fn = color.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/);
  if (fn) rgb = [Number(fn[1]), Number(fn[2]), Number(fn[3])];
  if (!rgb) return null;
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363288874 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995457 * g + 0.1073969561 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817104503 * g + 0.6299870053 * b);
  return 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
}

/** Each shipped palette's halves: the custom properties of its dark rule and of its `.light` rule. */
function palettes(): { name: string; vars: Map<string, string> }[] {
  const out: { name: string; vars: Map<string, string> }[] = [];
  for (const file of readdirSync(THEMES).filter((f) => f.endsWith('.css'))) {
    const halves = new Map<string, Map<string, string>>();
    parseSheet(readFileSync(resolve(THEMES, file), 'utf8')).walkRules((rule) => {
      if (rule.parent?.type !== 'root') return;
      const half = rule.selectors.some((s) => s.includes('.light')) ? 'light' : 'dark';
      const vars = halves.get(half) ?? new Map<string, string>();
      rule.walkDecls(/^--/, (decl) => { vars.set(decl.prop, decl.value.trim()); });
      halves.set(half, vars);
    });
    for (const [half, vars] of halves) out.push({ name: `${file} (${half})`, vars });
  }
  return out;
}

/** The lightness a background paints over the panel, or null when the palette's colours are not plain values. */
function paint(value: string, vars: Map<string, string>): number | null {
  const panel = lightness(vars.get('--background') ?? '');
  if (panel === null) return null;
  if (value === 'transparent' || value === 'none') return panel;
  const token = value.match(/^var\((--[\w-]+)\)$/);
  if (token) return lightness(vars.get(token[1]!) ?? '');
  const mix = value.match(/^color-mix\(in (?:oklab|oklch|srgb), var\((--[\w-]+)\) ([\d.]+)%, transparent\)$/);
  if (mix) {
    const ink = lightness(vars.get(mix[1]!) ?? '');
    return ink === null ? null : panel + (Number(mix[2]) / 100) * (ink - panel);
  }
  throw new Error(`the test cannot paint ${value}: teach it this form`);
}

function expectApart(off: string, on: string) {
  const all = palettes();
  const painted = all
    .map(({ name, vars }) => ({ name, off: paint(off, vars), on: paint(on, vars) }))
    .filter((p): p is { name: string; off: number; on: number } => p.off !== null && p.on !== null);
  // Most palettes are plain colours; if parsing stops reading them the test would prove nothing.
  expect(painted.length).toBeGreaterThan(all.length * 0.8);

  const tooClose = painted.filter((p) => Math.abs(p.on - p.off) < 0.03).map((p) => `${p.name}: ${Math.abs(p.on - p.off).toFixed(3)}`);
  expect(tooClose).toEqual([]);
}

const ON = ".call-tree-filter[aria-pressed='true']";

test('Changes only on stands apart from off in every shipped palette', () => {
  expectApart(backgroundOf('.call-tree-filter'), backgroundOf(ON));
});

test('Changes only on stands apart from off while the pointer is still on it', () => {
  // Off and hovered paints whatever an off hover rule sets, else the plain off background.
  const offHover = lastBackground(['.call-tree-filter:hover', ".call-tree-filter:not([aria-pressed='true']):hover"])
    ?? backgroundOf('.call-tree-filter');
  expectApart(offHover, backgroundOf(ON));
});
