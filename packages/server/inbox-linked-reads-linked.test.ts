/**
 * The reads a linked computer's window makes of the other computer's threads (mark `linked-reads`), on two real
 * Inboxes linked both ways (docs/agent-guides/inbox-machines.md), every proof made both ways: Studio's window reads
 * Laptop's thread and Laptop's window reads Studio's. Nothing here stubs `doorOf`: each read goes through the real
 * forward, the far door, its dispatch and `fromDeviceDoor`, and the far Inbox decides by the window's mark
 * (`MACHINE_WINDOW_HEADER`) the forward adds.
 *
 * What regresses:
 *  - a thread's steps read under this computer's Steps switch instead of the thread's machine's;
 *  - a thread's asks not reaching this window, or the person's mark on one not landing on the thread's machine;
 *  - a guided review's whole file, image sides, a changed Markdown file's picture or package changes not read there,
 *    or read by an agent's bare call on this computer, or by a phone's token at the far door;
 *  - a code span's hover or the file check refused for the window (the window's mark lost on the way), or answered
 *    for a call there without it;
 *  - Viewed: a tick made while that machine is away not held, landing wrong, or a held tick undoing another (one
 *    ticked before it, one ticked on that machine meanwhile);
 *  - a Tag search not finding the far thread by the far computer's tag, or asking an older machine that does not say
 *    the mark;
 *  - Side chat on the other's thread (mark `side-chat`): the question not reaching the session that owns it there, or
 *    reaching it twice; the answer not streaming back, or saved here instead of with the thread; this Inbox's own
 *    window not told of a change there; a bare call or a phone getting the chat; Stop not stopping it there; a machine
 *    that is away not answering at once, or a question to it saved anyway; the door answering a machine's call that
 *    is not its window's, or anyone at all with the window's header; a retried question asked twice; the link
 *    dropping mid-answer leaving the window waiting, or losing the answer saved there; the agent there leaving and
 *    the window here not told.
 *
 * Starts Inboxes: CI runs it.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { SESSION_BRIDGE_EVENT_PATH, SESSION_BRIDGE_POLL_PATH } from "@plannotator/ai/session-bridge-pull";
import { INBOX_ASK_POLL_FIELD, INBOX_BRIDGE_POLL_PATH, inboxAskBridgeBase, parseInboxAskWaits } from "@plannotator/shared/inbox/connection";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { startInboxServer, type InboxServer } from "./inbox";
import { waitFor } from "../../tests/helpers/inbox-world";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

type Json = Record<string, any>;

/** No real tailscale ever runs: the loopback transport is the test's, and serve holds nothing. */
const tailscale: TailscaleRunner = (args) => ({ status: 0, stdout: args[1] === "status" ? "{}" : "", stderr: "" });
const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Bob Tully", GIT_AUTHOR_EMAIL: "bob@example.com", GIT_COMMITTER_NAME: "Bob Tully", GIT_COMMITTER_EMAIL: "bob@example.com" };
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const png = (tag: string) => Buffer.concat([PNG, Buffer.from(tag, "latin1")]);
const manifest = (name: string, dependencies: Record<string, string>) => `${JSON.stringify({ name, version: "1.0.0", dependencies }, null, 2)}\n`;
const FILES = ["src/retry.ts", "assets/chart.png", "NOTES.md", "package.json"];

interface Machine {
  name: string;
  data: string;
  /** Laptop serves phones, so a phone's token can be shown the door's unknown route. */
  phones: boolean;
  /** Its Steps switch: on for Laptop, off for Studio. */
  steps: boolean;
  server: InboxServer;
  id: string;
  project: string;
  /** The guided review its agent sent, and its thread. */
  review: { message: string; thread: string };
  /** Its token on the other machine (the other's link to it is this machine's way in there). */
  tokenThere: string;
}

const at = (m: Machine) => `http://127.0.0.1:${m.server.port}`;
const getJson = async (m: Machine, path: string): Promise<Json> => (await (await fetch(`${at(m)}${path}`)).json()) as Json;
/** A read from the Inbox window: Fetch Metadata says same-origin. */
const windowGet = (m: Machine, path: string) => fetch(`${at(m)}${path}`, { headers: { "Sec-Fetch-Site": "same-origin" } });
let keys = 0;
/** A press in the window: its Origin, its page session and the key the window adds. */
async function windowPost(m: Machine, path: string, body: Json): Promise<Response> {
  const { serverSession } = await getJson(m, "/api/inbox/health");
  return fetch(`${at(m)}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: at(m), "Sec-Fetch-Site": "same-origin" },
    body: JSON.stringify({ serverSession, idempotency_key: `window-linked-reads-${++keys}`, ...body }),
  });
}

function git(project: string, ...args: string[]): string {
  const done = Bun.spawnSync(["git", ...args], { cwd: project, env: GIT_ENV });
  if (done.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${done.stderr.toString()}`);
  return done.stdout.toString();
}

/** A project whose last commit changes a file, a picture, a Markdown file that shows the picture, and package.json. */
function project(root: string, name: string, on: string): { dir: string; patch: string } {
  const dir = join(root, name);
  for (const sub of ["src", "assets"]) mkdirSync(join(dir, sub), { recursive: true });
  git(dir, "init", "-q");
  writeFileSync(join(dir, "src/retry.ts"), `export const tries = 3;\n// ${on}\n`);
  writeFileSync(join(dir, "assets/chart.png"), png(`${on} before`));
  writeFileSync(join(dir, "NOTES.md"), "# Notes\n");
  writeFileSync(join(dir, "package.json"), manifest(name, { "left-pad": "^1.1.0" }));
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "base");
  writeFileSync(join(dir, "src/retry.ts"), `export const tries = 5;\n// ${on}\n`);
  writeFileSync(join(dir, "assets/chart.png"), png(`${on} after`));
  writeFileSync(join(dir, "NOTES.md"), "# Notes\n\n![chart](assets/chart.png)\n");
  writeFileSync(join(dir, "package.json"), manifest(name, { "left-pad": "^1.3.0", "tiny-queue": "^0.2.1" }));
  git(dir, "commit", "-qam", "the change");
  return { dir, patch: git(dir, "diff", "--no-renames", "HEAD~1", "HEAD") };
}

/** A tool call by an agent on `m`: the answer's words. */
async function callTool(m: Machine, name: string, args: Json): Promise<string> {
  const client = new Client({ name: "inbox-linked-reads-linked", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${at(m)}/mcp`)));
  try {
    const result = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
    if (result.isError) throw new Error(result.content[0]!.text);
    return result.content.map((part) => part.text).join("\n");
  } finally {
    await client.close().catch(() => {});
  }
}

async function sendReview(m: Machine, patch: string): Promise<{ message: string; thread: string }> {
  const client = new Client({ name: "inbox-linked-reads-linked", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${at(m)}/mcp`)));
  try {
    const result = (await client.callTool({
      name: "submit_guide",
      arguments: {
        project_path: m.project,
        patch,
        review: true,
        subject: `Retry budget on ${m.name}`,
        guide: { title: `Retry budget on ${m.name}`, intent: "More tries, a new chart.", sections: [{ title: "The change", overview: "Four files.", diffs: FILES.map((file) => ({ file, summary: "changed" })) }] },
        agent_session: `ses_${m.name.toLowerCase()}`,
        agent_name: "Claude Code",
        agent_host: "claude-code",
      },
    })) as { isError?: boolean; content: { text: string }[]; structuredContent: { message_id: string; thread_id: string } };
    if (result.isError) throw new Error(result.content[0]!.text);
    return { message: result.structuredContent.message_id, thread: result.structuredContent.thread_id };
  } finally {
    await client.close().catch(() => {});
  }
}

/** The session that owns `m`'s thread, as the Claude Code mod connects: it says it can answer Ask, and runs the pull client. */
async function askAgent(m: Machine, session: string) {
  const stop = new AbortController();
  const asks: { askId: string; text: string }[] = [];
  /** Busy while a question it took has no end yet, as a real session says while it answers. */
  const open = new Set<string>();
  let readyPolls = 0;
  const post = (path: string, body: unknown) =>
    fetch(`${at(m)}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${m.server.token}` }, body: JSON.stringify(body), signal: stop.signal });
  const base = inboxAskBridgeBase(session);
  const fields = { session, host: "claude-code", project_path: m.project, [INBOX_ASK_POLL_FIELD]: true };
  let client = false;
  const runClient = async () => {
    if (client) return;
    client = true;
    try {
      while (!stop.signal.aborted) {
        const response = await post(`${base}${SESSION_BRIDGE_POLL_PATH}`, { status: open.size ? "busy" : (readyPolls++, "ready"), modes: { turn: true, transient: false }, waitMs: 300 });
        if (response.status !== 200) return;
        const body = (await response.json()) as { commands: { type: string; askId: string; text: string }[]; closing?: true };
        for (const command of body.commands) {
          if (command.type !== "ask" || asks.some((a) => a.askId === command.askId)) continue;
          asks.push(command);
          open.add(command.askId);
          await post(`${base}${SESSION_BRIDGE_EVENT_PATH}`, { type: "started", askId: command.askId });
        }
        if (body.closing) return;
      }
    } catch {
      // Stopped by the test.
    } finally {
      client = false;
    }
  };
  await (await post(INBOX_BRIDGE_POLL_PATH, { ...fields, waitMs: 0 })).text();
  void (async () => {
    try {
      while (!stop.signal.aborted) {
        if (parseInboxAskWaits(await (await post(INBOX_BRIDGE_POLL_PATH, { ...fields, waitMs: 300 })).text())) void runClient();
        await Bun.sleep(10);
      }
    } catch {
      // Stopped by the test.
    }
  })();
  return {
    asks,
    /** The answer's words, then its end; what the Inbox said to each. */
    async answer(askId: string, words: string[]): Promise<string[]> {
      const said: string[] = [];
      for (const text of words) said.push(`${(await post(`${base}${SESSION_BRIDGE_EVENT_PATH}`, { type: "delta", askId, text })).status}`);
      const done = await post(`${base}${SESSION_BRIDGE_EVENT_PATH}`, { type: "done", askId, answer: words.join("") });
      said.push(`${done.status} ${await done.text()}`);
      open.delete(askId);
      return said;
    },
    /** Until the Inbox has heard it free again (a poll that says ready after the last answer). */
    idle: async () => {
      const from = readyPolls;
      await waitFor("the session there says it is free", () => readyPolls > from + 1);
    },
    stop: () => stop.abort(),
  };
}

/** The window's Ask AI session there and its query, through this Inbox: the answer's words as they stream back. */
async function farQuery(here: Machine, far: string, providerId: string, prompt: string) {
  const made = (await (await windowPost(here, `${far}/ask/ai/session`, { providerId, context: { mode: "annotate", annotate: { filePath: "", content: "" } } })).json()) as Json;
  const sessionId = made.sessionId as string;
  const deltas: string[] = [];
  const finished = (async () => {
    const response = await windowPost(here, `${far}/ask/ai/query`, { sessionId, prompt });
    const decoder = new TextDecoder();
    let text = "";
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      text += decoder.decode(chunk, { stream: true });
      const lines = text.split("\n");
      text = lines.pop()!;
      for (const line of lines) if (line.startsWith("data: {")) {
        const message = JSON.parse(line.slice(6)) as Json;
        if (message.type === "text_delta") deltas.push(message.delta as string);
      }
    }
  })();
  return { sessionId, deltas, finished };
}

/** The frames of one event a stream carries, as they come. */
function listenFor(url: string, event: string) {
  const seen: Json[] = [];
  const stop = new AbortController();
  void (async () => {
    try {
      const response = await fetch(url, { signal: stop.signal });
      const decoder = new TextDecoder();
      let buffer = "";
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        buffer += decoder.decode(chunk, { stream: true });
        let cut: number;
        while ((cut = buffer.indexOf("\n\n")) >= 0) {
          const block = buffer.slice(0, cut);
          buffer = buffer.slice(cut + 2);
          const data = /^data: (.+)$/m.exec(block)?.[1];
          if (/^event: (.+)$/m.exec(block)?.[1] === event && data) seen.push(JSON.parse(data) as Json);
        }
      }
    } catch {
      // Stopped.
    }
  })();
  return { seen, stop: () => stop.abort() };
}

/** A TCP relay in front of an Inbox: Studio's link to Laptop goes through it, so the test can stop its bytes (a
 * computer asleep, its Inbox still running) and let them go again. */
function linkRelay(port: () => number) {
  let held = false;
  const pairs = new Set<[Socket, Socket]>();
  const flow = ([a, b]: [Socket, Socket]) => {
    a.pipe(b);
    b.pipe(a);
  };
  const server: Server = createServer((client) => {
    const pair: [Socket, Socket] = [client, connect(port(), "127.0.0.1")];
    pairs.add(pair);
    const end = () => {
      pairs.delete(pair);
      for (const socket of pair) socket.destroy();
    };
    for (const socket of pair) socket.on("error", end).on("close", end);
    if (held) for (const socket of pair) socket.pause();
    else flow(pair);
  });
  return {
    listen: () => new Promise<string>((done) => server.listen(0, "127.0.0.1", () => done(`http://127.0.0.1:${(server.address() as { port: number }).port}`))),
    hold() {
      held = true;
      for (const [a, b] of pairs) {
        a.unpipe(b);
        b.unpipe(a);
        a.pause();
        b.pause();
      }
    },
    release() {
      held = false;
      for (const pair of pairs) flow(pair);
    },
    close: () => {
      for (const pair of pairs) for (const socket of pair) socket.destroy();
      server.close();
    },
  };
}

const viewedThere = (m: Machine) => [...(m.server.store.message(m.review.message)?.guide_viewed ?? [])].sort();
const stateOf = async (here: Machine, there: Machine) => ((await getJson(here, "/api/inbox/machines")).machines as Json[]).find((x) => x.id === there.id)?.state ?? null;
const heldFor = async (here: Machine, there: Machine) => ((await getJson(here, `/api/inbox/outbox?machine=${there.id}`)).waiting as Json[]).filter((e) => /\/guide\/viewed$/.test(e.route));

describe("a linked computer's reads of the other's threads, two real Inboxes linked both ways (mark `linked-reads`)", () => {
  const dirs: string[] = [];
  const sandboxWas = process.env.PLANNOTATOR_TEST_SANDBOX;
  let studio: Machine;
  let laptop: Machine;
  let phoneToken = "";
  let relay: ReturnType<typeof linkRelay>;

  const scratch = (prefix: string) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
    dirs.push(dir);
    return dir;
  };
  const boot = (m: Pick<Machine, "data" | "phones" | "steps">) =>
    startInboxServer({ dataDir: m.data, binaryPath: null, phones: m.phones, steps: m.steps, codeReview: true, coordinator: true, tailscale, readProjectRepo: async () => null });

  /** Stop `m`, run `away` while the other sees it away, start it again, and wait until the other sees it back. */
  async function whileAway(m: Machine, other: Machine, away: () => Promise<void>): Promise<void> {
    m.server.stop();
    await waitFor(`${m.name} away on ${other.name}`, async () => (await stateOf(other, m)) === "offline", 30_000);
    await away();
    m.server = await boot(m);
    await waitFor(`${m.name} back on ${other.name}`, async () => (await stateOf(other, m)) === "online", 45_000);
  }

  beforeAll(async () => {
    process.env.PLANNOTATOR_TEST_SANDBOX = "1";
    const machines: Machine[] = [];
    for (const [name, projectName, phones, steps] of [
      ["Studio", "fern-api", false, false],
      ["Laptop", "harbor", true, true],
    ] as const) {
      const root = scratch(`plannotator-linked-reads-${name.toLowerCase()}-`);
      const made = project(root, projectName, name);
      const m = { name, data: join(root, "data"), phones, steps, id: "", project: made.dir, review: { message: "", thread: "" }, tokenThere: "" } as Machine;
      m.server = await boot(m);
      m.id = (await getJson(m, "/api/inbox/health")).inbox_id as string;
      m.review = await sendReview(m, made.patch);
      // The agent's checklist, on its review's thread.
      m.server.store.setThreadSteps({ thread_id: m.review.thread, agent: { kind: "agent", host: "claude-code", session: `ses_${name.toLowerCase()}`, name: "Claude Code" }, steps: [{ step: `Raise the retry budget on ${name}`, status: "doing" }, { step: "Ship it", status: "todo" }] });
      machines.push(m);
    }
    [studio, laptop] = machines as [Machine, Machine];
    relay = linkRelay(() => laptop.server.port);
    const relayed = await relay.listen();
    const offered = (await (await fetch(`${at(laptop)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
    const linked = await fetch(`${at(studio)}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: relayed, back: at(studio) }) });
    expect(linked.status).toBe(201);
    const tokenOf = (m: Machine, there: Machine) => ((JSON.parse(readFileSync(join(m.data, "inbox", "machines.json"), "utf8")) as Json).links as Json[]).find((l) => l.id === there.id)!.token as string;
    for (const [here, there] of [
      [studio, laptop],
      [laptop, studio],
    ] as const) {
      await waitFor(`${here.name} has read ${there.name}'s list with the mark`, async () => {
        const view = ((await getJson(here, "/api/inbox/machines")).machines as Json[]).find((x) => x.id === there.id);
        return view?.state === "online" && (view.marks as string[]).includes("linked-reads");
      });
      here.tokenThere = tokenOf(here, there);
    }
    // A phone paired with Laptop.
    const made = (await (await fetch(`${at(laptop)}/api/inbox/pairing`, { method: "POST", body: "{}" })).json()) as Json;
    const paired = await fetch(`${at(laptop)}/api/inbox/device/pair`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: made.offer.code, name: "iPhone", platform: "ios" }) });
    expect(paired.status).toBe(201);
    phoneToken = ((await paired.json()) as Json).token as string;
  }, 120_000);

  afterAll(() => {
    relay?.close();
    studio?.server.stop();
    laptop?.server.stop();
    if (sandboxWas === undefined) delete process.env.PLANNOTATOR_TEST_SANDBOX;
    else process.env.PLANNOTATOR_TEST_SANDBOX = sandboxWas;
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });

  const both = () =>
    [
      [studio, laptop],
      [laptop, studio],
    ] as const;

  test("a thread's asks read, and marked not done, on the machine that keeps them, both ways", async () => {
    for (const [here, there] of [[studio, laptop], [laptop, studio]] as const) {
      const agent = { kind: "agent" as const, host: "claude-code", session: `ses_${there.name.toLowerCase()}`, name: "Claude Code" };
      there.server.store.setThreadAsks({ thread_id: there.review.thread, agent, asks: [{ key: "budget", name: "Raise the retry budget", state: "complete", now: "Five tries now" }] });
      const read = async () => ((await (await windowGet(here, `/api/inbox/m/${there.id}/threads/${there.review.thread}/steps`)).json()) as Json).asks as Json[];
      expect(await read()).toMatchObject([{ key: "budget", state: "complete", now: "Five tries now" }]);
      const marked = await windowPost(here, `/api/inbox/m/${there.id}/threads/${there.review.thread}/asks`, { key: "budget", done: false });
      expect(marked.status).toBe(200);
      expect(there.server.store.threadAsks(there.review.thread)[0]).toMatchObject({ state: "open", mark: { done: false, told: [] } });
      expect(await read()).toMatchObject([{ key: "budget", state: "open" }]);
    }
  });

  test("an agent's asks for the other computer's thread are kept there, both ways, and a mark it read there no longer holds it back", async () => {
    for (const [here, there] of [[studio, laptop], [laptop, studio]] as const) {
      const agent = { agent_session: `ses_far_${here.name.toLowerCase()}`, agent_host: "claude-code", agent_name: "Claude Code" };
      const thread = there.review.thread;
      const asks = (state: string) => callTool(here, "steps", { ...agent, thread_id: thread, asks: [{ key: "chart", name: "A new chart", state }] });
      expect(await asks("complete")).toContain("complete.");
      const kept = () => there.server.store.threadAsks(thread).find((ask) => ask.key === "chart");
      expect(kept()).toMatchObject({ state: "complete", agent: { session: agent.agent_session } });
      there.server.store.markThreadAsk(thread, "chart", false);
      expect(await callTool(here, "read_thread", { agent_session: agent.agent_session, thread_id: thread })).toContain("the person marked it not done");
      await asks("complete");
      expect(kept()!.state).toBe("complete");
    }
  });

  test("a thread's steps read under its own machine's Steps switch, whatever this computer's", async () => {
    // Laptop's switch on (Studio's off): Studio's window reads Laptop's checklist.
    const fromStudio = (await (await windowGet(studio, `/api/inbox/m/${laptop.id}/threads/${laptop.review.thread}/steps`)).json()) as Json;
    expect(fromStudio.on).toBe(true);
    expect((fromStudio.steps as Json[])[0].steps.map((s: Json) => s.step)).toEqual(["Raise the retry budget on Laptop", "Ship it"]);
    // Studio's switch off (Laptop's on): Laptop's window reads none of Studio's, though Studio keeps one.
    expect(studio.server.store.threadSteps(studio.review.thread)).toHaveLength(1);
    const fromLaptop = (await (await windowGet(laptop, `/api/inbox/m/${studio.id}/threads/${studio.review.thread}/steps`)).json()) as Json;
    expect([fromLaptop.on, fromLaptop.steps]).toEqual([false, []]);
    // A changed step is read there again.
    laptop.server.store.setThreadSteps({ thread_id: laptop.review.thread, agent: { kind: "agent", host: "claude-code", session: "ses_laptop", name: "Claude Code" }, steps: [{ step: "Raise the retry budget on Laptop", status: "done" }, { step: "Ship it", status: "doing" }] });
    const again = (await (await windowGet(studio, `/api/inbox/m/${laptop.id}/threads/${laptop.review.thread}/steps`)).json()) as Json;
    expect((again.steps as Json[])[0].steps.map((s: Json) => s.status)).toEqual(["done", "doing"]);
  }, 30_000);

  test("a guided review's whole file, picture sides, Markdown picture and package changes: that machine's, for the window only", async () => {
    for (const [here, there] of both()) {
      const id = there.review.message;
      const guide = `/api/inbox/m/${there.id}/messages/${id}/guide`;
      const reads = {
        file: `${guide}/file?path=${encodeURIComponent("src/retry.ts")}`,
        image: `${guide}/review-image?path=${encodeURIComponent("assets/chart.png")}&side=new&snapshot=${id}`,
        markdown: `${guide}/review-markdown-image?doc=NOTES.md&side=new&src=${encodeURIComponent("assets/chart.png")}&snapshot=${id}`,
        packages: `${guide}/package-changes?snapshot=${id}`,
      };

      const file = await windowGet(here, reads.file);
      expect(file.status).toBe(200);
      expect(file.headers.get("content-type")).toBe("application/json; charset=utf-8");
      expect(file.headers.get("cache-control")).toBe("no-store");
      expect(((await file.json()) as Json).newContent).toBe(`export const tries = 5;\n// ${there.name}\n`);

      for (const picture of [reads.image, reads.markdown]) {
        const answer = await windowGet(here, picture);
        expect(answer.status).toBe(200);
        // An image only, under this Inbox's picture headers: that machine's bytes.
        expect(answer.headers.get("content-type")).toBe("image/png");
        expect(answer.headers.get("x-content-type-options")).toBe("nosniff");
        expect(answer.headers.get("content-security-policy")).toBeTruthy();
        expect(Buffer.from(await answer.arrayBuffer()).equals(png(`${there.name} after`))).toBe(true);
      }

      const cards = (await (await windowGet(here, reads.packages)).json()) as { cards: { path: string; changes: { name: string; kind: string }[] }[] };
      expect(cards.cards.flatMap((card) => card.changes.map((c) => `${card.path} ${c.name} ${c.kind}`)).sort()).toEqual(["package.json left-pad upgraded", "package.json tiny-queue added"]);

      // An agent's or a script's bare call on this computer: refused here, as a far file is.
      for (const path of Object.values(reads)) {
        const bare = await fetch(`${at(here)}${path}`);
        expect([path, bare.status, ((await bare.json()) as Json).code]).toEqual([path, 403, "window_only"]);
      }
    }
    // A phone's token at Laptop's door: the unknown route, as before these reads were on it.
    const id = laptop.review.message;
    for (const [method, route] of [
      ["GET", `messages/${id}/guide/file?path=src%2Fretry.ts`],
      ["GET", `messages/${id}/guide/review-image?path=assets%2Fchart.png&side=new&snapshot=${id}`],
      ["GET", `messages/${id}/guide/review-markdown-image?doc=NOTES.md&side=new&src=assets%2Fchart.png&snapshot=${id}`],
      ["GET", `messages/${id}/guide/package-changes?snapshot=${id}`],
      ["POST", `messages/${id}/guide/viewed`],
      ["GET", `threads/${laptop.review.thread}/steps`],
      ["GET", `open-in/file/code?thread=${laptop.review.thread}&path=src%2Fretry.ts`],
      ["GET", `open-in/file?thread=${laptop.review.thread}&path=src%2Fretry.ts`],
    ] as const) {
      const phone = await fetch(`${at(laptop)}/api/inbox/device/${route}`, {
        method,
        headers: { Authorization: `Bearer ${phoneToken}`, ...(method === "POST" ? { "Content-Type": "application/json" } : {}) },
        ...(method === "POST" ? { body: JSON.stringify({ path: "src/retry.ts", viewed: true, idempotency_key: "phone-1" }) } : {}),
      });
      expect([route, phone.status, ((await phone.json()) as Json).code]).toEqual([route, 404, "device_route_not_found"]);
    }
    expect(viewedThere(laptop)).toEqual([]);
  }, 60_000);

  test("a code span's hover and the file check: answered for the window through the real door, refused there without its mark", async () => {
    for (const [here, there] of both()) {
      const query = new URLSearchParams({ thread: there.review.thread, message: there.review.message, path: "src/retry.ts" }).toString();
      // The window's read: the forward adds the window's mark, the far door's dispatch keeps it, and the far Inbox answers.
      const hover = await windowGet(here, `/api/inbox/m/${there.id}/open-in/file/code?${query}`);
      expect(hover.status).toBe(200);
      expect(((await hover.json()) as Json).contents).toBe(`export const tries = 5;\n// ${there.name}\n`);
      const check = (await (await windowGet(here, `/api/inbox/m/${there.id}/open-in/file?${query}`)).json()) as Json;
      expect(check.found).toBe(true);
      // The path on that machine (its Copy path), never one on this computer.
      expect(check.path).toBe(join(there.project, "src/retry.ts"));
      // A bare call here, and this machine's own token at that door without the window's mark: refused.
      expect((await fetch(`${at(here)}/api/inbox/m/${there.id}/open-in/file/code?${query}`)).status).toBe(403);
      const door = (headers: Record<string, string>) => fetch(`${at(there)}/api/inbox/device/open-in/file/code?${query}`, { headers: { Authorization: `Bearer ${here.tokenThere}`, ...headers } });
      const unmarked = await door({});
      expect([unmarked.status, ((await unmarked.json()) as Json).code]).toEqual([403, "window_only"]);
      expect((await door({ "X-Plannotator-Window": "1" })).status).toBe(200);
      // Launching an app there is on no door.
      const launch = await windowPost(here, `/api/inbox/m/${there.id}/open-in/file`, { thread: there.review.thread, path: "src/retry.ts", app_id: "vscode" });
      expect(launch.ok).toBe(false);
    }
  }, 60_000);

  test("Viewed, one file's change: held while that machine is away, then lands once; a tick before it and one made there meanwhile both stay", async () => {
    for (const [here, there] of both()) {
      const route = `/api/inbox/m/${there.id}/messages/${there.review.message}/guide/viewed`;
      // This computer's own review, as it was: no tick of the other's lands here.
      const ownBefore = viewedThere(here);
      // Online: it lands there at once.
      const now = await windowPost(here, route, { path: "src/retry.ts", viewed: true });
      expect(now.status).toBe(200);
      expect(viewedThere(there)).toEqual(["src/retry.ts"]);
      // Ticked on that machine's own window, after this window last read the review.
      expect((await windowPost(there, `/api/inbox/messages/${there.review.message}/guide/viewed`, { path: "NOTES.md", viewed: true })).status).toBe(200);

      await whileAway(there, here, async () => {
        // A tick while it is away: held, never refused.
        const held = await windowPost(here, route, { path: "assets/chart.png", viewed: true });
        expect(held.status).toBe(202);
        // The review opened again (its outbox read), then a second file ticked: both wait, each as its own file.
        const reopened = await heldFor(here, there);
        expect(reopened.map((e) => e.viewed)).toEqual([{ path: "assets/chart.png", viewed: true }]);
        expect((await windowPost(here, route, { path: "package.json", viewed: true })).status).toBe(202);
        expect((await heldFor(here, there)).map((e) => e.viewed)).toEqual([
          { path: "assets/chart.png", viewed: true },
          { path: "package.json", viewed: true },
        ]);
      });
      await waitFor(`the held ticks land on ${there.name}`, async () => (await heldFor(here, there)).length === 0, 30_000);
      // Every tick: the one before, the one made there meanwhile, and both held ones; none undone, none twice.
      expect(viewedThere(there)).toEqual(["NOTES.md", "assets/chart.png", "package.json", "src/retry.ts"]);
      expect(new Set(there.server.store.message(there.review.message)!.guide_viewed).size).toBe(4);
      expect(viewedThere(here)).toEqual(ownBefore);
    }
  }, 240_000);

  test("search with a Tag filter finds the far thread by the far computer's tag", async () => {
    for (const [here, there] of both()) {
      const tag = there.server.store.createInitiative({ name: `Release on ${there.name}`, by: { kind: "person" } });
      expect((await windowPost(there, `/api/inbox/threads/${there.review.thread}/tags`, { tag: tag.id, on: true })).status).toBe(200);
      const found = await waitFor(`${there.name}'s tagged thread in ${here.name}'s search`, async () => {
        const answer = await getJson(here, `/api/inbox/search?q=${encodeURIComponent("Retry budget")}&tag=${tag.id}&machines=1`);
        const rows = (answer.groups?.threads ?? []) as Json[];
        return rows.some((row) => row.thread_id === there.review.thread) ? { answer, rows } : null;
      });
      expect(found.rows.find((row) => row.thread_id === there.review.thread)!.project.machine).toBe(there.id);
      // This computer's own thread is in no tag of that id: not found by it.
      expect(found.rows.some((row) => row.thread_id === here.review.thread)).toBe(false);
      expect(found.answer.unanswered).toBeUndefined();
    }
  }, 60_000);

  test("Side chat on the other's thread (mark `side-chat`): asked of its session there once, streamed here, kept there and read the same from both; Stop; away", async () => {
    for (const [here, there] of both()) {
      await waitFor(`${here.name} reads ${there.name}'s side-chat mark`, async () => (((await getJson(here, "/api/inbox/machines")).machines as Json[]).find((x) => x.id === there.id)?.marks as string[] | undefined)?.includes("side-chat") === true);
      const thread = there.review.thread;
      const far = `/api/inbox/m/${there.id}`;
      const agent = await askAgent(there, `ses_${there.name.toLowerCase()}`);
      const frames = listenFor(`${at(here)}/api/inbox/events?machines=1&window=winSide${here.name}`, "ask");
      try {
        // Whether it can be asked, and why not, is that machine's: its session's live connection there.
        await waitFor(`${there.name}'s session can be asked from ${here.name}`, async () => ((await (await windowGet(here, `${far}/threads/${thread}/ask`)).json()) as Json).can_ask === true);
        // Only this Inbox's window: an agent's bare read here is refused, and a phone at that door finds no such route.
        expect((await fetch(`${at(here)}${far}/threads/${thread}/ask`)).status).toBe(403);
        if (there === laptop) expect((await fetch(`${at(laptop)}/api/inbox/device/threads/${thread}/ask`, { headers: { Authorization: `Bearer ${phoneToken}` } })).status).toBe(404);
        // This Inbox keeps no chat of it, and never answers it as its own.
        expect((await windowGet(here, `/api/inbox/threads/${thread}/ask`)).status).toBe(404);
        // The door answers a linked machine's window alone: that machine's own call (no window header) is refused on
        // every side chat route, a phone finds none of them, and the header without the door's token is nothing.
        const door = (route: string, token: string, extra: Record<string, string> = {}) =>
          fetch(`${at(there)}/api/inbox/device/${route}`, route === "ask" || route === `threads/${thread}/ask` && !extra.post
            ? { headers: { Authorization: `Bearer ${token}` } }
            : { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ turn_id: "turn-side-bare-0001", question: "Bare?", seen_at: new Date().toISOString(), providerId: "x", sessionId: "x", prompt: "Bare?" }) });
        const posts = [`threads/${thread}/ask`, `threads/${thread}/ask/seen`, `threads/${thread}/ask/stop`, "ask/ai/session", "ask/ai/query", "ask/ai/abort"];
        for (const route of ["ask", `threads/${thread}/ask`]) expect([route, (await door(route, here.tokenThere)).status]).toEqual([route, 403]);
        for (const route of posts) expect([route, (await door(route, here.tokenThere, { post: "1" })).status]).toEqual([route, 403]);
        if (there === laptop) for (const route of posts) expect([route, (await door(route, phoneToken, { post: "1" })).status]).toEqual([route, 404]);
        const headerOnly = await fetch(`${at(there)}/api/inbox/threads/${thread}/ask`, { method: "POST", headers: { "Content-Type": "application/json", "X-Plannotator-Window": "1" }, body: JSON.stringify({ turn_id: "turn-side-bare-0002", question: "Bare?" }) });
        expect(headerOnly.status).toBe(403);
        expect(agent.asks.length).toBe(0);

        const turn = `turn-side-${here.name.toLowerCase()}-0001`;
        const posted = (await (await windowPost(here, `${far}/threads/${thread}/ask`, { turn_id: turn, question: "Why five tries?" })).json()) as Json;
        expect(posted.turn.session).toBe(`ses_${there.name.toLowerCase()}`);
        expect(posted.provider_id).toBeString();
        const answer = await farQuery(here, far, posted.provider_id as string, "Why five tries?");
        await waitFor(`the question reached ${there.name}'s session`, () => agent.asks.length === 1);
        expect(agent.asks[0]!.text).toContain("Why five tries?");
        await agent.answer(agent.asks[0]!.askId, ["Three ", "timed out."]);
        await answer.finished;
        expect(answer.deltas).toEqual(["Three ", "timed out."]);
        expect(agent.asks.length).toBe(1);
        // The same turn sent again through the forward (a retry) finds its turn: one turn, asked once.
        const retried = await windowPost(here, `${far}/threads/${thread}/ask`, { turn_id: turn, question: "Why five tries?" });
        expect(retried.status).toBeLessThan(300);
        expect((((await retried.json()) as Json).conversation?.turns as Json[] | undefined)?.filter((t) => t.id === turn)).toHaveLength(1);
        expect(agent.asks.length).toBe(1);
        // Kept with the thread on its machine: its own window and this one read the same chat.
        await waitFor("the answer saved there", async () => ((await (await windowGet(there, `/api/inbox/threads/${thread}/ask`)).json()) as Json).conversation?.turns?.[0]?.answer === "Three timed out.");
        const mine = ((await (await windowGet(there, `/api/inbox/threads/${thread}/ask`)).json()) as Json).conversation;
        expect(((await (await windowGet(here, `${far}/threads/${thread}/ask`)).json()) as Json).conversation).toEqual(mine);
        await waitFor(`${there.name}'s chat change told to ${here.name}'s window`, () => frames.seen.some((f) => f.thread_id === thread && f.machine === there.id));
        // The chat list here names it.
        expect(((await (await windowGet(here, `${far}/ask`)).json()) as Json).chats.map((c: Json) => c.thread_id)).toContain(thread);

        // The link drops mid-answer (Laptop asleep to Studio, its Inbox still running): the wait here ends with the
        // link, the answer goes on there and is saved with the thread, and Studio reads it once Laptop is back.
        if (here === studio) {
          const third = "turn-side-studio-0003";
          const before = agent.asks.length;
          await agent.idle();
          const asked = (await (await windowPost(here, `${far}/threads/${thread}/ask`, { turn_id: third, question: "And seven?" })).json()) as Json;
          expect(asked.provider_id).toBeString();
          const waiting = await farQuery(here, far, asked.provider_id as string, "And seven?");
          await waitFor("the third question reached the session", () => agent.asks.length === before + 1);
          let ended = false;
          void waiting.finished.then(() => (ended = true), () => (ended = true));
          relay.hold();
          await waitFor(`${there.name} away on ${here.name}`, async () => (await stateOf(here, there)) !== "online", 40_000);
          await waitFor("the answer's wait here ended with the link", () => ended, 5_000);
          const said = await agent.answer(agent.asks[before]!.askId, ["Seven ", "is plenty."]);
          let kept: Json | undefined;
          await waitFor("the answer saved there", async () => (kept = (((await (await windowGet(there, `/api/inbox/threads/${thread}/ask`)).json()) as Json).conversation.turns as Json[]).find((t) => t.id === third))?.answer === "Seven is plenty.").catch((error) => {
            throw new Error(`${error instanceof Error ? error.message : error}: the turn there is ${JSON.stringify(kept)}, the agent was told ${JSON.stringify(said)}`);
          });
          relay.release();
          await waitFor(`${there.name} back on ${here.name}`, async () => (await stateOf(here, there)) === "online", 60_000);
          const read = ((await (await windowGet(here, `${far}/threads/${thread}/ask`)).json()) as Json).conversation.turns as Json[];
          expect(read.filter((t) => t.id === third).map((t) => t.answer)).toEqual(["Seven is plenty."]);
          expect(agent.asks.length).toBe(before + 1);
        }

        // Stop: the second question, stopped from here, is stopped there.
        const second = `turn-side-${here.name.toLowerCase()}-0002`;
        await agent.idle();
        const asksBefore = agent.asks.length;
        const again = (await (await windowPost(here, `${far}/threads/${thread}/ask`, { turn_id: second, question: "And six?" })).json()) as Json;
        const stopping = await farQuery(here, far, again.provider_id as string, "And six?");
        await waitFor("the second question reached the session", () => agent.asks.length === asksBefore + 1);
        expect(((await (await windowPost(here, `${far}/threads/${thread}/ask/stop`, { turn_id: second })).json()) as Json).stopped).toBe(true);
        expect((await windowPost(here, `${far}/ask/ai/abort`, { sessionId: stopping.sessionId })).status).toBe(200);
        await stopping.finished;
        const stopped = ((await (await windowGet(there, `/api/inbox/threads/${thread}/ask`)).json()) as Json).conversation.turns as Json[];
        expect(stopped.find((t) => t.id === second)?.stopped).toBe(true);

        // The agent there leaves: that Inbox tells this window the thread's chat changed (no read on a timer here), and
        // the read says why it can't be asked now.
        const told = frames.seen.length;
        agent.stop();
        await waitFor(`${there.name}'s agent leaving told to ${here.name}'s window`, () => frames.seen.slice(told).some((f) => f.thread_id === thread && f.machine === there.id), 60_000);
        const left = (await (await windowGet(here, `${far}/threads/${thread}/ask`)).json()) as Json;
        expect(left.can_ask).toBe(false);
        expect(["not_connected", "session_ended"]).toContain(left.ask_reason);
      } finally {
        agent.stop();
        frames.stop();
      }

      // Away: asked nothing, answered at once in that machine's words, nothing saved anywhere.
      const turns = (((await (await windowGet(there, `/api/inbox/threads/${thread}/ask`)).json()) as Json).conversation.turns as Json[]).length;
      await whileAway(there, here, async () => {
        const started = Date.now();
        const read = await windowGet(here, `${far}/threads/${thread}/ask`);
        expect(read.status).toBe(503);
        expect(((await read.json()) as Json).code).toBe("machine_offline");
        const asked = await windowPost(here, `${far}/threads/${thread}/ask`, { turn_id: `turn-side-${here.name.toLowerCase()}-away`, question: "Still there?" });
        expect(asked.status).toBe(503);
        expect(Date.now() - started).toBeLessThan(5_000);
      });
      expect((((await (await windowGet(there, `/api/inbox/threads/${thread}/ask`)).json()) as Json).conversation.turns as Json[]).length).toBe(turns);
    }
  }, 240_000);

  test("a thread a linked computer's coordinator holds takes asks only once the person has written there", async () => {
    const project = studio.server.store.ensureProject({ name: "desk", root: "/work/desk" });
    const chat = studio.server.store.startPersonThread({ project_id: project.id, body: "Keep it moving.", to: { host: "codex", session: "ses_rel" }, idempotency_key: "chat" }).message;
    expect((await windowPost(studio, "/api/inbox/coordinators", { thread_id: chat.id, name: "Release" })).status).toBe(200);
    const worker = { agent_session: "ses_worker", agent_host: "claude-code", agent_name: "Claude Code" };
    const store = () => laptop.server.store;
    const home = store().message(laptop.review.thread)!.project_id;
    const thread = store().sendMessage({ project_id: home, author: { kind: "agent", host: "claude-code", session: "ses_worker", name: "Claude Code" }, body: "Ready.", subject: "Worker" }).message.id;
    // What a start on Laptop leaves on the coordinator's record.
    await whileAway(studio, laptop, async () => {
      const file = join(studio.data, "inbox", "coordinators.json");
      const kept = JSON.parse(readFileSync(file, "utf8")) as Json;
      kept.coordinators[0].managed.push({ thread_id: thread, how: "started", from_message_id: null, added_at: new Date().toISOString(), machine: laptop.id });
      kept.coordinators[0].name = "Release with a worker";
      writeFileSync(file, JSON.stringify(kept));
    });
    const log = () => callTool(laptop, "steps", { ...worker, thread_id: thread, asks: [{ key: "menu", name: "A shorter menu" }] });
    // Laptop's own list leaves its own threads out of a far coordinator's, so the new name says the record came.
    await waitFor("Laptop hears of the coordinator's thread", async () => ((await (await windowGet(laptop, "/api/inbox/coordinators?machines=1")).json()) as Json).coordinators?.some((c: Json) => c.name === "Release with a worker"), 30_000);
    expect(await log()).toContain("Asks not saved");
    expect(store().threadAsks(thread)).toEqual([]);
    store().sendReply(thread, { idempotency_key: "k-menu", words: "Make the menu shorter." });
    expect(await log()).toContain("Asks saved");
    expect(store().threadAsks(thread).map((ask) => ask.key)).toEqual(["menu"]);
  }, 120_000);

  test("a held call its agent heard nothing of does not count as told of the person's mark", async () => {
    const agent = { agent_session: "ses_far_mark", agent_host: "claude-code", agent_name: "Claude Code" };
    const thread = laptop.review.thread;
    const store = () => laptop.server.store;
    const complete = () => callTool(studio, "steps", { ...agent, thread_id: thread, asks: [{ key: "print", name: "A print view", state: "complete" }] });
    const ask = () => store().threadAsks(thread).find((one) => one.key === "print")!;
    await complete();
    store().markThreadAsk(thread, "print", false);
    let said = "";
    await whileAway(laptop, studio, async () => {
      said = await complete();
    });
    expect(said).toContain("Waiting for");
    // The next call waits behind the held one, so that one has landed: the mark stands, and only now is it told.
    expect(await complete()).toContain("kept as the person marked it");
    expect(ask().state).toBe("open");
    await complete();
    expect(ask().state).toBe("complete");
  }, 120_000);

  // Last: its agent is that thread's newest writer from here on, so its owner.
  test("a message held for a computer that is away arrives, whatever that computer makes of its asks", async () => {
    const agent = { agent_session: "ses_far_held", agent_host: "claude-code", agent_name: "Claude Code" };
    const send = () => callTool(studio, "send_message", { ...agent, project_path: studio.project, reply_to: laptop.review.thread, body: "The budget is five now.", idempotency_key: "held-asks", asks: [{ key: "unheard-of", state: "blocked" }] });
    let said = "";
    await whileAway(laptop, studio, async () => {
      said = await send();
    });
    expect(said).toContain("your message goes into thread");
    const arrived = () => laptop.server.store.thread(laptop.review.thread)!.messages.filter((m) => m.body === "The budget is five now.").length;
    await waitFor("the held message on Laptop", () => arrived() > 0, 30_000);
    // Sent again: Studio waits for its first to be noted as delivered, and Laptop has it once.
    expect(await send()).not.toContain("your message goes into thread");
    expect(arrived()).toBe(1);
  }, 120_000);
});

describe("an older linked machine (its list names no `linked-reads`)", () => {
  test("a search without a Tag filter asks it as before; a Tag search never asks it, and does not name it unanswered", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-linked-reads-older-")));
    const id = "ibx_01K0000000000000000000000Q";
    const asked: string[] = [];
    const door = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 0,
      fetch(req) {
        const url = new URL(req.url);
        const route = url.pathname.replace("/api/inbox/device/", "");
        asked.push(`${route}${url.search}`);
        if (route === "health") return Response.json({ ok: true, inbox_id: id, machine_links: 1, version: "0.28.62" });
        if (route === "events") return new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode(`event: hello\ndata: {"cursor":0}\n\n`)) }), { headers: { "Content-Type": "text/event-stream" } });
        if (route === "threads") return Response.json({ cursor: 0, sections: [{ id: "new", threads: [] }], projects: [], pins: [], marks: ["tags"] });
        if (route === "search") return Response.json({ serverSession: "s", q: url.searchParams.get("q") ?? "", terms: [], took_ms: 1, indexing: false, threads: 0, totals: { threads: 0, messages: 0, files: 0, projects: 0, comments: 0 }, groups: { threads: [] }, recent: null });
        return Response.json({ code: "device_route_not_found", error: "Not a phone route." }, { status: 404 });
      },
    });
    const dataDir = join(root, "data");
    mkdirSync(join(dataDir, "inbox"), { recursive: true });
    writeFileSync(join(dataDir, "inbox", "machines.json"), JSON.stringify({ v: 1, self: { id: "ibx_01K00000000000000000000009" }, links: [{ id, name: "Laptop", token: "tok_0", transport: { kind: "tailnet", url: `http://127.0.0.1:${door.port}` }, device_id: null, linked_at: "2026-11-20T00:00:00Z" }] }), { mode: 0o600 });
    const sandboxWas = process.env.PLANNOTATOR_TEST_SANDBOX;
    process.env.PLANNOTATOR_TEST_SANDBOX = "1";
    const inbox = await startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale, readProjectRepo: async () => null });
    const base = `http://127.0.0.1:${inbox.port}`;
    try {
      await waitFor("the older machine's list", async () => {
        const view = (((await (await fetch(`${base}/api/inbox/machines`)).json()) as Json).machines as Json[]).find((m) => m.id === id);
        return view?.state === "online" && typeof view.list_cursor === "number";
      });
      const searches = () => asked.filter((one) => one.startsWith("search")).length;
      // Without a Tag filter it is asked, as before (once this Inbox's own index is ready).
      await waitFor("the older machine asked a plain search", async () => {
        await fetch(`${base}/api/inbox/search?q=notes&machines=1`);
        return searches() > 0;
      });
      const before = searches();
      const tag = inbox.store.createInitiative({ name: "Release", by: { kind: "person" } });
      const tagged = (await (await fetch(`${base}/api/inbox/search?q=notes&tag=${tag.id}&machines=1`)).json()) as Json;
      expect(tagged.unanswered).toBeUndefined();
      expect(searches()).toBe(before);
      // And nothing of the new reads was ever asked of it by the server on its own (the stream's own asks, which an
      // older Inbox ignores, are not reads).
      expect(asked.filter((one) => !one.startsWith("events?") && /steps|guide\/|open-in\//.test(one))).toEqual([]);
    } finally {
      inbox.stop();
      door.stop(true);
      if (sandboxWas === undefined) delete process.env.PLANNOTATOR_TEST_SANDBOX;
      else process.env.PLANNOTATOR_TEST_SANDBOX = sandboxWas;
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);
});
