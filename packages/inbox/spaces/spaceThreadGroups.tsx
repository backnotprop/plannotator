/**
 * The Thread tab's groups (one author's run of events within 10 minutes; a day label where the day changes), kept from
 * one update to the next: each event's parts, day and time are made once (an open question's again only when it is
 * answered, a done step's when its title changes), and a group whose parts did not change is the same object, so the
 * shared thread draws only what is new. Drawn: the newest `shown` parts' groups.
 */
import type { ReactNode } from 'react';
import type { PlanState, Recorded } from '@plannotator/shared/inbox/spaces/fold';
import type { SpaceThreadGroup, SpaceThreadPart } from '@plannotator/ui/components/space/SpaceThread';
import { ActorFace } from './spaceMarks';
import type { AskedQuestion } from './spaceQuestion';
import { clock, nameOf, partsOf } from './spaceView';

type Made = { sig: string; all: SpaceThreadPart[]; questions: SpaceThreadPart[]; day: string; at: number; time: string };

const signOf = (recorded: Recorded, state: PlanState, card: boolean): string => {
  const e = recorded.event;
  if (e.type === 'question.asked') {
    const answer = state.questions[e.questionId]?.answer;
    return answer ? `a${JSON.stringify(answer)}` : card ? 'c' : 'r';
  }
  return e.type === 'step.updated' ? (state.steps.find((s) => s.id === e.stepId)?.title ?? '') : '';
};

export function threadGroups() {
  const made = new Map<number, Made>();
  let today = '';
  let drawn = new Map<string, SpaceThreadGroup>();

  return (events: readonly Recorded[], state: PlanState, questionsOnly: boolean, cardOf: ((q: AskedQuestion) => ReactNode) | undefined, shown: number): { groups: SpaceThreadGroup[]; more: boolean } => {
    const now = new Date();
    if (now.toDateString() !== today) {
      today = now.toDateString();
      made.clear();
    }
    const runs: { first: Recorded; firstMade: Made; parts: SpaceThreadPart[]; seqs: string[]; last: Made; by: string; day?: string }[] = [];
    for (const recorded of events) {
      const sig = signOf(recorded, state, cardOf !== undefined);
      let one = made.get(recorded.seq);
      if (!one || one.sig !== sig) {
        const all = partsOf(recorded, state, cardOf);
        const at = new Date(recorded.at);
        const day = one?.day ?? (at.toDateString() === today ? 'Today' : at.toLocaleDateString([], { month: 'short', day: 'numeric' }));
        one = { sig, all, questions: all.filter((part) => part.kind === 'question'), day, at: at.getTime(), time: one?.time ?? clock(recorded.at) };
        made.set(recorded.seq, one);
      }
      const parts = questionsOnly ? one.questions : one.all;
      if (parts.length === 0) continue;
      const head = runs.at(-1);
      if (head && head.by === recorded.by.id && head.last.day === one.day && one.at - head.last.at < 600_000) {
        head.parts.push(...parts);
        head.seqs.push(String(recorded.seq));
        head.last = one;
      } else {
        runs.push({ first: recorded, firstMade: one, parts: [...parts], seqs: [String(recorded.seq)], last: one, by: recorded.by.id, day: head?.last.day === one.day ? undefined : one.day });
      }
    }
    let from = runs.length;
    for (let parts = 0; from > 0 && parts < shown; ) parts += runs[--from]!.parts.length;
    const next = new Map<string, SpaceThreadGroup>();
    const groups = runs.slice(from).map((run, at) => {
      const key = String(run.first.seq);
      const seqs = run.seqs.join(' ');
      // The first group drawn names its day.
      const day = at === 0 ? run.firstMade.day : run.day;
      const was = drawn.get(key);
      const group =
        was && was.seqs === seqs && was.day === day && was.parts.length === run.parts.length && was.parts.every((part, i) => part === run.parts[i])
          ? was
          : { key, avatar: <ActorFace actor={run.first.by} name={nameOf(run.first.by)} />, name: nameOf(run.first.by), time: run.firstMade.time, at: run.first.at, day, seqs, parts: run.parts };
      next.set(key, group);
      return group;
    });
    drawn = next;
    return { groups, more: from > 0 };
  };
}
