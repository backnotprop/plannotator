/**
 * `plannotator inbox threads …`: every thread action the window's menus have, by command (the command table's second
 * noun; the runner is run.ts). A thread is named by its id or the name the window shows, on this computer or a linked
 * one (`<name> on <computer>`, or --computer); a linked computer's goes through the window's own forward, and waits in
 * the outbox while that computer is away, as the window's press does.
 */

import { inboxRowArchived } from "@plannotator/core/inbox-list";
import type { InboxListRow } from "@plannotator/core/inbox-types";
import { type Command, type Computer, type Ctx, type Kind, type Parsed, refuse, shellWord } from "./commands";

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
  questions: number;
  messages: number;
  last_activity: string;
  computer: string | null;
}

const nameOf = (row: InboxListRow) => row.thread_name || row.subject || row.thread_id;
const labelOf = ({ row, computer }: ThreadRef) => (computer.self || !computer.name ? nameOf(row) : `${nameOf(row)} on ${computer.name}`);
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
    questions: row.questions?.open ?? 0,
    messages: row.message_count,
    last_activity: row.last_at,
    computer: ref.computer.name,
  };
}

/** One line of a list, under 160 characters: id, name, where, state and its marks. */
function lineOf(ref: ThreadRef): string {
  const t = threadShape(ref);
  const marks = [t.unread ? "unread" : "", t.pinned ? "pinned" : "", t.priority ? "priority" : "", t.questions ? `${t.questions} open ${t.questions === 1 ? "question" : "questions"}` : "", ...t.tags.map((tag) => `#${tag}`)].filter(Boolean);
  const where = `${t.project}${ref.computer.self || !ref.computer.name ? "" : ` · ${ref.computer.name}`}`;
  const name = t.name.length > 60 ? `${t.name.slice(0, 59)}…` : t.name;
  return `${t.id}  ${name}  (${where})  ${t.state}${marks.length ? `  ${marks.join(", ")}` : ""}`.slice(0, 159);
}

/** The command for a thread, by id; a linked computer's needs no flag, its id finds it. */
const line = (ctx: Ctx<ThreadRef>, words: string) => `${ctx.self} inbox threads ${words}`;

/** "30m", "2h", "3d", "1w", or a date and time: when a snooze ends, as ISO. */
export function untilOf(text: string, now = Date.now()): string | null {
  const span = /^(\d+)\s*(m|min|h|d|w)$/i.exec(text.trim());
  if (span) {
    const unit = { m: 60_000, min: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 }[span[2]!.toLowerCase() as "m"]!;
    return new Date(now + Number(span[1]) * unit).toISOString();
  }
  const at = Date.parse(text);
  return Number.isFinite(at) ? new Date(at).toISOString() : null;
}

/** The order of the list's sections, most pressing first, as the window shows them; archived last. */
const ORDER = ["stopped", "holding", "waiting", "tagged", "new", "sent", "quiet", "snoozed", "archived"];

const PAGE = 20;

/** A change on one thread: the route, the body, the words, and the line that undoes it. */
function change(
  verb: string,
  path: string,
  help: string,
  example: string,
  body: (a: Parsed<ThreadRef>) => Record<string, unknown>,
  said: (ref: ThreadRef, a: Parsed<ThreadRef>) => string,
  undo: (ref: ThreadRef, a: Parsed<ThreadRef>, ctx: Ctx<ThreadRef>) => string | null,
  now: (t: ThreadShape, a: Parsed<ThreadRef>) => Partial<ThreadShape>,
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
      const answer = await ctx.post(ref, body(a), extra.via?.(a) ?? undefined);
      // The thread as it is after the change; a held one is as it was until that computer takes it.
      const before = threadShape(ref);
      return { text: `${said(ref, a)}\n`, json: { thread: answer.held ? before : { ...before, ...now(before, a) } }, undo: undo(ref, a, ctx) };
    },
  };
}

const id = (ref: ThreadRef) => ref.row.thread_id;

export const THREAD_COMMANDS: readonly Command<ThreadRef>[] = [
  {
    noun: "threads",
    verb: "list",
    args: "[--project <p>] [--state <s>] [--tag <t>] [--text <words>] [--computer <c>] [--archived] [--limit <n> | --all] [--after <n>]",
    refs: 0,
    flags: ["--project", "--state", "--tag", "--text", "--limit", "--after"],
    switches: ["--archived", "--all"],
    help: "The threads, most pressing first: counts, then 20 lines. States: stopped, holding, waiting, tagged, new, sent, quiet, snoozed, archived.",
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
        .sort((x, y) => ORDER.indexOf(stateOf(x.row)) - ORDER.indexOf(stateOf(y.row)) || Number(!!y.row.pinned_at) - Number(!!x.row.pinned_at) || y.row.last_at.localeCompare(x.row.last_at));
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
    args: "<thread>",
    refs: 1,
    help: "One thread: its state, its agents and its latest messages.",
    example: "show msg_01JZ…",
    run: async (a, ctx) => {
      const ref = a.refs[0]!;
      const t = threadShape(ref);
      const read = (await ctx.get(ref, "threads/:id"))?.thread as { messages?: unknown } | undefined;
      const messages = (Array.isArray(read?.messages) ? read.messages : []) as { id?: string; body?: string; created_at?: string; author?: { kind?: string; host?: string | null; session?: string | null; name?: string | null } }[];
      const agents = [...new Map(messages.flatMap((m) => (m.author?.kind === "agent" && m.author.session ? [[m.author.session, `${m.author.name || m.author.host || "agent"} (${m.author.session})`] as const] : []))).values()];
      const latest = messages.slice(-3).map((m) => `  ${m.created_at ?? ""}  ${m.author?.kind === "person" ? "you" : (m.author?.name ?? m.author?.host ?? "agent")}: ${(m.body ?? "").split("\n").find((l) => l.trim())?.trim().slice(0, 100) ?? ""}`);
      const lines = [lineOf(ref), `  ${t.messages} ${t.messages === 1 ? "message" : "messages"}, last ${t.last_activity}${t.snoozed_until ? `, snoozed until ${t.snoozed_until}` : ""}`];
      if (agents.length) lines.push(`  Agents: ${agents.join(", ")}`);
      if (latest.length) lines.push("  Latest:", ...latest);
      return { text: `${lines.join("\n")}\n`, json: { thread: { ...t, agents: agents } } };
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
      // As an agent's rename: the thread records it as that agent's, as `rename_thread` does.
      const by = ctx.by ?? {};
      const answer = await ctx.post(ref, { name, agent: { session: by.session ?? null, host: by.host ?? null } });
      const was = ref.row.thread_name || ref.row.subject;
      const now = typeof answer.thread_name === "string" ? answer.thread_name : name;
      return { text: `Renamed ${labelOf(ref)} to ${now}.\n`, json: { thread: { ...threadShape(ref), name: now } }, undo: was ? line(ctx, `rename ${id(ref)} ${shellWord(was)}`) : null };
    },
  },
  change("archive", "messages/:id/resolve", "Archive a thread, as its Archive does.", "archive msg_01JZ…", () => ({ resolved: true }), (ref) => `Archived ${labelOf(ref)}.`, (ref, _a, ctx) => line(ctx, `unarchive ${id(ref)}`), () => ({ state: "archived" })),
  change("unarchive", "messages/:id/resolve", "Bring an archived thread back.", "unarchive msg_01JZ…", () => ({ resolved: false }), (ref) => `Brought back ${labelOf(ref)}.`, (ref, _a, ctx) => line(ctx, `archive ${id(ref)}`), (t) => ({ state: t.state === "archived" ? "quiet" : t.state })),
  change(
    "read",
    "threads/:id/read",
    "Mark read: it leaves the top for Quiet and its waiting questions close. --undo moves it back.",
    "read msg_01JZ…",
    () => ({}),
    (ref, a) => (a.flags.has("--undo") ? `Moved ${labelOf(ref)} back.` : `Marked ${labelOf(ref)} read.`),
    (ref, a, ctx) => (a.flags.has("--undo") ? line(ctx, `read ${id(ref)}`) : line(ctx, `read ${id(ref)} --undo`)),
    (_t, a) => ({ unread: a.flags.has("--undo") }),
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
    { args: "<thread> [--undo]", switches: ["--undo"] },
  ),
  change("pin", "threads/:id/pin", "Pin a thread to the top of the list.", "pin msg_01JZ…", () => ({ pinned: true }), (ref) => `Pinned ${labelOf(ref)}.`, (ref, _a, ctx) => line(ctx, `unpin ${id(ref)}`), () => ({ pinned: true })),
  change("unpin", "threads/:id/pin", "Unpin a thread.", "unpin msg_01JZ…", () => ({ pinned: false }), (ref) => `Unpinned ${labelOf(ref)}.`, (ref, _a, ctx) => line(ctx, `pin ${id(ref)}`), () => ({ pinned: false })),
  change(
    "snooze",
    "threads/:id/snooze",
    "Snooze a thread until a time: 30m, 2h, 3d, 1w, or a date and time. It comes back then.",
    "snooze msg_01JZ… 2h",
    (a) => ({ until: untilOf(a.words.join(" ")) }),
    (ref, a) => `Snoozed ${labelOf(ref)} until ${untilOf(a.words.join(" "))}.`,
    (ref, _a, ctx) => (snoozedUntil(ref.row) ? line(ctx, `snooze ${id(ref)} ${snoozedUntil(ref.row)}`) : line(ctx, `unsnooze ${id(ref)}`)),
    (_t, a) => ({ snoozed_until: untilOf(a.words.join(" ")), state: "snoozed" }),
    { args: "<thread> <when>", words: "rest", check: (a) => (untilOf(a.words.join(" ")) ? null : "snooze takes a time: 30m, 2h, 3d, 1w, or a date and time.") },
  ),
  change("unsnooze", "threads/:id/snooze", "End a snooze: the thread is back now.", "unsnooze msg_01JZ…", () => ({ until: null }), (ref) => `${labelOf(ref)} is back.`, (ref, _a, ctx) => (snoozedUntil(ref.row) ? line(ctx, `snooze ${id(ref)} ${snoozedUntil(ref.row)}`) : null), (t) => ({ snoozed_until: null, state: t.state === "snoozed" ? "quiet" : t.state })),
  change(
    "priority",
    "threads/:id/priority",
    "Add a thread to Priority, or take it out with off.",
    "priority msg_01JZ… on",
    (a) => ({ priority: a.words[0] !== "off" }),
    (ref, a) => (a.words[0] === "off" ? `Took ${labelOf(ref)} out of Priority.` : `Added ${labelOf(ref)} to Priority.`),
    (ref, _a, ctx) => line(ctx, `priority ${id(ref)} ${ref.row.priority ? "on" : "off"}`),
    (_t, a) => ({ priority: a.words[0] !== "off" }),
    { args: "<thread> [on|off]", words: "rest", check: (a) => (a.words.length > 1 || (a.words[0] !== undefined && a.words[0] !== "on" && a.words[0] !== "off") ? "priority takes on or off." : null) },
  ),
  change(
    "tag",
    "threads/:id/tags",
    "Put a thread in a tag, by the tag's name; a new name makes the tag.",
    "tag msg_01JZ… release",
    (a) => ({ name: a.words.join(" "), on: true }),
    (ref, a) => `Tagged ${labelOf(ref)} #${a.words.join(" ")}.`,
    (ref, a, ctx) => line(ctx, `untag ${id(ref)} ${shellWord(a.words.join(" "))}`),
    (t, a) => ({ tags: [...new Set([...t.tags, a.words.join(" ")])] }),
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
    { args: "<thread> <tag>", words: "rest", check: (a) => (a.words.length ? null : "untag takes a tag's name.") },
  ),
  change(
    "remove-agent",
    "threads/:id/remove-agent",
    "Remove an agent from a thread: it gets nothing more from it until the person writes to it. Nothing is sent. Its session is in show.",
    "remove-agent msg_01JZ… 0b6c2f9e-…",
    (a) => ({ session: a.words[0] }),
    (ref, a) => (a.flags.has("--undo") ? `Put ${a.words[0]} back in ${labelOf(ref)}.` : `Removed ${a.words[0]} from ${labelOf(ref)}.`),
    (ref, a, ctx) => (a.flags.has("--undo") ? line(ctx, `remove-agent ${id(ref)} ${a.words[0]}`) : line(ctx, `remove-agent ${id(ref)} ${a.words[0]} --undo`)),
    () => ({}),
    {
      args: "<thread> <session> [--undo]",
      words: "rest",
      switches: ["--undo"],
      also: ["threads/:id/remove-agent/undo"],
      via: (a) => (a.flags.has("--undo") ? "threads/:id/remove-agent/undo" : null),
      check: (a) => (a.words.length === 1 ? null : "remove-agent takes the agent's session (threads show lists them)."),
    },
  ),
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
