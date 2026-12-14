/**
 * A Threads row opened in place (docs/agent-guides/inbox-coordinator.md; the owner's pick "One quiet fill", with their
 * note "fill is fine only when open"): the open row and this peek share the selected row's fill; above a hairline the
 * steps still to do (a step's note after its words), below it the last two things that happened, each with its time
 * after its words (a merge has none) and who did it as a small mark. Either part may be empty, and then so is the
 * hairline; both empty, nothing is drawn and the peek closes itself (`onEmpty`). The steps are read once when the peek
 * opens (and again only when the row's own count moves), never for a closed row; the read is aborted when the peek
 * closes, the row changes or the list goes, and given up after the thread PR reads' time (`inboxApi.threadSteps`).
 */
import { useEffect, useState } from 'react';
import type { InboxStep, InboxStepsWire } from '@plannotator/core/inbox-types';
import { inboxApi } from '../api';
import { HostMark, Icon } from '../icons';
import { whenTime } from '../format';
import { RefMarkIcon } from '../board/RefMark';
import { StepGlyph } from '@plannotator/ui/components/inbox-thread/StepsMarks';
import { STEP_STATUS_WORDS } from '../steps/model';
import { peekSteps, type PeekEvent } from './coordinatorPeekModel';

/** The coordinator's own face: its chat's agent, as the chat draws it (the newest agent message's session). */
export interface CoordinatorFace {
  host: string | null;
  session: string | null;
}

export function coordinatorFaceOf(thread: { messages: readonly { author?: unknown }[] }): CoordinatorFace | null {
  for (let i = thread.messages.length - 1; i >= 0; i--) {
    const author = thread.messages[i]!.author as { kind?: string; host?: string | null; session?: string | null } | undefined;
    if (author?.kind === 'agent') return { host: author.host ?? null, session: author.session ?? null };
  }
  return null;
}

type ReadSteps = (threadId: string, signal?: AbortSignal) => Promise<{ on: boolean; steps: InboxStepsWire[] }>;

/** One read when it opens; again only when `count` (the row's done/total) moves. A failed or timed-out read keeps prior steps and offers a retry. */
function usePeekSteps(threadId: string, count: string, read: ReadSteps) {
  const [got, setGot] = useState<{ thread: string; steps: InboxStep[]; presence: string | null } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    const controller = new AbortController();
    setFailed(false);
    read(threadId, controller.signal)
      .then((answer) => {
        if (live) setGot({ thread: threadId, ...peekSteps(answer.on ? answer.steps : []) });
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
      controller.abort();
    };
  }, [threadId, count, read, attempt]);
  return { got: got?.thread === threadId ? got : null, failed, retry: () => setAttempt((n) => n + 1) };
}

function Who({ who, face }: { who: PeekEvent['who']; face: CoordinatorFace | null }) {
  if (who.kind === 'agent') return <HostMark host={who.host} />;
  if (who.kind === 'person') return <Icon name="user" size={13} />;
  if (who.kind === 'pr') return <RefMarkIcon kind="pr" state={who.state} size={13} />;
  return face ? <HostMark host={face.host} agent={face.session} /> : <Icon name="layers" size={13} />;
}

export function CoordinatorPeek({
  id,
  threadId,
  count,
  events,
  face,
  onEmpty,
  children,
  read = inboxApi.threadSteps,
}: {
  id: string;
  threadId: string;
  count: string;
  events: readonly PeekEvent[];
  face: CoordinatorFace | null;
  /** The read came back with no step to do and there is no event: nothing to show, so the row closes it. */
  onEmpty: () => void;
  read?: ReadSteps;
  children?: React.ReactNode;
}) {
  const { got, failed, retry } = usePeekSteps(threadId, count, read);
  const steps = got?.steps ?? [];
  const empty = !children && !failed && steps.length === 0 && events.length === 0;
  const settledEmpty = !!got && empty;
  useEffect(() => {
    if (settledEmpty) onEmpty();
  }, [settledEmpty, onEmpty]);
  return (
    <div className="ib-co-peek" id={id} data-co-peek={threadId} hidden={empty}>
      {children}
      {failed && <div className="ib-co-retry" role="status">Couldn’t load steps. <button type="button" className="ib-co-link" onClick={retry}>Retry</button></div>}
      {steps.length > 0 && (
        <ul className={`ib-co-pk-steps ib-st-${got?.presence ?? 'ended'}`}>
          {steps.map((step, i) => (
            <li key={`${i}-${step.step}`} className="ib-co-pk" data-co-step={step.status}>
              <span className="ib-co-pk-gl">
                <StepGlyph status={step.status} />
              </span>
              <span className="ib-co-pk-t" dir="auto">
                {step.step}
              </span>
              {step.note && step.status !== 'waiting' && (
                <span className="ib-co-pk-n" dir="auto">
                  {step.note}
                </span>
              )}
              <span className="ib-sr">{`, ${STEP_STATUS_WORDS[step.status]}`}</span>
            </li>
          ))}
        </ul>
      )}
      {events.length > 0 && (
        <ul className="ib-co-pk-evs">
          {events.map((event) => (
            <li key={event.key} className="ib-co-pk ib-co-pk-ev" data-co-event={event.key}>
              <span className="ib-co-pk-gl ib-co-pk-who" data-co-who={event.who.kind}>
                <Who who={event.who} face={face} />
              </span>
              <span className="ib-co-pk-t" dir="auto">
                {event.text}
              </span>
              {event.timed && <time dateTime={event.at}>{whenTime(event.at)}</time>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
