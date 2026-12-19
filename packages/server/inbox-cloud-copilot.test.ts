import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { INBOX_COPILOT_WAKE_LINE, inboxCloudAnswer, inboxCloudWakeBody, inboxCloudWakeLine, type InboxCloudAgentView, type InboxCloudWake } from "@plannotator/core/inbox-cloud";
import type { CommandResult, PRRuntime } from "@plannotator/shared/pr-types";
import { startInboxServer } from "./inbox";
import { postCopilotComment } from "./inbox-cloud-copilot";
import { setPRCommandRuntimeForTests } from "./pr";

const PULL = "https://github.com/acme/widgets/pull/42";

type Pull = { state?: string; locked?: boolean; permission?: string; comments?: { body: string; viewerDidAuthor: boolean }[] };

// A stand-in gh: the pull request GitHub would answer, and every comment posted kept, as GitHub would.
function fakeGh(pull: Pull = {}) {
  const calls: string[][] = [];
  const posted: string[] = [];
  const comments = [...(pull.comments ?? [])];
  const next: (CommandResult | "throw-enoent" | "hang")[] = [];
  const runtime: PRRuntime = {
    async runCommand(cmd, args, options) {
      expect(cmd).toBe("gh");
      calls.push(args);
      const scripted = args[0] === "pr" ? next.shift() : undefined;
      if (scripted === "throw-enoent") throw Object.assign(new Error("spawn gh ENOENT"), { code: "ENOENT" });
      if (scripted === "hang") return new Promise((_, reject) => options?.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
      if (args[0] === "api") {
        const repository = { viewerPermission: pull.permission ?? "WRITE", pullRequest: { state: pull.state ?? "OPEN", locked: pull.locked ?? false, comments: { nodes: comments.slice(-50) } } };
        return { stdout: JSON.stringify({ data: { repository } }), stderr: "", exitCode: 0 };
      }
      const body = args[args.indexOf("--body") + 1]!;
      // A post that landed although gh reported a failure (GitHub answered 502 after keeping it).
      if (scripted && scripted.exitCode !== 0 && scripted.stdout === "landed") {
        comments.push({ body, viewerDidAuthor: true });
        posted.push(body);
        return { ...scripted, stdout: "" };
      }
      if (scripted) return scripted;
      comments.push({ body, viewerDidAuthor: true });
      posted.push(body);
      return { stdout: `${PULL}#issuecomment-1\n`, stderr: "", exitCode: 0 };
    },
  };
  setPRCommandRuntimeForTests(runtime);
  return { calls, posted, next };
}

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  setPRCommandRuntimeForTests(null);
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const input = (ids: string[]) => ({
  name: "PR fixer",
  thread: { id: "th_1", subject: "Secret plan", url: "http://127.0.0.1:1/inbox#th_1" },
  items: ids.map((id) => ({ id, at: "2026-12-19T10:00:00.000Z", body: "My private words", files: 0 })),
  open: { questions: 0, actions: 0 },
});
const comment = (ids: string[]) => inboxCloudWakeBody("copilot", input(ids)).text as string;
const line = (wake: Omit<InboxCloudWake, "name" | "at" | "preset">) => inboxCloudWakeLine({ ...wake, name: "PR fixer", preset: "copilot", at: "2026-12-19T10:00:00.000Z" }, () => "10:01");

describe("GitHub Copilot's wake", () => {
  test("one fixed line plus a hidden key, never the person's words, the thread's subject or its link", () => {
    const text = comment(["m_1"]);
    expect(text).toMatch(new RegExp(`^${INBOX_COPILOT_WAKE_LINE.replace(/[.@]/g, "\\$&")} <!-- plannotator-[0-9a-f]{16} -->$`));
    for (const leak of ["My private words", "Secret plan", "127.0.0.1", "th_1", "\n"]) expect(text).not.toContain(leak);
    expect(comment(["m_1", "m_2"])).not.toBe(text);
  });

  test("posts it once through the person's gh as `gh pr comment <url> --body <text>`", async () => {
    const gh = fakeGh();
    const sent = await postCopilotComment(PULL, comment(["m_1"]));
    expect(sent).toMatchObject({ kind: "answered", status: 201 });
    expect(gh.calls.map((args) => args.slice(0, 2))).toEqual([["api", "graphql"], ["pr", "comment"]]);
    expect(gh.calls[1]).toEqual(["pr", "comment", PULL, "--body", comment(["m_1"])]);
    expect(inboxCloudAnswer("copilot", 201, null, null, 0)).toEqual({ kind: "started" });
  });

  test("a retry after a 502 that GitHub kept finds the comment by its key and posts nothing", async () => {
    const gh = fakeGh();
    gh.next.push({ stdout: "landed", stderr: "HTTP 502: Bad Gateway", exitCode: 1 });
    const first = await postCopilotComment(PULL, comment(["m_1"]));
    expect(first).toMatchObject({ kind: "answered", status: 502 });
    expect(inboxCloudAnswer("copilot", 502, null, null, 0).kind).toBe("retry");
    const again = await postCopilotComment(PULL, comment(["m_1"]));
    expect(again).toMatchObject({ kind: "answered", status: 200 });
    expect(gh.posted).toHaveLength(1);
    // The same line for other replies is a new wake: posted.
    await postCopilotComment(PULL, comment(["m_2"]));
    expect(gh.posted).toHaveLength(2);
  });

  test("no answer in time while posting is uncertain; a lost connection before posting goes again", async () => {
    const gh = fakeGh();
    gh.next.push("hang");
    expect(await postCopilotComment(PULL, comment(["m_1"]), { timeoutMs: 50 })).toEqual({ kind: "timeout" });
    gh.next.push({ stdout: "", stderr: "dial tcp: lookup api.github.com: no such host", exitCode: 1 });
    expect(await postCopilotComment(PULL, comment(["m_2"]))).toEqual({ kind: "unreachable" });
  });

  test("each refusal is one plain line and nothing is posted", async () => {
    const cases: [Pull, CommandResult | "throw-enoent" | null, number, string][] = [
      [{ state: "CLOSED" }, null, 410, "Could not wake PR fixer: that pull request is closed. Nothing was started."],
      [{ state: "MERGED" }, null, 410, "that pull request is closed"],
      [{ locked: true }, null, 423, "that pull request's conversation is locked"],
      [{ permission: "READ" }, null, 403, "your GitHub account cannot write to that repository, and Copilot answers only people who can"],
      [{}, { stdout: "", stderr: "To get started with GitHub CLI, please run:  gh auth login", exitCode: 4 }, 401, "gh is not signed in on this computer (run gh auth login)"],
      [{}, "throw-enoent", 127, "gh is not installed on this computer"],
    ];
    for (const [pull, post, status, words] of cases) {
      const gh = fakeGh(pull);
      if (post) gh.next.push(post);
      const sent = await postCopilotComment(PULL, comment(["m_1"]));
      expect(sent).toMatchObject({ kind: "answered", status });
      expect(inboxCloudAnswer("copilot", status, null, null, 0)).toEqual({ kind: "failed", status });
      expect(line({ state: "failed", status })).toContain(words);
      expect(gh.posted).toHaveLength(0);
    }
    expect(await postCopilotComment("https://github.com/acme/widgets/issues/42", comment(["m_1"]))).toMatchObject({ status: 404 });
  });
});

async function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-copilot-wake-")));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, "widgets");
  mkdirSync(project, { recursive: true });
  const server = await startInboxServer({ dataDir: join(root, "data"), debug: true, cloudWake: { gapMs: 50, timeoutMs: 2_000, log: () => {} } });
  cleanups.push(() => server.stop());
  const client = new Client({ name: "copilot-wake-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
  cleanups.push(() => client.close());
  await client.callTool({ name: "send_message", arguments: { body: "Hello.", project_path: project, agent_session: "ses-pi", agent_host: "pi" } });
  const call = async (path: string, body?: Record<string, unknown>) => {
    const response = await fetch(`http://127.0.0.1:${server.port}${path}`, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify({ serverSession: server.serverSession, ...body }) } : {}),
    });
    return { status: response.status, json: (await response.json()) as Record<string, unknown> };
  };
  const wakeOf = async (threadId: string, id: string) => ((await call(`/api/inbox/threads/${threadId}`)).json.thread as { messages: { id: string; cloud_wake?: InboxCloudWake }[] }).messages.find((m) => m.id === id)?.cloud_wake ?? null;
  return { server, call, wakeOf };
}

const until = async (check: () => boolean | Promise<boolean>, ms = 5_000) => {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(20);
  }
};

describe("a paired GitHub Copilot", () => {
  test("pairs on a pull request only; a reply it has not read yet posts no second comment; once read, the next reply does", async () => {
    const gh = fakeGh();
    const w = await world();
    for (const url of ["https://github.com/acme/widgets/issues/42", "https://evil.example/acme/widgets/pull/42", "http://127.0.0.1:1/pull/1"]) {
      expect((await w.call("/api/inbox/cloud-agents", { name: "PR fixer", preset: "copilot", url })).json).toMatchObject({ code: "validation_error", field: "url" });
    }
    const paired = await w.call("/api/inbox/cloud-agents", { name: "PR fixer", preset: "copilot", url: `${PULL}/` });
    expect(paired.status).toBe(200);
    const agent = paired.json.agent as InboxCloudAgentView;
    expect(agent.wake).toBe(true);

    const check = await w.call(`/api/inbox/cloud-agents/${agent.session}/test`, {});
    expect((check.json.test as { started: boolean; words: string }).words).toBe("gh can wake it on that pull request. Nothing was posted.");
    expect(gh.posted).toHaveLength(0);

    const sent = (await w.call("/api/inbox/messages", { to: { session: agent.session }, body: "Fix the flaky login test.", idempotency_key: "c1" })).json as { thread_id: string; message: { id: string } };
    await until(async () => (await w.wakeOf(sent.thread_id, sent.message.id))?.state === "started");
    expect(gh.posted).toEqual([expect.stringMatching(/^@copilot You have a reply in the Plannotator Inbox\. Read it there and continue\. <!-- plannotator-[0-9a-f]{16} -->$/)]);
    expect(gh.calls.find((args) => args[0] === "pr")?.[2]).toBe(PULL);

    const second = ((await w.call(`/api/inbox/messages/${sent.message.id}/reply`, { words: "Also check signup.", idempotency_key: "r1" })).json.reply as { id: string }).id;
    await until(async () => (await w.wakeOf(sent.thread_id, second))?.state === "started");
    await Bun.sleep(200);
    expect(gh.posted).toHaveLength(1);

    for (const id of [sent.message.id, second]) {
      const message = w.server.store.message(id)!;
      w.server.store.recordDelivery(w.server.store.deliveryIdOf(message, agent.session), { host: "cloud-copilot", session: agent.session });
    }
    const third = ((await w.call(`/api/inbox/messages/${sent.message.id}/reply`, { words: "And the logout page.", idempotency_key: "r2" })).json.reply as { id: string }).id;
    await until(async () => (await w.wakeOf(sent.thread_id, third))?.state === "started");
    expect(gh.posted).toHaveLength(2);
    expect(gh.posted.join("\n")).not.toContain("logout");
  });
});
