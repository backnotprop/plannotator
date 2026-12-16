/**
 * The rolling lines of a Claude Code session the Inbox did not start (inbox-outside-steps.ts), on two real Inboxes
 * linked both ways, every proof made for a window on the session's own computer and for one on the other.
 *
 * What regresses:
 *  - a session nobody looks at asked for its steps (30 of them would never be quiet), or asked still once the window closed;
 *  - the session not told while its poll is held, so the line comes 20 s after the thread opened;
 *  - the time of a turn that was under way counted from when the window opened;
 *  - a line that works on after the turn ended with no word of its end, or while the session waits in its terminal;
 *  - another thread of the same session saying that it works;
 *  - a Stop offered by a session that cannot end its turn, said again to its next turn, or called done when it failed;
 *  - another computer's, or a page's, word starting it.
 *
 * Starts Inboxes: CI runs it.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { INBOX_BRIDGE_EVENT_PATH, INBOX_BRIDGE_POLL_PATH, INBOX_STEPS_WANTED_FIELD, INBOX_TURN_STOP_FIELD } from "@plannotator/shared/inbox/connection";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { startInboxServer, type InboxServer } from "./inbox";
import { waitFor } from "../../tests/helpers/inbox-world";

type Json = Record<string, any>;

/** No real tailscale ever runs. */
const tailscale: TailscaleRunner = (args) => ({ status: 0, stdout: args[1] === "status" ? "{}" : "", stderr: "" });

interface Machine {
  name: string;
  folder: string;
  server: InboxServer;
  id: string;
  /** The thread its session wrote in first, and the one it wrote in last. */
  older: string;
  thread: string;
}

const at = (m: Machine) => `http://127.0.0.1:${m.server.port}`;
const getJson = async (m: Machine, path: string): Promise<Json> => (await (await fetch(`${at(m)}${path}`)).json()) as Json;
const post = (m: Machine, path: string, body: object, headers: Record<string, string> = {}) =>
  fetch(`${at(m)}${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });

let idleSince = Date.now();
const said = async (m: Machine, path: string, body: object) => {
  const answer = await post(m, path, { session: `sess-${m.name}`, host: "claude-code", ...body }, { Authorization: `Bearer ${m.server.token}` });
  expect(answer.status).toBe(200);
  return (await answer.json()) as Json;
};
/** Its connection's poll. */
const poll = (m: Machine, busy: boolean, waitMs = 0, more: object = {}) =>
  said(m, INBOX_BRIDGE_POLL_PATH, { ...more, waitMs, project_path: m.folder, started_at: 1_796_000_000_000, busy, idle_since: busy ? null : idleSince });
const state = (m: Machine, busy: boolean, more: object = {}) =>
  said(m, INBOX_BRIDGE_EVENT_PATH, { type: "state", busy, idle_since: busy ? null : (idleSince = Date.now()), ...more });
const steps = (m: Machine, ...events: object[]) => said(m, INBOX_BRIDGE_EVENT_PATH, { type: "steps", events });
const read = (file: string, id = file) => ({ kind: "tool", id, name: "Read", input: { file_path: `/w/${file}` } });

/** A window of `here` with its stream, which shows `thread` of `there`. */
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
/** [the window's computer, the session's]: its own, and the other one, both ways. */
const all = () => [[studio, studio], [laptop, laptop], [studio, laptop], [laptop, studio]] as const;

beforeAll(async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-outside-steps-")));
  undo.push(() => rmSync(root, { recursive: true, force: true }));
  for (const [key, value] of [["PLANNOTATOR_TEST_SANDBOX", "1"], ["PLANNOTATOR_DATA_DIR", root]] as const) {
    const before = process.env[key];
    process.env[key] = value;
    undo.push(() => (before === undefined ? delete process.env[key] : (process.env[key] = before)));
  }
  const machines: Machine[] = [];
  for (const name of ["Studio", "Laptop"]) {
    const folder = join(root, name, "ledger");
    mkdirSync(folder, { recursive: true });
    const server = await startInboxServer({ dataDir: join(root, name, "data"), binaryPath: null, phones: false, windowGraceMs: 200, tailscale });
    undo.push(() => server.stop());
    const m: Machine = { name, folder, server, id: "", older: "", thread: "" };
    m.id = (await getJson(m, "/api/inbox/health")).inbox_id as string;
    await poll(m, false);
    const client = new Client({ name: "outside-steps-test", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${at(m)}/mcp`)));
    for (const key of ["older", "thread"] as const) {
      const sent = (await client.callTool({ name: "send_message", arguments: { project_path: folder, subject: key, body: "Starting.", agent_session: `sess-${name}`, agent_host: "claude-code" } })) as { structuredContent: Json };
      m[key] = sent.structuredContent.thread_id as string;
    }
    await client.close();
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

test("its steps are asked for only while a window shows its thread, at once, and the turn under way has its own start", async () => {
  for (const [here, there] of all()) {
    await state(there, true);
    const began = Date.now();
    expect(await poll(there, true)).not.toHaveProperty(INBOX_STEPS_WANTED_FIELD);
    // Sent unasked (an older word still on its way): kept by nobody.
    await steps(there, read("early.ts"));

    const held = poll(there, true, 20_000);
    await Bun.sleep(400);
    const window = openWindow(here, there);
    const opened = Date.now();
    await window.show(there.thread);
    expect((await held)[INBOX_STEPS_WANTED_FIELD]).toBe(true);
    expect(Date.now() - opened).toBeLessThan(3_000);

    await steps(there, read("sync.ts"));
    await waitFor(`${there.name}'s step in ${here.name}'s window`, async () => window.frames.some((f) => f.steps.some((s: Json) => s.label === "Read sync.ts")));
    expect(window.frames.every((f) => f.launch_id === there.thread && f.machine === (here === there ? undefined : there.id))).toBe(true);
    const turn = (await window.turn(there.thread))!;
    expect(turn.turn_at).toBeLessThanOrEqual(began);
    expect(turn.steps.map((s: Json) => s.label)).toEqual(["Read sync.ts"]);

    window.close();
    await waitFor("it is told to stop once no window shows it", async () => !(INBOX_STEPS_WANTED_FIELD in (await poll(there, true))));
    expect(await window.turn(there.thread)).toBeNull();
    await state(there, false);
  }
}, 120_000);

test("a turn ends with its last step's word, or with none when the session says it is idle; the next one starts by itself", async () => {
  for (const [here, there] of all()) {
    const window = openWindow(here, there);
    await window.show(there.thread);
    await waitFor("asked", async () => (await poll(there, false))[INBOX_STEPS_WANTED_FIELD] === true);
    const ended = async () => (await window.turn(there.thread))?.ended_at !== undefined;

    // Its steps say the turn before its `busy` does: the idle from before must not end it, nor the old busy open it again.
    await steps(there, { kind: "turn_start" }, read("a.ts"));
    await poll(there, false);
    expect(await ended()).toBe(false);
    await state(there, true);
    await steps(there, { kind: "tool_end", id: "a.ts" }, { kind: "turn_end" });
    await poll(there, true);
    await Bun.sleep(1_200);
    expect(await ended()).toBe(true);
    await state(there, false);

    await Bun.sleep(5);
    await state(there, true);
    await waitFor("the next turn", async () => !(await ended()));
    // Esc in its terminal: no end is sent, the session is idle.
    await Bun.sleep(5);
    await state(there, false);
    await waitFor("its end", ended);
    window.close();
  }
}, 120_000);

test("while it waits on the person in its terminal the line is told what for", async () => {
  for (const [here, there] of all()) {
    const window = openWindow(here, there);
    await window.show(there.thread);
    await waitFor("asked", async () => (await poll(there, false))[INBOX_STEPS_WANTED_FIELD] === true);
    await state(there, true);
    await waitFor("at work", async () => (await window.turn(there.thread))?.ended_at === undefined);
    await state(there, true, { blocked: { kind: "permission" } });
    await waitFor("waiting", async () => (await window.turn(there.thread))?.waiting === "permission");
    await state(there, true);
    await waitFor("at work again", async () => (await window.turn(there.thread))?.waiting === undefined);
    await state(there, false);
    window.close();
  }
}, 120_000);

test("Stop: only where the session can end its turn, told at once, once, and never to its next turn", async () => {
  for (const [here, there] of all()) {
    const window = openWindow(here, there);
    const can = { [INBOX_TURN_STOP_FIELD]: true };
    const { serverSession } = await getJson(here, "/api/inbox/health");
    const press = () => post(here, `/api/inbox/${here === there ? "" : `m/${there.id}/`}launch/${there.thread}/stop`, { serverSession }, { Origin: at(here) });
    await state(there, true);
    await window.show(there.thread);
    await waitFor("at work", async () => (await poll(there, true))[INBOX_STEPS_WANTED_FIELD] === true && (await window.turn(there.thread))?.ended_at === undefined);
    // An older plugin: no Stop, and a press says so.
    expect((await window.turn(there.thread))?.stops).toBeUndefined();
    expect((await press()).status).toBe(409);

    await poll(there, true, 0, can);
    await waitFor("Stop offered", async () => (await window.turn(there.thread))?.stops === true);
    const held = poll(there, true, 15_000, can);
    await new Promise((next) => setTimeout(next, 100));
    const pressed = press();
    const n = (await held)[INBOX_TURN_STOP_FIELD];
    expect(typeof n).toBe("number");
    await said(there, INBOX_BRIDGE_EVENT_PATH, { type: "turn_stop", n, ok: true });
    expect((await pressed).status).toBe(200);
    expect((await poll(there, true, 0, can))[INBOX_TURN_STOP_FIELD]).toBeUndefined();

    // It could not: the person is told.
    const refused = press();
    let again: unknown;
    await waitFor("told again", async () => typeof (again = (await poll(there, true, 0, can))[INBOX_TURN_STOP_FIELD]) === "number");
    expect(again).not.toBe(n);
    await said(there, INBOX_BRIDGE_EVENT_PATH, { type: "turn_stop", n: again, ok: false });
    expect((await refused).status).toBe(409);

    // The turn ends by itself before the session heard of the Stop: its next turn is not told.
    const late = press();
    await waitFor("ordered", async () => typeof (await poll(there, true, 0, can))[INBOX_TURN_STOP_FIELD] === "number");
    await state(there, false);
    expect((await late).status).toBe(200);
    await state(there, true);
    expect((await poll(there, true, 0, can))[INBOX_TURN_STOP_FIELD]).toBeUndefined();
    await poll(there, true);
    await state(there, false);
    window.close();
  }
}, 120_000);

test("another thread of the session does not say it works, and a page or an agent cannot ask for it", async () => {
  for (const [here, there] of all()) {
    const window = openWindow(here, there);
    await window.show(there.older);
    await state(there, true);
    await poll(there, true);
    await steps(there, read("b.ts"));
    expect(await window.turn(there.older)).toBeNull();
    await state(there, false);
    window.close();
  }
  expect((await fetch(`${at(studio)}/api/inbox/launch/steps-watch?launches=${studio.thread}&at=${Date.now()}`)).status).toBe(404);
}, 120_000);

test("a reply in the session's older thread has the line there for that turn; one typed in its terminal has it where it wrote last", async () => {
  for (const [here, there] of all()) {
    const window = openWindow(here, there);
    await window.show(there.older, there.thread);
    await waitFor("asked", async () => (await poll(there, false))[INBOX_STEPS_WANTED_FIELD] === true);
    const works = async (thread: string) => ((turn) => !!turn && turn.ended_at === undefined)(await window.turn(thread));
    const turn = async (thread: string, other: string, id: string) => {
      await Bun.sleep(5);
      await steps(there, { kind: "turn_start" }, read("c.ts", id));
      expect([await works(thread), await works(other)]).toEqual([true, false]);
      await state(there, true);
      expect([await works(thread), await works(other)]).toEqual([true, false]);
      await steps(there, { kind: "turn_end" });
      await state(there, false);
    };

    const path = here === there ? "" : `m/${there.id}/`;
    const sent = await post(here, `/api/inbox/${path}messages/${there.older}/reply`, { words: "Go on with this one.", seen_through_seq: 1_000_000, serverSession: here.server.serverSession, idempotency_key: `go-${here.name}-${there.name}` }, { Origin: at(here), "Sec-Fetch-Site": "same-origin" });
    expect(sent.status).toBeLessThan(300);
    let item = "";
    await waitFor("the reply on the session's poll", async () => !!(item = ((await poll(there, false)).commands as Json[])[0]?.id ?? ""));
    await Bun.sleep(5);
    await said(there, INBOX_BRIDGE_EVENT_PATH, { type: "delivered", id: item });
    await turn(there.older, there.thread, `${here.name}-1`);
    await turn(there.thread, there.older, `${here.name}-2`);
    window.close();
  }
}, 120_000);
