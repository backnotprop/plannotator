/**
 * The question card's grouped layout (the owner's pick "A · Stakes, then choices", 2026-12-09, with the owner's
 * layout changes of the same day). A card with any of the parts below draws its groups; a card with none draws
 * exactly as before (none of this renders).
 *
 * 0. The agent's context, directly under the question, as today.
 * 1. What rides on it: Goal, Stakes (with "Can't be undone" at its end), Stopped and Holds up, each a row with a
 *    raised badge (icon + word) and its text. The badges share one column as wide as the widest badge; on a narrow
 *    card each badge sits above its text, which takes the full width.
 * 2. The choices, under a quiet "Your options" caption; the agent's Why and each assumption sit under the
 *    recommended choice (`QuestionReasoning`).
 * 3. "Based on", at the bottom, only when there is something to look at (small previews) or a Details fold.
 *
 * The Inbox opts into Ledger. Flat labels share a column even on phones and a rule leads into the choices.
 * Other hosts keep the raised badges and captions described above.
 */
import { FoldChev } from '../inbox-thread/FoldChev';
import React, { useId, useState } from 'react';
import type { ParsedQuestion, QuestionDetails } from '@plannotator/core/question-block';
import { QuestionIcon, type QuestionIconName } from './questionIcons';
import { plainReason } from './QuestionLooks';

type Inline = (text: string) => React.ReactNode;
export type QuestionBadgeTone = 'neutral' | 'primary' | 'warning';

const BADGE_FACE: Record<QuestionBadgeTone, React.CSSProperties> = {
  neutral: {
    color: 'var(--muted-foreground)',
    background: 'linear-gradient(var(--ib-pill-top, var(--card)), var(--ib-pill-bot, color-mix(in oklab, var(--card) 93%, var(--muted))))',
  },
  primary: {
    color: 'var(--primary)',
    background: 'linear-gradient(color-mix(in oklab, var(--primary) 5%, var(--card)), color-mix(in oklab, var(--primary) 11%, var(--card)))',
  },
  warning: {
    color: 'color-mix(in oklab, var(--warning) 80%, var(--foreground))',
    background: 'linear-gradient(color-mix(in oklab, var(--warning) 7%, var(--card)), color-mix(in oklab, var(--warning) 15%, var(--card)))',
  },
};
const BADGE_SHADOW = 'var(--ib-pill-shadow, inset 0 1px 0 var(--card), 0 0 0 0.5px color-mix(in oklab, var(--foreground) 13%, transparent), 0 1px 1px color-mix(in oklab, var(--foreground) 8%, transparent))';

/**
 * Each badge's icon, in one place: the owner's pick for a badge is a one-line change here. `null` draws the badge as
 * its word alone. (Stakes: a target, Pierre's `Conflict`, the owner's pick on 2026-12-09.)
 */
export const QUESTION_BADGE_ICONS: Record<'goal' | 'stakes' | 'stopped' | 'holdsUp', QuestionIconName | null> = {
  goal: 'Flag',
  stakes: 'Conflict',
  stopped: 'WarningOctogonFill',
  holdsUp: 'Waiting',
};

/** A fact label, either flat (Ledger) or on a raised badge. */
export function QuestionBadge({ icon, tone = 'neutral', flat, children }: { icon: QuestionIconName | null; tone?: QuestionBadgeTone; flat?: boolean; children: React.ReactNode }) {
  return (
    <span
      className={flat
        ? 'annotation-exclude inline-flex h-5 select-none items-center gap-1.5 text-[12.5px] font-[550] leading-none @max-[30rem]/qcard:text-[12px]'
        : 'annotation-exclude mt-0.5 inline-flex h-5 shrink-0 select-none items-center gap-[5px] rounded-[6px] px-[7px] pt-px text-[11.5px] font-[550] leading-none @max-[30rem]/qcard:mt-0 @max-[30rem]/qcard:justify-self-start'}
      style={flat ? undefined : { ...BADGE_FACE[tone], boxShadow: BADGE_SHADOW }}
      data-pinpoint-ignore=""
      data-question-badge={tone}
      // The row's text says the word to a screen reader once ("Goal: …"), so the badge is not read twice.
      aria-hidden="true"
    >
      {icon && <QuestionIcon name={icon} size={12} className="shrink-0" />}
      <span className="whitespace-nowrap">{children}</span>
    </span>
  );
}

/** Whether the card has what rides on it (group 1). */
export const questionRidesOn = (question: ParsedQuestion): boolean => !!question.goal || !!question.stakes || !!question.waits;

interface RowProps {
  part: string;
  flat?: boolean;
  icon: QuestionIconName | null;
  tone?: QuestionBadgeTone;
  word: string;
  id?: string;
  children: React.ReactNode;
  /** Drawn after the words, outside them (Stakes' "Can't be undone"). */
  after?: React.ReactNode;
}

// The words alone carry the part (and the id the card's description names), as the plain lines did before. Each row
// takes the group's two columns (subgrid), so every badge is as wide as the widest; narrow, one column: badge, then text.
const Row = ({ part, flat, icon, tone, word, id, children, after }: RowProps) => (
  <div className="col-span-full grid grid-cols-subgrid items-start @max-[30rem]/qcard:gap-y-1" data-question-row={part}>
    <QuestionBadge icon={icon} tone={tone} flat={flat}>{word}</QuestionBadge>
    {/* The agent's words set the direction (`dir="auto"`: Hebrew or Arabic from the right); the spoken label has a `dir` of its own, which keeps it out. */}
    <p className="m-0 min-w-0 text-[13px] leading-5 text-foreground/90" dir="auto">
      <span className="sr-only" dir="auto">{word}: </span>
      <span id={id} data-question-part={part}>{children}</span>
      {after && <> {after}</>}
    </p>
  </div>
);

/** Group 1, under the context. `irreversible` is the "Can't be undone" tag, drawn at the end of the Stakes line. */
export function QuestionRidesOn({
  question,
  inline,
  stakesId,
  flat,
  irreversible,
  roomy,
}: {
  question: ParsedQuestion;
  inline: Inline;
  stakesId: string;
  flat?: boolean;
  irreversible: React.ReactNode;
  /** Under pictures shown first (QuestionSeen): more room above, so the stack before the choices does not crowd. */
  roomy?: boolean;
}) {
  return (
    <div
      className={`${roomy ? 'mt-3.5' : flat ? 'mt-2' : 'mt-2.5'} ${flat
        ? 'grid grid-cols-[max-content_minmax(0,1fr)] gap-x-2 gap-y-1.5 @max-[19rem]/qcard:grid-cols-[minmax(0,1fr)]'
        : 'grid grid-cols-[max-content_minmax(0,1fr)] gap-x-2.5 gap-y-1.5 @max-[30rem]/qcard:grid-cols-[minmax(0,1fr)] @max-[30rem]/qcard:gap-y-2.5'}`}
      data-question-group="rides-on"
    >
      {question.goal && <Row flat={flat} part="goal" icon={QUESTION_BADGE_ICONS.goal} tone="primary" word="Goal">{inline(question.goal)}</Row>}
      {question.stakes && (
        <Row flat={flat} part="stakes" icon={QUESTION_BADGE_ICONS.stakes} word="Stakes" id={stakesId} after={irreversible}>
          {inline(question.stakes)}
        </Row>
      )}
      {question.waits?.stopped && (
        <Row flat={flat} part="stopped" icon={QUESTION_BADGE_ICONS.stopped} tone="warning" word="Stopped">{inline(question.waits.stopped)}</Row>
      )}
      {question.waits?.holdsUp && (
        <Row flat={flat} part="holds-up" icon={QUESTION_BADGE_ICONS.holdsUp} tone="warning" word="Holds up">{inline(question.waits.holdsUp.join('; '))}</Row>
      )}
    </div>
  );
}

/** A group's quiet caption ("Your options", "Based on"): sentence case, never uppercase. */
export const QuestionGroupCaption = ({ part, children }: { part: string; children: React.ReactNode }) => (
  <p className="annotation-exclude m-0 select-none text-[12px] font-medium leading-4 text-muted-foreground" data-pinpoint-ignore="" data-question-group-caption={part}>
    {children}
  </p>
);

/**
 * The agent's Why as a quiet line with the bulb. Under the recommended row it has no "Why <label>:" words (the
 * Recommended tag above marks the choice); under picture tiles (no row to hang it under) `label` names what it explains.
 */
export function QuestionWhyLine({ why, inline, id, label }: { why: string; inline: Inline; id?: string; label?: React.ReactNode }) {
  return (
    <p id={id} className="m-0 flex items-start gap-2 text-[12.5px] leading-[1.45] text-muted-foreground" data-question-part="why">
      <span className="inline-flex h-[18px] w-3 shrink-0 items-center" aria-hidden="true">
        <QuestionIcon name="Bulb" size={12} />
      </span>
      {/* The reason's own words set the direction; the label (or the spoken "Why:") has a `dir` of its own, which keeps it out. */}
      <span className="min-w-0" dir="auto">
        {label ? <><span className="font-medium text-foreground/80" dir="auto">{label}</span>{' '}</> : <span className="sr-only" dir="auto">Why: </span>}
        {inline(why)}
      </span>
    </p>
  );
}

/** Group 3: "Based on", then what the card rests on (the previews, the Details fold); never the context. */
export const QuestionBasedOn = ({ children, caption = true }: { children: React.ReactNode; caption?: boolean }) => (
  <div className="mt-3" data-question-group="based-on">
    {caption && <QuestionGroupCaption part="based-on">Based on</QuestionGroupCaption>}
    {children}
  </div>
);

/**
 * `Details:` as one line (list icon, the agent's summary, the Inbox's fold chevron after it) that opens its body in place.
 * Closed at first. The button is named "Details: <summary>" and says whether it is open.
 */
export function QuestionDetailsFold({ details, renderBody }: { details: QuestionDetails; renderBody: (markdown: string) => React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const bodyId = `q-details-${useId().replace(/:/g, '')}`;
  return (
    <div className="annotation-exclude mt-1" data-pinpoint-ignore="" data-question-part="details">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((was) => !was)}
        className="-mx-1.5 flex w-[calc(100%+0.75rem)] cursor-pointer items-start gap-2 rounded-md border-0 bg-transparent px-1.5 py-1 text-left text-[13px] leading-5 text-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring pointer-coarse:min-h-11"
        data-question-details-toggle=""
        data-fold-row=""
      >
        <span className="inline-flex h-5 w-3 shrink-0 items-center text-muted-foreground" aria-hidden="true">
          <QuestionIcon name="ListUnordered" size={12} />
        </span>
        {/* The agent's summary sets the direction; the spoken "Details:" has a `dir` of its own, which keeps it out. */}
        <span className="min-w-0" dir="auto">
          <span className="sr-only" dir="auto">Details: </span>
          {plainReason(details.summary)}
        </span>
        <span className="-ml-2 inline-flex h-5 shrink-0 items-center">
          <FoldChev open={open} />
        </span>
      </button>
      {/* Open, it ends with the space the card leaves under its other groups (none while closed: it is hidden). */}
      <div id={bodyId} hidden={!open} className="pb-3 pl-5" data-question-details-body="">
        {open && renderBody(details.body)}
      </div>
    </div>
  );
}
