/**
 * The dialog's GitHub step: one line that says how GitHub is connected, by the server's state (githubWords.ts), with
 * at most one action. Connected, and the super thread saved, that action is "Try it": the dry run (the saved filters
 * against GitHub's recent notifications, nothing written), its matches listed under the line, five at most. Any other
 * state but "asked to wait" offers "Check again": a saved super thread asks GitHub again (its poll), a new one reads
 * the connection again. A check asked for too soon says when the next one is, not a failure. Not signed in, or the
 * sign-in turned down, offers "Sign in" instead where a terminal opens in front of the person (signIn.ts): Terminal
 * opens running GitHub's sign-in, the line says so in place of the button for the watch's two minutes (no second
 * Terminal; the server refuses one too), and the window reads the connection again until it is signed in.
 */
import { useEffect, useState } from 'react';
import { formatCount } from '@plannotator/core/inbox-format';
import { Icon } from '../icons';
import { Tip } from '../components/Tip';
import { relativeTime, relativeWords } from '../relativeTime';
import { clockTime, githubSays } from './githubWords';
import { dryRunSuperThread, pollSuperThread, readGitHubStatus, type SuperGitHub, type SuperRecord } from './superStore';
import { superErrorWords } from './superInput';
import { openGitHubSignIn, SIGN_IN_WATCH_MS, useGitHubWatch, useSignInHere } from './signIn';
import type { SuperDryRunResult } from './superTypes';
import { SUPER_WORDS as W } from './words';
import { superDialogComputer } from './superWhere';

const SHOWN = 5;

/** A dry run in flight, done, or refused; the new-thread dialog's "Try it" shows the same list (NewSuperRows.tsx). */
export type Tried = { state: 'loading' } | { state: 'done'; result: SuperDryRunResult } | { state: 'error'; words: string };

export function SuperGitHubLine({ github, record }: { github: SuperGitHub | null; record: SuperRecord | null }) {
  const [busy, setBusy] = useState(false);
  const [next, setNext] = useState<string | null>(null);
  const [tried, setTried] = useState<Tried | null>(null);
  // Sign in: when it was pressed and Terminal opened (the watch's two minutes run from it), or that it did not open.
  const [pressedAt, setPressedAt] = useState<number | null>(null);
  const [signInFailed, setSignInFailed] = useState(false);
  const here = useSignInHere();
  // The open dialog's computer (null: this one): its words name it.
  const computer = superDialogComputer();
  const signIn = github ? githubSays(github, computer).action === 'sign_in' : false;
  useGitHubWatch(signIn || github?.state === 'gh_missing', github && github.state !== 'ok' ? pressedAt : null);
  // The press stands for the watch's two minutes: the line says Terminal is open, with no button to open another.
  useEffect(() => {
    if (pressedAt === null) return;
    const timer = setTimeout(() => setPressedAt(null), Math.max(0, pressedAt + SIGN_IN_WATCH_MS - Date.now()));
    return () => clearTimeout(timer);
  }, [pressedAt]);
  if (!github) {
    return (
      <p className="sp-conn" data-super-github="reading">
        <Icon name="info" size={14} />
        <span>{W.connectionReading}</span>
      </p>
    );
  }
  const says = githubSays(github, computer);
  const check = async () => {
    setBusy(true);
    setNext(null);
    try {
      if (record) {
        const polled = await pollSuperThread(record.id);
        if (!polled.polled && polled.retry_at) setNext(clockTime(polled.retry_at));
      } else {
        await readGitHubStatus();
      }
    } catch {
      await readGitHubStatus();
    } finally {
      setBusy(false);
    }
  };
  const tryIt = async (id: string) => {
    setTried({ state: 'loading' });
    try {
      setTried({ state: 'done', result: await dryRunSuperThread(id) });
    } catch (error) {
      setTried({ state: 'error', words: superErrorWords(error) });
    }
  };
  const startSignIn = async () => {
    setBusy(true);
    try {
      await openGitHubSignIn();
      setPressedAt(Date.now());
    } catch {
      setSignInFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const ok = github.state === 'ok';
  // Sign in where a terminal opens in front of the person and it did not fail; anywhere else, Check again.
  const offerSignIn = signIn && here && !signInFailed;
  const opened = offerSignIn && pressedAt !== null;
  const action = signIn ? (opened ? null : offerSignIn ? 'sign_in' : 'check') : says.action;
  const words = next ? W.nextCheck(next) : signIn && signInFailed && here ? `${says.words} ${W.signInFailed}` : opened ? W.signInOpened : says.words;
  return (
    <>
      <p className="sp-conn" data-super-github={github.state}>
        <Icon name={ok ? 'check' : github.state === 'rate_limited' ? 'clock' : 'warn'} size={14} />
        <span dir="auto">{words}</span>
        {record && !record.enabled && <span className="sp-paused">· {W.paused}</span>}
        {ok && record && (
          <Tip content={<span className="sp-tip">{W.tryItTip}</span>}>
            <button type="button" className="ib-btn ib-ghost sp-act" disabled={tried?.state === 'loading'} onClick={() => void tryIt(record.id)} data-super-try-it="">
              {W.tryIt}
            </button>
          </Tip>
        )}
        {!ok && action === 'sign_in' && (
          <button type="button" className="ib-btn ib-ghost sp-act" disabled={busy} onClick={() => void startSignIn()} data-super-sign-in="">
            {W.signIn}
          </button>
        )}
        {!ok && action === 'check' && (
          <button type="button" className="ib-btn ib-ghost sp-act" disabled={busy} onClick={() => void check()} data-super-check="">
            {W.checkAgain}
          </button>
        )}
      </p>
      {ok && tried && <TriedList tried={tried} source="GitHub" />}
    </>
  );
}

/** `source`: the app's name, or GitHub. */
export function TriedList({ tried, source }: { tried: Tried; source: string }) {
  if (tried.state === 'loading') {
    return (
      <p className="sp-note sp-tried" data-super-tried="loading">
        {W.trying(source)}
      </p>
    );
  }
  if (tried.state === 'error') {
    return (
      <p className="sp-note sp-tried" data-super-tried="error">
        {tried.words}
      </p>
    );
  }
  const { result } = tried;
  if (result.error || result.github.state !== 'ok') {
    return (
      <p className="sp-note sp-tried" data-super-tried="error">
        {result.github.state !== 'ok' ? githubSays(result.github, superDialogComputer()).words : result.error}
      </p>
    );
  }
  if (result.matched === 0) {
    return (
      <p className="sp-note sp-tried" data-super-tried="none">
        {result.total_fetched === 0 ? W.tryEmpty : W.tryNone(formatCount(result.total_fetched))}
      </p>
    );
  }
  const now = Date.now();
  const shown = result.sample.slice(0, SHOWN);
  return (
    <div className="sp-tried" data-super-tried="matched">
      <p className="sp-note">{W.tryMatched(formatCount(result.matched), formatCount(result.total_fetched), shown.length < result.matched ? formatCount(shown.length) : null)}</p>
      <ul className="sp-recent">
        {shown.map((item) => (
          <li key={item.key} data-super-sample={item.key}>
            {item.url ? (
              <a href={item.url} target="_blank" rel="noreferrer" dir="auto">
                {item.title}
              </a>
            ) : (
              <span dir="auto">{item.title}</span>
            )}
            {item.repo && <span className="sp-repo">{item.repo}</span>}
            <time dateTime={item.at} aria-label={relativeWords(item.at, now)}>
              {relativeTime(item.at, now)}
            </time>
          </li>
        ))}
      </ul>
    </div>
  );
}
