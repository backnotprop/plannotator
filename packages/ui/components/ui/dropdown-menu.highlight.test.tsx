/**
 * The shared menu's highlighted row (hovered, or reached with the arrow keys) is a quiet grey in every shipped
 * theme, light and dark: it stands off the popover enough to see which row is active, it is no more colourful than
 * the popover and its words, and the words keep their colour. Code review's file "⋯" menu, the Open in menu and the
 * Inbox's Open in, download and pin menus draw their rows with these primitives.
 *
 * What regresses if this fails: the row turns back into a saturated block of the theme's accent (Plannotator's
 * orange), or a fill that vanishes on themes whose `--muted` is their `--popover` (Nord, Aurora X, Ayu Dark…).
 */
import { afterEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { rowOnPopover, themeFiles } from './themePalette.testkit';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from './dropdown-menu';

const hasDom = typeof document !== 'undefined';

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  if (hasDom) document.body.replaceChildren();
});

/** The class lists the open menu's rows carry: a plain row, a checkbox row, a radio row and a submenu row. */
async function rows(): Promise<{ slot: string; classes: string[] }[]> {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root?.render(
      <DropdownMenu open>
        <DropdownMenuTrigger>File actions</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>Copy path</DropdownMenuItem>
          <DropdownMenuCheckboxItem checked>Wrap lines</DropdownMenuCheckboxItem>
          <DropdownMenuRadioGroup value="split">
            <DropdownMenuRadioItem value="split">Split</DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>Open in</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuItem>Finder</DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </DropdownMenuContent>
      </DropdownMenu>,
    ),
  );
  const slots = ['dropdown-menu-item', 'dropdown-menu-checkbox-item', 'dropdown-menu-radio-item', 'dropdown-menu-sub-trigger'];
  return slots.map((slot) => {
    const el = document.querySelector(`[data-slot="${slot}"]`);
    if (!el) throw new Error(`the open menu has no ${slot}`);
    return { slot, classes: el.className.split(/\s+/) };
  });
}

describe.skipIf(!hasDom)('a highlighted menu row', () => {
  test('is a quiet fill that shows in every shipped theme, light and dark, and keeps the words their colour', async () => {
    const themes = themeFiles();
    expect(themes.length).toBeGreaterThan(10);
    for (const { slot, classes } of await rows()) {
      const states = classes.filter((c) => c.startsWith('data-[highlighted]:') || c.startsWith('data-[popup-open]:'));
      expect(states.filter((c) => /:text-/.test(c)), `${slot}: the highlighted row recolours its words`).toEqual([]);
      const fills = states.filter((c) => /:bg-/.test(c)).map((c) => c.slice(c.indexOf(':') + 1));
      expect(fills.length, `${slot}: no highlight fill`).toBeGreaterThan(0);
      for (const cls of fills) {
        for (const file of themes) {
          for (const mode of ['light', 'dark'] as const) {
            const where = `${slot} ${cls} in ${file} ${mode}`;
            const { step, chroma, loudest } = rowOnPopover(cls, file, mode, where);
            // Plannotator dark's --muted is 0.020 off its popover, and a row in it was hard to see: ask for more.
            expect(step, `${where}: the row does not stand off the popover`).toBeGreaterThanOrEqual(0.025);
            expect(chroma, `${where}: the row is more colourful than the popover and its words`).toBeLessThanOrEqual(loudest + 0.02);
          }
        }
      }
    }
  });
});
