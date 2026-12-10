/**
 * The ghost pane of a thread with two or more agents through the device door (inbox-devices.ts ALLOWLIST,
 * contract `getThreadGhost` / `postThreadGhost`), in process: no Inbox, the window's handler is the ghost route over a
 * store. The failure this guards: a phone, or a linked computer's window, showing the Ghost button (the thread read
 * carries `ghost`) whose pane answers 404 at the door, so it can neither read the agents' words nor write to them.
 */
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createInboxDevices } from "./inbox-devices";
import { ghostRoute } from "./inbox-ghost-route";

type Json = Record<string, any>;
const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});
const temp = (name: string) => {
  const dir = mkdtempSync(join(tmpdir(), name));
  roots.push(dir);
  return dir;
};

const CLAUDE: Extract<InboxAuthor, { kind: "agent" }> = { kind: "agent", host: "claude-code", session: "ses_claude", name: "Claude Code" };
const CODEX: Extract<InboxAuthor, { kind: "agent" }> = { kind: "agent", host: "codex", session: "ses_codex", name: "Codex" };

function world() {
  const store = InboxStore.open(temp("plannotator-ghost-door-store-"), { now: () => new Date() });
  const project = store.ensureProject({ name: "ledger", root: "/work/ledger" });
  const thread = store.sendMessage({ project_id: project.id, author: CLAUDE, body: "Ledger export: the plan.", subject: "Ledger export" }).message.id;
  store.sendMessage({ project_id: project.id, author: CODEX, body: "I take the CSV writer.", reply_to: thread });
  const readBody = async (req: Request) => (await req.json()) as Record<string, unknown>;
  const devices = createInboxDevices({
    dataDir: temp("plannotator-ghost-door-"),
    serverSession: "0".repeat(32),
    port: () => 1,
    registry: () => ({ v: 1, pid: process.pid, port: 1, url: "", version: "dev", token: "t".repeat(64), serverSession: "0".repeat(32), startedAt: "" }),
    readBody,
    dispatch: async (req) => (await ghostRoute(req, new URL(req.url), { store }, readBody, true)) ?? Response.json({ code: "not_found" }, { status: 404 }),
  });
  const pairUrl = new URL("http://127.0.0.1/api/inbox/device/pair");
  const pair = async (body: Json): Promise<Json> => (await devices.door(new Request(pairUrl, { method: "POST", body: JSON.stringify(body) }), pairUrl))!.json();
  const phone = async (): Promise<string> => {
    const made = (await (await devices.windowRoute(new Request("http://127.0.0.1/api/inbox/pairing", { method: "POST", body: "{}" }), new URL("http://127.0.0.1/api/inbox/pairing")))!.json()) as Json;
    return (await pair({ code: made.offer.code, name: "iPhone", platform: "ios" })).token;
  };
  const machine = async (): Promise<string> => (await pair({ name: "MacBook", platform: "machine", secret: devices.machineDoor.openMachineOffer().secret })).token;
  const call = async (token: string, route: string, body?: Json) => {
    const url = new URL(`http://127.0.0.1/api/inbox/device/${route}`);
    const res = (await devices.door(new Request(url, { method: body ? "POST" : "GET", headers: { Authorization: `Bearer ${token}` }, ...(body ? { body: JSON.stringify(body) } : {}) }), url))!;
    return { status: res.status, json: (await res.json()) as Json };
  };
  return { store, thread, phone, machine, call };
}

for (const who of ["phone", "machine"] as const) {
  test(`a ${who === "phone" ? "phone" : "linked computer's window"} reads the ghost pane through the door and writes the person's words to the agents`, async () => {
    const w = world();
    const token = await w[who]();
    const read = await w.call(token, `threads/${w.thread}/ghost`);
    expect(read.status).toBe(200);
    expect(read.json.ghost.members.map((m: Json) => m.name)).toEqual(["Claude Code", "Codex"]);
    const said = await w.call(token, `threads/${w.thread}/ghost`, { idempotency_key: `k-${who}`, say: { text: "Codex, quote every field.", to: "Codex" } });
    expect(said.status).toBe(200);
    expect(said.json.messages.map((m: Json) => m.body)).toContain("Codex, quote every field.");
    expect(w.store.pendingReplies(CODEX.session!, { tags: true }).map((m) => m.body)).toContain("Codex, quote every field.");
  });
}
