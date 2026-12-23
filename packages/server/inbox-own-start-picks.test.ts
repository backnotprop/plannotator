/**
 * An own start's agent (inbox-own-start.ts) belongs to its one thread: New message's To and the @ list never offer it,
 * its end leaves no "Not sent: <name> was removed." on the message it never answered, and a Send refused before its
 * thread is written makes no pairing. On the compose route, the tags list and the cloud wake over a real temp store;
 * no Inbox is started.
 *
 * What regresses: the started agent listed as a live session to pick (pinned like any cloud agent), the root marked
 * `unpaired` when Stop removes it, or `prepare` run before the checks that can still refuse the Send.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import type { InboxCloudAgent, InboxCloudAgents } from "./inbox-cloud-agents";
import { createInboxCloudWake } from "./inbox-cloud-wake";
import { createInboxCompose } from "./inbox-compose";
import { createInboxLiveSessions } from "./inbox-sessions";
import { createInboxTagsRoute } from "./inbox-tags";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const undo of cleanup.splice(0).reverse()) undo();
});

const STARTED = "cloud.0000000000aa";
const PAIRED = "cloud.0000000000bb";

function world() {
  const root = mkdtempSync(join(tmpdir(), "plannotator-own-start-picks-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const store = InboxStore.open(join(root, "data"));
  const harbor = store.ensureProject({ name: "harbor", root: join(root, "harbor") });
  const live = createInboxLiveSessions({ store, serverSession: "srv", resolveRoot: async (path) => path });
  const agent = (session: string, name: string, started: boolean): InboxCloudAgent => ({
    session,
    name,
    preset: "other",
    url: null,
    key: null,
    project_id: harbor.id,
    created_at: "2026-12-09T00:00:00.000Z",
    key_set_at: null,
    key_rejected_at: null,
    ...(started ? { started: { thread_id: "", start: name } } : {}),
  });
  let paired: InboxCloudAgent[] = [agent(STARTED, "boxd", true), agent(PAIRED, "Night bot", false)];
  const agents = {
    list: () => paired,
    agent: (session: string) => paired.find((a) => a.session === session) ?? null,
    homeRoot: () => harbor.root,
    markKeyRejected: () => {},
  } as unknown as InboxCloudAgents;
  const pin = (session: string, at: string | null, name: string, host?: string, unlisted?: boolean) => live.pinCloud(session, at, name, host, unlisted);
  const wake = createInboxCloudWake({ store, agents, pin, threadUrl: (id) => `http://127.0.0.1:1/#thread=${id}`, gapMs: 0, log: () => {} });
  cleanup.push(() => wake.stop());
  const unpair = (session: string) => {
    paired = paired.filter((a) => a.session !== session);
    wake.agentsChanged(paired);
  };
  return { store, harbor, live, unpair };
}

const composeOf = (w: ReturnType<typeof world>, ownStarts?: Parameters<typeof createInboxCompose>[0]["ownStarts"]) =>
  createInboxCompose({
    store: w.store,
    serverSession: "srv",
    live: w.live,
    resolveProject: async () => w.harbor,
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
    launch: { enabled: () => true, composeBlock: async () => ({ agents: [], projects: [], drives: [] }) } as never,
    ownStarts,
  });

test("New message's To, the @ list and the sidebar's Agents never list an own start's agent; a paired cloud agent stays", async () => {
  const w = world();
  const url = new URL("http://127.0.0.1:4000/api/inbox/sessions");
  const res = await composeOf(w).route(new Request(url, { headers: { host: "127.0.0.1:4000" } }), url, true, null);
  const listed = ((await res!.json()) as { projects: { sessions: { session: string }[] }[] }).projects.flatMap((p) => p.sessions.map((s) => s.session));
  expect(listed).toEqual([PAIRED]);
  const thread = w.store.startPersonThread({ project_id: w.harbor.id, body: "Fix the sync.", to: { host: "cloud", session: STARTED }, idempotency_key: "k-tags" }).message;
  const tags = createInboxTagsRoute({ store: w.store, serverSession: "srv", live: w.live, json: (body) => Response.json(body) });
  expect(tags.taggable(thread.thread_id).sessions.map((s) => s.session)).toEqual([PAIRED]);
  // Nor the sidebar's Agents (its thread's run line is where it shows).
  expect(w.live.agentSessions(0).map((s) => s.session)).toEqual([PAIRED]);
});

test("when an own start's pairing ends, the message it never answered says nothing of a removed agent; another cloud agent's still does", () => {
  const w = world();
  const toStarted = w.store.startPersonThread({ project_id: w.harbor.id, body: "Fix the sync.", to: { host: "cloud", session: STARTED }, idempotency_key: "k-own" }).message;
  const toPaired = w.store.startPersonThread({ project_id: w.harbor.id, body: "Nightly run?", to: { host: "cloud", session: PAIRED }, idempotency_key: "k-paired" }).message;
  w.unpair(STARTED);
  w.unpair(PAIRED);
  expect(w.store.cloudWakeOf(w.store.message(toStarted.id)!, STARTED)?.state ?? null).toBeNull();
  expect(w.store.cloudWakeOf(w.store.message(toPaired.id)!, PAIRED)?.state).toBe("unpaired");
});

test("a Send refused by a later check makes no pairing; one that passes makes it once and writes the thread to it", async () => {
  const w = world();
  const prepared: string[] = [];
  const begun: unknown[] = [];
  const entry = { name: "boxd", start: ["/x"], stop: null };
  const ownStarts = {
    composeOwn: () => [],
    target: () => ({ entry, agent: "claude-code" as const, project_id: w.harbor.id }),
    prepare: async () => {
      prepared.push("boxd");
      return { agent: { session: STARTED } as InboxCloudAgent, pairing: "plannotator-pairing-2.fake" };
    },
    abandon: () => {},
    begin: (input: unknown) => void begun.push(input),
  };
  const compose = composeOf(w, ownStarts as never);
  const url = new URL("http://127.0.0.1:4000/api/inbox/messages");
  const post = (extra: Record<string, unknown>, key: string) =>
    compose.route(
      new Request(url, {
        method: "POST",
        headers: { host: "127.0.0.1:4000", "content-type": "application/json" },
        body: JSON.stringify({ to: { launch: { agent: "claude-code", project_id: w.harbor.id, start_in: "own:boxd" } }, body: "Fix the sync.", idempotency_key: key, ...extra }),
      }),
      url,
      true,
      null,
    );
  // Tags while Swarm is off: refused after the entry is checked, before anything is made.
  await expect(post({ tags: [{ host: "claude-code", session: "ses_a" }] }, "00000000-0000-4000-8000-000000000031")).rejects.toThrow("tags: not taken");
  expect(prepared).toEqual([]);
  const sent = await post({}, "00000000-0000-4000-8000-000000000032");
  expect(sent!.status).toBe(200);
  expect(prepared).toEqual(["boxd"]);
  expect(begun).toHaveLength(1);
  const thread = (begun[0] as { thread_id: string }).thread_id;
  expect(w.store.message(thread)!.to).toEqual({ host: "cloud", session: STARTED });
});
