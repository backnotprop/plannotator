/**
 * Add account and Remove on the Accounts page (experimental.accounts; components/AccountAdd.tsx, AccountsPage.tsx),
 * against a stand-in Inbox: no real Claude Code or Codex, no real Inbox.
 */
import { afterEach, expect, test } from 'bun:test';
import { act, useEffect, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const hasDom = typeof document !== 'undefined';
const { AccountsPage } = (hasDom ? await import('./components/AccountsPage') : {}) as typeof import('./components/AccountsPage');
const { AccountsRow } = (hasDom ? await import('./components/AccountsPage') : {}) as typeof import('./components/AccountsPage');
const { AccountsSwitchRow } = (hasDom ? await import('./components/AccountsSwitchRow') : {}) as typeof import('./components/AccountsSwitchRow');
const { AccountsProvider } = (hasDom ? await import('./useAccounts') : {}) as typeof import('./useAccounts');
const { OverviewProvider, useOverview } = (hasDom ? await import('./useOverview') : {}) as typeof import('./useOverview');
const { forgetUsageReads } = (hasDom ? await import('./usageReads') : {}) as typeof import('./usageReads');
const { useSettingsSaves } = (hasDom ? await import('./data/actions/settings') : {}) as typeof import('./data/actions/settings');
const { SidebarProvider } = (hasDom ? await import('./shell/sidebar') : {}) as typeof import('./shell/sidebar');

const realFetch = globalThis.fetch;
let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = realFetch;
  if (hasDom) forgetUsageReads();
});

const usage = (pct: number) => ({ fiveHour: { pct, resetsAt: null, countdown: null, clock: null }, sevenDay: { pct, resetsAt: null, countdown: null, clock: null }, scoped: [] });
const account = (number: number, alias: string, id?: string) => ({ number, alias, email: null, organizationName: null, isOrganization: false, active: number === 1, usageStatus: null, usageError: null, usageRetryAt: null, usage: usage(10 * number), usageAgeSeconds: 0, plan: 'max', ...(id ? { id } : {}) });

const codexRow = (number: number, name: string, id?: string) => ({ number, name, ...(id ? { id } : {}), account: { state: 'signed_in', kind: 'chatgpt', plan: 'ChatGPT Plus', limits: [{ used_percent: 12, window_mins: 300, resets_at: null }] } });

/** A stand-in Inbox: the accounts read, and Add and Remove's routes as packages/server/inbox-claude-accounts.ts answers them. */
function inbox(options: { signIn?: Record<string, unknown>; remove?: string; held?: Promise<void>; code?: boolean; codex?: ReturnType<typeof codexRow>[] } = {}) {
  const asked: string[] = [];
  const world = { accounts: [account(1, 'Main'), account(2, 'work', 'acc-work')], codex: options.codex ?? ([] as ReturnType<typeof codexRow>[]), finish: false, status: null as Record<string, unknown> | null, codeOk: true };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? 'GET';
    if (path.startsWith('/api/inbox/accounts')) asked.push(`${method} ${path}${init?.body && method !== 'DELETE' ? ` ${String(init.body)}` : ''}`);
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (path === '/api/inbox/accounts/codex' && method === 'GET') return json({ state: 'accounts', accounts: world.codex });
    if (path === '/api/inbox/accounts/codex' && method === 'POST') return json({ id: 'cdx-new', state: 'signing_in', url: 'https://auth.openai.com/codex/device', code: false, userCode: 'ABCD-12345' });
    if (path === '/api/inbox/accounts/codex/cdx-new') {
      if (!world.finish) return json({ state: 'signing_in', url: 'https://auth.openai.com/codex/device', code: false, userCode: 'ABCD-12345' });
      if (options.signIn) return json(options.signIn);
      world.codex = [...world.codex, codexRow(2, 'spare', 'cdx-new')];
      return json({ state: 'done' });
    }
    if (path === '/api/inbox/accounts/codex/cdx-old' && method === 'DELETE') {
      world.codex = world.codex.filter((row) => row.id !== 'cdx-old');
      return json({ state: 'removed' });
    }
    if (path.startsWith('/api/inbox/accounts/claude/acc-new')) {
      if (method === 'DELETE') return json({ state: 'removed' });
      if (path.endsWith('/code')) return json({ ok: world.codeOk });
      if (world.status) return json(world.status);
      if (!world.finish) return json({ state: 'signing_in', url: 'https://claude.ai/oauth/authorize', ...(options.code === undefined ? {} : { code: options.code }) });
      if (options.signIn) return json(options.signIn);
      world.accounts = [...world.accounts, account(3, 'side', 'acc-side')];
      return json({ state: 'done' });
    }
    if (path === '/api/inbox/accounts/claude' && method === 'POST') return json({ id: 'acc-new', state: 'signing_in', url: 'https://claude.ai/oauth/authorize', ...(options.code === undefined ? {} : { code: options.code }) });
    if (path === '/api/inbox/accounts/claude/acc-work' && method === 'DELETE') {
      if (options.remove === 'failed') return json({ state: 'failed' });
      world.accounts = world.accounts.filter((a) => a.id !== 'acc-work').map((a, i) => ({ ...a, number: i + 1 }));
      return json({ state: 'removed' });
    }
    if (path.startsWith('/api/inbox/accounts')) {
      await options.held;
      return json({ state: 'accounts', accounts: world.accounts });
    }
    if (path.startsWith('/api/inbox/machines')) return json({ machines: [] });
    if (path.startsWith('/api/inbox/opencode/usage')) return json({ usage: { state: 'missing' } });
    return json({});
  }) as typeof fetch;
  return { asked, world };
}

async function until(check: () => boolean, what: string, ms = 6000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await act(() => new Promise<void>((r) => setTimeout(r, 25)));
  }
}

async function page(adding: boolean, rows = true) {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(
      <SidebarProvider>
        <AccountsProvider>
          <OverviewProvider>
            <AccountsPage phone={false} adding={adding} />
          </OverviewProvider>
        </AccountsProvider>
      </SidebarProvider>,
    );
  });
  if (rows) await until(() => host!.querySelector('[data-ov-row="claude-code:self:2"]') !== null, 'the rows');
  return host;
}

const rowKeys = (el: HTMLElement) => [...el.querySelectorAll('[data-ov-tool="claude-code"] [data-ov-row]')].map((row) => row.getAttribute('data-ov-row'));
const type = (input: HTMLInputElement, value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
const click = (el: Element | null) => act(() => (el as HTMLElement).click());
const button = (el: HTMLElement, words: string) => [...el.querySelectorAll('button')].find((b) => b.textContent === words) ?? null;

test.skipIf(!hasDom)('with the switch off there is no Add account, no Remove and no Account settings (that page would list no account); on, all', async () => {
  inbox();
  const el = await page(false);
  expect(el.querySelector('[data-ov-add-open]')).toBeNull();
  expect(el.querySelector('.ib-ov-rm')).toBeNull();
  expect(el.querySelector('[data-ov-settings-link]')).toBeNull();
  act(() => root!.unmount());
  host!.remove();
  inbox();
  const on = await page(true);
  expect(on.querySelector('[data-ov-add-open]')).not.toBeNull();
  expect(on.querySelector('[data-ov-settings-link]')!.getAttribute('href')).toBe('#settings/accounts');
}, 20_000);

test.skipIf(!hasDom)('Add account: the name goes to the sign-in, the row follows it, and once done the accounts are read again with the new one in them', async () => {
  const { asked, world } = inbox();
  const el = await page(true);
  await click(el.querySelector('[data-ov-add-open]'));
  await type(el.querySelector('[aria-label="Account name"]') as HTMLInputElement, 'side');
  await click(button(el, 'Sign in with Claude'));
  await until(() => el.querySelector('[data-ov-add="signing"]') !== null, 'the sign-in row');
  expect(asked).toContain('POST /api/inbox/accounts/claude {"name":"side"}');
  expect(el.querySelector('[data-ov-copy-link]')).not.toBeNull();
  world.finish = true;
  await until(() => rowKeys(el).includes('claude-code:self:3'), 'the new row');
  expect(el.querySelector('[data-ov-add]')).toBeNull();
  expect(asked.some((call) => call.startsWith('GET /api/inbox/accounts?fresh=1'))).toBe(true);
}, 20_000);

test.skipIf(!hasDom)('Cancel while signing in stops that sign-in', async () => {
  const { asked } = inbox();
  const el = await page(true);
  await click(el.querySelector('[data-ov-add-open]'));
  await type(el.querySelector('[aria-label="Account name"]') as HTMLInputElement, 'side');
  await click(button(el, 'Sign in with Claude'));
  await until(() => el.querySelector('[data-ov-add="signing"]') !== null, 'the sign-in row');
  await click(button(el.querySelector('[data-ov-add="signing"]')!, 'Cancel'));
  await until(() => asked.includes('DELETE /api/inbox/accounts/claude/acc-new'), 'the cancel');
  expect(el.querySelector('[data-ov-add]')).toBeNull();
}, 20_000);

test.skipIf(!hasDom)('the same account again adds nothing and names the row it already is', async () => {
  const { world } = inbox({ signIn: { state: 'duplicate', sameAs: 2 } });
  const el = await page(true);
  await click(el.querySelector('[data-ov-add-open]'));
  await type(el.querySelector('[aria-label="Account name"]') as HTMLInputElement, 'again');
  await click(button(el, 'Sign in with Claude'));
  world.finish = true;
  await until(() => el.querySelector('[data-ov-add="duplicate"]') !== null, 'the duplicate line');
  expect(el.querySelector('[data-ov-add="duplicate"]')!.textContent).toContain('That sign-in was work, already on the list. Nothing was added.');
  expect(rowKeys(el).sort()).toEqual(['claude-code:self:1', 'claude-code:self:2']);
}, 20_000);

test.skipIf(!hasDom)('Remove: only an added account has it; it removes that folder and reads again, and a failed sign-out keeps the row and says so', async () => {
  const { asked } = inbox();
  const el = await page(true);
  expect(el.querySelector('[data-ov-row="claude-code:self:1"] .ib-ov-rm')).toBeNull();
  await click(el.querySelector('[data-ov-row="claude-code:self:2"] [aria-expanded="false"]'));
  await click(el.querySelector('[aria-label="Remove work"]'));
  await until(() => !rowKeys(el).includes('claude-code:self:2'), 'the row to go');
  expect(asked).toContain('DELETE /api/inbox/accounts/claude/acc-work');

  act(() => root!.unmount());
  host!.remove();
  inbox({ remove: 'failed' });
  const again = await page(true);
  await click(again.querySelector('[data-ov-row="claude-code:self:2"] [aria-expanded="false"]'));
  await click(again.querySelector('[aria-label="Remove work"]'));
  await until(() => again.querySelector('[data-ov-remove="failed"]') !== null, 'the failure');
  expect(again.querySelector('[data-ov-remove="failed"]')!.textContent).toContain('Couldn’t sign out; kept.');
  expect(rowKeys(again)).toContain('claude-code:self:2');
}, 20_000);

test.skipIf(!hasDom)('removing an account in the middle leaves the one that moves up into its number with a working Remove, closed', async () => {
  const { world } = inbox();
  world.accounts.push(account(3, 'side', 'acc-side'));
  const el = await page(true);
  await click(el.querySelector('[data-ov-row="claude-code:self:2"] [aria-expanded="false"]'));
  await click(el.querySelector('[aria-label="Remove work"]'));
  await until(() => el.querySelector('[aria-label="Remove work"]') === null && rowKeys(el).length === 2, 'the row to go');
  const moved = el.querySelector('[data-ov-row="claude-code:self:2"]')!;
  expect(moved.querySelector('[aria-expanded="true"]')).toBeNull();
  await click(moved.querySelector('[aria-expanded="false"]'));
  const remove = el.querySelector<HTMLButtonElement>('[aria-label="Remove side"]')!;
  expect([remove.disabled, remove.textContent]).toEqual([false, 'Remove']);
}, 20_000);

test.skipIf(!hasDom)('a name typed before the first read lands is still there once Claude Code\'s rows arrive', async () => {
  let land = () => {};
  inbox({ held: new Promise<void>((go) => (land = go)) });
  const el = await page(true, false);
  await click(el.querySelector('[data-ov-add-open]'));
  await type(el.querySelector('[aria-label="Account name"]') as HTMLInputElement, 'side');
  land();
  await until(() => el.querySelector('[data-ov-row="claude-code:self:2"]') !== null, 'the rows');
  expect((el.querySelector('[aria-label="Account name"]') as HTMLInputElement).value).toBe('side');
}, 20_000);

test.skipIf(!hasDom)('a link that hands the sign-in back by itself has no code box, only the link and the private-window tip; one whose page shows a code has the box', async () => {
  for (const code of [false, true]) {
    inbox({ code });
    const el = await page(true);
    await click(el.querySelector('[data-ov-add-open]'));
    await type(el.querySelector('[aria-label="Account name"]') as HTMLInputElement, 'side');
    await click(button(el, 'Sign in with Claude'));
    await until(() => el.querySelector('[data-ov-add="signing"]') !== null, 'the sign-in row');
    const row = el.querySelector('[data-ov-add="signing"]')!;
    expect(row.querySelector('[data-ov-copy-link]')).not.toBeNull();
    expect(row.textContent).toContain('Open it in a private window to sign in with a different account.');
    expect(row.querySelector('[aria-label="Code from the sign-in page"]') !== null).toBe(code);
    await click(button(row as HTMLElement, 'Cancel'));
    act(() => root!.unmount());
    host!.remove();
  }
}, 20_000);

async function signingIn(name = 'side') {
  const stand = inbox();
  const el = await page(true);
  await click(el.querySelector('[data-ov-add-open]'));
  await type(el.querySelector('[aria-label="Account name"]') as HTMLInputElement, name);
  await click(button(el, 'Sign in with Claude'));
  await until(() => el.querySelector('[data-ov-add="signing"]') !== null, 'the sign-in row');
  return { ...stand, el, row: () => el.querySelector('[data-ov-add="signing"]') as HTMLElement | null };
}

test.skipIf(!hasDom)('leave the page mid-sign-in and come back: the row is still there, and it ends as the sign-in does', async () => {
  const { world } = await signingIn('side');
  act(() => root!.unmount());
  host!.remove();
  world.finish = true;
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(
      <SidebarProvider>
        <AccountsProvider>
          <OverviewProvider>
            <AccountsPage phone={false} adding />
          </OverviewProvider>
        </AccountsProvider>
      </SidebarProvider>,
    );
  });
  await until(() => host!.querySelector('[data-ov-row="claude-code:self:3"]') !== null, 'the new row, without opening Add again');
  expect(host!.querySelector('[data-ov-add]')).toBeNull();
}, 20_000);

test.skipIf(!hasDom)('a machine that stops answering mid-sign-in is waited for, not given up on', async () => {
  const { world, row } = await signingIn();
  world.status = { state: 'offline' };
  await until(() => row()?.querySelector('[data-ov-quiet]') != null, 'the still-waiting line');
  expect(row()).not.toBeNull();
  world.status = null;
  await until(() => row()?.querySelector('[data-ov-quiet]') == null, 'the line to go once it answers');
  await click(button(row()!, 'Cancel'));
}, 20_000);

test.skipIf(!hasDom)('a refused code says so and keeps the box; a taken one shows that it is being checked', async () => {
  const { world, row } = await signingIn();
  world.codeOk = false;
  await type(row()!.querySelector('[aria-label="Code from the sign-in page"]') as HTMLInputElement, 'nope');
  await click(button(row()!, 'Send code'));
  await until(() => row()?.querySelector('[data-ov-code-failed]') != null, 'the refusal');
  expect(row()!.querySelector('[data-ov-code-failed]')!.textContent).toBe('That code didn’t go through. Copy it again from the sign-in page.');
  world.codeOk = true;
  await type(row()!.querySelector('[aria-label="Code from the sign-in page"]') as HTMLInputElement, 'the-code');
  await click(button(row()!, 'Send code'));
  await until(() => row()?.textContent?.includes('Checking the code…') === true, 'the checking line');
  expect(row()!.querySelector('[aria-label="Code from the sign-in page"]')).toBeNull();
  await click(button(row()!, 'Cancel'));
}, 20_000);

const codexRows = (el: HTMLElement) => [...el.querySelectorAll('[data-ov-tool="codex"] [data-ov-row]')].map((row) => row.getAttribute('data-ov-row'));

test.skipIf(!hasDom)('a Codex account: picked in the same row, which moves to the Codex group; the page shows the code to type there, then the account with Remove', async () => {
  const { asked, world } = inbox({ codex: [codexRow(1, 'Main')] });
  const el = await page(true);
  await until(() => codexRows(el).length === 1, 'Codex');
  click(el.querySelector('[data-ov-add-open]'));
  type(el.querySelector('input[aria-label="Account name"]')!, 'spare');
  const agent = el.querySelector<HTMLSelectElement>('select[aria-label="Agent"]')!;
  act(() => {
    agent.value = 'codex';
    agent.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(el.querySelector('[data-ov-add="name"]')).not.toBeNull();
  expect(el.querySelector<HTMLInputElement>('input[aria-label="Account name"]')!.value).toBe('spare');
  click(button(el, 'Sign in with ChatGPT'));
  await until(() => el.querySelector('[data-ov-user-code] code')?.textContent === 'ABCD-12345', 'the code to type');
  expect(el.querySelector('input[aria-label="Code from the sign-in page"]')).toBeNull();
  world.finish = true;
  await until(() => codexRows(el).length === 2, 'the added account');
  expect(codexRows(el)).toEqual(['codex:self:main', 'codex:self:2']);
  expect(el.querySelector('[data-ov-add]')).toBeNull();
  expect([...el.querySelectorAll('[data-ov-tool="codex"] .ib-ov-rm')].map((b) => b.getAttribute('aria-label'))).toEqual(['Remove spare']);
  expect(asked.filter((line) => line.includes('/claude'))).toEqual([]);
});

test.skipIf(!hasDom)("Codex's Remove goes to Codex's route, the same account again names its Codex row, and without Codex here there is nothing to pick", async () => {
  const { asked, world } = inbox({ codex: [codexRow(1, 'Main'), codexRow(2, 'old', 'cdx-old')], signIn: { state: 'duplicate', sameAs: 1 } });
  const el = await page(true);
  await until(() => codexRows(el).length === 2, 'Codex');
  click(el.querySelector('[aria-label="Remove old"]'));
  await until(() => codexRows(el).length === 1, 'the account to go');
  expect(asked.filter((line) => line.startsWith('DELETE'))).toEqual(['DELETE /api/inbox/accounts/codex/cdx-old']);
  click(el.querySelector('[data-ov-add-open]'));
  const agent = el.querySelector<HTMLSelectElement>('select[aria-label="Agent"]')!;
  act(() => {
    agent.value = 'codex';
    agent.dispatchEvent(new Event('change', { bubbles: true }));
  });
  type(el.querySelector('input[aria-label="Account name"]')!, 'again');
  click(button(el, 'Sign in with ChatGPT'));
  world.finish = true;
  await until(() => el.querySelector('[data-ov-add="duplicate"]') !== null, 'the same account');
  expect(el.querySelector('[data-ov-add="duplicate"]')!.textContent).toContain('That sign-in was Main');
  click(button(el, 'Close'));
  act(() => root!.unmount());
  host!.remove();
  forgetUsageReads();
  inbox();
  const none = await page(true);
  click(none.querySelector('[data-ov-add-open]'));
  expect(none.querySelector('select[aria-label="Agent"]')).toBeNull();
});

test.skipIf(!hasDom)('turned on or off while a read is out: that read was answered for the switch as it was, so it is asked again', async () => {
  let on = false;
  let held: (() => void)[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (!String(input).startsWith('/api/inbox/accounts') || /\/(codex|antigravity)$/.test(String(input))) return json({ machines: [], account: { state: 'missing' }, usage: { state: 'missing' } });
    const answer = on ? { state: 'accounts', accounts: [{ ...account(1, 'Main'), usage: usage(95) }] } : { state: 'off' };
    await new Promise<void>((go) => held.push(go));
    return json(answer);
  }) as typeof fetch;
  /** Asks for the first read at once, as opening the Usage page does. */
  const Opened = () => {
    const { readIfNone } = useOverview();
    useEffect(() => readIfNone(), [readIfNone]);
    return null;
  };
  const draw = () =>
    root!.render(
      <AccountsProvider>
        <OverviewProvider>
          <AccountsSwitchRow experimental={{ accounts: { on, env: null } }} onToggleExperimental={() => {}} />
          <AccountsRow on={false} onOpen={() => {}} />
          <Opened />
        </OverviewProvider>
      </AccountsProvider>,
    );
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const letGo = () => {
    for (const go of held.splice(0)) go();
  };
  act(draw);
  await until(() => held.length === 1, 'the first read');
  const figure = () => host!.querySelector('[data-accounts-figure]')?.textContent;
  // On while the first read, answered as off, is still out; then off while the next one, answered as on, is.
  for (const [next, shown] of [[true, undefined], [false, '95% used']] as const) {
    on = next;
    act(draw);
    letGo();
    await until(() => held.length === 1, 'the read the switch asked for');
    expect(figure()).toBe(shown);
  }
  letGo();
  await until(() => figure() === undefined, 'the figure to go');
}, 20_000);

test.skipIf(!hasDom)('turned on or off and read before the save reached the Inbox: read again once it has', async () => {
  let on = false;
  let reads = 0;
  let save: (() => void) | null = null;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (init?.method === 'POST') {
      const next = (JSON.parse(String(init.body)) as { experimental: { accounts: boolean } }).experimental.accounts;
      await new Promise<void>((go) => (save = go));
      on = next;
      return json({ experimental: { accounts: { on, env: null } } });
    }
    if (!String(input).startsWith('/api/inbox/accounts') || /\/(codex|antigravity)$/.test(String(input))) return json({ machines: [], account: { state: 'missing' }, usage: { state: 'missing' } });
    reads += 1;
    return json(on ? { state: 'accounts', accounts: [{ ...account(1, 'Main'), usage: usage(95) }] } : { state: 'off' });
  }) as typeof fetch;
  const Page = () => {
    const [settings, setSettings] = useState({ experimental: { accounts: { on: false, env: null } } } as never as import('./api').SettingsModel | null);
    const nothing = async () => {};
    const { toggleExperimental } = useSettingsSaves({ setSettings, setError: () => {}, refresh: nothing, adoptStore: () => {}, readStore: () => {}, refreshList: nothing });
    return (
      <AccountsProvider>
        <OverviewProvider>
          <AccountsSwitchRow experimental={settings!.experimental!} onToggleExperimental={(next, feature) => void toggleExperimental(next, feature)} />
          <AccountsRow on={false} onOpen={() => {}} />
        </OverviewProvider>
      </AccountsProvider>
    );
  };
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<Page />));
  const figure = () => host!.querySelector('[data-accounts-figure]')?.textContent;
  for (const shown of ['95% used', undefined]) {
    const before = reads;
    await click(host.querySelector<HTMLElement>('[role="switch"]')!);
    await until(() => reads > before && save !== null, 'the read the switch asked for');
    await act(async () => void (await new Promise((done) => setTimeout(done, 50))));
    save!();
    save = null;
    await until(() => figure() === shown, shown ? 'the figure to come' : 'the figure to go');
  }
  // Nothing goes on asking once the two agree.
  const settled = reads;
  await act(async () => void (await new Promise((done) => setTimeout(done, 100))));
  expect(reads).toBe(settled);
}, 20_000);

test.skipIf(!hasDom)('Usage shows the owner’s full wait count even when the sidebar has no rows, and preserves the receipt after reordering', async () => {
  const { asked } = inbox();
  const { setCodexAccount } = await import('./usageReads');
  const account = { state: 'signed_in' as const, kind: 'chatgpt' as const, plan: 'Plus', limits: [{ window_mins: 300, used_percent: 100, resets_at: null }], resets: { available: 2, use_by: null }, waiting_agents: 13 };
  const before = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith('/codex-reset')) {
      asked.push(String(input));
      return Response.json({ outcome:'reset', account: { ...account, waiting_agents: 0, limits:[{ ...account.limits[0], used_percent: 0 }], resets: {available: 1, use_by:null} } });
    }
    if (String(input) === '/api/inbox/accounts/codex') return Response.json({ state: 'accounts', accounts: [{ number: 1, name: 'Main', account }] });
    return before(input,init);
  }) as typeof fetch;
  try {
    const el = await page(true);
    const button = el.querySelector<HTMLButtonElement>('[data-limit-reset-use]')!;
    expect(button.textContent).toContain('13 agents');
    await click(button);
    await until(() => el.querySelector('[data-limit-reset-said]') !== null, 'reset receipt');
    expect(el.querySelector('[data-limit-reset-use]')).toBeNull();
    expect(asked.filter(url => url.endsWith('/codex-reset'))).toHaveLength(1);
    expect(el.querySelector('[data-ov-row="codex:self:main"]')?.textContent).toContain('0% used');
  } finally {
    act(() => setCodexAccount(null, {state:'missing'}));
  }
});

test.skipIf(!hasDom)('usage setup copies only a command, can be put aside, and leaves a real reading alone when Claude is enabled', async () => {
  const { forgetUsageReads } = await import('./usageReads');
  const { foldUsageSetup } = await import('./useUsageSetup');
  const savedClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  const copies: string[] = [];
  const writes: string[] = [];
  let presses = 0;
  let on = false;
  const writers = ['claude-code', 'codex'].map(host => ({ author: { kind: 'agent', host } })) as import('@plannotator/core/inbox-types').InboxListRow[];
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => void copies.push(text) } });
  globalThis.fetch = (async (input, init) => {
    const path = String(input);
    if (init?.method && init.method !== 'GET') writes.push(path);
    if (path.startsWith('/api/inbox/machines')) return Response.json({ machines: [] });
    if (path === '/api/inbox/accounts/codex') return Response.json({ state: 'accounts', accounts: [{ number: 1, name: 'Main', account: { state: 'signed_out' } }] });
    if (path.includes('/antigravity') || path.includes('/opencode')) return Response.json({ usage: { state: 'missing' } });
    if (path.startsWith('/api/inbox/accounts')) return Response.json(on ? { state: 'accounts', accounts: [account(1, 'Main')] } : { state: 'off' });
    return Response.json({});
  }) as typeof fetch;
  function Setup() {
    const [adding, add] = useState(false);
    const enable = async () => {
      presses++;
      on = true;
      add(true);
    };
    return (
      <>
        <AccountsRow on threads={writers} onOpen={() => {}} canEnable={!adding} />
        <AccountsPage phone={false} threads={writers} adding={adding} enable={adding ? undefined : enable} />
      </>
    );
  }
  try {
    forgetUsageReads();
    host = document.body.appendChild(document.createElement('div'));
    const el = host;
    act(() => {
      root = createRoot(el);
      root.render(<SidebarProvider><AccountsProvider><OverviewProvider><Setup /></OverviewProvider></AccountsProvider></SidebarProvider>);
    });
    await until(() => !!el.querySelector('.ib-uo-nav') && !!el.querySelector('.ib-uo-command'), 'setup on the page and in the sidebar');
    expect(el.querySelector('[data-ov-row]')).toBeNull();
    await act(async () => (el.querySelector('.ib-uo-command') as HTMLElement).click());
    expect(copies).toEqual(['codex login']);
    click(el.querySelector('.ib-uo-later'));
    expect(el.querySelector('.ib-uo-nav, .ib-uo-command')).toBeNull();
    click(el.querySelector('.ib-uo-reopen'));
    expect(presses).toBe(0);
    await act(async () => (el.querySelector('.ib-uo-enable') as HTMLElement).click());
    await until(() => !!el.querySelector('[data-ov-row="claude-code:self:1"]'), 'Claude usage after saving');
    expect(presses).toBe(1);
    expect(el.querySelector('.ib-uo-nav, .ib-uo-enable')).toBeNull();
    expect(el.querySelectorAll('[data-usage-step]')).toHaveLength(1);
    expect(writes).toEqual([]);
  } finally {
    act(() => {
      root?.unmount();
      root = null;
      foldUsageSetup(false);
      forgetUsageReads();
    });
    if (savedClipboard) Object.defineProperty(navigator, 'clipboard', savedClipboard);
    else Reflect.deleteProperty(navigator, 'clipboard');
  }
});
