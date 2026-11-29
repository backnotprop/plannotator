/**
 * Settings → About's "Reload sessions after an update" switch (config.json `autoReload`, read by Claude Code and Pi
 * sessions when they start; the save itself: packages/server/inbox-update-switches.test.ts): it shows the Inbox's
 * value, a press sends `auto_reload` with the other position, and with PLANNOTATOR_AUTO_RELOAD in the Inbox's
 * environment it is disabled and the note under the card names the variable, as its neighbours do.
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

type Change = { update_check?: boolean; auto_update?: boolean; auto_reload?: boolean };

function render(reload: UpdateSwitches['auto_reload']) {
  const sent: Change[] = [];
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(
      <AboutBlock
        version="0.29.9"
        details={null}
        switches={{ update_check: { on: true, env: null }, auto_update: { on: false, env: null }, auto_reload: reload }}
        checking={false}
        error={null}
        onCheckNow={() => {}}
        onToggle={(change) => sent.push(change)}
      />,
    );
  });
  const label = [...host.querySelectorAll('.ib-l')].find((l) => l.textContent?.trim() === 'Reload sessions after an update');
  const sw = label ? host.querySelector<HTMLButtonElement>(`[role="switch"][aria-labelledby="${label.id}"]`) : null;
  return { el: host, sw, sent };
}

test.skipIf(!hasDom)('on: the switch reads on and a press sends auto_reload false', () => {
  const { sw, sent } = render({ on: true, env: null });
  expect(sw).not.toBeNull();
  expect(sw!.getAttribute('aria-checked')).toBe('true');
  expect(sw!.disabled).toBe(false);
  act(() => sw!.click());
  expect(sent).toEqual([{ auto_reload: false }]);
});

test.skipIf(!hasDom)('off: the switch reads off and a press sends auto_reload true', () => {
  const { sw, sent } = render({ on: false, env: null });
  expect(sw!.getAttribute('aria-checked')).toBe('false');
  act(() => sw!.click());
  expect(sent).toEqual([{ auto_reload: true }]);
});

test.skipIf(!hasDom)('the env var decides: disabled, and the note names it', () => {
  const { el, sw, sent } = render({ on: false, env: false });
  expect(sw!.disabled).toBe(true);
  act(() => sw!.click());
  expect(sent).toEqual([]);
  expect(el.querySelector('.ib-note')?.textContent).toContain('PLANNOTATOR_AUTO_RELOAD');
});
