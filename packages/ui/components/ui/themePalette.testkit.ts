/**
 * Test helpers: read a shipped theme's colour tokens and work out the fill a Tailwind `bg-<token>[/<percent>]`
 * class paints over that theme's popover. Shared by the menu-highlight tests.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compositeOver, parseCssColor, rgbToOklab, rgbToOklch, type RgbColor } from '../../utils/cssColor';

export const THEMES = join(import.meta.dir, '..', '..', 'themes');

export const themeFiles = (): string[] => readdirSync(THEMES).filter((f) => f.endsWith('.css'));

/** A theme's tokens in one mode: the `.theme-<name>` rule, then (light) the `.theme-<name>.light` rule over it. */
export function palette(file: string, mode: 'light' | 'dark'): Record<string, string> {
  const name = `.theme-${file.replace(/\.css$/, '')}`;
  const css = readFileSync(join(THEMES, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const out: Record<string, string> = {};
  for (const want of mode === 'light' ? [name, `${name}.light`] : [name]) {
    for (const rule of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!rule[1]!.split(',').map((s) => s.trim()).includes(want)) continue;
      for (const d of rule[2]!.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[d[1]!] = d[2]!.trim();
    }
  }
  return out;
}

export const token = (t: Record<string, string>, name: string, where: string): RgbColor => {
  const c = parseCssColor(t[`--${name}`]);
  if (!c) throw new Error(`${where}: --${name} is not a colour (${t[`--${name}`]})`);
  return c;
};

/** The fill a Tailwind `bg-<token>` or `bg-<token>/<percent>` class paints over the popover. */
export function fill(cls: string, t: Record<string, string>, where: string): RgbColor {
  const m = cls.match(/^bg-([a-z-]+?)(?:\/(\d+))?$/);
  if (!m) throw new Error(`${where}: cannot read ${cls}`);
  const c = token(t, m[1]!, where);
  return compositeOver({ ...c, a: m[2] ? Number(m[2]) / 100 : 1 }, token(t, 'popover', where));
}

/**
 * How a highlighted row's fill sits on the popover in one theme and mode: how far it stands off in OKLab
 * lightness, and its chroma against the louder of the popover and its words.
 */
export function rowOnPopover(cls: string, file: string, mode: 'light' | 'dark', where: string) {
  const t = palette(file, mode);
  const popover = token(t, 'popover', where);
  const words = token(t, 'foreground', where);
  const row = fill(cls, t, where);
  return {
    step: Math.abs(rgbToOklab(row).L - rgbToOklab(popover).L),
    chroma: rgbToOklch(row).C,
    loudest: Math.max(rgbToOklch(popover).C, rgbToOklch(words).C),
  };
}
