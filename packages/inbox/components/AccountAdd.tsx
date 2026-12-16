import { useEffect, useRef, useState } from 'react';
import { copyTextToClipboard } from '@plannotator/ui/utils/clipboard';
import { claudeAccounts, type InboxClaudeSignIn } from '../data/claudeAccounts';
import type { OverviewRow } from '../accountsOverview';

const POLL_MS = 1500;

type Step =
  | { kind: 'name' }
  | { kind: 'signing'; id: string; url: string | null; code: boolean }
  | { kind: 'duplicate'; sameAs: number }
  | { kind: 'failed'; text: string };
/** The code box: idle, sending, sent (Claude Code is checking it), refused, or the machine was away. */
type CodeState = 'idle' | 'sending' | 'sent' | 'refused' | 'away';

/** A sign-in in progress outlives the page: leave for a thread and come back, and its row is still here. */
type Held = { id: string; name: string; machine: string | null; url: string | null; code: boolean; sent: boolean };
let held: Held | null = null;
export const signInHeld = () => held !== null;

/** Words for an answer that ends a sign-in without adding an account. */
function endWords(answer: InboxClaudeSignIn, where: string | null): string {
  if (answer.state === 'needs_update') return `${where ?? 'That computer'} needs the newest Plannotator, with Several accounts on, to add an account there.`;
  if (answer.state === 'offline' || answer.state === 'unreachable') return `${where ?? 'That computer'} isn’t answering right now. Nothing was added.`;
  return 'The sign-in didn’t finish. Nothing was added.';
}

/**
 * Add account on the Accounts page (experimental.accounts; Paper "Proposal · Accounts and usage", Add account 1–3):
 * a row in the Claude Code group. Name it, then Claude Code's own sign-in runs in a new folder on the chosen machine
 * (packages/server/inbox-claude-accounts.ts, which also stops one left too long and deletes its folder); the row follows
 * it, with Copy link (no browser opens by itself: the default one is likely signed in to Main) and, only for a page
 * that shows a code (`code` true or absent), a box to pass it on. A machine that stops answering mid-way is waited
 * for, not given up on. Done reads the accounts again; the same account again adds nothing and says which row it is.
 */
export function AccountAdd({ rows, machines, onAdded, onClose }: { rows: OverviewRow[]; machines: { id: string; name: string }[]; onAdded: () => void; onClose: () => void }) {
  const [name, setName] = useState(held?.name ?? '');
  const [machine, setMachine] = useState<string | null>(held?.machine ?? null);
  const [step, setStep] = useState<Step>(held ? { kind: 'signing', id: held.id, url: held.url, code: held.code } : { kind: 'name' });
  const [code, setCode] = useState('');
  const [codeState, setCodeState] = useState<CodeState>(held?.sent ? 'sent' : 'idle');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [quiet, setQuiet] = useState(false);
  const live = useRef(true);
  useEffect(() => () => void (live.current = false), []);
  const where = machine ? (machines.find((m) => m.id === machine)?.name ?? null) : null;

  useEffect(() => {
    held = step.kind === 'signing' ? { id: step.id, name: name.trim(), machine, url: step.url, code: step.code, sent: codeState === 'sent' } : null;
  }, [step, name, machine, codeState]);

  const close = () => {
    held = null;
    onClose();
  };

  const answered = (answer: InboxClaudeSignIn, id: string, polling = false) => {
    if (!live.current) return;
    // Mid-way, a machine that stops answering is waited for: its sign-in goes on there.
    if (polling && (answer.state === 'offline' || answer.state === 'unreachable')) return setQuiet(true);
    setQuiet(false);
    if (answer.state === 'signing_in') setStep({ kind: 'signing', id, url: answer.url, code: answer.code !== false });
    else if (answer.state === 'done') {
      onAdded();
      close();
    } else if (answer.state === 'duplicate') setStep({ kind: 'duplicate', sameAs: answer.sameAs });
    else setStep({ kind: 'failed', text: endWords(answer, where) });
  };

  const signingId = step.kind === 'signing' ? step.id : null;
  useEffect(() => {
    if (!signingId) return;
    const poll = () =>
      claudeAccounts.status(signingId, machine).then(
        (answer) => answered(answer, signingId, true),
        () => live.current && setQuiet(true),
      );
    // Back on the page mid-sign-in: ask at once, it may have ended while away.
    if (held?.id === signingId) void poll();
    const timer = setInterval(poll, POLL_MS);
    return () => clearInterval(timer);
    // `answered` reads only state setters and props that stay for the sign-in's life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signingId, machine]);

  const start = async () => {
    const given = name.trim();
    if (!given || busy) return;
    setBusy(true);
    try {
      const answer = await claudeAccounts.add(given, machine);
      answered(answer, answer.id ?? '');
    } catch {
      if (live.current) setStep({ kind: 'failed', text: 'The sign-in couldn’t start. Nothing was added.' });
    } finally {
      if (live.current) setBusy(false);
    }
  };

  const cancel = () => {
    if (step.kind === 'signing') void claudeAccounts.remove(step.id, machine).catch(() => undefined);
    close();
  };

  const sendCode = async () => {
    const given = code.trim();
    if (step.kind !== 'signing' || !given || codeState === 'sending') return;
    setCodeState('sending');
    const answer = await claudeAccounts.code(step.id, given, machine).catch(() => null);
    if (!live.current) return;
    if (answer?.ok) {
      setCodeState('sent');
      setCode('');
    } else setCodeState(answer === null || answer.state === 'offline' || answer.state === 'unreachable' ? 'away' : 'refused');
  };

  if (step.kind === 'name') {
    return (
      <form
        className="ib-ov-add"
        data-ov-add="name"
        onSubmit={(event) => {
          event.preventDefault();
          void start();
        }}
      >
        <input className="ib-ov-add-in" aria-label="Account name" placeholder="Name, for example work" value={name} maxLength={80} autoFocus onChange={(event) => setName(event.target.value)} />
        {machines.length > 0 && (
          <select className="ib-ov-add-on" aria-label="Computer" value={machine ?? ''} onChange={(event) => setMachine(event.target.value || null)}>
            <option value="">This computer</option>
            {machines.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        )}
        <button type="submit" className="ib-btn ib-sm ib-ov-ink" disabled={!name.trim() || busy}>
          Sign in with Claude
        </button>
        <button type="button" className="ib-ov-txt" onClick={close}>
          Cancel
        </button>
        <span className="ib-ov-hint">A name only you see. Next comes a link to Claude’s sign-in page{where ? `, from ${where}` : ''}.</span>
      </form>
    );
  }

  if (step.kind === 'signing') {
    const waiting = codeState === 'sent' ? 'Checking the code…' : step.url ? `Waiting for you to sign in${where ? ` to ${where}` : ''}` : 'Getting the sign-in link…';
    return (
      <div className="ib-ov-add" data-ov-add="signing">
        <span className="ib-ov-nm">{name.trim()}</span>
        <div className="ib-ov-wait">
          <span className="ib-ov-wait-l" aria-live="polite">
            <span>{waiting}</span>
            {step.url && codeState !== 'sent' && (
              <button
                type="button"
                className="ib-ov-txt ib-ov-link"
                data-ov-copy-link=""
                onClick={() => void copyTextToClipboard(step.url!).then((ok) => live.current && setCopied(ok))}
              >
                {copied ? 'Copied' : 'Copy link'}
              </button>
            )}
            <button type="button" className="ib-ov-txt" onClick={cancel}>
              Cancel
            </button>
          </span>
          {quiet && (
            <span className="ib-ov-hint" data-ov-quiet="">
              {where ?? 'The Inbox'} isn’t answering right now; still waiting.
            </span>
          )}
          {step.url && codeState !== 'sent' && <span className="ib-ov-hint">Open it in a private window to sign in with a different account.</span>}
          {step.code && step.url && codeState !== 'sent' && (
            <form
              className="ib-ov-code"
              onSubmit={(event) => {
                event.preventDefault();
                void sendCode();
              }}
            >
              <input className="ib-ov-add-in" aria-label="Code from the sign-in page" placeholder="Code from the sign-in page" value={code} onChange={(event) => setCode(event.target.value)} />
              <button type="submit" className="ib-btn ib-sm" disabled={!code.trim() || codeState === 'sending'}>
                Send code
              </button>
              {(codeState === 'refused' || codeState === 'away') && (
                <span className="ib-ov-end" data-ov-code-failed="">
                  {codeState === 'refused' ? 'That code didn’t go through. Copy it again from the sign-in page.' : `${where ?? 'That computer'} isn’t answering. Send the code again in a moment.`}
                </span>
              )}
            </form>
          )}
        </div>
      </div>
    );
  }

  const again = () => {
    setStep({ kind: 'name' });
    setCopied(false);
    setCodeState('idle');
  };
  const same = step.kind === 'duplicate' ? rows.find((row) => row.key === `claude-code:${machine ?? 'self'}:${step.sameAs}`) : null;
  return (
    <div className="ib-ov-add" data-ov-add={step.kind} role="status">
      <span className="ib-ov-end">{step.kind === 'duplicate' ? `That sign-in was ${same?.name ?? 'an account'}, already on the list. Nothing was added.` : step.text}</span>
      <button type="button" className="ib-ov-txt ib-ov-link" onClick={again}>
        {step.kind === 'duplicate' ? 'Try another account' : 'Try again'}
      </button>
      <button type="button" className="ib-ov-txt" onClick={close}>
        Close
      </button>
    </div>
  );
}
