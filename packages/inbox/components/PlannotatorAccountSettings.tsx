import { useEffect, useRef, useState } from 'react';
import type { InboxAccountView } from '@plannotator/core/inbox-types';
import { get, post } from '../api';
import { Icon } from '../icons';
import { inboxUrl } from '../inboxUrl';

/** While a sign-in is under way, how often the row reads again. */
const SIGNING_IN_POLL_MS = 2000;

/**
 * Settings → Accounts → Plannotator: this computer's sign-in to a Plannotator account (inbox-account-routes.ts). One
 * row, and nothing anywhere else: signed out it offers Sign in. No row at all while the Inbox answers `off` (signing in
 * is off: not live yet and no test site set, and this computer is not signed in).
 */
export function PlannotatorAccountSettings() {
  const [view, setView] = useState<InboxAccountView | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  /** After a button changed the row, focus goes to the new row's first button, so the keyboard keeps its place. */
  const moved = useRef(false);
  const first = useRef<HTMLButtonElement>(null);
  const section = useRef<HTMLElement>(null);

  useEffect(() => {
    let live = true;
    void get<InboxAccountView>(inboxUrl('/account'))
      .then((next) => live && setView(next))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  const signingIn = view?.state === 'signing_in';
  useEffect(() => {
    if (!signingIn) return;
    const timer = setInterval(() => {
      void get<InboxAccountView>(inboxUrl('/account'))
        .then((next) => {
          if (next.state !== 'signing_in') moved.current = !!section.current?.contains(document.activeElement);
          setView(next);
        })
        .catch(() => {});
    }, SIGNING_IN_POLL_MS);
    return () => clearInterval(timer);
  }, [signingIn]);

  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    first.current?.focus();
  }, [view]);

  const act = async (path: string, body: Record<string, unknown> = {}) => {
    setBusy(true);
    setFailed(null);
    try {
      const next = await post<InboxAccountView>(inboxUrl(path), body);
      moved.current = true;
      setView(next);
    } catch (cause) {
      setFailed(cause instanceof Error ? cause.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  };

  if (!view || view.state === 'off') return null;
  let row;
  if (view.state === 'signed_in') {
    row = (
      <div className="ib-prow" data-plannotator-account="signed-in">
        <span className="ib-txt">
          <span className="ib-l">
            {view.name || view.email ? (
              <span className="ib-paired">
                <Icon name="check" size={14} />
                {view.name || view.email}
              </span>
            ) : (
              'Signed in'
            )}
          </span>
          <span className="ib-desc">{[view.name ? view.email : '', `This computer: ${view.computer}`].filter(Boolean).join(' · ')}</span>
        </span>
        <span className="ib-ctl">
          <button type="button" className="ib-btn ib-ghost" ref={first} disabled={busy} onClick={() => void act('/account/sign-out')} data-plannotator-account-sign-out="">
            Sign out
          </button>
        </span>
      </div>
    );
  } else if (view.state === 'signing_in' && view.flow === 'code') {
    row = (
      <div className="ib-prow" data-plannotator-account="code">
        <span className="ib-txt">
          <span className="ib-l">
            Your code: <code className="ib-acct-code">{view.user_code}</code>
          </span>
          <span className="ib-desc">
            Enter it at{' '}
            <a href={view.verification_uri_complete} target="_blank" rel="noreferrer">
              {view.verification_uri.replace(/^https?:\/\//, '')}
            </a>{' '}
            on any device.
          </span>
        </span>
        <span className="ib-ctl">
          <button type="button" className="ib-btn ib-ghost" ref={first} disabled={busy} onClick={() => void act('/account/sign-in/cancel')} data-plannotator-account-cancel="">
            Cancel
          </button>
        </span>
      </div>
    );
  } else if (view.state === 'signing_in') {
    row = (
      <div className="ib-prow" data-plannotator-account="browser">
        <span className="ib-txt">
          <span className="ib-l">Finish signing in in your browser</span>
          <span className="ib-desc">No browser opened? Use a code instead.</span>
        </span>
        <span className="ib-ctl">
          <button type="button" className="ib-btn" ref={first} disabled={busy} onClick={() => void act('/account/sign-in', { code: true })} data-plannotator-account-code="">
            Use a code
          </button>
          <button type="button" className="ib-btn ib-ghost" disabled={busy} onClick={() => void act('/account/sign-in/cancel')} data-plannotator-account-cancel="">
            Cancel
          </button>
        </span>
      </div>
    );
  } else {
    row = (
      <div className="ib-prow" data-plannotator-account="signed-out">
        <span className="ib-txt">
          <span className="ib-l">Not signed in</span>
          <span className="ib-desc">{view.relay_needs_sign_in ? 'Sign in again on this computer to keep your cloud agents connected.' : 'Sign this computer in to your Plannotator account.'}</span>
        </span>
        <span className="ib-ctl">
          <button type="button" className="ib-btn" ref={first} disabled={busy} onClick={() => void act('/account/sign-in')} data-plannotator-account-sign-in="">
            Sign in
          </button>
        </span>
      </div>
    );
  }
  const error = failed ?? view.error;
  // Not errors: what the last sign-out disconnected, or a mailbox tied to another account.
  const note = view.state === 'signed_out' ? view.note : view.state === 'signed_in' ? view.relay_conflict : undefined;
  return (
    <section className="ib-acct-m" aria-labelledby="ib-acct-plannotator" data-settings-plannotator-account="" ref={section}>
      <h2 className="ib-acct-mh" id="ib-acct-plannotator">
        Plannotator
      </h2>
      <div className="ib-acct-plan">{row}</div>
      {note && (
        <div className="ib-acct-fail ib-acct-plan-note" role="status" data-plannotator-account-note="" data-note={view.state === 'signed_in' ? undefined : ''}>
          {view.state === 'signed_in' && <Icon name="excl" size={15} />}
          <span>{note}</span>
        </div>
      )}
      {error && (
        <div className="ib-error" role="alert" data-plannotator-account-error="">
          {error}
        </div>
      )}
    </section>
  );
}
