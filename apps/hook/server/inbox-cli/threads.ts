/**
 * `plannotator inbox threads …`: every thread action the window's menus have, by command (the command table's second
 * noun; the runner is run.ts). A thread is named by its id or the name the window shows, on this computer or a linked
 * one (`<name> on <computer>`, or --computer); a linked computer's goes through the window's own forward, and waits in
 * the outbox while that computer is asleep, as the window's press does.
 */

import { inboxRowArchived } from "@plannotator/core/inbox-list";
import { checkInboxThreadName, INBOX_PRIORITY_URGENCIES, type InboxListRow, type InboxPriorityItemInput, type InboxRankedThread } from "@plannotator/core/inbox-types";
import { loadConfig, resolveExperimental } from "@plannotator/shared/config";
import { INBOX_PRIORITY_NOT_YOURS, priorityLeavesOut, wholePriorityItem } from "@plannotator/shared/inbox/priority";
import { type Command, type Computer, type Ctx, type Kind, localTime, namesAgent, type Parsed, plainName, refuse, shellWord, updateWords } from "./commands";

/** A thread as the window's list carries it, with its tags by name and its computer. */
export interface ThreadRef {
  row: InboxListRow;
  tags: string[];
  computer: Computer;
}

/** A thread as every command prints it (`--json`), the same in list, show and each change's answer. */
export interface ThreadShape {
  id: string;
  name: string;
  /** The list section it is in (waiting, new, sent, quiet, …), or archived / snoozed. */
  state: string;
  project: string;
  unread: boolean;
  pinned: boolean;
  priority: boolean;
  snoozed_until: string | null;
  tags: string[];
  /** Questions still open (not picked, not action items), action items still open, and questions the person picked and has not sent. */
  questions: number;
  action_items: number;
  picked: number;
  messages: number;
  last_activity: string;
  computer: string | null;
}

const nameOf = (row: InboxListRow) => row.thread_name || row.subject || row.thread_id;
const labelOf = ({ row, computer }: ThreadRef) => plainName(computer.self || !computer.name ? nameOf(row) : `${nameOf(row)} on ${computer.name}`);
const snoozedUntil = (row: InboxListRow) => (row.snoozed && Date.parse(row.snoozed.until) > Date.now() ? row.snoozed.until : null);
const stateOf = (row: InboxListRow) => (inboxRowArchived(row) ? "archived" : snoozedUntil(row) ? "snoozed" : row.section);

export function threadShape(ref: ThreadRef): ThreadShape {
  const { row } = ref;
  return {
    id: row.thread_id,
    name: nameOf(row),
    state: stateOf(row),
    project: row.project.name,
    unread: row.unread,
    pinned: !!row.pinned_at,
    priority: !!row.priority,
    snoozed_until: snoozedUntil(row),
    tags: ref.tags,
    questions: (row.questions?.open ?? 0) - (row.questions?.actions ?? 0),
    action_items: row.questions?.actions ?? 0,
    picked: row.questions?.picked ?? 0,
    messages: row.message_count,
    last_activity: row.last_at,
    computer: ref.computer.name,
  };
}

/** One line of a list, under 160 characters: id, name, where, state and its marks. */
function lineOf(ref: ThreadRef): string {
  const t = threadShape(ref);
  const marks = [t.unread ? "unread" : "", t.pinned ? "pinned" : "", t.priority ? "priority" : "", t.questions ? `${t.questions} open ${t.questions === 1 ? "question" : "questions"}` : "", t.action_items ? `${t.action_items} open action ${t.action_items === 1 ? "item" : "items"}` : "", t.picked ? `${t.picked} picked, not sent` : "", ...t.tags.map((tag) => `#${plainName(tag)}`)].filter(Boolean);
  const where = plainName(`${t.project}${ref.computer.self || !ref.computer.name ? "" : ` · ${ref.computer.name}`}`);
  const name = plainName(t.name.length > 60 ? `${t.name.slice(0, 59)}…` : t.name);
  return `${t.id}  ${name}  (${where})  ${t.state}${marks.length ? `  ${marks.join(", ")}` : ""}`.slice(0, 159);
}

/** A message as the thread's read carries it: only what show prints is read from it. */
interface ShownMessage {
  id?: string;
  body?: string;
  created_at?: string;
  author?: { kind?: string; host?: string | null; session?: string | null; name?: string | null };
  attachments?: { name?: string }[];
}

/** Who wrote it, from the stored kind only: an agent's line always says agent, with its host and session, whatever it named itself. */
const whoOf = (m: ShownMessage) => {
  const a = m.author;
  if (a?.kind === "person") return "the person";
  const where = [a?.host ?? "unknown host", a?.session ? `session ${a.session}` : ""].filter(Boolean).join(", ");
  return plainName(`agent${a?.name ? ` "${a.name}"` : ""} (${where})`);
};
const filesOf = (m: ShownMessage) => (m.attachments ?? []).flatMap((f) => (typeof f.name === "string" ? [f.name] : []));

/** A message whole, as show --all and --expand print it: its id, time and who, its words, and its files by name. */
function wholeOf(m: ShownMessage): string {
  const files = filesOf(m);
  // Every line of the words sits behind a gutter, so no message can print a line that reads as another's header:
  // who wrote it is the stored author's, said only in the header.
  const words = (m.body ?? "").trimEnd().split("\n").map((l) => `  │ ${l}`).join("\n");
  return `── ${m.id ?? ""}  ${localTime(m.created_at)}  ${whoOf(m)}\n${words}\n${files.length ? `  Files: ${files.map(plainName).join(", ")}\n` : ""}`;
}

/** A message in --json: its whole words (the person's sent comments are in their reply), and its files by name. */
const messageJson = (m: ShownMessage) => ({
  id: m.id ?? null,
  created_at: m.created_at ?? null,
  author: { kind: m.author?.kind === "person" ? "person" : "agent", host: m.author?.host ?? null, session: m.author?.session ?? null, name: m.author?.kind === "person" ? null : (m.author?.name ?? null) },
  body: m.body ?? "",
  files: filesOf(m),
});

/** The command for a thread, by id; a linked computer's needs no flag, its id finds it. */
const line = (ctx: Ctx<ThreadRef>, words: string) => `${ctx.self} inbox threads ${words}`;

/** What snooze takes, as its help and its refusal say it. */
export const SNOOZE_WHEN = "30m, 2h, 3d, 1w, 2026-12-20, or 2026-12-20 09:00 (your clock)";

/**
 * When a snooze ends, as ISO: a length ("30m", "2h", "3d", "1w") or a date with an optional time on this clock (an ISO
 * time with its zone too). Anything else is null: a bare "1" or "soon" is not read as some year's date.
 */
export function untilOf(text: string, now = Date.now()): string | null {
  const word = text.trim();
  const span = /^(\d+)\s*(m|min|h|d|w)$/i.exec(word);
  if (span) {
    const unit = { m: 60_000, min: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 }[span[2]!.toLowerCase() as "m"]!;
    return Number(span[1]) > 0 ? new Date(now + Number(span[1]) * unit).toISOString() : null;
  }
  const date = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{1,2}):(\d{2}(?::\d{2}(?:\.\d+)?)?)(Z|[+-]\d{2}:?\d{2})?)?$/i.exec(word);
  if (!date) return null;
  const [, day, hour, rest, zone] = date;
  const at = Date.parse(`${day}T${(hour ?? "0").padStart(2, "0")}:${rest ?? "00"}${zone ?? ""}`);
  return Number.isFinite(at) ? new Date(at).toISOString() : null;
}

/** The thread is in a tag of that name (tag names are matched as the window's are, whatever their case). */
const hasTag = (ref: ThreadRef, name: string) => ref.tags.some((tag) => tag.toLowerCase() === name.trim().toLowerCase());

/** A removal older than this when its command was answered was there before it: the command changed nothing. */
const STANDING_MS = 5_000;

/** The order of the list's sections, most pressing first, as the window shows them; archived last. */
const ORDER = ["stopped", "holding", "waiting", "tagged", "new", "sent", "quiet", "snoozed", "archived"];

const PAGE = 20;

/** A change on one thread: the route, the body, the words, the line that undoes it (from the state before), and what
 * the thread already is when the change would change nothing: then nothing is sent and there is nothing to undo. */
function change(
  verb: string,
  path: string,
  help: string,
  example: string,
  body: (a: Parsed<ThreadRef>) => Record<string, unknown>,
  said: (ref: ThreadRef, a: Parsed<ThreadRef>) => string,
  undo: (ref: ThreadRef, a: Parsed<ThreadRef>, ctx: Ctx<ThreadRef>) => string | null,
  now: (t: ThreadShape, a: Parsed<ThreadRef>) => Partial<ThreadShape>,
  already: (ref: ThreadRef, a: Parsed<ThreadRef>) => string | null,
  extra: Partial<Command<ThreadRef>> = {},
): Command<ThreadRef> {
  return {
    noun: "threads",
    verb,
    args: "<thread>",
    refs: 1,
    route: { method: "POST", path },
    help,
    example,
    ...extra,
    run: async (a, ctx) => {
      const ref = a.refs[0]!;
      const before = threadShape(ref);
      const same = already(ref, a);
      if (same) return { text: `${same}\n`, json: { thread: before, changed: false }, undo: null, subject: nameOf(ref.row) };
      const answer = await ctx.post(ref, body(a), extra.via?.(a) ?? undefined);
      // The thread as it is after the change; a held one is as it was until that computer takes it.
      return { text: `${said(ref, a)}\n`, json: { thread: answer.held ? before : { ...before, ...now(before, a) } }, undo: undo(ref, a, ctx), subject: nameOf(ref.row) };
    },
  };
}

const id = (ref: ThreadRef) => ref.row.thread_id;

const PRIORITY = change(
  "priority",
  "threads/:id/priority",
  "Add a thread to Priority, or take it out with off.",
  "priority msg_01JZ… on",
  (a) => ({ priority: a.words[0] !== "off" }),
  (ref, a) => (a.words[0] === "off" ? `Took ${labelOf(ref)} out of Priority.` : `Added ${labelOf(ref)} to Priority.`),
  (ref, a, ctx) => line(ctx, `priority ${id(ref)} ${a.words[0] === "off" ? "on" : "off"}`),
  (_t, a) => ({ priority: a.words[0] !== "off" }),
  (ref, a) => (a.words[0] === "off" ? (ref.row.priority ? null : `${labelOf(ref)} is not in Priority.`) : ref.row.priority ? `${labelOf(ref)} is already in Priority.` : null),
  { args: "<thread> [on|off]", words: "rest", check: (a) => (a.words.length > 1 || (a.words[0] !== undefined && a.words[0] !== "on" && a.words[0] !== "off") ? "priority takes on or off." : null) },
);

/** A thread's item on a linked computer, as this Inbox reads its list now (null: none there). Refused when that computer does not say. */
async function farItem(ref: ThreadRef, ctx: Ctx<ThreadRef>): Promise<InboxRankedThread | null> {
  const list = ref.row.snoozed ? null : await ctx.tool("read_thread", { priority_list: true }).catch(() => null);
  const rows = list && Array.isArray(list.priority) ? (list.priority as InboxRankedThread[]) : null;
  const item = rows?.find((row) => row.thread_id === id(ref)) ?? null;
  if (!rows || (!item && Array.isArray(list!.not_read) && list!.not_read.includes(ref.computer.id))) refuse("update_needed", updateWords(ref.computer, ctx.again));
  return item;
}

const RANK_FLAGS = ["--why", "--urgency", "--blocks", "--blocked-by"];

/** With the Priority ranking on, an agent's `priority` is its item in the ranking; the person's stays their own mark. */
export function rankedPriority(plain: Command<ThreadRef>): Command<ThreadRef> {
  return {
    ...plain,
    args: '<thread> [on|off] [--why <words>] [--urgency <u>] [--blocks "<a>; <b>"] [--blocked-by "<a>; <b>"]',
    flags: RANK_FLAGS,
    help: `Rank a thread in Priority for what waits on the person there, or take your item back with off. On a thread another agent ranked, what you leave out stays as they wrote it. --urgency: ${INBOX_PRIORITY_URGENCIES.join(", ")}. The person's own Priority is never changed by an agent.`,
    example: 'priority msg_01JZ… on --why "The release waits on this answer" --urgency high --blocks "release 2.4; docs"',
    run: async (a, ctx) => {
      const flag = (name: string) => (typeof a.flags.get(name) === "string" ? String(a.flags.get(name)) : null);
      const list = (name: string) => (flag(name) ?? "").split(";").map((s) => s.trim()).filter(Boolean);
      if (!namesAgent(ctx.by) && !RANK_FLAGS.some((name) => a.flags.has(name))) return plain.run(a, ctx);
      const ref = a.refs[0]!;
      if (!ref.computer.self && !ref.computer.marks?.includes("priority-items")) refuse("update_needed", updateWords(ref.computer, ctx.again));
      const off = a.words[0] === "off";
      const why = flag("--why");
      const urgency = flag("--urgency");
      let item: InboxPriorityItemInput = { ...(why ? { why } : {}), ...(urgency ? { urgency: urgency as InboxPriorityItemInput["urgency"] } : {}), ...(flag("--blocks") !== null ? { blocks: list("--blocks") } : {}), ...(flag("--blocked-by") !== null ? { blocked_by: list("--blocked-by") } : {}) };
      if (!ref.computer.self && !ref.computer.marks?.includes("ranking") && (off || priorityLeavesOut(item))) {
        const was = await farItem(ref, ctx);
        const owner = was?.by?.session;
        if (off && owner !== undefined && owner !== ctx.by?.session) refuse("priority_not_yours", INBOX_PRIORITY_NOT_YOURS);
        item = wholePriorityItem(item, was);
      }
      const answer = await ctx.post(ref, { item: true, priority: off ? false : item });
      return {
        text: off ? `${answer.had === false ? `You had no item for ${labelOf(ref)} in the Priority list.` : `Took your item for ${labelOf(ref)} out of the Priority list.`}${answer.pinned === true ? " It is still pinned there; only the person can take that out." : ""}\n` : `${labelOf(ref)} is in the Priority list.\n`,
        json: { thread: threadShape(ref), ranked: !off, ...(answer.pinned === true ? { pinned: true } : {}) },
        undo: off ? null : line(ctx, `priority ${id(ref)} off`),
        subject: nameOf(ref.row),
      };
    },
  };
}

export const THREAD_COMMANDS: readonly Command<ThreadRef>[] = [
  {
    noun: "threads",
    verb: "list",
    args: "[--project <p>] [--state <s>] [--tag <t>] [--text <words>] [--swarm] [--computer <c>] [--archived] [--limit <n> | --all] [--after <n>]",
    refs: 0,
    flags: ["--project", "--state", "--tag", "--text", "--limit", "--after"],
    switches: ["--archived", "--all", "--swarm"],
    help: "The threads by section, as the window lists them: counts, then 20 lines. States: stopped, holding, waiting, tagged, new, sent, quiet, snoozed, archived. --archived adds the archived threads to the others. --swarm keeps only the threads that have a swarm.",
    example: "list --state waiting --project api",
    run: async (a, ctx) => {
      const flag = (name: string) => (typeof a.flags.get(name) === "string" ? String(a.flags.get(name)) : null);
      const [project, state, tag, text] = ["--project", "--state", "--tag", "--text"].map((f) => flag(f)?.toLowerCase() ?? null);
      const archived = a.flags.has("--archived") || state === "archived";
      const all = ctx.listed
        .filter((ref) => archived || !inboxRowArchived(ref.row))
        .filter((ref) => !project || ref.row.project.name.toLowerCase() === project || ref.row.project.id === flag("--project"))
        .filter((ref) => !state || stateOf(ref.row) === state)
        .filter((ref) => !tag || ref.tags.some((t) => t.toLowerCase() === tag))
        .filter((ref) => !text || `${nameOf(ref.row)} ${ref.row.subject ?? ""}`.toLowerCase().includes(text))
        .filter((ref) => !a.flags.has("--swarm") || ref.row.swarm === true)
        // The window's sections in its order, each in the order the window lists it (a pin does not move a thread there).
        .sort((x, y) => ORDER.indexOf(stateOf(x.row)) - ORDER.indexOf(stateOf(y.row)));
      const after = Number(flag("--after") ?? 0) || 0;
      const limit = a.flags.has("--all") ? all.length : Math.max(1, Number(flag("--limit") ?? PAGE) || PAGE);
      const page = all.slice(after, after + limit);
      const next = after + limit < all.length ? after + limit : null;
      const counts = ORDER.map((s) => [s, all.filter((ref) => stateOf(ref.row) === s).length] as const).filter(([, n]) => n > 0);
      const json = { threads: page.map(threadShape), total: all.length, counts: Object.fromEntries(counts), next };
      if (all.length === 0) return { text: "No threads.\n", json };
      const lines = [`${all.length} ${all.length === 1 ? "thread" : "threads"}: ${counts.map(([s, n]) => `${n} ${s}`).join(", ")}`, ...page.map(lineOf)];
      if (next !== null) lines.push(`${all.length - next} more: --after ${next}`);
      return { text: `${lines.join("\n")}\n`, json };
    },
  },
  {
    noun: "threads",
    verb: "show",
    args: "<thread> [--all | --limit <n> [--after <n>]] [--expand <message id>]",
    refs: 1,
    flags: ["--expand", "--limit", "--after"],
    switches: ["--all"],
    help: "One thread: its state, its agents and its latest messages, each cut to one line. --all prints every message whole, oldest first (--limit and --after page them, 20 at a time); --expand <message id> prints one whole. Reading marks nothing read. The person's sent comments are in their reply; what they have not sent never shows.",
    example: "show msg_01JZ… --all",
    run: async (a, ctx) => {
      const ref = a.refs[0]!;
      const t = threadShape(ref);
      const read = (await ctx.get(ref, "threads/:id"))?.thread as { messages?: unknown } | undefined;
      // A reply the person took back is theirs again, as a draft is: never shown.
      const messages = ((Array.isArray(read?.messages) ? read.messages : []) as (ShownMessage & { taken_back_at?: string | null })[]).filter((m) => !m.taken_back_at);
      const expand = a.flags.get("--expand");
      if (typeof expand === "string") {
        const m = messages.find((x) => x.id === expand) ?? refuse("message_not_found", `${labelOf(ref)} has no message ${plainName(expand)}: each message's id starts its line in '${ctx.self} inbox threads show ${ref.row.thread_id}'.`, "message");
        return { text: wholeOf(m), json: { message: messageJson(m) } };
      }
      const agents = [...new Map(messages.flatMap((m) => (m.author?.kind === "agent" && m.author.session ? [[m.author.session, `${m.author.name || m.author.host || "agent"} (${m.author.session})`] as const] : []))).values()];
      const flag = (name: string) => (typeof a.flags.get(name) === "string" ? Number(a.flags.get(name)) : null);
      const paged = a.flags.has("--all") || a.flags.has("--limit") || a.flags.has("--after");
      const after = Math.max(0, flag("--after") ?? 0) || 0;
      const limit = a.flags.has("--all") ? messages.length : Math.max(1, flag("--limit") ?? PAGE) || PAGE;
      const shown = paged ? messages.slice(after, after + limit) : messages.slice(-3);
      const next = paged && after + limit < messages.length ? after + limit : null;
      const lines = [lineOf(ref), `  ${t.messages} ${t.messages === 1 ? "message" : "messages"}, last ${localTime(t.last_activity)}${t.snoozed_until ? `, snoozed until ${localTime(t.snoozed_until)}` : ""}`];
      if (agents.length) lines.push(`  Agents: ${plainName(agents.join(", "))}`);
      if (paged) {
        lines.push("", ...shown.map(wholeOf));
        if (next !== null) lines.push(`${messages.length - next} more: --after ${next}`);
      } else if (shown.length) {
        lines.push("  Latest (every message whole: --all):");
        for (const m of shown) {
          const body = (m.body ?? "").trim();
          const first = body.split("\n").find((l) => l.trim())?.trim() ?? "";
          const cut = first.length > 100 || body !== first;
          lines.push(`  ${m.id ?? ""}  ${localTime(m.created_at)}  ${whoOf(m)}: ${first.slice(0, 100)}${cut ? `… (whole: --expand ${m.id})` : ""}`);
        }
      }
      // Who named it, as the thread keeps it: an agent's rename by command is that agent's.
      const named = (messages[0] as { named_by?: { kind?: string; host?: string | null; session?: string | null } } | undefined)?.named_by;
      const thread = { ...t, agents, ...(named?.kind ? { named_by: { kind: named.kind, host: named.host ?? null, session: named.session ?? null } } : {}) };
      return { text: `${lines.join("\n").trimEnd()}\n`, json: { thread, messages: shown.map(messageJson), total: messages.length, next } };
    },
  },
  {
    noun: "threads",
    verb: "rename",
    args: "<thread> <name>",
    refs: 1,
    words: "rest",
    route: { method: "POST", path: "threads/:id/name" },
    help: "Rename a thread, as its Rename… does. The thread keeps answering to its old name.",
    example: 'rename msg_01JZ… "Release notes"',
    check: (a) => (a.words.length === 0 ? "rename takes a new name." : null),
    run: async (a, ctx) => {
      const ref = a.refs[0]!;
      const name = a.words.join(" ");
      // An agent's rename is recorded as that agent's, as `rename_thread` does; the person's at a terminal as theirs.
      // `was`: the name it had here, so one given there since (a rename held for an asleep computer) is not written over.
      const by = ctx.by ?? {};
      const agent = namesAgent(ctx.by) ? { agent: { session: typeof by.session === "string" ? by.session : null, host: typeof by.host === "string" ? by.host : null } } : {};
      const answer = await ctx.post(ref, { name, was: ref.row.thread_name ?? null, ...agent });
      const now = typeof answer.thread_name === "string" ? answer.thread_name : name;
      if (answer.changed === false) return { text: `${labelOf(ref)} is already named ${now}.\n`, json: { thread: threadShape(ref), changed: false }, undo: null };
      // A thread with no name showed its subject: the undo names it that, the title it had (a name cannot be taken off).
      const was = ref.row.thread_name ?? (ref.row.subject && checkInboxThreadName(ref.row.subject).ok ? ref.row.subject : null);
      return { text: `Renamed ${labelOf(ref)} to ${now}.\n`, json: { thread: { ...threadShape(ref), name: now } }, undo: was ? line(ctx, `rename ${id(ref)} ${shellWord(was)}`) : null, subject: nameOf(ref.row) };
    },
  },
  change(
    "archive",
    "messages/:id/resolve",
    "Archive a thread, as its Archive does.",
    "archive msg_01JZ…",
    () => ({ resolved: true }),
    (ref) => `Archived ${labelOf(ref)}.`,
    (ref, _a, ctx) => line(ctx, `unarchive ${id(ref)}`),
    () => ({ state: "archived" }),
    (ref) => (inboxRowArchived(ref.row) ? `${labelOf(ref)} is already archived.` : null),
  ),
  change(
    "unarchive",
    "messages/:id/resolve",
    "Bring an archived thread back.",
    "unarchive msg_01JZ…",
    () => ({ resolved: false }),
    (ref) => `Brought back ${labelOf(ref)}.`,
    (ref, _a, ctx) => line(ctx, `archive ${id(ref)}`),
    (t) => ({ state: t.state === "archived" ? "quiet" : t.state }),
    (ref) => (inboxRowArchived(ref.row) ? null : `${labelOf(ref)} is not archived.`),
  ),
  change(
    "read",
    "threads/:id/read",
    "Mark read. Its questions stay open for the person. --undo marks it unread again.",
    "read msg_01JZ…",
    () => ({}),
    (ref, a) => (a.flags.has("--undo") ? `Marked ${labelOf(ref)} unread.` : `Marked ${labelOf(ref)} read.`),
    (ref, a, ctx) => (a.flags.has("--undo") ? line(ctx, `read ${id(ref)}`) : line(ctx, `read ${id(ref)} --undo`)),
    (_t, a) => ({ unread: a.flags.has("--undo") }),
    (ref, a) => (a.flags.has("--undo") ? (ref.row.read_at ? null : `${labelOf(ref)} is not marked read.`) : ref.row.read_at ? `${labelOf(ref)} is already marked read.` : null),
    { args: "<thread> [--undo]", switches: ["--undo"], also: ["threads/:id/unread"], via: (a) => (a.flags.has("--undo") ? "threads/:id/unread" : null) },
  ),
  change(
    "unread",
    "threads/:id/mark-unread",
    "Mark unread: its latest agent message is new again. Nothing is sent.",
    "unread msg_01JZ…",
    (a) => (a.flags.has("--undo") ? { undo: true } : {}),
    (ref, a) => (a.flags.has("--undo") ? `Took back Mark unread on ${labelOf(ref)}.` : `Marked ${labelOf(ref)} unread.`),
    (ref, a, ctx) => (a.flags.has("--undo") ? null : line(ctx, `unread ${id(ref)} --undo`)),
    (_t, a) => ({ unread: !a.flags.has("--undo") }),
    (ref, a) => (!a.flags.has("--undo") && ref.row.unread ? `${labelOf(ref)} is already unread.` : null),
    { args: "<thread> [--undo]", switches: ["--undo"] },
  ),
  change(
    "pin",
    "threads/:id/pin",
    "Pin a thread: it is kept in the window's Pinned list. In list it stays in its own section.",
    "pin msg_01JZ…",
    () => ({ pinned: true }),
    (ref) => `Pinned ${labelOf(ref)}.`,
    (ref, _a, ctx) => line(ctx, `unpin ${id(ref)}`),
    () => ({ pinned: true }),
    (ref) => (ref.row.pinned_at ? `${labelOf(ref)} is already pinned.` : null),
  ),
  change(
    "unpin",
    "threads/:id/pin",
    "Unpin a thread.",
    "unpin msg_01JZ…",
    () => ({ pinned: false }),
    (ref) => `Unpinned ${labelOf(ref)}.`,
    (ref, _a, ctx) => line(ctx, `pin ${id(ref)}`),
    () => ({ pinned: false }),
    (ref) => (ref.row.pinned_at ? null : `${labelOf(ref)} is not pinned.`),
  ),
  change(
    "snooze",
    "threads/:id/snooze",
    `Snooze a thread until a time: ${SNOOZE_WHEN}. It comes back then.`,
    "snooze msg_01JZ… 2h",
    (a) => ({ until: untilOf(a.words.join(" ")) }),
    (ref, a) => `Snoozed ${labelOf(ref)} until ${localTime(untilOf(a.words.join(" ")))}.`,
    (ref, _a, ctx) => (snoozedUntil(ref.row) ? line(ctx, `snooze ${id(ref)} ${snoozedUntil(ref.row)}`) : line(ctx, `unsnooze ${id(ref)}`)),
    (_t, a) => ({ snoozed_until: untilOf(a.words.join(" ")), state: "snoozed" }),
    () => null,
    { args: "<thread> <when>", words: "rest", check: (a) => (untilOf(a.words.join(" ")) ? null : `snooze takes a length or a time to come back: ${SNOOZE_WHEN}.`) },
  ),
  change(
    "unsnooze",
    "threads/:id/snooze",
    "End a snooze: the thread is back now.",
    "unsnooze msg_01JZ…",
    () => ({ until: null }),
    (ref) => `${labelOf(ref)} is back.`,
    (ref, _a, ctx) => line(ctx, `snooze ${id(ref)} ${snoozedUntil(ref.row)}`),
    (t) => ({ snoozed_until: null, state: t.state === "snoozed" ? "quiet" : t.state }),
    (ref) => (snoozedUntil(ref.row) ? null : `${labelOf(ref)} is not snoozed.`),
  ),
  resolveExperimental(loadConfig({ quiet: true }), "priority-ranking") ? rankedPriority(PRIORITY) : PRIORITY,
  change(
    "tag",
    "threads/:id/tags",
    "Put a thread in a tag, by the tag's name; a new name makes the tag.",
    "tag msg_01JZ… release",
    (a) => ({ name: a.words.join(" "), on: true }),
    (ref, a) => `Tagged ${labelOf(ref)} #${a.words.join(" ")}.`,
    (ref, a, ctx) => line(ctx, `untag ${id(ref)} ${shellWord(a.words.join(" "))}`),
    (t, a) => ({ tags: [...new Set([...t.tags, a.words.join(" ")])] }),
    (ref, a) => (hasTag(ref, a.words.join(" ")) ? `${labelOf(ref)} is already tagged #${a.words.join(" ")}.` : null),
    { args: "<thread> <tag>", words: "rest", check: (a) => (a.words.length ? null : "tag takes a tag's name.") },
  ),
  change(
    "untag",
    "threads/:id/tags",
    "Take a thread out of a tag.",
    "untag msg_01JZ… release",
    (a) => ({ name: a.words.join(" "), on: false }),
    (ref, a) => `Took ${labelOf(ref)} out of #${a.words.join(" ")}.`,
    (ref, a, ctx) => line(ctx, `tag ${id(ref)} ${shellWord(a.words.join(" "))}`),
    (t, a) => ({ tags: t.tags.filter((tag) => tag.toLowerCase() !== a.words.join(" ").toLowerCase()) }),
    (ref, a) => (hasTag(ref, a.words.join(" ")) ? null : `${labelOf(ref)} is not tagged #${a.words.join(" ")}.`),
    { args: "<thread> <tag>", words: "rest", check: (a) => (a.words.length ? null : "untag takes a tag's name.") },
  ),
  {
    noun: "threads",
    verb: "remove-agent",
    args: "<thread> <session> [--undo]",
    refs: 1,
    words: "rest",
    switches: ["--undo"],
    route: { method: "POST", path: "threads/:id/remove-agent" },
    also: ["threads/:id/remove-agent/undo"],
    help: "Remove an agent from a thread: it gets nothing more from it until the person writes to it. Nothing is sent. Its session is in show.",
    example: "remove-agent msg_01JZ… 0b6c2f9e-…",
    check: (a) => (a.words.length === 1 ? null : "remove-agent takes the agent's session (threads show lists them)."),
    run: async (a, ctx) => {
      const ref = a.refs[0]!;
      const session = a.words[0]!;
      const back = a.flags.has("--undo");
      const asked = Date.now();
      const answer = await ctx.post(ref, { session }, back ? "threads/:id/remove-agent/undo" : undefined);
      const json = { thread: threadShape(ref) };
      if (answer.held) return { text: "", json, undo: line(ctx, `remove-agent ${id(ref)} ${session}${back ? "" : " --undo"}`), subject: nameOf(ref.row) };
      // Nothing changed there: Undo found no removal to take back, or the agent was removed before this command.
      const removal = answer.removal as { at?: string } | undefined;
      if (back ? Array.isArray(answer.removed) && answer.removed.length === 0 : removal?.at && Date.parse(removal.at) < asked - STANDING_MS) {
        return { text: `${session} is ${back ? "not removed from" : "already removed from"} ${labelOf(ref)}.\n`, json: { ...json, changed: false }, undo: null };
      }
      return {
        text: back ? `Put ${session} back in ${labelOf(ref)}.\n` : `Removed ${session} from ${labelOf(ref)}.\n`,
        json,
        undo: line(ctx, `remove-agent ${id(ref)} ${session}${back ? "" : " --undo"}`),
      };
    },
  },
  {
    noun: "threads",
    verb: "delete",
    args: "<thread>",
    refs: 1,
    route: { method: "POST", path: "threads/:id/delete" },
    help: "Delete a thread and its files, as Settings → Storage does. There is no undo.",
    example: "delete msg_01JZ…",
    run: async (a, ctx) => {
      const ref = a.refs[0]!;
      await ctx.post(ref, {});
      return { text: `Deleted ${labelOf(ref)} (${id(ref)}) with its ${ref.row.message_count} ${ref.row.message_count === 1 ? "message" : "messages"}.\n`, json: { thread: threadShape(ref), deleted: true } };
    },
  },
];

/** A thread by its id, or by the name the window shows (`<name> on <computer>` for a linked computer's). A name that fits two is refused with each. */
function findThread(listed: readonly ThreadRef[], ref: string, _silent: readonly Computer[], self: string): ThreadRef {
  const byId = listed.find((t) => t.row.thread_id === ref);
  if (byId) return byId;
  const lower = ref.toLowerCase();
  const names = (t: ThreadRef) => [nameOf(t.row), labelOf(t)];
  const tiers = [(t: ThreadRef) => names(t).includes(ref), (t: ThreadRef) => names(t).some((n) => n.toLowerCase() === lower)];
  for (const fits of tiers) {
    const found = listed.filter(fits);
    if (found.length === 1) return found[0]!;
    if (found.length > 1) {
      const each = found.slice(0, 10).map((t) => `${t.row.thread_id} (${t.row.project.name}${t.computer.self || !t.computer.name ? "" : ` on ${t.computer.name}`}, ${stateOf(t.row)})`).join(", ");
      return refuse("ambiguous", `${ref} names ${found.length} threads: ${each}. Use the id.`, "thread");
    }
  }
  return refuse("thread_not_found", `No thread ${ref}. Run '${self} inbox threads list' for the names and ids (a thread's id, not a message's).`, "thread");
}

/** Threads: the window's own list, which holds every linked computer's too (`machines=1`), archived ones included. */
export const THREADS_KIND: Kind<ThreadRef> = {
  load: async (request, computers, scope) => {
    const answer = await request("/api/inbox/threads?machines=1&archived=include");
    if (answer.status !== 200 || !Array.isArray(answer.body?.sections)) return refuse("inbox_unavailable", "Plannotator Inbox did not list its threads.");
    const tagNames = new Map(((answer.body!.tags as { id?: string; name?: string }[] | undefined) ?? []).flatMap((t) => (t.id && t.name ? [[t.id, t.name] as const] : [])));
    const own = computers.find((c) => c.self)!;
    const listed = (answer.body!.sections as { threads?: InboxListRow[] }[]).flatMap((section) =>
      (section.threads ?? []).map((row) => ({
        row,
        tags: (row.tags ?? []).map((t) => tagNames.get(t) ?? t),
        computer: computers.find((c) => !!row.machine && c.id === row.machine) ?? own,
      })),
    );
    const wanted = new Set(scope);
    return { listed: listed.filter((t) => wanted.has(t.computer)), silent: [] };
  },
  find: findThread,
  where: (ref) => ({ id: ref.row.thread_id, computer: ref.computer }),
};
