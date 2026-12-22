/**
 * The person's rules only for coordinators and a coordinator's setup page in words, on two real Inboxes linked both
 * ways (docs/agent-guides/inbox-coordinator.md, "Rules only for coordinators"): each computer's coordinator is given
 * them once, a press in the other computer's window (its instructions, the person's words in its chat) reaches it once,
 * and a plain session on either never reads a coordinator's rule.
 *
 * What regresses: a coordinator on a linked computer told its rules or setup under every wake, or twice after the
 * person changed its instructions from the other window; a plain session there reading the coordinators' rules.
 *
 * Starts Inboxes: CI runs it.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_BRIDGE_EVENT_PATH, INBOX_BRIDGE_POLL_PATH } from "@plannotator/shared/inbox/connection";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { startInboxServer, type InboxServer } from "./inbox";
import { waitFor } from "../../tests/helpers/inbox-world";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

type Json = Record<string, any>;
const tailscale: TailscaleRunner = (args) => ({ status: 0, stdout: args[1] === "status" ? "{}" : "", stderr: "" });
const ONLY = "Only for coordinators: A coordinator never codes; it gives that to an agent.";
const SETUP = "Their ids and folders";

interface Machine {
  name: string;
  id: string;
  folder: string;
  server: InboxServer;
  coordinator: string;
  plain: string;
  chat: string;
  coordinatorId: string;
}

const at = (m: Machine) => `http://127.0.0.1:${m.server.port}`;
const own = (m: Machine) => ({ Origin: at(m), "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json" });
const post = async (m: Machine, path: string, body: Json, headers: Record<string, string> = { "Content-Type": "application/json" }) => {
  const res = await fetch(`${at(m)}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  return { status: res.status, json: (await res.json()) as Json };
};
let keys = 0;
/** A press in `m`'s window. */
const press = (m: Machine, path: string, body: Json) => post(m, path, { serverSession: m.server.serverSession, idempotency_key: `press-${++keys}`, ...body }, own(m));
/** One poll of a session whose wakes carry the rules paragraph: every wake it got, as JSON text, and settled. */
async function wakes(m: Machine, session: string): Promise<string> {
  const auth = { "Content-Type": "application/json", Authorization: `Bearer ${m.server.token}` };
  const { json } = await post(m, INBOX_BRIDGE_POLL_PATH, { session, host: "claude-code", project_path: m.folder, waitMs: 0, tags: true, busy: false, rules_changed: true, context_since: "2026-12-16T08:00:00.000Z" }, auth);
  for (const { id } of json.commands as { id: string }[]) await post(m, INBOX_BRIDGE_EVENT_PATH, { session, host: "claude-code", type: "delivered", id }, auth);
  return JSON.stringify(json.commands);
}
const count = (text: string, part: string) => text.split(part).length - 1;

describe("rules only for coordinators, and the setup page, on two linked computers", () => {
  const dirs: string[] = [];
  const saved = { sandbox: process.env.PLANNOTATOR_TEST_SANDBOX, relay: process.env.PLANNOTATOR_RELAY_URL, dir: process.env.PLANNOTATOR_DATA_DIR };
  let machines: [Machine, Machine];

  beforeAll(async () => {
    process.env.PLANNOTATOR_TEST_SANDBOX = "1";
    process.env.PLANNOTATOR_RELAY_URL = "http://127.0.0.1:9";
    // The person's settings are read from one place in this process: both Inboxes read these, as two computers with the same rules.
    const settings = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-rules-linked-settings-")));
    dirs.push(settings);
    writeFileSync(join(settings, "config.json"), JSON.stringify({ prompts: { inbox: { rules: `Be brief.\n${ONLY}` } } }));
    process.env.PLANNOTATOR_DATA_DIR = settings;
    const made: Machine[] = [];
    for (const name of ["Studio", "Laptop"]) {
      const root = realpathSync(mkdtempSync(join(tmpdir(), `plannotator-rules-linked-${name.toLowerCase()}-`)));
      dirs.push(root);
      const folder = join(root, "ledger");
      mkdirSync(folder);
      const m = { name, folder, coordinator: `ses-coord-${name.toLowerCase()}`, plain: `ses-plain-${name.toLowerCase()}` } as Machine;
      m.server = await startInboxServer({ dataDir: join(root, "data"), binaryPath: null, phones: false, coordinator: true, tailscale, readProjectRepo: async () => null, launchHosts: () => [] });
      m.id = ((await (await fetch(`${at(m)}/api/inbox/health`)).json()) as Json).inbox_id;
      made.push(m);
    }
    machines = made as [Machine, Machine];
    const [studio, laptop] = machines;
    const offered = (await post(laptop, "/api/inbox/machines/offer", {})).json;
    expect((await post(studio, "/api/inbox/machines/link", { link: offered.link, address: at(laptop), back: at(studio) })).status).toBe(201);
    for (const [here, there] of [[studio, laptop], [laptop, studio]] as const) {
      await waitFor(`${here.name} reads ${there.name}`, async () => !!(((await (await fetch(`${at(here)}/api/inbox/machines`)).json()) as Json).machines as Json[]).find((x) => x.id === there.id)?.marks?.length, 30_000);
    }
    for (const m of machines) {
      for (const session of [m.coordinator, m.plain]) await wakes(m, session);
      const project = m.server.store.ensureProject({ name: "ledger", root: m.folder });
      m.chat = m.server.store.startPersonThread({ project_id: project.id, body: "Keep the release moving.", to: { host: "claude-code", session: m.coordinator }, idempotency_key: m.coordinator }).message.id;
      await wakes(m, m.coordinator);
      m.coordinatorId = (await press(m, "/api/inbox/coordinators", { thread_id: m.chat, name: "Release week" })).json.coordinator.id;
    }
  }, 120_000);

  afterAll(() => {
    for (const m of machines ?? []) m.server.stop();
    for (const [name, value] of [["PLANNOTATOR_TEST_SANDBOX", saved.sandbox], ["PLANNOTATOR_RELAY_URL", saved.relay], ["PLANNOTATOR_DATA_DIR", saved.dir]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });

  test("each computer's coordinator is given them once; the other window's presses reach it once; a plain session never reads them", async () => {
    for (const [here, there] of [machines, [machines[1], machines[0]]] as const) {
      const far = `/api/inbox/m/${there.id}`;
      // Made, it read its setup once, in the made note.
      const first = await wakes(there, there.coordinator);
      expect(count(first, SETUP)).toBe(1);
      expect(first).not.toContain("Only for coordinators");

      // The person writes in its chat from the other computer's window: its rules once, then nothing again.
      const say = async (words: string) => {
        const seen = ((await (await fetch(`${at(here)}${far}/threads/${there.chat}`, { headers: own(here) })).json()) as Json).cursor as number;
        expect((await press(here, `${far}/messages/${there.chat}/reply`, { words, questions: [], seen_through_seq: seen })).status).toBe(200);
        return waitFor(`${words} on ${there.name}`, async () => {
          const got = await wakes(there, there.coordinator);
          return got.includes(words) ? got : null;
        }, 15_000);
      };
      const ruled = await say("Ship the importer.");
      expect(count(ruled, "A coordinator never codes")).toBe(1);
      expect(ruled).not.toContain(SETUP);
      expect(ruled).not.toContain("Only for coordinators");
      const next = await say("And the exporter.");
      expect(next).not.toContain("A coordinator never codes");
      expect(next).not.toContain(SETUP);

      // The person changes its instructions in the other window: the change's note says them once, nothing else again.
      expect((await press(here, `${far}/coordinators/${there.coordinatorId}/instructions`, { instructions: `Propose first, ${there.name}.` })).status).toBe(200);
      const noted = await waitFor(`${there.name}'s coordinator told`, async () => {
        const got = await wakes(there, there.coordinator);
        return got.includes("Propose first") ? got : null;
      }, 15_000);
      expect(count(noted!, `Propose first, ${there.name}.`)).toBe(1);
      expect(noted).not.toContain(SETUP);
      expect(noted).not.toContain("A coordinator never codes");
      expect(readFileSync(join(dirs[machines.indexOf(here) + 1]!, "data", "inbox", "coordinators.json"), "utf8")).not.toContain(there.coordinatorId);

      // A plain session on either computer never reads a coordinator's rule.
      for (const m of [here, there]) expect(await wakes(m, m.plain)).not.toContain("A coordinator never codes");
    }
  }, 90_000);
});
