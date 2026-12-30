/**
 * Questions by command on two real Inboxes linked both ways. Starts two Inboxes: CI (or the offload machine) runs it.
 *
 * What this catches: a linked computer's waiting question left out of `questions list`; an agent's ask, withdraw or done
 * landing on the wrong computer, or working one way only; an agent changing another agent's question there; a write for
 * a computer that is asleep lost, or sent twice when the agent runs it again; and any of it (or an answer) open to a
 * paired cloud agent.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_AGENT_ROUTE } from "@plannotator/shared/inbox/agent-pairing";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { waitFor } from "../../../../tests/helpers/inbox-world";
import { startInboxServer } from "../../../../packages/server/inbox";
import { inboxAgentRouteAction } from "../../../../packages/server/inbox-agent-routes";
import { localRouteFetch } from "../inbox-route-fetch";
import { runInboxCommand } from "./run";
import { inboxToolCall } from "./tool";
import { realProcessTimeout } from "../../../../tests/helpers/real-process-timeout";
realProcessTimeout();

type Json = Record<string, any>;

const ME = { host: "codex", session: "ses-cli", name: "Codex" };
const OTHER = { kind: "agent" as const, host: "claude-code", session: "ses-other", name: "Claude Code" };

function scriptedTailscale(): TailscaleRunner {
  return (args) => ({ status: 0, stdout: args[1] === "status" ? "{}" : "", stderr: "" });
}

/** A thread in its own project with one question another agent asked there. */
function asked(store: InboxStore, label: string): { thread: string; question: string } {
  const made = store.ensureProject({ name: label, root: `/work/${label}` });
  const sent = store.sendMessage({ project_id: made.id, author: OTHER, thread: label, subject: label, body: ":::question\nShip it?\n- [ ] Yes\n- [ ] No\n:::" }).message;
  return { thread: sent.thread_id, question: `${sent.id}/${store.questionsOf(sent.id)[0]!.key}` };
}

describe("questions by command, on two linked computers", () => {
  const dirs: string[] = [];
  const sandboxWas = process.env.PLANNOTATOR_TEST_SANDBOX;
  beforeAll(() => {
    process.env.PLANNOTATOR_TEST_SANDBOX = "1";
  });
  afterAll(() => {
    if (sandboxWas === undefined) delete process.env.PLANNOTATOR_TEST_SANDBOX;
    else process.env.PLANNOTATOR_TEST_SANDBOX = sandboxWas;
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });
  const scratch = (prefix: string) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
    dirs.push(dir);
    return dir;
  };
  const start = (dataDir: string) => startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale: scriptedTailscale() });
  const at = (port: number) => `http://127.0.0.1:${port}`;
  const get = async (port: number, path: string) => (await (await fetch(`${at(port)}${path}`)).json()) as Json;

  /** The command as this agent's shell runs it against the Inbox on `port`: exit code, JSON answer and stderr. */
  const command = async (port: number, noun: string, argv: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const cwd = scratch("plannotator-cli-q-cwd-");
    const code = await runInboxCommand(noun, argv, {
      json: true,
      self: "plannotator",
      route: async () => localRouteFetch(port, 30_000),
      caller: () => ({ ok: true, by: ME }),
      tool: (action, args, by) => inboxToolCall(port, 30_000, { cwd, env: {} }, action, args, by),
      out: (text) => void out.push(text),
      err: (text) => void err.push(text),
      tidyWaitMs: 0,
    });
    return { code, json: out.length ? (JSON.parse(out.join("")) as Json) : null, stderr: err.join("") };
  };
  const ok = async (port: number, noun: string, argv: string[]) => {
    const r = await command(port, noun, argv);
    if (r.code !== 0) throw new Error(`${noun} ${argv.join(" ")}: exit ${r.code}: ${r.stderr}`);
    return r.json!;
  };
  const mine = (store: InboxStore, thread: string) => (store.thread(thread)?.messages ?? []).filter((m) => m.author.kind === "agent" && m.author.session === ME.session);

  test("from either computer on the other's thread: list, ask, withdraw, done; never another agent's; once when asleep", async () => {
    const dataA = scratch("plannotator-cli-q-a-");
    const dataB = scratch("plannotator-cli-q-b-");
    const a = await start(dataA);
    let b = await start(dataB);
    try {
      const offered = (await (await fetch(`${at(b.port)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
      expect((await fetch(`${at(a.port)}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: at(b.port), back: at(a.port) }) })).status).toBe(201);
      const bId = (JSON.parse(readFileSync(join(dataA, "inbox", "machines.json"), "utf8")) as Json).links[0].id as string;
      const onA = asked(a.store, "a-ship");
      const onB = asked(b.store, "b-ship");
      const listed = async (port: number) => ((await ok(port, "questions", ["list", "--all"])).questions as Json[]).map((q) => q.id as string);
      await waitFor("B's question on A", async () => (await listed(a.port)).includes(onB.question), 30_000);
      await waitFor("A's question on B", async () => (await listed(b.port)).includes(onA.question), 30_000);

      for (const [here, far, ids] of [[a, b, onB], [b, a, onA]] as const) {
        // Another agent's question there: read whole, and never withdrawn or replaced from here.
        expect((await ok(here.port, "questions", ["show", ids.question])).question).toMatchObject({ prompt: "Ship it?", state: "open", asked_by: { session: OTHER.session } });
        const theirs = await command(here.port, "questions", ["withdraw", ids.question, "Not needed"]);
        expect([theirs.code, theirs.json]).toEqual([1, null]);
        expect(JSON.parse(theirs.stderr).error.code).toBe("not_yours");
        // No verb answers it, under any name: nothing is written there.
        expect((await command(here.port, "questions", ["answer", ids.question, "Yes"])).code).toBe(2);

        // This agent's own question and action item land there, as this agent's; it withdraws one and marks the other seen done.
        await ok(here.port, "questions", ["ask", ids.thread, "Which region?", "us-east", "eu-west", "--recommend", "eu-west", "--key", `ask-${far.port}`]);
        await ok(here.port, "questions", ["ask", ids.thread, "--body", ":::action\nApprove the deploy\n\nThe release waits on it.\n:::", "--key", `act-${far.port}`]);
        await waitFor("both there", () => mine(far.store, ids.thread).length === 2, 30_000);
        const [question, action] = mine(far.store, ids.thread).map((m) => `${m.id}/${far.store.questionsOf(m.id)[0]!.key}`);
        await ok(here.port, "questions", ["withdraw", question!, "Picked a region from the bill.", "--thread", ids.thread]);
        await ok(here.port, "questions", ["done", action!, "Saw the deploy go Ready.", "--thread", ids.thread]);
        await waitFor("withdrawn and done there", () => {
          const [q] = far.store.questionsOf(question!.split("/")[0]!);
          const [act] = far.store.questionsOf(action!.split("/")[0]!);
          return q?.state === "superseded" && act?.state !== "open";
        }, 30_000);
        // The other agent's question is as it was.
        expect(far.store.questionsOf(ids.question.split("/")[0]!)[0]!.state).toBe("open");
      }

      // B asleep: A's ask waits, run twice with one key; B wakes and has it once.
      const bPort = b.port;
      b.stop();
      await waitFor("B offline on A", async () => ((await get(a.port, "/api/inbox/machines")).machines as Json[]).find((m) => m.id === bId)?.state === "offline", 30_000);
      const before = mine(b.store, onB.thread).length;
      for (let i = 0; i < 2; i++) {
        const held = await ok(a.port, "questions", ["ask", onB.thread, "Asked while you slept?", "Yes", "No", "--key", "asleep-1"]);
        expect(held.waiting_for).toBeTruthy();
        expect(held.ok).toBeUndefined();
      }
      b = await start(dataB);
      expect(b.port).toBe(bPort);
      await waitFor("the held ask there", () => mine(b.store, onB.thread).length === before + 1, 60_000);
      await Bun.sleep(1_500);
      expect(mine(b.store, onB.thread).length).toBe(before + 1);

      // A paired cloud agent reaches none of it: the door carries no question, plan or answer route.
      const handle = async () => new Response("{}");
      const message = onA.question.split("/")[0]!;
      for (const [method, path] of [["GET", "/api/inbox/decisions?machines=1"], ["POST", `/api/inbox/messages/${message}/picks`], ["POST", `/api/inbox/messages/${message}/reply`], ["POST", `/api/inbox/m/${bId}/messages/${message}/picks`]] as const) {
        await expect(inboxAgentRouteAction(handle, { host: "cloud", session: "ses_cloud" }, INBOX_AGENT_ROUTE, { method, path, ...(method === "POST" ? { body: {} } : {}) })).rejects.toThrow();
      }
    } finally {
      a.stop();
      b.stop();
    }
  }, 300_000);
});
