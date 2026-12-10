/**
 * Settings → About's Privacy part (the usage totals, packages/shared/usage-report.ts):
 * on a page with and without the update controls, below the version; one row,
 * the usage totals' switch, whose line ends with the privacy policy in a new
 * tab; the switch saves { on } and follows the answer; an environment variable
 * that turns usage totals off locks the switch and names itself; a failed read
 * never breaks the panel.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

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

function render(updates: boolean) {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(
      <AboutBlock
        version="0.28.46"
        updates={updates}
        details={null}
        switches={{ update_check: { on: true, env: null }, auto_update: { on: false, env: null } }}
        checking={false}
        error={null}
        onCheckNow={() => {}}
        onToggle={() => {}}
        where={{ data: '/tmp/x', mcpUrl: 'http://127.0.0.1:1/mcp', mcpCommand: 'x' }}
      />,
    );
  });
  return host;
}

/** The Inbox's answers to GET and POST /api/inbox/usage; every request is recorded. */
function stubUsage(state: { on: boolean; off: string | null }) {
  const calls: { method: string; url: string; body: string | null }[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    calls.push({ method: init.method ?? 'GET', url: String(url), body: (init.body as string) ?? null });
    if (String(url).endsWith('/api/inbox/usage') && init.method === 'POST') {
      state.on = JSON.parse(String(init.body)).on;
      state.off = state.on ? null : 'setting';
    }
    return new Response(JSON.stringify({ on: state.on, off: state.off }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { calls, restore: () => (globalThis.fetch = real) };
}

const settle = async () => {
  for (let i = 0; i < 5; i++) await act(async () => await new Promise((r) => setTimeout(r, 0)));
};

for (const [page, updates] of [
  ["the computer's own page", true],
  ["a page that offers no updates", false],
] as const) {
  test.skipIf(!hasDom)(`${page}: Privacy below the version, one row: the usage totals' switch, its line ending with the policy in a new tab`, async () => {
    const stub = stubUsage({ on: true, off: null });
    try {
      const el = render(updates);
      await settle();
      const groups = [...el.querySelectorAll('section.ib-sgroup')];
      const privacy = el.querySelector<HTMLElement>('[data-settings-privacy]')!;
      expect(privacy).not.toBeNull();
      // After the version (and updates), before "Where things are".
      expect(groups.indexOf(privacy)).toBe(1);
      expect(privacy.querySelector('h2')?.textContent).toBe('Privacy');
      expect(privacy.querySelectorAll('.ib-prow').length).toBe(1);
      expect(privacy.querySelectorAll('p, pre').length).toBe(0);
      const links = [...privacy.querySelectorAll<HTMLAnchorElement>('a')];
      expect(links.length).toBe(1);
      expect(links[0]!.closest('.ib-desc')).not.toBeNull();
      expect(links[0]!.getAttribute('href')).toBe('https://plannotator.ai/privacy');
      expect(links[0]!.target).toBe('_blank');
      expect(links[0]!.rel).toContain('noreferrer');
      // One switch: usage totals (the ping has none), and no other button.
      expect(privacy.querySelectorAll('button').length).toBe(1);
      const switches = [...privacy.querySelectorAll<HTMLButtonElement>('[role="switch"]')];
      expect(switches.length).toBe(1);
      expect(switches[0]!.getAttribute('aria-checked')).toBe('true');
      // Opening About reads only the switch.
      expect(stub.calls.map((c) => c.url)).toEqual(['/api/inbox/usage']);
    } finally {
      stub.restore();
    }
  });
}

test.skipIf(!hasDom)('the switch saves { on } and follows the answer', async () => {
  const stub = stubUsage({ on: true, off: null });
  try {
    const el = render(true);
    await settle();
    const sw = el.querySelector<HTMLButtonElement>('[data-settings-privacy] [role="switch"]')!;
    await act(async () => sw.click());
    await settle();
    const post = stub.calls.find((c) => c.method === 'POST')!;
    expect(post.url).toBe('/api/inbox/usage');
    expect(JSON.parse(post.body!).on).toBe(false);
    expect(sw.getAttribute('aria-checked')).toBe('false');
    expect(sw.disabled).toBe(false);
  } finally {
    stub.restore();
  }
});

test.skipIf(!hasDom)('an environment variable that turns usage totals off: the switch is off and cannot be changed, and its line names the variable and keeps the policy', async () => {
  const stub = stubUsage({ on: true, off: 'DO_NOT_TRACK' });
  try {
    const el = render(true);
    await settle();
    const sw = el.querySelector<HTMLButtonElement>('[data-settings-privacy] [role="switch"]')!;
    expect(sw.getAttribute('aria-checked')).toBe('false');
    expect(sw.disabled).toBe(true);
    const line = el.querySelector<HTMLElement>('[data-settings-privacy] .ib-desc')!;
    expect(line.textContent).toContain('DO_NOT_TRACK');
    expect(line.querySelector('a')?.getAttribute('href')).toBe('https://plannotator.ai/privacy');
  } finally {
    stub.restore();
  }
});

test.skipIf(!hasDom)('a failed read never breaks Settings: the switch shows on, nothing throws', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = (async () => {
    throw new TypeError('offline');
  }) as unknown as typeof fetch;
  try {
    const el = render(true);
    await settle();
    expect(el.querySelector('[data-settings-privacy] [role="switch"]')?.getAttribute('aria-checked')).toBe('true');
  } finally {
    globalThis.fetch = real;
  }
});
