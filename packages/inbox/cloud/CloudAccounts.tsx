/**
 * Settings → Cloud agents → "Start agents in the cloud" (Cloud agents plan, step 2; Paper "Proposal · Cloud agents on
 * boat and Conductor"): link the person's own boat or Conductor account with a key, kept in this computer's Keychain
 * (server inbox-cloud-accounts.ts). Linked boat says what the Inbox's own machines are doing and cost today. Read only:
 * nothing here starts an agent or a machine.
 */
import { useEffect, useId, useState, type FormEvent } from 'react';
import type { InboxCloudAccount, InboxCloudAccounts, InboxCloudProvider } from '@plannotator/core/inbox-cloud-accounts';
import { get, post } from '../api';
import { inboxUrl } from '../inboxUrl';
import { CloudAccountMark } from './accountMarks';
import { CloudRulesSection } from './CloudRules';

const NAME: Record<InboxCloudProvider, string> = { boat: 'boat', conductor: 'Conductor' };
const WHAT: Record<InboxCloudProvider, string> = {
  boat: "Use a key made with boat's ci preset: it can only make and delete its own machines.",
  conductor: 'A Conductor key can do anything your Conductor account can.',
};
const MAKE_KEY: Record<InboxCloudProvider, string> = {
  boat: 'https://docs.boat.dev/api-keys/scopes',
  conductor: 'https://app.conductor.build/home/api-keys',
};
const PLACEHOLDER: Record<InboxCloudProvider, string> = { boat: 'boat_…', conductor: 'Conductor key' };
const STORE: Record<string, string> = { keychain: "this computer's Keychain", 'secret-service': "this computer's keyring", dpapi: 'Windows, for your account', file: 'a file only you can read' };

const save = (provider: InboxCloudProvider, key: string | null) => post<InboxCloudAccounts>(inboxUrl(`/cloud-accounts/${provider}`), { key });
const errorWords = (cause: unknown) => (cause instanceof Error ? cause.message.replace(/^key: /, '') : 'Not linked. Try again.');

const dollars = (n: number) => `$${n.toFixed(2)}`;
const nowWords = (now: NonNullable<InboxCloudAccount['now']>) => `${now.working} working · ${now.asleep} asleep · ${dollars(now.dollars_today)} today`;

export function CloudAccountsSection() {
  const [model, setModel] = useState<InboxCloudAccounts | null>(null);
  useEffect(() => {
    let live = true;
    get<InboxCloudAccounts>(inboxUrl('/cloud-accounts')).then(
      (answer) => live && setModel(answer),
      () => live && setModel(null),
    );
    return () => {
      live = false;
    };
  }, []);
  if (!model?.accounts.length) return null;
  return (
    <>
      <section className="ib-sgroup ib-sgroup-first" data-settings-cloud-accounts="">
        <h2>Start agents in the cloud</h2>
        <p>Link your own boat or Conductor account. Agent sign-ins are made on their sites.</p>
        <div className="ib-agents ib-cl-card">
          {model.accounts.map((account) => (
            <AccountRow key={account.provider} account={account} onAccounts={setModel} />
          ))}
        </div>
      </section>
      {model.accounts.some((account) => account.linked) && <CloudRulesSection model={model} onModel={setModel} />}
    </>
  );
}

function AccountRow({ account, onAccounts }: { account: InboxCloudAccount; onAccounts: (next: InboxCloudAccounts) => void }) {
  const { provider } = account;
  const [replacing, setReplacing] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const run = async (key: string | null) => {
    setBusy(true);
    setError(null);
    try {
      onAccounts(await save(provider, key));
      setReplacing(false);
      setTyped('');
    } catch (cause) {
      setError(errorWords(cause));
    } finally {
      setBusy(false);
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (typed.trim() && !busy) void run(typed.trim());
  };
  const mark = (
    <span className="ib-mk ib-big ib-cla-mk" data-provider={provider}>
      <CloudAccountMark provider={provider} />
    </span>
  );
  const note = (error ?? account.problem) && (
    <span className="ib-cla-note" role={error ? 'alert' : undefined} data-cloud-account-note="">
      {error ?? account.problem}
    </span>
  );

  if (!account.linked || replacing) {
    return (
      <div className="ib-agent" data-cloud-account={provider} data-linked={account.linked ? '' : undefined}>
        <form className="ib-prow ib-vkeyrow" onSubmit={submit}>
          {mark}
          <span className="ib-txt">
            <label className="ib-l" htmlFor={id}>
              {NAME[provider]}
            </label>
            <span className="ib-desc">
              Paste a key once. It stays in {STORE.keychain}. {WHAT[provider]}{' '}
              <a className="ib-lnk" href={MAKE_KEY[provider]} target="_blank" rel="noreferrer noopener">
                Make a key on {NAME[provider]} ↗
              </a>
            </span>
            {note}
          </span>
          <span className="ib-ctl ib-vkeyctl">
            <input id={id} className="ib-vkey" type="password" autoComplete="new-password" data-1p-ignore="" spellCheck={false} placeholder={PLACEHOLDER[provider]} value={typed} onChange={(event) => setTyped(event.target.value)} />
            <button type="submit" className="ib-btn" disabled={busy || !typed.trim()}>
              {account.linked ? 'Save' : 'Link'}
            </button>
            {replacing && (
              <button type="button" className="ib-btn ib-ghost" onClick={() => (setReplacing(false), setTyped(''), setError(null))}>
                Cancel
              </button>
            )}
          </span>
        </form>
      </div>
    );
  }

  return (
    <div className="ib-agent" data-cloud-account={provider} data-linked="">
      <div className="ib-prow">
        {mark}
        <span className="ib-txt">
          <span className="ib-l">
            {NAME[provider]}
            {account.account && <span className="ib-cla-who">· {account.account}</span>}
          </span>
          <span className="ib-desc">
            Key ending in {account.last4}, kept in {STORE[account.store ?? ''] ?? STORE.keychain}.
            {account.now && <span className="ib-cla-now"> {nowWords(account.now)}</span>}
          </span>
          {note}
        </span>
        <span className="ib-ctl">
          <button type="button" className="ib-btn" onClick={() => setReplacing(true)}>
            Replace
          </button>
          <button type="button" className="ib-btn ib-ghost" disabled={busy} onClick={() => void run(null)}>
            Unlink
          </button>
        </span>
      </div>
    </div>
  );
}
