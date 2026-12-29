/**
 * Which signed-in gh account the thread-pulls reader (inbox-thread-pulls.ts) reads a PR with. The forge is a stand-in
 * runner: no gh runs, no token is real.
 *
 * The failure this guards: a person signed in to gh as a work account (active) and a personal one, with a coupled PR
 * in a personal repo, sees the PR's live state missing in the Inbox, because the reader asked as the active account
 * only. The hover cards and `plannotator review` already try the other accounts (#2157); the reader must too, and
 * without `gh auth switch`, so the work repos keep reading as the active account.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseInboxThreadPullRefs, type InboxAuthor } from "@plannotator/core/inbox-types";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createThreadPullStates, threadPullsAnswer } from "./inbox-thread-pulls";

const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const AGENT: InboxAuthor = { kind: "agent", host: "claude-code", session: "ses_a", name: "Claude Code" };
const BY = { kind: "agent" as const, session: "ses_a", host: "claude-code", name: "Claude Code" };
const REFUSED = { stdout: "", stderr: "GraphQL: Could not resolve to a Repository with the name 'me/private'. (repository)", exitCode: 1 };
const PERSONAL_TOKEN = "gho_personal";

function world(options: { sees?: (token: string | undefined, repo: string) => boolean; answer?: (token: string | undefined) => { stdout: string; stderr: string; exitCode: number } | null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-pulls-accounts-"));
  roots.push(dir);
  const t0 = Date.parse("2026-12-26T10:00:00.000Z");
  let now = t0;
  const store = InboxStore.open(dir, { now: () => new Date(now) });
  const project = store.ensureProject({ name: "kolhoz", root: "/work/kolhoz" });
  const thread = store.sendMessage({ project_id: project.id, author: AGENT, body: "Opened the PRs.", subject: "Switch to PRs" }).message.id;
  /** Each graphql query: the repo it asked about and the token it ran with (undefined: the active account). */
  const queries: { repo: string; token: string | undefined }[] = [];
  let statusCalls = 0;
  const sees = options.sees ?? ((token, repo) => repo === "work" || token === PERSONAL_TOKEN);
  const run = async (_cli: string, args: string[], env?: Record<string, string>) => {
    if (args[0] === "auth" && args[1] === "status") {
      statusCalls++;
      const accounts = [
        { login: "work-emu", active: true, state: "success", tokenSource: "keyring" },
        { login: "personal", active: false, state: "success", tokenSource: "keyring" },
      ];
      return { stdout: JSON.stringify({ hosts: { "github.com": accounts } }), stderr: "", exitCode: 0 };
    }
    if (args[0] === "auth" && args[1] === "token") return args.includes("personal") ? { stdout: `${PERSONAL_TOKEN}\n`, stderr: "", exitCode: 0 } : { stdout: "", stderr: "no token", exitCode: 1 };
    const repo = args.find((a) => a.startsWith("repo="))!.slice("repo=".length);
    const token = env?.GH_TOKEN;
    queries.push({ repo, token });
    const special = options.answer?.(token);
    if (special) return special;
    if (!sees(token, repo)) return { ...REFUSED, stderr: REFUSED.stderr.replace("private", repo) };
    const repository = { n1: { state: "OPEN", isDraft: false, title: "PR 1", baseRefName: "main", headRefName: "b1", reviewDecision: null, commits: { nodes: [] } } };
    return { stdout: JSON.stringify({ data: { repository } }), stderr: "", exitCode: 0 };
  };
  const reader = createThreadPullStates({ store, run: run as never, now: () => now });
  const add = (repo: string) => {
    const parsed = parseInboxThreadPullRefs([`me/${repo}#1`], "add");
    if ("error" in parsed) throw new Error(parsed.error);
    store.changeThreadPulls({ thread_id: thread, add: parsed.refs, by: BY });
  };
  const roundAt = async (ms: number) => {
    now = t0 + ms;
    await reader.refresh(store.allThreadPulls());
    await settle();
  };
  const stateOf = (repo: string) => store.threadPulls(thread).find((pull) => pull.pull.endsWith(`/${repo}#1`))!.state;
  const problemOf = (repo: string) => threadPullsAnswer(store, reader, thread, now).pulls.find((pull) => pull.ref.endsWith(`/${repo}#1`))?.problem?.code ?? null;
  return { add, roundAt, stateOf, problemOf, queries, statusCalls: () => statusCalls };
}

describe("a PR in a repo only another signed-in gh account can see", () => {
  test("is read through that account's token for that one query, and the account is remembered for the repo", async () => {
    const w = world();
    w.add("private");
    await w.roundAt(0);
    expect(w.stateOf("private")).toBe("open");
    expect(w.queries.map((q) => q.token)).toEqual([undefined, PERSONAL_TOKEN]);

    // The next read starts with the account that saw it: no second refusal, no second look at the accounts.
    const statusBefore = w.statusCalls();
    w.queries.length = 0;
    await w.roundAt(6 * 60_000);
    expect(w.queries.map((q) => q.token)).toEqual([PERSONAL_TOKEN]);
    expect(w.statusCalls()).toBe(statusBefore);
  });

  test("a repo the active account sees is read as the active account, with no other account looked up", async () => {
    const w = world();
    w.add("work");
    await w.roundAt(0);
    expect(w.stateOf("work")).toBe("open");
    expect(w.queries.map((q) => q.token)).toEqual([undefined]);
    expect(w.statusCalls()).toBe(0);
  });

  test("a repo no account can see keeps its problem, each other account asked once", async () => {
    const w = world({ sees: () => false });
    w.add("private");
    await w.roundAt(0);
    expect(w.stateOf("private")).toBe("unknown");
    expect(w.problemOf("private")).not.toBeNull();
    expect(w.queries.map((q) => q.token)).toEqual([undefined, PERSONAL_TOKEN]);
  });

  test("a rate limit is not tried again through another account", async () => {
    const w = world({ answer: () => ({ stdout: "", stderr: "GraphQL: API rate limit exceeded", exitCode: 1 }) });
    w.add("private");
    await w.roundAt(0);
    expect(w.queries.map((q) => q.token)).toEqual([undefined]);
    expect(w.problemOf("private")).toBe("tool.rate_limited");
  });
});
