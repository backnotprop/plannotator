/**
 * A thread's canvas across linked computers (mark `canvas`), on two real Inboxes linked both ways. The canvas lives
 * with its thread: a window on the other computer reads and saves it through the forward and the door, a save held
 * in the outbox while that computer is away lands once when it is back, the canvas's frames reach the other computer's
 * windows, and a drawing job there is answered from a window here. Starts two Inboxes: CI runs it.
 *
 * What this catches: a far save landing here instead of there, or a partial save dropping what it did not name; a
 * far read or a picture's file not reaching the thread's computer; an agent's change there not reaching the windows
 * here (or arriving without its machine, so the window reads the wrong Inbox); a drawing job there that no window
 * here can answer; a save while that computer is away lost instead of held and applied once; either direction
 * working without the other.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { startInboxServer } from "./inbox";
import { waitFor } from "../../tests/helpers/inbox-world";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

type Json = Record<string, any>;

/** A `tailscale` stand-in that keeps a serve config (as inbox-artifact-pins-machines.test.ts does). */
function scriptedTailscale(): TailscaleRunner {
  const serve = new Map<number, string>();
  return (args) => {
    const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
    if (args[1] === "status") {
      if (serve.size === 0) return ok("{}");
      const TCP = Object.fromEntries([...serve.keys()].map((p) => [String(p), { HTTPS: true }]));
      const Web = Object.fromEntries([...serve].map(([p, proxy]) => [`laptop.tail0000.ts.net:${p}`, { Handlers: { "/": { Proxy: proxy } } }]));
      return ok(JSON.stringify({ TCP, Web }));
    }
    const httpsPort = Number(/--https=(\d+)/.exec(args.join(" "))![1]);
    if (args.includes("off")) {
      serve.delete(httpsPort);
      return ok();
    }
    serve.set(httpsPort, args.at(-1)!);
    return ok(`Available within your tailnet:\n\nhttps://laptop.tail0000.ts.net:${httpsPort}/\n|-- proxy ${args.at(-1)}\n`);
  };
}

function thread(store: InboxStore, label: string): string {
  const project = store.ensureProject({ name: label, root: `/work/${label}` });
  return store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: `ses_${label}`, name: "Claude Code" }, thread: label, subject: label, body: "Sketch the flow" }).message.thread_id;
}

/** One box as Excalidraw draws it: what a window's save names. */
function box(id: string, x: number, version = 1): Json {
  return { id, type: "rectangle", x, y: 0, width: 120, height: 60, angle: 0, strokeColor: "#1e1e1e", backgroundColor: "transparent", fillStyle: "solid", strokeWidth: 2, strokeStyle: "solid", roughness: 1, opacity: 100, groupIds: [], frameId: null, roundness: null, seed: 1, version, versionNonce: version, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false };
}
const scene = (elements: Json[]) => ({ type: "excalidraw", version: 2, source: "test", elements, appState: {}, files: {} });

describe("a thread's canvas across linked computers", () => {
  const dirs: string[] = [];
  const sandboxWas = process.env.PLANNOTATOR_TEST_SANDBOX;
  beforeAll(() => {
    process.env.PLANNOTATOR_TEST_SANDBOX = "1";
  });
  afterAll(() => {
    if (sandboxWas === undefined) delete process.env.PLANNOTATOR_TEST_SANDBOX;
    else process.env.PLANNOTATOR_TEST_SANDBOX = sandboxWas;
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });
  const scratch = (prefix: string) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
    dirs.push(dir);
    return dir;
  };
  const start = (dataDir: string, ahead = 0) => startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale: scriptedTailscale(), storeNow: () => new Date(Date.now() + ahead) });
  const at = (port: number) => `http://127.0.0.1:${port}`;
  const get = async (port: number, path: string) => (await (await fetch(`${at(port)}${path}`)).json()) as Json;
  const post = async (port: number, path: string, body: Json) => {
    const health = await get(port, "/api/inbox/health");
    return fetch(`${at(port)}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ serverSession: health.serverSession, ...body }) });
  };
  let keys = 0;
  /** A window's save of another computer's thread: through the forward, keyed, only what changed. */
  const saveThere = (port: number, machine: string, threadId: string, elements: Json[], have: number) =>
    post(port, `/api/inbox/m/${machine}/threads/${threadId}/canvas`, { idempotency_key: `window-canvas-${++keys}`, scene: scene(elements), have, partial: true, window: "cw_testwindow" });
  /** An agent on that computer, through its `plannotator inbox canvas` route. */
  const agent = (port: number, body: Json) =>
    fetch(`${at(port)}/api/inbox/canvas/agent`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, by: { host: "claude-code", session: "ses_canvas_agent", name: "Claude Code" } }) });
  /** Every frame a window of this Inbox hears (`machines=1`: its linked computers' too), as they come. */
  const listen = (port: number) => {
    const frames: { event: string; data: Json }[] = [];
    const stop = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`${at(port)}/api/inbox/events?machines=1`, { signal: stop.signal });
        const decoder = new TextDecoder();
        let buffer = "";
        for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
          buffer += decoder.decode(chunk, { stream: true });
          let cut: number;
          while ((cut = buffer.indexOf("\n\n")) >= 0) {
            const block = buffer.slice(0, cut);
            buffer = buffer.slice(cut + 2);
            const event = /^event: (.+)$/m.exec(block)?.[1];
            const data = /^data: (.+)$/m.exec(block)?.[1];
            if (!event || !data) continue;
            try {
              frames.push({ event, data: JSON.parse(data) as Json });
            } catch {
              // Not JSON: not a frame this test reads.
            }
          }
        }
      } catch {
        // Stopped.
      }
    })();
    return { frames, stop: () => stop.abort() };
  };
  const storedOn = async (port: number, threadId: string) => ((await get(port, `/api/inbox/threads/${threadId}/canvas`)).scene.elements as Json[]).map((e) => [e.id, e.x]);

  test("each computer's window draws on the other's thread: reads, saves, files, live changes and drawing jobs both ways; a save while it is away is held and lands once", async () => {
    const dataA = scratch("plannotator-canvas-linked-a-");
    const dataB = scratch("plannotator-canvas-linked-b-");
    const a = await start(dataA);
    let b = await start(dataB, 60_000);
    let hearA = listen(a.port);
    let hearB = listen(b.port);
    try {
      for (const port of [a.port, b.port]) expect((await post(port, "/api/inbox/settings", { canvas: { on: true } })).status).toBe(200);
      const offered = (await (await fetch(`${at(b.port)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
      const linked = await fetch(`${at(a.port)}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: at(b.port), back: at(a.port) }) });
      expect(linked.status).toBe(201);
      const bId = (JSON.parse(readFileSync(join(dataA, "inbox", "machines.json"), "utf8")) as Json).links[0].id as string;
      const aId = (JSON.parse(readFileSync(join(dataB, "inbox", "machines.json"), "utf8")) as Json).links[0].id as string;
      const onA = thread(a.store, "harbor");
      const onB = thread(b.store, "ledger");
      // Each says it has the canvas, so each window offers its pen on the other's threads.
      await waitFor("B's canvas mark on A", async () => ((await get(a.port, "/api/inbox/machines")).machines as Json[]).find((m) => m.id === bId)?.marks?.includes("canvas") === true, 20_000);
      await waitFor("A's canvas mark on B", async () => ((await get(b.port, "/api/inbox/machines")).machines as Json[]).find((m) => m.id === aId)?.marks?.includes("canvas") === true, 20_000);

      // A's window saves on B's thread: it lands on B only, and A reads it back through the forward.
      const saved = await saveThere(a.port, bId, onB, [box("box_one", 0), box("box_two", 300)], 0);
      expect(saved.status).toBe(200);
      expect(((await saved.json()) as Json).rev).toBe(1);
      expect(await storedOn(b.port, onB)).toEqual([["box_one", 0], ["box_two", 300]]);
      expect((await get(a.port, `/api/inbox/m/${bId}/threads/${onB}/canvas`)).rev).toBe(1);
      // A partial save names one thing; the other stays where it was.
      expect((await saveThere(a.port, bId, onB, [box("box_two", 340, 2)], 1)).status).toBe(200);
      expect(await storedOn(b.port, onB)).toEqual([["box_one", 0], ["box_two", 340]]);
      // A picture's file goes ahead of its save, and is read back through the forward.
      const file = { id: "file_harbor_1", mimeType: "image/png", dataURL: "data:image/png;base64,iVBORw0KGgo=", created: 1 };
      const sent = await fetch(`${at(a.port)}/api/inbox/m/${bId}/threads/${onB}/canvas/files?idempotency_key=files-1`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ files: { [file.id]: file } }) });
      expect(sent.status).toBe(200);
      expect((await get(a.port, `/api/inbox/m/${bId}/threads/${onB}/canvas/files/${file.id}`)).file).toEqual(file);
      expect(await get(a.port, `/api/inbox/threads/${onB}/canvas`)).toMatchObject({ code: "thread_not_found" });

      // B's agent changes B's canvas: A's windows hear it, said to be B's.
      expect((await agent(b.port, { thread_id: onB, base: 2, do: [{ add: "note", text: "From the agent on B" }] })).status).toBe(200);
      await waitFor("B's canvas frame on A", () => hearA.frames.some((f) => f.event === "canvas" && f.data.machine === bId && f.data.thread_id === onB && f.data.rev === 3), 15_000);

      // B's agent asks for a picture: a window on A draws it and answers through the forward.
      const asked = agent(b.port, { thread_id: onB, picture: true });
      await waitFor("B's drawing job on A", () => hearA.frames.some((f) => f.event === "canvas-job" && f.data.machine === bId && f.data.thread_id === onB), 7_000);
      const job = hearA.frames.find((f) => f.event === "canvas-job" && f.data.machine === bId)!.data;
      const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
      const answered = await fetch(`${at(a.port)}/api/inbox/m/${bId}/canvas/jobs/${job.id}?x=0&y=0&w=400&h=200&scale=1&idempotency_key=job-1`, { method: "POST", headers: { "Content-Type": "image/png" }, body: png });
      expect(answered.status).toBe(200);
      const pictured = (await (await asked).json()) as Json;
      expect(pictured.text).toMatch(/^Picture of the whole canvas: .+\.png/);
      expect(readFileSync(pictured.picture as string)).toEqual(Buffer.from(png));

      // No window open on A: A answers B's next drawing job at once, so B's agent is not kept waiting the job's 8 s.
      hearA.stop();
      // Its stream has gone on A's side too.
      await Bun.sleep(1_000);
      const started = Date.now();
      const unseen = (await (await agent(b.port, { thread_id: onB, picture: true })).json()) as Json;
      expect(Date.now() - started).toBeLessThan(4_000);
      // B falls back to the picture A's window drew a moment ago.
      expect(unseen.text).toMatch(/^Picture of the whole canvas: .+\.png/);
      hearA = listen(a.port);
      await Bun.sleep(200);

      // A save too large for the outbox to hold (one long stroke) goes at once while B is online, not refused.
      const stroke = { ...box("stroke_long", 900), type: "freedraw", points: Array.from({ length: 12_000 }, (_, i) => [i * 1.123456789, i * 2.987654321]) };
      const large = await saveThere(a.port, bId, onB, [stroke], 3);
      expect(large.status).toBe(200);
      expect((await storedOn(b.port, onB)).some(([id]) => id === "stroke_long")).toBe(true);

      // And the other way: B's window saves on A's thread, and B's windows hear A's agent.
      expect((await saveThere(b.port, aId, onA, [box("box_a", 10)], 0)).status).toBe(200);
      expect(await storedOn(a.port, onA)).toEqual([["box_a", 10]]);
      expect((await agent(a.port, { thread_id: onA, base: 1, do: [{ add: "box", text: "From the agent on A" }] })).status).toBe(200);
      await waitFor("A's canvas frame on B", () => hearB.frames.some((f) => f.event === "canvas" && f.data.machine === aId && f.data.thread_id === onA && f.data.rev === 2), 15_000);

      // B away: A's save is held (202), nothing lost; it lands once when B is back, and B's frame then reaches A.
      hearB.stop();
      b.stop();
      await waitFor("B offline on A", async () => ((await get(a.port, "/api/inbox/machines")).machines as Json[]).find((m) => m.id === bId)?.state === "offline", 30_000);
      const held = await saveThere(a.port, bId, onB, [box("box_three", 600)], 3);
      expect(held.status).toBe(202);
      const heldKey = ((await held.json()) as Json).outbox.key as string;
      // A held Undo of B's agent's change, and a picture's file, which goes only while B is there (503: the window keeps it).
      const undoHeld = await post(a.port, `/api/inbox/m/${bId}/threads/${onB}/canvas/undo`, { idempotency_key: "window-undo-1", rev: 3 });
      expect(undoHeld.status).toBe(202);
      const fileAway = await fetch(`${at(a.port)}/api/inbox/m/${bId}/threads/${onB}/canvas/files?idempotency_key=files-away`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ files: {} }) });
      expect([fileAway.status, ((await fileAway.json()) as Json).code]).toEqual([503, "machine_offline"]);
      b = await start(dataB, 60_000);
      hearB = listen(b.port);
      await waitFor("the held save on B", async () => (await storedOn(b.port, onB)).some(([id]) => id === "box_three"), 45_000);
      // A's windows hear how each held write ended (the window clears its "Waiting for …" by it, also when it changed
      // nothing there): delivered, the Undo's with the canvas after it.
      await waitFor("the held save's end on A", () => hearA.frames.some((f) => f.event === "outbox" && f.data.key === heldKey && f.data.state === "delivered"), 20_000);
      await waitFor("the held Undo's end on A", () => hearA.frames.some((f) => f.event === "outbox" && f.data.key === "window-undo-1" && f.data.state === "delivered" && Array.isArray(f.data.answer?.scene?.elements)), 20_000);
      const after = (await get(b.port, `/api/inbox/threads/${onB}/canvas`)) as Json;
      expect((after.scene.elements as Json[]).filter((e) => e.id === "box_three").length).toBe(1);
      expect((after.scene.elements as Json[]).map((e) => e.id).slice(0, 2)).toEqual(["box_one", "box_two"]);
    } finally {
      hearA.stop();
      hearB.stop();
      a.stop();
      b.stop();
    }
  }, 180_000);

  // "Sent from the page" (inbox-artifact-actions.ts, experimental `views`): a click in a page shown in one computer's
  // window, on the other computer's thread, lands as that thread's row on the computer that owns it, both ways.
  test("a click in an agent's page on the other computer's thread is recorded there, both ways", async () => {
    const experimentalWas = process.env.PLANNOTATOR_EXPERIMENTAL;
    process.env.PLANNOTATOR_EXPERIMENTAL = "views";
    const dataA = scratch("plannotator-actions-linked-a-");
    const dataB = scratch("plannotator-actions-linked-b-");
    const a = await start(dataA);
    const b = await start(dataB);
    try {
      const offered = (await (await fetch(`${at(b.port)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
      const linked = await fetch(`${at(a.port)}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: at(b.port), back: at(a.port) }) });
      expect(linked.status).toBe(201);
      const bId = (JSON.parse(readFileSync(join(dataA, "inbox", "machines.json"), "utf8")) as Json).links[0].id as string;
      const aId = (JSON.parse(readFileSync(join(dataB, "inbox", "machines.json"), "utf8")) as Json).links[0].id as string;
      const pageMessage = (store: InboxStore, label: string) => {
        const project = store.ensureProject({ name: label, root: `/work/${label}` });
        return store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: `ses_${label}`, name: "Claude Code" }, thread: label, body: "```html\n<button data-pn-action=\"retry\">Retry</button>\n```" }).message;
      };
      const onB = pageMessage(b.store, "harbor");
      const onA = pageMessage(a.store, "ledger");
      // A press in a window here (its Origin and serverSession), on the other computer's message.
      const press = async (port: number, machine: string, messageId: string, n: number) => {
        const health = await get(port, "/api/inbox/health");
        const id = `act_${String(n).padStart(32, "0")}`;
        return fetch(`${at(port)}/api/inbox/m/${machine}/messages/${messageId}/action`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: at(port) },
          body: JSON.stringify({ serverSession: health.serverSession, idempotency_key: id, v: 1, id, action: "retry", label: "Retry", gesture: "click" }),
        });
      };
      const rowOn = (store: InboxStore, threadId: string) => (store.thread(threadId)?.messages ?? []).find((m) => m.page_actions)?.page_actions?.actions.length ?? 0;

      expect([200, 202]).toContain((await press(a.port, bId, onB.id, 1)).status);
      await waitFor("the click from A on B's thread", () => rowOn(b.store, onB.thread_id) === 1, 15_000);
      expect(rowOn(a.store, onB.thread_id)).toBe(0);
      expect([200, 202]).toContain((await press(b.port, aId, onA.id, 2)).status);
      await waitFor("the click from B on A's thread", () => rowOn(a.store, onA.thread_id) === 1, 15_000);

      // The switch off on the computer that owns the thread (here: off for both, as the owner's is what counts): the
      // click is refused there and the window hears it (the page gets `ok: false`), never a silent success.
      process.env.PLANNOTATOR_EXPERIMENTAL = "";
      const refused = await press(a.port, bId, onB.id, 3);
      expect([404, 409]).toContain(refused.status);
      expect(rowOn(b.store, onB.thread_id)).toBe(1);
    } finally {
      a.stop();
      b.stop();
      if (experimentalWas === undefined) delete process.env.PLANNOTATOR_EXPERIMENTAL;
      else process.env.PLANNOTATOR_EXPERIMENTAL = experimentalWas;
    }
  }, 60_000);
});

/**
 * Local spaces across linked computers (experimental switch `spaces`), here so the Inbox server has no new importer
 * (scripts/ci-affected-map.test.ts). A space lives on the computer that made it; A's window makes, reads and writes
 * B's through the forward, B's door and B's own routes.
 *
 * What this catches: B's spaces unreachable from A (no door row, or the forward refusing the write as unclassified); a
 * create from A landing on A; a create's answer trimmed at the door (no id); `since`, `limit` or a thread's lookup not
 * reaching B; a reload of B's space at A's address not getting the window; a field the
 * person's write never sends held instead of refused at the press; a bare call through the forward writing as the
 * person; a create pressed while B is away lost, or landing twice, when B is back.
 */
describe("local spaces across linked computers", () => {
  const envWas = { sandbox: process.env.PLANNOTATOR_TEST_SANDBOX, home: process.env.HOME, experimental: process.env.PLANNOTATOR_EXPERIMENTAL };
  let root = "";
  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-spaces-linked-")));
    process.env.PLANNOTATOR_TEST_SANDBOX = root;
    process.env.HOME = join(root, "home");
    mkdirSync(process.env.HOME, { recursive: true });
    // Both Inboxes run in this one process: the switch on for both.
    process.env.PLANNOTATOR_EXPERIMENTAL = "spaces";
  });
  afterAll(() => {
    for (const [name, was] of [["PLANNOTATOR_TEST_SANDBOX", envWas.sandbox], ["HOME", envWas.home], ["PLANNOTATOR_EXPERIMENTAL", envWas.experimental]] as const) {
      if (was === undefined) delete process.env[name];
      else process.env[name] = was;
    }
    rmSync(root, { recursive: true, force: true });
  });
  const dataDir = (name: string) => {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    return dir;
  };
  const start = (dir: string) => startInboxServer({ dataDir: dir, binaryPath: null, phones: false, tailscale: scriptedTailscale() });
  const at = (port: number) => `http://127.0.0.1:${port}`;
  const get = async (port: number, path: string) => (await (await fetch(`${at(port)}${path}`)).json()) as Json;
  let keys = 0;
  /** A press in A's window: its Origin and page session, and the window's key. */
  const press = async (port: number, path: string, body: Json) => {
    const health = await get(port, "/api/inbox/health");
    return fetch(`${at(port)}${path}`, { method: "POST", headers: { Origin: at(port), "Content-Type": "application/json" }, body: JSON.stringify({ serverSession: health.serverSession, idempotency_key: `window-space-${++keys}`, ...body }) });
  };
  /** The same call with no Origin: an agent's or a script's, not a press. */
  const bare = (port: number, path: string, body: Json) => fetch(`${at(port)}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ idempotency_key: `bare-${++keys}`, ...body }) });
  const titlesOn = async (port: number) => ((await get(port, "/api/inbox/spaces")).spaces as Json[]).map((s) => s.title).sort();

  test("A's window makes, reads and writes a space on B; only the person's fields; a bare call cannot; a create while B is away lands once", async () => {
    const dataA = dataDir("a");
    const dataB = dataDir("b");
    const a = await start(dataA);
    let b = await start(dataB);
    try {
      const offered = (await (await fetch(`${at(b.port)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
      const linked = await fetch(`${at(a.port)}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: at(b.port), back: at(a.port) }) });
      expect(linked.status).toBe(201);
      const bId = (JSON.parse(readFileSync(join(dataA, "inbox", "machines.json"), "utf8")) as Json).links[0].id as string;
      const far = `/api/inbox/m/${bId}`;
      const bOnA = async () => ((await get(a.port, "/api/inbox/machines")).machines as Json[]).find((m) => m.id === bId)?.state;
      await waitFor("B online on A", async () => (await bOnA()) === "online", 15_000);

      // Made on B from A's window: the answer whole (its id), the space on B only.
      const made = await press(a.port, `${far}/spaces`, { title: "Passkeys", summary: "Replace email codes." });
      expect(made.status).toBe(200);
      const { id, seq } = (await made.json()) as Json;
      expect([typeof id, seq]).toEqual(["string", 1]);
      expect(((await get(b.port, "/api/inbox/spaces")).spaces as Json[]).map((s) => s.id)).toEqual([id]);
      expect((await get(a.port, "/api/inbox/spaces")).spaces).toEqual([]);

      // A's window lists and reads it there, and writes to it as the person.
      expect(((await get(a.port, `${far}/spaces`)).spaces as Json[]).map((s) => [s.id, s.title])).toEqual([[id, "Passkeys"]]);
      const posted = await press(a.port, `${far}/spaces/${id}/events`, { event: { type: "message.posted", text: "From the other computer." } });
      expect(posted.status).toBe(200);
      expect(await posted.json()).toMatchObject({ seq: 2, replayed: false });
      const read = await get(a.port, `${far}/spaces/${id}?since=1&limit=5`);
      expect((read.events as Json[]).map((e) => [e.seq, e.by.kind, e.event.text])).toEqual([[2, "person", "From the other computer."]]);
      expect(read.state.title).toBe("Passkeys");
      // The window's paging reaches B: the newest page and how many it left out, then on from the start page by page.
      const newest = await get(a.port, `${far}/spaces/${id}?limit=1`);
      expect([(newest.events as Json[]).map((e) => e.seq), newest.earlier_events, newest.state.seq]).toEqual([[2], 1, 2]);
      const fromStart = await get(a.port, `${far}/spaces/${id}?since=0&limit=1`);
      expect([(fromStart.events as Json[]).map((e) => e.seq), fromStart.later_events]).toEqual([[1], 1]);
      // A thread's lookup ("Open space") is answered by B's own links: a thread B does not link has none.
      expect((await get(a.port, `${far}/spaces?thread_id=msg_not_linked`)).spaces).toEqual([]);
      // A reload of B's space at A's own address gets A's window page, as `/` does.
      const [page, home] = await Promise.all([fetch(`${at(a.port)}/spaces/${id}`), fetch(`${at(a.port)}/`)]);
      expect([page.status, page.headers.get("content-type")]).toEqual([home.status, home.headers.get("content-type")]);
      expect(page.status).not.toBe(404);

      // A bare call through the forward writes nothing.
      expect((await bare(a.port, `${far}/spaces/${id}/events`, { event: { type: "message.posted", text: "Not the person." } })).status).toBe(403);
      expect((await get(b.port, `/api/inbox/spaces/${id}`)).seq).toBe(2);

      // B away: a field the person's write never sends is refused at the press (not held to be refused there); a
      // create is held, and lands once when B is back.
      b.stop();
      await waitFor("B offline on A", async () => (await bOnA()) === "offline", 30_000);
      expect((await press(a.port, `${far}/spaces`, { title: "x", summary: "", origin: "elsewhere" })).status).toBe(422);
      expect((await press(a.port, `${far}/spaces/${id}/events`, { event: { type: "message.posted", text: "x" }, by: "agt_x" })).status).toBe(422);
      const held = await press(a.port, `${far}/spaces`, { title: "Held", summary: "Pressed while B was away." });
      expect(held.status).toBe(202);
      expect(((await held.json()) as Json).outbox.key).toEqual(expect.any(String));
      b = await start(dataB);
      await waitFor("the held create on B", async () => (await titlesOn(b.port)).includes("Held"), 45_000);
      // Once: a second drain of the same entry replays its key there (created.jsonl), never a second space.
      await Bun.sleep(1_000);
      expect(await titlesOn(b.port)).toEqual(["Held", "Passkeys"]);
    } finally {
      a.stop();
      b.stop();
    }
  }, 120_000);
});
