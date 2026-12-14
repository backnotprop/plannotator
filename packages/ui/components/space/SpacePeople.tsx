import { type ReactNode, useEffect, useId, useLayoutEffect, useMemo, useRef } from "react";
import { type SpaceLabelsInput, spaceLabels } from "./labels";
import { useSpacePopups } from "./lazyPopups";
import { type Group, initials, peopleOrder } from "./people";
import type { SpacePerson } from "./types";

export { agentLine, initials, peopleOrder } from "./people";

const hoverDelay = 200;

const Face = ({ group }: { group: Group }) => (
  <span aria-hidden className="pn-space-face" data-me={group.person.me ? "" : undefined}>
    {group.person.me ? "Y" : initials(group.person.name)}
    {group.online && <span className="pn-space-dot" />}
  </span>
);

interface Intent {
  readonly id: string;
  readonly press: boolean;
  readonly at: number;
}

/**
 * The people in a space, people first: hover or press a face to see that
 * person's agents and what each is doing.
 */
export const SpacePeople = ({
  people,
  now,
  size = 24,
  max = 12,
  className,
  labels: given,
  portalContainer,
}: {
  people: readonly SpacePerson[];
  now: number;
  size?: 22 | 24 | undefined;
  /** Faces shown before the rest fold into "+N"; at least 1. */
  max?: number | undefined;
  className?: string | undefined;
  labels?: SpaceLabelsInput | undefined;
  /** Where the card portals (default: body); pass the element that sets your theme. */
  portalContainer?: HTMLElement | null | undefined;
}) => {
  const labels = spaceLabels(given);
  const groups = peopleOrder(people);
  const prefix = useId();
  const { popups, ask } = useSpacePopups();
  const handle = useMemo(() => popups?.createPeopleHandle(), [popups]);
  const intent = useRef<Intent | undefined>(undefined);
  const focused = useRef<string | undefined>(undefined);

  useLayoutEffect(() => {
    if (handle === undefined || focused.current === undefined) return;

    document.getElementById(focused.current)?.focus();
    focused.current = undefined;
  }, [handle]);

  useEffect(() => {
    const wanted = intent.current;

    if (handle === undefined || wanted === undefined) return undefined;

    intent.current = undefined;

    if (wanted.press) {
      handle.open(wanted.id);

      return undefined;
    }

    const timer = setTimeout(
      () => {
        if (document.getElementById(wanted.id)?.matches(":hover") === true) handle.open(wanted.id);
      },
      Math.max(0, hoverDelay - (performance.now() - wanted.at)),
    );

    return () => {
      clearTimeout(timer);
    };
  }, [handle]);

  if (groups.length === 0) return null;

  const room = Math.max(1, Math.floor(max));
  const fits = groups.length <= room ? groups.length : Math.max(1, room - 1);
  const rest = groups.slice(fits);

  const trigger = (id: string, label: string, shown: readonly Group[], face: ReactNode) =>
    popups !== undefined && handle !== undefined ? (
      <popups.PeopleTrigger key={id} id={id} label={label} groups={shown} handle={handle}>
        {face}
      </popups.PeopleTrigger>
    ) : (
      <button
        key={id}
        id={id}
        type="button"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={false}
        className="pn-space-face-button"
        onPointerEnter={() => {
          intent.current ??= { id, press: false, at: performance.now() };
          ask();
        }}
        onFocus={() => {
          focused.current = id;
          ask();
        }}
        onBlur={(event) => {
          if (focused.current === id && event.relatedTarget !== null) focused.current = undefined;
        }}
        onClick={() => {
          intent.current = { id, press: true, at: performance.now() };
          ask();
        }}
      >
        {face}
      </button>
    );

  return (
    <div
      role="group"
      aria-label={labels.people}
      className={`pn-space-people${className === undefined ? "" : ` ${className}`}`}
      data-size={size}
    >
      {groups.slice(0, fits).map((group) => trigger(`${prefix}-${group.person.id}`, group.person.name, [group], <Face group={group} />))}
      {rest.length > 0 &&
        trigger(
          `${prefix}-more`,
          labels.morePeople(rest.length),
          rest,
          <span aria-hidden className="pn-space-face">
            +{rest.length}
          </span>,
        )}
      {popups !== undefined && handle !== undefined && (
        <popups.PeopleCards handle={handle} now={now} labels={labels} container={portalContainer} />
      )}
    </div>
  );
};
