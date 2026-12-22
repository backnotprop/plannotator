/**
 * A launched Claude Code session's permission prompt, drawn as its own framed
 * object in the thread (approval "inbox-permission-prompt", .product/approved/):
 * a header naming the runtime and its live status with Stop (it replaces the
 * run line while the session waits), the action, the exact request, and the
 * answers in its own footer. Answered, it shrinks in place to one quiet line that says what happened.
 *
 * Every answer is the question's own choice label, picked and sent as a reply
 * (the Inbox reads it by exact label and hands the hook only the choice; the
 * hook builds the decision from its own event). Nothing here decides anything.
 * No keyboard shortcuts: Allow once takes focus when the prompt is the newest
 * item and nothing else has focus, so Enter answers it; the answers ignore any
 * activation for `ARM_MS` after the card appears or takes focus (a browser
 * security dialog's delay), so a stray or second Enter never allows a prompt
 * the person has not seen.
 *
 * Display labels are separate from the exact choices. A handoff ends the
 * hook with no decision. Only the agent can accept the next confirmation.
 */

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  INBOX_PERMISSION_ALLOW_ONCE,
  INBOX_PERMISSION_AUTO,
  INBOX_PERMISSION_DENY,
  INBOX_PERMISSION_FULL,
  INBOX_PERMISSION_SESSION_PREFIX,
  INBOX_PERMISSION_TERMINAL,
  INBOX_PERMISSION_TIMED_OUT,
  inboxPermissionCodeSpans,
  inboxPermissionHandoffWords,
  inboxPermissionCommandSummary,
  readInboxPermissionBody,
  type InboxPermissionBody,
} from '@plannotator/core/inbox-permission';
import { isPermissionAlwaysLabel, PERMISSION_ALWAYS_PREFIX } from '@plannotator/core/inbox-permission-scope';
import { inboxAgentName, inboxRunInRex, type InboxMessageWire, type InboxQuestion, type InboxRun } from '@plannotator/core/inbox-types';
import type { QuestionAnswer } from '@plannotator/core/question-block';
import { InboxHeldError, inboxApi } from '../api';
import { useAgentPlace } from '../agents/placeMark';
import { onThisComputer } from '../onThisComputer';
import { AuthorMark, Icon } from '../icons';
import { showInRex, useRexShowNote } from '../data/actions/rexShow';
import { whenTime } from '../format';
import { newUuid } from '../uuid';
import { useMinuteClock } from './Undelivered';
import { useHeldWrite } from './heldWrite';
import { copyTextToClipboard } from '@plannotator/ui/utils/clipboard';
import { holdsImeEscape, isImeCompositionKey } from '@plannotator/ui/utils/commentSubmitKey';

/** How long the answers ignore activation after the card appears or takes focus (not from a pointer). */
export const ARM_MS = 600;

type Outcome = 'once' | 'always' | 'session' | 'auto' | 'full' | 'deny' | 'terminal' | 'withdrawn' | 'closed';
/** Where the session runs. `opens`: the Inbox there can bring its window to the front; otherwise Copy is the way in. */
export type PermissionTerminal = { launch: string; rex: boolean; opens: boolean; copyAttach: (() => void) | null };
type Kind = 'bash' | 'file' | 'fetch' | 'search' | 'other';

/** A label with its inline code as code, read exactly as Markdown reads it (``echo `id` `` stays "echo `id`"). */
function Ticks({ text }: { text: string }) {
  return <>{inboxPermissionCodeSpans(text).map((part, i) => (part.code ? <code key={i}>{part.text}</code> : <span key={i}>{part.text}</span>))}</>;
}

const upFirst = (text: string) => (text.startsWith('`') ? text : text.charAt(0).toUpperCase() + text.slice(1));
/**
 * The agent that asks, as its question's author names it ("Claude Code", "Codex"); Claude Code for a question
 * with no name. `short`: as the deny field addresses it ("Claude" for Claude Code, else the same name).
 */
const agentNameOf = (author: InboxMessageWire['author'], short = false) => {
  const named = inboxAgentName(author);
  const name = named === 'An agent' ? 'Claude Code' : named;
  return short && name === 'Claude Code' ? 'Claude' : name;
};
/** "Claude Code wants to write a file" → "write a file". */
const wantsOf = (prompt: string) => prompt.replace(/^.*? wants to /, '');
function kindOf(prompt: string): Kind {
  const wants = wantsOf(prompt);
  if (wants === 'run a command') return 'bash';
  if (/^(write|create|overwrite|edit|read) a file$|^edit a notebook$/.test(wants)) return 'file';
  if (wants === 'open a web page') return 'fetch';
  if (wants === 'search the web') return 'search';
  return 'other';
}
/** A path inside the session's folder, as the folder sees it. */
const rel = (path: string, folder: string | null) => (folder && path.startsWith(`${folder}/`) ? path.slice(folder.length + 1) : path);

/** The session choice: the one label that is none of the fixed ones. */
const sessionLabelOf = (labels: string[]) =>
  labels.find((l) => l !== INBOX_PERMISSION_ALLOW_ONCE && l !== INBOX_PERMISSION_DENY && l !== INBOX_PERMISSION_AUTO && l !== INBOX_PERMISSION_FULL && l !== INBOX_PERMISSION_TERMINAL && !isPermissionAlwaysLabel(l)) ?? null;
/** "Always allow … in <repo>": kept in the person's rules (inbox-permission-scope.ts). */
const alwaysLabelOf = (labels: string[]) => labels.find(isPermissionAlwaysLabel) ?? null;

function outcomeOf(q: InboxQuestion, labels: string[]): Outcome | null {
  if (q.state === 'superseded') return 'withdrawn';
  if (q.state === 'closed') return 'closed';
  if (q.state !== 'sent') return null;
  const picked = q.answer && !q.answer.skipped && q.answer.selected.length === 1 ? q.answer.selected[0] : undefined;
  if (picked === INBOX_PERMISSION_ALLOW_ONCE) return 'once';
  if (picked && picked === alwaysLabelOf(labels)) return 'always';
  if (picked === INBOX_PERMISSION_AUTO) return 'auto';
  if (picked === INBOX_PERMISSION_FULL) return 'full';
  if (picked === INBOX_PERMISSION_TERMINAL) return 'terminal';
  if (picked && picked === sessionLabelOf(labels)) return 'session';
  return 'deny';
}

/** The request in one line, for the answered record: the command's first line, the path, the link. */
function whatOf(read: InboxPermissionBody, title: string): string {
  if (!read.detail) return title;
  if (read.detail.on === 'line') return rel(read.detail.text, read.folder);
  return read.detail.text.split('\n')[0] ?? title;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** A file's facts over its lines: whether it is new or replaced, or what a change removes and adds. */
function factsOf(kind: NonNullable<InboxPermissionBody['preview']>['kind'], lines: string[]): string {
  const count = plural(lines.length, 'line', 'lines');
  if (kind === 'new') return `New file, ${count}`;
  if (kind === 'overwrite') return `Replaces the whole file, ${count}`;
  if (kind === 'write' || kind === 'cell') return count;
  const changes = `${lines.filter((l) => l.startsWith('-')).length} removed, ${lines.filter((l) => l.startsWith('+')).length} added`;
  return kind === 'diff-all' ? `${changes}, every occurrence` : changes;
}

/** A link exactly as sent, wrapped, never shortened or cleaned; its host stressed only when the text starts with it, and named on its own line when it does not. */
function Link({ text }: { text: string }) {
  let origin: string | null = null;
  let host: string | null = null;
  try {
    const url = new URL(text);
    origin = `${url.protocol}//${url.host}`;
    host = url.host;
  } catch {
    // Shown as it is.
  }
  const prefixed = origin !== null && text.startsWith(origin) && (text.length === origin.length || /[/?#]/.test(text.charAt(origin.length)));
  return (
    <>
      <div className="pc-code pc-url" data-perm-url="">
        {prefixed ? (
          <>
            <span className="pc-strong">{origin}</span>
            <span className="pc-dim">{text.slice(origin!.length)}</span>
          </>
        ) : (
          text
        )}
      </div>
      {!prefixed && host !== null && (
        <p className="pc-why" data-perm-host="">
          Host: <span className="pc-path pc-strong">{host}</span>
        </p>
      )}
    </>
  );
}

/** Only the request unfolds. Reading or copying never touches the answer. */
function Command({ read, expanded, projectFolder }: { projectFolder?: string; read: InboxPermissionBody; expanded: boolean }) {
  const [open, setOpen] = useState(expanded);
  const [copied, setCopied] = useState<boolean | null>(null);
  useEffect(() => {
    if (copied === null) return;
    const timer = setTimeout(() => setCopied(null), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  const { start, hidden, purpose, effects, uncertainty } = inboxPermissionCommandSummary(read);
  const command = read.detail?.text ?? '';
  return (
    <>
      {!expanded && (
        <button type="button" className="pc-command" data-perm-command="" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className="pc-command-text">
            <span className="pc-command-line">
              <code className="pc-title" dir="ltr">{start}</code>
              {!open && hidden && <span className="pc-more-lines">{hidden}</span>}
              {read.folder !== projectFolder && <span className="pc-where">{read.folder ? <>in <code>{read.folder}</code></> : 'Folder unknown'}</span>}
            </span>
            <span className="pc-unknown">
              {effects.length > 0 && <span className="pc-effects" data-perm-unsandboxed={read.unsandboxed || undefined}>{effects.join(' · ')}</span>}
              {effects.length > 0 && uncertainty && ' · '}{uncertainty}
            </span>
            {purpose && <span className="pc-agent-words">Agent says “<bdi>{purpose}</bdi>”</span>}
          </span>
          <Icon name={open ? 'chevD' : 'chevR'} size={15} />
        </button>
      )}
      {open && (
        <div className="pc-file pc-script">
          <div className="pc-file-head">
            <span className="pc-path">{read.folder || 'Command'}</span>
            <button type="button" className="pc-copy" aria-label="Copy command" onClick={async () => setCopied(await copyTextToClipboard(command))}>
              <Icon name={copied ? 'check' : 'copy'} size={14} />
              <span aria-live="polite">{copied === null ? 'Copy' : copied ? 'Copied' : 'Copy failed'}</span>
            </button>
          </div>
          <pre className="pc-code" data-perm-detail="" tabIndex={0}><code>{command}</code></pre>
        </div>
      )}
    </>
  );
}

/** The exact request: a command with its purpose and folder, a file's content or change, a link and what Claude looks for, and anything else in the input. */
function RequestBody({ read, kind, phone, projectFolder, expanded = false }: { projectFolder?: string; read: InboxPermissionBody; kind: Kind; phone: boolean; expanded?: boolean }) {
  const [all, setAll] = useState(false);
  const { detail, preview, purpose, folder, leftover, unsandboxed, linksTo } = read;
  // The path is a symbolic link: the write goes where it points.
  const link = linksTo && (
    <p className="pc-links-to" data-perm-links-to="">
      Links to <span className="pc-path">{linksTo}</span>
    </p>
  );
  const rest = leftover && (
    <>
      <p className="pc-why">Also in the request:</p>
      <pre className="pc-code" data-perm-leftover="">
        <code>{leftover}</code>
      </pre>
    </>
  );
  if (preview && detail?.on === 'line') {
    const lines = preview.text.split('\n');
    const cap = phone ? 8 : 10;
    const diff = preview.kind === 'diff' || preview.kind === 'diff-all';
    const path = rel(detail.text, folder);
    const cut = path.lastIndexOf('/') + 1;
    let n = 0;
    return (
      <>
        <div className="pc-file" data-perm-file="">
          <div className="pc-file-head">
            <span className="pc-path">
              <span className="pc-dim">{path.slice(0, cut)}</span>
              <span className="pc-strong">{path.slice(cut)}</span>
            </span>
            <span className="pc-facts">{factsOf(preview.kind, lines)}</span>
          </div>
          {link}
          <pre className="pc-lines">
            {(all ? lines : lines.slice(0, cap)).map((line, i) =>
              diff && line.startsWith('@@ ') ? (
                <span key={i} className="pc-hunk" data-perm-hunk="">
                  {line.slice(3)}
                </span>
              ) : (
                <span key={i} className="pc-line" data-sign={diff ? line[0] : undefined}>
                  <span className="pc-ln" aria-hidden="true">
                    {++n}
                  </span>
                  <code>{(diff ? line.slice(1) : line) || ' '}</code>
                </span>
              ),
            )}
          </pre>
          {lines.length > cap && (
            <button type="button" className="pc-more" onClick={() => setAll((a) => !a)} aria-expanded={all}>
              {all ? 'Show less' : `Show ${plural(lines.length - cap, 'more line', 'more lines')}`}
            </button>
          )}
        </div>
        {rest}
      </>
    );
  }
  if (!detail) return rest || null;
  if (kind === 'bash') return <><Command read={read} projectFolder={projectFolder} expanded={expanded} />{rest}</>;
  if (kind === 'fetch' && detail.on === 'line') {
    return (
      <>
        <Link text={detail.text} />
        {purpose && (
          <p className="pc-why">
            Looking for: <span className="pc-strong">{purpose}</span>
          </p>
        )}
        {rest}
      </>
    );
  }
  return (
    <>
      {unsandboxed && (
        <p className="pc-warn" data-perm-unsandboxed="">
          <Icon name="warn" size={14} /> Runs outside the sandbox
        </p>
      )}
      <pre className="pc-code" data-perm-detail="">
        <code>{detail.on === 'line' && kind === 'file' ? rel(detail.text, folder) : detail.text}</code>
      </pre>
      {link}
      {rest}
    </>
  );
}

/** Deny with a reason: a field in place; Enter or "Deny and send" sends it, Escape goes back. */
function Reason({ who, busy, onDeny, onCancel }: { who: string; busy: boolean; onDeny: (reason: string) => void; onCancel: () => void }) {
  const [text, setText] = useState('');
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <div className="pc-reason" data-perm-reason="">
      <textarea
        ref={ref}
        rows={2}
        value={text}
        placeholder={`Tell ${who} what to do instead`}
        aria-label={`Why you deny this, for ${who}`}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (holdsImeEscape(e)) return;
          if (e.key === 'Enter' && !e.shiftKey && !isImeCompositionKey(e) && text.trim()) {
            e.preventDefault();
            onDeny(text.trim());
          }
          if (e.key === 'Escape') onCancel();
        }}
      />
      <div className="pc-acts">
        <button type="button" className="ib-btn ib-ghost" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="ib-btn" disabled={busy || !text.trim()} onClick={() => onDeny(text.trim())} data-perm-deny-send="">
          Deny and send
        </button>
      </div>
    </div>
  );
}

/** The answered (or withdrawn) prompt: one framed line in the same place; open it to see the request again. */
/** The asking agent's icon. A prompt is signed with an id of its own (`inboxPermissionSession`): where the agent runs is found by the session in it. */
function AskerMark({ author }: { author: InboxMessageWire['author'] }) {
  const session = author.kind === 'agent' ? author.session : null;
  return <AuthorMark author={author} noStatus place={useAgentPlace(session?.startsWith(INBOX_PERMISSION_SESSION_PREFIX) ? session.slice(INBOX_PERMISSION_SESSION_PREFIX.length) : session)} />;
}

function Record({ message, q, outcome, read, title, time, kind, followUp, run, terminal, openFailed }: { openFailed: boolean; message: InboxMessageWire; q: InboxQuestion; outcome: Outcome; read: InboxPermissionBody; title: string; time: string; kind: Kind; followUp: string | null; run: InboxRun | null; terminal: PermissionTerminal | null }) {
  const [open, setOpen] = useState(false);
  const labels = q.choices.map((c) => c.label);
  const who = q.picked_by?.name || 'You';
  const rex = terminal?.rex || inboxRunInRex(run);
  const session = message.author.kind === 'agent' ? message.author.session?.slice(INBOX_PERMISSION_SESSION_PREFIX.length) : null;
  const showError = useRexShowNote(session ?? '');
  const verb =
    outcome === 'once' ? `${who} approved`
    : outcome === 'session' ? `${who} approved for this session`
    : outcome === 'always' ? `${who} allowed from now on`
    : outcome === 'auto' ? `${who} approved and switched to Auto mode`
    : outcome === 'full' ? `${who} approved and switched to Full permissions`
    : outcome === 'deny' ? `${who} denied`
    : outcome === 'terminal' ? inboxPermissionHandoffWords(who, rex)
    : outcome === 'closed' ? 'Not answered'
    : (followUp ?? 'No longer waiting').replace(/\.$/, '');
  const notOpened = outcome === 'terminal' && openFailed;
  // The checklist's marks for a finished item, in place of the agent's: a tick, a cross for a no, a dashed ring for none.
  const mark = outcome === 'deny' || (outcome === 'withdrawn' && followUp === INBOX_PERMISSION_TIMED_OUT) ? 'x' : outcome === 'closed' || (outcome === 'withdrawn' && !followUp) ? null : 'check';
  const reason = outcome === 'deny' ? (q.answer?.other?.trim() || q.answer?.note?.trim() || null) : null;
  const command = kind === 'bash' ? inboxPermissionCommandSummary(read) : null;
  const kept = outcome === 'always' ? alwaysLabelOf(labels)?.slice(PERMISSION_ALWAYS_PREFIX.length) ?? null : null;
  return (
    <section className="pc-card pc-rec" data-perm-record={outcome} aria-label={`${agentNameOf(message.author)}: ${title}`}>
      <button type="button" className="pc-rec-line" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className="pc-rec-mark" data-mark={mark ?? 'none'} aria-hidden="true">{mark && <Icon name={mark} size={10} />}</span>
        <span className="pc-rec-verb">{verb}</span>{' '}
        <span className="pc-rec-what" data-kept={kept ? '' : undefined}>{kept ? <Ticks text={kept} /> : command ? <code dir="ltr">{command.start}</code> : whatOf(read, title)}</span>
        {!kept && command?.hidden && <span className="pc-more-lines">{command.hidden}</span>}
        <span className="pc-sp" />
        <span className="pc-time">{q.picked_at && q.state === 'sent' ? whenTime(q.picked_at) : time}</span>
        <Icon name={open ? 'chevD' : 'chevR'} size={14} />
      </button>
      {outcome === 'terminal' && rex && showError && <p className="pc-rec-reason" role="status">{showError} Check the Claude Code tab in Rex.</p>}
      {notOpened && (
        <p className="pc-rec-reason pc-term">
          <span role="status">Terminal did not open.</span>
          {terminal?.copyAttach && run?.state !== 'waiting_terminal' && <button type="button" className="pc-link" onClick={terminal.copyAttach} data-perm-attach="">Copy attach command</button>}
        </p>
      )}
      {open && (
        <div className="pc-body">
          <p className="pc-title">{agentNameOf(message.author)} asked</p>
          {reason && <p className="pc-title">You said: “{reason}”</p>}
          {outcome === 'session' && <p className="pc-title"><Ticks text={sessionLabelOf(labels) ?? ''} /></p>}
          {outcome === 'terminal' && <p className="pc-title" data-perm-handoff="">Confirmation was left to Claude Code{rex ? ' in Rex' : ' in Terminal'}.</p>}
          {command?.purpose && <p className="pc-agent-words">Agent says “<bdi>{command.purpose}</bdi>”</p>}
          <p className="pc-title">{command?.effectLine ?? title}</p>
          <RequestBody read={read} kind={kind} phone={false} expanded />
        </div>
      )}
    </section>
  );
}

export function PermissionCard({
  message,
  projectFolder,
  time,
  run,
  phone,
  newest,
  arrived,
  followUp,
  terminal,
  fullUsed,
  machine = null,
  onChanged,
}: {
  message: InboxMessageWire;
  projectFolder?: string;
  time: string;
  /** The launched thread's run line: the header's status and Stop while the session waits on this prompt. */
  run: InboxRun | null;
  phone: boolean;
  /** The prompt is the thread's newest item: Allow once takes focus. */
  newest: boolean;
  /** The prompt came after the thread opened (not among the messages it opened with): only then may Allow once take focus. */
  arrived: boolean;
  /** The follow-up that withdrew it ("Answered in Terminal."), or null. */
  followUp: string | null;
  /** Where the host takes its own decision. A linked terminal may only have an attach command. */
  terminal: PermissionTerminal | null;
  /** The session already switched to Full permissions from an earlier prompt: no confirm again. */
  fullUsed: boolean;
  /** Another machine's thread (remote launch): its Stop goes there, and Claude's own dialog is on that machine's screen. */
  machine?: { id: string; name: string } | null;
  onChanged: () => void | Promise<void>;
}) {
  const q = message.questions?.[0] ?? null;
  const read = readInboxPermissionBody(message.body);
  const prompt = q?.prompt ?? '';
  const title = upFirst(wantsOf(prompt));
  const kind = kindOf(prompt);
  const labels = q?.choices.map((c) => c.label) ?? [];
  const session = sessionLabelOf(labels);
  const always = alwaysLabelOf(labels);
  const fullOn = labels.includes(INBOX_PERMISSION_FULL);
  // The wire label stays as saved on the prompt, including older prompts.
  const toTerminal = labels.includes(INBOX_PERMISSION_TERMINAL);
  const terminalOnly = toTerminal && !labels.includes(INBOX_PERMISSION_ALLOW_ONCE);
  const waiting = q?.state === 'open' || q?.state === 'picked';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const held = useHeldWrite(setError); // an answer held for the thread's linked computer: a status until it confirms
  // Stop's own failure: its own line, so it never takes the place of an answer's status while that is on its way.
  const [stopError, setStopError] = useState<string | null>(null);
  const [mode, setMode] = useState<'answers' | 'reason' | 'confirmFull'>('answers');
  const [stopping, setStopping] = useState(false);
  const [openFailed, setOpenFailed] = useState(false);
  const onceRef = useRef<HTMLButtonElement>(null);
  const live = waiting && run?.state === 'waiting_answer';
  const now = useMinuteClock(waiting);
  const since = live ? run?.since : message.created_at;
  // Nothing under a minute (never "1 min" a few seconds in).
  const minutes = since ? Math.floor((now - Date.parse(since)) / 60_000) : null;

  // The answers arm `ARM_MS` after the card appears, and again after it takes focus from anything but a pointer.
  const armedAt = useRef(Date.now());
  const pointerAt = useRef(0);
  const [armed, setArmed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const arm = () => {
    armedAt.current = Date.now();
    setArmed(false);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setArmed(true), ARM_MS);
  };
  useEffect(() => {
    arm();
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [message.id]);
  const ready = () => Date.now() - armedAt.current >= ARM_MS;

  // Newest and waiting, arrived while the thread was open, and nothing has focus: Allow once takes it, so Enter
  // answers it, with the answers brought into view (never a button out of sight). Never taken from a control the
  // person is on. A card already there when the thread opens never takes focus (`arrived` false): opening a thread
  // focuses nothing (Reply included), so the page body alone could not tell an open from an arrival.
  useEffect(() => {
    if (!newest || !waiting || !arrived) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        const button = onceRef.current;
        const active = document.activeElement;
        if (!button || (active && active !== document.body)) return;
        button.focus({ preventScroll: true, focusVisible: false } as FocusOptions);
        (button.closest('footer') ?? button).scrollIntoView?.({ block: 'nearest' });
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [newest, waiting, arrived, message.id]);

  if (!q) return null;
  const outcome = outcomeOf(q, labels);
  // A window opens for the press itself. An answer that was held and arrives later opens nothing.
  const rex = terminal?.rex || inboxRunInRex(run);
  const place = rex ? 'Rex' : 'Terminal';
  const on = machine ? ` on ${machine.name}` : '';
  const safety = terminalOnly || !!read.note;
  const here = !machine && onThisComputer();
  const handoffLabel = terminal?.opens ? `Answer in ${place}${on}` : `Answer in Claude Code${on}`;
  const showDialog = () => {
    if (!terminal?.opens) return;
    if (rex) {
      const session = message.author.kind === 'agent' && message.author.session?.slice(INBOX_PERMISSION_SESSION_PREFIX.length);
      if (session) showInRex(session, undefined, machine?.id ?? null, true);
    } else void inboxApi.launchOpen(terminal.launch, machine?.id ?? null).then(() => onChanged(), () => setOpenFailed(true));
  };
  if (outcome) return <Record message={message} q={q} outcome={outcome} read={read} title={title} time={time} kind={kind} followUp={followUp} run={run} terminal={terminal} openFailed={openFailed} />;

  /** One answer: the question's own label (or a Deny with words), picked and sent. Unsent-only: a stale window never reopens it. */
  const answer = async (label: string | null, reason?: string, confirmFull = false): Promise<boolean> => {
    // One answer at a time (the reason's Enter is no button): a second while one is on its way would pick again.
    if (busy) return false;
    setBusy(true);
    setError(null);
    setStopError(null);
    const picked: QuestionAnswer = { v: 1, key: q.key, kind: 'single', prompt: q.prompt, selected: label ? [label] : [], ...(reason ? { other: reason } : {}) };
    const revisionIn = (saved: unknown) => ((saved as { questions?: InboxQuestion[] } | null)?.questions ?? []).find((x) => x.key === q.key)?.revision ?? q.revision;
    const reply = async (revision: number, late = false) => {
      const result = await inboxApi.reply(message.id, { idempotency_key: newUuid(), words: '', questions: [{ key: q.key, revision }] });
      if (result.held) throw new InboxHeldError(result.held, null);
      if (label === INBOX_PERMISSION_TERMINAL && !late) showDialog();
      await onChanged();
    };
    // Held for the linked computer: the card stays busy, a status, and goes on once that computer took it (the pick:
    // its reply then goes, with the revision from its answer). Refused there, or a real failure: Try again.
    const failed = (cause: unknown, then: (answer: unknown) => void) => {
      if (!held.say(cause, 'Your answer was not sent. Try again.', { delivered: then, lost: () => setBusy(false) })) setBusy(false);
    };
    const replied = () => void onChanged();
    try {
      const saved = await inboxApi.pick(message.id, q.key, q.revision, picked, { unsentOnly: true, confirmFull });
      try {
        await reply(revisionIn(saved));
      } catch (cause) {
        failed(cause, replied);
        return false;
      }
      return true;
    } catch (cause) {
      failed(cause, (answer) => void reply(revisionIn(answer), true).catch((late: unknown) => failed(late, replied)));
      return false;
    }
  };
  /** An answer button's action, ignored while the card is not armed. */
  const act = (fn: () => void) => () => {
    if (ready()) fn();
  };
  /** A held key repeats its keydown, and a repeated Enter or Space on a focused button would click it: never. */
  const noRepeat = (e: KeyboardEvent) => {
    if (e.repeat && (e.key === 'Enter' || e.key === ' ')) e.preventDefault();
  };
  const full = () => (fullUsed ? void answer(INBOX_PERMISSION_FULL) : setMode('confirmFull'));
  // Said beside the button, so nobody waits for a window that will not come.
  const noWindow = terminal && !terminal.opens ? (rex ? `The Inbox can't open Rex${on}. Go to its tab to answer.` : `The Inbox can't open Terminal${on}.${terminal.copyAttach ? ' Run its attach command to answer.' : ''}`) : null;
  const copyAttach = !terminal?.opens && terminal?.copyAttach && (
    <button type="button" className="pc-link" onClick={terminal.copyAttach} data-perm="copy-attach">Copy attach command</button>
  );
  const handOff = act(() => void answer(INBOX_PERMISSION_TERMINAL));

  return (
    <section
      className="pc-card"
      data-permission=""
      data-perm-kind={kind}
      data-perm-armed={armed ? '' : undefined}
      aria-label={`${agentNameOf(message.author)} asks permission to ${wantsOf(prompt)}`}
      onPointerDownCapture={() => {
        pointerAt.current = Date.now();
      }}
      onFocusCapture={() => {
        // Focus from the keyboard or the window (not a click, which already aimed): the answers wait again.
        if (Date.now() - pointerAt.current > 500) arm();
      }}
      onKeyDownCapture={noRepeat}
    >
      <header className="pc-head" data-run={live ? 'waiting_answer' : undefined}>
        <AskerMark author={message.author} />
        <span className="pc-app">{agentNameOf(message.author)}</span>{' '}
        <span className="pc-sub">
          {phone ? 'waiting' : safety ? 'is waiting on a safety check' : 'is waiting for your permission'}
          {minutes && minutes >= 1 ? ` · ${minutes} min` : ''}
        </span>
        <span className="pc-sp" />
        {run && run.state !== 'stopped' && run.state !== 'failed' && run.state !== 'missing' && (!inboxRunInRex(run) || run.rex?.stops) && (
          <button
            type="button"
            className="pc-stop"
            disabled={stopping}
            data-run-stop=""
            onClick={() => {
              setStopping(true);
              void inboxApi
                .launchStop(run.launch_id, machine?.id ?? null)
                .then(() => onChanged())
                .then(
                  () => setStopping(false),
                  (cause: unknown) => {
                    // Held for the linked computer: a status, as the answers', and Stop busy until it confirms.
                    if (cause instanceof InboxHeldError) return void held.say(cause, '', { delivered: () => (setStopping(false), void onChanged()), lost: () => setStopping(false) });
                    setStopError('Stop did not work; try again.');
                    setStopping(false);
                  },
                );
            }}
          >
            Stop
          </button>
        )}
      </header>
      <div className="pc-body" data-question-key={q.key}>
        {kind !== 'bash' && <p className="pc-title"><Ticks text={title} /></p>}
        <RequestBody read={read} kind={kind} phone={phone} projectFolder={projectFolder} />
      </div>
      <footer className="pc-foot">
        {mode === 'reason' ? (
          <Reason who={agentNameOf(message.author, true)} busy={busy} onDeny={(text) => void answer(null, text)} onCancel={() => setMode('answers')} />
        ) : mode === 'confirmFull' ? (
          <div className="pc-confirm" role="group" aria-label="Switch to Full permissions" data-perm-confirm-full="">
            <p>
              <span className="pc-strong">Switch this session to Full permissions?</span> {agentNameOf(message.author)} will run commands, edit files and open pages without asking, until this session ends.
            </p>
            <div className="pc-acts">
              {/* Held for hours: going back is always possible (the answers stay busy until it confirms). */}
              <button type="button" className="ib-btn ib-ghost" disabled={busy && !held.waiting} onClick={() => setMode('answers')}>
                Cancel
              </button>
              <button type="button" className="ib-btn" disabled={busy} onClick={act(() => void answer(INBOX_PERMISSION_FULL, undefined, true))} data-perm-full-confirm="">
                Allow and switch
              </button>
            </div>
          </div>
        ) : terminalOnly ? (
          <>
            <div className="pc-row">
              <button type="button" className="ib-btn ib-pri" disabled={busy} onClick={handOff} data-perm="terminal">
                {handoffLabel}
              </button>
              <button type="button" className="ib-btn" disabled={busy} onClick={act(() => void answer(INBOX_PERMISSION_DENY))} data-perm="deny">
                Deny
              </button>
              <button type="button" className="ib-btn ib-ghost" disabled={busy} onClick={act(() => setMode('reason'))} data-perm="reason">
                Deny with a reason
              </button>
            </div>
            <p className="pc-modes" data-perm-note="">
              <span>Confirm in Claude Code{phone && !machine ? ' on your computer' : ''}. This check may time out in 2 minutes.{noWindow && ` ${noWindow}`}</span>
              {copyAttach}
            </p>
          </>
        ) : (
          <>
            <div className="pc-row">
              <button ref={onceRef} type="button" className="ib-btn ib-pri" disabled={busy} onClick={act(() => void answer(INBOX_PERMISSION_ALLOW_ONCE))} data-perm="once">
                Approve
              </button>
              {session && (
                <button type="button" className="ib-btn pc-session" disabled={busy} onClick={act(() => void answer(session))} data-perm="session">
                  <span>
                    <Ticks text={session} />
                  </span>
                </button>
              )}
              <button type="button" className="ib-btn" disabled={busy} onClick={act(() => void answer(INBOX_PERMISSION_DENY))} data-perm="deny">
                Deny
              </button>
              <button type="button" className="ib-btn ib-ghost" disabled={busy} onClick={act(() => setMode('reason'))} data-perm="reason">
                Deny with a reason
              </button>
            </div>
            {always && (
              <p className="pc-modes">
                <button type="button" className="pc-link" disabled={busy} onClick={act(() => void answer(always))} data-perm="always">
                  <Ticks text={always} />
                </button>
              </p>
            )}
            {labels.includes(INBOX_PERMISSION_AUTO) && (
              <p className="pc-modes">
                <span>{phone ? 'Or allow and switch to' : 'Or allow this and switch the session to'}</span>
                <button type="button" className="pc-link" disabled={busy} onClick={act(() => void answer(INBOX_PERMISSION_AUTO))} data-perm-mode="auto">
                  Auto mode
                </button>
                {/* Only a launch whose person accepted Claude Code's bypass notice offers Full (its choices say so). */}
                {fullOn && (
                  <button type="button" className="pc-link" disabled={busy} onClick={act(full)} data-perm-mode="full">
                    Full permissions
                  </button>
                )}
              </p>
            )}
            {(read.note || (toTerminal && here && terminal)) && (
              <p className="pc-modes">
                {read.note && <span data-perm-note="">{read.note}</span>}
                {toTerminal && here && terminal?.opens && (
                  <button type="button" className="pc-link pc-quiet" disabled={busy} onClick={handOff} data-perm="terminal">
                    {handoffLabel}
                  </button>
                )}
                {toTerminal && here && copyAttach}
              </p>
            )}
          </>
        )}
        {held.view(error, (text) => (
          <p className="ib-error" role="alert">
            {text}
          </p>
        ))}
        {stopError && (
          <p className="ib-error" role="alert">
            {stopError}
          </p>
        )}
      </footer>
    </section>
  );
}
