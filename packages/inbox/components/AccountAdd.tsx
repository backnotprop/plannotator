import { useEffect, useRef, useState } from 'react';
import { copyTextToClipboard } from '@plannotator/ui/utils/clipboard';
import { addedAccounts, type AccountTool, type InboxAccountSignIn } from '../data/addedAccounts';
import type { OverviewRow } from '../accountsOverview';

const POLL_MS = 1500;

type Step =
  | { kind: 'name' }
  /** `code`: the page shows one to send here. `userCode`: one to type on the page. */
  | { kind: 'signing'; id: string; url: string | null; code: boolean; userCode: string | null }
  | { kind: 'duplicate'; sameAs: number }
  | { kind: 'failed'; text: string };
/** The code box: idle, sending, sent (Claude Code is checking it), refused, or the machine was away. */
type CodeState = 'idle' | 'sending' | 'sent' | 'refused' | 'away';

/** A sign-in in progress outlives the page: leave for a thread and come back, and its row is still here. */
type Held = { tool: AccountTool; id: string; name: string; machine: string | null; url: string | null; code: boolean; userCode: string | null; sent: boolean };
let held: Held | null = null;
export const toolOfHeldSignIn = () => held?.tool ?? null;

/** Who the person signs in with, on the button and in its hint. */
const SIGN_IN: Record<AccountTool, string> = { claude: 'Claude', codex: 'ChatGPT' };

/** Words for an answer that ends a sign-in without adding an account. */
function endWords(answer: InboxAccountSignIn, where: string | null): string {
  if (answer.state === 'needs_update') return `${where ?? 'That computer'} needs the newest Plannotator, with Several accounts on, to add an account there.`;
  if (answer.state === 'offline' || answer.state === 'unreachable') return `${where ?? 'That computer'} isn’t answering right now. Nothing was added.`;
  return 'The sign-in didn’t finish. Nothing was added.';
}

/**
 * Add account on the Accounts page (experimental.accounts; Paper "Proposal · Accounts and usage", Add account 1–3):
 * a row in its agent's group, Claude Code's or, with `onTool`, Codex's. Name it, then that agent's own sign-in runs in a
 * new folder on the chosen machine (packages/server/inbox-claude-accounts.ts, inbox-codex-accounts.ts, which also stop
 * one left too long and delete its folder); the row follows it, with Copy link (no browser opens by itself: the default one is likely signed in to Main) and, only for a page
 * that shows a code (`code` true or absent), a box to pass it on, or, for one that asks for a code, the code. A machine that stops answering mid-way is waited
 * for, not given up on. Done reads the accounts again; the same account again adds nothing and says which row it is.
 */
export function AccountAdd({ tool, onTool, rows, machines, onAdded, onClose }: { tool: AccountTool; onTool: ((tool: AccountTool) => void) | null; rows: OverviewRow[]; machines: { id: string; name: string }[]; onAdded: () => void; onClose: () => void }) {
  const [name, setName] = useState(held?.name ?? '');
  const [machine, setMachine] = useState<string | null>(held?.machine ?? null);
  const [step, setStep] = useState<Step>(held ? { kind: 'signing', id: held.id, url: held.url, code: held.code, userCode: held.userCode } : { kind: 'name' });
  const [code, setCode] = useState('');
  const [codeState, setCodeState] = useState<CodeState>(held?.sent ? 'sent' : 'idle');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<'link' | 'code' | null>(null);
  const [quiet, setQuiet] = useState(false);
  const live = useRef(true);
  useEffect(() => () => void (live.current = false), []);
  const where = machine ? (machines.find((m) => m.id === machine)?.name ?? null) : null;

  useEffect(() => {
    held = step.kind === 'signing' ? { tool, id: step.id, name: name.trim(), machine, url: step.url, code: step.code, userCode: step.userCode, sent: codeState === 'sent' } : null;
  }, [tool, step, name, machine, codeState]);

  // Another agent picked: the row moves to that group, which takes the focus off the list it was picked in.
  const toolPick = useRef<HTMLSelectElement>(null);
  const moved = useRef(false);
  useEffect(() => {
    if (moved.current) toolPick.current?.focus();
    moved.current = false;
  }, [tool]);

  const close = () => {
    held = null;
    onClose();
  };

  const answered = (answer: InboxAccountSignIn, id: string, polling = false) => {
    if (!live.current) return;
    // Mid-way, a machine that stops answering is waited for: its sign-in goes on there.
    if (polling && (answer.state === 'offline' || answer.state === 'unreachable')) return setQuiet(true);
    setQuiet(false);
    if (answer.state === 'signing_in') setStep({ kind: 'signing', id, url: answer.url, code: answer.code !== false, userCode: answer.userCode ?? null });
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
      addedAccounts.status(tool, signingId, machine).then(
        (answer) => answered(answer, signingId, true),
        () => live.current && setQuiet(true),
      );
    // Back on the page mid-sign-in: ask at once, it may have ended while away.
    if (held?.id === signingId) void poll();
    const timer = setInterval(poll, POLL_MS);
    return () => clearInterval(timer);
    // `answered` reads only state setters and props that stay for the sign-in's life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool, signingId, machine]);

  const start = async () => {
    const given = name.trim();
    if (!given || busy) return;
    setBusy(true);
    try {
      const answer = await addedAccounts.add(tool, given, machine);
      answered(answer, answer.id ?? '');
    } catch {
      if (live.current) setStep({ kind: 'failed', text: 'The sign-in couldn’t start. Nothing was added.' });
    } finally {
      if (live.current) setBusy(false);
    }
  };

  const cancel = () => {
    if (step.kind === 'signing') void addedAccounts.remove(tool, step.id, machine).catch(() => undefined);
    close();
  };

  const sendCode = async () => {
    const given = code.trim();
    if (step.kind !== 'signing' || !given || codeState === 'sending') return;
    setCodeState('sending');
    const answer = await addedAccounts.code(step.id, given, machine).catch(() => null);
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
        {onTool && (
          <select
            ref={toolPick}
            className="ib-ov-add-on"
            aria-label="Agent"
            value={tool}
            onChange={(event) => {
              moved.current = true;
              onTool(event.target.value as AccountTool);
            }}
          >
            <option value="claude">Claude Code</option>
            <option value="codex">Codex</option>
          </select>
        )}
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
          Sign in with {SIGN_IN[tool]}
        </button>
        <button type="button" className="ib-ov-txt" onClick={close}>
          Cancel
        </button>
        <span className="ib-ov-hint">A name only you see. Next comes a link to {SIGN_IN[tool]}’s sign-in page{where ? `, from ${where}` : ''}.</span>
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
                onClick={() => void copyTextToClipboard(step.url!).then((ok) => live.current && ok && setCopied('link'))}
              >
                {copied === 'link' ? 'Copied' : 'Copy link'}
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
          {step.userCode && (
            <span className="ib-ov-wait-l" data-ov-user-code="">
              <span>
                That page asks for a code: <code>{step.userCode}</code>
              </span>
              <button type="button" className="ib-ov-txt ib-ov-link" onClick={() => void copyTextToClipboard(step.userCode!).then((ok) => live.current && ok && setCopied('code'))}>
                {copied === 'code' ? 'Copied' : 'Copy code'}
              </button>
            </span>
          )}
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
    setCopied(null);
    setCodeState('idle');
  };
  // Codex's Main is keyed `main`, as its reset is; every other row by its number.
  const sameKey = step.kind === 'duplicate' ? `${tool === 'codex' ? 'codex' : 'claude-code'}:${machine ?? 'self'}:${tool === 'codex' && step.sameAs === 1 ? 'main' : step.sameAs}` : null;
  const same = sameKey ? rows.find((row) => row.key === sameKey) : null;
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
