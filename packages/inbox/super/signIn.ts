/**
 * The GitHub line's "Sign in" (SuperGitHubLine.tsx): Terminal opens on this computer already running `gh auth login`
 * (`POST /api/inbox/super/sources/github/sign-in`, packages/server/inbox-super-signin.ts; the command is the server's
 * own). Offered only where that terminal opens in front of the person: this computer's own window on a Mac or Windows, never a
 * phone or a page over the tailnet (as the thread's Open in Terminal, components/Thread.tsx `openTerminal`); there the
 * line keeps "Check again".
 *
 * Then the window notices the sign-in without a reload: while the dialog shows a line a sign-in could fix, the
 * connection is read again each time the window comes back to the front; for two minutes after a press, every five
 * seconds too, until it reads signed in. Nothing runs once the dialog is closed.
 */
import { useEffect } from 'react';
import { post } from '../api';
import { inboxUrl } from '../inboxUrl';
import { isMac, isWindows } from '../notifyStatus';
import { usePhone } from '../phone';
import { readGitHubStatus } from './superStore';
import { useSuperTailnet } from './superOn';
import { useSuperDialogMachine } from './dialogState';

export const SIGN_IN_WATCH_MS = 2 * 60_000;
export const SIGN_IN_EVERY_MS = 5_000;

/** Whether "Sign in" can open a terminal in front of the person. */
export function useSignInHere(): boolean {
  const phone = usePhone();
  const tailnet = useSuperTailnet();
  // Another computer's GitHub signs in at that computer: its terminal would open there, not here.
  const far = useSuperDialogMachine() !== null;
  return !phone && !tailnet && !far && (isMac() || isWindows());
}

/** Ask the Inbox to open Terminal running the sign-in. */
export const openGitHubSignIn = () => post<{ ok: true }>(inboxUrl('/super/sources/github/sign-in'), {});

/**
 * Read the connection again when the window comes back to the front (`fixable`: the line says something a sign-in or
 * an install fixes), and every few seconds for two minutes from `pressedAt` (a Sign in press; null once signed in).
 * The server can say "didn't answer" for a moment after the sign-in (its last failed check stands until the next one),
 * so the two minutes run on through any state but signed in.
 */
export function useGitHubWatch(fixable: boolean, pressedAt: number | null): void {
  useEffect(() => {
    if (!fixable && pressedAt === null) return;
    const again = () => void readGitHubStatus();
    if (fixable) window.addEventListener('focus', again);
    let timer: ReturnType<typeof setInterval> | null = null;
    if (pressedAt !== null) {
      timer = setInterval(() => {
        if (Date.now() - pressedAt >= SIGN_IN_WATCH_MS) {
          if (timer) clearInterval(timer);
          return;
        }
        again();
      }, SIGN_IN_EVERY_MS);
    }
    return () => {
      window.removeEventListener('focus', again);
      if (timer) clearInterval(timer);
    };
  }, [fixable, pressedAt]);
}
