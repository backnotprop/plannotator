/**
 * Tag agents with `@` in a reply or a comment (approval "inbox-tag-agents",
 * Lines variant). Pure: the picker's rows and groups, the readable labels a
 * tag becomes in the text, who a reply goes to and the heads-ups under the
 * field, the per-agent delivery lines, and the overlapping marks. The
 * components draw them (ComposerField, TagNotes, Thread, InboxList).
 *
 * A tag is the session's id (`MentionPerson.id`); its readable token in the
 * text is `@<label>` (ui's mention grammar), so a label must be unique among
 * the rows offered: "Claude Code (another session)" in the thread's project,
 * "Claude Code (plannotator)" in another one, and a number after those when
 * two would still read the same.
 */
import { formerAgents, isSwitchNote } from './thread/switchNotes';
import { isInboxPermissionSession } from '@plannotator/core/inbox-permission';
import { INBOX_ANTIGRAVITY_HOST, INBOX_CONDUCTOR_HOST, inboxActiveHandoff, inboxHandoffOwner, inboxRemovedNow, inboxT3WaitLine, type InboxMessageWire, type InboxParticipant, type InboxRecipientTag, type InboxTag, type InboxThread, isPersonAuthor } from '@plannotator/core/inbox-types';
import { sanitizeMentionLabel, type MentionPerson } from '@plannotator/ui/utils/mentions';
import { agentName, namesList } from '@plannotator/ui/components/inbox-thread/reply';
import type { TagMode, TaggableModel, TaggableSession } from './api';
import { shortLabel } from './sessionLabels';
import { deliveryLine, handedItem, uncertainItem, waitInputs, type DeliveryLine, type RecipientConnection } from './deliveryLine';

/** An agent's name and a list of names in words are in ui with the recipient chip (inbox-thread/reply/recipients/agentNames.ts). */
export { agentName, namesList };

/** The longest session label an `@` token carries, in characters; a longer one is cut in the middle. */
export const TAG_LABEL_MAX = 40;

/** The group heading of the agents that read the Inbox only (MCP): never woken. */
export const TAG_READERS_GROUP = 'Reads the Inbox, not woken';

/** One row of the picker: a taggable (or, on an older Plannotator, not yet taggable) session. */
export interface TagOption {
  /** The session id: the mention id and the tag's `session`. */
  id: string;
  host: string | null;
  /** Its readable label: the `@<label>` token and the chip. */
  label: string;
  /** The name the person gave it in the Inbox: what the picker row leads with. Never in the token (an agent never sees it). */
  name?: string;
  /** The label with its session's whole title, for the row's hover: `label` cuts a long one. Null when untitled. */
  full?: string | null;
  /** The agent's own name ("Claude Code", "Pi", an MCP agent's name). */
  agent: string;
  /** The picker row's second line: "billing-api · working · since 9:14 AM". */
  detail: string;
  /** The group heading: the agent's name, or TAG_READERS_GROUP. */
  group: string;
  owner: boolean;
  /** Its connection wakes it; false: an MCP agent that sees it when it next reads. */
  wakes: boolean;
  /** False: a live session on an older Plannotator ("Update Plannotator to tag this session"). */
  taggable: boolean;
  /** The project it works in, or null. */
  project: string | null;
  /** A session on another linked computer (packages/server/inbox-far-tags.ts): that computer's Inbox id, sent with the tag. */
  machine?: string;
  /** For the `@` list's order and rows (atList.ts): when it last worked, whether it is in this thread, its computer when it is not the thread's, its thread. */
  used?: number;
  here?: boolean;
  computer?: string;
  thread?: string;
  busy?: boolean;
  /** On the list's foot, beside the other kinds it can start (`MentionPerson.inline`). */
  inline?: true;
}

/**
 * A row of another linked computer's agent in the taggable answer, and the answer's own computer (the thread's),
 * present only when it lists agents of more than one computer (packages/server/inbox-tags.ts).
 */
type FarTaggable = TaggableSession & { machine?: string; machine_name?: string };
type FarTaggableModel = TaggableModel & { machine?: { id: string; name: string } };

/** The computer a row's agent runs on when the list spans computers ("MacBook"), else null. */
function computerOf(model: FarTaggableModel, session: FarTaggable): string | null {
  if (!model.machine) return null;
  return session.machine ? (session.machine_name ?? null) : model.machine.name;
}

/** An agent that reads the Inbox, or that an Inbox started, goes by its own name; any other by its host's. */
const agentOf = (s: TaggableSession): string => agentName(s.host, s.kind === 'mcp' || s.started ? s.name : null);

function stateWords(session: TaggableSession, time: (iso: string) => string, computer: string | null = null): string {
  const parts: string[] = [];
  // "billing-api · MacBook" once the list spans computers, as the list names another machine's project.
  if (session.project) parts.push(computer ? `${session.project.name} · ${computer}` : session.project.name);
  else if (computer) parts.push(computer);
  if (session.kind === 'mcp') {
    parts.push(session.wrote_thread ? `wrote here at ${time(session.last_at)}` : `seen ${time(session.last_at)}`);
    return parts.join(' · ');
  }
  if (session.busy === true) parts.push('working');
  else if (session.busy === false) parts.push('idle');
  if (session.started_at) parts.push(`since ${time(session.started_at)}`);
  return parts.join(' · ');
}

/**
 * The picker's rows from the taggable model: the owner first, then live
 * sessions grouped by agent (the owner's agent first), then the agents that
 * read the Inbox only. `ownerSession` is the session the reply goes to anyway
 * (the window's own answer, else the server's).
 */
export function tagOptions(model: TaggableModel | null, ownerSession: string | null, threadProjectId: string | null, time: (iso: string) => string, now = Date.now()): TagOption[] {
  if (!model || !Array.isArray(model.sessions)) return [];
  const farModel: FarTaggableModel = model;
  const owner = ownerSession ?? model.owner?.session ?? null;
  const live = model.sessions.filter((s) => s.kind === 'live');
  const readers = model.sessions.filter((s) => s.kind === 'mcp');
  const ownerRow = model.sessions.find((s) => s.session === owner) ?? null;
  // Agent groups in order: the owner's first, then as they come.
  const order: string[] = [];
  const groupOf = (s: TaggableSession) => (s.kind === 'mcp' ? TAG_READERS_GROUP : agentName(s.host));
  if (ownerRow && ownerRow.kind === 'live') order.push(groupOf(ownerRow));
  for (const s of live) if (!order.includes(groupOf(s))) order.push(groupOf(s));
  const sorted = [
    ...order.flatMap((group) => live.filter((s) => groupOf(s) === group).sort((a, b) => Number(b.session === owner) - Number(a.session === owner))),
    ...readers.sort((a, b) => Number(b.session === owner) - Number(a.session === owner)),
  ];
  const used = new Map<string, number>();
  // A live session's own label (issue #2450): what the person named it, as the To picker shows it. Cut in the middle
  // past TAG_LABEL_MAX, so the `@` token stays a short line (the reply route takes a tag's label up to 120).
  const named = (s: TaggableSession) => (s.kind === 'live' && typeof s.label === 'string' ? shortLabel(sanitizeMentionLabel(s.label), TAG_LABEL_MAX) || null : null);
  const unnamedLabel = (s: TaggableSession, agent: string) => {
    // Only rows that can be tagged collide in the text: a session on an older Plannotator never makes Pi read "Pi (infra)".
    // Named sessions count too, so an unnamed one beside them reads exactly as it did.
    const sameAgent = sorted.filter((o) => (o.taggable || o === s) && agentOf(o) === agent);
    if (s.session === owner || sameAgent.length < 2) return agent;
    // Another computer's agent reads by its computer: "Claude Code (MacBook)".
    const far = (s as FarTaggable).machine ? computerOf(farModel, s) : null;
    if (far) return `${agent} (${far})`;
    const here = !s.project || s.project.id === threadProjectId;
    return here ? `${agent} (another session)` : `${agent} (${s.project!.name})`;
  };
  const kept = (s: TaggableSession) => (named(s) === null && typeof s.agent_name === 'string' ? sanitizeMentionLabel(s.agent_name) || null : null);
  for (const s of sorted) if (kept(s)) used.set(kept(s)!, 1);
  const plainLabels = new Set(sorted.filter((o) => o.taggable && !named(o)).map((o) => kept(o) ?? unnamedLabel(o, agentOf(o))));
  return sorted.map((s) => {
    const agent = agentOf(s);
    const own = named(s);
    const here = kept(s);
    let label = own ?? here ?? unnamedLabel(s, agent);
    // Two sessions named alike, or a name that reads as another row's ("Pi"): the agent after it.
    if (own && (plainLabels.has(own) || sorted.some((o) => o !== s && o.taggable && named(o) === own))) label = `${own} (${agent})`;
    // Two that would still read the same (two Pi sessions in infra): the later ones say "another session".
    const seen = here ? 0 : (used.get(label) ?? 0);
    used.set(label, seen + 1);
    if (seen > 0 && own) {
      // Two Claude Code sessions both named "Fix login": "Fix login (Claude Code 2)".
      label = `${own} (${agent} ${seen + 1})`;
    } else if (seen > 0) {
      const inner = label.endsWith(')') ? label.slice(label.lastIndexOf('(') + 1, -1) : null;
      label = inner === null ? `${agent} (another session)` : inner === 'another session' ? `${agent} (another session ${seen + 1})` : `${agent} (${inner}, another session)`;
    }
    const far = s as FarTaggable;
    const title = own ? sanitizeMentionLabel(s.label as string) + label.slice(own.length) : null;
    return {
      id: s.session,
      host: s.host,
      label,
      // One the Inbox started, with no name of its own: its thread's name, as the sidebar's Agents name it.
      ...(!own && !here && !s.name && s.kind === 'live' && s.started_thread ? { name: s.started_thread } : {}),
      used: s.busy ? now : Math.max(Date.parse(s.idle_since ?? '') || 0, Date.parse(s.started_at ?? '') || 0) || Date.parse(s.last_at) || 0,
      ...(s.busy ? { busy: true } : {}),
      ...(s.session === owner || s.wrote_thread ? { here: true } : {}),
      ...(far.machine && far.machine_name ? { computer: far.machine_name } : {}),
      ...(s.thread ? { thread: s.thread } : {}),
      full: title,
      agent,
      detail: stateWords(s, time, computerOf(farModel, s)),
      group: groupOf(s),
      owner: s.session === owner,
      wakes: s.kind === 'live',
      taggable: s.taggable,
      project: s.project?.name ?? null,
      ...((s as FarTaggable).machine ? { machine: (s as FarTaggable).machine } : {}),
    };
  });
}

/** The rows as ui's mention people: agents, grouped; an older Plannotator's row cannot be picked (`canOpen: false`). */
export function tagPeople(options: readonly TagOption[]): MentionPerson[] {
  // The name the person gave finds the row too (it leads the row); the token stays the label the agent knows.
  return options.map((o) => ({ id: o.id, kind: 'agent' as const, label: o.label, detail: o.taggable ? o.detail : TAG_UPDATE_WORDS, group: o.group, canOpen: o.taggable, ...(o.name ? { alsoKnownAs: [o.name] } : {}), ...(o.inline ? { inline: true as const } : {}) }));
}

/**
 * The sessions a set of mention ids tags, leaving out the owner (it gets the reply anyway), in the order given.
 * `modes`: the reply box line's choice for a session (absent: an Ask, sent without a mode as before).
 */
export function tagsToSend(ids: readonly string[], options: readonly TagOption[], ownerSession: string | null, modes: ReadonlyMap<string, TagMode> = new Map()): TagToSend[] {
  const out: TagToSend[] = [];
  for (const id of ids) {
    if (id === ownerSession || out.some((t) => t.session === id)) continue;
    const option = options.find((o) => o.id === id);
    const mode = modes.get(id);
    out.push({
      ...(option ? { host: option.host, session: id, label: option.label, ...(option.machine ? { machine: option.machine } : {}) } : { session: id }),
      ...(mode && mode !== 'ask' ? { mode } : {}),
    });
  }
  return out;
}

/** One tag as the reply route takes it. */
export interface TagToSend {
  host?: string | null;
  session: string;
  label?: string;
  /** Add or Hand off (the reply box's line); absent: an Ask. */
  mode?: TagMode;
  /** A session on another linked computer: that computer's Inbox id. */
  machine?: string;
}

/**
 * The one line under the reply box once it tags agents that do not own the
 * thread (approval "inbox-tag-handoff", A2): what Send does with them, and
 * the links that switch it. "Asks Claude Code (herdr) · Add instead · Hand
 * off instead"; "Adds Pi to this thread · Ask instead"; "Hands this thread
 * to Claude Code (herdr) · Ask instead". Add and Hand off are offered only
 * when every agent tagged is woken (a live session); Hand off only for one.
 * A mode that is no longer offered reads as an Ask (`mode`).
 */
export interface TagModeLine {
  mode: TagMode;
  lead: string;
  names: string;
  after: string;
  links: { mode: TagMode; label: string }[];
}

/** Whether an agent can work in a thread: woken, and able to read it and write in it, which one in Conductor's cloud is not (no Inbox tool). */
export const canJoinThread = (o: TagOption): boolean => o.wakes && o.taggable && o.host !== INBOX_CONDUCTOR_HOST;

export function tagModeLine(tagged: readonly TagOption[], chosen: TagMode): TagModeLine | null {
  const others = tagged.filter((t) => !t.owner);
  if (others.length === 0) return null;
  const names = shortNamesList(others.map((t) => t.label));
  const canAdd = others.every(canJoinThread);
  const canHandOff = canAdd && others.length === 1;
  const mode = effectiveTagMode(tagged, chosen);
  if (mode === 'add') return { mode, lead: 'Adds', names, after: ' to this thread', links: [{ mode: 'ask', label: 'Ask instead' }] };
  if (mode === 'handoff') return { mode, lead: 'Hands this thread to', names, after: '', links: [{ mode: 'ask', label: 'Ask instead' }] };
  const asleep = others.filter((t) => !t.wakes);
  const after =
    asleep.length === 0
      ? ''
      : ` · ${shortNamesList(asleep.map((t) => t.label))} ${asleep.length === 1 ? "isn't" : "aren't"} woken: ${asleep.length === 1 ? 'it sees' : 'they see'} your reply the next time ${asleep.length === 1 ? 'it reads' : 'they read'} this thread`;
  return {
    mode,
    lead: 'Asks',
    names,
    after,
    links: [...(canAdd ? [{ mode: 'add' as const, label: 'Add instead' }] : []), ...(canHandOff ? [{ mode: 'handoff' as const, label: 'Hand off instead' }] : [])],
  };
}

/** The mode a Send uses: the one chosen while it is still offered for these tags, else an Ask. */
export function effectiveTagMode(tagged: readonly TagOption[], chosen: TagMode): TagMode {
  const others = tagged.filter((t) => !t.owner);
  if (others.length === 0 || !others.every(canJoinThread)) return 'ask';
  if (chosen === 'handoff' && others.length !== 1) return 'ask';
  return chosen;
}

/**
 * The thread's active hand-off (approval "inbox-tag-handoff"): the person's
 * latest reply that handed it to another session and was not taken back.
 * Its `to` owns the thread now. Null: no hand-off. The rule is core's (inbox-words-target.ts), shared with Grid's Nudge.
 */
export function activeHandoff(thread: InboxThread): InboxMessageWire | null {
  const held = inboxActiveHandoff(thread.messages);
  // A coordinator given to another agent reads as that agent's chat, not as a thread handed on (thread/switchNotes.ts).
  return held && isSwitchNote(held) ? null : held;
}

/** The name a hand-off's new owner reads by: the label the person picked, else its agent's name. */
export function handoffName(message: InboxMessageWire): string {
  return message.handoff?.label || agentName(message.to?.host ?? null);
}

/**
 * Where the words in the reply box go when a hand-off decides it: the mode a Send uses now, the agent it hands the thread
 * to (`handingTo`), the hand-off the thread is already under (`handedOff`), and the name of whichever applies, else null
 * (the reply goes to the agent that asked).
 */
export function replyHandoff(thread: InboxThread, taggedIds: readonly string[], options: readonly TagOption[], mode: TagMode) {
  const tagged = taggedIds.flatMap((id) => options.filter((o) => o.id === id));
  const sendMode = effectiveTagMode(tagged, mode);
  const handingTo = sendMode === 'handoff' ? (tagged.find((o) => !o.owner) ?? null) : null;
  const handedOff = activeHandoff(thread);
  return { sendMode, handingTo, handedOff, replyName: handingTo ? handingTo.label : handedOff ? handoffName(handedOff) : null };
}

/** What one heads-up under the field says (the approved words). */
export function tagHeadsUp(option: TagOption, where: 'reply' | 'comment'): string {
  if (!option.wakes) {
    return `${option.label} can't be woken: it reads the Inbox through MCP. It sees your ${where === 'comment' ? 'comment' : 'reply'} the next time it reads this thread.`;
  }
  return where === 'comment'
    ? `${option.label} doesn't own this thread. It gets this comment with your next Send, and a pointer to this thread.`
    : `${option.label} doesn't own this thread. It gets your reply and a pointer to this thread.`;
}

/** What the live region says when a row is picked. */
export function tagPickedWords(option: TagOption): string {
  if (option.owner) return `Tagged ${option.label}. It owns this thread; it gets your reply anyway.`;
  if (!option.wakes) return `Tagged ${option.label}. It can't be woken; it sees your reply the next time it reads this thread.`;
  return `Tagged ${option.label}. It doesn't own this thread; it gets your reply and a pointer to this thread.`;
}

/** The words under a row that cannot be tagged yet. */
export const TAG_UPDATE_WORDS = 'Update Plannotator to tag this session';

/**
 * Who a reply's tags name in the person's view: "Pi", "Claude Code (another
 * session)". The tag's own label is not stored, so it is worked out again from
 * the thread: the same agent as the owner reads "(another session)".
 */
export function tagName(tag: Pick<InboxTag, 'host' | 'name' | 'session' | 'label'>, ownerHost: string | null | undefined, ownerSession?: string | null): string {
  if (tag.label) return tag.label;
  const name = agentName(tag.host, tag.name);
  if (tag.session !== ownerSession && ownerHost && tag.host && agentName(ownerHost) === name) return `${name} (another session)`;
  return name;
}

/**
 * The names on the reply box's one line: all of them up to three, else the first two and how many more ("Pi, Codex
 * and 10 more"). Every tag is a chip in the box itself; the line stays one line on a phone however many are tagged.
 */
export function shortNamesList(names: readonly string[]): string {
  if (names.length <= 3) return namesList(names);
  return `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`;
}

/** One recipient's line under a sent reply (Lines variant). */
export interface RecipientLine {
  session: string;
  host: string | null;
  name: string;
  owner: boolean;
  line: DeliveryLine;
}

/**
 * Whether the window reads a session's connection for its line: it wakes, or it is an Antigravity session, which
 * does not wake until it links and whose connection says so (`link_command`: the line with the command to run).
 */
export function readsConnection(wakes: boolean | null | undefined, host: string | null | undefined): boolean {
  return wakes === true || host === INBOX_ANTIGRAVITY_HOST;
}

/**
 * The line for one tagged session: delivered, queued with its own Send now,
 * sending, or, for an agent that is not woken, saved until it reads the
 * thread (and read, once its own read_thread read it).
 */
export function tagDeliveryLine(
  tag: InboxTag,
  name: string,
  connection: RecipientConnection | null | undefined,
  time: (iso: string) => string,
  /** The reply's id: the server's clock for it on that session ("Undelivered 3 min"). */
  messageId?: string | null,
): DeliveryLine {
  if (!tag.wakes && !tag.delivery && tag.read_at) return { state: 'delivered', text: `${name} read this thread, ${time(tag.read_at)}` };
  // An agy conversation not linked yet is never tagged as woken: its connection says what links it (`link`, with the command).
  if (connection?.link_command && !tag.delivery) return deliveryLine({ name, deliveredAt: null, time, wakes: false, sendingNow: false, connection });
  if (tag.ended && !tag.delivery) return { state: 'saved', text: `${name} was not woken. That session has ended; it gets this only if it's resumed.` };
  const stuck = !!messageId && connection?.stuck?.includes(messageId) === true;
  // Not woken, or a Codex `codex queue` that ran out of time (it may not have gone): saved for the next read.
  if ((!tag.wakes || (messageId && !stuck && uncertainItem(connection, messageId, tag))) && !tag.delivery) return { state: 'saved', text: `Saved for ${name}. It sees it the next time it reads this thread.` };
  if (tag.t3_queued && !tag.delivery) return { state: 'queued', text: `${inboxT3WaitLine('queued').text} for ${name}` };
  return deliveryLine({
    name,
    deliveredAt: tag.delivery?.at ?? null,
    time,
    wakes: true,
    sendingNow: !!tag.deliver_now_at,
    connection,
    handed: !!messageId && handedItem(connection, messageId),
    slash: tag.delivery?.slash,
    stuck,
    noTurn: !!messageId && connection?.no_turn?.includes(messageId) === true,
    ...(messageId ? waitInputs(connection, messageId, { ...tag, into_turn: tag.delivery?.into_turn ?? null }) : {}),
  });
}

/** A reply's line per tagged session, under its owner's: `named`, what the thread calls that session; `otherwise`, its tag's own name. */
export function replyTagLines(
  last: InboxMessageWire,
  tags: readonly InboxTag[],
  named: (tag: InboxTag) => string | null | undefined,
  otherwise: (tag: InboxTag) => string,
  connections: Readonly<Record<string, RecipientConnection | null>>,
  time: (iso: string) => string,
): { tag: InboxTag; name: string; line: DeliveryLine }[] {
  return tags.map((tag) => {
    const name = (tag.handed_away ? null : named(tag)) ?? otherwise(tag);
    const line = tagDeliveryLine(tag, name, connections[tag.session], time, last.id);
    // The former owner of a handed-off thread was told to stop (approval "inbox-tag-handoff").
    if (tag.handed_away && tag.delivery) return { tag, name, line: { ...line, text: `${name} was told to stop, ${time(tag.delivery.at)}` } };
    if (tag.handed_away && !last.handoff?.settled_at) return { tag, name, line: { state: 'queued' as const, text: `${name} is told to stop once the Undo window ends.` } };
    // Settled, not taken yet: the notice goes in when its turn ends. No Send now: the notice never interrupts a turn.
    if (tag.handed_away) return { tag, name, line: { state: 'queued' as const, text: `${name} is told to stop when its turn ends.` } };
    return { tag, name, line };
  });
}

/** The tags of the person's message the window reads (a wire message may carry them). */
export function messageTags(message: InboxMessageWire): InboxTag[] {
  return isPersonAuthor(message.author) && Array.isArray(message.tags) ? message.tags : [];
}

/**
 * The agent sessions a thread involves, in order of first appearance (the
 * row's `participants`, worked out the same way for the thread head). An
 * agent the person removed is not one until they write to it again (core inbox-removed.ts); `everyone`: one too (the
 * sessions a thread's names are numbered over, thread/threadNames.ts).
 */
export function threadParticipants(thread: InboxThread, everyone = false): InboxParticipant[] {
  const out: InboxParticipant[] = [];
  const removed = everyone ? new Map() : inboxRemovedNow(thread.messages);
  // A coordinator's chat given to another agent: the one it was taken from is not in it any more (thread/switchNotes.ts).
  const former = everyone ? new Set<string>() : formerAgents(thread.messages);
  const add = (host: string | null, session: string | null | undefined, name?: string | null) => {
    if (!session || isInboxPermissionSession(session) || removed.has(session) || former.has(session) || out.some((p) => p.session === session)) return;
    out.push({ host, session, ...(name ? { name } : {}) });
  };
  for (const message of thread.messages) {
    if (message.author.kind === 'agent') add(message.author.host ?? null, message.author.session, message.author.name);
    else if (isSwitchNote(message)) { const to = inboxHandoffOwner(message); add(to?.host ?? null, to?.session); }
    else if (message.started_by_person && message.to) add(message.to.host, message.to.session);
    for (const tag of messageTags(message)) add(tag.host, tag.session, tag.name);
  }
  return out;
}

/**
 * The Sent row's line for a reply that tags agents: "1 of 3 delivered · Pi queued".
 * `recipients` is the row's `sent.recipients`, the owner first.
 */
export function sentRecipientsWords(recipients: readonly { host: string | null; name?: string | null; delivered_at: string | null; wakes: boolean }[]): string {
  const delivered = recipients.filter((r) => r.delivered_at !== null).length;
  const waiting = recipients.filter((r) => r.delivered_at === null);
  const queued = waiting.filter((r) => r.wakes).map((r) => agentName(r.host, r.name));
  const saved = waiting.filter((r) => !r.wakes).map((r) => agentName(r.host, r.name));
  const parts = [`${delivered} of ${recipients.length} delivered`];
  if (queued.length > 0) parts.push(`${namesList(queued)} queued`);
  if (saved.length > 0 && queued.length === 0) parts.push(`${namesList(saved)} not woken`);
  return parts.join(' · ');
}

/**
 * A Sent row whose latest message only its tagged agents get (no owner among `recipients`, the core's `inboxTagsOnly`:
 * Swarm's Add an agent): "To <them>", never the thread's first agent. Null for any other row. `nameOf`: a session's
 * own name where the row has one (rowParts.tsx `countWords`), else its agent's.
 */
export function tagsOnlyToWords(recipients: readonly { host: string | null; session?: string; name?: string | null; owner: boolean }[] | null | undefined, nameOf: (session: string | undefined) => string | null = () => null): string | null {
  if (!recipients || recipients.length === 0 || recipients.some((r) => r.owner)) return null;
  return `To ${namesList(recipients.map((r) => nameOf(r.session) ?? agentName(r.host, r.name)))}`;
}

/**
 * The tags one Send carries, and the reply they ride: every `@` tag in the
 * words and in every comment the Send carries, once each, on the LAST reply
 * only (the one that carries the words). So a tag in a comment on an earlier
 * target's file still sends the whole reply to that agent, and an agent
 * tagged twice (a comment and the words) gets one reply and one wake. The
 * last reply's own owner is never tagged (it is handed the reply anyway).
 * `options` null: a chat whose tags go to no one (a coordinator's, the pane's `tagSeam`): no reply carries any.
 */
export function sendTagsByTarget(
  targets: readonly { id: string; owner: string | null }[],
  wordTags: readonly string[],
  commentTags: ReadonlyMap<string, readonly string[]>,
  options: readonly TagOption[] | null,
  /** The reply box line's mode, for the agents tagged in the words (a comment's tag is an Ask). */
  wordMode: TagMode = 'ask',
  /** Agents picked under the "to" list's "Add an agent" (thread/replyAddAgent.ts): added, as "Add instead" adds. */
  added: ReadonlySet<string> = new Set(),
): Map<string, TagToSend[]> {
  const out = new Map<string, TagToSend[]>();
  for (const t of targets) out.set(t.id, []);
  const last = targets.at(-1);
  if (!last || !options) return out;
  const ids = [...wordTags, ...targets.flatMap((t) => commentTags.get(t.id) ?? [])];
  const modes = new Map<string, TagMode>([...(wordMode === 'ask' ? [] : wordTags.map((id) => [id, wordMode] as const)), ...[...added].map((id) => [id, 'add'] as const)]);
  out.set(last.id, tagsToSend(ids, options, last.owner, modes));
  return out;
}

/**
 * The last reply's own agent when the person picked it with `@` too, in the words or in any comment the Send carries:
 * `sendTagsByTarget` leaves it out, since a tag there is a second delivery.
 */
export function recipientTag(
  targets: readonly { id: string; owner: string | null }[],
  wordTags: readonly string[],
  commentTags: ReadonlyMap<string, readonly string[]>,
  options: readonly TagOption[] | null,
): { recipient_tag?: InboxRecipientTag } {
  const owner = targets.at(-1)?.owner;
  const option = owner ? options?.find((o) => o.id === owner) : undefined;
  if (!option || ![...wordTags, ...targets.flatMap((t) => commentTags.get(t.id) ?? [])].includes(option.id)) return {};
  return { recipient_tag: { host: option.host, session: option.id, label: option.label } };
}
