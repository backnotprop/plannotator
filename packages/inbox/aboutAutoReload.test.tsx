/**
 * Settings → About's "Reload sessions after an update" switch (config.json `autoReload`, read by Claude Code and Pi
 * sessions when they start; the save itself: packages/server/inbox-update-switches.test.ts): it shows the Inbox's
 * value and a press sends `auto_reload` with the other position. It is never locked: sessions read
 * PLANNOTATOR_AUTO_RELOAD from their own environment, so the note under the card stays its neighbours' own.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { UpdateSwitches } from './api';

const hasDom = typeof document !== 'undefined';
// Updates.tsx draws What's new with ui's Viewer, which reads `window` at module-eval time.
const { AboutBlock } = (hasDom ? await import('./components/Updates') : {}) as typeof import('./components/Updates');
let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

type Change = { update_check?: boolean; auto_update?: boolean; auto_reload?: boolean; inbox_commands?: boolean };

function render(reload: UpdateSwitches['auto_reload'], commands: UpdateSwitches['inbox_commands'] = { on: false }, name = 'Reload sessions after an update') {
  const sent: Change[] = [];
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(
      <AboutBlock
        version="0.29.9"
        details={null}
        switches={{ update_check: { on: true, env: null }, auto_update: { on: false, env: null }, auto_reload: reload, inbox_commands: commands }}
        checking={false}
        error={null}
        onCheckNow={() => {}}
        onToggle={(change) => sent.push(change)}
      />,
    );
  });
  const label = [...host.querySelectorAll('.ib-l')].find((l) => l.textContent?.trim() === name);
  const sw = label ? host.querySelector<HTMLButtonElement>(`[role="switch"][aria-labelledby="${label.id}"]`) : null;
  return { el: host, sw, sent };
}

test.skipIf(!hasDom)('on: the switch reads on and a press sends auto_reload false', () => {
  const { sw, sent } = render({ on: true });
  expect(sw).not.toBeNull();
  expect(sw!.getAttribute('aria-checked')).toBe('true');
  expect(sw!.disabled).toBe(false);
  act(() => sw!.click());
  expect(sent).toEqual([{ auto_reload: false }]);
});

test.skipIf(!hasDom)('off: the switch reads off and a press sends auto_reload true', () => {
  const { sw, sent } = render({ on: false });
  expect(sw!.getAttribute('aria-checked')).toBe('false');
  act(() => sw!.click());
  expect(sent).toEqual([{ auto_reload: true }]);
});

test.skipIf(!hasDom)('no env lock: the switch stays usable and the note is the update checks’ line', () => {
  const { el, sw } = render({ on: false });
  expect(sw!.disabled).toBe(false);
  const note = el.querySelector('.ib-note')?.textContent ?? '';
  expect(note).not.toContain('PLANNOTATOR_AUTO_RELOAD');
  expect(note).toContain('GitHub');
});

// Catches: the row reading on for someone who never turned it on, or a press that saves another switch.
test.skipIf(!hasDom)('Run slash commands from the Inbox: off until turned on; a press sends inbox_commands with the other position', () => {
  const name = 'Run slash commands from the Inbox';
  const off = render({ on: true }, { on: false }, name);
  expect(off.sw!.getAttribute('aria-checked')).toBe('false');
  act(() => off.sw!.click());
  expect(off.sent).toEqual([{ inbox_commands: true }]);
  act(() => root!.unmount());
  const on = render({ on: true }, { on: true }, name);
  expect(on.sw!.getAttribute('aria-checked')).toBe('true');
  act(() => on.sw!.click());
  expect(on.sent).toEqual([{ inbox_commands: false }]);
});
