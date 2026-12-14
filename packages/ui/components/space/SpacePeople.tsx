import { Popover } from "@base-ui/react/popover";
import type { ReactNode } from "react";
import { defaultSpaceLabels, type SpaceLabels, type SpaceLabelsInput, spaceLabels } from "./labels";
import type { SpaceAgent, SpacePerson, SpacePresence } from "./types";

const order = { online: 0, quiet: 1, offline: 2 } satisfies Record<SpacePresence["kind"], number>;

interface Group {
  readonly person: SpacePerson;
  readonly agents: readonly SpaceAgent[];
  readonly online: boolean;
}

/** You first, then people with an agent online; each person's agents online, quiet, then offline. */
export const peopleOrder = (people: readonly SpacePerson[]): Group[] =>
  people
    .map((person) => ({
      person,
      agents: [...person.agents].sort((a, b) => order[a.presence.kind] - order[b.presence.kind]),
      online: person.me || person.agents.some((agent) => agent.presence.kind === "online"),
    }))
    .sort((a, b) => Number(b.person.me) - Number(a.person.me) || Number(b.online) - Number(a.online));

export const initials = (name: string) => {
  const words = name.trim().split(/\s+/u);

  return `${Array.from(words[0] ?? "")[0] ?? ""}${Array.from(words[1] ?? "")[0] ?? ""}`.toUpperCase();
};

/** What an agent is doing, in the words the space uses everywhere. */
export const agentLine = (agent: SpaceAgent, now: number, labels: SpaceLabels = defaultSpaceLabels) => {
  const { presence, step } = agent;

  if (presence.kind === "online") return step === undefined ? labels.online : labels.workingOn(step);

  const word =
    presence.kind === "quiet"
      ? labels.quietFor(Math.max(0, Math.floor((now - presence.since) / 60_000)))
      : labels.offline;

  return step === undefined ? word : `${word} · ${step}`;
};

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

const Faces = ({
  label,
  groups,
  now,
  labels,
  container,
  children,
}: {
  label: string;
  groups: readonly Group[];
  now: number;
  labels: SpaceLabels;
  container: HTMLElement | null | undefined;
  children: ReactNode;
}) => (
  <Popover.Root>
    <Popover.Trigger openOnHover delay={200} closeDelay={120} aria-label={label} className="pn-space-face-button">
      {children}
    </Popover.Trigger>
    <Popover.Portal container={container}>
      <Popover.Positioner side="bottom" align="start" sideOffset={6} collisionPadding={8} className="pn-space-positioner">
        <Popover.Popup aria-label={labels.people} className="pn-space-popup">
          {groups.map((group, index) => (
            <div key={group.person.id} className="pn-space-card" data-after={index > 0 ? "" : undefined}>
              <Card group={group} now={now} labels={labels} />
            </div>
          ))}
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  </Popover.Root>
);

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

  if (groups.length === 0) return null;

  const room = Math.max(1, Math.floor(max));
  const fits = groups.length <= room ? groups.length : Math.max(1, room - 1);
  const rest = groups.slice(fits);

  return (
    <div
      role="group"
      aria-label={labels.people}
      className={`pn-space-people${className === undefined ? "" : ` ${className}`}`}
      data-size={size}
    >
      {groups.slice(0, fits).map((group) => (
        <Faces
          key={group.person.id}
          label={group.person.name}
          groups={[group]}
          now={now}
          labels={labels}
          container={portalContainer}
        >
          <Face group={group} />
        </Faces>
      ))}
      {rest.length > 0 && (
        <Faces
          label={labels.morePeople(rest.length)}
          groups={rest}
          now={now}
          labels={labels}
          container={portalContainer}
        >
          <span aria-hidden className="pn-space-face">
            +{rest.length}
          </span>
        </Faces>
      )}
    </div>
  );
};
