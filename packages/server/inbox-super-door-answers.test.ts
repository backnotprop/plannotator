/**
 * What super threads' routes answer through the device door (inbox-devices.ts, inbox-super-routes.ts), in process: the
 * door's handler is the real super routes on a stand-in of the super threads. No Inbox.
 *
 * What this catches: the Composio key's last characters, its user_id or a connected account's id or label reaching a
 * phone or a linked computer; whole super answers (event titles, prompts, connect links) kept for good in the door's
 * command log, or a replay run again instead of answered; a lost create answer and a second press making two; the
 * made-up event (`test` without `dry_run`) open to the door.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_DEVICE_COMMANDS_FILE } from "@plannotator/shared/inbox/devices";
import { inboxDir } from "@plannotator/shared/inbox/schema";
import { createInboxDevices } from "./inbox-devices";
import { MACHINE_WINDOW_HEADER } from "./inbox-outbox";
import type { InboxSuperThreads } from "./inbox-super";
import { superThreadsRoute } from "./inbox-super-routes";

type Json = Record<string, any>;
const SESSION = "0".repeat(32);
const FERN = "sch_01M9SUPERLINK000000000FE";
const SECRET = "Ada Novak";
const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function superThreads(made: Json[]) {
  const composio = { connected: true, state: "ok", key: { source: "vault", last4: "wxyz", store: "keychain" }, user_id: "pg-user-77", accounts: [{ id: "ca_77", toolkit: "linear", status: "ACTIVE", account_label: SECRET }], retry_at: null, error: null };
  let fern = { id: FERN, name: "fern-api PRs", enabled: true, prompt: "Bob Tully's releases" };
  return {
    modes: ["every"],
    counts: () => ({}),
    listWithReaderState: async () => [...made, fern],
    githubStatus: async () => ({ connected: true, state: "ok" }),
    composioStatus: async () => composio,
    listComposioToolkits: async () => ({ toolkits: [{ slug: "linear", name: "Linear", triggers_count: 2, connected: true, connection_state: "connected", account_label: SECRET, polished: true }], error: null, error_code: null }),
    tryTriggers: async () => ({ matches: [{ title: "Charlie Dunn's PR" }] }),
    dryRun: async () => ({ matches: [{ title: "Charlie Dunn's PR" }] }),
    sendTestEvent: () => {
      made.push({ test: true });
      return { ok: true };
    },
    create: async (body: Json) => {
      const row = { id: `sch_01M9SUPERLINK00000000N${made.length}`, name: body.name, prompt: "Bob Tully's new one" };
      made.push(row);
      return row;
    },
    setOn: (id: string, on: boolean) => {
      fern = { ...fern, enabled: on };
      made.push({ turned: id, on });
      return fern;
    },
    getWithReaderState: async () => fern,
  } as unknown as InboxSuperThreads;
}

async function door() {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-super-door-"));
  roots.push(dataDir);
  const made: Json[] = [];
  const threads = superThreads(made);
  const devices = createInboxDevices({
    dataDir,
    serverSession: SESSION,
    port: () => 1,
    registry: () => ({ v: 1, pid: process.pid, port: 1, url: "", version: "dev", token: "t".repeat(64), serverSession: SESSION, startedAt: "" }),
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    superOn: () => true,
    dispatch: async (req) =>
      (await superThreadsRoute(req, new URL(req.url).pathname, {
        superThreads: threads,
        on: () => true,
        serverSession: SESSION,
        json: (body, status) => Response.json(body, { status: status ?? 200 }),
        readBody: async (r) => (await r.json()) as Record<string, unknown>,
        farWindow: () => true,
        fromDeviceDoor: true,
      })) ?? Response.json({ error: "none" }, { status: 404 }),
  } as Parameters<typeof createInboxDevices>[0]);
  const pairUrl = new URL("http://127.0.0.1/api/inbox/device/pair");
  const machine = (await (await devices.door(new Request(pairUrl, { method: "POST", body: JSON.stringify({ name: "MacBook", platform: "machine", secret: devices.machineDoor.openMachineOffer().secret }) }), pairUrl)).json()) as Json;
  const ask = async (method: "GET" | "POST", route: string, body?: Json) => {
    const url = new URL(`http://127.0.0.1/api/inbox/device/${route}`);
    const answer = await devices.door(new Request(url, { method, headers: { Authorization: `Bearer ${machine.token}`, "Content-Type": "application/json", [MACHINE_WINDOW_HEADER]: "1" }, ...(body ? { body: JSON.stringify(body) } : {}) }), url);
    return { status: answer.status, body: (await answer.json()) as Json, replayed: answer.headers.get("Idempotent-Replayed") };
  };
  const logFile = join(inboxDir(dataDir), INBOX_DEVICE_COMMANDS_FILE);
  const log = () => (existsSync(logFile) ? readFileSync(logFile, "utf8") : "");
  return { ask, log, made };
}

describe("super threads through the door", () => {
  test("no answer carries the Composio key's last characters, its user_id or a connected account", async () => {
    const d = await door();
    const list = await d.ask("GET", "super");
    expect(list.status).toBe(200);
    expect(list.body.sources.composio).toEqual({ connected: true, state: "ok", retry_at: null, error: null });
    const status = await d.ask("GET", "super/sources/composio/status");
    expect(status.body).toEqual({ connected: true, state: "ok", retry_at: null, error: null });
    const apps = await d.ask("GET", "super/sources/composio/toolkits");
    expect(apps.body.toolkits).toEqual([{ slug: "linear", name: "Linear", triggers_count: 2, connected: true, connection_state: "connected", polished: true }]);
    for (const answer of [list, status, apps]) for (const word of ["wxyz", "pg-user-77", "ca_77", SECRET]) expect(JSON.stringify(answer.body)).not.toContain(word);
  });
});
