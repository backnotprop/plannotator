import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { INBOX_LINKED_MARKS } from "@plannotator/core/inbox-types";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { INBOX_BRIDGE_EVENT_PATH, INBOX_BRIDGE_POLL_PATH, INBOX_OFF_POLL_FIELD, INBOX_SEND_NOW_POLL_FIELD, INBOX_TAGS_POLL_FIELD, INBOX_WAKES_META_KEY } from "@plannotator/shared/inbox/connection";
import { waitFor } from "../../tests/helpers/inbox-world";
import { dispatchInboxFrame, type InboxEventFrameName } from "../inbox/eventFrames";
import { deliveriesReadList } from "../inbox/rowDelivery";
import { startInboxServer, type InboxServer } from "./inbox";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

type Json = Record<string, any>;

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

describe("a session on a linked computer: turned off, and a reply its Claude Code never ran", () => {
  const clients: Client[] = [];
  const envWas = { sandbox: process.env.PLANNOTATOR_TEST_SANDBOX, home: process.env.HOME };
  let root = "";
  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-session-off-linked-")));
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
    rmSync(root, { recursive: true, force: true });
  });
  const dataDir = (name: string) => {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "config.json"), "{}");
    return dir;
  };
  const start = (dir: string, port?: number) => startInboxServer({ dataDir: dir, ...(port ? { port } : {}), binaryPath: null, phones: false, tailscale: scriptedTailscale() });
  const at = (port: number) => `http://127.0.0.1:${port}`;
  const get = async (port: number, path: string) => (await (await fetch(`${at(port)}${path}`)).json()) as Json;
  const press = async (port: number, path: string, body: Json) => {
    const health = await get(port, "/api/inbox/health");
    return fetch(`${at(port)}${path}`, { method: "POST", headers: { Origin: at(port), "Content-Type": "application/json" }, body: JSON.stringify({ serverSession: health.serverSession, idempotency_key: `window-off-${Math.random()}`, ...body }) });
  };
  const bridge = (server: InboxServer, path: string, body: unknown) =>
    fetch(`${at(server.port)}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` }, body: JSON.stringify(body) });

  test("the other computer's window reads it as Inbox off on the row, the thread and the Agents card, and as sending once it is back on", async () => {
    const dataStudio = dataDir("studio");
    const dataLaptop = dataDir("laptop");
    const studio = await start(dataStudio);
    const laptop = await start(dataLaptop);
    try {
      const offered = (await (await fetch(`${at(laptop.port)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
      const linked = await fetch(`${at(studio.port)}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: at(laptop.port), back: at(studio.port) }) });
      expect(linked.status).toBe(201);
      const laptopId = (JSON.parse(readFileSync(join(dataStudio, "inbox", "machines.json"), "utf8")) as Json).links[0].id as string;

      const project = join(root, "fern-api");
      mkdirSync(project, { recursive: true });
      const client = new Client({ name: "inbox-session-off-linked-test", version: "1.0.0" });
      await client.connect(new StreamableHTTPClientTransport(new URL(`${at(laptop.port)}/mcp`)));
      clients.push(client);
      const sent = (
        await client.callTool({
          name: "send_message",
          arguments: { body: "The fern-api migration is ready. Run it tonight?", project_path: project, agent_session: "ses_laptop", agent_host: "pi" },
          _meta: { [INBOX_WAKES_META_KEY]: true },
        })
      ).structuredContent as { message_id: string; thread_id: string };
      const poll = (off: boolean) => bridge(laptop, INBOX_BRIDGE_POLL_PATH, { session: "ses_laptop", host: "pi", project_path: project, waitMs: 0, busy: false, [INBOX_OFF_POLL_FIELD]: off });
      await poll(true);

      const far = `/api/inbox/m/${laptopId}`;
      await waitFor("Laptop's thread on Studio", async () => (await get(studio.port, `${far}/threads/${sent.thread_id}`)).thread !== undefined, 15_000);
      const seen = (await get(studio.port, `${far}/threads/${sent.thread_id}`)).cursor as number;
      const replied = await press(studio.port, `${far}/messages/${sent.message_id}/reply`, { words: "Yes, once Charlie Dunn is online.", seen_through_seq: seen });
      expect(replied.status).toBe(200);

      const row = async () =>
        ((await get(studio.port, "/api/inbox/threads?archived=exclude&machines=1")).sections as Json[]).flatMap((s) => s.threads as Json[]).find((r) => r.thread_id === sent.thread_id);
      const agent = async () =>
        ((await get(studio.port, "/api/inbox/threads?archived=exclude&machines=1")).agents as Json[]).flatMap((g) => g.agents as Json[]).find((a) => a.session === "ses_laptop");
      const connection = async () => (await get(studio.port, `${far}/threads/${sent.thread_id}/sessions?asker=ses_laptop`)).asker?.connection as Json | undefined;

      await waitFor("Inbox off on Studio's row", async () => (await row())?.delivery?.reason === "inbox_off", 20_000);
      expect((await row())!.delivery.state).toBe("queued");
      await waitFor("Inbox off on Studio's Agents card", async () => (await agent())?.inbox_off === true, 20_000);
      expect((await connection())?.inbox_off).toBe(true);
      expect(laptop.store.threadMessageIds(sent.thread_id).map((id) => laptop.store.message(id)!).filter((m) => m.author.kind === "person")).toHaveLength(1);

      await bridge(laptop, INBOX_BRIDGE_EVENT_PATH, { session: "ses_laptop", host: "pi", type: "state", busy: false, [INBOX_OFF_POLL_FIELD]: false });
      await poll(false);
      await waitFor("sending on Studio's row", async () => (await row())?.delivery?.state === "sending", 20_000);
      await waitFor("Agents card back on", async () => (await agent())?.inbox_off === undefined, 20_000);
      expect((await connection())?.inbox_off).toBeUndefined();
    } finally {
      studio.stop();
      laptop.stop();
    }
  }, 120_000);

  test("a reply Claude Code never ran there reads Not delivered in this computer's window, and Try again here sends it there once", async () => {
    const dataStudio = dataDir("studio-ran");
    const dataLaptop = dataDir("laptop-ran");
    const studio = await start(dataStudio);
    const laptop = await start(dataLaptop);
    try {
      const offered = (await (await fetch(`${at(laptop.port)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
      expect((await fetch(`${at(studio.port)}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: at(laptop.port), back: at(studio.port) }) })).status).toBe(201);
      const laptopId = (JSON.parse(readFileSync(join(dataStudio, "inbox", "machines.json"), "utf8")) as Json).links[0].id as string;
      const project = join(root, "birch-api");
      mkdirSync(project, { recursive: true });
      const client = new Client({ name: "inbox-no-turn-linked-test", version: "1.0.0" });
      await client.connect(new StreamableHTTPClientTransport(new URL(`${at(laptop.port)}/mcp`)));
      clients.push(client);
      const sent = (
        await client.callTool({
          name: "send_message",
          arguments: { body: "Run the migration tonight?", project_path: project, agent_session: "ses_cc", agent_host: "claude-code" },
          _meta: { [INBOX_WAKES_META_KEY]: true },
        })
      ).structuredContent as { message_id: string; thread_id: string };
      const poll = () => bridge(laptop, INBOX_BRIDGE_POLL_PATH, { session: "ses_cc", host: "claude-code", project_path: project, waitMs: 0, busy: false, idle_since: Date.now() });
      await poll();
      const far = `/api/inbox/m/${laptopId}`;
      await waitFor("Laptop's thread on Studio", async () => (await get(studio.port, `${far}/threads/${sent.thread_id}`)).thread !== undefined, 15_000);
      const seen = (await get(studio.port, `${far}/threads/${sent.thread_id}`)).cursor as number;
      expect((await press(studio.port, `${far}/messages/${sent.message_id}/reply`, { words: "Yes.", seen_through_seq: seen })).status).toBe(200);
      const reply = () => laptop.store.threadMessageIds(sent.thread_id).map((id) => laptop.store.message(id)!).find((m) => m.author.kind === "person");
      await waitFor("the reply on Laptop", async () => reply() !== undefined, 15_000);
      const claim = join(dataLaptop, "claude-code-mod", "ses_cc", "inbox", "claims", reply()!.id);
      mkdirSync(claim, { recursive: true });
      for (const [file, text] of [["by", "instance-1"], ["alive", String(Date.now())], ["no_turn", String(Date.now())]] as const) writeFileSync(join(claim, file), text);
      const row = async () =>
        ((await get(studio.port, "/api/inbox/threads?archived=exclude&machines=1")).sections as Json[]).flatMap((s) => s.threads as Json[]).find((r) => r.thread_id === sent.thread_id);
      await waitFor("Not delivered on Studio's row", async () => (await poll(), (await row())?.delivery?.reason === "no_turn"), 20_000);
      expect((await get(studio.port, `${far}/threads/${sent.thread_id}/sessions?asker=ses_cc`)).asker.no_turn).toEqual([reply()!.id]);
      expect((await press(studio.port, `${far}/messages/${reply()!.id}/send-now`, {})).status).toBe(200);
      expect(existsSync(claim)).toBe(false);
      const commands = ((await (await poll()).json()) as Json).commands as Json[];
      expect(commands.map((one) => one.id)).toEqual([reply()!.id]);
    } finally {
      studio.stop();
      laptop.stop();
    }
  }, 120_000);

  test("Send now to a session on the other computer: what the person typed in a window here reaches it as theirs, whichever computer has the thread; a call from no window does not", async () => {
    const dataStudio = dataDir("studio-own");
    const studio = await start(dataStudio);
    const laptop = await start(dataDir("laptop-own"));
    try {
      const offered = (await (await fetch(`${at(laptop.port)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
      expect((await fetch(`${at(studio.port)}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: at(laptop.port), back: at(studio.port) }) })).status).toBe(201);
      const laptopId = (JSON.parse(readFileSync(join(dataStudio, "inbox", "machines.json"), "utf8")) as Json).links[0].id as string;
      const project = join(root, "cedar-api");
      mkdirSync(project, { recursive: true });
      const author = { kind: "agent" as const, host: "claude-code", session: "ses_own", name: "Claude Code" };
      const there = laptop.store.sendMessage({ project_id: laptop.store.ensureProject({ name: "cedar-api", root: project }).id, author, subject: "Tea", body: "Two sentences on tea.", wakes: true } as never).message;
      const here = studio.store.sendMessage({ project_id: studio.store.ensureProject({ name: "cedar-api", root: project }).id, author: { ...author, machine: laptopId }, subject: "Tea here", body: "Two sentences on tea.", wakes: true } as never).message;
      const poll = async () => ((await (await bridge(laptop, INBOX_BRIDGE_POLL_PATH, { session: "ses_own", host: "claude-code", project_path: project, waitMs: 0, busy: true, [INBOX_SEND_NOW_POLL_FIELD]: true, [INBOX_TAGS_POLL_FIELD]: true })).json()) as Json).commands as Json[];
      await poll();
      const far = `/api/inbox/m/${laptopId}`;
      await waitFor("Laptop's thread on Studio", async () => (await get(studio.port, `${far}/threads/${there.thread_id}`)).thread !== undefined, 15_000);
      const sentNow = async (base: string, asked: { id: string; thread_id: string }, words: string, window = true) => {
        const body = { words, seen_through_seq: (await get(studio.port, `${base}/threads/${asked.thread_id}`)).cursor };
        const path = `${base}/messages/${asked.id}/reply`;
        const sent = window
          ? await press(studio.port, path, body)
          : await fetch(`${at(studio.port)}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ idempotency_key: `call-${words}`, ...body }) });
        expect(sent.status, await sent.clone().text()).toBe(200);
        const id = ((await sent.json()) as Json).reply.id as string;
        await waitFor("Send now taken", async () => {
          await poll();
          // As an open thread's window does: how this computer knows what an agent on the other one can take.
          await get(studio.port, `${base}/threads/${asked.thread_id}/taggable`);
          return (await press(studio.port, `${base}/messages/${id}/send-now`, {})).status === 200;
        }, 20_000);
        let command: Json | undefined;
        await waitFor("handed with Send now", async () => (command = (await poll()).find((one) => one.id === id && one.now)) !== undefined, 20_000);
        return command!;
      };
      expect((await sentNow(far, there, "Make it coffee.")).own).toBe("Make it coffee.");
      expect((await sentNow("/api/inbox", here, "Make it cocoa.")).own).toBe("Make it cocoa.");
      expect((await sentNow(far, there, "Make it milk.", false)).own).toBeUndefined();
    } finally {
      studio.stop();
      laptop.stop();
    }
  }, 120_000);

  test("a reply in the running turn on the other computer: the thread's computer is told, unless it is too old to keep that; the plugin hears which", async () => {
    const dataStudio = dataDir("studio-turn");
    let studio = await start(dataStudio);
    const { port } = studio;
    const dataLaptop = dataDir("laptop-turn");
    let laptop = await start(dataLaptop);
    let silent: ReturnType<typeof Bun.serve> | null = null;
    const marks = INBOX_LINKED_MARKS as unknown as string[];
    const was = [...marks];
    try {
      const offered = (await (await fetch(`${at(laptop.port)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
      expect((await fetch(`${at(studio.port)}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: at(laptop.port), back: at(studio.port) }) })).status).toBe(201);
      const laptopId = (JSON.parse(readFileSync(join(dataStudio, "inbox", "machines.json"), "utf8")) as Json).links[0].id as string;
      const project = join(root, "cedar-turn");
      mkdirSync(project, { recursive: true });
      const asked = studio.store.sendMessage({ project_id: studio.store.ensureProject({ name: "cedar-turn", root: project }).id, author: { kind: "agent", host: "claude-code", session: "ses_turn", name: "Claude Code", machine: laptopId }, subject: "Tea", body: "Two sentences on tea.", wakes: true } as never).message;
      const poll = async () => ((await (await bridge(laptop, INBOX_BRIDGE_POLL_PATH, { session: "ses_turn", host: "claude-code", project_path: project, waitMs: 0, busy: true, [INBOX_TAGS_POLL_FIELD]: true })).json()) as Json).commands as Json[];
      const intoTurn = async (words: string) => {
        const seen = (await get(studio.port, `/api/inbox/threads/${asked.thread_id}`)).cursor as number;
        const sent = await press(studio.port, `/api/inbox/messages/${asked.id}/reply`, { words, seen_through_seq: seen });
        expect(sent.status).toBe(200);
        const id = ((await sent.json()) as Json).reply.id as string;
        await waitFor("handed to the session", async () => (await poll()).some((one) => one.id === id), 20_000);
        return { id, answer: (await (await bridge(laptop, INBOX_BRIDGE_EVENT_PATH, { session: "ses_turn", host: "claude-code", type: "into_turn", id })).json()) as Json };
      };
      const handed = (id: string) => studio.store.handover.holder(studio.store.message(id)!)?.session === "ses_turn";
      const marksRead = () => waitFor("each one's marks on the other", async () => {
        const read = await Promise.all([studio.port, laptop.port].map(async (one) => ((await get(one, "/api/inbox/machines")).machines ?? []) as Json[]));
        return read.every((machines) => machines.length === 2 && machines.every((one) => one.state !== "offline" && (one.marks as string[] | undefined)?.includes("into-turn")));
      }, 60_000);
      await marksRead();
      const told = await intoTurn("Make it coffee.");
      expect(told.answer).toEqual({ ok: true, handed: true });
      await waitFor("in the turn on Studio", async () => handed(told.id), 20_000);
      expect(studio.store.message(told.id)!.delivery ?? null).toBeNull();
      const takeBack = async (id: string) => (await press(studio.port, `/api/inbox/messages/${id}/take-back`, {})).status;

      const failed = await intoTurn("Make it milk.");
      await waitFor("in the turn on Studio too", async () => handed(failed.id), 20_000);
      await bridge(laptop, INBOX_BRIDGE_EVENT_PATH, { session: "ses_turn", host: "claude-code", type: "send_now_failed", id: failed.id });
      await bridge(laptop, INBOX_BRIDGE_EVENT_PATH, { session: "ses_turn", host: "claude-code", type: "given_back" });
      await waitFor("waiting again on Studio", async () => !handed(failed.id), 20_000);
      expect(await takeBack(failed.id)).toBe(200);

      marks.splice(marks.indexOf("into-turn"), 1);
      await waitFor("Studio's list without the mark", async () => {
        studio.store.sendMessage({ project_id: asked.project_id, author: asked.author, subject: "Again", body: `Again ${Date.now()}` } as never);
        await Bun.sleep(500);
        return !((await get(laptop.port, "/api/inbox/machines")).machines as Json[]).some((one) => (one.marks as string[] | undefined)?.includes("into-turn"));
      }, 30_000);
      expect((await intoTurn("Make it cocoa.")).answer).toEqual({ ok: true, handed: false });

      // Studio's Inbox restarts while the turn goes on.
      marks.splice(0, marks.length, ...was);
      studio.stop();
      studio = await start(dataStudio, port);
      expect(handed(told.id)).toBe(true);
      expect(await takeBack(told.id)).toBe(409);

      // Its Claude Code is killed with the reply in the turn, and Laptop gives the claim up: not delivered on Studio, also after a restart there.
      await marksRead();
      const killed = await intoTurn("Make it cider.");
      await waitFor("cider in the turn on Studio", async () => handed(killed.id), 20_000);
      const claim = join(dataLaptop, "claude-code-mod", "ses_turn", "inbox", "claims", killed.id);
      mkdirSync(claim, { recursive: true });
      writeFileSync(join(claim, "reported"), "1");
      const stuck = async () => ((await get(studio.port, `/api/inbox/threads/${asked.thread_id}/sessions?asker=ses_turn`)).asker as Json).stuck;
      await waitFor("not delivered on Studio", async () => ((await stuck()) as string[] | undefined)?.includes(killed.id), 20_000);
      expect(handed(killed.id)).toBe(false);
      studio.stop();
      studio = await start(dataStudio, port);
      expect(await stuck()).toEqual([killed.id]);
      await marksRead();
      // A later one delivered: Studio's window is still given the one before it as not delivered.
      const later = await intoTurn("Make it tea.");
      await bridge(laptop, INBOX_BRIDGE_EVENT_PATH, { session: "ses_turn", host: "claude-code", type: "delivered", id: later.id });
      await waitFor("the later one delivered on Studio", async () => !!studio.store.message(later.id)!.delivery, 20_000);
      const shown = (await get(studio.port, `/api/inbox/threads/${asked.thread_id}`)).thread as Json;
      expect((shown.messages as Json[]).filter((one) => one.stuck).map((one) => [one.id, one.stuck])).toEqual([[killed.id, ["ses_turn"]]]);
      const row = ((await get(studio.port, "/api/inbox/threads")).sections as Json[]).flatMap((section) => section.threads as Json[]).find((one) => one.thread_id === asked.thread_id)!;
      expect(row.delivery).toMatchObject({ state: "undelivered", reason: "stuck", message_id: killed.id });
      expect(await takeBack(killed.id)).toBe(200);
      expect(await stuck()).toBeUndefined();

      // Given up again, then its resumed session on Laptop reads the thread, or answers that very message: not marked.
      const client = new Client({ name: "inbox-stuck-read-linked-test", version: "1.0.0" });
      await client.connect(new StreamableHTTPClientTransport(new URL(`${at(laptop.port)}/mcp`)));
      clients.push(client);
      const as = { agent_session: "ses_turn", agent_host: "claude-code", project_path: project };
      const givenUp = async (words: string) => {
        const { id } = await intoTurn(words);
        const dir = join(dataLaptop, "claude-code-mod", "ses_turn", "inbox", "claims", id);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "reported"), "1");
        await waitFor(`${words} not delivered on Studio`, async () => ((await stuck()) as string[] | undefined)?.includes(id), 20_000);
        return id;
      };
      await givenUp("Make it sake.");
      const readThere = await client.callTool({ name: "read_thread", arguments: { thread_id: asked.thread_id, agent_session: "ses_turn" } });
      expect(JSON.stringify(readThere.content)).toContain("Make it sake.");
      await waitFor("sake read there", async () => (await stuck()) === undefined, 20_000);
      const ale = await givenUp("Make it ale.");
      await client.callTool({ name: "send_message", arguments: { body: "Ale it is.", reply_to: ale, ...as } });
      await waitFor("ale answered there", async () => (await stuck()) === undefined, 20_000);

      // Laptop's Inbox restarts too, and Studio does not answer it yet: not known, asked again; then nobody could be told.
      studio.stop();
      laptop.stop();
      silent = Bun.serve({ port, hostname: "127.0.0.1", idleTimeout: 0, fetch: () => new Promise<Response>(() => {}) });
      laptop = await start(dataLaptop);
      const again = () => bridge(laptop, INBOX_BRIDGE_EVENT_PATH, { session: "ses_turn", host: "claude-code", type: "into_turn", id: told.id });
      expect((await again()).status).toBe(503);
      let answer: Json | null = null;
      await waitFor("an answer once the first try ended", async () => {
        const response = await again();
        if (response.ok) answer = (await response.json()) as Json;
        return response.ok;
      }, 45_000);
      expect(answer).toEqual({ ok: true, handed: false });
    } finally {
      marks.splice(0, marks.length, ...was);
      silent?.stop(true);
      studio.stop();
      laptop.stop();
    }
  }, 240_000);

  /**
   * A window on `port`, reading its list as the real one does on `event: deliveries` (dispatchInboxFrame, then
   * deliveriesReadList). `reads`: what each of those was told; `list` is any other read (a record's).
   */
  const openWindow = async (port: number) => {
    const abort = new AbortController();
    const w = {
      sections: [] as Json[],
      reads: [] as unknown[],
      row: (thread: string) => w.sections.flatMap((s) => s.threads as Json[]).find((r) => r.thread_id === thread),
      list: async () => void (w.sections = (await get(port, "/api/inbox/threads?archived=exclude&machines=1")).sections),
      close: () => abort.abort(),
    };
    await w.list();
    const stream = await fetch(`${at(port)}/api/inbox/events?deliveries=1&machines=1`, { signal: abort.signal });
    void (async () => {
      let buffer = "";
      const text = new TextDecoder();
      for await (const chunk of stream.body as unknown as AsyncIterable<Uint8Array>) {
        buffer += text.decode(chunk, { stream: true });
        for (let end = buffer.indexOf("\n\n"); end >= 0; end = buffer.indexOf("\n\n")) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const name = /^event: (.+)$/m.exec(block)?.[1];
          if (name !== "deliveries") continue;
          dispatchInboxFrame({ name: name as InboxEventFrameName, data: /^data: (.+)$/m.exec(block)![1]!, id: null }, {
            onRecord: () => {},
            onStatus: () => {},
            onDeliveries: (change) => {
              if (!deliveriesReadList(change, w.sections as never)) return;
              w.reads.push(change);
              void w.list();
            },
          });
        }
      }
    })().catch(() => {});
    return w;
  };

  for (const linked of [false, true]) {
    test(`a reply lost under the agent's later message: a window ${linked ? "on the other computer" : "on this computer"} is told at once, and only when that changes`, async () => {
      const name = linked ? "live-far" : "live-here";
      const dataOwner = dataDir(`${name}-owner`);
      const owner = await start(dataOwner);
      const studio = linked ? await start(dataDir(`${name}-studio`)) : null;
      let w: Awaited<ReturnType<typeof openWindow>> | null = null;
      try {
        if (studio) {
          const offered = (await (await fetch(`${at(owner.port)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
          expect((await fetch(`${at(studio.port)}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: at(owner.port), back: at(studio.port) }) })).status).toBe(201);
        }
        const root_ = join(root, name);
        mkdirSync(root_, { recursive: true });
        const project = owner.store.ensureProject({ name, root: root_ });
        const says = (body: string, reply_to?: string) => owner.store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: "ses_cc", name: null }, body, wakes: true, ...(reply_to ? { reply_to } : {}) }).message;
        const poll = async () => void (await (await bridge(owner, INBOX_BRIDGE_POLL_PATH, { session: "ses_cc", host: "claude-code", project_path: root_, waitMs: 0, busy: false, idle_since: Date.now() })).text());
        await poll();
        const threads = ["Run the migration?", "Ship the parser?"].map((body) => {
          const asked = says(body);
          const reply = owner.store.sendReply(asked.id, { words: "Yes.", idempotency_key: body }).reply!;
          says("Still there?", asked.id);
          return { id: asked.thread_id, reply: reply.id };
        });
        const lose = (id: string) => {
          const claim = join(dataOwner, "claude-code-mod", "ses_cc", "inbox", "claims", id);
          mkdirSync(claim, { recursive: true });
          writeFileSync(join(claim, "by"), "instance-1");
          writeFileSync(join(claim, "no_turn"), `${Date.now()} 0`);
          return claim;
        };
        const view = (w = await openWindow((studio ?? owner).port));
        // The linked computer's list is read there at most every few seconds.
        const quiet = async () => {
          for (let seen = -1; seen !== view.reads.length; ) {
            seen = view.reads.length;
            // Its session goes on polling: one silent for 30 s reads as gone, which is news of its own.
            await poll();
            await Bun.sleep(linked ? 6_500 : 2_500);
          }
          return view.reads.splice(0);
        };
        await waitFor("both threads in the window's list", async () => (await view.list(), threads.every((t) => view.row(t.id))), 20_000);
        await quiet();
        expect(threads.map((t) => view.row(t.id)!.delivery ?? null)).toEqual([null, null]);

        const claim = lose(threads[0]!.reply);
        await waitFor("the first lost reply in the window", () => view.row(threads[0]!.id)?.delivery?.reason === "no_turn", 15_000);
        lose(threads[1]!.reply);
        await waitFor("the second lost reply in the window", () => view.row(threads[1]!.id)?.delivery?.reason === "no_turn", 15_000);
        const lost = { labels: false, sessions: true, agents: false };
        expect(await quiet()).toEqual([lost, lost]);

        for (const t of [threads[0]!, threads[1]!, threads[0]!]) {
          await poll();
          says("Another note.", t.id);
          await view.list();
          await Bun.sleep(1_200);
        }
        expect(await quiet()).toEqual([]);

        rmSync(claim, { recursive: true });
        await waitFor("the first one no longer lost", () => (view.row(threads[0]!.id)?.delivery ?? null) === null, 15_000);
        expect(await quiet()).toEqual([lost]);
      } finally {
        w?.close();
        studio?.stop();
        owner.stop();
      }
    }, 150_000);
  }
});
