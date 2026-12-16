/**
 * A local space's display shapes, derived from its folded state and its events (never stored): the panel
 * (`SpaceStateView`), the Overview and the Thread tab's groups, as @plannotator/ui/components/space draws them.
 */
import { spaceKinds, type Actor, type PlanState, type Recorded } from '@plannotator/shared/inbox/spaces/fold';
import type { SpaceOverviewView, SpaceStateView, SpaceThreadDecision, SpaceThreadPart } from '@plannotator/ui/components/space';
import type { ReactNode } from 'react';
import type { AskedQuestion } from './spaceQuestion';

const STAGE_WORD: Partial<Record<PlanState['stage'], string>> = { writing: 'Writing', waiting: 'Waiting for you to start', sent_back: 'Sent back' };

const day = (iso: string, now: Date): string => {
  const at = new Date(iso);
  const start = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((start(now) - start(at)) / 86_400_000);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return at.toLocaleDateString([], { month: 'short', day: 'numeric', ...(at.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
};
export const clock = (iso: string): string => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const ago = (iso: string, now: Date): string => {
  const min = Math.round((now.getTime() - new Date(iso).getTime()) / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  return day(iso, now) === 'Today' ? clock(iso) : day(iso, now);
};
/** A local space has one person, this computer's: "You". */
export const nameOf = (actor: Actor): string => (actor.kind === 'person' ? 'You' : actor.name);

const allDecisions = (state: PlanState) => [...state.decisions, ...state.addedDecisions];

export function stateView(state: PlanState, now: Date): SpaceStateView {
  const kind = spaceKinds[state.kind ?? 'plan'];
  const steps = state.steps.length;
  return {
    stage: state.stage,
    stageWord: STAGE_WORD[state.stage],
    stageLine: state.version > 0 ? `Version ${state.version}${steps > 0 ? ` · ${steps} ${steps === 1 ? 'step' : 'steps'}` : ''}` : undefined,
    title: state.title,
    summary: state.summary,
    goal: state.goal,
    facts: state.facts,
    decisions: allDecisions(state).map((d) => ({ id: d.id, text: d.chosen })),
    status: state.status,
    statusNote: state.stateUpdated ? { text: `Updated ${ago(state.stateUpdated.at, now)} · ${nameOf(state.stateUpdated.by)}`, warn: false } : undefined,
    sections: kind.sections.map(({ key, label }) => ({ key, label, entries: (state.sections[key] ?? []).map((e) => ({ text: e.text, detail: e.detail, file: e.file ? { path: e.file, openable: false } : undefined })) })),
    steps: state.steps.map((s) => ({
      id: s.id,
      title: s.title,
      status: s.status,
      note: s.status === 'needs_you' ? (s.note ?? s.needs) : s.note,
      detail: s.detail,
      doneOn: s.status === 'done' && s.at ? new Date(s.at).toLocaleDateString([], { month: 'short', day: 'numeric' }) : undefined,
    })),
    noSteps: 'No steps yet',
  };
}

export function overviewView(state: PlanState, now: Date): SpaceOverviewView {
  const questions = Object.values(state.questions).filter((q) => !q.answer).length;
  const today = day(now.toISOString(), now);
  return {
    thread: { questions, forYou: questions > 0 },
    decisions: { count: allDecisions(state).length, today: 0 },
    files: [],
    artifacts: [],
    links: Object.values(state.refs).map((ref) => ({ url: ref.url, key: ref.key, title: ref.title, provider: ref.provider, meta: day(ref.at, now) === today ? `Added ${clock(ref.at)}` : `Added ${day(ref.at, now)}` })),
  };
}

export const threadDecisions = (state: PlanState): SpaceThreadDecision[] => allDecisions(state).map((d) => ({ id: d.id, title: d.title, chosen: d.chosen, why: d.why, turnedDown: d.turnedDown }));

/**
 * One event's parts in the thread, or none (an event the thread does not show). `cardOf`: the answering card for an
 * open question (spaceQuestion.tsx); without it an open question is read-only (`asked`).
 */
export function partsOf(recorded: Recorded, state: PlanState, cardOf?: (q: AskedQuestion) => ReactNode): SpaceThreadPart[] {
  const e = recorded.event;
  const key = String(recorded.seq);
  const text = (words: string): SpaceThreadPart[] => [{ key, kind: 'text', text: words }];
  switch (e.type) {
    case 'plan.created':
      return text('Made this space');
    case 'version.sent':
      return text(`Sent version ${e.version}`);
    case 'plan.sent_back':
      return text(`Sent version ${e.version} back${e.comments.length ? ` with ${e.comments.length} ${e.comments.length === 1 ? 'comment' : 'comments'}` : ''}`);
    case 'plan.started':
      return text(`Started version ${e.version}`);
    case 'plan.done':
      return text('Finished this space');
    case 'message.posted':
      return [{ key, kind: 'message', text: e.text }];
    case 'decision.added':
      return [{ key, kind: 'done', text: `Added to Key decisions: ${e.decision.chosen}` }];
    case 'step.updated': {
      const step = state.steps.find((s) => s.id === e.stepId);
      return step && e.status === 'done' ? [{ key, kind: 'done', text: step.title }] : [];
    }
    case 'question.asked': {
      const q = state.questions[e.questionId];
      const choice = q?.answer?.choiceId ? q.choices.find((c) => c.id === q.answer!.choiceId)?.label : undefined;
      return [
        {
          key,
          kind: 'question',
          question: q?.answer
            ? { state: 'answered', prompt: e.prompt, choices: e.choices.map((c) => c.label), answer: [choice, q.answer.text].filter(Boolean).join('. ') }
            : cardOf
              ? { state: 'open', prompt: e.prompt, choices: [], card: cardOf({ questionId: e.questionId, prompt: e.prompt, choices: e.choices, pick: e.pick, why: e.why }) }
              : { state: 'asked', prompt: e.prompt, choices: e.choices.map((c) => ({ label: c.label, recommended: c.id === e.pick })), note: e.why },
        },
      ];
    }
    case 'ref.put':
      return [{ key, kind: 'ref', link: { url: e.ref.url, provider: e.ref.provider, key: e.ref.key, title: e.ref.title }, subtitle: e.ref.title ?? e.ref.url }];
    case 'comments.sent':
      return text(`Sent ${e.comments.length} ${e.comments.length === 1 ? 'comment' : 'comments'} to ${e.to.name}`);
    case 'comment.added':
      return text('Commented');
    case 'comment.replied':
      return text('Replied to a comment');
    case 'comment.resolved':
      return text('Resolved a comment');
    case 'comment.reopened':
      return text('Reopened a comment');
    default:
      return [];
  }
}
