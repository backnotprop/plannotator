/**
 * Plan review's and code review's own menus and pickers (not the shared dropdown primitive) draw their hovered or
 * highlighted row with a quiet fill that shows in every shipped theme, light and dark, like the shared menu
 * (dropdown-menu.highlight.test.tsx): it stands off the popover enough to see which row is active and it is no more
 * colourful than the popover and its words.
 *
 * What regresses if this fails: a row goes back to `bg-muted`, which is 0.020 L off the popover in Plannotator dark
 * (hard to see) and equals the popover in Nord, Aurora X, Ayu Dark and others (the row does not show at all).
 *
 * Each row is found by a piece of its class list that does not name the fill; every hover, highlighted and focus
 * fill on that line is checked.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { rowOnPopover, themeFiles } from './themePalette.testkit';

const PACKAGES = join(import.meta.dir, '..', '..', '..');

const ROWS: { menu: string; file: string; anchor: string }[] = [
  { menu: 'plan review Options menu', file: 'ui/components/ActionMenu.tsx', anchor: 'px-3 py-2 text-left text-xs transition-colors ' },
  { menu: 'plan review agent switch (row)', file: 'ui/components/PlanDecisionMenuExtras.tsx', anchor: 'text-popover-foreground ' },
  { menu: 'plan review agent switch (keys)', file: 'ui/components/PlanDecisionMenuExtras.tsx', anchor: 'transition-colors outline-none ' },
  { menu: 'Approve agent switch', file: 'ui/components/ApproveDropdown.tsx', anchor: "'text-popover-foreground " },
  { menu: 'theme mode menu', file: 'ui/components/ModeToggle.tsx', anchor: "'text-popover-foreground " },
  { menu: 'code file picker', file: 'ui/components/CodeFilePicker.tsx', anchor: 'px-3 py-1.5 text-sm font-mono ' },
  { menu: 'diff type picker', file: 'review-editor/components/DiffTypePicker.tsx', anchor: 'text-xs rounded cursor-pointer outline-none ' },
  { menu: 'file view switch', file: 'review-editor/components/FileViewSwitch.tsx', anchor: 'h-7 flex items-center px-2 rounded-md text-xs outline-none ' },
  { menu: 'markdown view menu', file: 'review-editor/components/MarkdownViewMenu.tsx', anchor: 'items-start gap-2.5 rounded-md outline-none ' },
  { menu: 'panel menu', file: 'review-editor/components/PanelChrome.tsx', anchor: 'text-foreground outline-none cursor-default select-none ' },
  { menu: 'image view menu', file: 'review-editor/components/image-diff/ImageViewMenu.tsx', anchor: 'items-start gap-2.5 rounded-md outline-none ' },
  { menu: 'pane tabs menu', file: 'review-editor/workspace/PaneTabsMenu.tsx', anchor: 'px-2 rounded-md text-[13px] outline-none ' },
  { menu: 'base branch picker', file: 'review-editor/components/BaseBranchPicker.tsx', anchor: 'px-3 py-1.5 text-xs text-left ' },
  { menu: 'worktree picker', file: 'review-editor/components/WorktreePicker.tsx', anchor: 'px-2 py-1.5 text-xs text-left rounded ' },
  { menu: 'evolution log picker (keys)', file: 'review-editor/components/EvoLogPicker.tsx', anchor: 'text-left transition-colors focus:outline-none ' },
  { menu: 'evolution log picker (row)', file: 'review-editor/components/EvoLogPicker.tsx', anchor: " cursor-pointer'" },
  { menu: 'guide row menu', file: 'review-editor/components/guide/GuideRowMenu.tsx', anchor: 'text-left text-[13px] text-foreground ' },
];

/** The fills a row's class list gives it when hovered, highlighted or focused (not the disabled override). */
const stateFills = (line: string): string[] =>
  [...line.matchAll(/(?<![\w:-])(?:data-\[highlighted\]|hover|focus|focus-visible):(bg-[a-z-]+(?:\/\d+)?)(?![\w/-])/g)].map((m) => m[1]!);

describe("plan review's and code review's own menu rows", () => {
  test('a hovered or highlighted row is a quiet fill that shows in every shipped theme, light and dark', () => {
    const themes = themeFiles();
    expect(themes.length).toBeGreaterThan(10);
    for (const { menu, file, anchor } of ROWS) {
      const lines = readFileSync(join(PACKAGES, file), 'utf8').split('\n').filter((l) => l.includes(anchor));
      expect(lines.length, `${menu}: no row in ${file} carries "${anchor}"`).toBeGreaterThan(0);
      for (const line of lines) {
        const fills = stateFills(line);
        expect(fills.length, `${menu}: the row has no hover or highlight fill`).toBeGreaterThan(0);
        for (const cls of fills) {
          for (const theme of themes) {
            for (const mode of ['light', 'dark'] as const) {
              const where = `${menu} ${cls} in ${theme} ${mode}`;
              const { step, chroma, loudest } = rowOnPopover(cls, theme, mode, where);
              expect(step, `${where}: the row does not stand off the popover`).toBeGreaterThanOrEqual(0.025);
              expect(chroma, `${where}: the row is more colourful than the popover and its words`).toBeLessThanOrEqual(loudest + 0.02);
            }
          }
        }
      }
    }
  });
});
