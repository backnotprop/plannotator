/**
 * A Threads row opened in place (docs/agent-guides/inbox-coordinator.md; the owner's pick "One quiet fill", with their
 * note "fill is fine only when open"): the open row and this peek share the selected row's fill; above a hairline the
 * steps still to do (a step's note after its words), below it the last two things that happened, each with its time
 * after its words and who did it as a small mark. Either part may be empty, and then so is the hairline. The steps are
 * read once when the peek opens (and again only when the row's own count moves), never for a closed row.
 */
import { useEffect, useState } from 'react';
import type { InboxStep, InboxStepsWire } from '@plannotator/core/inbox-types';
import { inboxApi } from '../api';
import { HostMark, Icon } from '../icons';
import { whenTime } from '../format';
import { RefMarkIcon } from '../board/RefMark';
import { StepGlyph } from '../steps/StepsMarks';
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

type ReadSteps = (threadId: string) => Promise<{ on: boolean; steps: InboxStepsWire[] }>;

/** One read when it opens; again only when `count` (the row's done/total) moves. A failed read shows no steps. */
function usePeekSteps(threadId: string, count: string, read: ReadSteps) {
  const [got, setGot] = useState<{ thread: string; steps: InboxStep[]; presence: string | null } | null>(null);
  useEffect(() => {
    let live = true;
    read(threadId)
      .then((answer) => {
        if (live) setGot({ thread: threadId, ...peekSteps(answer.on ? answer.steps : []) });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [threadId, count, read]);
  return got?.thread === threadId ? got : null;
}

function Who({ who, face }: { who: PeekEvent['who']; face: CoordinatorFace | null }) {
  if (who.kind === 'agent') return <HostMark host={who.host} />;
  if (who.kind === 'person') return <Icon name="user" size={13} />;
  if (who.kind === 'pr') return <RefMarkIcon kind="pr" state={who.state} size={13} />;
  return face ? <HostMark host={face.host} agent={face.session} /> : <Icon name="layers" size={13} />;
}

export function CoordinatorPeek({ id, threadId, count, events, face, read = inboxApi.threadSteps }: { id: string; threadId: string; count: string; events: readonly PeekEvent[]; face: CoordinatorFace | null; read?: ReadSteps }) {
  const got = usePeekSteps(threadId, count, read);
  const steps = got?.steps ?? [];
  return (
    <div className="ib-co-peek" id={id} data-co-peek={threadId}>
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
              <time dateTime={event.at}>{whenTime(event.at)}</time>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
