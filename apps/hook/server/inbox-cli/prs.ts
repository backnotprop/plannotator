/**
 * `plannotator inbox pulls show|files|risk|branches|branch-diff`: one pull request as its page shows it (details, review
 * threads, files and diff), the Pull requests page's risk order, and Reviews' "On this computer" (this computer's
 * branches and their diff). Read only: approving, commenting, merging and shipping stay the person's. A linked
 * computer's PR is read there, through the window's forward; nothing printed names a place on disk.
 */

import type { InboxPull, InboxPullDetailsAnswer, InboxPullDiffAnswer } from "@plannotator/core/inbox-types";
import { type Answer, baseOf, type Command, type Computer, type Ctx, localTime, plainName, refuse } from "./commands";
import type { ThreadRef } from "./threads";

type C = Ctx<ThreadRef>;

const off = (answer: Answer) => {
  if (answer.status === 409 && answer.body?.code === "code_review_off") refuse("code_review_off", "Code review is off, so the Inbox reads no pull requests. The person turns it on in Settings → Capabilities. Nothing was read.");
};

/** A PR named as owner/repo#123, repo#123, group/project!45 or its URL, from the Pull requests page's list (every computer's). */
async function pullNamed(ctx: C, asked: string): Promise<{ pull: InboxPull; computer: Computer }> {
  const answer = await ctx.read("/api/inbox/pulls?everywhere=1&machines=1");
  off(answer);
  if (answer.status !== 200 || !Array.isArray(answer.body?.pulls)) refuse("inbox_unavailable", "Plannotator Inbox did not list its pull requests.");
  const want = asked.trim().replace(/\/+$/, "").toLowerCase();
  const found = (answer.body!.pulls as InboxPull[]).filter((p) => {
    const sep = p.url.includes("/merge_requests/") ? "!" : "#";
    return [p.url, `${p.repo}${sep}${p.number}`, `${p.repo.split("/").at(-1)}${sep}${p.number}`, p.key].some((name) => name.toLowerCase() === want);
  });
  if (found.length > 1) refuse("ambiguous", `${plainName(asked)} names ${found.length} pull requests: ${found.map((p) => p.url).join(", ")}. Use its URL.`, "pull");
  const pull = found[0] ?? refuse("pull_not_found", `No pull request ${plainName(asked)} on the Pull requests page. Run '${ctx.self} inbox pulls overview' for them.`, "pull");
  const computer = ctx.computers.find((c) => (pull.machine ? c.id === pull.machine : c.self)) ?? ctx.computers.find((c) => c.self)!;
  return { pull, computer };
}

const pullJson = (p: InboxPull, c: Computer) => ({ ref: `${p.repo}#${p.number}`, url: p.url, title: p.title, author: p.author, state: p.state, checks: p.checks, review: p.review, updated_at: p.updated_at, computer: c.self ? null : c.name });

/** The files of a patch, with lines added and removed, as the page's file list shows them. */
function filesOf(patch: string): { file: string; added: number; removed: number }[] {
  const files: { file: string; added: number; removed: number }[] = [];
  for (const line of patch.split("\n")) {
    const head = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
    if (head) files.push({ file: head[2]!, added: 0, removed: 0 });
    else if (files.length && line.startsWith("+") && !line.startsWith("+++")) files.at(-1)!.added++;
    else if (files.length && line.startsWith("-") && !line.startsWith("---")) files.at(-1)!.removed++;
  }
  return files;
}

const firstLine = (text: string) => plainName((text.split("\n").find((l) => l.trim()) ?? "").trim()).slice(0, 140);

export const PR_READ_COMMANDS: readonly Command<ThreadRef>[] = [
  {
    noun: "pulls",
    verb: "show",
    args: "<pull request> [--all]",
    refs: 0,
    words: "rest",
    switches: ["--all"],
    help: "One pull request as its page shows it: state, checks, reviewers, labels, description, comments and review threads (each to one line; --all prints them whole). <pull request> is owner/repo#123, repo#123 or its URL.",
    example: "show acme/api#123",
    check: (a) => (a.words.length === 1 ? null : "show takes one pull request: owner/repo#123, repo#123 or its URL."),
    run: async (a, ctx) => {
      const { pull, computer } = await pullNamed(ctx, a.words[0]!);
      const answer = await ctx.read(`${baseOf(computer)}/pulls/details?key=${encodeURIComponent(pull.key)}`);
      off(answer);
      if (answer.status !== 200) refuse(typeof answer.body?.code === "string" ? answer.body.code : "inbox_unavailable", `The forge did not answer for ${pull.url}${answer.status === 429 ? ": asked too often, try again later" : ""}. Nothing more was read.`);
      const d = answer.body as unknown as InboxPullDetailsAnswer;
      const whole = a.flags.has("--all");
      const say = (text: string) => (whole ? text.trimEnd() : firstLine(text));
      const threads = (d.threads ?? []).map((t) => ({ id: t.id, file: t.file, line: t.line, resolved: t.resolved, outdated: t.outdated, comments: t.comments.map((c) => ({ author: c.author, at: c.at, body: c.body, url: c.url })) }));
      const json = { pull: { ...pullJson(pull, computer), description: d.description, labels: d.labels, reviewers: d.reviewers, checks: d.checks, comments: d.comments.filter((c) => !c.hidden).map((c) => ({ author: c.author, at: c.at, body: c.body, url: c.url, file: c.file ?? null, line: c.line ?? null })), threads, threads_incomplete: d.threads_incomplete === true } };
      const lines = [
        `${pull.repo}#${pull.number}  ${plainName(pull.title)}  ${pull.state}${pull.author ? `  by ${plainName(pull.author)}` : ""}${computer.self ? "" : `  · ${plainName(computer.name ?? "")}`}`,
        `  ${pull.url}`,
        ...(d.labels.length ? [`  Labels: ${d.labels.map(plainName).join(", ")}`] : []),
        ...(d.reviewers.length ? [`  Reviewers: ${d.reviewers.map((r) => `${plainName(r.login)} ${r.state.toLowerCase().replace(/_/g, " ")}`).join(", ")}`] : []),
        ...(d.checks.length ? [`  Checks: ${d.checks.map((c) => `${plainName(c.name)} ${c.state}`).join(", ")}`.slice(0, 300)] : []),
        ...(d.description ? ["  Description:", ...say(d.description).split("\n").map((l) => `    ${l}`)] : []),
        ...(json.pull.comments.length ? ["  Comments:", ...json.pull.comments.map((c) => `    ${plainName(c.author)} ${localTime(c.at)}: ${say(c.body)}`)] : []),
        ...(threads.length ? [`  Review threads (${threads.filter((t) => !t.resolved).length} open):`, ...threads.map((t) => `    ${plainName(t.file)}${t.line ? `:${t.line}` : ""}${t.resolved ? " (resolved)" : ""}${t.outdated ? " (outdated)" : ""}: ${t.comments.map((c) => `${plainName(c.author)}: ${say(c.body)}`).join(" / ")}`)] : []),
        ...(d.threads_incomplete ? ["  Not every review thread was read."] : []),
      ];
      return { text: `${lines.join("\n")}\n`, json };
    },
  },
  {
    noun: "pulls",
    verb: "files",
    args: "<pull request> [--patch]",
    refs: 0,
    words: "rest",
    switches: ["--patch"],
    help: "A pull request's changed files with lines added and removed, as its page lists them; --patch prints its whole diff.",
    example: "files acme/api#123 --patch",
    check: (a) => (a.words.length === 1 ? null : "files takes one pull request: owner/repo#123, repo#123 or its URL."),
    run: async (a, ctx) => {
      const { pull, computer } = await pullNamed(ctx, a.words[0]!);
      const answer = await ctx.read(`${baseOf(computer)}/pulls/diff?key=${encodeURIComponent(pull.key)}&scope=layer`);
      off(answer);
      if (answer.status !== 200) refuse(typeof answer.body?.code === "string" ? answer.body.code : "inbox_unavailable", `The diff of ${pull.url} could not be read now.`);
      const d = answer.body as unknown as InboxPullDiffAnswer;
      const files = filesOf(d.patch);
      const json = { pull: pullJson(pull, computer), base: d.base, head: d.head, files, ...(a.flags.has("--patch") ? { patch: d.patch } : {}) };
      if (a.flags.has("--patch")) return { text: d.patch.endsWith("\n") ? d.patch : `${d.patch}\n`, json };
      const lines = [`${files.length} ${files.length === 1 ? "file" : "files"} in ${pull.repo}#${pull.number} (${plainName(d.base)} → ${plainName(d.head)}):`, ...files.map((f) => `  ${plainName(f.file)}  +${f.added} -${f.removed}`)];
      return { text: `${lines.join("\n")}\n`, json };
    },
  },
  {
    noun: "pulls",
    verb: "risk",
    args: "[--computer <c>]",
    refs: 0,
    help: "The Pull requests page's risk order: each judged PR with its level (high, medium, low) and why, highest first, every linked computer's too. The person's rules for judging are theirs and are not shown.",
    example: "risk",
    run: async (_a, ctx) => {
      const listed = await ctx.read("/api/inbox/pulls?everywhere=1&machines=1");
      off(listed);
      const pulls = (Array.isArray(listed.body?.pulls) ? listed.body!.pulls : []) as InboxPull[];
      const order = { high: 0, medium: 1, low: 2 } as Record<string, number>;
      const out: { ref: string; url: string; title: string; level: string; why: string; computer: string | null }[] = [];
      const silent: string[] = [];
      for (const computer of ctx.scope) {
        const answer = await ctx.read(`${baseOf(computer)}/pulls/risk`).catch(() => null);
        if (!answer || answer.status !== 200) {
          if (!computer.self) silent.push(`${computer.name ?? "a linked computer"} ${computer.online === false ? "is asleep" : "did not answer"}`);
          continue;
        }
        const judgments = (answer.body?.judgments ?? {}) as Record<string, { level: string; why: string }>;
        for (const [key, j] of Object.entries(judgments)) {
          const p = pulls.find((x) => x.key === key && (computer.self ? !x.machine : x.machine === computer.id));
          if (p) out.push({ ref: `${p.repo}#${p.number}`, url: p.url, title: p.title, level: j.level, why: j.why, computer: computer.self ? null : computer.name });
        }
      }
      out.sort((x, y) => (order[x.level] ?? 3) - (order[y.level] ?? 3));
      const lines = out.map((r) => `${r.level}  ${r.ref}  ${plainName(r.title).slice(0, 60)}: ${plainName(r.why).slice(0, 120)}${r.computer ? `  · ${plainName(r.computer)}` : ""}`);
      return { text: `${out.length ? lines.join("\n") : "No pull request is judged yet."}\n${silent.length ? `Not read: ${silent.map(plainName).join(", ")}.\n` : ""}`, json: { risk: out, not_answered: silent } };
    },
  },
  {
    noun: "pulls",
    verb: "branches",
    args: "[--project <p>]",
    refs: 0,
    flags: ["--project"],
    help: "Reviews' On this computer: this computer's branches and changes in no pull request, by project, newest first. To see one's diff: pulls branch-diff.",
    example: "branches --project api",
    check: (a) => (a.flags.has("--computer") ? "branches reads this computer's own work: run it on the other computer for its own." : null),
    run: async (a, ctx) => {
      const project = a.flags.get("--project");
      const projects = new Map(ctx.listed.map((t) => [t.row.project.id, t.row.project.name]));
      const id = typeof project === "string" ? ([...projects].find(([pid, name]) => pid === project || name.toLowerCase() === project.toLowerCase())?.[0] ?? refuse("project_not_found", `No project ${plainName(project)}.`, "project")) : null;
      const answer = await ctx.read(`/api/inbox/reviews/local${id ? `?project=${encodeURIComponent(id)}` : ""}`);
      off(answer);
      if (answer.status !== 200 || !Array.isArray(answer.body?.items)) refuse(answer.body?.code === "window_only" ? "update_needed" : "inbox_unavailable", answer.body?.code === "window_only" ? "This Plannotator Inbox is older than this command. Tell the person to update it." : "Plannotator Inbox did not list this computer's work.");
      // Its folders are places on disk: never printed.
      const items = (answer.body!.items as { project_id: string; kind: string; branch: string | null; base: string | null; at: string; ahead?: number | null; uncommitted?: boolean }[]).map((w) => ({
        project: projects.get(w.project_id) ?? w.project_id,
        project_id: w.project_id,
        kind: w.kind,
        branch: w.branch,
        base: w.base,
        ahead: w.ahead ?? null,
        uncommitted: w.uncommitted === true,
        at: w.at,
      }));
      const lines = items.map((w) => `${plainName(w.project)}  ${w.kind === "branch" ? plainName(w.branch ?? "") : w.kind}${w.base ? ` on ${plainName(w.base)}` : ""}${w.ahead ? `, ${w.ahead} ahead` : ""}${w.uncommitted ? ", uncommitted changes" : ""}  ${localTime(w.at)}`);
      return { text: `${items.length ? lines.join("\n") : "No work outside a pull request on this computer."}\n`, json: { branches: items } };
    },
  },
  {
    noun: "pulls",
    verb: "branch-diff",
    args: "<project> [<branch>]",
    refs: 0,
    words: "rest",
    help: "The diff of a branch of this computer against its base, as On this computer opens it; no branch: the project's checked-out changes.",
    example: "branch-diff api feat/retries",
    check: (a) => (a.words.length >= 1 && a.words.length <= 2 ? (a.flags.has("--computer") ? "branch-diff reads this computer's own work: run it on the other computer." : null) : "branch-diff takes a project and, if you like, a branch."),
    run: async (a, ctx) => {
      const [project, branch] = a.words;
      const projects = new Map(ctx.listed.map((t) => [t.row.project.id, t.row.project.name]));
      const id = [...projects].find(([pid, name]) => pid === project || name.toLowerCase() === project!.toLowerCase())?.[0] ?? refuse("project_not_found", `No project ${plainName(project!)}.`, "project");
      const answer = await ctx.read(`/api/inbox/reviews/local/diff?project=${encodeURIComponent(id)}${branch ? `&branch=${encodeURIComponent(branch)}` : ""}`);
      off(answer);
      if (answer.status !== 200) refuse(typeof answer.body?.code === "string" ? answer.body.code : "inbox_unavailable", answer.body?.code === "diff_too_large" ? "That diff is too large to read here." : answer.body?.code === "not_git" ? "That project's folder is not a git repository on this computer." : "The diff could not be read.");
      const patch = typeof answer.body?.patch === "string" ? answer.body.patch : "";
      return { text: patch ? (patch.endsWith("\n") ? patch : `${patch}\n`) : "No changes.\n", json: { project: projects.get(id), branch: branch ?? null, files: filesOf(patch), patch } };
    },
  },
];
