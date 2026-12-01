/**
 * New message's model menu for "New OpenCode session": OpenCode's default named on the button and the Default row; and
 * when its list is being read or can't be read, the button still there, Default picked, and one line that says why.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxLaunchChoices } from '@plannotator/core/inbox-launch-choice';
import { expectFocusOn } from '../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { useLaunchChoice } = (hasDom ? await import('./compose/useLaunchChoice') : {}) as typeof import('./compose/useLaunchChoice');

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

const many = ['opencode/big-pickle', 'ollama/qwen2.5-coder:32b', 'vercel/anthropic/claude-sonnet-4.5', 'opencode/grok-code', 'anthropic/claude-sonnet-4-5', 'anthropic/claude-opus-4-5', 'openai/gpt-5', 'openai/gpt-5-codex', 'google/gemini-2.5-pro', 'openrouter/meta-llama/llama-4'];
const listed: InboxLaunchChoices = { models: many, efforts: ['low', 'high'], effort_word: 'Variant', primary_agents: ['build', 'plan'], model_efforts: Object.fromEntries(many.map((m) => [m, ['low', 'high']])) };
const unread = (why: NonNullable<InboxLaunchChoices['unread']>): InboxLaunchChoices => ({ models: [], efforts: [], effort_word: 'Variant', unread: why });
const reading: InboxLaunchChoices = { models: [], efforts: [], effort_word: 'Variant', reading: true };

let sent: Record<string, unknown> = {};
const said: string[] = [];
/** Escapes that reach the dialog around the menu (one there would close the whole New message). */
let dialogEscapes = 0;
/** ⌘↵ / Ctrl+Enter that reach the dialog unhandled (ComposeDialog's rule sends on each). */
let dialogSends = 0;
function Compose({ choices, phone = false, defaultFor = PROJECT }: { choices: InboxLaunchChoices; phone?: boolean; defaultFor?: string | null }) {
  const launch = useLaunchChoice(':opencode', choices, phone, { defaultFor, say: (words) => said.push(words) });
  sent = launch.send;
  return (
    <div
      className="pn-inbox"
      onKeyDown={(event) => {
        if (event.key === 'Escape') dialogEscapes++;
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.defaultPrevented) dialogSends++;
      }}
    >
      {launch.button('ib-cp-tobtn')}
      {launch.menu()}
    </div>
  );
}

const PROJECT = 'prj_harbor';

function mount(choices: InboxLaunchChoices, phone = false, defaultFor: string | null = PROJECT) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  said.length = 0;
  dialogEscapes = 0;
  dialogSends = 0;
  act(() => root!.render(<Compose choices={choices} phone={phone} defaultFor={defaultFor} />));
  const rerender = (next: InboxLaunchChoices, nextFor: string | null = defaultFor) => act(() => root!.render(<Compose choices={next} phone={phone} defaultFor={nextFor} />));
  const button = () => host!.querySelector<HTMLButtonElement>('.ib-cp-lchbtn');
  const open = () => act(() => button()!.click());
  const menu = () => host!.querySelector<HTMLElement>('[data-compose-choices]');
  const columns = () => [...host!.querySelectorAll<HTMLElement>('[data-compose-choice-menu]')].map((col) => col.dataset.composeChoiceMenu);
  const notice = () => host!.querySelector<HTMLElement>('[data-compose-choice-notice]');
  return { button, open, menu, columns, notice, rerender };
}

test.skipIf(!hasDom)('a known default is named on the button and on the Default row, its provider after it; a picked model shows itself', () => {
  const t = mount({ ...listed, default_model: 'opencode/big-pickle', default_for: PROJECT });
  expect(t.button()!.dataset.composeChoice).toBe('Default (big-pickle)');
  // Only the name may give way: the brackets are their own parts.
  expect(t.button()!.querySelector('.ib-cp-lchdn')!.textContent).toBe('big-pickle');
  expect(t.button()!.querySelector('.ib-mm-face')!.textContent).toBe('Default (big-pickle)');
  t.open();
  const row = t.menu()!.querySelector<HTMLElement>('[data-compose-choice-value="default"]')!;
  expect(row.getAttribute('aria-checked')).toBe('true');
  expect(row.querySelector('.ib-cp-lchdef > span:first-child')!.textContent).toBe('Default (big-pickle)');
  expect(row.querySelector('.ib-cp-lchprov')!.textContent).toBe('opencode');
  expect(t.notice()).toBeNull();
  act(() => t.menu()!.querySelector<HTMLButtonElement>('[data-compose-choice-value="ollama/qwen2.5-coder:32b"]')!.click());
  expect(t.button()!.dataset.composeChoice).toBe('qwen2.5-coder:32b');
  expect(t.button()!.querySelector('.ib-cp-lchdn')).toBeNull();
  expect(sent).toEqual({ model: 'ollama/qwen2.5-coder:32b' });
});

test.skipIf(!hasDom)('a short list (no filter) names the default on its Default row too', () => {
  const t = mount({ models: ['opencode/big-pickle', 'ollama/qwen2.5-coder:32b'], efforts: [], effort_word: 'Variant', default_model: 'opencode/big-pickle', default_for: PROJECT });
  t.open();
  const row = t.menu()!.querySelector<HTMLElement>('[data-compose-choice-menu="model"] [data-compose-choice-value="default"]')!;
  expect(row.textContent).toBe('Default (big-pickle)opencode');
});

test.skipIf(!hasDom)('an unknown default reads as before: "Default model" and a plain Default row', () => {
  const t = mount(listed);
  expect(t.button()!.dataset.composeChoice).toBe('Default model');
  t.open();
  const row = t.menu()!.querySelector<HTMLElement>('[data-compose-choice-value="default"]')!;
  expect(row.textContent).toBe('Default');
  expect(row.querySelector('.ib-cp-lchprov')).toBeNull();
  expect(t.menu()!.getAttribute('aria-label')).toBe('Model, variant and agent');
});

test.skipIf(!hasDom)("a list that can't be read keeps the button; the menu is Model, Default picked, and one line that says why", () => {
  for (const [why, words] of [
    ['timeout', "Couldn't read OpenCode's models: it took longer than 30 seconds."],
    ['exit', "Couldn't read OpenCode's models: OpenCode stopped with an error."],
    ['empty', 'OpenCode has no models set up.'],
  ] as const) {
    const t = mount(unread(why));
    expect(t.button()!.dataset.composeChoice).toBe('Default model');
    t.open();
    expect(t.menu()!.getAttribute('aria-label')).toBe('Model');
    expect(t.columns()).toEqual(['model']);
    const rows = [...t.menu()!.querySelectorAll<HTMLElement>('[data-compose-choice-value]')];
    expect(rows.map((row) => [row.dataset.composeChoiceValue, row.getAttribute('aria-checked')])).toEqual([['default', 'true']]);
    expect(t.notice()!.textContent).toBe(words);
    // A line, not a row to pick.
    expect(t.notice()!.matches('button')).toBe(false);
    expect(t.notice()!.querySelector('.ib-spin')).toBeNull();
    // Default sends nothing: OpenCode decides, as with no menu at all.
    expect(sent).toEqual({});
    act(() => root?.unmount());
    host?.remove();
  }
  root = null;
  host = null;
});

test.skipIf(!hasDom)('while the list is read: the button, Default picked, and a spinner with "Reading OpenCode\'s models…"; a phone\'s header reads "Model"', () => {
  const t = mount(reading, true);
  expect(t.button()!.dataset.composeChoice).toBe('Default model');
  t.open();
  expect(t.menu()!.querySelector('.ib-cp-pickhead > span')!.textContent).toBe('Model');
  expect(t.notice()!.textContent).toBe("Reading OpenCode's models…");
  expect(t.notice()!.querySelector('.ib-spin')).not.toBeNull();
  expect(t.menu()!.querySelector('[data-compose-choice-value="default"]')!.getAttribute('aria-checked')).toBe('true');
});

test.skipIf(!hasDom)('the default is named only for the folder it was read in: a folder switch reads "Default model" until its own is read; a typed folder names none', () => {
  const t = mount({ ...listed, default_model: 'opencode/big-pickle', default_for: PROJECT });
  expect(t.button()!.dataset.composeChoice).toBe('Default (big-pickle)');
  // To names another project: the old folder's name is not shown for it.
  t.rerender({ ...listed, default_model: 'opencode/big-pickle', default_for: PROJECT }, 'prj_billing');
  expect(t.button()!.dataset.composeChoice).toBe('Default model');
  t.rerender({ ...listed, default_model: 'ollama/qwen2.5-coder:32b', default_for: 'prj_billing' }, 'prj_billing');
  expect(t.button()!.dataset.composeChoice).toBe('Default (qwen2.5-coder:32b)');
  // A typed folder (no project id): no name, whatever the block says.
  t.rerender({ ...listed, default_model: 'opencode/big-pickle', default_for: PROJECT }, null);
  expect(t.button()!.dataset.composeChoice).toBe('Default model');
  // A block with no `default_for` (read for no folder): no name.
  t.rerender({ ...listed, default_model: 'opencode/big-pickle' }, PROJECT);
  expect(t.button()!.dataset.composeChoice).toBe('Default model');
});

test.skipIf(!hasDom)('the list read while the menu is open: focus moves to the filter that replaced the focused Default row, and Escape closes the menu only', () => {
  const t = mount(reading);
  t.open();
  const defaultRow = t.menu()!.querySelector<HTMLElement>('[data-compose-choice-value="default"]')!;
  expectFocusOn(defaultRow, 'the Default row');
  t.rerender(listed);
  const filter = t.menu()!.querySelector<HTMLInputElement>('[data-compose-choice-filter]')!;
  expectFocusOn(filter, "the menu's filter");
  act(() => void filter.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(t.menu()).toBeNull();
  expect(dialogEscapes).toBe(0);
});

test.skipIf(!hasDom)('a change that leaves the focused row in the menu never moves focus', () => {
  const short: InboxLaunchChoices = { models: ['opencode/big-pickle', 'ollama/qwen2.5-coder:32b'], efforts: [], effort_word: 'Variant' };
  const t = mount(reading);
  t.open();
  const defaultRow = t.menu()!.querySelector<HTMLElement>('[data-compose-choice-value="default"]')!;
  t.rerender(short);
  expectFocusOn(defaultRow, 'the Default row');
});

test.skipIf(!hasDom)('the notice is a menu item named by its line, and the Default row is described by it; a change in the open menu is said', () => {
  const t = mount(reading);
  t.open();
  const notice = t.notice()!;
  expect(notice.getAttribute('role')).toBe('menuitem');
  expect(notice.getAttribute('aria-disabled')).toBe('true');
  const describe = (row: HTMLElement) => document.getElementById(row.getAttribute('aria-describedby') ?? '')?.textContent;
  expect(document.getElementById(notice.getAttribute('aria-labelledby')!)!.textContent).toBe("Reading OpenCode's models…");
  expect(describe(t.menu()!.querySelector<HTMLElement>('[data-compose-choice-value="default"]')!)).toBe("Reading OpenCode's models…");
  t.rerender(unread('timeout'));
  expect(describe(t.menu()!.querySelector<HTMLElement>('[data-compose-choice-value="default"]')!)).toBe("Couldn't read OpenCode's models: it took longer than 30 seconds.");
  expect(said).toEqual(["Couldn't read OpenCode's models: it took longer than 30 seconds."]);
  t.rerender(listed);
  expect(said.at(-1)).toBe('Model, variant and agent');
  expect(t.menu()!.querySelector('[data-compose-choice-value="default"]')!.hasAttribute('aria-describedby')).toBe(false);
});

// ── The model button by Send and its menu on a computer (approval "new-message-launcher-v3", V3 · Panel; shot v3-how) ──

const claude: InboxLaunchChoices = { models: ['fable', 'opus', 'sonnet'], efforts: ['low', 'medium', 'high', 'xhigh', 'max'], effort_word: 'Effort' };
const sideRows = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>('[data-compose-choice-side]')].map((row) => `${row.dataset.composeChoiceSide}=${row.textContent}`);
const values = (host: HTMLElement, menu: string) => [...host.querySelectorAll<HTMLElement>(`[data-compose-choice-menu="${menu}"] [data-compose-choice-value]`)].map((row) => row.dataset.composeChoiceValue);

test.skipIf(!hasDom)('the button reads "opus max": the model, then the effort muted after it, no separator; with nothing picked "Default model"', () => {
  let t = mount({ ...claude, last: { model: 'opus', effort: 'max' } });
  expect(t.button()!.querySelector('.ib-mm-lead')!.textContent).toBe('opus');
  expect(t.button()!.querySelector('.ib-mm-quiet')!.textContent).toBe('max');
  expect(t.button()!.querySelector('.ib-mm-face')!.textContent).toBe('opusmax');
  // Its name keeps today's words.
  expect(t.button()!.getAttribute('aria-label')).toBe('Model and effort: opus · max. Change');
  act(() => root?.unmount());
  host?.remove();
  t = mount(claude);
  expect(t.button()!.querySelector('.ib-mm-face')!.textContent).toBe('Default model');
  expect(t.button()!.querySelector('.ib-mm-quiet')).toBeNull();
});

test.skipIf(!hasDom)('models are a list and Effort a row opening a short list beside it: a model pick keeps the menu, an effort pick closes it and focus goes back to the button', async () => {
  const t = mount({ ...claude, last: { model: 'opus', effort: 'max' } });
  t.open();
  expect(t.columns()).toEqual(['model']);
  expect(values(host!, 'model')).toEqual(['default', 'fable', 'opus', 'sonnet']);
  expect(sideRows(host!)).toEqual(['effort=Effortmax']);
  act(() => host!.querySelector<HTMLButtonElement>('[data-compose-choice-value="sonnet"]')!.click());
  expect(sent).toEqual({ model: 'sonnet', effort: 'max' });
  expect(t.menu()).not.toBeNull();
  const effortRow = host!.querySelector<HTMLElement>('[data-compose-choice-side="effort"]')!;
  act(() => effortRow.click());
  expect(effortRow.getAttribute('aria-expanded')).toBe('true');
  expect(values(host!, 'effort')).toEqual(['default', 'low', 'medium', 'high', 'xhigh', 'max']);
  act(() => host!.querySelector<HTMLButtonElement>('[data-compose-choice-menu="effort"] [data-compose-choice-value="high"]')!.click());
  expect(sent).toEqual({ model: 'sonnet', effort: 'high' });
  expect(t.menu()).toBeNull();
  expectFocusOn(t.button()!, 'the model button');
});

test.skipIf(!hasDom)("the Effort list opens on the menu's left when beside it on the right it would hang past the dialog's right edge, though the window has room", () => {
  // happy-dom draws nothing: the dialog, the menu and its button get boxes; the side list is 168 px wide. The menu ends
  // 300 px from the window's right edge, so the window has room on the right (174 px needed) either way.
  const W = window.innerWidth;
  const box = (left: number, right: number, top = 100, bottom = 500) => ({ left, right, top, bottom, x: left, y: top, width: right - left, height: bottom - top, toJSON: () => ({}) }) as DOMRect;
  let dialogRight = 0;
  let menuLeft = W - 540;
  const rect = HTMLElement.prototype.getBoundingClientRect;
  const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    if (this.tagName === 'DIALOG') return box(dialogRight - 736, dialogRight);
    if (this.classList.contains('ib-mm')) return box(menuLeft, W - 300, 180, 380);
    if (this.classList.contains('ib-mm-at')) return box(W - 420, W - 300, 400, 432);
    return rect.call(this);
  };
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get(this: HTMLElement) { return this.classList.contains('ib-mm-side') ? 168 : 0; } });
  const sideOf = () => host!.querySelector<HTMLElement>('[data-compose-choices]')!.getAttribute('data-side');
  const mountEffort = (right: number, from = W - 540) => {
    dialogRight = right;
    menuLeft = from;
    host = document.createElement('dialog');
    document.body.append(host);
    root = createRoot(host);
    act(() => root!.render(<Compose choices={claude} />));
    act(() => host!.querySelector<HTMLButtonElement>('.ib-cp-lchbtn')!.click());
    act(() => host!.querySelector<HTMLElement>('[data-compose-choice-side="effort"]')!.click());
    expect(host!.querySelector('[data-compose-choice-menu="effort"]')).not.toBeNull();
  };
  const unmount = () => {
    act(() => root!.unmount());
    host!.remove();
    root = null;
    host = null;
  };
  try {
    const openEffort = (right: number, from?: number) => {
      mountEffort(right, from);
      const side = sideOf();
      unmount();
      return side;
    };
    // The dialog ends 200 px from the window's edge: on the right the list would end 74 px past it.
    expect(openEffort(W - 200)).toBe('left');
    // The dialog ends 100 px from the edge: the list fits on the right, inside it.
    expect(openEffort(W - 100)).toBeNull();
    // No room on the left either (the menu starts 100 px from the window's left edge, the list needs 182): it stays on
    // the right rather than open off-screen.
    expect(openEffort(W - 200, 100)).toBeNull();
    // Measured again on a resize while the list is open: the dialog's edge moves in, and the list goes to the left.
    mountEffort(W - 100);
    expect(sideOf()).toBeNull();
    dialogRight = W - 200;
    act(() => void window.dispatchEvent(new Event('resize')));
    expect(sideOf()).toBe('left');
    unmount();
  } finally {
    HTMLElement.prototype.getBoundingClientRect = rect;
    if (width) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', width);
    else delete (HTMLElement.prototype as { offsetWidth?: number }).offsetWidth;
  }
});

test.skipIf(!hasDom)('keys: ↓ walks the list, → opens the row\'s side list, Escape steps back out of it, then closes the menu, never the dialog', async () => {
  const t = mount({ ...claude, last: { model: 'opus' } });
  t.open();
  const opus = host!.querySelector<HTMLElement>('[data-compose-choice-value="opus"]')!;
  expectFocusOn(opus, 'the checked model');
  const key = (k: string) => act(() => void (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })));
  key('ArrowDown');
  key('ArrowDown');
  const effortRow = host!.querySelector<HTMLElement>('[data-compose-choice-side="effort"]')!;
  expectFocusOn(effortRow, 'the Effort row');
  key('ArrowRight');
  await act(async () => await new Promise((r) => setTimeout(r, 30)));
  expectFocusOn(host!.querySelector<HTMLElement>('[data-compose-choice-menu="effort"] [data-compose-choice-value="default"]')!, "the side list's checked row");
  key('Escape');
  expect(host!.querySelector('[data-compose-choice-menu="effort"]')).toBeNull();
  expect(t.menu()).not.toBeNull();
  expectFocusOn(effortRow, 'the Effort row');
  key('Escape');
  expect(t.menu()).toBeNull();
  expect(dialogEscapes).toBe(0);
});

test.skipIf(!hasDom)('⌘↵ or Ctrl+Enter in the menu is its Enter: it picks the focused row and never reaches Send', async () => {
  const t = mount({ ...claude, last: { model: 'opus' } });
  t.open();
  const press = (init: KeyboardEventInit) => act(() => void (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init })));
  act(() => void (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
  expectFocusOn(host!.querySelector<HTMLElement>('[data-compose-choice-value="sonnet"]')!, 'sonnet');
  press({ metaKey: true });
  expect(sent).toEqual({ model: 'sonnet' });
  act(() => host!.querySelector<HTMLElement>('[data-compose-choice-side="effort"]')!.focus());
  press({ ctrlKey: true });
  await act(async () => await new Promise((r) => setTimeout(r, 30)));
  expect(host!.querySelector('[data-compose-choice-menu="effort"]')).not.toBeNull();
  expect(dialogSends).toBe(0);
});

test.skipIf(!hasDom)("OpenCode keeps every option: its long list with Find a model, a Variant row and an Agent row; Pi's thinking list is the menu", () => {
  let t = mount(listed);
  t.open();
  expect(host!.querySelector('[data-compose-choice-filter]')).not.toBeNull();
  expect(values(host!, 'model')).toEqual(['default', ...many]);
  expect(sideRows(host!)).toEqual(['effort=VariantDefault', 'primary_agent=AgentDefault']);
  act(() => host!.querySelector<HTMLButtonElement>('[data-compose-choice-side="primary_agent"]')!.click());
  expect(values(host!, 'primary_agent')).toEqual(['default', 'build', 'plan']);
  act(() => host!.querySelector<HTMLButtonElement>('[data-compose-choice-menu="primary_agent"] [data-compose-choice-value="plan"]')!.click());
  expect(sent).toEqual({ primary_agent: 'plan' });
  expect(t.button()!.querySelector('.ib-mm-face')!.textContent).toBe('Default modelplan');
  act(() => root?.unmount());
  host?.remove();
  t = mount({ models: [], efforts: ['low', 'medium', 'high'], effort_word: 'Thinking' });
  expect(t.button()!.querySelector('.ib-mm-face')!.textContent).toBe('Default thinking');
  t.open();
  expect(t.columns()).toEqual(['effort']);
  expect(sideRows(host!)).toEqual([]);
  expect(values(host!, 'effort')).toEqual(['default', 'low', 'medium', 'high']);
});

test.skipIf(!hasDom)('the menu opens upward from the foot while it fits (or above has the more room); else downward; never taller than that room', async () => {
  const { modelMenuPlace } = await import('./compose/launchChoice');
  expect(modelMenuPlace({ above: 500, below: 40, height: 300 })).toEqual({ dir: 'up', max: 500 });
  expect(modelMenuPlace({ above: 200, below: 600, height: 300 })).toEqual({ dir: 'down', max: 600 });
  expect(modelMenuPlace({ above: 260, below: 200, height: 300 })).toEqual({ dir: 'up', max: 260 });
  expect(modelMenuPlace({ above: 90, below: 100, height: 300 })).toEqual({ dir: 'down', max: 160 });
});
