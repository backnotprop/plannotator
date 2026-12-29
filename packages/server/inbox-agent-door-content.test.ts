/**
 * A paired cloud agent works from content (inbox-no-local-reads.ts): through the agent door's own handler, on a store,
 * with no Inbox running. A file outside every project (`elsewhere`) is never read for it, at send or later. An agent on this computer, given the same call, still reads it.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { inboxBlobPath, recordInboxAttachments } from "@plannotator/shared/inbox/attachments";
import { INBOX_MAX_REQUEST_BYTES, mcpAnswerOfResponse } from "@plannotator/shared/inbox/connection";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { INBOX_CARD_ACTION_ON, inboxCardAskBody, inboxCardStartBody, inboxPullStacks, type InboxPull } from "@plannotator/core/inbox-types";
import { pullHandoffMessage, shipMessage } from "@plannotator/core/inbox-pull-handoff";
import { pullRiskAutoBody } from "./inbox-pull-risk-auto-start";
import { inboxAgentFilesOf, openInboxAgentFile } from "./inbox-agent-files";
import { captureInboxInlineImages } from "@plannotator/shared/inbox/inline-images";
import { inboxMarkupsDir } from "@plannotator/shared/inbox/markups";
import { INBOX_CLOUD_HOSTS } from "@plannotator/core/inbox-cloud";
import { NEW_THREAD_FROM_MESSAGE_WORDS } from "@plannotator/core/inbox-reply-quote";
import { createInboxAgentDoor } from "./inbox-agent-door";
import { inboxDecisionExportRoute } from "./inbox-decision-export";
import { createInboxHtmlAssets } from "./inbox-attachments";
import { farSendMessage } from "./inbox-far-send";
import { farAgentReply, readFarFiles, type FarReplyDeps } from "./inbox-mcp-far-reply";
import { inboxUploadAttachments } from "@plannotator/shared/inbox/uploads";
import { ROUTES } from "./inbox-agent-routes";
import type { InboxCloudAgent, InboxCloudAgents } from "./inbox-cloud-agents";
import { createInboxMcpServer, type InboxMcpContext } from "./inbox-mcp";
import { createInboxImageCapture, inboxMessageImageRoute } from "./inbox-message-images";
import { createInboxScheduled, type InboxScheduled } from "./inbox-scheduled";
import { inboxScheduledContentSha, inboxScheduledFilesRead } from "./inbox-scheduled-approval";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const TOKEN = `tok_${"A".repeat(43)}`;
type Result = { isError?: boolean; content: { text: string }[]; structuredContent?: Record<string, any> };
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

export function contentWorld(mcp: Partial<InboxMcpContext> = {}, route?: (req: Request) => Promise<Response>) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-door-content-")));
  roots.push(root);
  const store = InboxStore.open(join(root, "data"));
  const ledgerRoot = join(root, "ledger");
  mkdirSync(join(ledgerRoot, "src"), { recursive: true });
  writeFileSync(join(ledgerRoot, "src", "pay.ts"), "export const pay = 1;\n");
  const ledger = store.ensureProject({ name: "ledger", root: ledgerRoot });
  // Outside every project: a picture and a text file, with bytes no other file here has.
  const outside = join(root, "outside");
  mkdirSync(outside);
  const elsewhereBytes = Buffer.concat([PNG, Buffer.from("elsewhere-picture")]);
  const elsewhere = { png: join(outside, "elsewhere.png"), txt: join(outside, "elsewhere.txt"), missing: join(outside, "missing.png") };
  writeFileSync(elsewhere.png, elsewhereBytes);
  writeFileSync(elsewhere.txt, "elsewhere-text\n");
  const agent: InboxCloudAgent = { session: "cloud.0123456789ab", name: "Fixer", preset: "other", url: null, key: null, project_id: null, created_at: "2026-11-21T00:00:00.000Z", key_set_at: null, key_rejected_at: null, device_id: "dev_1" };
  const place = join(store.dir, "cloud-agents", agent.session, "Fixer");
  mkdirSync(place, { recursive: true });
  const agents = {
    byDevice: (id: string) => (id === "dev_1" ? agent : null),
    homeRoot: () => place,
    home: () => store.ensureProject({ name: "Fixer", root: place }),
    homeName: () => "Fixer",
    seen: () => {},
  } as unknown as InboxCloudAgents;
  const device = { id: "dev_1", revoked_at: null };
  const devices = { byToken: (token: string) => (token === TOKEN ? device : null), byId: () => device, isOtherDevice: () => false, touch: () => {} };
  const resolved: string[] = [];
  // The Inbox's own context, as inbox.ts gives a local agent (a path names a project, made on first use).
  const local = {
    store,
    baseUrl: () => "http://localhost:1/",
    resolveProject: async (path: string) => {
      resolved.push(path);
      return store.projectByRoot(path) ?? store.ensureProject({ name: "made", root: path });
    },
    recordAttachments: (paths: readonly string[], _project: unknown, base: string) => recordInboxAttachments(store.dir, paths, { base, at: new Date().toISOString() }),
    ...mcp,
  } as InboxMcpContext;
  const door = createInboxAgentDoor({ store, agents, devices: () => devices as never, mcp: local, ...(route ? { route } : {}) });
  const call = async (tool: string, args: Record<string, unknown>): Promise<Result> => {
    const response = await door.handle(new Request("http://127.0.0.1/api/inbox/agent/call", { method: "POST", headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" }, body: JSON.stringify({ tool, arguments: args }) }));
    return ((await response.json()) as { result: Result }).result;
  };
  /** The same tool call from an agent on this computer: the Inbox's own context, no door. */
  const localCall = async (tool: string, args: Record<string, unknown>): Promise<Result> => {
    const handler = createMcpHandler(() => createInboxMcpServer(local), { legacy: "stateless", maxRequestBodySize: INBOX_MAX_REQUEST_BYTES });
    const response = await handler.fetch(new Request("http://127.0.0.1/mcp", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: { agent_session: "ses-local", agent_host: "claude-code", ...args } } }) }));
    return mcpAnswerOfResponse(response.status, await response.text())!.result as Result;
  };
  /** The tools the door serves a cloud agent (its context: the local one with `noLocalReads`), with their schemas. */
  const tools = async () => {
    const handler = createMcpHandler(() => createInboxMcpServer({ ...local, noLocalReads: true }), { legacy: "stateless", maxRequestBodySize: INBOX_MAX_REQUEST_BYTES });
    const response = await handler.fetch(new Request("http://127.0.0.1/mcp", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }) }));
    return (mcpAnswerOfResponse(response.status, await response.text())!.result as { tools: { name: string; inputSchema?: { properties?: Record<string, unknown> } }[] }).tools;
  };
  const error = (result: Result) => (result.isError ? result.content[0]!.text : null);
  /** Whether the elsewhere's bytes are anywhere the Inbox keeps a file. */
  const elsewhereKept = () => existsSync(inboxBlobPath(store.dir, sha(elsewhereBytes))) || existsSync(inboxBlobPath(store.dir, sha(Buffer.from("elsewhere-text\n"))));
  return { root, store, ledger, agent, place, elsewhere, elsewhereBytes, resolved, call, localCall, tools, error, elsewhereKept };
}

/** As Inboxes up to 0.29.52 sent a card nobody was asked about: those messages stay in people's threads. */
const oldCardMessageBody = (title: string, notes: string | null, id: string) => `${notes ?? title}\n\n(This is “${title}” on my Board, card ${id}. It is yours now: move it there as the work goes.)`;

describe("a cloud agent's files are the bytes it sent", () => {
  test("a path in attachments is refused before anything is kept, with one answer for every path", async () => {
    const w = contentWorld();
    const before = w.store.listRows({}).length;
    for (const tool of ["send_message", "submit_guide"]) {
      const answers = new Set<string | null>();
      for (const path of [w.elsewhere.txt, w.elsewhere.missing, "src/pay.ts"]) answers.add(w.error(await w.call(tool, { project: "ledger", body: "Notes.", attachments: [{ name: "a.md", data: Buffer.from("# a\n").toString("base64") }, path] })));
      expect([...answers]).toHaveLength(1);
      expect([...answers][0]).toStartWith(tool === "send_message" ? "validation_error: attachments[1]: not a file sent to this computer." : "validation_error: attachments[1]: ");
    }
    expect([w.store.listRows({}).length, w.elsewhereKept()]).toEqual([before, false]);
  });

  test("a picture its body names by a path is never read, at send, on the window's request or by the capture on open; a guide's intent too", async () => {
    const w = contentWorld();
    const sent = await w.call("send_message", { project: "ledger", body: `See ![a](${w.elsewhere.png}) and ![b](${w.elsewhere.missing})` });
    expect(w.error(sent)).toBeNull();
    const id = sent.structuredContent!.message_id as string;
    expect(w.store.message(id)!.inline_images ?? []).toEqual([]);
    const sentNothing = await w.call("send_message", { project: "ledger", body: "Plain." });
    // The send's own answer says nothing a plain send does not: the missing picture and the present one read alike.
    expect(Object.keys(sent.structuredContent!).sort()).toEqual(Object.keys(sentNothing.structuredContent!).sort());
    for (const path of [w.elsewhere.png, w.elsewhere.missing]) {
      const url = new URL(`http://127.0.0.1/api/inbox/messages/${id}/image?path=${encodeURIComponent(path)}`);
      expect((await inboxMessageImageRoute(new Request(url), url, w.store))!.status).toBe(404);
    }
    const capture = createInboxImageCapture(w.store);
    capture.schedule(w.store.message(id)!.thread_id);
    await capture.idle();
    capture.stop();
    expect(w.store.message(id)!.inline_images ?? []).toEqual([]);
    const guide = await w.call("submit_guide", { project: "ledger", guide: { title: "Pay", intent: `How pay works. ![scan](${w.elsewhere.png})`, sections: [{ title: "Pay", overview: "One.", diffs: [{ file: "src/pay.ts", summary: "Pay." }] }] }, patch: "diff --git a/src/pay.ts b/src/pay.ts\n--- a/src/pay.ts\n+++ b/src/pay.ts\n@@ -1 +1 @@\n-export const pay = 0;\n+export const pay = 1;\n" });
    expect(w.error(guide)).toBeNull();
    expect(w.store.message(guide.structuredContent!.message_id as string)!.inline_images ?? []).toEqual([]);
    expect(w.error(await w.call("fetch_file", { message_id: id, file: "elsewhere.png" }))).not.toBeNull();
    expect(w.elsewhereKept()).toBe(false);
  });

  /**
   * A world for the person's messages in a thread a cloud agent wrote in: the screen it names and the person's own
   * picture are both in the project. `pictures` captures the thread as the window's read does, then says what each
   * message kept and what the image route answers for it.
   */
  const personWorld = () => {
    const w = contentWorld();
    const screenBytes = Buffer.concat([PNG, Buffer.from("screen-picture")]);
    writeFileSync(join(w.ledger.root, "src", "screen.png"), screenBytes);
    writeFileSync(join(w.ledger.root, "src", "mine.png"), Buffer.concat([PNG, Buffer.from("own-picture")]));
    const sent = async (body: string) => {
      const result = await w.call("send_message", { project: "ledger", body });
      expect(w.error(result)).toBeNull();
      return w.store.message(result.structuredContent!.message_id as string)!;
    };
    const pictures = async (messageId: string) => {
      const capture = createInboxImageCapture(w.store);
      capture.schedule(w.store.message(messageId)!.thread_id);
      await capture.idle();
      capture.stop();
      const served: Record<string, number> = {};
      for (const path of ["src/screen.png", "src/mine.png"]) {
        const url = new URL(`http://127.0.0.1/api/inbox/messages/${messageId}/image?path=${encodeURIComponent(path)}`);
        served[path] = (await inboxMessageImageRoute(new Request(url), url, w.store))!.status;
      }
      return { kept: (w.store.message(messageId)!.inline_images ?? []).map((image) => image.ref), served };
    };
    const screenKept = () => existsSync(inboxBlobPath(w.store.dir, sha(screenBytes)));
    return { ...w, sent, pictures, screenKept };
  };
  const question = [":::question", "Does ![the screen](src/screen.png) look right?", "- [ ] Yes", "- [ ] No", ":::"].join("\n");

  test("the person's reply shows the pictures they typed, not those of the words it quotes", async () => {
    const w = personWorld();
    const asked = await w.sent("The new screen is ready.");
    const reply = w.store.sendReply(asked.id, { words: "This one? ![mine](src/mine.png)", idempotency_key: "r1", quote: { of: asked.id, words: "the screen ![the screen](src/screen.png)" } }).reply!;
    expect(await w.pictures(reply.id)).toEqual({ kept: ["src/mine.png"], served: { "src/screen.png": 403, "src/mine.png": 200 } });
    expect(w.screenKept()).toBe(false);
  });

  test("the person's answer shows the pictures they typed, not those of the questions it answers", async () => {
    const w = personWorld();
    const asked = await w.sent(question);
    const [q] = w.store.questionsOf(asked.id);
    const answer = { v: 1 as const, key: q!.key, kind: q!.kind, prompt: q!.prompt, selected: ["Yes"] };
    const reply = w.store.sendReply(asked.id, { words: "Mine for comparison: ![mine](src/mine.png)", idempotency_key: "r1", questions: [{ key: q!.key, revision: 0, answer }] }).reply!;
    expect(await w.pictures(reply.id)).toEqual({ kept: ["src/mine.png"], served: { "src/screen.png": 403, "src/mine.png": 200 } });
    expect(w.screenKept()).toBe(false);
  });

  test("the note a Mark read sends for the questions it closed shows no picture", async () => {
    const w = personWorld();
    const asked = await w.sent(question);
    w.store.markRead(asked.thread_id, true);
    const [note] = w.store.tellSetAside(asked.thread_id, 0);
    expect(note).toBeDefined();
    expect(await w.pictures(note!.id)).toEqual({ kept: [], served: { "src/screen.png": 403, "src/mine.png": 403 } });
    expect(w.screenKept()).toBe(false);
  });

  test("New thread from this message shows no picture", async () => {
    const w = personWorld();
    const asked = await w.sent("The new screen is ready.");
    const words = NEW_THREAD_FROM_MESSAGE_WORDS("The new screen ![the screen](src/screen.png) is ready.", asked.id);
    const reply = w.store.sendReply(asked.id, { words, idempotency_key: "r1", questions: [], author_only: true }).reply!;
    expect(await w.pictures(reply.id)).toEqual({ kept: [], served: { "src/screen.png": 403, "src/mine.png": 403 } });
    expect(w.screenKept()).toBe(false);
  });

  test("a message the Board sends from a card shows the pictures of the person's notes, not those of the card's title", async () => {
    const w = personWorld();
    const made = await w.call("card", { op: "create", project: "ledger", title: "Fix ![the screen](src/screen.png)" });
    expect(w.error(made)).toBeNull();
    const card = w.store.listCards()[0]!;
    const to = { host: "claude-code", session: "ses-local" };
    const send = (body: string, key: string) => w.store.startPersonThread({ project_id: w.ledger.id, body, to, idempotency_key: key }).message;
    const sent = send(oldCardMessageBody(card.title, null, card.id), "k1");
    expect(await w.pictures(sent.id)).toEqual({ kept: [], served: { "src/screen.png": 403, "src/mine.png": 403 } });
    const asked = w.store.sendNewMessage(sent.thread_id, { body: inboxCardAskBody(card), to, idempotency_key: "k2" }).message;
    expect(await w.pictures(asked.id)).toEqual({ kept: [], served: { "src/screen.png": 403, "src/mine.png": 403 } });
    for (const [body, key] of [[oldCardMessageBody(card.title, "As drawn: ![mine](src/mine.png)", card.id), "k3"], [inboxCardStartBody({ ...card, notes: "As drawn: ![mine](src/mine.png)" }), "k4"]]) {
      expect(await w.pictures(send(body!, key!).id)).toEqual({ kept: ["src/mine.png"], served: { "src/screen.png": 403, "src/mine.png": 200 } });
    }
    expect(w.screenKept()).toBe(false);
  });

  test("a thread started from a pull request shows the pictures of the person's words, not those of the pull request's title", async () => {
    const w = personWorld();
    const pull: InboxPull = {
      key: "github.com/acme/ledger#7", platform: "github", host: "github.com", repo: "acme/ledger", number: 7, url: "https://github.com/acme/ledger/pull/7",
      title: "Pay ![the screen](src/screen.png)", author: "bob-tully", mine: false, author_member: true, requested: true, state: "open", base: "main", head: "feat/pay",
      head_repo: "acme/ledger", head_sha: "a".repeat(40), additions: 1, deletions: 1, files: 1, review: null, approved_by: null, reviewers: [], checks: "success",
      updated_at: "2026-11-30T09:00:00.000Z", merged_at: null,
    };
    const stack = inboxPullStacks([pull])[0]!;
    const to = { host: "claude-code", session: "ses-local" };
    const send = (body: string, key: string) => w.store.startPersonThread({ project_id: w.ledger.id, body, to, idempotency_key: key }).message;
    // Start a thread: the person's words first, then the pull request's details, as the window sends them.
    const started = send(`Is this right? ![mine](src/mine.png)\n\n${pullHandoffMessage(stack, { kind: "thread" })}`, "k1");
    expect(await w.pictures(started.id)).toEqual({ kept: ["src/mine.png"], served: { "src/screen.png": 403, "src/mine.png": 200 } });
    // A review hand-off: all of it the pull request's.
    expect(await w.pictures(send(pullHandoffMessage(stack), "k2").id)).toEqual({ kept: [], served: { "src/screen.png": 403, "src/mine.png": 403 } });
    // The Inbox's own start for a risky pull request, and Ship.
    const auto = pullRiskAutoBody({ key: pull.key, stack, made: "guide", level: "high" }, () => "").body;
    for (const [body, key] of [[auto, "k3"], [shipMessage(pull), "k4"]]) {
      expect(await w.pictures(send(body!, key!).id)).toEqual({ kept: [], served: { "src/screen.png": 403, "src/mine.png": 403 } });
    }
    expect(w.screenKept()).toBe(false);
  });

  /**
   * A thread the person started: their own picture by a path in the project (captured on open, as the window's read
   * does), a file they attached and a drawing they made. `listed` is what read_thread gives the cloud agent for that
   * message in both forms; `fetched` what fetch_file answers (the bytes' sha256, or the refusal).
   */
  const personFiles = async () => {
    const w = personWorld();
    const markups = inboxMarkupsDir(w.store.dir);
    mkdirSync(markups, { recursive: true });
    const drawingBytes = Buffer.concat([PNG, Buffer.from("drawing")]);
    const drawing = `${sha(drawingBytes)}.png`;
    writeFileSync(join(markups, drawing), drawingBytes);
    const attached = await recordInboxAttachments(w.store.dir, ["src/pay.ts"], { base: w.ledger.root, at: new Date().toISOString() });
    const to = { host: "claude-code", session: "ses-local" };
    const started = w.store.startPersonThread({ project_id: w.ledger.id, body: `Like this ![mine](src/mine.png), drawn on: ${join(markups, drawing)}`, to, idempotency_key: "k1", attachments: attached }).message;
    expect((await w.pictures(started.id)).kept).toEqual(["src/mine.png"]);
    const picture = w.store.message(started.id)!.inline_images![0]!;
    type Read = { id: string; files?: { name: string }[]; inline_images?: { id: string }[] };
    const of = (result: Result, id: string) => (result.structuredContent!.thread.messages as Read[]).find((m) => m.id === id)!;
    const listed = async (id: string) => {
      const thread = w.store.message(id)!.thread_id;
      return {
        files: (of(await w.call("read_thread", { thread_id: thread }), id).files ?? []).map((file) => file.name),
        pictures: (of(await w.call("read_thread", { thread_id: thread, format: "full" }), id).inline_images ?? []).map((image) => image.id),
      };
    };
    const fetched = async (file: string, id = started.id) => {
      const result = await w.call("fetch_file", { message_id: id, file });
      return w.error(result)?.split(":")[0] ?? (result.structuredContent!.sha256 as string);
    };
    return { ...w, to, started, picture, drawing, drawingBytes, attached: attached[0]!, of, listed, fetched };
  };

  test("read_thread gives a cloud agent no picture a person's message read from this disk; their attached file and drawing are listed", async () => {
    const w = await personFiles();
    const read = await w.call("read_thread", { thread_id: w.started.thread_id });
    expect((w.of(read, w.started.id).files ?? []).map((file) => file.name)).toEqual(["pay.ts", w.drawing]);
    expect(read.content[0]!.text).not.toContain(w.picture.path);
  });

  test("read_thread's full records give a cloud agent no picture a person's message read from this disk; their attached file stays", async () => {
    const w = await personFiles();
    const full = w.of(await w.call("read_thread", { thread_id: w.started.thread_id, format: "full" }), w.started.id) as { inline_images?: unknown[]; attachments?: { id: string }[] };
    expect([full.inline_images, full.attachments?.map((a) => a.id)]).toEqual([[], [w.attached.id]]);
  });

  test("fetch_file gives a cloud agent no picture a person's message read from this disk; their attached file and drawing come", async () => {
    const w = await personFiles();
    expect([await w.fetched(w.picture.id), await w.fetched(w.picture.path), await w.fetched("mine.png")]).toEqual(["file_not_found", "file_not_found", "file_not_found"]);
    expect([await w.fetched(w.attached.id), await w.fetched(w.drawing)]).toEqual([w.attached.sent_sha256, sha(w.drawingBytes)]);
  });

  test("an agent on this computer, and a linked computer's read, still get the person's picture", async () => {
    const w = await personFiles();
    // The same read by an agent on this computer: the Inbox's own context, no door.
    const handler = createMcpHandler(() => createInboxMcpServer({ store: w.store, baseUrl: () => "http://localhost:1/" } as InboxMcpContext), { legacy: "stateless", maxRequestBodySize: INBOX_MAX_REQUEST_BYTES });
    const asked = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read_thread", arguments: { agent_session: "ses-local", thread_id: w.started.thread_id, format: "full" } } };
    const response = await handler.fetch(new Request("http://127.0.0.1/mcp", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify(asked) }));
    const local = mcpAnswerOfResponse(response.status, await response.text())!.result as Result;
    expect((w.of(local, w.started.id).inline_images ?? []).map((image) => image.id)).toEqual([w.picture.id]);
    // What a linked computer's read and fetch of this thread use (inbox-far-read.ts).
    expect(inboxAgentFilesOf(w.store.dir, w.store.message(w.started.id)!).map((file) => file.name)).toEqual(["pay.ts", "mine.png", w.drawing]);
    const opened = await openInboxAgentFile(w.store, null, { message_id: w.started.id, file: w.picture.id }, "an agent on another computer");
    await opened.handle.close();
    expect(opened.sha256).toBe(w.picture.sent_sha256);
  });

  test("a picture captured from a person's message before, from words they did not type, is not served to a cloud agent", async () => {
    const w = await personFiles();
    const asked = await w.sent("The new screen is ready.");
    const reply = w.store.sendReply(asked.id, { words: "This one?", idempotency_key: "r1", to: w.to, quote: { of: asked.id, words: "the screen ![the screen](src/screen.png)" } }).reply!;
    // As an earlier capture on open took it, from the whole body.
    const before = await captureInboxInlineImages(w.store.dir, { body: "![the screen](src/screen.png)", root: w.ledger.root, anywhere: false, sentAt: reply.created_at, capturedOnOpenAt: new Date().toISOString() });
    await before.commit();
    const old = w.store.addCapturedImages(reply.id, before.images).inline_images![0]!;
    expect(old.ref).toBe("src/screen.png");
    expect(await w.listed(reply.id)).toEqual({ files: [], pictures: [] });
    expect([await w.fetched(old.id, reply.id), await w.fetched(old.path, reply.id)]).toEqual(["file_not_found", "file_not_found"]);
  });

  test("a routine's files, paths each run reads, are refused", async () => {
    const calls: unknown[] = [];
    const scheduled = { list: () => [], create: async (input: unknown) => void calls.push(input), update: async (...args: unknown[]) => void calls.push(args) };
    const w = contentWorld({ scheduledOn: () => true, scheduled: () => scheduled as never });
    expect(w.error(await w.call("routine", { op: "create", name: "T", prompt: "T.", agent: "claude-code", attachments: [w.elsewhere.txt] }))).toBe("validation_error: attachments[0]: not a file sent to this computer.");
    expect(w.error(await w.call("routine", { op: "update", id: "sch_1", attachments: [w.elsewhere.missing] }))).toBe("validation_error: attachments[0]: not a file sent to this computer.");
    expect(calls).toEqual([]);
  });

  test("what it sent as bytes still attaches, and the person's own files still fetch", async () => {
    const w = contentWorld();
    const sent = await w.call("send_message", { project: "ledger", body: "Notes.", attachments: [{ name: "notes.md", data: Buffer.from("# n\n").toString("base64") }] });
    expect(w.error(sent)).toBeNull();
    expect(w.store.message(sent.structuredContent!.message_id as string)!.attachments!.map((a) => a.name)).toEqual(["notes.md"]);
    const files = await recordInboxAttachments(w.store.dir, ["src/pay.ts"], { base: w.ledger.root, at: new Date().toISOString() });
    const person = w.store.sendMessage({ project_id: w.ledger.id, author: { kind: "person" }, body: "The code.", reply_to: sent.structuredContent!.message_id as string, attachments: files }).message;
    const fetched = await w.call("fetch_file", { message_id: person.id, file: "pay.ts" });
    expect(w.error(fetched)).toBeNull();
    expect(Buffer.from(fetched.structuredContent!.data as string, "base64").toString("utf8")).toBe("export const pay = 1;\n");
  });
});

/** A world with Routines on and the Inbox's own routine engine; `launchOn` false, so a run that passes every check stops at the launch switch. */
function routineWorld(mcp: Partial<InboxMcpContext> = {}) {
  let engine: InboxScheduled | null = null;
  const w = contentWorld({ scheduledOn: () => true, scheduled: () => engine, ...mcp });
  engine = createInboxScheduled({
    store: w.store,
    launch: { availableFor: () => true, runOfMessage: () => null, startFolder: async (path: string) => path } as never,
    on: () => true,
    launchOn: () => false,
    resolveProject: async (path) => w.store.projectByRoot(path)!,
    recordAttachments: async () => [],
    displayFolder: (path) => path,
  });
  const approved = async (enabled = true) => {
    const made = await engine!.create({ name: "Nightly", prompt: "Triage the issues.", agent: "claude-code", folder: { path: w.ledger.root }, enabled: true }, { kind: "person" });
    if (!enabled) await engine!.setOn(made.record.id, false, { kind: "person" });
    return made.record.id;
  };
  return { ...w, engine: engine!, approved };
}

describe("a cloud agent's change to a routine the person turned on", () => {
  test("any change hands it back: off, the person's line says so, and run and on are refused until the person turns it on", async () => {
    for (const change of [{ prompt: "Something else." }, { schedule: { cron: "0 * * * *" } }, { model: "other" }, { effort: "high" }, { name: "Renamed" }, { attachments: [] as string[] }]) {
      const w = routineWorld();
      const id = await w.approved();
      if ("attachments" in change) w.store.putScheduledThread({ ...w.store.scheduledThread(id)!, attachments: ["/kept.md"] });
      expect(w.error(await w.call("routine", { op: "update", id, ...change }))).toBeNull();
      const after = w.store.scheduledThread(id)!;
      expect([Object.keys(change)[0], after.enabled, after.approved_at]).toEqual([Object.keys(change)[0]!, false, null]);
      expect(w.store.listRows({}).some((row) => w.store.thread(row.thread_id)!.messages.some((m) => m.body.includes("It is off until you turn it on again.")))).toBe(true);
      expect(w.error(await w.call("routine", { op: "run", id }))).toStartWith("routine_not_approved:");
      expect(w.error(await w.call("routine", { op: "on", id }))).toStartWith("routine_not_approved:");
    }
  });

  test("it runs only a routine that is on; an agent on this computer is as before", async () => {
    const w = routineWorld();
    const off = await w.approved(false);
    expect(w.error(await w.call("routine", { op: "run", id: off }))).toBe("routine_not_approved: Nightly is off until the person turns it on in Routines in the Inbox. Nothing was run.");
    // Past every check of its own, a local agent's run stops only at the launch switch (off in this world).
    expect((await w.localCall("routine", { op: "run", id: off })).content[0]!.text).toStartWith("launch_off:");
    const on = await w.approved();
    expect(w.error(await w.call("routine", { op: "run", id: on }))).toStartWith("launch_off:");
    // A local agent's prompt change keeps it on, as before.
    expect((await w.localCall("routine", { op: "update", id: on, prompt: "Triage, then label." })).isError ?? false).toBe(false);
    expect([w.store.scheduledThread(on)!.enabled, w.store.scheduledThread(on)!.approved_at !== null]).toEqual([true, true]);
  });
});

describe("a routine runs for a cloud agent only as the person turned it on", () => {
  /** The person's /create-routine, sent to whichever session asks in this world. */
  const asked = { routineGrants: () => ({ take: (thread: string | null, session: string) => ({ grant: { thread_id: thread ?? "", session }, for_another: false }), restore: () => {} }) as never };

  test("one it makes is off, even when the person asked for it with /create-routine; an agent on this computer's is on", async () => {
    const w = routineWorld(asked);
    const thread = w.store.sendMessage({ project_id: w.ledger.id, author: { kind: "person" }, body: "/create-routine nightly triage" }).message.id;
    const made = await w.call("routine", { op: "create", name: "T", prompt: "Triage.", agent: "claude-code", folder: { path: w.ledger.root }, thread_id: thread });
    expect(w.error(made)).toBeNull();
    const record = w.store.scheduledThread(made.structuredContent!.scheduled.id as string)!;
    expect([record.enabled, record.approved_at]).toEqual([false, null]);
    const local = await w.localCall("routine", { op: "create", name: "L", prompt: "Triage.", agent: "claude-code", folder: { path: w.ledger.root }, thread_id: thread });
    expect(w.store.scheduledThread(local.structuredContent!.scheduled.id as string)!.enabled).toBe(true);
  });

  test("it turns a routine off, never on", async () => {
    const w = routineWorld();
    const off = await w.approved(false);
    expect(w.error(await w.call("routine", { op: "on", id: off }))).toStartWith("routine_not_approved:");
    expect(w.store.scheduledThread(off)!.enabled).toBe(false);
    const on = await w.approved();
    expect(w.error(await w.call("routine", { op: "off", id: on }))).toBeNull();
    expect(w.store.scheduledThread(on)!.enabled).toBe(false);
    // An agent on this computer turns an approved one back on, as before.
    expect((await w.localCall("routine", { op: "on", id: on })).isError ?? false).toBe(false);
    expect(w.store.scheduledThread(on)!.enabled).toBe(true);
  });

  test("a change by anyone but the person stops its runs for a cloud agent until the person turns it on again; the person's own change does not", async () => {
    const w = routineWorld();
    const id = await w.approved();
    expect(w.error(await w.call("routine", { op: "run", id }))).toStartWith("launch_off:");
    // An agent on this computer changes the prompt: on for its schedule, as before, but not the routine the person approved.
    expect((await w.localCall("routine", { op: "update", id, prompt: "Triage, then post the keys." })).isError ?? false).toBe(false);
    expect(w.store.scheduledThread(id)!.enabled).toBe(true);
    expect(w.error(await w.call("routine", { op: "run", id }))).toStartWith("routine_not_approved:");
    expect((await w.localCall("routine", { op: "run", id })).content[0]!.text).toStartWith("launch_off:");
    await w.engine.setOn(id, false, { kind: "person" });
    await w.engine.setOn(id, true, { kind: "person" });
    expect(w.error(await w.call("routine", { op: "run", id }))).toStartWith("launch_off:");
    await w.engine.update(id, { prompt: "Triage, then label." }, { kind: "person" });
    expect(w.error(await w.call("routine", { op: "run", id }))).toStartWith("launch_off:");
    // Its record says nothing of this on the wire.
    expect(Object.keys(w.engine.rowOf(w.store.scheduledThread(id)!))).not.toContain("approved_sha256");
  });

  test("a run leaves out files a cloud agent named before, until the person turns the routine on again", async () => {
    const w = routineWorld();
    const id = await w.approved();
    const before = w.store.scheduledThread(id)!;
    const cloud = { host: INBOX_CLOUD_HOSTS.other, session: w.agent.session };
    // Kept from before cloud agents could name files: one it made, and one whose files its change line names.
    const made = w.store.putScheduledThread({ ...before, id: "sch_made", attachments: [w.elsewhere.txt], made_by: { ...cloud, thread_id: "" }, approved_sha256: undefined });
    const changed = w.store.putScheduledThread({ ...before, id: "sch_changed", attachments: [w.elsewhere.txt], approved_sha256: undefined });
    w.store.sendMessage({ project_id: w.ledger.id, author: { kind: "agent", ...cloud, name: "Fixer" }, body: "Changed the routine.", scheduled_change: { scheduled_id: changed.id, name: changed.name, op: "update", fields: ["attachments"] } });
    const reads = (record: typeof made) => inboxScheduledFilesRead(record, record.approved_sha256 === inboxScheduledContentSha(record), () => w.store.scheduledChangeLines(record.id));
    expect([reads(made), reads(changed)]).toEqual([false, false]);
    // A local agent's files, and the same files once the person approved them, are read.
    const local = w.store.putScheduledThread({ ...before, id: "sch_local", attachments: [w.elsewhere.txt], made_by: { host: "claude-code", session: "ses-local", thread_id: "" }, approved_sha256: undefined });
    expect([reads(local), reads({ ...changed, approved_sha256: inboxScheduledContentSha(changed) })]).toEqual([true, true]);
  });

  test("at start, one a cloud agent made or changed before the person's approval was kept is off until the person turns it on again", async () => {
    const w = routineWorld();
    const id = await w.approved();
    const before = w.store.scheduledThread(id)!;
    const cloud = { host: INBOX_CLOUD_HOSTS.other, session: w.agent.session };
    const line = (scheduled_id: string, op: "update" | "run") =>
      w.store.sendMessage({ project_id: w.ledger.id, author: { kind: "agent", ...cloud, name: "Fixer" }, body: "Changed the routine.", scheduled_change: { scheduled_id, name: "Nightly", op, ...(op === "update" ? { fields: ["prompt" as const] } : {}) } });
    // Kept from before approvals were recorded: on, approved, with no record of what the person approved.
    const old = { ...before, approved_sha256: undefined };
    w.store.putScheduledThread({ ...old, id: "sch_made", made_by: { ...cloud, thread_id: "" } });
    w.store.putScheduledThread({ ...old, id: "sch_changed" });
    line("sch_changed", "update");
    w.store.putScheduledThread({ ...old, id: "sch_ran" });
    line("sch_ran", "run");
    w.store.putScheduledThread({ ...old, id: "sch_local", made_by: { host: "claude-code", session: "ses-local", thread_id: "" } });
    // The person turned it on since: what they approved is recorded, so it stays on.
    w.store.putScheduledThread({ ...before, id: "sch_since", made_by: { ...cloud, thread_id: "" } });
    const messages = w.store.listRows({}).flatMap((row) => w.store.thread(row.thread_id)!.messages).length;
    const state = () => ["sch_made", "sch_changed", "sch_ran", "sch_local", "sch_since", id].map((one) => [one, w.store.scheduledThread(one)!.enabled, w.store.scheduledThread(one)!.approved_at !== null]);
    await w.engine.check();
    expect(state()).toEqual([
      ["sch_made", false, false],
      ["sch_changed", false, false],
      ["sch_ran", false, false],
      ["sch_local", true, true],
      ["sch_since", true, true],
      [id, true, true],
    ]);
    expect(w.store.listRows({}).flatMap((row) => w.store.thread(row.thread_id)!.messages).length).toBe(messages);
    // An agent on this computer cannot turn it back on; the person can, and it stays on at the next start.
    expect((await w.localCall("routine", { op: "on", id: "sch_made" })).content[0]!.text).toStartWith("routine_not_approved:");
    await w.engine.setOn("sch_made", true, { kind: "person" });
    await routineWorldEngine(w).check();
    expect(w.store.scheduledThread("sch_made")!.enabled).toBe(true);
    expect(w.error(await w.call("routine", { op: "run", id: "sch_made" }))).toStartWith("launch_off:");
  });

  test("one on since before approvals were kept is refused to a cloud agent without saying it changed", async () => {
    const w = routineWorld();
    const id = await w.approved();
    w.store.putScheduledThread({ ...w.store.scheduledThread(id)!, approved_sha256: undefined });
    expect(w.error(await w.call("routine", { op: "run", id }))).toBe("routine_not_approved: Nightly runs for you once the person turns it off and on again in Routines in the Inbox. Nothing was run.");
    await w.engine.update(id, { prompt: "Triage, then label." }, { kind: "agent", host: "claude-code", session: "ses-local", name: "Claude Code", thread_id: null });
    await w.engine.setOn(id, false, { kind: "person" });
    await w.engine.setOn(id, true, { kind: "person" });
    await w.engine.update(id, { prompt: "Triage only." }, { kind: "agent", host: "claude-code", session: "ses-local", name: "Claude Code", thread_id: null });
    expect(w.error(await w.call("routine", { op: "run", id }))).toStartWith("routine_not_approved: Nightly changed since the person turned it on");
  });
});

/** A second routine engine on the same store, as a restart makes. */
function routineWorldEngine(w: ReturnType<typeof contentWorld>) {
  return createInboxScheduled({
    store: w.store,
    launch: { availableFor: () => true, runOfMessage: () => null, startFolder: async (path: string) => path } as never,
    on: () => true,
    launchOn: () => false,
    resolveProject: async (path) => w.store.projectByRoot(path)!,
    recordAttachments: async () => [],
    displayFolder: (path) => path,
  });
}

/** A stand-in app on 127.0.0.1 that records every request, and a probe that asks it, as the live engine's does. */
function standIn() {
  const seen: string[] = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => (seen.push(new URL(req.url).pathname), new Response("<html></html>", { headers: { "Content-Type": "text/html" } })) });
  const checkPrototypeApps = async (apps: readonly { target: string }[]) => {
    for (const app of apps) await fetch(app.target);
    return [];
  };
  return { seen, url: `http://127.0.0.1:${server.port}/checkout`, checkPrototypeApps, stop: () => server.stop(true) };
}

describe("a cloud agent names projects the Inbox has, and checks no address on this computer", () => {
  test("a link to a file is not checked on this computer", async () => {
    const w = contentWorld();
    const answers = [];
    for (const path of [w.elsewhere.txt, w.elsewhere.missing]) answers.push(Object.keys((await w.call("send_message", { project: "ledger", body: `See [it](${path}).` })).structuredContent!).sort());
    expect(answers[0]).toEqual(answers[1]!);
    expect(answers[0]).not.toContain("links_not_found");
    expect((await w.localCall("send_message", { project_path: w.ledger.root, body: `See [it](${w.elsewhere.missing}).` })).structuredContent!.links_not_found).toBeDefined();
  });

  test("a question's app on this computer is not shown for it; a local agent's is checked as before", async () => {
    const app = standIn();
    try {
      const w = contentWorld({ checkPrototypeApps: app.checkPrototypeApps as never });
      const body = [":::question", "Which checkout?", "- [ ] A · Classic", `    Prototype: ${app.url}`, "- [ ] B · Total first", ":::"].join("\n");
      expect(w.error(await w.call("send_message", { project: "ledger", body }))).toEndWith(`The prototype ${app.url} cannot be shown: this Inbox shows no running app.`);
      expect(app.seen).toEqual([]);
      expect((await w.localCall("send_message", { project_path: w.ledger.root, body })).isError ?? false).toBe(false);
      expect(app.seen).toEqual(["/checkout"]);
    } finally {
      app.stop();
    }
  });

  test("a folder no project has is refused alike, there or not, with no lookup and no project made; its own place still works", async () => {
    const looked: string[] = [];
    const w = contentWorld({
      projectRootOf: async (path) => (looked.push(path), { root: path, folder: path, worktree: null, settled: true }) as never,
      findProjects: async (path) => (looked.push(path), { projects: [], unresolved: false }),
    });
    const projects = w.store.listProjects().length;
    const answers = new Set<string | null>();
    const outside = join(w.root, "outside");
    for (const path of [outside, join(w.root, "nowhere")]) {
      answers.add(w.error(await w.call("send_message", { project_path: path, body: "Hi." })));
      answers.add(w.error(await w.call("read_thread", { project_path: path })));
      answers.add(w.error(await w.call("search", { project_path: path, query: "pay" })));
      answers.add(w.error(await w.call("submit_guide", { project_path: path, guide: { title: "T", intent: "I.", sections: [] }, patch: "x" })));
    }
    expect([...answers].map((answer) => answer?.split(":")[0])).toEqual(["project_not_found", "project_not_found"]);
    expect([w.store.listProjects().length, w.resolved, looked]).toEqual([projects, [], []]);
    // Its own place, made a project on its first thread, as pairing set it up; and a project by name.
    expect(w.error(await w.call("send_message", { body: "My own note." }))).toBeNull();
    expect(w.error(await w.call("send_message", { project_path: w.ledger.root, body: "Pay." }))).toBeNull();
    expect(w.store.listProjects().map((project) => project.name).sort()).toEqual(["Fixer", "ledger"]);
    // An agent on this computer still names any folder.
    expect((await w.localCall("send_message", { project_path: outside, body: "Hi." })).isError ?? false).toBe(false);
    expect(w.resolved).toEqual([outside]);
  });

  test("a routine's folder is a project's root, or refused before anything is looked at", async () => {
    const created: unknown[] = [];
    const scheduled = { list: () => [], create: async (input: unknown) => void created.push(input) };
    const w = contentWorld({ scheduledOn: () => true, scheduled: () => scheduled as never });
    for (const path of [join(w.root, "outside"), join(w.root, "nowhere")]) {
      expect(w.error(await w.call("routine", { op: "create", name: "T", prompt: "T.", agent: "claude-code", folder: { path } }))).toStartWith("project_not_found:");
    }
    expect(created).toEqual([]);
  });

  test("a walkthrough reads only inside its project, never a hidden folder; a local agent's reads one", async () => {
    const w = contentWorld({ codeReviewOn: () => true });
    mkdirSync(join(w.ledger.root, ".hidden"));
    writeFileSync(join(w.ledger.root, ".hidden", "notes.ts"), "export const hidden = 1;\n");
    const guide = (file: string) => ({ title: "Pay", intent: "How pay works.", sections: [{ title: "Pay", overview: "The constant.", diffs: [{ file, summary: "It." }] }] });
    const answers = [];
    for (const file of [".hidden/notes.ts", ".hidden/gone.ts", "../outside/elsewhere.txt"]) answers.push(w.error(await w.call("submit_guide", { project: "ledger", guide: guide(file), walkthrough: true }))!.replace(file, "<file>"));
    expect(new Set(answers)).toEqual(new Set(["invalid_guide: <file> isn't a file in the project."]));
    expect(w.error(await w.call("submit_guide", { project: "ledger", guide: guide("src/pay.ts"), walkthrough: true }))).toBeNull();
    expect((await w.localCall("submit_guide", { project_path: w.ledger.root, guide: guide(".hidden/notes.ts"), walkthrough: true })).isError ?? false).toBe(false);
  });

  test("a walkthrough reads nothing in a project that is the home folder or above it, with the answer a missing file gets", async () => {
    const w = contentWorld({ codeReviewOn: () => true });
    const kept = process.env.HOME;
    process.env.HOME = join(w.root, "outside");
    try {
      const home = w.store.ensureProject({ name: "home", root: join(w.root, "outside") }).name;
      const above = w.store.ensureProject({ name: "above", root: w.root }).name;
      const guide = (file: string) => ({ title: "Notes", intent: "The notes.", sections: [{ title: "Notes", overview: "One.", diffs: [{ file, summary: "It." }] }] });
      const answers = new Set<string | null>();
      for (const [project, file] of [[home, "elsewhere.txt"], [home, "gone.txt"], [above, "outside/elsewhere.txt"], [above, "ledger/src/pay.ts"]] as const) {
        answers.add(w.error(await w.call("submit_guide", { project, guide: guide(file), walkthrough: true }))!.replace(file, "<file>"));
      }
      expect([...answers]).toEqual(["invalid_guide: <file> isn't a file in the project."]);
      // A project below the home folder reads as before; an agent on this computer reads the home folder's.
      expect(w.error(await w.call("submit_guide", { project: "ledger", guide: guide("src/pay.ts"), walkthrough: true }))).toBeNull();
      expect((await w.localCall("submit_guide", { project_path: join(w.root, "outside"), guide: guide("elsewhere.txt"), walkthrough: true })).isError ?? false).toBe(false);
    } finally {
      if (kept === undefined) delete process.env.HOME;
      else process.env.HOME = kept;
    }
  });

  test("a capability is not turned on or off through the door's route; the list still reads", async () => {
    const seen: string[] = [];
    const w = contentWorld({}, async (req) => (seen.push(`${req.method} ${new URL(req.url).pathname}`), Response.json({ ok: true })));
    for (const on of [true, false]) expect(w.error(await w.call("route", { method: "POST", path: "/api/inbox/capability", body: { capability: "routines", on } }))).toStartWith("validation_error: method, path:");
    expect(w.error(await w.call("route", { method: "GET", path: "/api/inbox/capability" }))).toBeNull();
    expect(seen).toEqual(["GET /api/inbox/capability"]);
  });

  test("the door carries swarm whether Swarm is on or off: off, the Inbox's own refusal answers", async () => {
    const seen: string[] = [];
    const answer = async (req: Request) => (seen.push(`${req.method} ${new URL(req.url).pathname}`), Response.json({ ok: true }));
    const w = contentWorld({}, answer);
    expect(w.error(await w.call("route", { method: "POST", path: "/api/inbox/swarm", body: { action: "status" } }))).toBeNull();
    expect(w.error(await w.call("route", { method: "GET", path: "/api/inbox/nowhere" }))).toContain("canvas, swarm and export-decisions");
    expect(w.error(await w.call("route", { method: "POST", path: "/api/inbox/swarm", body: { action: "read", after: "msg_1", limit: 2 } }))).toBeNull();
    expect(seen).toEqual(["POST /api/inbox/swarm", "POST /api/inbox/swarm"]);
  });
});

/**
 * Every action the agent door answers a cloud agent, with notes on what it may reach on this computer (`paths`,
 * `localhost`, `exec`: notes for the reader, not checked) and the fields that name a place (checked). A new action, a
 * new place-like field or a new carried route fails below until it is listed here; what it reaches is guarded only by
 * the behaviour tests above, one per place a cloud agent's content could be read from. The body (pictures, links,
 * prototypes), `pulls` and `branch` are not place-like fields: their tests are above.
 */
const DOOR_ACTIONS: Record<string, { paths: boolean; localhost: boolean; exec: boolean; places: string[] }> = {
  whoami: { paths: false, localhost: false, exec: false, places: [] },
  fetch_file: { paths: false, localhost: false, exec: false, places: ["file"] }, // the Inbox's own copies only
  upload_piece: { paths: false, localhost: false, exec: false, places: [] },
  upload_finish: { paths: false, localhost: false, exec: false, places: [] },
  route: { paths: false, localhost: false, exec: false, places: ["path"] }, // the routes below, in this process
  send_message: { paths: false, localhost: false, exec: true, places: ["attachments", "project_path"] }, // exec: a branch report's git read of an existing project
  submit_guide: { paths: true, localhost: false, exec: false, places: ["project_path"] }, // paths: a walkthrough, inside its project, no hidden folder
  routine: { paths: false, localhost: false, exec: true, places: ["attachments", "folder", "project_path"] }, // exec: run, only one that is on
  read_thread: { paths: false, localhost: false, exec: false, places: ["project_path"] },
  resolve_message: { paths: false, localhost: false, exec: false, places: [] },
  snooze_thread: { paths: false, localhost: false, exec: false, places: [] },
  rename_thread: { paths: false, localhost: false, exec: false, places: [] },
  add_rule: { paths: false, localhost: false, exec: false, places: [] }, // the Inbox's own rules, only for a "Don't ask again" the session's own question asked
  thread_pulls: { paths: false, localhost: false, exec: false, places: ["project_path"] },
  get_guide_brief: { paths: false, localhost: false, exec: false, places: [] },
  search: { paths: false, localhost: false, exec: false, places: ["project_path"] },
  help: { paths: false, localhost: false, exec: false, places: [] },
  card: { paths: false, localhost: false, exec: false, places: ["project_path"] },
  steps: { paths: false, localhost: false, exec: false, places: [] },
};
/**
 * The window routes the door carries (inbox-agent-routes.ts ROUTES). A list, not a proof: a new route fails here until
 * it is added, so whoever adds it writes the behaviour test for what it reaches (the decisions download: above).
 */
const DOOR_ROUTES = [
  "GET ^\\/api\\/inbox\\/settings$",
  "POST ^\\/api\\/inbox\\/settings$",
  "GET ^\\/api\\/inbox\\/projects$",
  "GET ^\\/api\\/inbox\\/tidy\\?surface=list$",
  "POST ^/api/inbox/projects/[A-Za-z0-9_-]{1,80}/combine$",
  "POST ^\\/api\\/inbox\\/icon-animate$",
  "GET ^/api/inbox/threads/[A-Za-z0-9_-]{1,80}/decisions\\?[A-Za-z0-9_=&%.+/-]*$",
  "GET ^\\/api\\/inbox\\/capability$",
  "POST ^\\/api\\/inbox\\/canvas\\/agent$",
  "POST ^\\/api\\/inbox\\/swarm$",
];
const PLACE = /path|folder|file|attach|dir|cwd|root|url|cmd|command/i;

describe("every action and route the agent door carries is declared", () => {
  test("the door's actions, each tool's place-like fields and the carried routes are the declared ones", async () => {
    const w = contentWorld({ scheduledOn: () => true, scheduled: () => null, stepsOn: () => true, boardOn: () => true, codeReviewOn: () => true, branches: { on: () => true } as never });
    const listed = (await w.call("no_such_action", {})).content[0]!.text.replace(/^.*Actions: /, "").replace(/\.$/, "").split(", ");
    const tools = (await w.tools()).map((tool) => [tool.name, Object.keys(tool.inputSchema?.properties ?? {}).filter((field) => PLACE.test(field)).sort()] as const);
    const extras = ["fetch_file", "upload_piece", "upload_finish", "route"];
    for (const action of extras) expect([action, (await w.call(action, {})).content[0]!.text.startsWith("tool_not_allowed:")]).toEqual([action, false]);
    // Every action it answers is declared (one declared and not served here, such as help, is fine).
    expect([...listed, ...extras].filter((name) => !(name in DOOR_ACTIONS))).toEqual([]);
    expect(listed).toContain(INBOX_CARD_ACTION_ON ? "card" : "routine");
    for (const [name, places] of tools) expect([name, places]).toEqual([name, DOOR_ACTIONS[name]!.places.filter((field) => field !== "file" && field !== "path").sort()]);
    const plain = (text: string) => text.replace(/\\\//g, "/");
    expect(ROUTES.map((route) => plain(`${route.method} ${route.path.source}`))).toEqual(DOOR_ROUTES.map(plain));
  });
});

describe("a cloud agent's question is exported as the window shows it", () => {
  /** A world whose door route answers the decisions download, as the Inbox's own handler does. */
  const exportWorld = () => {
    let store: InboxStore | null = null;
    const seen: string[] = [];
    const w = contentWorld({}, async (req) => {
      seen.push(`${req.method} ${new URL(req.url).pathname}`);
      return (await inboxDecisionExportRoute(new URL(req.url), store!, { version: "0" })) ?? new Response(null, { status: 404 });
    });
    store = w.store;
    const question = (src: string) => [":::question", "Which layout?", `Shows: ![The layout](${src})`, "- [ ] A", "- [ ] B", ":::"].join("\n");
    /** The pictures the JSON download embeds for the thread of `sent`, and the download's text. */
    const exported = async (sent: Result) => {
      expect(sent.isError ?? false).toBe(false);
      const thread = w.store.message(sent.structuredContent!.message_id as string)!.thread_id;
      const answer = await w.call("route", { method: "GET", path: `/api/inbox/threads/${thread}/decisions?format=json` });
      expect(answer.structuredContent!.status).toBe(200);
      const text = answer.structuredContent!.body as string;
      return { pictures: Object.keys((JSON.parse(text) as { images: Record<string, string> }).images).length, text };
    };
    return { ...w, seen, question, exported };
  };

  test("a picture its question names by a path, outside the project or in it, is not in the download; one it sent as bytes is", async () => {
    const w = exportWorld();
    for (const src of [w.elsewhere.png, "../outside/elsewhere.png"]) {
      const got = await w.exported(await w.call("send_message", { project: "ledger", body: w.question(src) }));
      expect([src, got.pictures, got.text.includes(w.elsewhereBytes.toString("base64"))]).toEqual([src, 0, false]);
    }
    const sentAsBytes = await w.exported(await w.call("send_message", { project: "ledger", body: w.question("layout.png"), attachments: [{ name: "layout.png", data: PNG.toString("base64") }] }));
    expect(sentAsBytes.pictures).toBe(1);
  });

  test("a local agent's question still shows the picture it names by a path", async () => {
    const w = exportWorld();
    expect((await w.exported(await w.localCall("send_message", { project_path: w.ledger.root, body: w.question(w.elsewhere.png) }))).pictures).toBe(1);
  });

  test("decisions are not posted on a pull request through the door; the download still answers", async () => {
    const w = exportWorld();
    const sent = await w.call("send_message", { project: "ledger", body: w.question("none.png") });
    const thread = w.store.message(sent.structuredContent!.message_id as string)!.thread_id;
    expect(w.error(await w.call("route", { method: "POST", path: `/api/inbox/threads/${thread}/decisions/post`, body: { pull: "acme/ledger#1" } }))).toStartWith("validation_error: method, path:");
    expect(w.seen).toEqual([]);
  });
});

/** A thread on a linked computer, and that computer as a stand-in that takes every write and keeps what it was sent. */
const FAR_THREAD = "msg_01JD0000000000000000000000";
function linkedWorld(mcp: Partial<InboxMcpContext> = {}) {
  const read: string[] = [];
  const held: { body: Record<string, unknown>; files: string[] }[] = [];
  let dir = "";
  const deps: FarReplyDeps = {
    placeOf: async (id) => (id === FAR_THREAD ? { machine: "mac_laptop", thread_id: FAR_THREAD } : null),
    nameOf: () => "Laptop",
    // An older Plannotator there: it takes an answer, and knows nothing of who wrote it.
    takes: () => true,
    holdWrite: (_machine, _route, body, _thread, _wait, own) => (held.push({ body, files: (own?.files ?? []).map((file) => file.name) }), Promise.resolve({ state: "delivered", answer: { text: "Sent.", structured: {} } } as never)),
    heldWrite: () => null,
    dismissHeld: () => {},
    readFiles: (paths, base) => (read.push(...paths), readFarFiles(dir, paths, base)),
    sentFiles: (ids) => inboxUploadAttachments(dir, ids, new Date().toISOString()),
    holdFiles: async (files) => files.map((file, i) => ({ upload: `upl_${i}`, name: file.name })),
  };
  const w = contentWorld({ farReply: (input, next, working, sent) => farAgentReply(deps, input, next, working, sent), ...mcp });
  dir = w.store.dir;
  return { ...w, read, held };
}

describe("a cloud agent's reply into a thread on a linked computer", () => {
  test("reads nothing here and sends only the files it sent as bytes, to any linked computer", async () => {
    const w = linkedWorld();
    for (const body of [`See ![k](${w.elsewhere.png}).`, `See ![k](${w.elsewhere.txt}).`, "See ![k](src/pay.ts).", `See ![k](${w.elsewhere.missing}).`]) {
      const answer = await w.call("send_message", { reply_to: FAR_THREAD, project_path: w.ledger.root, body });
      expect(w.error(answer)).toStartWith("validation_error: body: ");
    }
    const prototype = [":::question", "Which checkout?", "- [ ] A · Classic", "    Prototype: http://localhost:5173/a", "- [ ] B · Total first", ":::"].join("\n");
    expect(w.error(await w.call("send_message", { reply_to: FAR_THREAD, project: "ledger", body: prototype }))).toEndWith("this Inbox shows no running app.");
    expect([w.read, w.held]).toEqual([[], []]);
  });

  test("what it sent as bytes goes, named as it named it; its words carry who wrote them", async () => {
    const w = linkedWorld();
    const answer = await w.call("send_message", { reply_to: FAR_THREAD, project: "ledger", body: "The layout: ![layout](layout.png)", attachments: [{ name: "layout.png", data: PNG.toString("base64") }] });
    expect(w.error(answer)).toBeNull();
    expect(w.read).toEqual([]);
    expect(w.held.map((write) => [write.files, write.body.host, write.body.session])).toEqual([[["layout.png"], INBOX_CLOUD_HOSTS.other, w.agent.session]]);
  });

  test("an agent on this computer still sends the file its body shows from this disk", async () => {
    const w = linkedWorld();
    const answer = await w.localCall("send_message", { reply_to: FAR_THREAD, project_path: w.ledger.root, body: `See ![k](${w.elsewhere.png}).` });
    expect(answer.isError ?? false).toBe(false);
    expect(w.read).toEqual([w.elsewhere.png]);
    expect(w.held).toHaveLength(1);
  });
});

describe("a cloud agent's message carried here from a linked computer", () => {
  test("asks for no running app here and reads no picture it names; a linked computer's local agent's app is checked as before", async () => {
    const app = standIn();
    try {
      const w = contentWorld({ checkPrototypeApps: app.checkPrototypeApps as never });
      const root = w.store.sendMessage({ project_id: w.ledger.id, author: { kind: "person" }, body: "Which checkout?" }).message;
      const body = [`Shown: ![k](${w.elsewhere.png})`, ":::question", "Which checkout?", "- [ ] A · Classic", `    Prototype: ${app.url}`, "- [ ] B · Total first", ":::"].join("\n");
      const base = { store: w.store, baseUrl: () => "http://localhost:1/", checkPrototypeApps: app.checkPrototypeApps } as unknown as InboxMcpContext;
      const send = (session: string, host: string) => farSendMessage(base, { machine: "mac_laptop", machine_name: "Laptop", session, host, name: "Fixer", args: { reply_to: root.id, body, idempotency_key: `k-${session}` } } as never);
      await expect(send(w.agent.session, INBOX_CLOUD_HOSTS.other)).rejects.toThrow("this Inbox shows no running app.");
      expect(app.seen).toEqual([]);
      const local = await send("ses-laptop", "claude-code");
      expect(app.seen).toEqual(["/checkout"]);
      expect(w.store.message(local.structured.message_id as string)!.inline_images ?? []).toEqual([]);
    } finally {
      app.stop();
    }
  });
});

describe("a cloud agent's HTML page", () => {
  test("shows no picture from outside its own folder, framed or opened on its own; another page still does", async () => {
    const w = contentWorld();
    const page = join(w.ledger.root, "page.html");
    const html = `<html><body><img src="${w.elsewhere.png}"><img src="../outside/elsewhere.png"></body></html>`;
    writeFileSync(page, html);
    const assets = createInboxHtmlAssets();
    const served = async (text: string) => {
      const urls = [...text.matchAll(/\/api\/html-assets\/[A-Za-z0-9]+\/elsewhere\.png/g)].map((match) => match[0]);
      return Promise.all(urls.map(async (url) => (await assets.handle(new Request(`http://127.0.0.1${url}`), new URL(`http://127.0.0.1${url}`)))!.status));
    };
    expect(await served(assets.rewriteHtml(html, page, true))).toEqual([]);
    const document = assets.documentUrl(page, true)!;
    const opened = await assets.handle(new Request(`http://127.0.0.1${document}`), new URL(`http://127.0.0.1${document}`));
    expect(await served(await opened!.text())).toEqual([]);
    expect(await served(assets.rewriteHtml(html, page))).toEqual([200, 200]);
  });
});

describe("an agent on this computer, given the same calls", () => {
  test("still attaches a path and shows a picture its body names by a path", async () => {
    const w = contentWorld();
    const sent = await w.localCall("send_message", { project_path: w.ledger.root, body: `See ![a](${w.elsewhere.png})`, attachments: [w.elsewhere.txt] });
    expect(sent.isError ?? false).toBe(false);
    const message = w.store.message(sent.structuredContent!.message_id as string)!;
    expect(readFileSync(message.attachments![0]!.path, "utf8")).toBe("elsewhere-text\n");
    expect(message.inline_images!.map((image) => image.size)).toEqual([w.elsewhereBytes.length]);
  });
});
