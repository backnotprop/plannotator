/**
 * The page's side of the one-time "Update Claude Code to use the Inbox" dialog (the owner, 2026-11-30, option A).
 * While the agents read says it is due (`old_claude_code`: Claude Code's `claude` too old for Plannotator's mod, the
 * dialog never shown on this computer, the Inbox up past its start grace), the page claims it (`POST
 * /api/inbox/reveal` `id: "old_claude_code"`) only at a moment it can open at once: the list up on the Inbox page,
 * past the first-run screen and the tour, nothing else open over it, the page 15 s old and the tab visible
 * (oldClaudeCode.ts `oldClaudeCodeMayClaim`). The Inbox shows it to one claim only, so a second window or a reload
 * never shows it again. While the start grace runs, the agents read says when it ends (`old_claude_code_in_ms`) and
 * the page reads the agents once more then. It is an alert: no 40-minute gap before it, but it never opens over
 * another dialog, and the reveals after it keep the gap (`noteOneTimeDialogShown`; the Inbox counts it from the stamp
 * too).
 *
 * A claim answered while a dialog opened meanwhile waits for it to close. Its key is kept in the tab's
 * sessionStorage until the dialog opens, so a reload while it waits claims again with the same key, which the Inbox
 * shows again: the one chance is not spent unseen.
 */
import { useEffect, useRef, useState } from 'react';
import { inboxApi } from './api';
import { OldClaudeCodeDialog } from './components/OldClaudeCodeDialog';
import { oldClaudeCodeLine, oldClaudeCodeMayClaim } from './oldClaudeCode';
import { noteOneTimeDialogShown, REVEAL_TIMES } from './reveal';

/** While held back, how often the page looks again (a dialog closing need not re-render App). */
export const OLD_CLAUDE_CODE_RECHECK_MS = 1000;
/** The agents read again this long after the start grace ends (`old_claude_code_in_ms`). */
export const OLD_CLAUDE_CODE_REREAD_SLACK_MS = 1000;
/** sessionStorage: a claim this tab made that has not opened yet, `{ key, version }`. */
export const OLD_CLAUDE_CODE_PENDING_KEY = 'plannotator-old-claude-code-claim';

interface Pending {
  key: string;
  version: string;
}

function readPending(): Pending | null {
  try {
    const value = JSON.parse(window.sessionStorage.getItem(OLD_CLAUDE_CODE_PENDING_KEY) ?? 'null') as Partial<Pending> | null;
    return value && typeof value.key === 'string' && typeof value.version === 'string' ? { key: value.key, version: value.version } : null;
  } catch {
    return null;
  }
}

function writePending(pending: Pending | null): void {
  try {
    if (pending) window.sessionStorage.setItem(OLD_CLAUDE_CODE_PENDING_KEY, JSON.stringify(pending));
    else window.sessionStorage.removeItem(OLD_CLAUDE_CODE_PENDING_KEY);
  } catch {}
}

export interface OldClaudeCodeAlertProps {
  due: { version: string } | null | undefined;
  /** The agents read's `old_claude_code_in_ms`: the ms until the Inbox's start grace ends, else null. */
  dueInMs?: number | null;
  /** Read the agents again (App's `refreshAgents`). */
  reread?: () => void;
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

export function OldClaudeCodeAlert({ due, dueInMs, reread, ready, heldBack, plannotatorVersion, claim = defaultClaim }: OldClaudeCodeAlertProps) {
  const [stage, setStage] = useState<'waiting' | 'claiming' | 'claimed' | 'open' | 'done'>('waiting');
  const [, setTick] = useState(0);
  const loadAt = useRef(Date.now());
  // A claim this tab made on an earlier load that never opened (a reload while it waited): asked again with its key.
  const [carried] = useState(readPending);
  const version = useRef<string | null>(null);

  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // A hidden tab waits for its turn to be shown.
  useEffect(() => {
    const again = () => setTick((n) => n + 1);
    document.addEventListener('visibilitychange', again);
    return () => document.removeEventListener('visibilitychange', again);
  }, []);

  // Inside the Inbox's start grace: read the agents once more when it ends (no polling).
  useEffect(() => {
    if (dueInMs == null || !reread || stage !== 'waiting') return;
    const timer = setTimeout(reread, dueInMs + OLD_CLAUDE_CODE_REREAD_SLACK_MS);
    return () => clearTimeout(timer);
  }, [dueInMs, reread, stage]);

  // Each render: claim at a moment it can open at once; once claimed, open as soon as nothing is over the page.
  useEffect(() => {
    const later = (ms: number) => {
      const timer = setTimeout(() => setTick((n) => n + 1), ms);
      return () => clearTimeout(timer);
    };
    if (stage === 'waiting') {
      const wanted = carried?.version ?? due?.version;
      if (!wanted || !ready) return;
      const pageAge = Date.now() - loadAt.current;
      if (pageAge < REVEAL_TIMES.soonPageAgeMs) return later(REVEAL_TIMES.soonPageAgeMs - pageAge);
      const held = heldBack();
      // Something over the page: look again shortly, as nothing need re-render this. A hidden tab: its visibilitychange.
      if (!oldClaudeCodeMayClaim({ ready, heldBack: held, pageAge })) return held ? later(OLD_CLAUDE_CODE_RECHECK_MS) : undefined;
      const pending = { key: carried?.key ?? claimKey(), version: wanted };
      version.current = pending.version;
      writePending(pending);
      setStage('claiming');
      claim(pending.key).then(
        (show) => {
          if (!show) writePending(null);
          if (mounted.current) setStage(show ? 'claimed' : 'done');
        },
        // Not answered: nothing more this load. The key stays, so the next load asks again with it (a claim that did
        // land is shown again then; any other is refused).
        () => {
          if (mounted.current) setStage('done');
        },
      );
      return;
    }
    if (stage === 'claimed') {
      // A dialog that opened while the claim was answered: wait for it to close.
      if (heldBack()) return later(OLD_CLAUDE_CODE_RECHECK_MS);
      writePending(null);
      noteOneTimeDialogShown();
      setStage('open');
    }
  });

  if (stage !== 'open' || !version.current) return null;
  return <OldClaudeCodeDialog line={oldClaudeCodeLine(version.current, plannotatorVersion)} onClose={() => setStage('done')} />;
}
