/**
 * The sessions read (`GET /api/inbox/sessions`) says whether a session is slow or stuck: since when its turn runs
 * (`busy_since`), its last output as the launch running it saw (`last_output_at`, absent when no launch here can tell),
 * its last Inbox tool call (`last_tool_at`) and the person's messages it has not taken (`queued`). What this catches:
 * a field missing or stale, a turn start kept after the turn ended, or an output time made up for a session no launch
 * runs.
 *
 * The live sessions and the compose route in process, with a stand-in for the launch engine; no Inbox is started.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxComposeSession } from "@plannotator/core/inbox-types";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createInboxCompose } from "./inbox-compose";
import { createInboxLiveSessions } from "./inbox-sessions";

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const T0 = Date.parse("2026-12-14T09:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();

test("busy_since, last_output_at, last_tool_at and queued follow the session's turn, its launch's output, its tool calls and the person's waiting messages", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-compose-liveness-")));
  scratch.push(root);
  const store = InboxStore.open(join(root, "data"));
  const project = store.ensureProject({ name: "harbor", root: join(root, "harbor") });
  let clock = T0;
  const live = createInboxLiveSessions({ store, serverSession: "srv", resolveRoot: async () => project.root, now: () => clock });
  const poll = async (session: string, busy: boolean) => (await live.pollStarted(session, "claude-code", { project_path: project.root, busy }))();
  // A launch here runs ses_launched; it has nothing on ses_polled.
  const launched = { busySince: T0 + 60_000 as number | null, lastOutputAt: T0 + 90_000 as number | null };
  const compose = createInboxCompose({
    store,
    serverSession: "srv",
    live,
    resolveProject: async () => project,
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
    launch: { enabled: () => true, composeBlock: async () => null, sessionLiveness: (session: string) => (session === "ses_launched" ? launched : null) } as never,
  });
  const read = async (): Promise<Record<string, InboxComposeSession>> => {
    const url = new URL("http://127.0.0.1:4000/api/inbox/sessions");
    const body = (await (await compose.route(new Request(url, { headers: { host: "127.0.0.1:4000" } }), url, true, null))!.json()) as { projects: { sessions: InboxComposeSession[] }[] };
    return Object.fromEntries(body.projects.flatMap((group) => group.sessions).map((s) => [s.session, s]));
  };

  await poll("ses_polled", false);
  await poll("ses_launched", true);
  let seen = await read();
  // Not busy, no tool call, nothing waiting; no launch can tell its output, so the field is absent.
  expect(seen.ses_polled).toMatchObject({ busy_since: null, last_tool_at: null });
  expect(seen.ses_polled!.last_output_at).toBeUndefined();
  expect(seen.ses_polled!.queued).toBeUndefined();
  expect(seen.ses_launched).toMatchObject({ busy_since: iso(T0 + 60_000), last_output_at: iso(T0 + 90_000) });

  // Its own poll's turn start, for a session no launch runs; a tool call over MCP; two of the person's messages wait.
  clock = T0 + 120_000;
  await poll("ses_polled", true);
  clock = T0 + 180_000;
  await poll("ses_polled", true);
  await poll("ses_launched", true);
  live.seenOverMcp("ses_polled");
  const first = store.startPersonThread({ project_id: project.id, body: "Check the tests.", to: { host: "claude-code", session: "ses_polled" }, idempotency_key: "send-1" }).message;
  store.sendReply(first.id, { words: "And the readme.", idempotency_key: "reply-1" });
  seen = await read();
  expect(seen.ses_polled).toMatchObject({ busy_since: iso(T0 + 120_000), last_tool_at: iso(T0 + 180_000), queued: { count: 2, oldest_at: first.created_at } });

  // The turn ends: no turn start. The launch's output stays what it last saw.
  await poll("ses_polled", false);
  launched.busySince = null;
  seen = await read();
  expect(seen.ses_polled!.busy_since).toBeNull();
  expect(seen.ses_launched).toMatchObject({ busy_since: null, last_output_at: iso(T0 + 90_000) });
});
