/**
 * Related threads and flagged questions in the chat (docs/agent-guides/inbox-coordinator.md).
 * - Under the chat message a thread came from: one line per thread it holds, and the Inbox's own wait card
 *   (components/RowBadge.tsx `WaitCard`) for a thread held up on the person. Drawn into that message's article.
 * - Flagged questions: "Dismiss the question" / "It still matters", the person's answer to the coordinator.
 * - Passed-up questions and plans (PassedUp.tsx): the worker's own card, answered into the worker's thread.
 * Every thread's line and summary line links both ways with its row in the list (coordinatorFocus.ts).
 */
import { useLayoutEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { InboxCoordinator, InboxCoordinatorFlag } from '../../shared/inbox/coordinator-types';
import { HostMark, Icon } from '../icons';
import { cardOf, titleOf } from '../components/rowParts';
import { CoordinatorMark, markWords } from './CoordinatorMark';
import { linkHandlers, useCoordinatorMarks } from './coordinatorFocus';
import { lineTip } from './CoordinatorList';
import { coordinatorWrites } from './coordinatorStore';
import type { CoordinatorLine, CoordinatorLines } from './useCoordinatorLines';
import { PassedUpView, passedUpOf } from './PassedUp';

type Open = (thread: string) => void;

function NameLink({ line, onOpen }: { line: CoordinatorLine; onOpen: Open }) {
  return (
    <button type="button" className="ib-co-link" dir="auto" onClick={() => onOpen(line.id)} {...linkHandlers(line.id)}>
      {titleOf(line.row)}
    </button>
  );
}

/** One summary line: the first held thread named in it, if any, becomes a link and lends the line its icon. */
/** One summary line; `end`: what sits at its end (the person's ×), off the text's own box so the text never moves. */
export function SinceLine({ text, lines, onOpen, end = null }: { text: string; lines: CoordinatorLines; onOpen: Open; end?: ReactNode }) {
  const named = [...lines.lines].sort((a, b) => titleOf(b.row).length - titleOf(a.row).length).find((l) => titleOf(l.row) && text.includes(titleOf(l.row)));
  const marks = useCoordinatorMarks(named?.id ?? '');
  if (!named) return <p className="ib-co-since-l" dir="auto"><span className="ib-co-dot" aria-hidden="true" /><span className="ib-co-since-t">{text}</span>{end}</p>;
  const name = titleOf(named.row);
  const at = text.indexOf(name);
  return (
    <p className="ib-co-since-l" dir="auto" data-co-since={named.id} {...marks}>
      <CoordinatorMark mark={named.place.mark} seed={named.id} />
      <span className="ib-co-since-t">
        {text.slice(0, at)}
        <NameLink line={named} onOpen={onOpen} />
        {text.slice(at + name.length)}
      </span>
      {end}
    </p>
  );
}

function ThreadLine({ line, onOpen }: { line: CoordinatorLine; onOpen: Open }) {
  const marks = useCoordinatorMarks(line.id);
  const card = line.place.group === 'needs_you' ? cardOf(line.row) : undefined;
  return (
    <div className="ib-co-tline-w">
      <button type="button" className="ib-co-tline" data-co-line={line.id} title={lineTip(line)} onClick={() => onOpen(line.id)} {...linkHandlers(line.id)} {...marks}>
        <span className="ib-co-elbow" aria-hidden="true" />
        {line.thread.agent?.host && <HostMark host={line.thread.agent.host} />}
        <span className="ib-co-tname" dir="auto">
          {titleOf(line.row)}
        </span>
        <CoordinatorMark mark={line.place.mark} seed={line.id} />
        <span className="ib-co-tstate" data-co-group={line.place.group} aria-hidden="true">
          {markWords(line.place.mark)}
        </span>
      </button>
      {card && <div className="ib-co-card">{card}</div>}
    </div>
  );
}

function FlagLine({ coordinator, line, flag }: { coordinator: InboxCoordinator; line: CoordinatorLine | null; flag: InboxCoordinatorFlag & { thread_id: string } }) {
  const [busy, setBusy] = useState(false);
  const decide = (decision: 'dismissed' | 'kept') => {
    setBusy(true);
    coordinatorWrites.decide(coordinator.id, flag.thread_id, flag.question_id, decision).catch(() => {}).finally(() => setBusy(false));
  };
  return (
    <div className="ib-co-flag" data-co-flag={flag.question_id} data-co-decided={flag.decision ?? undefined} {...(line ? linkHandlers(line.id) : {})}>
      <Icon name="minus" size={14} className="ib-co-flagic" />
      <span className="ib-co-flagq" dir="auto">
        <span className="ib-co-flagt">{flag.question ? `“${flag.question}”` : line ? titleOf(line.row) : null}</span>
        <span className="ib-co-flagwhy">{flag.why}</span>
      </span>
      {flag.decision ? (
        <span className="ib-co-flagdone">{flag.decision === 'dismissed' ? 'Dismissed' : 'Kept'}</span>
      ) : (
        <span className="ib-co-flagacts">
          <button type="button" className="ib-co-btn" disabled={busy} onClick={() => decide('dismissed')} data-co-dismiss="">
            Dismiss the question
          </button>
          <button type="button" className="ib-co-btn ib-co-quiet" disabled={busy} onClick={() => decide('kept')} data-co-keep="">
            It still matters
          </button>
        </span>
      )}
    </div>
  );
}

/** A box at the end of a chat message's article, kept there while the message is drawn. */
function useUnder(chatId: string, messageId: string): HTMLElement | null {
  const [host, setHost] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    let box: HTMLDivElement | null = null;
    const pane = () => document.querySelector(`section.ib-pane[data-thread-id="${CSS.escape(chatId)}"]`);
    const attach = () => {
      const article = pane()?.querySelector(`article[data-message-article="${CSS.escape(messageId)}"]`) ?? null;
      if (box && box.parentElement === article) return;
      box?.remove();
      box = null;
      if (article) {
        box = document.createElement('div');
        box.className = 'ib-co-under';
        box.setAttribute('data-co-under', messageId);
        article.appendChild(box);
      }
      setHost(box);
    };
    attach();
    const observer = new MutationObserver(attach);
    observer.observe(pane() ?? document.body, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      box?.remove();
    };
  }, [chatId, messageId]);
  return host;
}

function Under({ chatId, messageId, children }: { chatId: string; messageId: string; children: ReactNode }) {
  const host = useUnder(chatId, messageId);
  return host ? createPortal(children, host) : null;
}

/** Every flag of the threads it holds, with the thread it is in. */
export function flagsOf(coordinator: InboxCoordinator): (InboxCoordinatorFlag & { thread_id: string; from: string | null })[] {
  return coordinator.managed.filter((m) => !m.released_at).flatMap((m) => (m.flagged ?? []).map((f) => ({ ...f, thread_id: m.thread_id, from: f.from_message_id ?? m.from_message_id })));
}

/**
 * The threads and flags under the chat messages they came from; the flags under no message of the chat are drawn here,
 * in the summary's place.
 */
export function CoordinatorUnder({ coordinator, lines, messageIds, onOpen }: { coordinator: InboxCoordinator; lines: CoordinatorLines; messageIds: ReadonlySet<string>; onOpen: Open }) {
  const flags = flagsOf(coordinator);
  const passed = passedUpOf(coordinator);
  const byMessage = new Map<string, { lines: CoordinatorLine[]; flags: typeof flags; passed: typeof passed }>();
  const at = (id: string) => byMessage.get(id) ?? byMessage.set(id, { lines: [], flags: [], passed: [] }).get(id)!;
  for (const line of lines.lines) if (line.entry.from_message_id && messageIds.has(line.entry.from_message_id)) at(line.entry.from_message_id).lines.push(line);
  const loose = flags.filter((f) => !(f.from && messageIds.has(f.from)));
  for (const flag of flags) if (flag.from && messageIds.has(flag.from)) at(flag.from).flags.push(flag);
  const loosePassed = passed.filter((p) => !(p.from && messageIds.has(p.from)));
  for (const item of passed) if (item.from && messageIds.has(item.from)) at(item.from).passed.push(item);
  const flagView = (flag: (typeof flags)[number]) => <FlagLine key={`${flag.thread_id}:${flag.question_id}`} coordinator={coordinator} line={lines.byId.get(flag.thread_id) ?? null} flag={flag} />;
  const passedView = (item: (typeof passed)[number]) => <PassedUpView key={`${item.thread_id}:${item.id}`} item={item} line={lines.byId.get(item.thread_id) ?? null} onOpen={onOpen} />;
  return (
    <>
      {(loose.length > 0 || loosePassed.length > 0) && (
        <div className="ib-co-loose">
          {loose.map(flagView)}
          {loosePassed.map(passedView)}
        </div>
      )}
      {[...byMessage].map(([messageId, under]) => (
        <Under key={messageId} chatId={coordinator.thread_id} messageId={messageId}>
          {under.lines.map((line) => (
            <ThreadLine key={line.id} line={line} onOpen={onOpen} />
          ))}
          {under.flags.map(flagView)}
          {under.passed.map(passedView)}
        </Under>
      ))}
    </>
  );
}
