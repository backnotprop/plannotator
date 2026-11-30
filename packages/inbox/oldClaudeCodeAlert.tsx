/**
 * The page's side of the one-time "Update Claude Code to use the Inbox" dialog (the owner, 2026-11-30, option A).
 * While the agents read says it is due (`old_claude_code`: Claude Code's `claude` too old for Plannotator's mod, the
 * dialog never shown on this computer), the page claims it (`POST /api/inbox/reveal` `id: "old_claude_code"`) once the
 * list is up on the Inbox page, past the first-run screen and the tour, with nothing else open over it. The Inbox
 * shows it to one claim only, so a second window or a reload never shows it again. It is an alert: no 40-minute gap
 * before it, but it never opens over another dialog (it waits for that one to close), and the reveals after it keep
 * the gap (`noteOneTimeDialogShown`; the Inbox counts it from the stamp too).
 */
import { useEffect, useRef, useState } from 'react';
import { inboxApi } from './api';
import { OldClaudeCodeDialog } from './components/OldClaudeCodeDialog';
import { oldClaudeCodeLine, oldClaudeCodeMayClaim } from './oldClaudeCode';
import { noteOneTimeDialogShown } from './reveal';

/** While held back, how often the page looks again (a dialog closing need not re-render App). */
export const OLD_CLAUDE_CODE_RECHECK_MS = 1000;

export interface OldClaudeCodeAlertProps {
  due: { version: string } | null | undefined;
  ready: boolean;
  heldBack: () => boolean;
  /** This Inbox's Plannotator version. */
  plannotatorVersion: string | null | undefined;
  /** Tests: the claim. */
  claim?: (key: string) => Promise<boolean>;
}

const defaultClaim = (key: string) => inboxApi.claimReveal('old_claude_code', key).then((answer) => answer.show === true);

function claimKey(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function OldClaudeCodeAlert({ due, ready, heldBack, plannotatorVersion, claim = defaultClaim }: OldClaudeCodeAlertProps) {
  const [stage, setStage] = useState<'waiting' | 'claiming' | 'claimed' | 'open' | 'done'>('waiting');
  const [, setTick] = useState(0);
  const key = useRef<string | null>(null);
  const version = useRef<string | null>(null);
  const held = heldBack();
  const may = stage === 'waiting' && oldClaudeCodeMayClaim({ due, ready, heldBack: held });

  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!may || !due) return;
    key.current ??= claimKey();
    version.current = due.version;
    setStage('claiming');
    claim(key.current).then(
      (show) => {
        if (mounted.current) setStage(show ? 'claimed' : 'done');
      },
      // Not answered: nothing more this load (the next load asks again; a stamp it missed refuses it then).
      () => {
        if (mounted.current) setStage('done');
      },
    );
  }, [may]);

  // Claimed: it opens as soon as nothing else is over the page (a dialog that opened while the claim was answered).
  useEffect(() => {
    if (stage !== 'claimed' || held) return;
    noteOneTimeDialogShown();
    setStage('open');
  }, [stage, held]);

  // Due and ready (or claimed), but something is open over the page: look again shortly, as nothing need re-render this.
  useEffect(() => {
    const waiting = stage === 'claimed' || (stage === 'waiting' && !!due?.version && ready);
    if (!waiting || !held) return;
    const timer = setTimeout(() => setTick((n) => n + 1), OLD_CLAUDE_CODE_RECHECK_MS);
    return () => clearTimeout(timer);
  });

  if (stage !== 'open' || !version.current) return null;
  return <OldClaudeCodeDialog line={oldClaudeCodeLine(version.current, plannotatorVersion)} onClose={() => setStage('done')} />;
}
