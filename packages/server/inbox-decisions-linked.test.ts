/**
 * Decision mode on a linked computer's thread, on two real Inboxes linked both ways (the owner: whatever works on one
 * computer works on a linked computer's thread, with no guardrails or friction). A thread's decisions live on the
 * computer whose agent asked them; each Inbox's merged read (`GET /api/inbox/decisions?machines=1`) lists the other's,
 * and every answer goes there through the forward, the door's allowlist and the outbox. Starts two Inboxes: CI runs it.
 *
 * What this catches: a linked computer's decisions missing from the merged read (no "Decide these N" on its threads),
 * either way; a far decision not named by its computer (its answers would go to the wrong Inbox); a pick or an un-pick
 * from the window not landing there, or landing here; a Can't do it's reason sent there or held in the outbox (it is
 * the window's own Inbox's draft) or not read back; the other computer away: its decisions dropped instead of kept as
 * it last gave them, a pick or the Send refused instead of held, or a held one sent twice or not at all once it is
 * back; a phone reaching the decisions door route, or any door reaching a thread's comment drafts.
 *
 * The `coordinator` switch across linked computers (mark `coordinators`), on two real Inboxes linked both ways. A
 * coordinator lives on the computer whose chat it is; each Inbox's window read (`GET /api/inbox/coordinators?machines=1`)
 * lists the other's live ones with `machine`, so its workers fold in this window's list as a local one's do, and every
 * press on one goes there through the forward and the door. Starts two Inboxes: CI runs it.
 *
 * What this catches: a linked computer's coordinator missing from the window read, either way, or not named by its
 * computer (its presses would go to the wrong Inbox), or echoed back to the computer it came from; a change there not
 * reaching this window's stream; a worker's step count missing on the other computer while Grid is off; a press not landing there, landing here, or taken from an agent's bare call; an
 * agent's bare read of the other's coordinators through the forward; the other computer's switch turned off (its own
 * Settings save) still listing its coordinator here, or turned on again not bringing it back. The switch is
 * config.json's, one file for this process, so Studio's is decided by its `coordinator` option and Laptop's by its save.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { INBOX_BRIDGE_EVENT_PATH } from "@plannotator/shared/inbox/connection";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { waitFor } from "../../tests/helpers/inbox-world";
import { startInboxServer, type InboxServer } from "./inbox";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

type Json = Record<string, any>;

/** A `tailscale` stand-in that keeps a serve config (as inbox-scheduled-linked.test.ts does). */
function scriptedTailscale(): TailscaleRunner {
  const serve = new Map<number, string>();
  return (args) => {
    const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
    if (args[1] === "status") {
      if (serve.size === 0) return ok("{}");
      const TCP = Object.fromEntries([...serve.keys()].map((p) => [String(p), { HTTPS: true }]));
      const Web = Object.fromEntries([...serve].map(([p, proxy]) => [`studio.tail0000.ts.net:${p}`, { Handlers: { "/": { Proxy: proxy } } }]));
      return ok(JSON.stringify({ TCP, Web }));
    }
    const httpsPort = Number(/--https=(\d+)/.exec(args.join(" "))![1]);
    if (args.includes("off")) {
      serve.delete(httpsPort);
      return ok();
    }
    serve.set(httpsPort, args.at(-1)!);
    return ok(`Available within your tailnet:\n\nhttps://studio.tail0000.ts.net:${httpsPort}/\n|-- proxy ${args.at(-1)}\n`);
  };
}

const QUESTIONS = [
  "Two calls before the harbor search index ships. Charlie Dunn signed off on the ranking.",
  "",
  ":::question",
  "Ship the new search index tonight?",
  "",
  "- [ ] Yes, tonight",
  "- [ ] No, wait for Monday",
  ":::",
  "",
  ":::question",
  "Keep the result count next to the search box?",
  "",
  "- [ ] Yes",
  "- [ ] No",
  ":::",
].join("\n");

describe("decision mode on a linked computer's thread", () => {
  const dirs: string[] = [];
  const clients: Client[] = [];
  const envWas = { sandbox: process.env.PLANNOTATOR_TEST_SANDBOX, home: process.env.HOME };
  let root = "";
  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-decisions-linked-")));
    dirs.push(root);
    process.env.PLANNOTATOR_TEST_SANDBOX = root;
    process.env.HOME = join(root, "home");
    mkdirSync(process.env.HOME, { recursive: true });
  });
  afterAll(async () => {
    for (const client of clients.splice(0)) await client.close().catch(() => {});
    for (const [name, was] of [["PLANNOTATOR_TEST_SANDBOX", envWas.sandbox], ["HOME", envWas.home]] as const) {
      if (was === undefined) delete process.env[name];
      else process.env[name] = was;
    }
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });
  const dataDir = (name: string) => {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "config.json"), "{}");
    return dir;
  };
  const start = (dir: string) => startInboxServer({ dataDir: dir, binaryPath: null, phones: false, tailscale: scriptedTailscale() });
  const at = (port: number) => `http://127.0.0.1:${port}`;
  const get = async (port: number, path: string) => (await (await fetch(`${at(port)}${path}`)).json()) as Json;
  let keys = 0;
  /** A press in a window: its Origin and page session, and the window's key for a write to another machine. */
  const press = async (port: number, path: string, body: Json = {}) => {
    const health = await get(port, "/api/inbox/health");
    return fetch(`${at(port)}${path}`, { method: "POST", headers: { Origin: at(port), "Content-Type": "application/json" }, body: JSON.stringify({ serverSession: health.serverSession, idempotency_key: `window-decide-${++keys}`, ...body }) });
  };
  /** An agent on that Inbox asks its questions in a new thread of the harbor project. */
  const ask = async (server: InboxServer, session: string) => {
    const client = new Client({ name: "inbox-decisions-linked-test", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${at(server.port)}/mcp`)));
    clients.push(client);
    const project = join(root, `harbor-${session}`);
    mkdirSync(project, { recursive: true });
    const result = await client.callTool({ name: "send_message", arguments: { project_path: project, agent_session: session, agent_host: "claude-code", subject: "Ship the harbor search index?", body: QUESTIONS } });
    expect(result.isError).toBeFalsy();
    return result.structuredContent as { message_id: string; thread_id: string };
  };
  const merged = async (port: number) => ((await get(port, "/api/inbox/decisions?machines=1")).decisions as Json[]).map((d) => ({ id: d.id as string, machine: (d.machine ?? null) as string | null, key: d.question.key as string, revision: d.question.revision as number }));
  /** A question as its own Inbox serves its thread. */
  const question = async (server: InboxServer, threadId: string, messageId: string, key: string) =>
    ((await get(server.port, `/api/inbox/threads/${threadId}`)).thread.messages as Json[]).find((m) => m.id === messageId)!.questions.find((q: Json) => q.key === key) as Json;
  /** Decide's queue index (summary=1, built bare) lists the full queue's cards in its order; how many. */
  const indexMatchesQueue = async (port: number) => {
    const queue = (await get(port, "/api/inbox/decisions?machines=1&queue=1")).decisions as Json[];
    const index = (await get(port, "/api/inbox/decisions?machines=1&queue=1&summary=1")).decisions as Json[];
    expect(index).toEqual(queue.map((d) => ({ id: d.id, thread: { id: d.thread.id } })));
    return index.length;
  };
  const answer = (key: string, prompt: string, selected: string) => ({ v: 1, key, kind: "single", prompt, selected: [selected] });

  test("each computer's merged read lists the other's decisions; picks, un-picks, reasons and Send land there, held while it is away and delivered once", async () => {
    const dataStudio = dataDir("studio");
    const dataLaptop = dataDir("laptop");
    const studio = await start(dataStudio);
    let laptop = await start(dataLaptop);
    try {
      const offered = (await (await fetch(`${at(laptop.port)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
      const linked = await fetch(`${at(studio.port)}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: at(laptop.port), back: at(studio.port) }) });
      expect(linked.status).toBe(201);
      const laptopId = (JSON.parse(readFileSync(join(dataStudio, "inbox", "machines.json"), "utf8")) as Json).links[0].id as string;
      const studioId = (JSON.parse(readFileSync(join(dataLaptop, "inbox", "machines.json"), "utf8")) as Json).links[0].id as string;
      const takes = async (port: number, id: string) => ((await get(port, "/api/inbox/machines")).machines as Json[]).find((m) => m.id === id)?.marks?.includes("decisions") === true;
      await waitFor("Laptop's list on Studio", () => takes(studio.port, laptopId), 15_000);
      await waitFor("Studio's list on Laptop", () => takes(laptop.port, studioId), 15_000);

      // An agent on each computer asks; each computer's merged read has its own, then the other's, named by computer.
      const onLaptop = await ask(laptop, "ses_laptop");
      const onStudio = await ask(studio, "ses_studio");
      await waitFor("both ways", async () => {
        const [s, l] = [await merged(studio.port), await merged(laptop.port)];
        return s.filter((d) => d.machine === laptopId).length === 2 && l.filter((d) => d.machine === studioId).length === 2;
      }, 15_000);
      expect((await merged(studio.port)).map((d) => [d.id.split("/")[0], d.machine])).toEqual([
        [onStudio.message_id, null],
        [onStudio.message_id, null],
        [onLaptop.message_id, laptopId],
        [onLaptop.message_id, laptopId],
      ]);
      expect((await merged(laptop.port)).map((d) => d.machine)).toEqual([null, null, studioId, studioId]);
      // Without `machines=1` (a linked computer's door asks so), only this Inbox's own.
      expect(((await get(studio.port, "/api/inbox/decisions")).decisions as Json[]).every((d) => d.machine === undefined)).toBe(true);

      // From Studio's window, on Laptop's thread: a pick, and an un-pick of the other, land on Laptop, not on Studio.
      const far = `/api/inbox/m/${laptopId}`;
      const [q1, q2] = (await merged(studio.port)).filter((d) => d.machine === laptopId);
      const pick = (key: string, revision: number, value: Json | null) => press(studio.port, `${far}/messages/${onLaptop.message_id}/picks`, { unsent_only: true, questions: [{ key, revision, answer: value }] });
      expect((await pick(q1!.key, q1!.revision, answer(q1!.key, "Ship the new search index tonight?", "Yes, tonight"))).status).toBe(200);
      expect((await pick(q2!.key, q2!.revision, answer(q2!.key, "Keep the result count next to the search box?", "Yes"))).status).toBe(200);
      expect((await pick(q2!.key, q2!.revision + 1, null)).status).toBe(200);
      const onLaptopNow = (key: string) => question(laptop, onLaptop.thread_id, onLaptop.message_id, key);
      expect([(await onLaptopNow(q1!.key)).state, (await onLaptopNow(q2!.key)).state]).toEqual(["picked", "open"]);
      expect((await onLaptopNow(q1!.key)).answer?.selected).toEqual(["Yes, tonight"]);

      // A Can't do it's reason: Studio's own draft for Laptop's thread, named by Laptop, never sent there (only the mark
      // carries it). Laptop's comment drafts never see it.
      const reasonKey = `decision-reason:${onLaptop.message_id}/${q2!.key}`;
      const reason = (text: string) => press(studio.port, `/api/inbox/threads/${onLaptop.thread_id}/comment-draft`, { key: reasonKey, text, images: [], base: null, force: true, machine: laptopId });
      expect((await reason("Waiting on Bob Tully's review")).status).toBe(200);
      const readReason = async (port: number, machine: string | null) => ((await get(port, `/api/inbox/threads/${onLaptop.thread_id}/comment-draft?key=${encodeURIComponent(reasonKey)}${machine ? `&machine=${machine}` : ""}`)).draft as Json | null)?.text ?? null;
      expect(await readReason(studio.port, laptopId)).toBe("Waiting on Bob Tully's review");
      expect(await readReason(laptop.port, null)).toBeNull();

      // The thread as Studio's window last read it: a held Send carries what the person saw (rule 11).
      const seen = (await get(studio.port, `${far}/threads/${onLaptop.thread_id}`)).cursor as number;

      // Laptop goes to sleep. Studio keeps Laptop's decisions as Laptop last gave them, and every answer waits.
      laptop.stop();
      await waitFor("Laptop offline on Studio", async () => ((await get(studio.port, "/api/inbox/machines")).machines as Json[]).find((m) => m.id === laptopId)?.state === "offline", 30_000);
      expect((await merged(studio.port)).filter((d) => d.machine === laptopId).map((d) => d.key)).toEqual([q1!.key, q2!.key]);
      // The window's read of the thread it draws (counts=1&thread=) says the same while Laptop sleeps: its cards as Laptop
      // last gave them, and its count.
      const asked = async () => get(studio.port, `/api/inbox/decisions?machines=1&counts=1&thread=${onLaptop.thread_id}`);
      const away = await asked();
      expect((away.decisions as Json[]).map((d) => [d.machine, d.question.key])).toEqual([[laptopId, q1!.key], [laptopId, q2!.key]]);
      expect(away.counts).toEqual({ [onLaptop.thread_id]: 2, [onStudio.thread_id]: 2 });
      const heldPick = await pick(q2!.key, q2!.revision + 2, answer(q2!.key, "Keep the result count next to the search box?", "No"));
      expect(heldPick.status).toBe(202);
      // Two reason saves while Laptop is away: each saved here at once, the last standing, and nothing held for Laptop.
      expect((await reason("Waiting on Bob Tully's review, then legal")).status).toBe(200);
      expect((await reason("Waiting on legal")).status).toBe(200);
      expect(await readReason(studio.port, laptopId)).toBe("Waiting on legal");
      const send = await press(studio.port, `${far}/messages/${onLaptop.message_id}/reply`, {
        words: "",
        seen_through_seq: seen,
        questions: [
          { key: q1!.key, revision: q1!.revision + 1 },
          { key: q2!.key, revision: q2!.revision + 3 },
        ],
      });
      expect(send.status).toBe(202);
      const sendKey = ((await send.json()) as Json).outbox.key as string;
      expect(((await get(studio.port, "/api/inbox/outbox")).waiting as Json[]).map((e) => e.route)).toEqual([
        `messages/${onLaptop.message_id}/picks`,
        `messages/${onLaptop.message_id}/reply`,
      ]);

      // Back: each lands there once, in order, and the Send sent both answers in one reply.
      laptop = await start(dataLaptop);
      await waitFor("the held Send on Laptop", async () => ((await get(studio.port, "/api/inbox/outbox")).waiting as Json[]).length === 0, 45_000);
      const notices = (await get(studio.port, "/api/inbox/outbox")).notices as Json[];
      expect(notices.filter((n) => n.key === sendKey)).toEqual([]);
      expect([(await onLaptopNow(q1!.key)).state, (await onLaptopNow(q2!.key)).state]).toEqual(["sent", "sent"]);
      expect((await onLaptopNow(q2!.key)).answer?.selected).toEqual(["No"]);
      const replies = laptop.store.threadMessageIds(onLaptop.thread_id).map((id) => laptop.store.message(id)!).filter((m) => m.author.kind === "person");
      expect(replies).toHaveLength(1);
      expect([await readReason(laptop.port, null), await readReason(studio.port, laptopId)]).toEqual([null, "Waiting on legal"]);
      // Studio's own thread never took any of it.
      expect(studio.store.threadMessageIds(onStudio.thread_id).map((id) => studio.store.message(id)!).filter((m) => m.author.kind === "person")).toEqual([]);
      // Once answered there, Laptop's decisions leave Studio's merged read.
      await waitFor("answered on Laptop", async () => (await merged(studio.port)).filter((d) => d.machine === laptopId).length === 0, 15_000);
      // Woken and answered: the asked read has no card and no count for that thread any more.
      const back = await asked();
      expect(back.decisions).toEqual([]);
      expect(back.counts).toEqual({ [onStudio.thread_id]: 2 });
    } finally {
      studio.stop();
      laptop.stop();
    }
  }, 180_000);

  test("a window's read of the threads it draws (only theirs, every thread's count) and Decide's queue index, on both computers, either way", async () => {
    const studio = await start(dataDir("studio-counts"));
    const laptop = await start(dataDir("laptop-counts"));
    try {
      const offered = (await (await fetch(`${at(laptop.port)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
      expect((await fetch(`${at(studio.port)}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: at(laptop.port), back: at(studio.port) }) })).status).toBe(201);
      const onLaptop = await ask(laptop, "ses_laptop_counts");
      const onStudio = await ask(studio, "ses_studio_counts");
      const another = await ask(studio, "ses_studio_counts_2");
      await waitFor("both ways", async () => (await merged(studio.port)).length === 6 && (await merged(laptop.port)).length === 6, 15_000);
      const perThread = (decisions: Json[]) => decisions.reduce<Record<string, number>>((n, d) => ({ ...n, [d.thread.id]: (n[d.thread.id] ?? 0) + 1 }), {});
      for (const [port, mine, theirs] of [[studio.port, onStudio, onLaptop], [laptop.port, onLaptop, onStudio]] as const) {
        const whole = (await get(port, "/api/inbox/decisions?machines=1")).decisions as Json[];
        // One own thread and one of the other computer's: their cards as the whole read has them, nothing else.
        const read = await get(port, `/api/inbox/decisions?machines=1&counts=1&thread=${mine.thread_id}&thread=${theirs.thread_id}`);
        const keep = new Set([mine.thread_id, theirs.thread_id]);
        expect((read.decisions as Json[]).map((d) => [d.id, d.machine ?? null])).toEqual(whole.filter((d) => keep.has(d.thread.id)).map((d) => [d.id, d.machine ?? null]));
        // Every thread's count, the other computer's included, is the whole read's.
        expect(read.counts).toEqual(perThread(whole));
        expect(Object.keys(read.counts).sort()).toEqual([onLaptop.thread_id, onStudio.thread_id, another.thread_id].sort());
        // Asked for nothing: counts only.
        expect(((await get(port, "/api/inbox/decisions?machines=1&counts=1")).decisions as Json[]).length).toBe(0);
        // Decide's queue index (summary=1, built bare): the queue's cards in its order, the other computer's included.
        expect(await indexMatchesQueue(port)).toBe(6);
      }
      // The key that says when to read them again is on the row on both computers, stays through the agent's progress and
      // moves with an answer picked.
      const keyOn = async (port: number, thread: string) => {
        const { sections } = await get(port, "/api/inbox/threads?machines=1");
        const row = (sections as Json[]).flatMap((s) => s.threads as Json[]).find((r) => r.thread_id === thread);
        return { key: row?.decide_key as string | undefined, last: row?.last_at as string };
      };
      for (const [here, there, asks] of [[laptop, studio, onLaptop], [studio, laptop, onStudio]] as const) {
        const was = await keyOn(here.port, asks.thread_id);
        expect(was.key).toBeTruthy();
        await waitFor("the key on the other computer", async () => (await keyOn(there.port, asks.thread_id)).key === was.key, 15_000);
        const asked = here.store.message(asks.message_id)!;
        here.store.sendMessage({ project_id: asked.project_id, reply_to: asks.message_id, author: asked.author, body: "Still indexing the harbor files." } as never);
        await waitFor("the progress heard there", async () => (await keyOn(there.port, asks.thread_id)).last !== was.last, 15_000);
        expect((await keyOn(there.port, asks.thread_id)).key).toBe(was.key);
        const [, second] = here.store.questionsOf(asks.message_id);
        const save = (revision: number, value: Json | null) => here.store.savePicks(asks.message_id, [{ key: second!.key, revision, answer: value as never }]);
        save(second!.revision, answer(second!.key, second!.prompt, second!.choices[0]!.label));
        await waitFor("the pick heard there", async () => (await keyOn(there.port, asks.thread_id)).key !== was.key, 15_000);
        save(second!.revision + 1, null);
      }
      // After an answer sent on Laptop, and a thread deleted on Studio: each index still the queue's, on both computers,
      // the answered question gone from both once the other computer has heard.
      const [first] = laptop.store.questionsOf(onLaptop.message_id);
      laptop.store.savePicks(onLaptop.message_id, [{ key: first!.key, revision: first!.revision, answer: answer(first!.key, first!.prompt, first!.choices[0]!.label) }]);
      laptop.store.sendReply(onLaptop.message_id, { idempotency_key: "index-answer", questions: [{ key: first!.key, revision: first!.revision + 1 }] });
      studio.store.deleteThread(another.thread_id);
      for (const port of [studio.port, laptop.port]) {
        await waitFor("both changes heard", async () => (await merged(port)).length === 3, 15_000);
        expect(await indexMatchesQueue(port)).toBe(3);
        expect((await get(port, "/api/inbox/decisions?machines=1&queue=1&summary=1")).decisions.some((d: Json) => d.id === `${onLaptop.message_id}/${first!.key}`)).toBe(false);
      }
    } finally {
      studio.stop();
      laptop.stop();
    }
  });

  test("the other computer's folder does not answer: its thread opens here at once, says so, and has its repo once the folder answers", async () => {
    let answer = () => {};
    const folder = new Promise<void>((done) => (answer = done));
    const studio = await start(dataDir("studio-thread-repo"));
    const laptop = await startInboxServer({ dataDir: dataDir("laptop-thread-repo"), binaryPath: null, phones: false, tailscale: scriptedTailscale(), readProjectRepo: async () => (await folder, { display: "acme/harbor", host: "github.com" }) });
    try {
      const offered = (await (await fetch(`${at(laptop.port)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
      expect((await fetch(`${at(studio.port)}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: at(laptop.port), back: at(studio.port) }) })).status).toBe(201);
      const laptopId = (JSON.parse(readFileSync(join(root, "studio-thread-repo", "inbox", "machines.json"), "utf8")) as Json).links[0].id as string;
      const first = await ask(laptop, "ses_laptop_thread");
      const asked = laptop.store.message(first.message_id)!;
      laptop.store.sendMessage({ project_id: asked.project_id, reply_to: asked.id, author: asked.author, body: "Fixed in #7.", from_project: { name: "tide", root: join(root, "tide") } } as never);
      const read = async () => (await get(studio.port, `/api/inbox/m/${laptopId}/threads/${first.thread_id}`)).thread as Json;
      const started = performance.now();
      expect((await read()).repos_pending).toBe(true);
      expect(performance.now() - started).toBeLessThan(1_500);
      answer();
      await waitFor("the repos on Studio", async () => !(await read()).repos_pending, 15_000);
      expect((await read()).messages.at(-1).from_project.repo).toEqual({ display: "acme/harbor", host: "github.com" });
    } finally {
      answer();
      studio.stop();
      laptop.stop();
    }
  });

  test("the other computer's folder does not answer: its card comes at once without its repo, and again with it once the repo is found", async () => {
    let answer = () => {};
    const folder = new Promise<void>((done) => (answer = done));
    const studio = await start(dataDir("studio-repo"));
    const laptop = await startInboxServer({ dataDir: dataDir("laptop-repo"), binaryPath: null, phones: false, tailscale: scriptedTailscale(), readProjectRepo: async () => (await folder, { display: "acme/harbor", host: "github.com" }) });
    try {
      const offered = (await (await fetch(`${at(laptop.port)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
      expect((await fetch(`${at(studio.port)}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: at(laptop.port), back: at(studio.port) }) })).status).toBe(201);
      const onLaptop = await ask(laptop, "ses_laptop_repo");
      const card = async () => ((await get(studio.port, `/api/inbox/decisions?machines=1&counts=1&fresh=1&thread=${onLaptop.thread_id}`)).decisions as Json[])[0];
      const key = async () => ((await get(studio.port, "/api/inbox/threads?machines=1")).sections as Json[]).flatMap((s) => s.threads as Json[]).find((row) => row.thread_id === onLaptop.thread_id)?.decide_key as string | undefined;
      await waitFor("Laptop's question on Studio", async () => !!(await card()) && !!(await key()), 15_000);
      expect((await card())!.thread.project.repo).toBeNull();
      const was = await key();
      answer();
      await waitFor("the key moved on Studio", async () => (await key()) !== was, 15_000);
      expect((await card())!.thread.project.repo).toEqual({ display: "acme/harbor", host: "github.com" });
    } finally {
      answer();
      studio.stop();
      laptop.stop();
    }
  });

  test("Skip on a card of the other computer's thread closes it there with no reply, the other card stays open, and Undo opens it again", async () => {
    const dataStudio = dataDir("studio-skip");
    const dataLaptop = dataDir("laptop-skip");
    const studio = await start(dataStudio);
    const laptop = await start(dataLaptop);
    try {
      const offered = (await (await fetch(`${at(laptop.port)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
      expect((await fetch(`${at(studio.port)}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: at(laptop.port), back: at(studio.port) }) })).status).toBe(201);
      const laptopId = (JSON.parse(readFileSync(join(dataStudio, "inbox", "machines.json"), "utf8")) as Json).links[0].id as string;
      await waitFor("Laptop's list on Studio", async () => ((await get(studio.port, "/api/inbox/machines")).machines as Json[]).some((m) => m.id === laptopId && m.marks?.includes("decisions")), 15_000);
      const onLaptop = await ask(laptop, "ses_laptop");
      const [q1, q2] = (await get(laptop.port, `/api/inbox/threads/${onLaptop.thread_id}`)).thread.messages.find((m: Json) => m.id === onLaptop.message_id).questions as Json[];
      const far = `/api/inbox/m/${laptopId}/messages/${onLaptop.message_id}/picks`;
      const skip = { v: 1, key: q1!.key, kind: "single", prompt: q1!.prompt, selected: [], skipped: true };
      expect((await press(studio.port, far, { unsent_only: true, skip_now: true, questions: [{ key: q1!.key, revision: 0, answer: skip }] })).status).toBe(200);
      const there = (key: string) => question(laptop, onLaptop.thread_id, onLaptop.message_id, key);
      expect([(await there(q1!.key)).state, (await there(q1!.key)).sent_reply_id, (await there(q2!.key)).state]).toEqual(["sent", null, "open"]);
      expect(laptop.store.threadMessageIds(onLaptop.thread_id).map((id) => laptop.store.message(id)!).filter((m) => m.author.kind === "person")).toEqual([]);
      expect(laptop.store.pendingReplies("ses_laptop")).toEqual([]);
      // Undo: no answer, without unsent_only.
      expect((await press(studio.port, far, { questions: [{ key: q1!.key, revision: 1, answer: null }] })).status).toBe(200);
      expect((await there(q1!.key)).state).toBe("open");
    } finally {
      studio.stop();
      laptop.stop();
    }
  }, 120_000);

  test("a held Send whose held pick is refused there is refused with it: the agent never reads an answer made there instead", async () => {
    const dataStudio = dataDir("studio-collide");
    const dataLaptop = dataDir("laptop-collide");
    const studio = await start(dataStudio);
    let laptop = await start(dataLaptop);
    try {
      const offered = (await (await fetch(`${at(laptop.port)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
      const linked = await fetch(`${at(studio.port)}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: at(laptop.port), back: at(studio.port) }) });
      expect(linked.status).toBe(201);
      const laptopId = (JSON.parse(readFileSync(join(dataStudio, "inbox", "machines.json"), "utf8")) as Json).links[0].id as string;
      await waitFor("Laptop's list on Studio", async () => ((await get(studio.port, "/api/inbox/machines")).machines as Json[]).find((m) => m.id === laptopId)?.marks?.includes("decisions") === true, 15_000);
      const onLaptop = await ask(laptop, "ses_collide");
      await waitFor("Laptop's decisions on Studio", async () => (await merged(studio.port)).filter((d) => d.machine === laptopId).length === 2, 15_000);
      const [q] = (await merged(studio.port)).filter((d) => d.machine === laptopId);
      const prompt = "Ship the new search index tonight?";
      const far = `/api/inbox/m/${laptopId}`;
      const onLaptopNow = () => question(laptop, onLaptop.thread_id, onLaptop.message_id, q!.key);

      // Studio's window holds q at revision r. On Laptop's own window the person picks B (q at r + 1 there).
      expect((await press(laptop.port, `/api/inbox/messages/${onLaptop.message_id}/picks`, { unsent_only: true, questions: [{ key: q!.key, revision: q!.revision, answer: answer(q!.key, prompt, "No, wait for Monday") }] })).status).toBe(200);
      expect((await onLaptopNow()).revision).toBe(q!.revision + 1);
      const seen = (await get(studio.port, `${far}/threads/${onLaptop.thread_id}`)).cursor as number;

      // Laptop away. In Studio's window the person picks A (held, at r), then Send names q at the revision that pick
      // makes there (r + 1, farThread.ts), held behind it.
      laptop.stop();
      await waitFor("Laptop offline on Studio", async () => ((await get(studio.port, "/api/inbox/machines")).machines as Json[]).find((m) => m.id === laptopId)?.state === "offline", 30_000);
      const heldPick = await press(studio.port, `${far}/messages/${onLaptop.message_id}/picks`, { unsent_only: true, questions: [{ key: q!.key, revision: q!.revision, answer: answer(q!.key, prompt, "Yes, tonight") }] });
      expect(heldPick.status).toBe(202);
      const pickKey = ((await heldPick.json()) as Json).outbox.key as string;
      const send = await press(studio.port, `${far}/messages/${onLaptop.message_id}/reply`, { words: "", seen_through_seq: seen, questions: [{ key: q!.key, revision: q!.revision + 1 }] });
      expect(send.status).toBe(202);
      const sendKey = ((await send.json()) as Json).outbox.key as string;

      // Laptop back: the pick is refused (q moved on there), and the Send with it, never sent: no reply on Laptop,
      // q still B there and not sent, and Studio's window is told both did not land (its Send's Try again).
      laptop = await start(dataLaptop);
      await waitFor("Studio's outbox settled", async () => ((await get(studio.port, "/api/inbox/outbox")).waiting as Json[]).length === 0, 45_000);
      const notices = (await get(studio.port, "/api/inbox/outbox")).notices as Json[];
      const told = (key: string) => notices.filter((n) => n.key === key).map((n) => [n.state, n.notice?.kind]);
      expect([told(pickKey), told(sendKey)]).toEqual([[["refused", "refused"]], [["refused", "refused"]]]);
      expect([(await onLaptopNow()).state, (await onLaptopNow()).answer?.selected]).toEqual(["picked", ["No, wait for Monday"]]);
      const replies = () => laptop.store.threadMessageIds(onLaptop.thread_id).map((id) => laptop.store.message(id)!).filter((m) => m.author.kind === "person");
      expect(replies()).toHaveLength(0);

      // Try again shows q again with B (it sends nothing); the person keeps B and presses Send: a new key, from the
      // thread as it is now there. It goes.
      const now = await get(studio.port, `${far}/threads/${onLaptop.thread_id}`);
      const again = await press(studio.port, `${far}/messages/${onLaptop.message_id}/reply`, { words: "", from_card: true, seen_through_seq: now.cursor, questions: [{ key: q!.key, revision: q!.revision + 1 }] });
      expect(again.status).toBe(200);
      expect(replies()).toHaveLength(1);
      // Sent from a card: the look on Laptop reaches the question, not the reply.
      expect(replies()[0]!.read_to).toBe(onLaptop.message_id);
      expect((await onLaptopNow()).state).toBe("sent");
    } finally {
      studio.stop();
      laptop.stop();
    }
  }, 180_000);

  test("a file's verdict held with its comment: the comment lands first and goes with it; a comment refused there keeps its verdict from going", async () => {
    const dataStudio = dataDir("studio-verdict");
    const dataLaptop = dataDir("laptop-verdict");
    const studio = await start(dataStudio);
    let laptop = await start(dataLaptop);
    try {
      const offered = (await (await fetch(`${at(laptop.port)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
      expect((await fetch(`${at(studio.port)}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: at(laptop.port), back: at(studio.port) }) })).status).toBe(201);
      const laptopId = (JSON.parse(readFileSync(join(dataStudio, "inbox", "machines.json"), "utf8")) as Json).links[0].id as string;
      const state = async () => ((await get(studio.port, "/api/inbox/machines")).machines as Json[]).find((m) => m.id === laptopId)?.state;
      await waitFor("Laptop on Studio", async () => (await state()) === "online", 15_000);

      const client = new Client({ name: "inbox-decisions-linked-test", version: "1.0.0" });
      await client.connect(new StreamableHTTPClientTransport(new URL(`${at(laptop.port)}/mcp`)));
      clients.push(client);
      const project = join(root, "harbor-verdict");
      mkdirSync(project, { recursive: true });
      const gated = async (name: string) => {
        writeFileSync(join(project, name), "# Billing retry\n\nFour tries.\n");
        const sent = await client.callTool({ name: "send_message", arguments: { project_path: project, agent_session: "ses_verdict", agent_host: "claude-code", body: "The spec is ready.", approval: name } });
        expect(sent.isError).toBeFalsy();
        const { message_id, attachments } = sent.structuredContent as { message_id: string; attachments: { id: string }[] };
        return { message: message_id, file: attachments[0]!.id, sha256: laptop.store.message(message_id)!.attachments![0]!.sent_sha256 };
      };
      const [good, bad] = [await gated("spec.md"), await gated("plan.md")];
      const comment = (file: string, id: string, text: string) => ({ attachment_id: file, version: "current", annotation: { id, type: "COMMENT", originalText: "Four tries", text, blockId: "b1", startOffset: 0, endOffset: 10, createdA: 0 } });
      // The second file's comment is sent from Laptop's own window; Studio still has it as waiting.
      expect((await press(laptop.port, "/api/inbox/annotations", comment(bad.file, "ann_bad", "Make it five"))).status).toBe(200);
      expect((await press(laptop.port, `/api/inbox/messages/${bad.message}/reply`, { words: "One note.", questions: [], annotation_ids: ["ann_bad"] })).status).toBe(200);
      const people = (of: { message: string }) => laptop.store.threadMessageIds(laptop.store.message(of.message)!.thread_id).map((id) => laptop.store.message(id)!).filter((m) => m.author.kind === "person");
      expect(people(bad)).toHaveLength(1);

      const seen = async (of: typeof good) => (await get(studio.port, `/api/inbox/m/${laptopId}/threads/${laptop.store.message(of.message)!.thread_id}`)).cursor as number;
      const [goodSeen, badSeen] = [await seen(good), await seen(bad)];
      laptop.stop();
      await waitFor("Laptop offline on Studio", async () => (await state()) === "offline", 30_000);
      const far = `/api/inbox/m/${laptopId}`;
      const hold = async (path: string, body: Json) => {
        const answered = await press(studio.port, `${far}${path}`, body);
        expect(answered.status).toBe(202);
        return ((await answered.json()) as Json).outbox.key as string;
      };
      const verdict = (of: typeof good, id: string, seen_through_seq: number) => hold(`/messages/${of.message}/reply`, { words: "I am asking for changes.", questions: [], seen_through_seq, feedback: "Make it six", annotation_ids: [id], attachment_verdict: { attachment_id: of.file, sha256: of.sha256, verdict: "changes_requested" } });
      const refused = [await hold("/annotations", comment(bad.file, "ann_bad", "Make it six")), await verdict(bad, "ann_bad", badSeen)];
      await hold("/annotations", comment(good.file, "ann_good", "Make it six"));
      await verdict(good, "ann_good", goodSeen);

      laptop = await start(dataLaptop);
      await waitFor("Studio's outbox settled", async () => ((await get(studio.port, "/api/inbox/outbox")).waiting as Json[]).length === 0, 45_000);
      const notices = (await get(studio.port, "/api/inbox/outbox")).notices as Json[];
      expect(notices.map((n) => [n.key, n.notice.kind, n.answer?.code]).sort()).toEqual(refused.map((key) => [key, "refused", "annotation_closed"]).sort());
      expect(people(bad)).toHaveLength(1);
      expect(people(good)).toHaveLength(1);
      expect(laptop.store.message(good.message)!.attachments).toHaveLength(1);
      expect(JSON.stringify(people(good)[0])).toContain("Make it six");
    } finally {
      studio.stop();
      laptop.stop();
    }
  }, 180_000);

  test("a phone never reaches the routes a linked computer's window uses for decision mode", async () => {
    const { doorRouteOf } = await import("./inbox-devices");
    expect(doorRouteOf("GET", "decisions", false)).toBeNull();
    expect(doorRouteOf("GET", "decisions", true)?.windowPath).toBe("/api/inbox/decisions");
    // A thread's comment drafts are on no door: a reason stays on the Inbox it was typed on.
    for (const method of ["GET", "POST"] as const) for (const machine of [false, true]) expect(doorRouteOf(method, "threads/msg_01JZ0000000000000000000000/comment-draft", machine)).toBeNull();
  });
});

/** The names of the frames a window's stream carries, read as they come. */
function frameNames(response: Response) {
  const names: string[] = [];
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const done = (async () => {
    for (;;) {
      const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      let cut: number;
      while ((cut = buffer.indexOf("\n\n")) >= 0) {
        const event = /^event: (.+)$/m.exec(buffer.slice(0, cut))?.[1];
        buffer = buffer.slice(cut + 2);
        if (event) names.push(event);
      }
    }
  })();
  return { names, stop: async () => (await reader.cancel().catch(() => {}), await done) };
}

describe("coordinators on a linked computer", () => {
  const dirs: string[] = [];
  const envWas = { sandbox: process.env.PLANNOTATOR_TEST_SANDBOX, home: process.env.HOME, experimental: process.env.PLANNOTATOR_EXPERIMENTAL, data: process.env.PLANNOTATOR_DATA_DIR };
  let root = "";
  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-coordinators-linked-")));
    dirs.push(root);
    process.env.PLANNOTATOR_TEST_SANDBOX = root;
    process.env.HOME = join(root, "home");
    process.env.PLANNOTATOR_DATA_DIR = join(root, "config");
    delete process.env.PLANNOTATOR_EXPERIMENTAL;
    mkdirSync(process.env.HOME, { recursive: true });
    mkdirSync(process.env.PLANNOTATOR_DATA_DIR, { recursive: true });
  });
  afterAll(() => {
    for (const [name, was] of [["PLANNOTATOR_TEST_SANDBOX", envWas.sandbox], ["HOME", envWas.home], ["PLANNOTATOR_EXPERIMENTAL", envWas.experimental], ["PLANNOTATOR_DATA_DIR", envWas.data]] as const) {
      if (was === undefined) delete process.env[name];
      else process.env[name] = was;
    }
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });
  const dataDir = (name: string) => {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "config.json"), "{}");
    return dir;
  };
  const start = (dir: string, coordinator?: boolean) => startInboxServer({ dataDir: dir, binaryPath: null, phones: false, tailscale: scriptedTailscale(), ...(coordinator === undefined ? {} : { coordinator }) });
  const at = (port: number) => `http://127.0.0.1:${port}`;
  const own = (port: number) => ({ Origin: at(port), "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json" });
  /** The window's coordinators read, with each linked computer's. */
  const listed = async (port: number) => {
    const res = await fetch(`${at(port)}/api/inbox/coordinators?machines=1`, { headers: own(port) });
    return res.status === 200 ? (((await res.json()) as Json).coordinators as Json[]) : null;
  };
  let keys = 0;
  /** A press in that Inbox's window: its Origin and page session, and the window's key for a write to another machine. */
  const press = (server: InboxServer, path: string, body: Json = {}) =>
    fetch(`${at(server.port)}${path}`, { method: "POST", headers: own(server.port), body: JSON.stringify({ serverSession: server.serverSession, idempotency_key: `window-coordinator-${++keys}`, ...body }) });
  /** A coordinator on that Inbox: a launched chat the person started, made one in its window, holding one agent's thread. */
  const coordinatorOn = async (server: InboxServer, name: string) => {
    const folder = join(root, `ledger-${name}`);
    mkdirSync(folder, { recursive: true });
    const project = server.store.ensureProject({ name: `ledger-${name}`, root: folder });
    const launch = `lch_${name}`;
    const chat = server.store.startPersonThread({
      project_id: project.id,
      body: "Keep the release moving.",
      to: { host: "claude-code", session: `launch:${launch}` },
      idempotency_key: `chat-${name}`,
      launch: { id: launch, agent: "claude-code", session_ref: null, folder, scratch: false, started_at: new Date().toISOString() },
    }).message;
    const worker = server.store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: `ses_worker_${name}`, name: "Claude Code" }, subject: "Fix the rounding", body: "Looking at the rounding in the ledger totals.", wakes: true }).message;
    const made = await press(server, "/api/inbox/coordinators", { thread_id: chat.thread_id, name: `Release ${name}` });
    expect(made.status).toBe(200);
    const id = ((await made.json()) as Json).coordinator.id as string;
    const agent = (body: Json) => fetch(`${at(server.port)}/api/inbox/coordinator`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ by: { host: "claude-code", session: `launch:${launch}` }, ...body }) });
    expect((await agent({ verb: "adopt", thread: worker.thread_id })).status).toBe(200);
    /** The worker's checklist of three, `done` of them done. */
    const steps = (done: number, waiting = false) =>
      server.store.setThreadSteps({
        thread_id: worker.thread_id,
        agent: { kind: "agent", host: "claude-code", session: `ses_worker_${name}`, name: "Claude Code" },
        steps: ["Find the rounding", "Fix it", "Test it"].map((step, i) => ({ step, status: i < done ? "done" : waiting && i === done ? "waiting" : "todo" })),
      });
    return { id, chat: chat.thread_id, worker: worker.thread_id, agent, steps };
  };

  test("a linked chat keeps the delivered turn, the agent's reply target and the person's selected quote in both directions", async () => {
    const studio = await start(dataDir("studio-chat"), true);
    const laptop = await start(dataDir("laptop-chat"), true);
    try {
      const offer = await press(laptop, "/api/inbox/machines/offer");
      const linked = await press(studio, "/api/inbox/machines/link", { link: ((await offer.json()) as Json).link, address: at(laptop.port), back: at(studio.port) });
      expect(linked.status).toBe(201);

      const check = async (owner: InboxServer, reader: InboxServer, name: string) => {
        const { chat, id } = await coordinatorOn(owner, name);
        const remote = async () => (await listed(reader.port))?.find((c) => c.id === id)?.machine;
        const machine = await waitFor("the other window lists the chat", remote, 15_000);
        const path = `/api/inbox/m/${machine}`;
        const root = owner.store.message(chat)!;
        const author = { kind: "agent" as const, host: "claude-code", session: root.to!.session, name: null };
        const tell = (reply_to: string, body: string) => owner.store.sendMessage({ project_id: root.project_id, author, reply_to, body, wakes: true }).message;
        const first = tell(chat, "The preview is ready.");
        const read = async () => (await (await fetch(`${at(reader.port)}${path}/threads/${chat}`, { headers: own(reader.port) })).json()) as Json;
        const send = async (target: string, words: string, quote?: { of: string; words: string }) => {
          const sent = await press(reader, `${path}/messages/${target}/reply`, { seen_through_seq: (await read()).cursor, words, quote });
          expect(sent.status).toBe(200);
          return ((await sent.json()) as Json).reply as { id: string };
        };
        const one = await send(first.id, "Check the phone.");
        const two = await send(first.id, "And dark mode.");
        for (const m of [one, two]) {
          const delivered = await fetch(`${at(owner.port)}${INBOX_BRIDGE_EVENT_PATH}`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${owner.token}` },
            body: JSON.stringify({ type: "delivered", id: m.id, host: author.host, session: author.session, together: 2 }),
          });
          expect(delivered.status).toBe(200);
        }
        const answer = tell(two.id, "Both look good.");
        const quoted = await send(answer.id, "Please share it.", { of: first.id, words: "preview" });

        const messages = (await read()).thread.messages as Json[];
        const byId = (id: string) => messages.find((m) => m.id === id);
        for (const m of [one, two]) expect(byId(m.id)?.delivery).toMatchObject({ session: author.session, together: 2 });
        expect(byId(answer.id)?.reply_to).toBe(two.id);
        expect(byId(quoted.id)).toMatchObject({ reply_to: answer.id, own_words: "Please share it.", quote: { of: first.id, words: "preview" } });
      };
      await check(laptop, studio, "laptop-chat");
      await check(studio, laptop, "studio-chat");
    } finally {
      studio.stop();
      laptop.stop();
    }
  }, 60_000);

  test("each window lists the other's coordinator with its computer, hears its changes, and its presses land there; off there, it is gone", async () => {
    const dataStudio = dataDir("studio");
    const dataLaptop = dataDir("laptop");
    const studio = await start(dataStudio, true);
    const laptop = await start(dataLaptop);
    /** Laptop's Settings row for the switch: its window's save. */
    const turnLaptop = async (on: boolean) => expect((await press(laptop, "/api/inbox/settings", { experimental: { coordinator: on } })).status).toBe(200);
    let stream: ReturnType<typeof frameNames> | null = null;
    try {
      const offered = (await (await fetch(`${at(laptop.port)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
      const linked = await fetch(`${at(studio.port)}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: at(laptop.port), back: at(studio.port) }) });
      expect(linked.status).toBe(201);
      const laptopId = (JSON.parse(readFileSync(join(dataStudio, "inbox", "machines.json"), "utf8")) as Json).links[0].id as string;
      const studioId = (JSON.parse(readFileSync(join(dataLaptop, "inbox", "machines.json"), "utf8")) as Json).links[0].id as string;
      const takes = async (port: number, id: string) => ((await (await fetch(`${at(port)}/api/inbox/machines`)).json()) as Json).machines.find((m: Json) => m.id === id)?.marks?.includes("coordinators") === true;
      await waitFor("Laptop's list on Studio", () => takes(studio.port, laptopId), 15_000);
      await waitFor("Studio's list on Laptop", () => takes(laptop.port, studioId), 15_000);
      stream = frameNames(await fetch(`${at(studio.port)}/api/inbox/events?window=w-coordinators-linked&machines=1`, { headers: { "Sec-Fetch-Site": "same-origin" } }));
      await waitFor("Studio's window stream", () => stream!.names.includes("hello"));
      await turnLaptop(true);

      // A coordinator on each computer: each window lists its own, then the other's, named by computer, each once.
      const onLaptop = await coordinatorOn(laptop, "laptop");
      const onStudio = await coordinatorOn(studio, "studio");
      const shape = (list: Json[] | null) => (list ?? []).map((c) => [c.id, c.machine ?? null, c.thread_id, c.managed.map((m: Json) => m.thread_id)]);
      await waitFor("both ways", async () => (await listed(studio.port))?.length === 2 && (await listed(laptop.port))?.length === 2, 15_000);
      expect(shape(await listed(studio.port))).toEqual([
        [onStudio.id, null, onStudio.chat, [onStudio.worker]],
        [onLaptop.id, laptopId, onLaptop.chat, [onLaptop.worker]],
      ]);
      expect(shape(await listed(laptop.port))).toEqual([
        [onLaptop.id, null, onLaptop.chat, [onLaptop.worker]],
        [onStudio.id, studioId, onStudio.chat, [onStudio.worker]],
      ]);

      // Each worker's step count and whether it needs the person reach the other window and follow a change
      // there, with Grid off on both. (The switch turned on while the other is quiet: inbox-coordinator-steps-redial.test.ts.)
      const progress = async (server: InboxServer, thread: string) => {
        const list = (await (await fetch(`${at(server.port)}/api/inbox/threads?archived=exclude&snoozed=exclude&machines=1&grid=1`, { headers: own(server.port) })).json()) as Json;
        const row = (list.sections as Json[]).flatMap((section) => section.threads as Json[]).find((r) => r.thread_id === thread);
        return row?.steps_progress ? `${row.steps_progress.done}/${row.steps_progress.total}${row.steps_waiting ? " waiting" : ""}` : null;
      };
      onLaptop.steps(1, true);
      onStudio.steps(2, true);
      await waitFor("Laptop's worker's steps on Studio", async () => (await progress(studio, onLaptop.worker)) === "1/3 waiting", 15_000);
      await waitFor("Studio's worker's steps on Laptop", async () => (await progress(laptop, onStudio.worker)) === "2/3 waiting", 15_000);
      onLaptop.steps(2);
      await waitFor("a step done on Laptop, on Studio", async () => (await progress(studio, onLaptop.worker)) === "2/3", 15_000);

      // A change on Laptop (its coordinator's summary) reaches Studio's window: its stream says so and the read has it.
      const heard = stream.names.filter((name) => name === "coordinators").length;
      expect((await onLaptop.agent({ verb: "summary", text: "Rounding fix is in review." })).status).toBe(200);
      await waitFor("Studio's window told", () => stream!.names.filter((name) => name === "coordinators").length > heard, 15_000);
      await waitFor("the summary on Studio", async () => (await listed(studio.port))?.find((c) => c.id === onLaptop.id)?.summary?.text === "Rounding fix is in review.", 15_000);

      // A press in Studio's window on Laptop's coordinator goes to Laptop and lands there, never here.
      const saved = await press(studio, `/api/inbox/m/${laptopId}/coordinators/${onLaptop.id}/instructions`, { instructions: "Propose first." });
      expect(saved.status).toBe(200);
      expect(((await saved.json()) as Json).coordinator.instructions.text).toBe("Propose first.");
      expect((await listed(laptop.port))!.find((c) => c.id === onLaptop.id)?.instructions?.text).toBe("Propose first.");
      expect(readFileSync(join(dataStudio, "inbox", "coordinators.json"), "utf8")).not.toContain(onLaptop.id);
      // An agent's bare call through the forward is refused, and nothing changes there.
      const bare = await fetch(`${at(studio.port)}/api/inbox/m/${laptopId}/coordinators/${onLaptop.id}/end`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ idempotency_key: "bare-end" }) });
      expect(bare.status).toBe(403);
      expect((await listed(laptop.port))!.find((c) => c.id === onLaptop.id)?.ended_at ?? null).toBeNull();
      // An agent's bare read of Laptop's coordinators through Studio's forward is refused, as Studio's own route refuses it.
      const read = await fetch(`${at(studio.port)}/api/inbox/m/${laptopId}/coordinators`);
      expect([read.status, ((await read.json()) as Json).coordinators]).toEqual([404, undefined]);

      // Laptop's switch turned off in its Settings: Studio's window is told and no longer lists its coordinator; on
      // again, it comes back. Studio's own switch never moved.
      const before = stream.names.filter((name) => name === "coordinators").length;
      await turnLaptop(false);
      await waitFor("Studio's window told of Laptop's switch", () => stream!.names.filter((name) => name === "coordinators").length > before, 15_000);
      await waitFor("Laptop's coordinator gone from Studio", async () => shape(await listed(studio.port)).length === 1, 15_000);
      expect(shape(await listed(studio.port))).toEqual([[onStudio.id, null, onStudio.chat, [onStudio.worker]]]);
      await turnLaptop(true);
      await waitFor("Laptop's coordinator back on Studio", async () => (await listed(studio.port))?.some((c) => c.id === onLaptop.id && c.machine === laptopId), 15_000);

      // Ended from Studio's window: gone from both windows' lists of live ones there.
      expect((await press(studio, `/api/inbox/m/${laptopId}/coordinators/${onLaptop.id}/end`)).status).toBe(200);
      await waitFor("ended on Studio", async () => !(await listed(studio.port))?.some((c) => c.id === onLaptop.id), 15_000);
    } finally {
      await stream?.stop();
      studio.stop();
      laptop.stop();
    }
  }, 120_000);
});

/**
 * A linked computer's coordinator folds its snoozed and archived workers here as it does there. Its own window reads
 * them in `snoozed` and `coordinator_rows`; this window's read brings the far ones in the same two lists, each named by
 * its computer, so opening one goes there. A snoozed worker's question is answered in place: the decisions read asks for
 * it by its worker id there (a machine's window read), and the person's snooze there stays.
 *
 * What this catches: a far coordinator's archived worker missing from `coordinator_rows` (its fold loses it), or its
 * snoozed worker missing from `snoozed`, either way; a far row without its computer (opening it goes to the wrong
 * Inbox); a far snoozed worker's question missing from the decisions read when asked for, listed when not asked for,
 * or its snooze ended there by the read.
 */
describe("a linked coordinator's snoozed and archived workers", () => {
  const dirs: string[] = [];
  const clients: Client[] = [];
  const envWas = { sandbox: process.env.PLANNOTATOR_TEST_SANDBOX, home: process.env.HOME, experimental: process.env.PLANNOTATOR_EXPERIMENTAL, data: process.env.PLANNOTATOR_DATA_DIR };
  let root = "";
  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-coordinators-hidden-")));
    dirs.push(root);
    process.env.PLANNOTATOR_TEST_SANDBOX = root;
    process.env.HOME = join(root, "home");
    process.env.PLANNOTATOR_DATA_DIR = join(root, "config");
    delete process.env.PLANNOTATOR_EXPERIMENTAL;
    mkdirSync(process.env.HOME, { recursive: true });
    mkdirSync(process.env.PLANNOTATOR_DATA_DIR, { recursive: true });
  });
  afterAll(async () => {
    for (const client of clients.splice(0)) await client.close().catch(() => {});
    for (const [name, was] of [["PLANNOTATOR_TEST_SANDBOX", envWas.sandbox], ["HOME", envWas.home], ["PLANNOTATOR_EXPERIMENTAL", envWas.experimental], ["PLANNOTATOR_DATA_DIR", envWas.data]] as const) {
      if (was === undefined) delete process.env[name];
      else process.env[name] = was;
    }
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });
  const dataDir = (name: string) => {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "config.json"), "{}");
    return dir;
  };
  const at = (port: number) => `http://127.0.0.1:${port}`;
  const own = (port: number) => ({ Origin: at(port), "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json" });
  const read = async (port: number, path: string) => (await (await fetch(`${at(port)}${path}`, { headers: own(port) })).json()) as Json;
  /** The coordinator screen's list read: Grid's fields, archived and snoozed apart, with the held workers outside them. */
  const hidden = async (port: number) => {
    const list = await read(port, "/api/inbox/threads?machines=1&archived=exclude&snoozed=exclude&grid=1");
    const of = (rows: Json[] | undefined) => (rows ?? []).map((row) => [row.thread_id, row.machine ?? null]);
    return { snoozed: of(list.snoozed), outside: of(list.coordinator_rows) };
  };
  /** A coordinator on that Inbox holding two agents' threads: one archived there, one asking questions and snoozed there. */
  const coordinatorOn = async (server: InboxServer, name: string) => {
    const folder = join(root, `ledger-${name}`);
    mkdirSync(folder, { recursive: true });
    const project = server.store.ensureProject({ name: `ledger-${name}`, root: folder });
    const launch = `lch_${name}`;
    const chat = server.store.startPersonThread({
      project_id: project.id,
      body: "Keep the release moving.",
      to: { host: "claude-code", session: `launch:${launch}` },
      idempotency_key: `chat-${name}`,
      launch: { id: launch, agent: "claude-code", session_ref: null, folder, scratch: false, started_at: new Date().toISOString() },
    }).message;
    const archived = server.store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: `ses_done_${name}`, name: "Claude Code" }, subject: "Fix the rounding", body: "The rounding fix is merged.", wakes: true }).message;
    const client = new Client({ name: "inbox-coordinators-hidden-test", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${at(server.port)}/mcp`)));
    clients.push(client);
    const asked = await client.callTool({ name: "send_message", arguments: { project_path: folder, agent_session: `ses_ask_${name}`, agent_host: "claude-code", subject: "Ship the harbor search index?", body: QUESTIONS } });
    expect(asked.isError).toBeFalsy();
    const snoozed = (asked.structuredContent as { thread_id: string }).thread_id;
    const made = await fetch(`${at(server.port)}/api/inbox/coordinators`, { method: "POST", headers: own(server.port), body: JSON.stringify({ serverSession: server.serverSession, thread_id: chat.thread_id, name: `Release ${name}` }) });
    expect(made.status).toBe(200);
    const agent = (body: Json) => fetch(`${at(server.port)}/api/inbox/coordinator`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ by: { host: "claude-code", session: `launch:${launch}` }, ...body }) });
    for (const thread of [archived.thread_id, snoozed]) expect((await agent({ verb: "adopt", thread })).status).toBe(200);
    server.store.resolveThread(archived.thread_id, true, "person");
    server.store.setSnooze(snoozed, new Date(Date.now() + 86_400_000).toISOString());
    return { archived: archived.thread_id, snoozed };
  };

  test("each window folds the other's coordinator's archived and snoozed workers, named by computer, and answers its snoozed worker's questions without ending the snooze there", async () => {
    const dataStudio = dataDir("studio");
    const dataLaptop = dataDir("laptop");
    const studio = await startInboxServer({ dataDir: dataStudio, binaryPath: null, phones: false, tailscale: scriptedTailscale(), coordinator: true });
    const laptop = await startInboxServer({ dataDir: dataLaptop, binaryPath: null, phones: false, tailscale: scriptedTailscale(), coordinator: true });
    try {
      const offered = (await (await fetch(`${at(laptop.port)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
      const linked = await fetch(`${at(studio.port)}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: at(laptop.port), back: at(studio.port) }) });
      expect(linked.status).toBe(201);
      const laptopId = (JSON.parse(readFileSync(join(dataStudio, "inbox", "machines.json"), "utf8")) as Json).links[0].id as string;
      const studioId = (JSON.parse(readFileSync(join(dataLaptop, "inbox", "machines.json"), "utf8")) as Json).links[0].id as string;
      const takes = async (port: number, id: string) => ((await (await fetch(`${at(port)}/api/inbox/machines`)).json()) as Json).machines.find((m: Json) => m.id === id)?.marks?.includes("coordinators") === true;
      await waitFor("Laptop's list on Studio", () => takes(studio.port, laptopId), 15_000);
      await waitFor("Studio's list on Laptop", () => takes(laptop.port, studioId), 15_000);

      const onLaptop = await coordinatorOn(laptop, "laptop");
      const onStudio = await coordinatorOn(studio, "studio");
      // A merged read names every row by its computer, this one's own included (each link is named by the other's id).
      const holds = (seen: { snoozed: unknown[][]; outside: unknown[][] }, worker: { archived: string; snoozed: string }, machine: string) =>
        seen.outside.some(([id, m]) => id === worker.archived && m === machine) && seen.snoozed.some(([id, m]) => id === worker.snoozed && m === machine);
      // Each coordinator's own window: its archived worker outside the sections, its snoozed one in `snoozed`.
      expect(holds(await hidden(laptop.port), onLaptop, laptopId)).toBe(true);
      expect(holds(await hidden(studio.port), onStudio, studioId)).toBe(true);

      // Studio's window: Laptop's archived and snoozed workers, named with Laptop.
      await waitFor("Laptop's hidden workers on Studio", async () => holds(await hidden(studio.port), onLaptop, laptopId), 15_000);
      // And the other way: Laptop's window has Studio's, named with Studio.
      await waitFor("Studio's hidden workers on Laptop", async () => holds(await hidden(laptop.port), onStudio, studioId), 15_000);

      // Laptop's snoozed worker's questions: in Studio's decisions read when the window asks for that worker, not otherwise.
      const decisionsOf = async (worker?: string) => {
        const body = await read(studio.port, `/api/inbox/decisions?machines=1${worker ? `&worker=${worker}` : ""}`);
        return { threads: (body.decisions as Json[]).filter((d) => d.thread.id === onLaptop.snoozed).map((d) => d.machine), snoozed: (body.snoozed_workers ?? []) as string[] };
      };
      expect((await decisionsOf()).threads).toEqual([]);
      await waitFor("Laptop's snoozed worker's questions on Studio", async () => (await decisionsOf(onLaptop.snoozed)).threads.length === 2, 15_000);
      expect(await decisionsOf(onLaptop.snoozed)).toEqual({ threads: [laptopId, laptopId], snoozed: [onLaptop.snoozed] });
      // A read that does not ask for it (another window, an agent) still leaves it out, though Laptop gave it once.
      expect(await decisionsOf()).toEqual({ threads: [], snoozed: [] });
      expect(((await (await fetch(`${at(studio.port)}/api/inbox/decisions?machines=1&worker=${onLaptop.snoozed}`)).json()) as Json).decisions.filter((d: Json) => d.thread.id === onLaptop.snoozed)).toEqual([]);
      // The read ended nothing there: the person's snooze on Laptop stays.
      expect(laptop.store.snoozedThreads().has(onLaptop.snoozed)).toBe(true);
      expect((await hidden(laptop.port)).snoozed).toContainEqual([onLaptop.snoozed, laptopId]);
      // An agent's bare read through Studio's forward never reaches the snoozed worker's questions.
      const bareAnswer = await fetch(`${at(studio.port)}/api/inbox/m/${laptopId}/decisions?worker=${onLaptop.snoozed}`);
      expect(bareAnswer.status).toBe(200);
      const bare = (await bareAnswer.json()) as Json;
      expect(Array.isArray(bare.decisions)).toBe(true);
      expect((bare.decisions as Json[]).filter((d) => d.thread.id === onLaptop.snoozed)).toEqual([]);
    } finally {
      studio.stop();
      laptop.stop();
    }
  }, 120_000);
});
