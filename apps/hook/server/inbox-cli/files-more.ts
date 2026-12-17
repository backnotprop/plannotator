/**
 * `plannotator inbox files attach`, `artifacts list|pin|unpin`, `storage show` and `decided list`: a file an agent's
 * message names attached to that message (as commenting on it in the window does), the Artifacts wall and its pins,
 * Settings → Storage's sizes, and the list of what agents settled without asking. Reads print no place on disk.
 */

import type { InboxAttachmentState } from "@plannotator/core/inbox-attachments";
import { backWords, baseOf, type Command, type Computer, type Ctx, localTime, plainName, refuse } from "./commands";
import { fileShapeOf } from "./files";
import type { ThreadRef } from "./threads";

const threadName = (ref: ThreadRef) => plainName(ref.row.thread_name || ref.row.subject || ref.row.thread_id);
const size = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
const computerOf = (ctx: Ctx<never>, machine: string | undefined): Computer => ctx.computers.find((c) => (machine ? c.id === machine : c.self)) ?? ctx.computers.find((c) => c.self)!;

export const FILE_ATTACH_COMMANDS: readonly Command<ThreadRef>[] = [
  {
    noun: "files",
    verb: "attach",
    args: "<thread> <message id> <file the message names>",
    refs: 1,
    words: "rest",
    route: { method: "POST", path: "open-in/file/attach" },
    help: "Attach a file an agent's message names (exactly as it wrote it, a path inside the thread's project: no absolute path, no .., no dotfile) to that message, as commenting on it in the window does; it then lists with the thread's files. Only a kind the window takes comments on, at most the upload size. On this computer's threads only: a linked computer's runs it there.",
    example: "attach msg_01JZ… msg_01JZR… docs/plan.md",
    check: (a) => (a.words.length >= 2 ? null : "attach takes the thread, the message's id and the file it names."),
    run: async (a, ctx) => {
      const ref = a.refs[0]!;
      // The file is read on the computer the thread lives on, and this one cannot ask that of another computer.
      if (!ref.computer.self) refuse("not_possible_there", `A file a message names is attached only on the computer its thread lives on: run this on ${ref.computer.name}: ${ctx.again}.`, "thread");
      const [message, ...rest] = a.words;
      const named = rest.join(" ");
      const answer = await ctx.post(ref, { thread: ref.row.thread_id, message, path: named, idempotency_key: `cli-${crypto.randomUUID()}` }, "open-in/file/attach");
      const file = fileShapeOf(answer.attachment as InboxAttachmentState, "attached");
      return { text: `Attached ${plainName(file.name)} (${file.id}) to ${plainName(message!)} in ${threadName(ref)}.\n`, json: { thread: { id: ref.row.thread_id }, file }, undo: null, subject: threadName(ref) };
    },
  },
];

interface ArtifactRow {
  key: string;
  thread_id: string;
  thread_title: string;
  project: { name: string };
  message_id: string;
  at: string;
  type: string;
  attachment: { name?: string } | null;
  guide: { title?: string } | null;
  html?: { title: string | null } | null;
  archived: boolean;
  pinned_at: string | null;
  machine?: string;
}

const artifactName = (r: ArtifactRow) => r.attachment?.name ?? r.html?.title ?? r.guide?.title ?? r.type;

function artifactShape(r: ArtifactRow, ctx: Ctx<never>) {
  const computer = computerOf(ctx, r.machine);
  return { key: r.key, name: artifactName(r), type: r.type, thread: { id: r.thread_id, name: r.thread_title }, project: r.project.name, message: r.message_id, at: r.at, archived: r.archived, pinned: !!r.pinned_at, computer: computer.self ? null : computer.name };
}

/** Every artifact, page by page (the wall's own read, every linked computer's too). */
async function artifactsOf(ctx: Ctx<never>, pinned: boolean): Promise<ArtifactRow[]> {
  const all: ArtifactRow[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < 50; i++) {
    const answer = await ctx.read(`/api/inbox/artifacts?machines=1&archived=include&limit=200${pinned ? "&pinned=1" : ""}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    if (answer.status !== 200 || !Array.isArray(answer.body?.artifacts)) return refuse("inbox_unavailable", "Plannotator Inbox did not list its artifacts.");
    all.push(...(answer.body!.artifacts as ArtifactRow[]));
    cursor = typeof answer.body!.next_cursor === "string" ? answer.body!.next_cursor : null;
    if (!cursor) break;
  }
  return all;
}

function pinChange(pinned: boolean): Command<never> {
  const verb = pinned ? "pin" : "unpin";
  return {
    noun: "artifacts",
    verb,
    args: "<artifact key>",
    refs: 0,
    words: "rest",
    route: { method: "POST", path: "artifact-pins" },
    help: pinned ? "Pin an artifact on the Artifacts wall, as its pin does, by its key as list prints it." : "Unpin an artifact.",
    example: `${verb} att_01JZ…`,
    check: (a) => (a.words.length === 1 ? null : `${verb} takes an artifact's key, as artifacts list prints it.`),
    run: async (a, ctx) => {
      const key = a.words[0]!;
      const row = (await artifactsOf(ctx, false)).find((r) => r.key === key) ?? refuse("artifact_not_found", `No artifact ${plainName(key)}. Run '${ctx.self} inbox artifacts list' for the keys.`, "artifact");
      const shape = artifactShape(row, ctx);
      const undo = `${ctx.self} inbox artifacts ${pinned ? "unpin" : "pin"} ${key}`;
      if (!!row.pinned_at === pinned) return { text: `${plainName(shape.name)} is ${pinned ? "already" : "not"} pinned.\n`, json: { artifact: shape, changed: false }, undo: null };
      const computer = computerOf(ctx, row.machine);
      const answer = await ctx.postOn(computer, `${baseOf(computer)}/artifact-pins`, { thread_id: row.thread_id, key, pinned });
      return { text: answer.held ? "" : `${pinned ? "Pinned" : "Unpinned"} ${plainName(shape.name)} (in ${plainName(row.thread_title)}).\n`, json: { artifact: { ...shape, pinned } }, undo, subject: shape.name };
    },
  };
}

export const ARTIFACT_COMMANDS: readonly Command<never>[] = [
  {
    noun: "artifacts",
    verb: "list",
    args: "[--pinned] [--type <type>] [--text <words>] [--limit <n> | --all] [--after <n>]",
    refs: 0,
    flags: ["--type", "--text", "--limit", "--after"],
    switches: ["--pinned", "--all"],
    help: "The Artifacts wall: every thread's files, pages and guides, newest first, every linked computer's too; 20 a page.",
    example: "list --pinned",
    run: async (a, ctx) => {
      const type = a.flags.get("--type");
      const text = typeof a.flags.get("--text") === "string" ? String(a.flags.get("--text")).toLowerCase() : null;
      const all = (await artifactsOf(ctx, a.flags.has("--pinned")))
        .filter((r) => typeof type !== "string" || r.type === type)
        .filter((r) => !text || `${artifactName(r)} ${r.thread_title}`.toLowerCase().includes(text))
        .map((r) => artifactShape(r, ctx));
      const after = Math.max(0, Number(a.flags.get("--after") ?? 0) || 0);
      const limit = a.flags.has("--all") ? all.length : Math.max(1, Number(a.flags.get("--limit") ?? 20) || 20);
      const page = all.slice(after, after + limit);
      const next = after + limit < all.length ? after + limit : null;
      const json = { artifacts: page, total: all.length, next };
      if (all.length === 0) return { text: "No artifacts.\n", json };
      const lines = page.map((r) => `${r.key}  ${plainName(r.name)}  ${r.type}  in ${plainName(r.thread.name)} (${plainName(r.project)}${r.computer ? ` · ${plainName(r.computer)}` : ""})  ${localTime(r.at)}${r.pinned ? "  pinned" : ""}`.slice(0, 200));
      return { text: `${all.length} ${all.length === 1 ? "artifact" : "artifacts"}:\n${lines.join("\n")}\n${next !== null ? `${all.length - next} more: --after ${next}\n` : ""}`, json };
    },
  },
  pinChange(true),
  pinChange(false),
];

interface StorageProject {
  id: string;
  name: string;
  bytes: number;
  threads: { thread_id: string; subject: string | null; bytes: number }[];
}

export const STORAGE_COMMANDS: readonly Command<never>[] = [
  {
    noun: "storage",
    verb: "show",
    args: "",
    refs: 0,
    help: "What the Inbox holds on this computer's disk, as Settings → Storage shows it: the total, each project and its largest threads. To delete old archived threads: threads delete-archived.",
    example: "show",
    check: (a) => (a.flags.has("--computer") ? "storage takes no --computer: it is each computer's own, as in the window." : null),
    run: async (_a, ctx) => {
      const answer = await ctx.read("/api/inbox/settings/storage");
      if (answer.status !== 200 || typeof answer.body?.bytes !== "number") refuse("inbox_unavailable", "Plannotator Inbox did not say what it holds.");
      // Its folder and each project's are places on disk: never printed.
      const projects = ((answer.body!.projects ?? []) as StorageProject[])
        .map((p) => ({ id: p.id, name: p.name, bytes: p.bytes, threads: p.threads.length, largest: [...p.threads].sort((x, y) => y.bytes - x.bytes).slice(0, 3).map((t) => ({ id: t.thread_id, name: t.subject, bytes: t.bytes })) }))
        .sort((x, y) => y.bytes - x.bytes);
      const total = answer.body!.bytes as number;
      const lines = [`${size(total)} in all, ${projects.length} ${projects.length === 1 ? "project" : "projects"}:`, ...projects.map((p) => `  ${plainName(p.name)}  ${size(p.bytes)}, ${p.threads} ${p.threads === 1 ? "thread" : "threads"}${p.largest[0] ? `; largest: ${p.largest.map((t) => `${plainName(t.name ?? t.id)} ${size(t.bytes)}`).join(", ")}` : ""}`.slice(0, 220))];
      return { text: `${lines.join("\n")}\n`, json: { bytes: total, projects } };
    },
  },
];

export const DECIDED_COMMANDS: readonly Command<never>[] = [
  {
    noun: "decided",
    verb: "list",
    args: "[--project <p>] [--limit <n>] [--before <time>]",
    refs: 0,
    flags: ["--project", "--limit", "--before"],
    help: "What agents settled without asking the person (their Decided: lines), newest first, every linked computer's too, as the window's Decided list. --before <time> pages back from the last line's time.",
    example: "list --project api",
    run: async (a, ctx) => {
      const project = a.flags.get("--project");
      const query = new URLSearchParams({ machines: "1", limit: String(Number(a.flags.get("--limit") ?? 20) || 20) });
      const before = a.flags.get("--before");
      if (typeof before === "string") query.set("before", before);
      const answer = await ctx.read(`/api/inbox/decided?${query}`);
      if (answer.status !== 200 || !Array.isArray(answer.body?.decided)) refuse("not_supported", "This Plannotator Inbox has no Decided list. Tell the person to update it.");
      type Line = { id: string; text: string; at: string; agent: { host: string | null; name: string | null; session: string | null }; thread: { id: string; subject: string | null }; project: { name: string }; machine?: string; rule?: true };
      const decided = (answer.body!.decided as Line[])
        .filter((d) => typeof project !== "string" || d.project.name.toLowerCase() === project.toLowerCase())
        .map((d) => ({ id: d.id, text: d.text, at: d.at, agent: d.agent, thread: d.thread, project: d.project.name, rule: d.rule === true, computer: d.machine ? (ctx.computers.find((c) => c.id === d.machine)?.name ?? d.machine) : null }));
      const away = ((answer.body!.away ?? []) as string[]).map((id) => ctx.computers.find((x) => x.id === id)?.name ?? id);
      const more = answer.body!.more === true;
      const json = { decided, more, not_answered: away };
      const lines = decided.map((d) => `${localTime(d.at)}  ${plainName(d.agent.name ?? d.agent.host ?? "agent")} in ${plainName(d.thread.subject ?? d.thread.id)} (${plainName(d.project)}${d.computer ? ` · ${plainName(d.computer)}` : ""}): ${plainName(d.text)}`);
      const tail = [...(more && decided.length ? [`More: --before ${decided.at(-1)!.at}`] : []), ...(away.length ? [backWords(away.map(plainName), ctx.again)] : [])];
      return { text: `${decided.length ? lines.join("\n") : "Nothing settled without asking."}\n${tail.length ? `${tail.join("\n")}\n` : ""}`, json };
    },
  },
];
