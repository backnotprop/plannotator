/**
 * A Codex agent on another computer, once the two are unlinked: two real Inboxes, each with a stand-in `codex` that
 * queues for the threads in its own sessions folder. What regresses: a reply the linked computer's Codex already holds
 * going into the same thread here too (its file on both: a synced ~/.codex), or an agent read as ended there because
 * Codex here does not know its thread.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitFor } from "../../tests/helpers/inbox-world";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
import { startInboxServer, type InboxServer } from "./inbox";
import { createAgentEnvironmentFor } from "./inbox-agents";
realProcessTimeout();

type Json = Record<string, any>;
interface Machine {
  server: InboxServer;
  boot: () => Promise<InboxServer>;
  data: string;
  id: string;
  thread: string;
  /** What its `codex queue` took. */
  queued: (words: string) => number;
}
const ON_BOTH = "019a7c00-0000-7000-8000-0000000000d1";
const THERE_ONLY = "019a7c00-0000-7000-8000-0000000000a1";
const at = (m: Machine) => `http://127.0.0.1:${m.server.port}`;
const getJson = async (m: Machine, path: string) => (await (await fetch(`${at(m)}${path}`, { headers: { "Sec-Fetch-Site": "same-origin" } })).json()) as Json;
const post = (m: Machine, path: string, body: object) =>
  fetch(`${at(m)}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${m.server.token}` }, body: JSON.stringify(body) });
const fromWindow = (m: Machine, path: string, body: object) =>
  fetch(`${at(m)}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: at(m), "Sec-Fetch-Site": "same-origin" }, body: JSON.stringify({ serverSession: m.server.serverSession, ...body }) });

const undo: (() => unknown)[] = [];
let here: Machine;
let there: Machine;
/** What stands between the two: with `silent`, a wake reaches the laptop's side and no answer comes back. */
let silent = false;
let swallowed = 0;
const letGo: (() => void)[] = [];
let toThere: ReturnType<typeof Bun.serve>;

beforeAll(async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-codex-unlinked-")));
  undo.push(() => rmSync(root, { recursive: true, force: true }));
  for (const [key, value] of [["PLANNOTATOR_TEST_SANDBOX", "1"], ["PLANNOTATOR_DATA_DIR", root]] as const) {
    const before = process.env[key];
    process.env[key] = value;
    undo.push(() => (before === undefined ? delete process.env[key] : (process.env[key] = before)));
  }
  const made: Machine[] = [];
  for (const [name, threads] of [["studio", [ON_BOTH]], ["laptop", [ON_BOTH, THERE_ONLY]]] as const) {
    const home = join(root, name, "home");
    const folder = join(root, name, "harbor");
    const bin = join(root, name, "bin");
    const day = join(home, ".codex", "sessions", "2026", "12", "25");
    for (const dir of [folder, bin, day]) mkdirSync(dir, { recursive: true });
    for (const id of threads) writeFileSync(join(day, `rollout-2026-12-25T10-00-00-${id}.jsonl`), `${JSON.stringify({ type: "session_meta", payload: { id, source: "cli", originator: "codex_cli_rs", cwd: folder } })}\n`);
    const log = join(root, name, "queue.log");
    const cli = join(bin, "codex");
    writeFileSync(
      cli,
      `#!/bin/sh
case "$1" in
  --version) echo "codex-cli 0.178.0" ;;
  queue)
    t=$(printf '%s' "$*" | sed -n 's/.*--thread=\\([^ ]*\\).*/\\1/p' | head -1)
    if ! ls "${day}" | grep -q "$t"; then echo "Error: no rollout found for thread $t" >&2; exit 1; fi
    printf '%s\\036' "$*" >> "${log}"
    echo "Queued message fq-$$ for thread $t." ;;
  *) exit 1 ;;
esac
`,
    );
    chmodSync(cli, 0o755);
    const boot = () => startInboxServer({
      dataDir: join(root, name, "data"), binaryPath: null, phones: false, windowGraceMs: 200,
      tailscale: (args) => ({ status: 0, stdout: args[1] === "status" ? "{}" : "", stderr: "" }),
      agentEnvironment: createAgentEnvironmentFor({ homeDir: home, env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home, CODEX_HOME: join(home, ".codex"), PLANNOTATOR_TEST_SANDBOX: "1" } }),
    });
    const server = await boot();
    undo.push(() => m.server.stop());
    const project = server.store.ensureProject({ name: "harbor", root: folder });
    const thread = server.store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: `ses-${name}`, name: "Claude Code" }, subject: "Desk", body: "Who can check this?", wakes: true }).message.thread_id;
    const m: Machine = { server, boot, data: join(root, name, "data"), id: "", thread, queued: (words) => (existsSync(log) ? readFileSync(log, "utf8").split("\x1e").filter((one) => one.includes(words)).length : 0) };
    m.id = (await getJson(m, "/api/inbox/health")).inbox_id as string;
    made.push(m);
  }
  [here, there] = made as [Machine, Machine];
  toThere = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 0,
    fetch: async (req) => {
      const url = new URL(req.url);
      if (silent && url.pathname.endsWith("/far-wake")) {
        swallowed += 1;
        return new Promise<Response>((done) => letGo.push(() => done(new Response(null, { status: 502 }))));
      }
      return fetch(`${at(there)}${url.pathname}${url.search}`, { method: req.method, headers: req.headers, body: req.method === "GET" ? undefined : await req.arrayBuffer(), signal: req.signal, decompress: false });
    },
  });
  undo.push(() => toThere.stop(true));
  // Known on its own computer: each wrote in a thread there.
  for (const session of [ON_BOTH, THERE_ONLY]) there.server.store.sendMessage({ project_id: there.server.store.message(there.thread)!.project_id, author: { kind: "agent", host: "codex", session, name: "Codex" }, body: "Hello.", wakes: true });
  await link();
}, 120_000);

afterAll(async () => {
  for (const one of undo.splice(0).reverse()) await one();
});

const link = async () => {
  const offered = (await (await post(there, "/api/inbox/machines/offer", {})).json()) as Json;
  expect((await post(here, "/api/inbox/machines/link", { link: offered.link, address: `http://127.0.0.1:${toThere.port}`, back: at(here) })).status).toBe(201);
  for (const [a, b] of [[here, there], [there, here]] as const)
    await waitFor("the other computer is online", async () => ((await getJson(a, "/api/inbox/machines")).machines as Json[]).find((x) => x.id === b.id)?.state === "online");
};
const unlink = async () => expect((await fromWindow(here, `/api/inbox/machines/${there.id}/unlink`, {})).status).toBe(200);

/** The person answers a question the Codex on the other computer asked in a thread here. */
const reply = async (session: string, words: string): Promise<string> => {
  const { store } = here.server;
  const asked = store.sendMessage({ project_id: store.message(here.thread)!.project_id, reply_to: here.thread, author: { kind: "agent", host: "codex", session, name: "Codex", machine: there.id }, body: "Shall I?", wakes: true }).message;
  const sent = await fromWindow(here, `/api/inbox/messages/${asked.id}/reply`, { idempotency_key: words, words, seen_through_seq: (await getJson(here, `/api/inbox/threads/${here.thread}`)).cursor });
  expect(sent.status, await sent.clone().text()).toBe(200);
  return ((await sent.json()) as Json).reply.id as string;
};
const askerOf = async (session: string) => (await getJson(here, `/api/inbox/threads/${here.thread}/sessions?asker=${session}`)).asker as Json;

test("a reply the linked computer's Codex holds does not go into the same thread here once the two are unlinked; one written after that does", async () => {
  await reply(ON_BOTH, "Held on the laptop.");
  await waitFor("queued there", () => there.queued("Held on the laptop.") === 1);
  await Bun.sleep(1_000);
  await unlink();
  await reply(ON_BOTH, "Written after the unlink.");
  await waitFor("the later one is queued here", () => here.queued("Written after the unlink.") === 1);
  expect(here.queued("Held on the laptop.")).toBe(0);
  // Linked again before a turn here took it: the next reply's wake does not bring it along.
  await link();
  await reply(ON_BOTH, "Linked again, first.");
  await waitFor("the next one is queued there", () => there.queued("Linked again, first.") === 1);
  expect(there.queued("Written after the unlink.")).toBe(0);
}, 60_000);

/** A reply whose request left, and the link ended before an answer came. */
const unanswered = async (words: string): Promise<string> => {
  const before = swallowed;
  silent = true;
  const id = await reply(ON_BOTH, words);
  await waitFor("the wake left", () => swallowed > before);
  await unlink();
  silent = false;
  for (const one of letGo.splice(0)) one();
  return id;
};
const takeBack = async (id: string) => {
  const back = await fromWindow(here, `/api/inbox/messages/${id}/take-back`, {});
  expect(back.status, await back.clone().text()).toBe(200);
};

test("unlinked before the other computer answered whether it took a reply: tried nowhere, so it reads as saved, not as a next turn, and can be taken back", async () => {
  const id = await unanswered("No answer came.");
  expect((await askerOf(ON_BOTH)).connection.uncertain).toContain(id);
  const rows = ((await getJson(here, "/api/inbox/threads")).sections as Json[]).flatMap((section) => section.threads as Json[]);
  expect(rows.find((row) => row.thread_id === here.thread)?.delivery).toMatchObject({ message_id: id, state: "saved" });
  await reply(ON_BOTH, "And one more.");
  await waitFor("the later one is queued here", () => here.queued("And one more.") === 1);
  expect(here.queued("No answer came.") + there.queued("No answer came.")).toBe(0);
  await takeBack(id);
  await link();
  const again = await unanswered("No answer came either.");
  await link();
  expect((await askerOf(ON_BOTH)).connection.uncertain).toContain(again);
  await takeBack(again);
}, 60_000);

test("Codex here refused a thread of an unlinked computer: linked again, its agent there is not read as ended", async () => {
  await unlink();
  await reply(THERE_ONLY, "Nobody here has it.");
  await waitFor("Codex here refused it", () => here.server.codexWake.status(THERE_ONLY) === "dead");
  await link();
  await reply(THERE_ONLY, "Linked again.");
  await waitFor("queued there", () => there.queued("Linked again.") === 1);
  expect(there.queued("Nobody here has it.")).toBe(1);
  expect((await askerOf(THERE_ONLY)).live).toBe(true);
}, 60_000);

test("a reply the linked computer's Codex took and has not run a week after the unlink: an Inbox started then still does not give it to Codex here", async () => {
  await reply(ON_BOTH, "Held for a week.");
  await waitFor("queued there", () => there.queued("Held for a week.") === 1);
  await Bun.sleep(1_000);
  await unlink();
  here.server.stop();
  const outbox = join(here.data, "inbox", "outbox");
  const long = new Date(Date.now() - 8 * 24 * 3600_000).toISOString();
  for (const file of readdirSync(outbox)) writeFileSync(join(outbox, file), readFileSync(join(outbox, file), "utf8").replace(/"settled_at":"[^"]*"/g, `"settled_at":"${long}"`));
  here.server = await here.boot();
  await reply(ON_BOTH, "A week later.");
  await waitFor("the later one is queued here", () => here.queued("A week later.") === 1);
  expect(here.queued("Held for a week.")).toBe(0);
}, 60_000);
