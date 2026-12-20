/**
 * Related threads and passed-up questions in the chat (docs/agent-guides/inbox-coordinator.md).
 * - Under the chat message a thread came from: one line per thread it holds, and the question it waits with, pressed to
 *   decide it (WaitingCard.tsx), for a thread held up on the person. Drawn into that message's article.
 * - Passed-up questions and plans (PassedUp.tsx): the worker's own card, answered into the worker's thread.
 * A thread the coordinator points at is filled briefly here too (coordinatorFocus.ts).
 */
import { useLayoutEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { BarePathContext } from '@plannotator/ui/components/LocalLinkContext';
import { ContextMarkdown } from '../components/ContextMarkdown';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { placeOf } from '../agents/places';
import { HostMark } from '../icons';
import { titleOf } from '../components/rowParts';
import { CoordinatorMark, markWords } from './CoordinatorMark';
import { useCoordinatorMarks } from './coordinatorFocus';
import { lineTip } from './CoordinatorList';
import type { CoordinatorLine, CoordinatorLines } from './useCoordinatorLines';
import { PassedUpView, byItemMessage } from './PassedUp';
import { passedUpOf } from './passedUpItems';
import { coordinatorName } from './coordinatorStore';
import { WaitingCard, type Decide } from './WaitingCard';

type Open = (thread: string) => void;

function NameLink({ line, onOpen }: { line: CoordinatorLine; onOpen: Open }) {
  return (
    <button type="button" className="ib-co-link" dir="auto" onClick={() => onOpen(line.id)}>
      {titleOf(line.row)}
    </button>
  );
}

/** Let the Inbox renderer link a worker name in plain prose without rewriting Markdown links or code. */
export function SinceLine({ text, lines, onOpen, end }: { text: string; lines: CoordinatorLines; onOpen: Open; end: ReactNode }) {
  const named = [...lines.lines].sort((a, b) => titleOf(b.row).length - titleOf(a.row).length).find((l) => titleOf(l.row) && text.includes(titleOf(l.row)));
  const marks = useCoordinatorMarks(named?.id ?? '');
  const name = named && titleOf(named.row);
  return (
    <div className="ib-co-since-l" dir="auto" data-co-since={named?.id} {...marks}>
      <BarePathContext.Provider value={named && name ? {
        find(words) {
          const start = words.indexOf(name);
          return start < 0 ? [] : [{ start, end: start + name.length }];
        },
        wrap: () => <NameLink line={named} onOpen={onOpen} />,
      } : null}>
        <ContextMarkdown markdown={text} className="ib-body ib-chk-why ib-co-since-t" />
      </BarePathContext.Provider>
      {end}
    </div>
  );
}

function ThreadLine({ line, onOpen, decide, drawn }: { line: CoordinatorLine; onOpen: Open; decide: Decide; drawn: ReadonlySet<string> }) {
  const marks = useCoordinatorMarks(line.id);
  return (
    <div className="ib-co-tline-w">
      <button type="button" className="ib-co-tline" data-co-line={line.id} title={lineTip(line)} onClick={() => onOpen(line.id)} {...marks}>
        <span className="ib-co-elbow" aria-hidden="true" />
        {line.thread.agent?.host && <HostMark host={line.thread.agent.app ?? line.thread.agent.host} place={placeOf(line.thread.agent)} />}
        <span className="ib-co-tname" dir="auto">
          {titleOf(line.row)}
        </span>
        <CoordinatorMark mark={line.place.mark} seed={line.id} />
        <span className="ib-co-tstate" data-co-group={line.place.group} aria-hidden="true">
          {markWords(line.place.mark)}
        </span>
      </button>
      <WaitingCard line={line} decide={decide} drawn={drawn} onOpen={onOpen} />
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

/** Under no message of the chat: drawn in the summary's place. */
export function CoordinatorUnder({ coordinator, lines, messageIds, onOpen, decide }: { coordinator: InboxCoordinator; lines: CoordinatorLines; messageIds: ReadonlySet<string>; onOpen: Open; decide?: Decide }) {
  const passed = passedUpOf(coordinator);
  const byMessage = new Map<string, { lines: CoordinatorLine[]; passed: typeof passed }>();
  const at = (id: string) => byMessage.get(id) ?? byMessage.set(id, { lines: [], passed: [] }).get(id)!;
  for (const line of lines.lines) if (line.entry.from_message_id && messageIds.has(line.entry.from_message_id)) at(line.entry.from_message_id).lines.push(line);
  const loosePassed = passed.filter((p) => !(p.from && messageIds.has(p.from)));
  for (const item of passed) if (item.from && messageIds.has(item.from)) at(item.from).passed.push(item);
  const passedView = ({ item, siblings }: { item: (typeof passed)[number]; siblings: (typeof passed)[number][] }) => <PassedUpView key={`${item.thread_id}:${item.id}`} item={item} siblings={siblings} line={lines.byId.get(item.thread_id) ?? null} onOpen={onOpen} decide={decide} by={coordinatorName(coordinator, null) || 'Coordinator'} />;
  return (
    <>
      {loosePassed.length > 0 && <div className="ib-co-loose">{byItemMessage(loosePassed).map(passedView)}</div>}
      {[...byMessage].map(([messageId, under]) => (
        <Under key={messageId} chatId={coordinator.thread_id} messageId={messageId}>
          {under.lines.map((line) => (
            <ThreadLine key={line.id} line={line} onOpen={onOpen} decide={decide} drawn={new Set(under.passed.map((p) => p.id))} />
          ))}
          {byItemMessage(under.passed).map(passedView)}
        </Under>
      ))}
    </>
  );
}
