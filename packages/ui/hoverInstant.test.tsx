/**
 * In plan review, code review and annotate a hover lands at once, and a menu or dialog still moves as it opens and
 * closes (owner, 2026-12-08, on the 150 ms fade: hovers "feel slow").
 *
 * What this catches: theme.css is unlayered, so a rule there outranks every Tailwind transition utility
 * (`@layer utilities`). Its old `*` rule gave every element a 150 ms fade of colour, fill, border and shadow, and in
 * doing so replaced the property list of a dialog's `transition-[opacity,scale]` or a menu's: their motion never ran.
 * A `*` colour fade coming back, a revert of the surfaces' opt-in, or a surface losing its utility fails here.
 *
 * The stylesheet is the one the apps build: Tailwind compiled with theme.css (as packages/editor/index.css imports
 * it), for the transition utilities the mounted parts carry. The cascade is worked out with the shared helper
 * (cssCascade.testing.ts): unlayered beats layered, `revert-layer` hands the property back to the layered winner.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { compile } from 'tailwindcss';
import { loadCascade, type Cascade } from './cssCascade.testing';
import { Button } from './components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from './components/ui/dropdown-menu';
import { Tooltip, TooltipProvider } from './components/Tooltip';

const hasDom = typeof document !== 'undefined';
const folder = import.meta.dir;
/** The colour properties a hover paints with, and `all`. */
const COLOUR = /(^|[\s,])(all|color|background-color|background|border-color|box-shadow)(?=$|[\s,])/;

async function loadStylesheet(id: string, base: string) {
  const path = id.startsWith('.') ? resolve(base, id) : Bun.resolveSync(id === 'tailwindcss' ? 'tailwindcss/index.css' : id, folder);
  return { path, base: dirname(path), content: readFileSync(path, 'utf8') };
}

/** The transition utilities (and only those: their variants compile to nested rules) on the mounted parts. */
function candidates(): string[] {
  const out = new Set<string>();
  for (const el of document.body.querySelectorAll('[class]')) {
    for (const c of (el.getAttribute('class') ?? '').split(/\s+/)) if (/^(transition|duration-|ease-)/.test(c)) out.add(c);
  }
  return [...out];
}

/** The app's cascade (Tailwind + theme.css) and Tailwind's alone (what `revert-layer` falls back to). */
async function cascades(): Promise<{ app: Cascade; utilities: Cascade; css: string }> {
  const list = candidates();
  const app = await compile('@import "tailwindcss";\n@import "./theme.css";\n', { base: folder, loadStylesheet });
  const tw = await compile('@import "tailwindcss";\n', { base: folder, loadStylesheet });
  const css = app.build(list);
  return { app: loadCascade(css), utilities: loadCascade(tw.build(list)), css };
}

/**
 * The stylesheet as a browser applies it under reduced motion: the helper applies `@supports` blocks and never
 * `@media`, so the reduced-motion blocks become `@supports`; and `transition: none` is written as the longhand the
 * helper compares (`transition-property: none`), as the shorthand sets it.
 */
function asReducedMotion(css: string): string {
  return css
    .replace(/@media\s*\(\s*prefers-reduced-motion:\s*reduce\s*\)/g, '@supports (reduced-motion)')
    .replace(/(^|[{;\s])transition:\s*none\s*(;|})/g, (_m, before: string, after: string) => `${before}transition-property: none${after}`);
}

/** What `transition-property` the element computes to ('all' is CSS's initial value, with 0s: nothing runs). */
function transitionProperty({ app, utilities }: { app: Cascade; utilities: Cascade }, el: Element): string {
  const own = app.resolved(el, 'transition-property')?.trim();
  const value = own === 'revert-layer' ? utilities.resolved(el, 'transition-property')?.trim() : own;
  return (value ?? 'all').replace(/\s*,\s*/g, ', ');
}

/** The colour fade `el` would run on a hover: empty when its fill and colour land at once. */
function fades(c: { app: Cascade; utilities: Cascade }, el: Element): string[] {
  const own = transitionProperty(c, el);
  if (own === 'all') {
    // `all` only runs with a duration; theme.css's `*` sets none, Tailwind's utilities set one.
    const duration = c.app.resolved(el, 'transition-duration')?.trim();
    return duration && duration !== '0s' ? [`all ${duration}`] : [];
  }
  return own !== 'none' && COLOUR.test(own) ? [own] : [];
}

let root: Root | undefined;
let host: HTMLElement | undefined;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
  if (hasDom) document.body.replaceChildren();
});

async function mount(node: React.ReactNode): Promise<HTMLElement> {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(node));
  await act(async () => new Promise((r) => setTimeout(r, 0)));
  return host;
}

describe.skipIf(!hasDom)('a hover lands at once, a surface still moves', () => {
  test('buttons, rows and a hover-revealed action take no colour fade', async () => {
    // Button is the real one (its own `transition-[color,background-color,box-shadow]`); the rows stand in for the
    // sidebar, file and annotation rows, which carry `transition-colors` or no transition class at all.
    const el = await mount(
      <>
        <Button>Approve</Button>
        <Button variant="ghost" size="icon" aria-label="Options">⋯</Button>
        <button type="button" data-row="colors" className="px-2 py-1 rounded hover:bg-muted transition-colors">Context</button>
        <button type="button" data-row="all" className="px-2.5 py-1 rounded-md bg-muted hover:bg-muted/80 transition-all">Wide</button>
        <div data-row="plain" className="px-2 py-1 rounded hover:bg-muted">src/harbor/berth.ts</div>
        <div className="group"><button type="button" data-row="reveal" className="opacity-0 group-hover:opacity-100 transition-opacity">Delete</button></div>
      </>,
    );
    const c = await cascades();
    const controls = [...el.querySelectorAll('button, [data-row]')];
    expect(controls.length).toBe(6);
    for (const control of controls) {
      expect({ control: control.outerHTML.slice(0, 80), fades: fades(c, control) }).toEqual({ control: control.outerHTML.slice(0, 80), fades: [] });
    }
    // The hover-revealed action shows at once too: no opacity transition either.
    expect(transitionProperty(c, el.querySelector('[data-row="reveal"]')!)).toBe('none');
  });

  test('a dialog fades and scales in, its backdrop fades', async () => {
    await mount(
      <Dialog open>
        <DialogContent>
          <DialogTitle>Ship the overnight run?</DialogTitle>
          <DialogDescription>Charlie Dunn asked for it tonight.</DialogDescription>
        </DialogContent>
      </Dialog>,
    );
    const popup = document.body.querySelector('[role="dialog"]');
    const backdrop = document.body.querySelector('[data-slot="dialog-overlay"]');
    expect(popup).not.toBeNull();
    expect(backdrop).not.toBeNull();
    const c = await cascades();
    expect(transitionProperty(c, popup!)).toBe('opacity, scale');
    expect(transitionProperty(c, backdrop!)).toBe('opacity');
  });

  test('a dropdown menu fades and scales in from its trigger', async () => {
    await mount(
      <DropdownMenu open>
        <DropdownMenuTrigger>File actions</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>Copy path</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    const menu = document.body.querySelector('[role="menu"]');
    expect(menu).not.toBeNull();
    const c = await cascades();
    expect(transitionProperty(c, menu!)).toBe('opacity, scale');
    // Its rows are hover targets: they land at once.
    for (const item of document.body.querySelectorAll('[role="menuitem"]')) expect(fades(c, item)).toEqual([]);
  });

  test('under reduced motion a tooltip only fades in, and one Base UI marks instant shows at once', async () => {
    const el = await mount(
      <TooltipProvider delayDuration={0}>
        <Tooltip content="Copy path">
          <button type="button">Trigger</button>
        </Tooltip>
      </TooltipProvider>,
    );
    const trigger = el.querySelector('button')!;
    await act(async () => {
      trigger.dispatchEvent(new MouseEvent('mouseenter'));
      trigger.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    });
    await act(async () => new Promise((r) => setTimeout(r, 40)));
    const popup = document.body.querySelector<HTMLElement>('[data-pn-tooltip]');
    expect(popup).not.toBeNull();
    const c = await cascades();
    const reduced = { app: loadCascade(asReducedMotion(c.css)), utilities: c.utilities };
    popup!.removeAttribute('data-instant');
    expect(transitionProperty(reduced, popup!)).toBe('opacity');
    // Base UI writes data-instant when the pointer moves on from another tooltip (or on focus, a dismiss). The
    // tooltip's own `data-[instant]:transition-none` is layered, so theme.css's unlayered reduced-motion opacity rule
    // would win over it and fade the tooltip in for 150 ms.
    popup!.setAttribute('data-instant', 'delay');
    expect(transitionProperty({ ...reduced, app: loadCascade(asReducedMotion(c.css)) }, popup!)).toBe('none');
  });
});
