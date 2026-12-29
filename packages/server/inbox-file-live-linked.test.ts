/**
 * An open file's saves and an agent's word that it is editing it (inbox-file-live.ts), on two real Inboxes linked both
 * ways: a window on the file's own computer and one on the other hear the same.
 *
 * What regresses: a save that never reaches a window, a half-written file told as finished, an agent named for a save
 * nobody claimed, an edit unheard because its session works in two threads, a session asked with no window, or a file still "worked on" once its agent is done.
 *
 * Starts Inboxes: CI runs it.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { INBOX_BRIDGE_EVENT_PATH, INBOX_BRIDGE_POLL_PATH, INBOX_STEPS_WANTED_FIELD } from "@plannotator/shared/inbox/connection";
import { startInboxServer, type InboxServer } from "./inbox";
import { waitFor } from "../../tests/helpers/inbox-world";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

type Json = Record<string, any>;
const tailscale: TailscaleRunner = (args) => ({ status: 0, stdout: args[1] === "status" ? "{}" : "", stderr: "" });
interface Machine { name: string; folder: string; server: InboxServer; id: string; file: string; att: string }

const at = (m: Machine) => `http://127.0.0.1:${m.server.port}`;
const getJson = async (m: Machine, path: string): Promise<Json> => (await (await fetch(`${at(m)}${path}`)).json()) as Json;
const post = (m: Machine, path: string, body: object, headers: Record<string, string> = {}) =>
  fetch(`${at(m)}${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
/** As the file's session: whether its steps are asked for, and what it says of its calls. */
const said = async (m: Machine, path: string, body: object) =>
  (await (await post(m, path, { session: "ses_A", host: "claude-code", ...body }, { Authorization: `Bearer ${m.server.token}` })).json()) as Json;
const asked = async (m: Machine) => (await said(m, INBOX_BRIDGE_POLL_PATH, { waitMs: 0, project_path: m.folder, started_at: 1_796_000_000_000, busy: true }))[INBOX_STEPS_WANTED_FIELD] === true;
const steps = (m: Machine, ...events: object[]) => said(m, INBOX_BRIDGE_EVENT_PATH, { type: "steps", events });
const FULL = Array.from({ length: 40 }, (_, i) => `Berth ${i} is free.\n`).join("");

let windows = 0;
async function openWindow(here: Machine, there: Machine) {
  const id = `window-${++windows}-0001`;
  const stop = new AbortController();
  const files: Json[] = [];
  const response = await fetch(`${at(here)}/api/inbox/events?machines=1&window=${id}`, { signal: stop.signal });
  void (async () => {
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      const blocks = (buffer += decoder.decode(chunk, { stream: true })).split("\n\n");
      buffer = blocks.pop()!;
      for (const block of blocks) {
        if (!/^event: run-steps$/m.test(block)) continue;
        const frame = JSON.parse(/^data: (.+)$/m.exec(block)![1]!) as Json;
        if (frame.launch_id === there.att && frame.machine === (here === there ? undefined : there.id)) files.push(frame.file);
      }
    }
  })().catch(() => {});
  await post(here, "/api/inbox/machines/steps-watch", { window: id, at: Date.now(), watch: [{ machine: here === there ? null : there.id, launch_id: there.att }] });
  return { files, saves: () => files.filter((f) => f.state === "saved"), close: () => stop.abort() };
}

const undo: (() => unknown)[] = [];
let studio: Machine;
let laptop: Machine;

beforeAll(async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-file-live-")));
  undo.push(() => rmSync(root, { recursive: true, force: true }));
  for (const [key, value] of [["PLANNOTATOR_TEST_SANDBOX", "1"], ["NO_ANON_PING", "1"], ["PLANNOTATOR_RELAY_URL", "http://127.0.0.1:9"]] as const) {
    const before = process.env[key];
    process.env[key] = value;
    undo.push(() => (before === undefined ? delete process.env[key] : (process.env[key] = before)));
  }
  const made: Machine[] = [];
  for (const name of ["Studio", "Laptop"]) {
    const folder = join(root, name, "harbor");
    mkdirSync(folder, { recursive: true });
    const file = join(folder, "plan.md");
    writeFileSync(file, FULL);
    const server = await startInboxServer({ dataDir: join(root, name, "data"), binaryPath: null, phones: false, windowGraceMs: 200, tailscale });
    undo.push(() => server.stop());
    const m: Machine = { name, folder, server, id: "", file, att: "" };
    m.id = (await getJson(m, "/api/inbox/health")).inbox_id as string;
    const sent = await (await post(m, "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "send_message", arguments: { project_path: folder, subject: "Berths", body: "The plan.", attachments: ["plan.md"], agent_session: "ses_A", agent_host: "claude-code" } } }, { Accept: "application/json, text/event-stream" })).text();
    m.att = /att_[0-9A-Z]{26}/.exec(sent)![0];
    await post(m, "/mcp", { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "send_message", arguments: { project_path: folder, subject: "Lights", body: "Another.", agent_session: "ses_A", agent_host: "claude-code" } } }, { Accept: "application/json, text/event-stream" });
    made.push(m);
  }
  [studio, laptop] = made as [Machine, Machine];
  const offered = (await (await post(laptop, "/api/inbox/machines/offer", {})).json()) as Json;
  expect((await post(studio, "/api/inbox/machines/link", { link: offered.link, address: at(laptop), back: at(studio) })).status).toBe(201);
  for (const [here, there] of [[studio, laptop], [laptop, studio]] as const)
    await waitFor(`${here.name} has read ${there.name}'s list`, async () => {
      const view = ((await getJson(here, "/api/inbox/machines")).machines as Json[]).find((x) => x.id === there.id);
      return view?.state === "online" && (view.marks as string[]).includes("run-steps");
    });
}, 120_000);

afterAll(async () => {
  for (const one of undo.splice(0).reverse()) await one();
});

test("a window here and one on the linked computer hear each save once it is whole, and who made it only when known", async () => {
  for (const [here, there] of [[studio, studio], [studio, laptop], [laptop, studio]] as const) {
    writeFileSync(there.file, FULL);
    const window = await openWindow(here, there);
    await waitFor("its session is asked what it does, though it works in a second thread", () => asked(there));
    await Bun.sleep(300);
    window.files.length = 0;

    writeFileSync(`${there.file}.tmp`, FULL.replace("Berth 3 is free", "Berth 3 is taken"));
    renameSync(`${there.file}.tmp`, there.file);
    await waitFor("the save is heard", async () => window.saves().length === 1);
    expect(window.saves()[0]!.agent).toBeUndefined();

    // Emptied, then filled: only the whole text is told.
    writeFileSync(there.file, "");
    await Bun.sleep(400);
    writeFileSync(there.file, FULL.replace("Berth 9 is free", "Berth 9 is taken"));
    await waitFor("the second save is heard", async () => window.saves().length === 2);
    await Bun.sleep(900);
    expect(window.saves().length).toBe(2);
    const view = await getJson(here, `/api/inbox/${here === there ? "" : `m/${there.id}/`}attachments/${there.att}/view`);
    expect(view.text).toContain("Berth 9 is taken");
    expect(view.content_sha256).toBe(window.saves()[1]!.sha256);

    await steps(there, { kind: "edit", id: "toolu_1", path: join(there.folder, "other.md") }, { kind: "edit", id: "toolu_1", path: there.file, old: "Berth 5 is free." });
    await waitFor("the edit is heard", async () => window.files.some((f) => f.state === "working" && f.old === "Berth 5 is free." && f.agent.host === "claude-code" && f.reads === false));
    writeFileSync(there.file, FULL);
    await waitFor("its save names the agent", async () => window.saves()[2]?.agent?.host === "claude-code");
    expect(window.saves()[2]!.left).toBeGreaterThan(30_000);
    await steps(there, { kind: "tool_end", id: "toolu_1" });

    // A window opened again sees it still worked on, with what is left.
    const later = await openWindow(here, there);
    const again = await waitFor("the later window hears where it stands", async () => later.files.find((f) => f.state === "working"));
    expect(again.left).toBeLessThan(35_000);
    later.close();

    // Its last save is read after its turn ended: that starts nothing again.
    window.files.length = 0;
    writeFileSync(there.file, FULL.replace("Berth 7 is free", "Berth 7 is taken"));
    await steps(there, { kind: "turn_end" });
    await waitFor("the last save is heard", async () => window.saves().length === 1);
    expect(window.saves()[0]!.left).toBeUndefined();
    expect(window.files.map((f) => f.state)).toEqual(["still", "saved"]);

    // A save this close to the last turn's end counts as that turn's.
    await Bun.sleep(200);
    await steps(there, { kind: "tool", id: "toolu_2", name: "Read", input: { file_path: there.file } });
    await waitFor("a read counts", async () => window.files.some((f) => f.state === "working" && f.reads === true));
    // It only read the file: a save in the same turn may be the person's own, and names nobody.
    for (const [i, name] of ["Berth 1", "Berth 2"].entries()) {
      writeFileSync(there.file, FULL.replace(`${name} is free`, `${name} is taken`));
      await waitFor("a save beside a read", async () => window.saves().length === 2 + i);
      expect(window.saves()[1 + i]!.agent).toBeUndefined();
      expect(window.saves()[1 + i]!.left).toBeGreaterThan(30_000);
    }
    await said(there, INBOX_BRIDGE_EVENT_PATH, { type: "state", busy: false, idle_since: Date.now() });
    await waitFor("stopped: over at once", async () => window.files.at(-1)!.state === "still");
    // The agent rests: a save nobody named is the person's.
    writeFileSync(there.file, FULL);
    await waitFor("the person's save", async () => window.saves().length === 4);
    expect(window.saves()[3]!.left).toBeUndefined();

    window.close();
    await waitFor("it is asked no more with no window", async () => !(await asked(there)));
  }
}, 120_000);
