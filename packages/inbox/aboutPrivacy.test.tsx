/**
 * Settings → About's Privacy part (the daily ping, packages/shared/daily-ping.ts,
 * and the usage totals, packages/shared/usage-report.ts): on a page with and
 * without the update controls, below the version; DO_NOT_TRACK and NO_ANON_PING
 * as code; the privacy policy in a new tab; the usage totals' one switch and
 * "See what's sent" showing exactly what the Inbox answered; a failed read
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

const REPORT = { v: 1, day: '2026-11-30', inbox: { caps: { board: 1 }, sessions: '2-5' } };
const SENT = { v: 1, day: '2026-11-29', plan: { comment: '1', copy: '0' } };

/** The Inbox's answers to GET and POST /api/inbox/usage; every request is recorded. */
function stubUsage(state: { on: boolean; off: string | null; next?: unknown[]; last?: unknown[] }) {
  const calls: { method: string; url: string; body: string | null }[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    calls.push({ method: init.method ?? 'GET', url: String(url), body: (init.body as string) ?? null });
    if (String(url).endsWith('/api/inbox/usage') && init.method === 'POST') {
      state.on = JSON.parse(String(init.body)).on;
      state.off = state.on ? null : 'setting';
    }
    // Only "See what's sent" (?show=1) gets the reports; the plain read and the switch answer { on, off }. A waiting
    // report comes back even when off (as an older Inbox answered): the window must not list it under its off line.
    const answer = String(url).endsWith('show=1')
      ? { next: [{ day: REPORT.day, report: REPORT }], last: [{ day: SENT.day, report: SENT }], ...state }
      : { on: state.on, off: state.off };
    return new Response(JSON.stringify(answer), { status: 200, headers: { 'content-type': 'application/json' } });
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
  test.skipIf(!hasDom)(`${page}: Privacy below the version, both variables as code, the policy in a new tab, one switch (usage totals)`, async () => {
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
      expect([...privacy.querySelectorAll('p code')].map((c) => c.textContent)).toEqual(['DO_NOT_TRACK=1', 'NO_ANON_PING=1']);
      const link = privacy.querySelector<HTMLAnchorElement>('a')!;
      expect(link.getAttribute('href')).toBe('https://plannotator.ai/privacy');
      expect(link.target).toBe('_blank');
      expect(link.rel).toContain('noreferrer');
      // One switch: usage totals (the ping has none).
      const switches = [...privacy.querySelectorAll<HTMLButtonElement>('[role="switch"]')];
      expect(switches.length).toBe(1);
      expect(switches[0]!.getAttribute('aria-checked')).toBe('true');
    } finally {
      stub.restore();
    }
  });
}

test.skipIf(!hasDom)("See what's sent shows the waiting and the last-sent reports as the Inbox answered them, each under its own heading; the switch saves { on } and follows the answer", async () => {
  const stub = stubUsage({ on: true, off: null });
  try {
    const el = render(true);
    await settle();
    const privacy = el.querySelector<HTMLElement>('[data-settings-privacy]')!;
    const see = [...privacy.querySelectorAll('button')].find((b) => b.getAttribute('aria-expanded') !== null)!;
    await act(async () => see.click());
    await settle();
    const view = privacy.querySelector<HTMLElement>('[data-usage-report]')!;
    expect(JSON.parse(view.querySelector('pre[data-usage-kind="next"]')!.textContent!)).toEqual(REPORT);
    expect(JSON.parse(view.querySelector('pre[data-usage-kind="last"]')!.textContent!)).toEqual(SENT);
    // Each block sits under the heading that says which it is.
    const order = [...view.children].map((c) => (c.tagName === 'PRE' ? (c as HTMLElement).dataset.usageKind : c.textContent));
    expect(order).toEqual([expect.stringMatching(/^Waiting/), 'next', expect.stringMatching(/^Last sent/), 'last']);
    const sw = privacy.querySelector<HTMLButtonElement>('[role="switch"]')!;
    await act(async () => sw.click());
    await settle();
    const post = stub.calls.find((c) => c.method === 'POST')!;
    expect(post.url).toBe('/api/inbox/usage');
    expect(JSON.parse(post.body!).on).toBe(false);
    expect(sw.getAttribute('aria-checked')).toBe('false');
    // Off: the open view follows, with nothing waiting, only the last sent.
    const offOrder = [...view.children].map((c) => (c.tagName === 'PRE' ? (c as HTMLElement).dataset.usageKind : c.textContent));
    expect(offOrder).toEqual(['Usage totals are off, so nothing is sent.', expect.stringMatching(/^Last sent/), 'last']);
  } finally {
    stub.restore();
  }
});

test.skipIf(!hasDom)("opening About asks only for the switch; the reports are asked for when See what's sent is pressed", async () => {
  const stub = stubUsage({ on: true, off: null });
  try {
    const el = render(true);
    await settle();
    expect(stub.calls.map((c) => c.url)).toEqual(['/api/inbox/usage']);
    const privacy = el.querySelector<HTMLElement>('[data-settings-privacy]')!;
    await act(async () => [...privacy.querySelectorAll('button')].find((b) => b.getAttribute('aria-expanded') !== null)!.click());
    await settle();
    expect(stub.calls.map((c) => c.url)).toEqual(['/api/inbox/usage', '/api/inbox/usage?show=1']);
  } finally {
    stub.restore();
  }
});

test.skipIf(!hasDom)("off: See what's sent lists nothing waiting under its off line, only the last sent", async () => {
  const stub = stubUsage({ on: false, off: 'setting' });
  try {
    const el = render(true);
    await settle();
    const privacy = el.querySelector<HTMLElement>('[data-settings-privacy]')!;
    await act(async () => [...privacy.querySelectorAll('button')].find((b) => b.getAttribute('aria-expanded') !== null)!.click());
    await settle();
    const view = privacy.querySelector<HTMLElement>('[data-usage-report]')!;
    const order = [...view.children].map((c) => (c.tagName === 'PRE' ? (c as HTMLElement).dataset.usageKind : c.textContent));
    expect(order).toEqual(['Usage totals are off, so nothing is sent.', expect.stringMatching(/^Last sent/), 'last']);
    expect(view.querySelector('pre[data-usage-kind="next"]')).toBeNull();
  } finally {
    stub.restore();
  }
});

test.skipIf(!hasDom)('an environment variable that turns usage totals off: the switch is off and cannot be changed', async () => {
  const stub = stubUsage({ on: true, off: 'DO_NOT_TRACK' });
  try {
    const el = render(true);
    await settle();
    const sw = el.querySelector<HTMLButtonElement>('[data-settings-privacy] [role="switch"]')!;
    expect(sw.getAttribute('aria-checked')).toBe('false');
    expect(sw.disabled).toBe(true);
  } finally {
    stub.restore();
  }
});

test.skipIf(!hasDom)("nothing waiting and nothing sent: See what's sent says so, with no empty block", async () => {
  const stub = stubUsage({ on: true, off: null, next: [], last: [] });
  try {
    const el = render(true);
    await settle();
    const privacy = el.querySelector<HTMLElement>('[data-settings-privacy]')!;
    await act(async () => [...privacy.querySelectorAll('button')].find((b) => b.getAttribute('aria-expanded') !== null)!.click());
    await settle();
    const view = privacy.querySelector<HTMLElement>('[data-usage-report]')!;
    expect(view.querySelectorAll('pre').length).toBe(0);
    expect(view.children.length).toBe(1);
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
