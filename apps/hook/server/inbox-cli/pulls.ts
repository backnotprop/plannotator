/**
 * `plannotator inbox pulls …`: a thread's pull requests as its card shows them (live state, checks, review, who added
 * each), its Add PR and Remove, and the Pull requests page with its filters, on this computer and on linked ones. A
 * change goes through the window's own route with the caller as `by`, so the thread records it as that agent's, never
 * the person's (inbox-thread-pulls.ts); an older Inbox there, which would record it as the person's, is refused (run.ts).
 * Old forms keep working: `pulls ls` and `pulls rm` (inbox-pulls-command.ts).
 */

import type { InboxPull, InboxThreadPullActor, InboxThreadPullsAnswer, InboxThreadPullWire } from "@plannotator/core/inbox-types";
import { baseOf, type Command, type Ctx, type Parsed, refuse, shellWord, backWords, updateWords } from "./commands";
import type { ThreadRef } from "./threads";

/** A thread's PR as every command prints it (`--json`). */
export interface PullShape {
  ref: string;
  url: string;
  title: string | null;
  state: string;
  checks: string | null;
  review: string | null;
  /** Why its last read failed (gh missing, signed out…), as the card says it; null when it answered. */
  problem: string | null;
  added_by: string;
  added_at: string;
}

const PAGE = 20;
const threadName = (ref: ThreadRef) => {
  const name = ref.row.thread_name || ref.row.subject || ref.row.thread_id;
  return ref.computer.self || !ref.computer.name ? name : `${name} on ${ref.computer.name}`;
};
const actor = (by: InboxThreadPullActor | undefined) => (!by ? "unknown" : by.kind === "person" ? "the person" : (by.name ?? by.host ?? "an agent"));

function pullShape(p: InboxThreadPullWire): PullShape {
  const problem = (p.problem as { title?: string; message?: string } | undefined) ?? null;
  return {
    ref: p.ref,
    url: p.url,
    title: p.title,
    state: p.state,
    checks: p.checks,
    review: p.review,
    problem: problem ? (problem.title ?? problem.message ?? "its last read failed") : null,
    added_by: actor(p.added_by),
    added_at: p.added_at,
  };
}

function lineOf(p: PullShape): string {
  const marks = [p.checks ? `checks ${p.checks}` : "", p.review ? p.review.replace("_", " ") : "", p.problem ? `not read: ${p.problem}` : "", `added by ${p.added_by}`].filter(Boolean);
  const title = p.title && p.title.length > 60 ? `${p.title.slice(0, 59)}…` : (p.title ?? "");
  // `unknown`: the Inbox has not read it from the forge yet; the card fills it in once it does.
  const state = p.state === "unknown" && !p.problem ? "not read yet" : p.state;
  return `${p.ref}  ${title}  ${state}  ${marks.join(", ")}`.replace(/ {3,}/g, "  ").slice(0, 159);
}

async function pullsOf(ref: ThreadRef, ctx: Ctx<ThreadRef>): Promise<InboxThreadPullsAnswer> {
  const answer = await ctx.read(`${baseOf(ref.computer)}/threads/${encodeURIComponent(ref.row.thread_id)}/pulls`);
  const code = typeof answer.body?.code === "string" ? answer.body.code : null;
  if (code === "thread_not_found") refuse("thread_not_found", `${threadName(ref)} is no longer there.`);
  if (code === "code_review_off") refuse("code_review_off", "Code review is off, so the Inbox reads no pull requests. The person turns it on in Settings → Capabilities. Nothing was read.");
  if (!ref.computer.self && (code === "machine_offline" || answer.status === 503)) refuse("machine_offline", backWords([ref.computer.name], ctx.again));
  if (!ref.computer.self && answer.status === 404) refuse("update_needed", updateWords(ref.computer, ctx.again));
  if (answer.status !== 200 || !Array.isArray(answer.body?.pulls)) refuse("inbox_unavailable", "Plannotator Inbox did not list the thread's pull requests.");
  return answer.body as unknown as InboxThreadPullsAnswer;
}

/** The PRs a change names, as the route takes them; `--all` on remove is every one. */
const refsOf = (a: Parsed<ThreadRef>) => a.words.flatMap((w) => w.split(/[\s,]+/)).filter(Boolean);

/** An add or a remove: the route with `by`, then the words of what changed and the line that undoes it. */
function change(verb: "add" | "remove"): Command<ThreadRef> {
  return {
    noun: "pulls",
    verb,
    args: verb === "add" ? "<thread> <ref>..." : "<thread> <ref>... | --all",
    refs: 1,
    words: "rest",
    switches: verb === "remove" ? ["--all"] : [],
    route: { method: "POST", path: "threads/:id/pulls" },
    help:
      verb === "add"
        ? "Add PRs to a thread, as its Add PR does; it records you as who added them. <ref>: owner/repo#123, group/project!45, or the URL."
        : "Take PRs off a thread, as its Remove does; it records you as who removed them. --all takes off every one.",
    example: verb === "add" ? "add msg_01JZ… acme/api#42" : "remove msg_01JZ… acme/api#42",
    check: (a) =>
      verb === "add"
        ? refsOf(a).length === 0
          ? "pulls add takes <thread> and one or more PRs."
          : null
        : (refsOf(a).length === 0) === !a.flags.has("--all")
          ? "pulls remove takes <thread> and one or more PRs, or --all."
          : null,
    run: async (a, ctx) => {
      const ref = a.refs[0]!;
      const all = a.flags.has("--all");
      const before = all ? (await pullsOf(ref, ctx)).pulls.map((p) => p.ref) : [];
      const answer = (await ctx.post(ref, verb === "add" ? { add: refsOf(a) } : { remove: all ? ["all"] : refsOf(a) })) as Partial<InboxThreadPullsAnswer> & { held?: boolean };
      const now = (answer.pulls ?? []).map(pullShape);
      const has = new Set(now.map((p) => p.ref));
      const asked = all ? before : refsOf(a);
      // What the thread holds after it: a ref as typed may be a URL the route writes as owner/repo#n.
      const keyOf = (r: string) => r.replace(/^https?:\/\/(www\.)?github\.com\/([^/]+\/[^/]+)\/pull\/(\d+).*$/i, "$2#$3").toLowerCase();
      const there = (r: string) => [...has].some((h) => keyOf(h) === keyOf(r));
      const changed = answer.held ? asked : asked.filter((r) => (verb === "add" ? there(r) : !there(r)));
      const line = (words: string) => `${ctx.self} inbox pulls ${words} ${ref.row.thread_id} ${changed.map(shellWord).join(" ")}`;
      const undo = changed.length === 0 ? null : line(verb === "add" ? "remove" : "add");
      const text = `${verb === "add" ? "Added to" : "Took off"} ${threadName(ref)}: ${changed.join(", ") || "nothing"}. It shows you as who ${verb === "add" ? "added" : "removed"} ${changed.length === 1 ? "it" : "them"}.\n`;
      return { text, json: { thread: ref.row.thread_id, pulls: now, ...(changed.length === 0 ? { changed: false } : {}) }, undo, subject: threadName(ref) };
    },
  };
}

/** The one view a PR is in on the Pull requests page: the person wrote it, else it is asked of them, else someone else's. */
const viewOf = (p: InboxPull) => (p.mine ? "mine" : p.requested || p.assigned ? "review" : "others");
const VIEWS = ["all", "mine", "review", "others", "docket"];

export const PULL_COMMANDS: readonly Command<ThreadRef>[] = [
  {
    noun: "pulls",
    verb: "list",
    args: "<thread>",
    refs: 1,
    help: "A thread's PRs as its card shows them: state, checks, review, and who added each; then the ones removed this week.",
    example: "list msg_01JZ…",
    run: async (a, ctx) => {
      const ref = a.refs[0]!;
      const read = await pullsOf(ref, ctx);
      const pulls = read.pulls.map(pullShape);
      const removed = (read.removed ?? []).map((p) => ({ ...pullShape(p), removed_by: actor(p.removed_by), removed_at: p.removed_at ?? null }));
      const json = { thread: { id: ref.row.thread_id, name: ref.row.thread_name || ref.row.subject || ref.row.thread_id, computer: ref.computer.name }, pulls, removed };
      const lines = pulls.length === 0 ? [`No pull requests on ${threadName(ref)}.`] : [`${pulls.length} on ${threadName(ref)}:`, ...pulls.map(lineOf)];
      if (removed.length) lines.push(`Removed this week: ${removed.map((p) => `${p.ref} (by ${p.removed_by})`).join(", ")}`.slice(0, 159));
      return { text: `${lines.join("\n")}\n`, json };
    },
  },
  change("add"),
  change("remove"),
  {
    noun: "pulls",
    verb: "overview",
    args: "[--view all|mine|review|others|docket] [--project <p>] [--state open|draft|merged] [--text <words>] [--computer <c>] [--limit <n> | --all] [--after <n>]",
    refs: 0,
    flags: ["--view", "--project", "--state", "--text", "--limit", "--after"],
    switches: ["--all"],
    help: "The Pull requests page, every linked computer's too: its views (Mine, To review, Others, Docket), by project, 20 a page.",
    example: "overview --view review --project api",
    check: (a) => {
      const view = a.flags.get("--view");
      return typeof view === "string" && !VIEWS.includes(view) ? `--view is one of ${VIEWS.join(", ")}.` : null;
    },
    run: async (a, ctx) => {
      const flag = (name: string) => (typeof a.flags.get(name) === "string" ? String(a.flags.get(name)) : null);
      const answer = await ctx.read("/api/inbox/pulls?everywhere=1&machines=1");
      if (answer.status === 409 && answer.body?.code === "code_review_off") refuse("code_review_off", "Code review is off, so the Inbox has no Pull requests page. The person turns it on in Settings → Capabilities. Nothing was read.");
      if (answer.status !== 200 || !Array.isArray(answer.body?.pulls)) refuse("inbox_unavailable", "Plannotator Inbox did not list its pull requests.");
      const body = answer.body as { pulls: InboxPull[]; projects?: Record<string, string[]>; docket?: Record<string, unknown>; machines?: Record<string, { name?: string }> };
      const view = flag("--view") ?? "all";
      const project = flag("--project");
      const ids = project ? new Set(ctx.listed.filter((t) => t.row.project.id === project || t.row.project.name.toLowerCase() === project.toLowerCase()).map((t) => t.row.project.id)) : null;
      if (project && ids!.size === 0) refuse("project_not_found", `No project ${project} with threads. Run '${ctx.self} inbox projects list' for the names.`, "project");
      const scoped = new Set(ctx.scope.map((c) => (c.self ? null : c.id)));
      const state = flag("--state")?.toLowerCase();
      const text = flag("--text")?.toLowerCase();
      const all = body.pulls
        .filter((p) => scoped.has(p.machine ?? null) || (!p.machine && ctx.scope.some((c) => c.self)))
        .filter((p) => (view === "all" ? true : view === "docket" ? !!body.docket?.[p.key] : viewOf(p) === view))
        .filter((p) => !ids || (body.projects?.[`${p.host}/${p.repo}`.toLowerCase()] ?? []).some((id) => ids.has(id)))
        .filter((p) => !state || p.state === state)
        .filter((p) => !text || `${p.title} ${p.repo}#${p.number}`.toLowerCase().includes(text));
      const after = Number(flag("--after") ?? 0) || 0;
      const limit = a.flags.has("--all") ? all.length : Math.max(1, Number(flag("--limit") ?? PAGE) || PAGE);
      const page = all.slice(after, after + limit);
      const next = after + limit < all.length ? after + limit : null;
      const where = (p: InboxPull) => (p.machine ? (body.machines?.[p.machine]?.name ?? ctx.computers.find((c) => c.id === p.machine)?.name ?? p.machine) : null);
      const shape = (p: InboxPull) => ({ ref: `${p.repo}#${p.number}`, url: p.url, title: p.title, author: p.author, state: p.state, view: viewOf(p), docket: !!body.docket?.[p.key], checks: p.checks, review: p.review, updated_at: p.updated_at, computer: where(p) });
      const json = { pulls: page.map(shape), total: all.length, next };
      if (all.length === 0) return { text: `No pull requests${view === "all" ? "" : ` in ${view}`}.\n`, json };
      const lines = [
        `${all.length} pull ${all.length === 1 ? "request" : "requests"}${view === "all" ? "" : ` in ${view}`}:`,
        ...page.map(shape).map((p) => `${p.ref}  ${p.title.length > 60 ? `${p.title.slice(0, 59)}…` : p.title}  ${p.state}  ${[p.author ? `by ${p.author}` : "", p.view === "review" ? "asks your review" : p.view, p.checks ? `checks ${p.checks}` : "", p.review ? p.review.replace("_", " ") : ""].filter(Boolean).join(", ")}${p.computer ? `  · ${p.computer}` : ""}`.slice(0, 159)),
      ];
      if (next !== null) lines.push(`${all.length - next} more: --after ${next}`);
      return { text: `${lines.join("\n")}\n`, json };
    },
  },
];
