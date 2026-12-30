/**
 * The rolling lines of an Antigravity conversation the Inbox did not start (inbox-antigravity-steps.ts), fed by its
 * hooks, on two real Inboxes linked both ways: a window on the conversation's own computer and one on the other.
 *
 * What regresses:
 *  - its file (the hooks' "wanted") there while no window shows its thread, or still there once the window closed;
 *  - its hooks' steps not reaching a window, here or on the linked computer, or its Stop not ending the line;
 *  - an agy CLI conversation the Inbox cannot reach (no hand-over) never showing a line.
 *
 * Starts Inboxes: CI runs it.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_ANTIGRAVITY_STEPS_ROUTE } from "@plannotator/core/inbox-types";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { startInboxServer, type InboxServer } from "./inbox";
import { waitFor } from "../../tests/helpers/inbox-world";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

type Json = Record<string, any>;
const tailscale: TailscaleRunner = (args) => ({ status: 0, stdout: args[1] === "status" ? "{}" : "", stderr: "" });

interface Machine {
  name: string;
  folder: string;
  data: string;
  server: InboxServer;
  id: string;
  conv: string;
  thread: string;
}

const at = (m: Machine) => `http://127.0.0.1:${m.server.port}`;
const getJson = async (m: Machine, path: string): Promise<Json> => (await (await fetch(`${at(m)}${path}`)).json()) as Json;
const post = (m: Machine, path: string, body: object, headers: Record<string, string> = {}) =>
  fetch(`${at(m)}${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });

/** One hook's run as `plannotator inbox antigravity-hook` sends it; `pid`: the agy above it (this process stands in). */
const hook = async (m: Machine, fact: object) => {
  const answer = await post(m, INBOX_ANTIGRAVITY_STEPS_ROUTE, { conversation: m.conv, ...fact }, { Authorization: `Bearer ${m.server.token}` });
  expect(answer.status).toBe(200);
};
const tool = (id: string, file: string) => ({ id, name: "view_file", input: { AbsolutePath: `/w/${file}` } });

/** A thread its conversation starts, as Antigravity's MCP client calls (`_meta` names the conversation). */
async function newThread(m: Machine, subject: string): Promise<string> {
  const _meta = { "antigravity.google/conversation_id": m.conv, "antigravity.google/root_conversation_id": m.conv };
  const answer = await post(m, "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "send_message", _meta, arguments: { project_path: m.folder, subject, body: "Starting.", agent_session: m.conv, agent_host: "antigravity" } } }, { Accept: "application/json, text/event-stream" });
  const text = await answer.text();
  return /"thread_id\\?"\s*:\s*\\?"(msg_[0-9A-Z]+)/.exec(text)![1]!;
}

let windows = 0;
function openWindow(here: Machine, there: Machine) {
  const id = `window-${++windows}-0001`;
  const stop = new AbortController();
  const frames: Json[] = [];
  const streaming = (async () => {
    const response = await fetch(`${at(here)}/api/inbox/events?machines=1&window=${id}`, { signal: stop.signal });
    void (async () => {
      const decoder = new TextDecoder();
      let buffer = "";
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        const blocks = (buffer += decoder.decode(chunk, { stream: true })).split("\n\n");
        buffer = blocks.pop()!;
        for (const block of blocks) if (/^event: run-steps$/m.test(block)) frames.push(JSON.parse(/^data: (.+)$/m.exec(block)![1]!) as Json);
      }
    })().catch(() => {});
  })();
  const own = here === there;
  let stamp = Date.now();
  return {
    frames,
    async show(...threads: string[]) {
      await streaming;
      const answer = await post(here, "/api/inbox/machines/steps-watch", { window: id, at: ++stamp, watch: threads.map((thread) => ({ machine: own ? null : there.id, launch_id: thread })) });
      expect(answer.status).toBe(200);
    },
    async turn(thread: string): Promise<Json | null> {
      return (await getJson(here, `/api/inbox/${own ? "" : `m/${there.id}/`}launch/${thread}/steps`)).steps as Json | null;
    },
    close: () => stop.abort(),
  };
}

const undo: (() => unknown)[] = [];
let studio: Machine;
let laptop: Machine;
const all = () => [[studio, studio], [laptop, laptop], [studio, laptop], [laptop, studio]] as const;
const wantedFile = (m: Machine) => join(m.data, "inbox", "antigravity", "steps", m.conv);

beforeAll(async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-agy-steps-")));
  undo.push(() => rmSync(root, { recursive: true, force: true }));
  for (const [key, value] of [["PLANNOTATOR_TEST_SANDBOX", "1"], ["PLANNOTATOR_DATA_DIR", root]] as const) {
    const before = process.env[key];
    process.env[key] = value;
    undo.push(() => (before === undefined ? delete process.env[key] : (process.env[key] = before)));
  }
  const machines: Machine[] = [];
  for (const [name, conv] of [["Studio", "5a0c1d2e-3f40-4a5b-8c6d-7e8f9a0b1c2d"], ["Laptop", "6b1d2e3f-4051-4b6c-9d7e-8f9a0b1c2d3e"]] as const) {
    const folder = join(root, name, "harbor");
    mkdirSync(folder, { recursive: true });
    const data = join(root, name, "data");
    // No agy here: the conversation cannot be reached, as an agy CLI one that never handed over.
    const server = await startInboxServer({ dataDir: data, binaryPath: null, phones: false, windowGraceMs: 200, tailscale, antigravityWake: { appClients: [] } });
    undo.push(() => server.stop());
    const m: Machine = { name, folder, data, server, id: "", conv, thread: "" };
    m.id = (await getJson(m, "/api/inbox/health")).inbox_id as string;
    m.thread = await newThread(m, "Harbor berths");
    machines.push(m);
  }
  [studio, laptop] = machines as [Machine, Machine];
  const offered = (await (await post(laptop, "/api/inbox/machines/offer", {})).json()) as Json;
  expect((await post(studio, "/api/inbox/machines/link", { link: offered.link, address: at(laptop), back: at(studio) })).status).toBe(201);
  for (const [here, there] of [[studio, laptop], [laptop, studio]] as const) {
    await waitFor(`${here.name} has read ${there.name}'s list with the mark`, async () => {
      const view = ((await getJson(here, "/api/inbox/machines")).machines as Json[]).find((x) => x.id === there.id);
      return view?.state === "online" && (view.marks as string[]).includes("run-steps");
    });
  }
}, 120_000);

afterAll(async () => {
  for (const one of undo.splice(0).reverse()) await one();
});

test("its hooks' steps reach a window here and on the linked computer only while it shows the thread, and Stop ends the line", async () => {
  for (const [here, there] of all()) {
    // Nobody looks: no file, and a hook's word is dropped.
    expect(existsSync(wantedFile(there))).toBe(false);
    await hook(there, { event: "PreInvocation", pid: process.pid });
    const window = openWindow(here, there);
    await window.show(there.thread);
    await waitFor(`${there.name}'s hooks are asked for`, async () => existsSync(wantedFile(there)));
    expect(await window.turn(there.thread)).toBeNull();

    await hook(there, { event: "PreInvocation", pid: process.pid });
    await hook(there, { event: "PreToolUse", tool: tool("c1", "berths.ts") });
    await waitFor(`${there.name}'s step in ${here.name}'s window`, async () => window.frames.some((f) => f.steps.some((s: Json) => s.label === "Read berths.ts")));
    expect(window.frames.every((f) => f.launch_id === there.thread && f.machine === (here === there ? undefined : there.id))).toBe(true);
    await hook(there, { event: "PostToolUse", tool: tool("c1", "berths.ts") });
    await hook(there, { event: "Stop", idle: false });
    expect((await window.turn(there.thread))?.ended_at).toBeUndefined();
    await hook(there, { event: "Stop", idle: true });
    await waitFor("its line ends", async () => (await window.turn(there.thread))?.ended_at !== undefined);

    window.close();
    await waitFor(`${there.name}'s file goes with the window`, async () => !existsSync(wantedFile(there)));
  }
}, 120_000);
