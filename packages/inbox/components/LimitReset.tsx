// A plan's banked limit resets and the button that uses one: on the account's row (Usage) and where an agent stopped
// on that limit (its thread's run line). One press uses one, no second question, so the button says which it is. The
// Inbox on the account's own computer decides (inbox-codex-account.ts `useReset`): a press on an old count uses nothing.
import { useState, type ReactNode } from 'react';
import type { InboxCodexAccount, InboxLimitReset } from '@plannotator/core/inbox-types';
import { inboxResetWorthIt, INBOX_RESET_MIN_USED_PCT } from '@plannotator/core/inbox-types';
import { monthDay } from '@plannotator/core/inbox-format';
import { pressCodexReset } from '../data/limitResets';
import { setCodexAccount, useUsageReads } from '../usageReads';
import { useOverviewIfAny } from '../useOverview';
import { useWaitingAgents } from '../planRecovery';
import { Icon } from '../icons';
import { claudeAccountToUse, resetText, STALE_AFTER_MS } from '../accountsOverview';

const count = (n: number) => `${n} ${n === 1 ? 'reset' : 'resets'}`;

/** What came of a press, in a line. */
export function resetWords({ outcome, account }: InboxLimitReset, computer: string | null): string {
  const left = account?.state === 'signed_in' ? (account.resets?.available ?? 0) : null;
  const leftWords = left === null ? '' : left === 0 ? ' None left.' : ` ${left} left.`;
  if (outcome === 'reset') return `Reset used.${leftWords}`;
  if (outcome === 'already_used') return `Your earlier press had already used one.${leftWords}`;
  if (outcome === 'nothing_to_reset') return 'There’s nothing to reset now, so none was used.';
  if (outcome === 'none_left') return 'No resets left.';
  if (outcome === 'changed') return 'This had changed, so none was used. Here’s how it stands now.';
  if (outcome === 'old') return 'Update Codex to use a reset here. None was used.';
  if (outcome === 'offline') return `${computer ?? 'That computer'} is offline. None was used.`;
  if (outcome === 'needs_update') return `Update Plannotator on ${computer ?? 'that computer'} to use a reset from here.`;
  if (outcome === 'failed') return 'Couldn’t reach Codex. None was used.';
  return 'Codex didn’t confirm it. Press again: it won’t use a second one.';
}

/** A stopped thread's: the same press goes on with its message once the reset worked, and only then. */
interface InThread {
  waiting?: number;
  returnTime?: string | null;
  /** Null: nothing Try again may send, so a press only resets. */
  tryAgain: (() => Promise<void>) | null;
  /** The thread's own buttons (Try again without a reset), beside this one, off while a reset is on its way. */
  beside: ReactNode;
  locked: boolean;
  onUsing: (using: boolean) => void;
}

export function LimitReset({
  account,
  machine,
  computer,
  thread = null,
}: {
  account: InboxCodexAccount | null;
  machine: string | null;
  computer: string | null;
  thread?: InThread | null;
}) {
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<InboxLimitReset | null>(null);
  const signedIn = account?.state === 'signed_in' ? account : null;
  const known = useWaitingAgents('codex', machine);
  const waiting = thread ? (thread.waiting ?? 0) : Math.max(known, signedIn?.waiting_agents ?? 0);
  const resets = signedIn?.resets ?? null;
  if (!thread && !resets && !said) return null;
  const worthIt = inboxResetWorthIt(signedIn?.limits ?? null, Date.now());
  const use = async () => {
    if (!resets) return;
    setBusy(true);
    thread?.onUsing(true);
    setSaid(null);
    const answer = await pressCodexReset(resets.available, machine).catch((): InboxLimitReset => ({ outcome: 'not_sure', account: null }));
    if (answer.account) setCodexAccount(machine, answer.account);
    setSaid(answer);
    if (!waiting && (answer.outcome === 'reset' || answer.outcome === 'already_used')) await thread?.tryAgain?.();
    setBusy(false);
    thread?.onUsing(false);
  };
  const by = resets?.use_by ? monthDay(new Date(resets.use_by)) : null;
  const used = said && (said.outcome === 'reset' || said.outcome === 'already_used');
  const result = said && (
    <span className={used ? 'ib-u-ok' : undefined} data-limit-reset-said="">
      {used && <Icon name="checkCircle" size={16} />}
      {resetWords(said, computer)}
    </span>
  );
  const expiry = resets && by && (resets.available > 1 ? `First reset expires ${by}` : `Use by ${by}`);
  const bank = resets && (
    <span data-limit-resets="">
      {worthIt && waiting > 0
        ? [`Uses 1 of ${count(resets.available)}`, expiry].filter(Boolean).join(' · ')
        : worthIt
          ? expiry
          : [count(resets.available), by && `Use by ${by}`, `Available at ${INBOX_RESET_MIN_USED_PCT}% used`].filter(Boolean).join(' · ')}
    </span>
  );
  const action = resets && worthIt && (
    <button type="button" className="ib-btn ib-pri ib-u-reset" disabled={busy || thread?.locked} onClick={() => void use()} data-limit-reset-use="">
      {busy
        ? 'Resetting…'
        : waiting > 0
          ? `Reset and go on with ${waiting} ${waiting === 1 ? 'agent' : 'agents'}`
          : `${thread?.tryAgain ? 'Reset and try again' : 'Reset now'}, 1 of ${resets.available}`}
    </button>
  );
  return thread ? (
    <div data-limit-reset={busy ? 'using' : (said?.outcome ?? 'ready')}>
      <div className="ib-u-secondary" role="status">
        {!used && bank}
        {result}
      </div>
      <div className="ib-u-stop-acts">
        {action}
        {thread.beside}
      </div>
    </div>
  ) : (
    <div className="ib-u-act" data-limit-reset={busy ? 'using' : (said?.outcome ?? 'ready')} role="status">
      {action}
      {result}
      {used ? by && <span>Use by {by}</span> : bank}
    </div>
  );
}

/** A full week can outlast a full five-hour window. Neither a stale reading nor an
 * unknown return time is evidence of when work can start again. */
export function codexLimitTitle(account: InboxCodexAccount | null, readAt: number | undefined, now: number) {
  const limits = account?.state === 'signed_in' && readAt != null && now - readAt <= STALE_AFTER_MS ? account.limits : null;
  const full = (limits ?? []).filter((l) => l.used_percent >= 100 && (!l.resets_at || !(Date.parse(l.resets_at) <= now)));
  const mins = full.length === 1 && full[0]?.window_mins;
  const which = mins === 300 ? '5-hour' : mins === 10080 ? 'weekly' : 'usage';
  const back = Math.max(...full.map((l) => Date.parse(l.resets_at ?? '')));
  return { title: `Codex reached its ${which} limit`, back: Number.isFinite(back) ? resetText(new Date(back).toISOString(), new Date(now)) : null };
}

/** In a thread whose Codex stopped on its plan's limit: the same, for the account on the thread's computer. */
export function ThreadLimitReset({ machine, computer, ...thread }: { machine: string | null; computer: string | null } & InThread) {
  const { codex, linked } = useUsageReads();
  const reading = machine ? linked.find(({ id }) => id === machine)?.codex : codex;
  const account = reading?.read ?? null;
  const { title, back } = codexLimitTitle(account, reading?.at, useOverviewIfAny()?.now ?? Date.now());
  return (
    <div className="ib-u-stop">
      <div className="ib-u-stop-title" role="status">
        <Icon name="clock" size={16} />
        {thread.waiting ? waitingTitle('Codex', thread.returnTime, back) : title}
      </div>
      <div className="ib-u-secondary">{[!thread.waiting && back && `Resets ${back}`, thread.tryAgain && 'Your message is saved.'].filter(Boolean).join(' · ')}</div>
      <LimitReset account={account} machine={machine} computer={computer} thread={thread} />
    </div>
  );
}

/** Where Anthropic has the person use a Claude reset (support.claude.com, "What is a limit reset?"); Claude Code links to it too. */
const CLAUDE_USAGE_SETTINGS = 'https://claude.ai/settings/usage';

/**
 * Claude's: a link, as Claude Code gives neither the count nor a way to use one without its terminal (2.1.347).
 * `account`: which one to be signed in to there, when that is not plain.
 */
function waitingTitle(plan: string, at?: string | null, reading?: string | null) {
  // A linked window can receive the account before the owner has published its next run line.
  const back = at ? Date.parse(at) > Date.now() && resetText(at) : reading;
  return `Waits for your ${plan} limit${back ? ', back ' + (/^\d/.test(back) ? 'at ' : '') + back : ''}`;
}

/** On boat it is boat's own login, which no one here can name: neither its account nor its resets are said. */
export function ThreadBoatLimit({ beside, returnTime }: { beside: ReactNode; returnTime?: string | null }) {
  const at = returnTime && Date.parse(returnTime) > Date.now() ? resetText(returnTime) : null;
  return (
    <div className="ib-u-stop" data-boat-limit="">
      <div className="ib-u-stop-title" role="status">
        <Icon name="clock" size={16} />
        Claude Code’s login on boat reached its limit{at ? `, back ${/^\d/.test(at) ? 'at ' : ''}${at}` : ''}
      </div>
      <div className="ib-u-secondary">{at ? 'It goes on by itself then. If you switch logins on boat, press Try again.' : 'It waits for you. Press Try again when the limit is over, or after you switch logins on boat.'}</div>
      <div className="ib-u-stop-acts">{beside}</div>
    </div>
  );
}

function claudeCount(n: number) {
  return n ? `${n} ${n === 1 ? 'agent will' : 'agents will'} go on when Claude has room.` : null;
}

export function ClaudeResetLink({ waiting = 0 }: { waiting?: number }) {
  return (
    <div className="ib-u-act">
      {waiting > 0 && <span>{claudeCount(waiting)}</span>}
      <a className="ib-u-link" data-claude-reset="" href={CLAUDE_USAGE_SETTINGS} target="_blank" rel="noopener noreferrer">
        Check resets on claude.ai <Icon name="external" size={14} />
      </a>
    </div>
  );
}

export function ThreadClaudeReset({
  machine,
  computer,
  beside,
  waiting,
  returnTime,
}: {
  machine: string | null;
  computer: string | null;
  beside: ReactNode;
  waiting?: number;
  returnTime?: string | null;
}) {
  const account = claudeAccountToUse(useOverviewIfAny()?.groups ?? [], machine, computer);
  return (
    <div className="ib-u-stop" data-claude-reset="">
      <div className="ib-u-stop-title" role="status">
        <Icon name="clock" size={16} />
        {waiting ? waitingTitle('Claude Code', returnTime) : 'Claude Code reached its usage limit'}
      </div>
      {waiting && <div className="ib-u-secondary">{claudeCount(waiting)}</div>}
      {account && <div className="ib-u-secondary">Sign in to {account} on claude.ai.</div>}
      <div className="ib-u-stop-acts">
        <a className="ib-btn ib-pri" href={CLAUDE_USAGE_SETTINGS} target="_blank" rel="noopener noreferrer">
          Check resets on claude.ai <Icon name="external" size={14} />
        </a>
        {beside}
      </div>
    </div>
  );
}
