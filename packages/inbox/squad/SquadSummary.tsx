import { useCallback, useEffect, useRef, useState } from 'react';
import type { InboxSquadMemberWire, InboxThreadSquad } from '@plannotator/core/inbox-squad-types';
import { HostMark, Icon } from '../icons';
import { inboxAgentsFlat, useInboxAgents } from '../agentsList';
import { linkedMachineFacts, machineOf, selfMachineName } from '../inboxUrl';
import { relativeWords, useRelativeClock } from '../relativeTime';
import { SquadBadgeLook } from './SquadBadge';
import { GhostGlyph } from './GhostGlyph';
import { squadApi } from './squadApi';
import { squadEscapeIsOurs } from './escape';
import { squadMemberComputer, squadMemberTree, squadStateWords, squadSummaryWords } from './squadModel';
import { SquadAddList } from './SquadAddList';
import { SwipeToRemove } from '../components/SwipeToRemove';
import { removeSquadAgent, type SquadRemoveHost } from './squadRemove';
import type { TagOption } from '../tags';

/** The most marks the row draws. */
const ROW_MARKS = 4;

/**
 * A squad thread's summary row, under its title where "N sessions" sits on any other thread (approval
 * "inbox-squad-thread-ui", B2 "Under the title"; shots 3-folded and 4-status-view): the Squad chip, then one pressable
 * row with the members' marks, "N agents · X working · Y waiting on you" and a chevron. A press opens the status view
 * in place: each member with where it runs (its project · its computer), its state as quiet words, its `doing` line and
 * when, a sub-agent indented under the member it works for, and Remove on a member (main's, on hover and focus; a
 * phone's row swipes left); its foot holds Add an agent (the agents the thread reaches: a pick hands that agent the
 * thread with the `/squad` skill, and it shows as not joined yet), Ghost thread with its count, and Turn off. No task line in this piece; the plan is its own card in the thread
 * (SquadPlanCard.tsx), never in the status view.
 */
export function SquadSummary({
  threadId,
  squad,
  phone,
  host,
  onGhost,
}: {
  threadId: string;
  squad: InboxThreadSquad;
  phone: boolean;
  /** Its toast (Remove's, with Undo) and the thread's read again after Add or Remove. */
  host: Omit<SquadRemoveHost, 'threadId'>;
  /** "Ghost thread": the ghost pane. */
  onGhost: () => void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const words = squadSummaryWords(squad);
  const label = [words.count, words.working, words.waiting, words.off ? 'off' : null].filter(Boolean).join(', ');

  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      if (box.current && !box.current.contains(event.target as Node)) setOpen(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !squadEscapeIsOurs(event, box.current)) return;
      // This Escape closes the view, never the thread under it.
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    };
    document.addEventListener('pointerdown', away, true);
    window.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('pointerdown', away, true);
      window.removeEventListener('keydown', key, true);
    };
  }, [open]);

  const marks = squad.members.filter((m, i, all) => all.findIndex((o) => o.session === m.session) === i).slice(0, ROW_MARKS);
  return (
    <div ref={box} className="ib-squad-line" data-squad-summary="" data-open={open ? '' : undefined} data-phone={phone ? '' : undefined} data-off={words.off ? '' : undefined}>
      <SquadBadgeLook />
      <button type="button" className="ib-squad-tog" aria-expanded={open} aria-label={`Squad: ${label}. ${open ? 'Close' : 'Show'} who does what`} onClick={() => setOpen((was) => !was)} data-squad-toggle="">
        <span className="ib-ss-pile" aria-hidden="true">
          {marks.map((m) => (
            <HostMark key={m.session} host={m.host} agent={m.session} />
          ))}
        </span>
        <span className="ib-squad-sum" aria-hidden="true">
          {words.count}
          {words.working && <> · {words.working}</>}
          {words.waiting && (
            <>
              {' · '}
              <b data-squad-sum-state="waiting">{words.waiting}</b>
            </>
          )}
          {words.off && <> · off</>}
        </span>
        <Icon name={open ? 'chevU' : 'chevD'} size={14} />
      </button>
      {open && (
        <SquadStatus
          threadId={threadId}
          squad={squad}
          phone={phone}
          host={host}
          onGhost={() => {
            setOpen(false);
            onGhost();
          }}
        />
      )}
    </div>
  );
}

/** The status view: who does what, and the foot. */
function SquadStatus({ threadId, squad, phone, host, onGhost }: { threadId: string; squad: InboxThreadSquad; phone: boolean; host: Omit<SquadRemoveHost, 'threadId'>; onGhost: () => void }) {
  const agents = inboxAgentsFlat(useInboxAgents());
  const now = useRelativeClock(true);
  const [ghostCount, setGhostCount] = useState<number | null>(null);
  const [turning, setTurning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const closeAdd = useCallback(() => setAdding(false), []);
  const add = (option: TagOption) => {
    setAdding(false);
    setError(null);
    squadApi.add(threadId, { session: option.id, host: option.host, ...(option.machine ? { machine: option.machine } : {}), label: option.label }).then(
      () => void host.changed?.(),
      (cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)),
    );
  };
  const remove = (m: InboxSquadMemberWire) => void removeSquadAgent({ threadId, ...host }, m.session, m.name);
  // The ghost thread's count: its whole length, read when the view opens and again each time the thread is read again
  // (the stream's squad event, a ghost message included, reads it: a new `squad`).
  useEffect(() => {
    let live = true;
    squadApi.read(threadId).then(
      (read) => live && setGhostCount(read.ghost.length),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [threadId, squad]);

  const threadMachine = machineOf(threadId);
  /** Where a member runs: its project (as the agents list says it) and its computer. */
  const whereOf = (m: InboxSquadMemberWire): string => {
    const project = agents.find((a) => a.session === m.session)?.project?.name ?? null;
    const computer = squadMemberComputer(m, () => (threadMachine ? (linkedMachineFacts(threadMachine)?.name ?? null) : selfMachineName()));
    return [project, computer].filter(Boolean).join(' · ');
  };
  const turn = (on: boolean) => {
    setTurning(true);
    setError(null);
    squadApi.turn(threadId, on).then(
      () => setTurning(false),
      (cause: unknown) => {
        setTurning(false);
        setError(cause instanceof Error ? cause.message : String(cause));
      },
    );
  };

  return (
    <div className="ib-squad-pop" role="group" aria-label="Who does what" data-squad-status="">
      <ul className="ib-squad-rows">
        {squadMemberTree(squad.members).map(({ member: m, depth }) => {
          const state = squadStateWords(m);
          const where = whereOf(m);
          const row = (
            <div className="ib-squad-row" data-depth={depth} data-state={m.joined ? (m.state ?? 'unknown') : 'not_joined'} data-squad-member={m.session}>
              <span className="ib-squad-mk" aria-hidden="true">
                <HostMark host={m.host} agent={m.session} />
              </span>
              <span className="ib-squad-nm">
                <bdi>{m.name}</bdi>
                {where && <span className="ib-squad-wh">{where}</span>}
              </span>
              <span className="ib-squad-se">
                <span className="ib-squad-st" data-squad-state="">
                  {state}
                </span>
                {!phone && (
                  <button type="button" className="ib-rpick-rm ib-squad-rm" data-squad-remove={m.session} aria-label={`Remove ${m.name} from this thread`} onClick={() => remove(m)}>
                    Remove
                  </button>
                )}
              </span>
              {m.doing && (
                <span className="ib-squad-now" data-squad-doing="">
                  <bdi>{m.doing.text}</bdi>
                  <span className="ib-squad-when"> · {relativeWords(m.doing.at, now)}</span>
                </span>
              )}
            </div>
          );
          return (
            <li key={m.session} className="ib-squad-li">
              {phone ? (
                <SwipeToRemove session={m.session} onRemove={() => remove(m)}>
                  {row}
                </SwipeToRemove>
              ) : (
                row
              )}
            </li>
          );
        })}
      </ul>
      {error && (
        <p className="ib-squad-err" role="alert">
          {error}
        </p>
      )}
      <div className="ib-squad-foot">
        <span className="ib-squad-addwrap">
          <button type="button" className="ib-squad-fb" aria-expanded={adding} onClick={() => setAdding((was) => !was)} data-squad-add="">
            <Icon name="plus" size={15} />
            <span>Add an agent</span>
          </button>
          {adding && <SquadAddList threadId={threadId} members={new Set(squad.members.map((m) => m.session))} onPick={add} onClose={closeAdd} />}
        </span>
        <button type="button" className="ib-squad-fb" onClick={onGhost} data-squad-ghost="">
          <GhostGlyph size={16} />
          <span>Ghost thread</span>
          {ghostCount !== null && ghostCount > 0 && <span className="ib-squad-fn">{ghostCount}</span>}
          <Icon name="chevR" size={13} />
        </button>
        <span className="ib-squad-sp" />
        <button type="button" className="ib-squad-fb" disabled={turning} onClick={() => turn(!squad.on)} data-squad-turn={squad.on ? 'off' : 'on'}>
          {squad.on ? 'Turn off' : 'Turn on'}
        </button>
      </div>
    </div>
  );
}
