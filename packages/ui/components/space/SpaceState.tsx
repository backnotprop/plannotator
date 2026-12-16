import { type ReactNode, useState } from "react";
import { Chevron, StageIcon, StepIcon } from "./icons";
import { defaultSpaceLabels, type SpaceLabels, type SpaceLabelsInput, spaceLabels } from "./labels";
import { SpaceText } from "./SpaceText";
import type { SpaceDecision, SpaceSection, SpaceStage, SpaceStateView, SpaceStep } from "./types";

type Level = 1 | 2 | 3 | 4;

const Heading = ({
  level,
  className,
  size,
  auto = false,
  children,
}: {
  level: number;
  className: string;
  size?: "decisions" | "progress";
  auto?: boolean;
  children: ReactNode;
}) => {
  const Tag = `h${String(Math.min(level, 6))}` as "h1";

  return (
    <Tag className={className} data-size={size} dir={auto ? "auto" : undefined}>
      {children}
    </Tag>
  );
};

const beforeStart = (stage: SpaceStage) => stage !== "started" && stage !== "done";

const Facts = ({ facts }: { facts: readonly string[] }) =>
  facts.length === 0 ? null : (
    <ul className="pn-space-facts">
      {facts.map((fact, index) => (
        <li key={`${String(index)}-${fact}`}>
          <span aria-hidden className="pn-space-bullet" />
          <span dir="auto">
            <SpaceText text={fact} />
          </span>
        </li>
      ))}
    </ul>
  );

const DecisionList = ({ decisions }: { decisions: readonly SpaceDecision[] }) => (
  <div className="pn-space-decisions">
    {decisions.map((decision) => (
      <p key={decision.id} dir="auto">
        <SpaceText text={decision.text} />
        {decision.by !== undefined && <span className="pn-space-faint"> · {decision.by}</span>}
      </p>
    ))}
  </div>
);

const Decisions = ({
  decisions,
  labels,
  level,
}: {
  decisions: readonly SpaceDecision[];
  labels: SpaceLabels;
  level: number;
}) => {
  const [open, setOpen] = useState(false);
  const first = decisions[0];

  if (first === undefined) return null;

  return (
    <section className="pn-space-block">
      <Heading level={level} className="pn-space-head" size="decisions">
        {labels.keyDecisions}
      </Heading>
      <div className="pn-space-wide">
        <DecisionList decisions={decisions} />
      </div>
      <div className="pn-space-narrow">
        <button
          type="button"
          aria-expanded={open}
          className="pn-space-fold"
          onClick={() => {
            setOpen((was) => !was);
          }}
        >
          <span>{decisions.length === 1 ? first.text : labels.andMore(first.text, decisions.length - 1)}</span>
          <Chevron open={open} />
        </button>
        {open && <DecisionList decisions={decisions} />}
      </div>
    </section>
  );
};

const Status = ({ space }: { space: SpaceStateView }) => {
  const { status, statusNote } = space;

  if (status === undefined && statusNote === undefined) return null;

  return (
    <div className="pn-space-status">
      {status !== undefined && (
        <p dir="auto" className="pn-space-status-text">
          <span className="pn-space-word" data-tone={status.tone}>
            {/[.!?:]$/u.test(status.word) ? status.word : `${status.word}.`}
          </span>{" "}
          <SpaceText text={status.text} />
        </p>
      )}
      {statusNote !== undefined && (
        <p className="pn-space-note" data-warn={statusNote.warn ? "" : undefined}>
          {statusNote.text}
        </p>
      )}
    </div>
  );
};

const Sections = ({
  sections,
  level,
  onOpenFile,
}: {
  sections: readonly SpaceSection[];
  level: number;
  onOpenFile: ((path: string) => void) | undefined;
}) =>
  sections.map(({ key, label, entries }) =>
    entries.length === 0 ? null : (
      <section key={key} className="pn-space-block">
        <Heading level={level} className="pn-space-subhead">
          {label}
        </Heading>
        <div className="pn-space-entries">
          {entries.map((entry, index) => (
            <div key={`${String(index)}-${entry.text}`} className="pn-space-entry">
              <p dir="auto" className="pn-space-entry-text">
                <SpaceText text={entry.text} />
              </p>
              {entry.detail !== undefined && (
                <p dir="auto" className="pn-space-small">
                  <SpaceText text={entry.detail} />
                </p>
              )}
              {entry.file !== undefined &&
                (entry.file.openable && onOpenFile !== undefined ? (
                  <button
                    type="button"
                    className="pn-space-file"
                    onClick={() => {
                      if (entry.file !== undefined) onOpenFile(entry.file.path);
                    }}
                  >
                    {entry.file.path}
                  </button>
                ) : (
                  <span className="pn-space-file">{entry.file.path}</span>
                ))}
            </div>
          ))}
        </div>
      </section>
    ),
  );

const StepLine = ({ step, labels }: { step: SpaceStep; labels: SpaceLabels }) => {
  if (step.status === "needs_you")
    return (
      <span className="pn-space-small">
        <span className="pn-space-flag" data-tone="risk">
          {labels.stepStatus.needs_you}
        </span>{" "}
        <SpaceText text={step.note ?? ""} />
      </span>
    );

  if (step.status === "blocked")
    return (
      <span dir="auto" className="pn-space-small">
        <span className="pn-space-flag" data-tone="blocked">
          {labels.stepStatus.blocked}
        </span>
        {step.note !== undefined && (
          <>
            {" · "}
            <SpaceText text={step.note} />
          </>
        )}
      </span>
    );

  const text = step.note ?? step.detail ?? (step.status === "doing" ? step.started : undefined);
  const day = step.status === "done" ? step.doneOn : undefined;
  const { pull } = step;

  if (text === undefined && day === undefined && pull === undefined) return null;

  return (
    <span dir="auto" className="pn-space-small">
      {text !== undefined && <SpaceText text={text} />}
      {day !== undefined && `${text === undefined ? "" : " · "}${day}`}
      {pull !== undefined && (
        <>
          {text === undefined && day === undefined ? "" : " · "}
          <a href={pull.url} target="_blank" rel="noreferrer" className="pn-space-link">
            {pull.label}
          </a>
        </>
      )}
    </span>
  );
};

const shownWord = (status: SpaceStep["status"]) => status === "needs_you" || status === "blocked";

const StepRow = ({ step, labels }: { step: SpaceStep; labels: SpaceLabels }) => (
  <li data-step={step.id} className="pn-space-step" data-status={step.status}>
    <span
      className="pn-space-step-icon"
      {...(shownWord(step.status) ? { "aria-hidden": true } : { role: "img", "aria-label": labels.stepStatus[step.status] || defaultSpaceLabels.stepStatus[step.status] })}
    >
      <StepIcon status={step.status} />
    </span>
    <span className="pn-space-step-body">
      <span dir="auto" className="pn-space-step-title">
        <SpaceText text={step.title} />
      </span>
      <StepLine step={step} labels={labels} />
    </span>
  </li>
);

const Steps = ({ space, labels }: { space: SpaceStateView; labels: SpaceLabels }) => {
  const [showDropped, setShowDropped] = useState(false);

  if (space.steps.length === 0) return <p className="pn-space-empty">{space.noSteps}</p>;

  const live = space.steps.filter((step) => step.status !== "dropped");
  const dropped = space.steps.filter((step) => step.status === "dropped");

  return (
    <div className="pn-space-steps">
      <ol className="pn-space-step-list">
        {live.map((step) => (
          <StepRow key={step.id} step={step} labels={labels} />
        ))}
      </ol>
      {dropped.length > 0 && (
        <button
          type="button"
          aria-expanded={showDropped}
          className="pn-space-dropped"
          onClick={() => {
            setShowDropped((was) => !was);
          }}
        >
          {labels.dropped(dropped.length)}
          <Chevron open={showDropped} />
        </button>
      )}
      {showDropped && (
        <ol className="pn-space-step-list">
          {dropped.map((step) => (
            <StepRow key={step.id} step={step} labels={labels} />
          ))}
        </ol>
      )}
    </div>
  );
};

/**
 * A space's state, as people trust it: what it is, what to know, key
 * decisions, and progress (the status, then the kind's sections or the steps).
 * Draws only what it is given; the host passes the words and its own
 * editable title or notes as slots.
 */
export const SpaceState = ({
  space,
  title,
  notes,
  onOpenFile,
  labels: given,
  headingLevel = 1,
}: {
  space: SpaceStateView;
  /** The host's own title (an editable one); default: the title as a heading. */
  title?: ReactNode;
  /** Drawn after the facts: the host's notes. */
  notes?: ReactNode;
  onOpenFile?: ((path: string) => void) | undefined;
  labels?: SpaceLabelsInput | undefined;
  /** The title's heading level; sections sit one below it. Default 1. */
  headingLevel?: Level | undefined;
}) => {
  const labels = spaceLabels(given);
  const stage = space.stage ?? "started";
  const written = space.sections.some((section) => section.entries.length > 0);

  return (
    <div className="pn-space">
      {beforeStart(stage) && space.stageWord !== undefined && (
        <div className="pn-space-stage">
          <StageIcon stage={stage} />
          <span className="pn-space-stage-word">{space.stageWord}</span>
          {space.stageLine !== undefined && <span className="pn-space-stage-line">{space.stageLine}</span>}
        </div>
      )}
      <div className="pn-space-about">
        {title ?? (
          <Heading level={headingLevel} className="pn-space-title" auto>
            {space.title === "" ? labels.untitled : space.title}
          </Heading>
        )}
        {space.summary !== "" && (
          <p dir="auto" className="pn-space-summary">
            <SpaceText text={space.summary} />
          </p>
        )}
        {beforeStart(stage) && space.goal !== undefined && (
          <p dir="auto" className="pn-space-goal">
            <span>{labels.goal}</span> {space.goal}
          </p>
        )}
        <Facts facts={space.facts} />
        {notes}
      </div>
      <Decisions decisions={space.decisions} labels={labels} level={headingLevel + 1} />
      <section className="pn-space-block pn-space-progress">
        <Heading level={headingLevel + 1} className="pn-space-head" size="progress">
          {labels.progress}
        </Heading>
        <Status space={space} />
        {written ? (
          <Sections sections={space.sections} level={headingLevel + 2} onOpenFile={onOpenFile} />
        ) : (
          <Steps space={space} labels={labels} />
        )}
      </section>
    </div>
  );
};
