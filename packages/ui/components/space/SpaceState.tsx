import { type ReactNode, useState } from "react";
import { Chevron, StageIcon, StepIcon } from "./icons";
import { SpaceText } from "./SpaceText";
import type { SpaceDecision, SpaceSection, SpaceStateView, SpaceStep } from "./types";

const beforeStart = (stage: SpaceStateView["stage"]) => stage !== "started" && stage !== "done";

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

const Decisions = ({ decisions }: { decisions: readonly SpaceDecision[] }) => {
  const [open, setOpen] = useState(false);
  const first = decisions[0];

  if (first === undefined) return null;

  return (
    <section className="pn-space-block">
      <h2 className="pn-space-head" data-size="decisions">
        Key decisions
      </h2>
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
          <span>
            {decisions.length === 1 ? first.text : `${first.text}, and ${String(decisions.length - 1)} more`}
          </span>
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
        <p dir="auto">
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
  onOpenFile,
}: {
  sections: readonly SpaceSection[];
  onOpenFile: ((path: string) => void) | undefined;
}) =>
  sections.map(({ key, label, entries }) =>
    entries.length === 0 ? null : (
      <section key={key} className="pn-space-block">
        <h3 className="pn-space-subhead">{label}</h3>
        <div className="pn-space-entries">
          {entries.map((entry, index) => (
            <div key={`${String(index)}-${entry.text}`} className="pn-space-entry">
              <p dir="auto">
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

const StepLine = ({ step }: { step: SpaceStep }) => {
  if (step.status === "needs_you")
    return (
      <span className="pn-space-small">
        <span className="pn-space-flag" data-tone="risk">
          Needs you
        </span>{" "}
        <SpaceText text={step.note ?? ""} />
      </span>
    );

  if (step.status === "blocked")
    return (
      <span dir="auto" className="pn-space-small">
        <span className="pn-space-flag" data-tone="blocked">
          Blocked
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

const StepRow = ({ step }: { step: SpaceStep }) => (
  <div data-step={step.id} className="pn-space-step" data-status={step.status}>
    <span className="pn-space-step-icon">
      <StepIcon status={step.status} />
    </span>
    <span className="pn-space-step-body">
      <span dir="auto" className="pn-space-step-title">
        <SpaceText text={step.title} />
      </span>
      <StepLine step={step} />
    </span>
  </div>
);

const Steps = ({ space }: { space: SpaceStateView }) => {
  const [showDropped, setShowDropped] = useState(false);

  if (space.steps.length === 0) return <p className="pn-space-empty">{space.noSteps}</p>;

  const live = space.steps.filter((step) => step.status !== "dropped");
  const dropped = space.steps.filter((step) => step.status === "dropped");

  return (
    <div className="pn-space-steps">
      {live.map((step) => (
        <StepRow key={step.id} step={step} />
      ))}
      {dropped.length > 0 && (
        <button
          type="button"
          aria-expanded={showDropped}
          className="pn-space-dropped"
          onClick={() => {
            setShowDropped((was) => !was);
          }}
        >
          {dropped.length} dropped
          <Chevron open={showDropped} />
        </button>
      )}
      {showDropped &&
        dropped.map((step) => (
          <StepRow key={step.id} step={step} />
        ))}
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
}: {
  space: SpaceStateView;
  /** The host's own title (an editable one); default: the title as a heading. */
  title?: ReactNode;
  /** Drawn after the facts: the host's notes. */
  notes?: ReactNode;
  onOpenFile?: ((path: string) => void) | undefined;
}) => {
  const written = space.sections.some((section) => section.entries.length > 0);

  return (
    <div className="pn-space">
      {beforeStart(space.stage) && space.stageWord !== undefined && (
        <div className="pn-space-stage">
          <StageIcon stage={space.stage} />
          <span className="pn-space-stage-word">{space.stageWord}</span>
          {space.stageLine !== undefined && <span className="pn-space-stage-line">{space.stageLine}</span>}
        </div>
      )}
      <div className="pn-space-about">
        {title ?? (
          <h1 dir="auto" className="pn-space-title">
            {space.title === "" ? "Untitled" : space.title}
          </h1>
        )}
        {space.summary !== "" && (
          <p dir="auto" className="pn-space-summary">
            <SpaceText text={space.summary} />
          </p>
        )}
        {beforeStart(space.stage) && space.goal !== undefined && (
          <p dir="auto" className="pn-space-goal">
            <span>Goal:</span> {space.goal}
          </p>
        )}
        <Facts facts={space.facts} />
        {notes}
      </div>
      <Decisions decisions={space.decisions} />
      <section className="pn-space-block pn-space-progress">
        <h2 className="pn-space-head" data-size="progress">
          Progress
        </h2>
        <Status space={space} />
        {written ? <Sections sections={space.sections} onOpenFile={onOpenFile} /> : <Steps space={space} />}
      </section>
    </div>
  );
};
