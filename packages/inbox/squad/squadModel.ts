/**
 * A squad thread's members as the window draws them (the summary row, the status view, the ghost pane's "to"):
 * pure, from the thread read's `squad` (packages/shared/inbox/squad.ts `squadWire`).
 */
import type { InboxMessage } from '@plannotator/core/inbox-types';
import type { InboxSquadMemberWire, InboxThreadSquad } from '@plannotator/core/inbox-squad-types';

/** A member's state in words, quiet text (no spinner). Null: not known, nothing is said. */
export function squadStateWords(member: Pick<InboxSquadMemberWire, 'joined' | 'state'>): string | null {
  if (!member.joined) return 'not joined yet';
  if (member.state === 'waiting') return 'waiting on you';
  return member.state ?? null;
}

/** The summary row's words: "3 agents · 2 working · 1 waiting on you" (a part with none is left out); "· off" once turned off. */
export function squadSummaryWords(squad: Pick<InboxThreadSquad, 'members' | 'on'>): { count: string; working: string | null; waiting: string | null; off: boolean } {
  const n = squad.members.length;
  const working = squad.members.filter((m) => m.joined && m.state === 'working').length;
  const waiting = squad.members.filter((m) => m.joined && m.state === 'waiting').length;
  return {
    count: `${n} ${n === 1 ? 'agent' : 'agents'}`,
    working: squad.on && working > 0 ? `${working} working` : null,
    waiting: squad.on && waiting > 0 ? `${waiting} waiting on you` : null,
    off: !squad.on,
  };
}

/**
 * The computer a member runs on, as the status view and the plan card name it: its linked computer's (`machine_name`);
 * none when that computer's name is not known (`machine_name: null`), never this computer's; else the thread's computer.
 */
export function squadMemberComputer(member: Pick<InboxSquadMemberWire, 'machine_name'>, threadComputer: () => string | null): string | null {
  return member.machine_name !== undefined ? member.machine_name : threadComputer();
}

/** The members in the status view's order: each top-level member, then the sub-agents that work for it (`for`), indented. */
export function squadMemberTree(members: readonly InboxSquadMemberWire[]): { member: InboxSquadMemberWire; depth: 0 | 1 }[] {
  const names = new Set(members.map((m) => m.name.toLowerCase()));
  const parentOf = (m: InboxSquadMemberWire) => (m.for && names.has(m.for.toLowerCase()) && m.for.toLowerCase() !== m.name.toLowerCase() ? m.for.toLowerCase() : null);
  const out: { member: InboxSquadMemberWire; depth: 0 | 1 }[] = [];
  for (const top of members.filter((m) => parentOf(m) === null)) {
    out.push({ member: top, depth: 0 });
    for (const sub of members.filter((m) => parentOf(m) === top.name.toLowerCase())) out.push({ member: sub, depth: 1 });
  }
  // A sub-agent whose member works for another sub-agent: under its own line, still indented.
  for (const m of members) if (!out.some((o) => o.member === m)) out.push({ member: m, depth: 1 });
  return out;
}

/** Who a ghost message is to: the one member it names, else everyone (`saySquad` tags every other member). */
export function ghostToWords(message: Pick<InboxMessage, 'tags'>): string {
  const tags = message.tags ?? [];
  return tags.length === 1 ? (tags[0]!.label ?? tags[0]!.name ?? 'one agent') : 'everyone';
}

/** Who wrote a ghost message. */
export function ghostFromWords(message: Pick<InboxMessage, 'author'>, agentName: (author: InboxMessage['author']) => string): string {
  return message.author.kind === 'person' ? 'You' : agentName(message.author);
}
