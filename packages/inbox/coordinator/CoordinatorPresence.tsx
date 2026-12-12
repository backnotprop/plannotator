/**
 * A coordinator's presence (docs/agent-guides/inbox-coordinator.md; owner's pick "presence 2", 2026-12-03), in the
 * coordinator's chunk:
 * - `CoordinatorFace`: its face is its chat's agent's face, kept and picked as every agent's is (agents/agentFaces.ts,
 *   the face picker and "Animate it": the 48 px face is that agent's own animated mark, agents/AgentMark.tsx); none
 *   picked, the agent's own mark. While a pass runs, the Inbox's working arc turns round it (still under reduced motion).
 *   Its agent's status mark (working, waiting on the person, stopped…) sits on its corner, here and in the header,
 *   not on its messages' marks (statusOnTop.ts).
 * - `CoordinatorPresence`: at the top of its chat, the face beside its name and its state at the right; one greeting
 *   the Inbox writes from its counts (presenceWords.ts); the "since you were last here" lines on the name's left edge.
 * - `CoordinatorHead`: once that block has gone up with the chat, the pane's header carries the 30 px face, the name
 *   and the state in the title's place (the header stays one slim row).
 */
import { useEffect, useRef } from 'react';
import type { InboxThread } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { coordinatorPassState } from '../../shared/inbox/coordinator-fields';
import { Icon } from '../icons';
import { shortTime } from '../format';
import { AgentMark } from '../agents/AgentMark';
import { RexMark, useRexMarkOf } from '../agents/rexMark';
import { chatAgentHost, StillFace, useChatAgent } from './CoordinatorStillFace';
import { presenceGreeting, presenceStateWords } from './presenceWords';
import { useMinuteClock, type CoordinatorLines } from './useCoordinatorLines';
import { summaryLinesShown } from '../../shared/inbox/coordinator-cleared';
import { PresenceLines, type CoordinatorToast } from './PresenceLines';
import { setCoordinatorUp as setUp, useCoordinatorUp as useUp } from './coordinatorUp';

type Open = (thread: string) => void;

export { useChatAgent };

/**
 * Its name, wherever it shows (the presence, the header, the sidebar entry, its page): the person's, else the chat's
 * thread name, else its subject; blank ones skipped. `chat`: the chat's thread or its list row (none: '' until read).
 */
export const coordinatorName = (coordinator: InboxCoordinator, chat: { thread_name?: string | null; subject?: string | null } | null | undefined): string =>
  coordinator.name?.trim() || chat?.thread_name?.trim() || chat?.subject?.trim() || '';

/**
 * The face at 48 (alive, its picker on it), 30 or 20 px (still). `host`: the chat's agent's host until the agents are
 * read. `checking`: the working arc turns round it. `status`: its agent's status mark on its corner, the one its
 * messages' marks carry elsewhere (agents/rexMark.tsx; statusOnTop.ts); `'unsaid'` where the presence already says it
 * (the header's copy), so it is announced once.
 */
export function CoordinatorFace({ chat, host, name, size, checking = false, status }: { chat: string; host: string | null; name: string; size: 48 | 30 | 20; checking?: boolean; status?: 'said' | 'unsaid' }) {
  const agent = useChatAgent(chat);
  const mark = useRexMarkOf(status && agent ? agent.id : null);
  return (
    <span className="ib-co-face" data-size={size} data-co-face={agent?.id ?? ''} data-checking={checking ? '' : undefined} aria-hidden={status === 'unsaid' ? true : undefined}>
      {size === 48 && agent ? <AgentMark id={agent.id} host={agent.host} name={name} agent={agent} size={44} /> : <StillFace agent={agent} host={host} />}
      {checking && (
        <svg className="ib-co-arc" viewBox="0 0 100 100" aria-hidden="true">
          <circle cx="50" cy="50" r="47" />
        </svg>
      )}
      {mark && agent && <RexMark mark={mark} seed={agent.id} size={30} />}
    </span>
  );
}

/** Its state: a pass running, or how long ago the last one ended. Nothing before its first pass. */
function PassState({ coordinator }: { coordinator: InboxCoordinator }) {
  const now = useMinuteClock();
  const state = coordinatorPassState(coordinator.pass, now);
  if (!state) return null;
  return (
    <span className="ib-co-state" data-co-state={state.kind}>
      {state.kind === 'checking' ? <span className="ib-co-ring" aria-hidden="true" /> : <Icon name="check" size={13} />}
      {presenceStateWords(state, now)}
    </span>
  );
}

/** No line left after a press that had focus: the block takes it (focusable only from then), not the page. */
function focusBlock(el: HTMLElement | null) {
  if (!el) return;
  el.tabIndex = -1;
  el.focus({ preventScroll: true });
}

const checkingNow = (coordinator: InboxCoordinator, now: number) => coordinatorPassState(coordinator.pass, now)?.kind === 'checking';

export function CoordinatorPresence({ coordinator, thread, lines, onOpen, phone = false, onToast }: { coordinator: InboxCoordinator; thread: InboxThread; lines: CoordinatorLines; onOpen: Open; phone?: boolean; onToast?: CoordinatorToast }) {
  const now = useMinuteClock();
  const top = useRef<HTMLDivElement>(null);
  const block = useRef<HTMLElement>(null);
  const chat = coordinator.thread_id;
  // The name's line out of the chat's view (scrolled up past the header): the header carries it.
  useEffect(() => {
    const el = top.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const watch = new IntersectionObserver(([entry]) => {
      // Out of view above (not below, and not a pane drawn hidden, whose box is empty).
      if (entry) setUp(chat, !entry.isIntersecting && entry.boundingClientRect.height > 0 && entry.boundingClientRect.bottom < innerHeight / 2);
    });
    watch.observe(el);
    return () => {
      watch.disconnect();
      setUp(chat, false);
    };
  }, [chat]);
  const name = coordinatorName(coordinator, thread);
  const count = (group: string) => lines.groups.find((g) => g.group === group)?.lines.length ?? 0;
  const shown = summaryLinesShown(coordinator.summary, coordinator.cleared);
  // Every line cleared: the block is the face, the name and the greeting, without "Since you were last here".
  const summary = shown.length ? coordinator.summary : null;
  const host = chatAgentHost(coordinator, thread.messages[0]);
  return (
    <section className="ib-co-pres" aria-label={name} data-coordinator-since="" data-co-presence="" ref={block}>
      <CoordinatorFace chat={chat} host={host} name={name} size={48} checking={checkingNow(coordinator, now)} status="said" />
      <div className="ib-co-pres-l1" ref={top}>
        <h3 className="ib-co-pres-name" dir="auto">
          {name}
        </h3>
        <PassState coordinator={coordinator} />
      </div>
      {/* No greeting until its threads are counted (the list read): never "Nothing needs you" before. */}
      {(!lines.pending || summary) && (
        <p className="ib-co-greet" data-co-greeting="">
          {!lines.pending && <b>{presenceGreeting(count('needs_you'), count('stuck'))}</b>}
          {summary && (
            <>
              {lines.pending ? 'Since you were last here, ' : ' Since you were last here, '}
              <time dateTime={summary.at}>{shortTime(summary.at)}</time>:
            </>
          )}
        </p>
      )}
      {coordinator.summary && (
        <PresenceLines coordinator={coordinator} shown={shown} lines={lines} onOpen={onOpen} phone={phone} onToast={onToast} onEmptied={() => focusBlock(block.current)} />
      )}
    </section>
  );
}

/**
 * In the pane's header, once the block has gone up: the 30 px face, the name, a rule, the state. Nothing before. On a
 * phone it is the header's subject while it shows (`data-fit-subject`, headFit.ts): the bar gives way to keep it readable.
 */
export function CoordinatorHead({ coordinator, thread }: { coordinator: InboxCoordinator; thread: InboxThread }) {
  const now = useMinuteClock();
  const up = useUp(coordinator.thread_id);
  if (!up) return null;
  const name = coordinatorName(coordinator, thread);
  return (
    <div className="ib-co-head" data-co-head="" data-fit-subject="">
      <CoordinatorFace chat={coordinator.thread_id} host={chatAgentHost(coordinator, thread.messages[0])} name={name} size={30} checking={checkingNow(coordinator, now)} status="unsaid" />
      <span className="ib-co-head-name" dir="auto">
        {name}
      </span>
      <PassState coordinator={coordinator} />
    </div>
  );
}
