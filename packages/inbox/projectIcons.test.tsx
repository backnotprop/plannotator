/**
 * A project's icon (Set icon… in the project's ⋯ menu; components/ProjectIconDialog.tsx, projectGlyphs.tsx,
 * letterMarks.tsx `ProjectMark`): a Pierre glyph on one of the letter marks' eight colours, the project's letters, or
 * the person's own picture.
 *
 * The failures this catches: a pick that never reaches the Inbox, or reaches it in another shape than `{ look }`; a
 * kept icon that one place draws and another does not (the sidebar's 20 px, a row's 16 px, a badge's 12 px, the bar's
 * 24 px); no way back to the letters, or a way back that leaves a colour kept; the own picture losing to an icon; a
 * glyph this Inbox does not offer drawing an empty tile; an Inbox without icons (an older linked one) drawing anything
 * but its letters; Set icon… offered while project marks are off; focus lost when the dialog closes.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. Fetch is mocked: no server.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ProjectFolder } from './api';
import type { ProjectIconPick } from './projectPictures';
import { expectFocusOn } from '../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { ProjectRow } = (hasDom ? await import('./components/ProjectRow') : {}) as typeof import('./components/ProjectRow');
const { ProjectMark, RowMarksScope, hueOf } = (hasDom ? await import('./letterMarks') : {}) as typeof import('./letterMarks');
const { learnProjects, projectPictureUrl, resetKnownProjectsForTests } = (hasDom ? await import('./projectPictures') : {}) as typeof import('./projectPictures');
const { lookFromRows, lookMarks } = await import('./listLook');

const ID = 'prj_fern';
const NAME = 'fern-api';
const PROJECT = { id: ID, name: NAME, key: NAME, root: `/code/${NAME}`, created_at: '2026-11-01T00:00:00.000Z', threads: 2, unread: 0, listed: 2, archived: 0 } as ProjectFolder;
const MARKS_ON = lookFromRows(['marksProjects']);
// Another colour than the project's own, whatever its id hashes to (letterMarks loads only with a DOM).
const OTHER = hasDom ? (hueOf(ID) + 3) % 8 : 0;

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let picks: ProjectIconPick[] = [];

beforeEach(() => {
  if (!hasDom) return;
  picks = [];
  resetKnownProjectsForTests();
  learnProjects([PROJECT]);
  savedFetch = globalThis.fetch;
  // Nothing here asks the Inbox: a picture is only asked for once one is set.
  globalThis.fetch = (async () => new Response(null, { status: 204 })) as unknown as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
  resetKnownProjectsForTests();
  document.body.innerHTML = '';
});

/** The sidebar's row, and the project's mark at each size the window draws it. `onPicture` keeps the pick as the Inbox would. */
function mount(look = MARKS_ON) {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  const onPicture = async (pick: ProjectIconPick) => {
    picks.push(pick);
    if (pick && 'look' in pick) learnProjects([{ ...PROJECT, ...(pick.look ? { look: pick.look } : {}) }]);
    return true;
  };
  act(() => {
    root = createRoot(host!);
    root.render(
      <RowMarksScope look={look}>
        <ProjectRow project={PROJECT} count={0} on={false} held={false} readable phone={false} onOpen={() => {}} onAction={() => {}} onPicture={onPicture} />
        <span data-at="16">
          <ProjectMark projectId={ID} name={NAME} size={16} />
        </span>
        <span data-at="24">
          <ProjectMark projectId={ID} name={NAME} size={24} solid />
        </span>
        <span data-at="12">
          <ProjectMark projectId={ID} name={NAME} size={12} solid />
        </span>
      </RowMarksScope>,
    );
  });
}

async function settle() {
  for (let i = 0; i < 6; i += 1) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
}
async function press(target: HTMLElement) {
  await act(async () => {
    target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    target.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }));
    target.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
    target.click();
  });
  await settle();
}
async function click(target: HTMLElement | null) {
  if (!target) throw new Error('nothing to click');
  await act(async () => target.click());
  await settle();
}
const $ = (selector: string) => document.querySelector<HTMLElement>(selector);
const dialog = () => $('[data-dialog="project-icon"]');
async function openPicker() {
  await press($(`[data-pmore="${ID}"]`)!);
  const item = $('[data-project-action="picture"]');
  expect(item?.textContent).toBe('Set icon…');
  await press(item!);
  expect(dialog()).not.toBeNull();
}
/** Every place the mark is drawn: the sidebar's row and the three sizes. */
const marks = () => [...document.querySelectorAll<HTMLElement>('.ib-lm-side, [data-at] > .ib-lm')];

test.skipIf(!hasDom)('a colour and a glyph kept with Use this icon reach the Inbox as { look }, and every mark of the project then draws that glyph on that colour', async () => {
  mount();
  expect(marks()).toHaveLength(4);
  for (const mark of marks()) expect(mark.dataset.kind).toBe('letters');
  await openPicker();
  // The dialog opens on what the project shows: its letters, on its own colour.
  expect($('[data-project-glyph="letters"]')?.getAttribute('aria-checked')).toBe('true');
  expect($(`[data-project-hue="${hueOf(ID)}"]`)?.getAttribute('aria-checked')).toBe('true');
  await click($(`[data-project-hue="${OTHER}"]`));
  await click($('[data-project-glyph="bug"]'));
  // Picking only changes the preview: nothing is kept yet, and the marks outside the dialog are as they were.
  expect(picks).toEqual([]);
  expect($('[data-project-icon-now] > .ib-lm')?.dataset.kind).toBe('glyph');
  for (const mark of marks()) expect(mark.dataset.kind).toBe('letters');
  await click($('[data-use-icon]'));
  expect(picks).toEqual([{ look: { hue: OTHER, glyph: 'bug' } }]);
  expect(dialog()).toBeNull();
  expectFocusOn($(`[data-pmore="${ID}"]`), "the project's ⋯");
  for (const mark of marks()) {
    expect(mark.dataset.kind).toBe('glyph');
    expect(mark.dataset.hue).toBe(String(OTHER));
    expect(mark.querySelector('svg')).not.toBeNull();
    expect(mark.textContent).toBe('');
  }
});

test.skipIf(!hasDom)('back to letters: the Letters tile on the project\'s own colour keeps nothing; on another colour it keeps the colour alone', async () => {
  learnProjects([{ ...PROJECT, look: { hue: OTHER, glyph: 'map' } }]);
  mount();
  await openPicker();
  expect($('[data-project-glyph="map"]')?.getAttribute('aria-checked')).toBe('true');
  await click($('[data-project-glyph="letters"]'));
  await click($(`[data-project-hue="${hueOf(ID)}"]`));
  await click($('[data-use-icon]'));
  expect(picks).toEqual([{ look: null }]);
  for (const mark of marks()) {
    expect(mark.dataset.kind).toBe('letters');
    expect(mark.dataset.hue).toBe(String(hueOf(ID)));
  }
  await openPicker();
  await click($(`[data-project-hue="${OTHER}"]`));
  await click($('[data-use-icon]'));
  expect(picks[1]).toEqual({ look: { hue: OTHER } });
  for (const mark of marks()) {
    expect(mark.dataset.kind).toBe('letters');
    expect(mark.dataset.hue).toBe(String(OTHER));
  }
});

test.skipIf(!hasDom)('Escape closes the picker, keeps nothing, and gives focus back to ⋯', async () => {
  mount();
  await openPicker();
  await click($('[data-project-glyph="star"]'));
  act(() => void dialog()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  await settle();
  expect(dialog()).toBeNull();
  expect(picks).toEqual([]);
  expectFocusOn($(`[data-pmore="${ID}"]`), "the project's ⋯");
});

test.skipIf(!hasDom)('Your own… with no picture opens the file picker, and the picked file is kept as the picture', async () => {
  mount();
  await openPicker();
  const opened: HTMLInputElement[] = [];
  const realClick = HTMLInputElement.prototype.click;
  HTMLInputElement.prototype.click = function (this: HTMLInputElement) {
    opened.push(this);
  };
  try {
    await click($('[data-project-glyph="own"]'));
  } finally {
    HTMLInputElement.prototype.click = realClick;
  }
  expect(opened).toHaveLength(1);
  expect(opened[0]!.type).toBe('file');
  const file = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'logo.png', { type: 'image/png' });
  Object.defineProperty(opened[0]!, 'files', { value: [file] });
  await act(async () => void opened[0]!.onchange?.(new Event('change')));
  await settle();
  expect(picks).toEqual([file]);
  expect(dialog()).toBeNull();
});

test.skipIf(!hasDom)('the own picture wins over an icon; an unknown glyph draws the letters on its colour; no icon (an older Inbox) draws the letters as before', async () => {
  // A picture and an icon both kept (an older Inbox on the same data dir set the picture after the icon): the picture.
  learnProjects([{ ...PROJECT, picture: 42, look: { hue: OTHER, glyph: 'bug' } }]);
  expect(projectPictureUrl(ID, lookMarks(MARKS_ON))).toContain('/picture');
  mount();
  for (const mark of marks()) {
    expect(mark.dataset.kind).toBe('letters');
    expect(mark.dataset.hue).toBe(String(hueOf(ID)));
    expect(mark.querySelector('img')).not.toBeNull();
  }
  await openPicker();
  expect($('[data-project-glyph="own"]')?.getAttribute('aria-checked')).toBe('true');
  await click($('[data-use-icon]'));
  // Use this icon on the picture keeps it: nothing is sent.
  expect(picks).toEqual([]);

  // A glyph this Inbox does not offer (a newer Inbox's, or one since dropped): the letters on the picked colour.
  act(() => learnProjects([{ ...PROJECT, look: { hue: OTHER, glyph: 'no-such-glyph' } }]));
  for (const mark of marks()) {
    expect(mark.dataset.kind).toBe('letters');
    expect(mark.dataset.hue).toBe(String(OTHER));
    expect(mark.textContent).toBe('FI');
  }
  // An icon is drawn before the repo's logo: no picture is asked for.
  expect(projectPictureUrl(ID, lookMarks(lookFromRows(['marksProjects', 'repoLogo'])))).toBeNull();

  // An older Inbox sends no `look`: the letters on the project's own colour, and the logo asked for as before.
  act(() => learnProjects([PROJECT]));
  for (const mark of marks()) {
    expect(mark.dataset.kind).toBe('letters');
    expect(mark.dataset.hue).toBe(String(hueOf(ID)));
  }
  expect(projectPictureUrl(ID, lookMarks(lookFromRows(['marksProjects', 'repoLogo'])))).toContain('logo=1');
});

test.skipIf(!hasDom)('after Your own… keeps a picture, Escape on the project\'s ⋯ menu and its right-click menu still gives focus back to ⋯', async () => {
  mount();
  await openPicker();
  const opened: HTMLInputElement[] = [];
  const realClick = HTMLInputElement.prototype.click;
  HTMLInputElement.prototype.click = function (this: HTMLInputElement) {
    opened.push(this);
  };
  try {
    await click($('[data-project-glyph="own"]'));
  } finally {
    HTMLInputElement.prototype.click = realClick;
  }
  Object.defineProperty(opened[0]!, 'files', { value: [new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'logo.png', { type: 'image/png' })] });
  await act(async () => void opened[0]!.onchange?.(new Event('change')));
  await settle();
  expect(dialog()).toBeNull();
  const more = $(`[data-pmore="${ID}"]`)!;
  const escape = async () => {
    const menu = $(`[data-project-menu="${ID}"]`);
    expect(menu).not.toBeNull();
    act(() => void menu!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await settle();
    expect($(`[data-project-menu="${ID}"]`)).toBeNull();
  };
  await press(more);
  await escape();
  expectFocusOn(more, "the project's ⋯ after its menu");
  await act(async () => void $(`[data-project="${ID}"]`)!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, button: 2, clientX: 10, clientY: 10 })));
  await settle();
  await escape();
  expectFocusOn(more, "the project's ⋯ after its right-click menu");
});

test.skipIf(!hasDom)('with Repo logo on, the first tile and the preview draw the project\'s default (its logo) and keep no look; only picking it takes no picture away', async () => {
  mount(lookFromRows(['marksProjects', 'repoLogo']));
  await openPicker();
  const first = () => $('[data-project-glyph="letters"]')!;
  const logo = first().querySelector('img')!;
  expect(logo.getAttribute('src')).toContain('logo=1');
  expect($('[data-project-icon-now] img')?.getAttribute('src')).toBe(logo.getAttribute('src'));
  // Before it loads (or when the repo has none) the tile draws the letters and says so.
  expect(first().getAttribute('aria-label')).toBe('Letters');
  await act(async () => void logo.dispatchEvent(new Event('load')));
  expect(first().getAttribute('aria-label')).toBe('Default');
  expect(first().querySelector('.ib-lm')?.hasAttribute('data-pic')).toBe(true);
  // On another colour the first tile is the letters on it, a look of its own.
  await click($(`[data-project-hue="${OTHER}"]`));
  expect(first().querySelector('img')).toBeNull();
  expect(first().getAttribute('aria-label')).toBe('Letters');
  await click($(`[data-project-hue="${hueOf(ID)}"]`));
  await click($('[data-project-glyph="star"]'));
  await click(first());
  await click($('[data-use-icon]'));
  expect(picks).toEqual([{ look: null }]);

  // A picture set: the first tile asks for the logo without it; picking the tile and leaving keeps the picture.
  act(() => learnProjects([{ ...PROJECT, picture: 42 }]));
  await openPicker();
  expect($('[data-project-glyph="own"]')?.getAttribute('aria-checked')).toBe('true');
  expect(first().querySelector('img')?.getAttribute('src')).toContain('upload=0');
  await click(first());
  act(() => void dialog()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  await settle();
  expect(picks).toEqual([{ look: null }]);
});

test.skipIf(!hasDom)('with project marks off (the default) the menu offers no Set icon…, and the sidebar draws no mark for a kept icon', async () => {
  learnProjects([{ ...PROJECT, look: { hue: OTHER, glyph: 'bug' } }]);
  mount(lookFromRows([]));
  expect($('.ib-lm-side')).toBeNull();
  await press($(`[data-pmore="${ID}"]`)!);
  expect($(`[data-project-menu="${ID}"]`)).not.toBeNull();
  expect($('[data-project-action="picture"]')).toBeNull();
});
