// A plan's banked limit resets and the button that uses one: on the account's row (Usage) and where an agent stopped
// on that limit (its thread's run line). One press uses one, no second question, so the button says which it is. The
// Inbox on the account's own computer decides (inbox-codex-account.ts `useReset`): a press on an old count uses nothing.
import { useState, type ReactNode } from 'react';
import type { InboxCodexAccount, InboxLimitReset } from '@plannotator/core/inbox-types';
import { inboxResetWorthIt } from '@plannotator/core/inbox-types';
import { monthDay } from '@plannotator/core/inbox-format';
import { pressCodexReset } from '../data/limitResets';
import { setCodexAccount, useUsageReads } from '../usageReads';
import { useOverviewIfAny } from '../useOverview';
import { claudeAccountToUse } from '../accountsOverview';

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
  /** Null: nothing Try again may send, so a press only resets. */
  tryAgain: (() => Promise<void>) | null;
  /** The thread's own buttons (Try again without a reset), beside this one, off while a reset is on its way. */
  beside: ReactNode;
  locked: boolean;
  onUsing: (using: boolean) => void;
}

export function LimitReset({ account, machine, computer, thread = null }: { account: InboxCodexAccount | null; machine: string | null; computer: string | null; thread?: InThread | null }) {
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<InboxLimitReset | null>(null);
  const signedIn = account?.state === 'signed_in' ? account : null;
  const resets = signedIn?.resets ?? null;
  if (!resets && !said) return thread?.beside ? <span className="ib-run-acts">{thread.beside}</span> : null;
  const worthIt = inboxResetWorthIt(signedIn?.limits ?? null, Date.now());
  const use = async () => {
    if (!resets) return;
    setBusy(true);
    thread?.onUsing(true);
    setSaid(null);
    const answer = await pressCodexReset(resets.available, machine).catch((): InboxLimitReset => ({ outcome: 'not_sure', account: null }));
    if (answer.account) setCodexAccount(machine, answer.account);
    setSaid(answer);
    if (answer.outcome === 'reset' || answer.outcome === 'already_used') await thread?.tryAgain?.();
    setBusy(false);
    thread?.onUsing(false);
  };
  const by = resets?.use_by ? monthDay(new Date(resets.use_by)) : null;
  return (
    <div className="ib-reset" data-limit-reset={busy ? 'using' : (said?.outcome ?? 'ready')}>
      <span className="ib-reset-say" role="status">
        {said && <span data-limit-reset-said="">{resetWords(said, computer)}</span>}
        {resets && !(said && (said.outcome === 'reset' || said.outcome === 'already_used')) && (
          <span data-limit-resets="">
            {thread ? `You have ${count(resets.available)}` : `${count(resets.available)} left`}
            {by && `, use ${resets.available > 1 ? 'the first ' : ''}by ${by}`}
            {!worthIt && !busy && '. Almost nothing is used, so one would be wasted now.'}
          </span>
        )}
      </span>
      <span className="ib-reset-acts">
        {resets && worthIt && (
          <button type="button" className="ib-btn ib-sm" disabled={busy || thread?.locked} onClick={() => void use()} data-limit-reset-use="">
            {busy ? 'Resetting…' : `${thread?.tryAgain ? 'Reset and try again' : 'Reset now'}, 1 of ${resets.available}`}
          </button>
        )}
        {thread?.beside}
      </span>
    </div>
  );
}

/** In a thread whose Codex stopped on its plan's limit: the same, for the account on the thread's computer. */
export function ThreadLimitReset({ machine, computer, ...thread }: { machine: string | null; computer: string | null } & InThread) {
  const { codex, linked } = useUsageReads();
  const account = machine ? linked.find(({ id }) => id === machine)?.codex?.read : codex?.read;
  return <LimitReset account={account ?? null} machine={machine} computer={computer} thread={thread} />;
}

/** Where Anthropic has the person use a Claude reset (support.claude.com, "What is a limit reset?"); Claude Code links to it too. */
const CLAUDE_USAGE_SETTINGS = 'https://claude.ai/settings/usage';

/**
 * Claude's: a link, as Claude Code gives neither the count nor a way to use one without its terminal (2.1.347).
 * `account`: which one to be signed in to there, when that is not plain.
 */
export function ClaudeResetLink({ account = null, beside = null }: { account?: string | null; beside?: ReactNode }) {
  return (
    <div className="ib-reset" data-claude-reset="">
      <span className="ib-reset-say">
        If you have a limit reset, use it on claude.ai.{account && ` Sign in there to ${account}.`}
      </span>
      <span className="ib-reset-acts">
        <a className="ib-btn ib-sm" href={CLAUDE_USAGE_SETTINGS} target="_blank" rel="noopener noreferrer">
          Open Claude’s usage settings
        </a>
        {beside}
      </span>
    </div>
  );
}

/** In a thread whose Claude Code stopped on its plan's limit. */
export function ThreadClaudeReset({ machine, computer, beside }: { machine: string | null; computer: string | null; beside: ReactNode }) {
  return <ClaudeResetLink account={claudeAccountToUse(useOverviewIfAny()?.groups ?? [], machine, computer)} beside={beside} />;
}
