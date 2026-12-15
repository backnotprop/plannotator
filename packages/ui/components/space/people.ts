import { defaultSpaceLabels, type SpaceLabels } from "./labels";
import type { SpaceAgent, SpacePerson, SpacePresence } from "./types";

const order = { online: 0, quiet: 1, offline: 2 } satisfies Record<SpacePresence["kind"], number>;

export interface Group {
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
