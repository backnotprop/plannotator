/**
 * The Inbox's update control (design of record:
 * .product/approved/plannotator-updates/, Workspaces' rules): one full-width
 * filled button above Settings, no motion, never a percentage, never the
 * error colour; the update dialog with Update now in the first step; the
 * restart and failure dialogs; the What's new page; Settings → About.
 */

import {
  UPDATE_EXIT_CHECKSUM_MISMATCH,
  UPDATE_EXIT_DOWNLOAD_FAILED,
  UPDATE_OTHER_TMPDIR_COMMAND,
  updateStagingAdvice,
} from '@plannotator/core/update-exit-codes';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Viewer } from '@plannotator/ui/components/Viewer';
import { ImageResolverContext, type ImageResolution } from '@plannotator/ui/components/ImageResolverContext';
import { parseMarkdownToBlocks } from '@plannotator/ui/utils/parser';
import type { InboxHealth } from '@plannotator/core/inbox-types';
import { monthDay, monthDayYear } from '@plannotator/core/inbox-format';
import type { UpdateCheckFailing, UpdateDetails, UpdateSwitches, WhatsNewModel, WhatsNewReleasesModel } from '../api';
import { whatsNewImageUrl } from '../data/whatsNewImage';
import { clockTime, dayWords, formatCount, tildePath, whenTime } from '../format';
import { Icon } from '../icons';
import { CopyButton } from './ConnectPicker';
import { SidebarTrigger } from '../shell/sidebar';
import { releasesBetween } from '../whatsNew';
import { useMarkWhatsNewSeen } from '../whatsNewSeen';
import { useBackdropClose } from '../parts/backdropClose';
import { KnownLine, NotesMissing, ReleasesPanel, ReleasesSheet, TldrLedger, centerRow } from './WhatsNewReleases';
import { isImeCompositionKey } from '@plannotator/ui/utils/commentSubmitKey';
import { useImeCancelHold } from '../shortcuts/imeCancelHold';
import { AboutUsage } from './AboutUsage';

type Update = NonNullable<InboxHealth['update']>;

const NO_ANNOTATIONS: never[] = [];
const noop = () => {};

/** a > b for X.Y.Z versions (anything else: false). */
function newerThan(a: string, b: string): boolean {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  if (pa.length !== 3 || pb.length !== 3 || [...pa, ...pb].some((n) => !Number.isInteger(n))) return false;
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i]! > pb[i]!;
  return false;
}

/** "Oct 9", from an ISO date. */
function releasedOn(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : monthDay(date);
}

// ───────────────────────────── The sidebar button ─────────────────────────────

export interface UpdateButtonProps {
  update: InboxHealth['update'];
  /** Set by the page after Restart (or Update now's restart): "Restarting…". */
  restarting: boolean;
  /** This run started on a newer version and its notes were not looked at yet: the quiet "What's new in X" link instead of a button. */
  updated: string | null;
  onPress: () => void;
  onWhatsNew: (version: string) => void;
}

const LABEL: Record<Update['state'], string> = {
  available: 'Update',
  ready: 'Update',
  updating: 'Updating…',
  failed: 'Update failed',
};

function tipFor(update: Update, restarting: boolean): string {
  if (restarting) return `Restarting into ${update.version}`;
  switch (update.state) {
    case 'available':
      return `Plannotator ${update.version} is available`;
    case 'ready':
      return `Plannotator ${update.version} is ready`;
    case 'updating':
      return `Installing Plannotator ${update.version}`;
    case 'failed':
      return `Plannotator ${update.version} didn't install`;
  }
}

/**
 * Up to date: nothing. Available and Ready: the filled Update. Updating and
 * Restarting: the same button, disabled, with a small spinner. Failed: a
 * neutral outline button. Updated: no button, a quiet link until the notes were looked at.
 */
export function UpdateButton({ update, restarting, updated, onPress, onWhatsNew }: UpdateButtonProps) {
  if (!update) {
    return updated ? (
      <button type="button" className="ib-nav ib-quiet" data-whats-new-link={updated} onClick={() => onWhatsNew(updated)}>
        <Icon name="book" />
        What&apos;s new in {updated}
      </button>
    ) : null;
  }
  const busy = restarting || update.state === 'updating';
  // Available and Ready name their version ("Update to 0.28.22"), so the sidebar's
  // Update and the What's new page's are not two bare "Update"s.
  const label = restarting
    ? 'Restarting…'
    : update.state === 'available' || update.state === 'ready'
      ? `Update to ${update.version}`
      : LABEL[update.state];
  const tip = tipFor(update, restarting);
  // The name contains the visible words (WCAG 2.5.3 Label in Name: "click Update to 0.28.22" works by voice);
  // "Plannotator X" stays in the tooltip.
  const aria = update.state === 'failed' && !restarting ? `Update failed: Plannotator ${update.version} didn't install` : label;
  return (
    <div className="ib-upd" data-update-state={restarting ? 'restarting' : update.state}>
      <button
        type="button"
        className={`ib-upd-btn${update.state === 'failed' && !restarting ? ' ib-outline' : ''}`}
        disabled={busy}
        aria-label={aria}
        aria-describedby="ib-upd-tip"
        onClick={onPress}
      >
        {busy && <span className="ib-spin" aria-hidden="true" />}
        <span className="ib-upd-l">{label}</span>
      </button>
      <span className="ib-upd-tip" id="ib-upd-tip" role="tooltip">
        {tip}
      </span>
    </div>
  );
}

// ───────────────────────────── Dialogs ─────────────────────────────

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export interface ModalProps {
  /** The accessible name, when no element labels the dialog (`labelledBy`). */
  label?: string;
  labelledBy?: string;
  describedBy?: string;
  onClose: () => void;
  children: ReactNode;
  testId: string;
  /**
   * The dialog handles Tab and Escape itself: Tab cycles inside it (the
   * native modal leaves the browser's own chrome in the cycle), and Escape
   * closes it without reaching the page's own Escape (which closes a thread).
   */
  ownKeys?: boolean;
  /** What takes focus as it opens (a selector inside the dialog); the first enabled primary button by default. */
  initialFocus?: string;
  /** Where focus goes on close when nothing focusable opened the dialog (the page heading). */
  fallbackFocus?: () => HTMLElement | null;
  /** A class beside `ib-dlg` (the agent-note dialog is wider, with a pinned footer). */
  className?: string;
}

/** A native modal dialog: focus stays inside, Escape closes, focus returns to what opened it. */
export function Modal({ label, labelledBy, describedBy, onClose, children, testId, ownKeys, initialFocus, fallbackFocus, className }: ModalProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const backdrop = useBackdropClose(ref, onClose);
  const imeHold = useImeCancelHold();
  const opener = useRef<Element | null>(null);
  const fallback = useRef(fallbackFocus);
  fallback.current = fallbackFocus;
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    opener.current = document.activeElement;
    if (typeof dialog.showModal === 'function' && !dialog.open) {
      try {
        dialog.showModal();
      } catch {
        dialog.setAttribute('open', '');
      }
    } else dialog.setAttribute('open', '');
    (dialog.querySelector(initialFocus ?? '.ib-btn.ib-pri:not([disabled])') as HTMLElement | null)?.focus();
    return () => {
      if (opener.current instanceof HTMLElement && opener.current !== document.body && document.contains(opener.current)) opener.current.focus();
      else fallback.current?.()?.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={className ? `ib-dlg ${className}` : 'ib-dlg'}
      aria-label={labelledBy ? undefined : label}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      aria-modal={ownKeys ? 'true' : undefined}
      data-dialog={testId}
      onKeyDown={
        ownKeys
          ? (event) => {
              if (event.key === 'Escape' && !isImeCompositionKey(event)) {
                event.preventDefault();
                event.stopPropagation();
                onClose();
                return;
              }
              if (event.key !== 'Tab') return;
              // Never an element under `inert` (the list options dialog's picture of real rows) or `hidden` (a tab panel not shown),
              // or one Tab skips (a tab list's other tabs, tabindex -1): none of them takes focus from Tab.
              const items = [...(ref.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])].filter((el) => !el.closest('[inert], [hidden]') && el.tabIndex >= 0);
              if (items.length === 0) return;
              const first = items[0]!;
              const last = items[items.length - 1]!;
              const active = document.activeElement;
              if (!ref.current?.contains(active)) {
                event.preventDefault();
                first.focus();
              } else if (event.shiftKey && active === first) {
                event.preventDefault();
                last.focus();
              } else if (!event.shiftKey && active === last) {
                event.preventDefault();
                first.focus();
              }
            }
          : undefined
      }
      onKeyDownCapture={imeHold.onKeyDownCapture}
      onCancel={(event) => {
        event.preventDefault();
        if (!imeHold.held(event)) onClose();
      }}
      {...backdrop}
    >
      <div className="ib-dlg-in">{children}</div>
    </dialog>
  );
}

function CommandRow({ text }: { text: string }) {
  return (
    <div className="ib-cmd">
      <code>{text}</code>
      <CopyButton text={text} />
    </div>
  );
}

export interface UpdateDialogProps {
  details: UpdateDetails | null;
  update: Update;
  error: string | null;
  busy: boolean;
  onUpdateNow: () => void;
  onRemindTomorrow: () => void;
  onCancel: () => void;
  onWhatsNew: () => void;
  onAutoUpdate: (next: boolean) => void;
}

/** The open sessions the dialog names; the rest are counted. */
const SESSIONS_SHOWN = 5;

/** Available → press. Update now in the first step (the owner's answer 4). */
export function UpdateDialog({ details, update, error, busy, onUpdateNow, onRemindTomorrow, onCancel, onWhatsNew, onAutoUpdate }: UpdateDialogProps) {
  const released = releasedOn(details?.latest?.published_at ?? update.publishedAt);
  const managed = update.action === 'script';
  const auto = details?.auto_update;
  return (
    <Modal label={`Update to Plannotator ${update.version}`} onClose={onCancel} testId="update">
      <h2>Update to Plannotator {update.version}</h2>
      <p className="ib-sub">
        You have {update.current}
        {released ? ` · released ${released}` : ''}
      </p>
      {details?.summary && <p className="ib-sum">{details.summary}</p>}
      <button type="button" className="ib-lnk" onClick={onWhatsNew}>
        <Icon name="book" size={14} />
        What&apos;s new in {update.version}
      </button>
      {managed ? (
        <>
          <h3>What happens</h3>
          <ul className="ib-what">
            <li>
              <Icon name="restart" />
              <span>
                Runs the install script for v{update.version}
                {details && details.flags.length > 0 ? (
                  <>
                    {' '}with the choices from your last install: <code>{details.flags.join(' ')}</code>.
                  </>
                ) : (
                  '.'
                )}
              </span>
            </li>
            <li>
              <Icon name="doc" />
              <span>
                Open reviews keep running on {update.current} until you finish them; new ones open on {update.version}.
                {details && details.sessions.length > 0 && (
                  // The first few, then how many more: thirty open reviews never push Update now off the dialog (decision 7).
                  <ul className="ib-sess">
                    {details.sessions.slice(0, SESSIONS_SHOWN).map((s) => (
                      <li key={`${s.label}-${s.started_at}`}>
                        {s.project} · {s.mode === 'review' ? 'code review' : s.mode}, opened {whenTime(s.started_at)}
                      </li>
                    ))}
                    {details.sessions.length > SESSIONS_SHOWN && <li data-sessions-more="">and {formatCount(details.sessions.length - SESSIONS_SHOWN)} more</li>}
                  </ul>
                )}
              </span>
            </li>
            <li>
              <Icon name="inbox" />
              <span>The Inbox restarts when the update is in. Your picks, drafts and threads are saved.</span>
            </li>
          </ul>
        </>
      ) : (
        <>
          <h3>Update this copy yourself</h3>
          <p className="ib-sum" style={{ marginTop: 0 }}>
            This copy of Plannotator was not installed by the install script, so it can&apos;t update itself. Run:
          </p>
          {details && <CommandRow text={details.command} />}
        </>
      )}
      {details?.plugin_command ? (
        <>
          <h3>Updates separately</h3>
          <p className="ib-sum" style={{ margin: 0 }}>
            Claude Code plugin. In a terminal, then restart Claude Code:
          </p>
          <CommandRow text={details.plugin_command} />
        </>
      ) : (
        managed && (
          <p className="ib-sum ib-quietline">
            It also updates the Claude Code plugin when it is installed, and OpenCode&apos;s cached plugin: reload those agents
            afterwards (Settings, Agents says which). Pi: run <code>pi update --extensions</code>, then <code>/reload</code>.
          </p>
        )
      )}
      {managed && auto?.supported && (
        <label className="ib-opt">
          <input
            type="checkbox"
            checked={auto.on}
            // Auto-update needs update checks: with them off it could never act (as Settings → About says).
            disabled={auto.env !== null || details?.check.on === false}
            onChange={(event) => onAutoUpdate(event.target.checked)}
            data-auto-update-checkbox=""
          />
          <span>
            Install new versions automatically
            <small>
              {details?.check.on === false
                ? `Needs update checks, which are off${details.check.env === false ? ': this Inbox started with PLANNOTATOR_UPDATE_CHECK=0' : ''}.`
                : auto.env !== null
                  ? `PLANNOTATOR_AUTO_UPDATE is set in this Inbox's environment, so it is ${auto.env ? 'on' : 'off'}.`
                  : 'At most once a day, never while another review is open. Change it in Settings.'}
            </small>
          </span>
        </label>
      )}
      {error && <div className="ib-error">{error}</div>}
      <div className="ib-acts-row">
        <button type="button" className="ib-btn ib-ghost ib-left" onClick={onRemindTomorrow}>
          Remind me tomorrow
        </button>
        <button type="button" className="ib-btn" onClick={onCancel}>
          Cancel
        </button>
        {managed && (
          <button type="button" className="ib-btn ib-pri" onClick={onUpdateNow} disabled={busy} data-update-now="">
            Update now
          </button>
        )}
      </div>
    </Modal>
  );
}

/** Ready → press with a reply in the box: say what a restart loses. */
export function RestartDialog({ update, subject, onRestart, onCancel }: { update: Update; subject: string; onRestart: () => void; onCancel: () => void }) {
  return (
    <Modal label="Restart the Inbox to finish updating?" onClose={onCancel} testId="restart">
      <h2>Restart the Inbox to finish updating?</h2>
      <p className="ib-sub">
        Plannotator {update.version} is installed. The Inbox is still running {update.current}.
      </p>
      <ul className="ib-what" style={{ marginTop: 14 }}>
        <li>
          <Icon name="info" />
          <span>The files pasted into your reply to “{subject}” are not saved and will be lost. Its words, picks and comments are kept as a draft.</span>
        </li>
      </ul>
      <div className="ib-acts-row">
        <button type="button" className="ib-btn" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="ib-btn ib-pri" onClick={onRestart}>
          Restart Now
        </button>
      </div>
    </Modal>
  );
}

/** Failed → press: the plain reason, the log, Try Again. */
export function FailedDialog({
  update,
  details,
  home,
  onRetry,
  onClose,
  machineName,
  error,
}: {
  update: Pick<Update, 'current' | 'releaseUrl'>;
  details: Pick<UpdateDetails, 'failure' | 'log' | 'command'> | null;
  home: string | null;
  onRetry: () => void;
  onClose: () => void;
  /** The update failed on this linked machine: the same reasons, said about it. */
  machineName?: string;
  /** Try Again was refused. */
  error?: string | null;
}) {
  const code = details?.failure?.exit_code;
  const tls = details?.failure?.tls;
  // Safe updates (step 1): the download didn't match the checksum Plannotator
  // fetched, or the connection presented a revoked certificate (a blocked
  // key). Neither offers the `curl | bash` line: it would go through the same
  // connection, and curl trusts it. Any other failed download can be a lasting
  // local condition (a proxy, a network that inspects HTTPS), so it keeps the
  // way out: the install command and the release page.
  const mismatch = code === UPDATE_EXIT_CHECKSUM_MISMATCH;
  const couldNotDownload = code === UPDATE_EXIT_DOWNLOAD_FAILED;
  const revoked = couldNotDownload && tls === 'revoked';
  // Downloaded, but the temp folder could not hold it: not a network problem, so no way out by curl either.
  const prepare = couldNotDownload ? details?.failure?.prepare : undefined;
  const sub = prepare
    ? `Plannotator couldn't prepare the update: ${prepare}. Nothing was changed; Plannotator ${update.current} still works. ${updateStagingAdvice(prepare)}, then try again.`
    : mismatch
      ? `The download didn't match the checksum Plannotator fetched for it. Nothing was changed; Plannotator ${update.current} still works. Try again later, or on another network.`
      : revoked
        ? `The connection presented a revoked certificate, so Plannotator downloaded nothing. Plannotator ${update.current} still works. Don't install Plannotator over this network; try again on another network.`
        : couldNotDownload
          ? `Plannotator couldn't download the update. Nothing was changed; Plannotator ${update.current} still works. Try again later.`
          : `Plannotator is still ${update.current}.${code !== undefined ? ` The install script exited with code ${code}.` : ''}`;
  return (
    <Modal label={mismatch ? 'The update stopped' : "The update didn't install"} onClose={onClose} testId="failed">
      <h2>{mismatch ? 'The update stopped' : <>The update didn&apos;t install</>}{machineName ? ` on ${machineName}` : ''}</h2>
      <p className="ib-sub">{sub}</p>
      {details && (
        <>
          {details.log && (
            <>
              <p className="ib-sum">{machineName ? `On ${machineName}, ` : ''}{mismatch || couldNotDownload ? (machineName ? 'details are in the log:' : 'Details are in the log:') : machineName ? 'the log says what went wrong:' : 'The log says what went wrong:'}</p>
              <CommandRow text={tildePath(details.log, home)} />
            </>
          )}
          {prepare && (
            <>
              <p className="ib-sum">Or update from a terminal with another temp folder:</p>
              <CommandRow text={UPDATE_OTHER_TMPDIR_COMMAND} />
            </>
          )}
          {couldNotDownload && !revoked && !prepare && (
            <>
              {tls === 'untrusted' && (
                <>
                  <p className="ib-sum">If your network inspects HTTPS with its own certificate, point NODE_EXTRA_CA_CERTS at that certificate and update from a terminal:</p>
                  <CommandRow text="NODE_EXTRA_CA_CERTS=/path/to/its-root.pem plannotator update" />
                </>
              )}
              {details.failure?.release_first ? (
                // macOS curl still trusts emSign G3: should a network holding a
                // leaked key read as "untrusted", the release page comes first.
                <>
                  <p className="ib-sum">
                    If this keeps happening, download it from{' '}
                    <a href={update.releaseUrl} target="_blank" rel="noopener noreferrer" data-failed-release="">
                      the release page
                    </a>
                    .
                  </p>
                  <p className="ib-sum">Or run the install script yourself:</p>
                  <CommandRow text={details.command} />
                </>
              ) : (
                <>
                  <p className="ib-sum">
                    If this keeps happening, install it yourself, or download it from{' '}
                    <a href={update.releaseUrl} target="_blank" rel="noopener noreferrer" data-failed-release="">
                      the release page
                    </a>
                    :
                  </p>
                  <CommandRow text={details.command} />
                </>
              )}
            </>
          )}
          {!mismatch && !couldNotDownload && (
            <>
              <p className="ib-sum">Or run the install script yourself:</p>
              <CommandRow text={details.command} />
            </>
          )}
        </>
      )}
      {error && <div className="ib-error">{error}</div>}
      <div className="ib-acts-row">
        <button type="button" className="ib-btn" onClick={onClose}>
          Close
        </button>
        <button type="button" className="ib-btn ib-pri" onClick={onRetry}>
          Try Again
        </button>
      </div>
    </Modal>
  );
}

// ───────────────────────────── What's new ─────────────────────────────

/** "Nov 8, 2026", from an ISO date. */
function releasedLong(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : monthDayYear(date);
}

const STABLE = /^\d+\.\d+\.\d+$/;

/**
 * Where the person stands relative to the release the page shows (the
 * heading's meta): on it, on a development build, behind it (with the
 * releases in between, which the meta jumps to in the panel), or past it.
 */
export type WhatsNewStanding =
  | { kind: 'current' }
  | { kind: 'dev' }
  | { kind: 'behind'; current: string; between: number }
  | { kind: 'ahead'; current: string };

/**
 * `versions`: the releases this computer knows of (the panel's rows); the
 * releases in between are counted from them and from the notes' own list of
 * skipped releases.
 */
export function whatsNewStanding(model: Pick<WhatsNewModel, 'version' | 'current' | 'skipped'>, versions: readonly string[] = []): WhatsNewStanding {
  if (!STABLE.test(model.current)) return { kind: 'dev' };
  if (model.current === model.version) return { kind: 'current' };
  if (newerThan(model.version, model.current)) {
    return { kind: 'behind', current: model.current, between: releasesBetween(model.current, model.version, [...versions, ...model.skipped.map((s) => s.version)]) };
  }
  return { kind: 'ahead', current: model.current };
}

/** The page's Update: only for the release it shows, and only while that release can be installed today. */
export function whatsNewCanUpdate(model: Pick<WhatsNewModel, 'version'> | null, update: InboxHealth['update']): boolean {
  return !!model && !!update && update.version === model.version && (update.state === 'available' || update.state === 'ready');
}

function Standing({ standing, onJump }: { standing: WhatsNewStanding; onJump: (() => void) | null }) {
  switch (standing.kind) {
    case 'current':
      return (
        <span className="ib-wn-st" data-whats-new-standing="current">
          <i className="ib-wn-dot ib-wn-d-yours" aria-hidden="true" />
          You&apos;re on this version
        </span>
      );
    case 'dev':
      return (
        <span className="ib-wn-st" data-whats-new-standing="dev">
          Development build
        </span>
      );
    case 'ahead':
      return (
        <span className="ib-wn-st" data-whats-new-standing="ahead">
          You have <span className="ib-wn-mono">{standing.current}</span>
        </span>
      );
    case 'behind':
      // Nothing known in between: the version alone. No row of yours to go to: the same words, not a link.
      if (standing.between === 0 || !onJump) {
        return (
          <span className="ib-wn-st" data-whats-new-standing="behind">
            You have <span className="ib-wn-mono">{standing.current}</span>
            {standing.between > 0 && ` · ${formatCount(standing.between)} ${standing.between === 1 ? 'release' : 'releases'} in between`}
          </span>
        );
      }
      return (
        <button type="button" className="ib-wn-st ib-wn-lk" data-whats-new-standing="behind" onClick={onJump}>
          You have <span className="ib-wn-mono">{standing.current}</span> · {formatCount(standing.between)} {standing.between === 1 ? 'release' : 'releases'} in between
        </button>
      );
  }
}

/** The panel shows beside the notes from this window width; under it, the bar's version picker opens the sheet. */
const PANEL_MEDIA = '(min-width: 1100px)';
function panelFits(): boolean {
  return typeof window.matchMedia === 'function' ? window.matchMedia(PANEL_MEDIA).matches : true;
}

/** Why the notes are not on the page (the What's new route's refusal). */
export interface WhatsNewError {
  message: string;
  /** `notes_unreachable`: GitHub could not be reached; `notes_not_found`: no source has them. */
  code: string | null;
  /** The release it was for: the page shows none of another release's (the one before a switch). */
  version?: string | null;
}

/**
 * The What's new page (design of record `.product/approved/inbox-whats-new-tldr/`,
 * round 2; the bar from `.product/approved/inbox-whats-new-header/`, variant
 * Toolbar): a sticky bar with the way back on the left (`‹ Inbox | What's
 * new`) and the release link and Update on the right; then "Plannotator
 * 0.28.53" with its date and where the person stands on one baseline, the
 * release's TL;DR, and its notes; beside them the releases panel, or a
 * version picker in the bar where it does not fit.
 */
export function WhatsNewPage({
  version: routeVersion,
  model: loaded,
  error,
  releases,
  update,
  onBack,
  onUpdate,
  onOpenRelease,
  onRetry,
  onTakeTour,
}: {
  /** The release the page shows (`#whats-new=0.28.53`); the model's when absent. */
  version?: string | null;
  model: WhatsNewModel | null;
  error: string | WhatsNewError | null;
  /** The releases panel's model; null while it loads (or when it could not be read). */
  releases?: WhatsNewReleasesModel | null;
  update: InboxHealth['update'];
  onBack: () => void;
  onUpdate: () => void;
  /** A release picked in the panel or the sheet. */
  onOpenRelease?: (version: string) => void;
  /** Try again, when GitHub could not be reached. */
  onRetry?: () => void;
  /**
   * The quiet line under the notes (approval "inbox-onboarding-tour",
   * returning users: no dialog): "New: a 2-minute tour…". The window passes
   * it while the tour was never taken. Absent: no line.
   */
  onTakeTour?: () => void;
}) {
  const version = routeVersion ?? loaded?.version ?? null;
  // The model of another release (the one before a switch) is never drawn under this one's heading.
  const model = loaded && (!version || loaded.version === version) ? loaded : null;
  const blocks = useMemo(() => parseMarkdownToBlocks(model?.notes ?? '', { frontmatter: false }), [model?.notes]);
  // The notes' images load from the copies the Inbox saved (never from GitHub:
  // the window's CSP allows only its own origin). One not saved is drawn as
  // its alt text in a quiet chip, never a broken image.
  const storedImages = useMemo(() => new Set(model?.images ?? []), [model?.images]);
  const modelVersion = model?.version;
  const resolveImage = useCallback(
    (src: string): ImageResolution | null => {
      if (/^(data|blob):/i.test(src)) return null;
      if (modelVersion && storedImages.has(src)) return { kind: 'src', src: whatsNewImageUrl(modelVersion, src) };
      return { kind: 'unavailable', title: 'This image is not saved on this computer. It is in the release on GitHub.' };
    },
    [modelVersion, storedImages],
  );
  const rows = releases?.releases ?? [];
  const row = (version && rows.find((r) => r.version === version)) || null;
  const current = model?.current ?? releases?.current ?? null;
  const released = releasedLong(model?.published_at ?? row?.published_at);
  const canUpdate = whatsNewCanUpdate(model, update);
  const standing = model ? whatsNewStanding(model, rows.map((r) => r.version)) : current && version ? whatsNewStanding({ version, current, skipped: [] }, rows.map((r) => r.version)) : null;
  const releaseUrl = model?.release_url ?? (version ? `https://github.com/backnotprop/plannotator/releases/tag/v${version}` : null);
  const err: WhatsNewError | null = typeof error === 'string' ? { message: error, code: null } : error && (!error.version || error.version === version) ? error : null;
  const missing = !model && err && (err.code === 'notes_unreachable' || err.code === 'notes_not_found');
  const loading = !model && !err && !!version;
  // Shown: this release's notes are looked at, so the Help menu's dots go (whatsNewSeen.ts). Not while they load, and
  // when they could not be fetched only for a release this window knows (the one it runs, its update, a panel row): a
  // mistyped `#whats-new=9.9.9` link would clear every release before it.
  const known = !!version && (version === current || version === update?.version || version === update?.current || rows.some((r) => r.version === version));
  useMarkWhatsNewSeen(model?.version ?? (err && err.code !== 'notes_not_found' && known ? version : null));

  const [sheet, setSheet] = useState<{ focus: string | null } | null>(null);
  const page = useRef<HTMLDivElement>(null);
  const panelScroll = useRef<HTMLDivElement>(null);
  // A switch to another release starts at its top.
  useEffect(() => {
    if (page.current) page.current.scrollTop = 0;
  }, [version]);
  // The panel is as tall as the pane under its bar: the pane's height, measured (--ib-wn-h).
  useEffect(() => {
    const el = page.current;
    if (!el || typeof ResizeObserver !== 'function') return;
    const measure = () => el.style.setProperty('--ib-wn-h', `${el.clientHeight}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const mine = current && rows.some((r) => r.version === current) ? current : null;
  const jumpToMine = mine
    ? () => {
        if (!panelFits()) {
          setSheet({ focus: mine });
          return;
        }
        const reduce = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        // The panel's list scrolls; the notes stay where they are.
        centerRow(panelScroll.current, mine, !reduce)?.focus({ preventScroll: true });
      }
    : null;
  const open = (next: string) => {
    if (next !== version) onOpenRelease?.(next);
  };
  return (
    <div className="ib-wn" aria-label="What's new" tabIndex={-1} data-whats-new-page={model?.version ?? version ?? ''} ref={page}>
      <div className="ib-wn-bar">
        <SidebarTrigger />
        <button type="button" className="ib-pback" onClick={onBack} data-whats-new-back="">
          <Icon name="chevL" size={16} />
          <span className="ib-pback-l">Inbox</span>
        </button>
        <span className="ib-wn-div" aria-hidden="true" />
        <span className="ib-wn-title">What&apos;s new</span>
        <div className="ib-wn-acts">
          {version && rows.length > 0 && (
            <button
              type="button"
              className="ib-wn-picker"
              aria-haspopup="dialog"
              aria-label={`Release ${version}. Show all releases`}
              onClick={() => setSheet({ focus: null })}
              data-whats-new-picker=""
            >
              <span className="ib-wn-mono">{version}</span>
              <Icon name="chevD" />
            </button>
          )}
          {releaseUrl && (
            <a className="ib-wn-gh" href={releaseUrl} target="_blank" rel="noopener noreferrer" data-whats-new-github="">
              <Icon name="github" />
              <span className="ib-wn-gh-l">GitHub</span>
              <span className="ib-sr"> release (opens in a new tab)</span>
            </a>
          )}
          {model && canUpdate && (
            <button type="button" className="ib-btn ib-pri" onClick={onUpdate} aria-label={`Update to ${model.version}`} data-whats-new-update="">
              <span>Update</span>
              {/* Dropped on the narrowest phones; the button's name keeps the version. */}
              <span className="ib-wn-to">to {model.version}</span>
            </button>
          )}
        </div>
      </div>
      <div className={rows.length > 0 ? 'ib-wn-grid ib-wn-has-panel' : 'ib-wn-grid'}>
        <div className="ib-wn-read">
          <div className="ib-wn-in">
            <header className="ib-wn-hero">
              <div className="ib-wn-hrow">
                <h1>
                  <span className="ib-wn-prod">Plannotator</span> <span className="ib-wn-v">{version ?? '…'}</span>
                </h1>
                {(released || standing) && (
                  <p className="ib-wn-meta">
                    {released && (
                      <span>
                        Released <span className="ib-wn-mono">{released}</span>
                      </span>
                    )}
                    {standing && <Standing standing={standing} onJump={jumpToMine} />}
                  </p>
                )}
              </div>
            </header>
            {model ? (
              <>
                {model.tldr && model.tldr.length > 0 ? <TldrLedger lines={model.tldr} /> : <div className="ib-wn-gap" />}
                {model.notes ? (
                  <div className="ib-body ib-wn-body">
                    <ImageResolverContext.Provider value={resolveImage}>
                      <Viewer
                        blocks={blocks}
                        markdown={model.notes}
                        annotations={NO_ANNOTATIONS}
                        onAddAnnotation={noop}
                        onSelectAnnotation={noop}
                        selectedAnnotationId={null}
                        mode="selection"
                        taterMode={false}
                        maxWidth={null}
                        stickyActions={false}
                        disableCodePathValidation
                        answerOnly
                        readOnly
                      />
                    </ImageResolverContext.Provider>
                  </div>
                ) : (
                  <p className="ib-sum">The release has no notes. They are on GitHub.</p>
                )}
                {onTakeTour && (
                  <p className="ib-wn-tour" data-whats-new-tour="">
                    New: a 2-minute tour of how we built the Inbox with the Inbox.{' '}
                    <button type="button" className="ib-lnk" onClick={onTakeTour}>
                      Take the tour
                    </button>
                  </p>
                )}
              </>
            ) : missing && version ? (
              <>
                <KnownLine row={row} loading={false} />
                <NotesMissing
                  version={version}
                  unreachable={err!.code === 'notes_unreachable'}
                  message={err!.message}
                  releaseUrl={releaseUrl!}
                  {...(onRetry && { onRetry })}
                />
              </>
            ) : err ? (
              <div className="ib-error">{err.message}</div>
            ) : loading ? (
              <>
                <KnownLine row={row} loading />
                <div className="ib-wn-loading" data-whats-new-loading="">
                  <p className="ib-wn-wait" role="status">
                    <span className="ib-wn-spin" aria-hidden="true" />
                    Getting the notes from GitHub
                  </p>
                  {[92, 84, 88, 36, 0, 70, 90, 82, 56].map((w, i) =>
                    w ? <span key={i} className="ib-wn-sk" style={{ width: `${w}%` }} /> : <span key={i} className="ib-wn-sk-gap" />,
                  )}
                </div>
              </>
            ) : null}
          </div>
        </div>
        {releases && rows.length > 0 && <ReleasesPanel releases={releases} showing={version} onOpen={open} scrollRef={panelScroll} />}
      </div>
      {sheet && releases && rows.length > 0 && (
        <ReleasesSheet releases={releases} showing={version} focusVersion={sheet.focus} onOpen={open} onClose={() => setSheet(null)} />
      )}
    </div>
  );
}


// ──────────────────────── Checking for updates is failing ────────────────────────

/** "can't check for updates since 9:14 AM (GitHub API rate-limited)", from the server's failing record. */
export function checkFailingWords(failing: UpdateCheckFailing): string {
  const day = dayWords(failing.since);
  const when = day === 'today' ? clockTime(failing.since) : day === 'yesterday' ? `yesterday ${clockTime(failing.since)}` : day;
  return `can't check for updates since ${when} (${failing.error})`;
}

/**
 * The command that updates without the check (the install script finds the
 * newest release by itself), shown wherever checking is failing.
 */
export function CheckFailingCommand({ command }: { command: string }) {
  return (
    <div className="ib-chkfail" data-update-check-failing="">
      <span>The install script finds the newest release by itself. To update now, run:</span>
      <CommandRow text={command} />
    </div>
  );
}

/**
 * The sidebar's quiet row while checking for updates has failed for hours
 * and no Update button shows: "Can't check for updates", opening Settings →
 * About, which says why and gives the command. Never the error colour.
 */
export function CheckFailingRow({ failing, onOpen }: { failing: UpdateCheckFailing; onOpen: () => void }) {
  return (
    <button type="button" className="ib-nav ib-quiet ib-rw-restart" data-update-check-failing-row="" onClick={onOpen}>
      <Icon name="info" />
      <span className="ib-rw-label">Can&apos;t check for updates</span>
      <span className="ib-sr">. {checkFailingWords(failing).replace(/^./, (c) => c.toUpperCase())}. Opens Settings, About.</span>
    </button>
  );
}

/** "today 2:57 PM", "yesterday 2:57 PM", "Oct 3": when something happened. */
function whenWords(iso: string): string {
  const day = dayWords(iso);
  return day === 'today' || day === 'yesterday' ? `${day} ${clockTime(iso)}` : day;
}

/**
 * "Can't check for updates since 9:14 AM (…) · last tried 2:50 PM": the
 * failing line as Settings → General and About both show it.
 */
function checkFailingStatus(failing: UpdateCheckFailing, details: UpdateDetails | null): string {
  const tried = details?.check.last_attempt_at ? ` · last tried ${whenWords(details.check.last_attempt_at)}` : '';
  return `${checkFailingWords(failing).replace(/^./, (c) => c.toUpperCase())}${tried}`;
}

/** A successful check this recent backs "Up to date". */
export const UP_TO_DATE_FRESH_MS = 24 * 60 * 60 * 1000;

/**
 * What the last checks say, in words that claim nothing they cannot back:
 * "Up to date" only after a recent successful check with checks on; else
 * checks off, failing for hours (with when it last tried), the last check
 * failed, when it last checked, or not checked yet. `news`: an update is
 * known or in progress, so never "Up to date".
 */
export function checkStatusWords(details: UpdateDetails | null, news: boolean, now: number = Date.now()): string {
  if (!details) return '';
  const check = details.check;
  if (!check.on) return 'Update checks are off';
  if (check.failing) return checkFailingStatus(check.failing, details);
  if (check.last_failed_at) return `Last check failed ${whenWords(check.last_failed_at)}${check.error ? ` (${check.error})` : ''}`;
  const ok = details.latest?.fetched_at ?? null;
  const okAt = ok ? Date.parse(ok) : NaN;
  if (ok && Number.isFinite(okAt) && now - okAt < UP_TO_DATE_FRESH_MS && okAt - now < 60_000) {
    return news ? `Checked ${whenWords(ok)}` : `Up to date · checked ${whenWords(ok)}`;
  }
  if (ok) return `Last checked ${whenWords(ok)}`;
  return 'Not checked yet';
}

// ───────────────────────────── Settings → General ─────────────────────────────

/**
 * Why update checks are off and how to turn them back on (null: they are on).
 * Off stops only the automatic checks: Check now and Update still work.
 */
export function checksOffWords(details: UpdateDetails | null): ReactNode {
  if (!details || details.check.on) return null;
  if (details.check.env === false)
    return (
      <>
        Update checks are off: this Inbox started with <code>PLANNOTATOR_UPDATE_CHECK=0</code>. Restart it without that to turn them back on.
      </>
    );
  return 'Update checks are off. Turn on "Tell me when a new version is out" in Settings → About to check again.';
}

/**
 * The first row of Settings → General (the owner, 2026-10-26: "the update
 * button to also show up in the general part of settings"): the version this
 * Inbox runs and the same action the sidebar's Update button offers, plus
 * Check now; the failing-check line with the install command when checking
 * fails.
 */
export function GeneralUpdateRow({
  version,
  details,
  update,
  restarting,
  checking,
  failing,
  onCheckNow,
  onUpdate,
  onWhatsNew,
}: {
  version: string;
  details: UpdateDetails | null;
  update: InboxHealth['update'];
  restarting: boolean;
  checking: boolean;
  failing: UpdateCheckFailing | null;
  onCheckNow: () => void;
  onUpdate: () => void;
  onWhatsNew: (version: string) => void;
}) {
  const known = details?.latest && newerThan(details.latest.version, version) ? details.latest.version : null;
  const busy = restarting || update?.state === 'updating';
  // Checks off: say why and how to turn them back on, under whatever the row offers.
  const off = version === 'dev' ? null : checksOffWords(details);
  let offLine = !!off;
  let status: ReactNode;
  if (version === 'dev') status = 'A development build';
  else if (restarting && update) status = `Restarting into ${update.version}…`;
  else if (update?.state === 'updating') status = `Installing ${update.version}…`;
  else if (update?.state === 'ready') status = `${update.version} is installed · restart to use it`;
  else if (update?.state === 'failed') status = `${update.version} didn't install`;
  else if (update?.state === 'available')
    status = (
      <>
        {update.version} is available ·{' '}
        <button type="button" className="ib-lnk" onClick={() => onWhatsNew(update.version)}>
          What&apos;s new
        </button>
      </>
    );
  else if (failing) status = checkFailingStatus(failing, details);
  else if (off) {
    // Nothing to offer: the reason is the status (a snoozed release still says it exists).
    offLine = false;
    status = (
      <>
        {known && `${known} is available · `}
        {off}
      </>
    );
  }
  // A newer release known but not offered (Remind me tomorrow): never "Up to date".
  else status = [checkStatusWords(details, !!known), known && `${known} is available`].filter(Boolean).join(' · ');
  const label = restarting
    ? 'Restarting…'
    : update?.state === 'updating'
      ? 'Updating…'
      : update?.state === 'failed'
        ? 'Update failed…'
        : update
          ? `Update to ${update.version}`
          : null;
  return (
    <section className="ib-sgroup ib-sgroup-first" data-settings-update="" data-update-state={restarting ? 'restarting' : (update?.state ?? (failing ? 'check-failing' : 'none'))} aria-label="Plannotator version">
      <div className="ib-card">
        <div className="ib-prow">
          <span className="ib-tile">
            <Icon name="inbox" />
          </span>
          <span className="ib-txt">
            <span className="ib-l">Plannotator {version}</span>
            <span className="ib-desc" data-general-update-status="">
              {status}
            </span>
            {offLine && (
              <span className="ib-desc" data-general-checks-off="">
                {off}
              </span>
            )}
          </span>
          <span className="ib-ctl">
            {label && (
              <button
                type="button"
                className={`ib-btn ib-sm${update?.state === 'failed' ? '' : ' ib-pri'}`}
                onClick={onUpdate}
                disabled={busy}
                data-general-update=""
              >
                {busy && <span className="ib-spin" aria-hidden="true" />}
                {label}
              </button>
            )}
            {!busy && (
              <button type="button" className="ib-btn ib-sm" onClick={onCheckNow} disabled={checking || version === 'dev'} data-general-check="">
                {checking ? 'Checking…' : 'Check now'}
              </button>
            )}
          </span>
        </div>
      </div>
      {failing && !update && details && <CheckFailingCommand command={details.command} />}
    </section>
  );
}

// ───────────────────────────── Settings → About ─────────────────────────────

/**
 * Settings → About (design of record `.product/approved/inbox-settings-tabs/`):
 * the version with its status, Check now, Update now when a release is
 * available, the update switches (with whether Claude Code and Pi sessions
 * reload an update by themselves, config.json `autoReload`), and where things
 * are on this computer.
 */
export function AboutBlock({
  version,
  details,
  switches,
  checking,
  error,
  onCheckNow,
  onToggle,
  update,
  onUpdate,
  onWhatsNew,
  where,
  updates = true,
  whatsNewRunning = false,
}: {
  /**
   * False until the settings are read: the block shows the version and
   * What's new in it, and no Update, Check now or update switch.
   */
  updates?: boolean;
  /**
   * A page over the tailnet: also a link to What's new in the
   * release this Inbox runs (none for a development build).
   */
  whatsNewRunning?: boolean;
  version: string;
  details: UpdateDetails | null;
  switches: UpdateSwitches | undefined;
  checking: boolean;
  error: string | null;
  onCheckNow: () => void;
  onToggle: (change: { update_check?: boolean; auto_update?: boolean; auto_reload?: boolean }) => void;
  /** The sidebar's update state: Update now while a release is available, ready or failed. */
  update?: InboxHealth['update'];
  onUpdate?: () => void;
  onWhatsNew?: (version: string) => void;
  /** "Where things are": the data folder and the MCP address and command. */
  where?: { data: string; mcpUrl: string; mcpCommand: string } | null;
}) {
  const latest = details?.latest;
  const failing = details?.check.failing ?? null;
  // What is happening with the version, beside what the checks say (checkStatusWords).
  let status = '';
  if (version === 'dev') status = 'a development build';
  else if (details?.update?.state === 'updating') status = `installing ${details.update.version}`;
  else if (details?.update?.state === 'ready') status = `${details.update.version} is installed; restart to use it`;
  else if (latest && newerThan(latest.version, version)) status = `${latest.version} is available`;
  const checked = version === 'dev' ? 'not checked' : checkStatusWords(details, status !== '');
  const checks = switches?.update_check;
  const auto = switches?.auto_update;
  const reload = switches?.auto_reload;
  const autoSupported = details?.auto_update.supported ?? false;
  const available = update?.version ?? (latest && newerThan(latest.version, version) ? latest.version : null);
  const updateLabel = update?.state === 'ready' ? 'Restart to update' : update?.state === 'failed' ? 'Update failed…' : 'Update now';
  const locked = (checks?.env !== null && checks?.env !== undefined) || (auto?.env !== null && auto?.env !== undefined);
  // The running release's notes; a development build has none to name.
  const running = whatsNewRunning && onWhatsNew && STABLE.test(version) ? version : null;
  if (!updates) {
    return (
      <>
        <section className="ib-sgroup ib-sgroup-first" data-settings-about="tailnet" aria-label="Version">
          <div className="ib-card">
            <div className="ib-prow">
              <span className="ib-tile">
                <Icon name="inbox" />
              </span>
              <span className="ib-txt">
                <span className="ib-l">Plannotator {version}</span>
                {running && (
                  <span className="ib-desc">
                    <button type="button" className="ib-lnk" data-about-whats-new={running} onClick={() => onWhatsNew!(running)}>
                      What&apos;s new in {running}
                    </button>
                  </span>
                )}
              </span>
            </div>
          </div>
        </section>
        <AboutPrivacy />
        {where && <AboutWhere where={where} />}
      </>
    );
  }
  return (
    <>
      <section className="ib-sgroup ib-sgroup-first" data-settings-about="" aria-label="Version and updates">
        <div className="ib-card">
          <div className="ib-prow">
            <span className="ib-tile">
              <Icon name="inbox" />
            </span>
            <span className="ib-txt">
              <span className="ib-l">
                Plannotator {version}
                {available && update?.state !== 'updating' && <span className="ib-chip ib-chip-pri">{available} is available</span>}
              </span>
              <span className="ib-desc" data-update-status="">
                {[checked, status]
                  .filter(Boolean)
                  .join(' · ')
                  .replace(/^./, (first) => first.toUpperCase())}
                {available && onWhatsNew && (
                  <>
                    {' · '}
                    <button type="button" className="ib-lnk" onClick={() => onWhatsNew(available)}>
                      What&apos;s new in {available}
                    </button>
                  </>
                )}
                {running && (
                  <>
                    {' · '}
                    <button type="button" className="ib-lnk" data-about-whats-new={running} onClick={() => onWhatsNew!(running)}>
                      What&apos;s new in {running}
                    </button>
                  </>
                )}
              </span>
            </span>
            <span className="ib-ctl">
              {update && onUpdate && (
                <button type="button" className="ib-btn ib-sm ib-pri" onClick={onUpdate} disabled={update.state === 'updating'} data-about-update="">
                  {update.state === 'updating' ? 'Updating…' : updateLabel}
                </button>
              )}
              <button type="button" className="ib-btn ib-sm" onClick={onCheckNow} disabled={checking || version === 'dev'}>
                {checking ? 'Checking…' : 'Check now'}
              </button>
            </span>
          </div>
          <div className="ib-prow">
            <span className="ib-txt">
              <span className="ib-l" id="ib-upd-check">
                Tell me when a new version is out
              </span>
              <span className="ib-desc">Every few minutes, from this computer</span>
            </span>
            <span className="ib-ctl">
              <button
                type="button"
                role="switch"
                className="ib-sw"
                aria-checked={checks?.on ?? true}
                aria-labelledby="ib-upd-check"
                disabled={!checks || checks.env !== null}
                onClick={() => onToggle({ update_check: !(checks?.on ?? true) })}
              />
            </span>
          </div>
          <div className="ib-prow">
            <span className="ib-txt">
              <span className="ib-l" id="ib-upd-auto">
                Keep Plannotator up to date
              </span>
              <span className="ib-desc">
                {!autoSupported ? 'Only for the binary the install script manages' : checks && !checks.on ? 'Needs update checks' : 'Installs new versions automatically'}
              </span>
            </span>
            <span className="ib-ctl">
              <button
                type="button"
                role="switch"
                className="ib-sw"
                aria-checked={auto?.on ?? false}
                aria-labelledby="ib-upd-auto"
                disabled={!auto || auto.env !== null || !autoSupported || (checks !== undefined && !checks.on)}
                onClick={() => onToggle({ auto_update: !(auto?.on ?? false) })}
              />
            </span>
          </div>
          <div className="ib-prow">
            <span className="ib-txt">
              <span className="ib-l" id="ib-upd-reload">
                Reload sessions after an update
              </span>
              <span className="ib-desc">Idle Pi sessions, and Claude Code sessions with the Inbox tool, reload by themselves. Off: you get a note and reload when you choose.</span>
            </span>
            <span className="ib-ctl">
              <button
                type="button"
                role="switch"
                className="ib-sw"
                aria-checked={reload?.on ?? true}
                aria-labelledby="ib-upd-reload"
                disabled={!reload}
                onClick={() => onToggle({ auto_reload: !(reload?.on ?? true) })}
              />
            </span>
          </div>
        </div>
        <div className="ib-note">
          <Icon name="info" />
          {locked
            ? checks?.env !== null && checks?.env !== undefined
              ? `PLANNOTATOR_UPDATE_CHECK is set in this Inbox's environment, so update checks are ${checks.env ? 'on' : 'off'}. Restart the Inbox without it to change that.${checks.env ? '' : ' Check now and Update still work.'}`
              : `PLANNOTATOR_AUTO_UPDATE is set in this Inbox's environment, so automatic updates are ${auto?.env ? 'on' : 'off'}.`
            : 'Update checks off: no request to GitHub at all. Check now always asks.'}
        </div>
        {failing && details && <CheckFailingCommand command={details.command} />}
        {error && <div className="ib-error">{error}</div>}
      </section>
      <AboutPrivacy />
      {where && <AboutWhere where={where} />}
    </>
  );
}

/**
 * The daily ping (packages/shared/daily-ping.ts) and the usage totals
 * (packages/shared/usage-report.ts), in words, with the usage totals' switch
 * and "See what's sent" (AboutUsage). The ping has no switch: NO_ANON_PING
 * turns off both.
 */
function AboutPrivacy() {
  return (
    <section className="ib-sgroup" aria-labelledby="ib-g-privacy" data-settings-privacy="">
      <h2 id="ib-g-privacy">Privacy</h2>
      <AboutUsage />
      <p>
        Once a day, each Plannotator tool you use (Inbox, plan review, code review, annotate, last) sends one anonymous ping: the tool&apos;s name, the
        version, and how many weeks since this computer first used Plannotator. With usage totals on, Plannotator also sends, a while later, which features
        were on during a finished day, which of the Inbox&apos;s buttons and menu items were used (only whether, never how often or on what), how the
        Inbox is set to look (row options, text size, theme mode, whether the sidebar was customized, and which list views were chosen), and roughly
        how much each was used, as counts like &quot;2-5&quot;. There&apos;s no ID and nothing about you or your work:
        no names, titles, tags, paths, searches or messages. Our server keeps only daily totals. It helps us see how many people use Plannotator and where to
        put our effort.
      </p>
      <p>
        To turn usage totals off, use the switch above or set <code>DO_NOT_TRACK=1</code>. To turn off both the ping and usage totals, set{' '}
        <code>NO_ANON_PING=1</code>. Restart Plannotator after changing an environment variable.{' '}
        <a className="ib-lnk" href="https://plannotator.ai/privacy" target="_blank" rel="noreferrer">
          Privacy policy
        </a>
      </p>
    </section>
  );
}

function AboutWhere({ where }: { where: { data: string; mcpUrl: string; mcpCommand: string } }) {
  return (
    <section className="ib-sgroup" aria-labelledby="ib-g-where">
      <h2 id="ib-g-where">Where things are</h2>
      <div className="ib-card">
        <div className="ib-prow">
          <span className="ib-txt">
            <span className="ib-l">Data</span>
            <span className="ib-desc">
              <code>{where.data}</code>
            </span>
          </span>
        </div>
        <div className="ib-prow">
          <span className="ib-txt">
            <span className="ib-l">MCP for other agents</span>
            <span className="ib-desc">
              <code>{where.mcpUrl}</code> · or the command <code>{where.mcpCommand}</code>
            </span>
          </span>
        </div>
      </div>
    </section>
  );
}
