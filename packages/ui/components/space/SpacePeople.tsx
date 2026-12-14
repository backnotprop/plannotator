import { Popover } from "@base-ui/react/popover";
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { type SpaceLabels, type SpaceLabelsInput, spaceLabels } from "./labels";
import { agentLine, type Group, initials, peopleOrder } from "./people";
import type { SpacePerson } from "./types";

export { agentLine, initials, peopleOrder } from "./people";

const hoverDelay = 200;

type Handle = ReturnType<typeof Popover.createHandle<readonly string[]>>;

const Card = ({ group, now, labels }: { group: Group; now: number; labels: SpaceLabels }) => (
  <>
    <div className="pn-space-card-person">
      <span>{group.person.name}</span>
      {group.online && <span className="pn-space-faint">{labels.online}</span>}
    </div>
    {group.agents.length > 0 && <div className="pn-space-card-rule" />}
    {group.agents.map((agent) => (
      <div key={agent.id} className="pn-space-card-agent">
        <span className="pn-space-card-mark" data-away={agent.presence.kind === "online" ? undefined : ""}>
          {agent.mark}
        </span>
        <span className="pn-space-card-text">
          <span className="pn-space-card-name">
            {agent.name}
            {agent.computer !== undefined && agent.computer !== "" && (
              <span className="pn-space-faint"> · {agent.computer}</span>
            )}
          </span>
          <span dir="auto" className="pn-space-card-line">
            {agentLine(agent, now, labels)}
          </span>
        </span>
      </div>
    ))}
  </>
);

const Face = ({ group }: { group: Group }) => (
  <span aria-hidden className="pn-space-face" data-me={group.person.me ? "" : undefined}>
    {group.person.me ? "Y" : initials(group.person.name)}
    {group.online && <span className="pn-space-dot" />}
  </span>
);

const whenIdle = (run: () => void) => {
  if (typeof requestIdleCallback === "function") {
    const id = requestIdleCallback(run, { timeout: 2000 });

    return () => {
      cancelIdleCallback(id);
    };
  }

  const id = setTimeout(run, 1);

  return () => {
    clearTimeout(id);
  };
};

// A tap focuses and enters the face before its click: mounting then would swap the button under the
// finger and lose the click. Only a mouse hover or keyboard focus mounts early; a tap mounts on its click.
const keyboardFocus = (el: Element) => {
  try {
    return el.matches(":focus-visible");
  } catch {
    return false;
  }
};

interface Intent {
  readonly id: string;
  readonly press: boolean;
  readonly at: number;
}

/**
 * The people in a space, people first: hover or press a face to see that
 * person's agents and what each is doing. The popover mounts once the row has
 * drawn and the page is idle (or at the first hover, focus or press), so a
 * space's first draw doesn't pay for it; what happened before then carries over.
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
  const room = Math.max(1, Math.floor(max));
  const fits = groups.length <= room ? groups.length : Math.max(1, room - 1);
  const rest = groups.slice(fits);
  const byId = new Map(groups.map((group) => [group.person.id, group]));
  const idsOf = new Map<string, readonly string[]>([
    ...groups.slice(0, fits).map((group) => [`${prefix}-${group.person.id}`, [group.person.id]] as const),
    [`${prefix}-more`, rest.map((group) => group.person.id)] as const,
  ]);
  const [handle, setHandle] = useState<Handle>();
  const row = useRef<HTMLDivElement>(null);
  const intent = useRef<Intent | undefined>(undefined);
  const focused = useRef<string | undefined>(undefined);
  const openIds = useRef<readonly string[]>([]);
  // A press before the mount opens the card through the handle, which Base UI doesn't count as a press;
  // the next press on that face then closes it, as a press-opened card does.
  const replayed = useRef<string | undefined>(undefined);
  const [gone, setGone] = useState(false);

  const ready = () => {
    const active = document.activeElement;

    focused.current = active instanceof HTMLElement && active.id !== "" && row.current?.contains(active) === true ? active.id : undefined;
    setHandle((was) => was ?? Popover.createHandle<readonly string[]>());
  };

  useEffect(() => (handle === undefined ? whenIdle(ready) : undefined), [handle]);

  useLayoutEffect(() => {
    const id = focused.current;

    focused.current = undefined;

    if (handle === undefined || id === undefined) return;

    const lost = document.activeElement === null || document.activeElement === document.body;

    if (lost) document.getElementById(id)?.focus();
  }, [handle]);

  useEffect(() => {
    const wanted = intent.current;

    intent.current = undefined;

    if (handle === undefined || wanted === undefined) return undefined;

    if (wanted.press) {
      replayed.current = wanted.id;
      openIds.current = idsOf.get(wanted.id) ?? [];
      handle.open(wanted.id);

      return undefined;
    }

    const timer = setTimeout(
      () => {
        if (document.getElementById(wanted.id)?.matches(":hover") !== true) return;

        openIds.current = idsOf.get(wanted.id) ?? [];
        handle.open(wanted.id);
      },
      Math.max(0, hoverDelay - (performance.now() - wanted.at)),
    );

    return () => {
      clearTimeout(timer);
    };
  }, [handle]);

  useEffect(() => {
    const present = new Set(people.map((one) => one.id));

    if (handle?.isOpen !== true || openIds.current.length === 0 || openIds.current.some((id) => present.has(id))) return;

    handle.close();
    setGone(true);
  }, [people, handle]);

  if (groups.length === 0) return null;


  const trigger = (id: string, label: string, shown: readonly Group[], face: ReactNode) =>
    handle !== undefined ? (
      <Popover.Trigger
        key={id}
        id={id}
        handle={handle}
        payload={shown.map((group) => group.person.id)}
        openOnHover
        delay={hoverDelay}
        closeDelay={120}
        aria-label={label}
        className="pn-space-face-button"
        onClick={(event) => {
          if (replayed.current !== id || !handle.isOpen) return;

          event.preventBaseUIHandler();
          replayed.current = undefined;
          handle.close();
        }}
      >
        {face}
      </Popover.Trigger>
    ) : (
      <button
        key={id}
        id={id}
        type="button"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={false}
        className="pn-space-face-button"
        onPointerEnter={(event) => {
          if (event.pointerType !== "mouse") return;
          if (intent.current?.press !== true) intent.current = { id, press: false, at: performance.now() };
          ready();
        }}
        onFocus={(event) => {
          if (keyboardFocus(event.currentTarget)) ready();
        }}
        onClick={() => {
          intent.current = { id, press: true, at: performance.now() };
          ready();
        }}
      >
        {face}
      </button>
    );

  return (
    <div
      ref={row}
      role="group"
      aria-label={labels.people}
      className={`pn-space-people${className === undefined ? "" : ` ${className}`}`}
      data-size={size}
    >
      {groups
        .slice(0, fits)
        .map((group) => trigger(`${prefix}-${group.person.id}`, group.person.name, [group], <Face group={group} />))}
      {rest.length > 0 &&
        trigger(
          `${prefix}-more`,
          labels.morePeople(rest.length),
          rest,
          <span aria-hidden className="pn-space-face">
            +{rest.length}
          </span>,
        )}
      {handle !== undefined && (
        <Popover.Root
          handle={handle}
          onOpenChange={(open, details) => {
            if (!open) {
              replayed.current = undefined;

              return;
            }

            const trigger = details.trigger?.id;

            setGone(false);
            if (trigger !== undefined) openIds.current = idsOf.get(trigger) ?? [];
            // Another face took the card over: a later press on the replayed face opens it, not closes it.
            if (trigger !== undefined && trigger !== replayed.current) replayed.current = undefined;
          }}
        >
          {({ payload }) => {
            const shown = gone ? [] : (payload ?? []).flatMap((id) => byId.get(id) ?? []);

            return shown.length === 0 ? null : (
              <Popover.Portal container={portalContainer}>
                <Popover.Positioner
                  side="bottom"
                  align="start"
                  sideOffset={6}
                  collisionPadding={8}
                  className="pn-space-positioner"
                >
                  <Popover.Popup aria-label={labels.people} className="pn-space-popup">
                    {shown.map((group, index) => (
                      <div key={group.person.id} className="pn-space-card" data-after={index > 0 ? "" : undefined}>
                        <Card group={group} now={now} labels={labels} />
                      </div>
                    ))}
                  </Popover.Popup>
                </Popover.Positioner>
              </Popover.Portal>
            );
          }}
        </Popover.Root>
      )}
    </div>
  );
};
