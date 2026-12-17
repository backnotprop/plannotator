/**
 * `GET /api/inbox/count`: the number waiting on the person alone, for an app that shows only that (a status bar, a
 * dock badge) and would otherwise read the whole list to count it. It counts as the phone's badge does: listed
 * threads waiting on the person, not snoozed, not archived. `?machines=1` adds every linked machine's, as the merged
 * list does. Two real Inboxes linked both ways, on loopback.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { startInboxServer, type InboxServer } from "./inbox";
import { scriptedTailscale } from "../../tests/helpers/scripted-tailscale";
import { waitFor } from "../../tests/helpers/inbox-world";

const agent: InboxAuthor = { kind: "agent", host: "claude-code", session: "ses_count", name: null };
const question = (prompt: string) => [":::question", prompt, "", "- [ ] Yes", "- [ ] No", ":::"].join("\n");
const dirs: string[] = [];
const servers: InboxServer[] = [];
const sandboxWas = process.env.PLANNOTATOR_TEST_SANDBOX;

beforeAll(() => {
  process.env.PLANNOTATOR_TEST_SANDBOX ??= "1";
});
afterAll(() => {
  for (const server of servers) server.stop();
  if (sandboxWas === undefined) delete process.env.PLANNOTATOR_TEST_SANDBOX;
  else process.env.PLANNOTATOR_TEST_SANDBOX = sandboxWas;
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const at = (server: InboxServer) => `http://127.0.0.1:${server.port}`;

async function start(prefix: string): Promise<InboxServer> {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  const server = await startInboxServer({ dataDir: dir, binaryPath: null, phones: false, tailscale: scriptedTailscale() });
  servers.push(server);
  return server;
}

const count = async (server: InboxServer, query = "") => {
  const answer = await fetch(`${at(server)}/api/inbox/count${query}`);
  return { status: answer.status, body: await answer.json() };
};

test("the count is the phone badge's number, this Inbox's alone or with every linked machine's, from either side", async () => {
  const a = await start("plannotator-count-a-");
  const b = await start("plannotator-count-b-");
  const ask = (server: InboxServer, label: string, body = question(`${label}?`)) => {
    const project = server.store.ensureProject({ name: label, root: `/work/${label}` });
    return server.store.sendMessage({ project_id: project.id, author: agent, subject: label, body }).message.thread_id;
  };
  // A: one question waiting; one snoozed and one archived, which wait on no one now; and one the person has read.
  const waitsOnA = ask(a, "a-waits");
  a.store.setSnooze(ask(a, "a-snoozed"), new Date(Date.now() + 3_600_000).toISOString());
  a.store.resolveThread(ask(a, "a-archived"), true, "person");
  a.store.markSeen(ask(a, "a-read", "Done, nothing to answer."));
  expect(await count(a)).toEqual({ status: 200, body: { waiting: 1 } });
  // Ship it, placed as the list places it: an unread update while it ships waits on no one (Quiet); stuck, it waits.
  const ship = (id: string, stuck: boolean) => a.store.setShipIt(id, { at: new Date().toISOString(), agent: { host: "claude-code", session: "ses_count" }, instruction_id: id, stuck: stuck ? { at: new Date().toISOString(), text: "Needs the deploy key." } : null });
  ship(ask(a, "a-shipping", "Pushed the branch."), false);
  expect((await count(a)).body).toEqual({ waiting: 1 });
  const stuck = ask(a, "a-stuck", "Pushed the branch.");
  a.store.markSeen(stuck);
  ship(stuck, true);
  expect((await count(a)).body).toEqual({ waiting: 2 });
  // B: two questions waiting.
  ask(b, "b-waits");
  const lastOnB = ask(b, "b-waits-too");
  expect(await count(b)).toEqual({ status: 200, body: { waiting: 2 } });

  const offered = (await (await fetch(`${at(b)}/api/inbox/machines/offer`, { method: "POST", body: "{}" })).json()) as { link: string };
  expect((await fetch(`${at(a)}/api/inbox/machines/link`, { method: "POST", body: JSON.stringify({ link: offered.link, address: at(b), back: at(a) }) })).status).toBe(201);
  const listed = async (server: InboxServer, id: string) => JSON.stringify(await (await fetch(`${at(server)}/api/inbox/threads?machines=1`)).json()).includes(id);
  await waitFor("B's threads in A's merged list", () => listed(a, lastOnB), 15_000);
  await waitFor("A's threads in B's merged list", () => listed(b, waitsOnA), 15_000);

  expect(await count(a, "?machines=1")).toEqual({ status: 200, body: { waiting: 4 } });
  expect(await count(b, "?machines=1")).toEqual({ status: 200, body: { waiting: 4 } });
  // Without `machines=1`, each Inbox's own, as the list.
  expect((await count(a)).body).toEqual({ waiting: 2 });
}, 60_000);
