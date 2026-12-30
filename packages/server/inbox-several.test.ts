/**
 * Two Inboxes on one computer with the same project: every page and bulk action given one Inbox touches only its
 * threads. What can regress: a page that shows, or an Archive all, Mark all as read or Empty trash that changes, the
 * other Inbox's. Starts an Inbox: CI runs it.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxId, type InboxAgent, type InboxReviewRow } from "@plannotator/core/inbox-types";
import { INBOX_FIRST_ID as FIRST, type InboxBoxId } from "@plannotator/shared/inbox/inbox-set";
import { inboxTidyPlan } from "@plannotator/shared/inbox/tidy";
import { waitFor } from "../../tests/helpers/inbox-world";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
import { startInboxServer, type InboxServer } from "./inbox";
import { inboxAgentsGroup } from "./inbox-agents-list";
import { reviewRowsIn } from "./inbox-several";
realProcessTimeout();

type Json = Record<string, any>;
const WORK: InboxBoxId = `box_${"0".repeat(25)}1`;
const envWas = { sandbox: process.env.PLANNOTATOR_TEST_SANDBOX, home: process.env.HOME };
let root = "";
let server: InboxServer;
let project = "";
const threads: Record<string, string[]> = { alphaword: [], omegaword: [] };

const url = (path: string) => `http://127.0.0.1:${server.port}/api/inbox/${path}`;
const get = async (path: string) => (await (await fetch(url(path))).json()) as Json;
const post = async (path: string, body: Json) => {
  const response = await fetch(url(path), { method: "POST", headers: { "Content-Type": "application/json", Origin: `http://127.0.0.1:${server.port}`, "Sec-Fetch-Site": "same-origin" }, body: JSON.stringify({ serverSession: server.serverSession, ...body }) });
  return { status: response.status, json: (await response.json()) as Json };
};

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-several-")));
  process.env.PLANNOTATOR_TEST_SANDBOX = root;
  process.env.HOME = join(root, "home");
  const dataDir = join(root, "data");
  for (const dir of [process.env.HOME, dataDir]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(dataDir, "config.json"), "{}");
  server = await startInboxServer({ dataDir, binaryPath: null, phones: false, threadPullFixture: () => ({}), tailscale: () => ({ status: 1, stdout: "", stderr: "" }) });
  const { store } = server;
  project = store.ensureProject({ name: "shop", root: "/work/shop" }).id;
  store.inboxes.places.create({ id: WORK, name: "Work", colour: "blue", created_at: "2026-01-01T00:00:00.000Z" }, () => store.threadIds("all"));
  let n = 0;
  for (const [word, inbox] of [["alphaword", FIRST], ["omegaword", WORK]] as const) {
    const session = `ses_${word}`;
    store.inboxes.agents.join(session, inbox);
    const file = (name: string, kind: "image" | "markdown") => ({ id: inboxId("att"), path: `/work/shop/${name}`, named_path: null, name, kind, sent_sha256: String(++n).padStart(64, "0"), size: 1, sent_mtime: new Date().toISOString(), sent_at: new Date().toISOString() });
    const send = (subject: string, body: string, more: Json = {}) => {
      const { message } = store.sendMessage({ project_id: project, author: { kind: "agent", host: "codex", session, name: null }, subject: `${word} ${subject}`, body, ...more } as never);
      threads[word]!.push(message.id);
      return message.id;
    };
    const plan = send("plan", `${word} words\n\nDecided: ${word} went first.`, { attachments: [file(`${word}.md`, "markdown")] });
    store.markSeen(plan);
    store.setArtifactPinned(plan, store.message(plan)!.attachments![0]!.id, true);
    store.saveReplyDraft(plan, { body: `${word} unsent`, idempotency_key: word } as never);
    send("question", `:::question\nWhich ${word}?\n\n- [ ] One\n- [ ] Two\n:::`);
    send("look", `![${word}](${word}.png)`, { look: { word: "finished", name: `${word} screen` }, inline_images: [{ ref: `${word}.png`, ...file(`${word}.png`, "image") }] });
    const picked = send("picked", `:::question\nWhich ${word} box?\n\n- [ ] Line — ![Line](pick.png)\n- [ ] Bubbles\n:::`, { inline_images: [{ ref: "pick.png", ...file("pick.png", "image") }] });
    const q = store.questionsOf(picked)[0]!;
    store.sendReply(picked, { idempotency_key: `answer-${word}`, questions: [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: "single", prompt: q.prompt, selected: ["Line"] } }] } as never);
    store.createCard({ project_id: project, by: { kind: "agent", host: "codex", session, name: null }, title: `${word} card`, column: "in_progress" });
    store.resolveThread(send("old", `${word} is over`), true, "person");
    await post(`drafts/${inboxId("drf")}`, { body: `${word} new message`, ...(inbox === FIRST ? {} : { inbox }) });
  }
});
afterAll(async () => {
  await server.stop();
  for (const [name, was] of [["PLANNOTATOR_TEST_SANDBOX", envWas.sandbox], ["HOME", envWas.home]] as const) {
    if (was === undefined) delete process.env[name];
    else process.env[name] = was;
  }
  rmSync(root, { recursive: true, force: true });
});

const says = (answer: Json) => {
  const text = JSON.stringify(answer);
  return Object.entries(threads).filter(([word, ids]) => text.includes(word) || ids.some((id) => text.includes(id))).map(([word]) => word);
};

test("every page shows the one Inbox it is given, and both when given none", async () => {
  await waitFor("the search index", async () => (await get("search?q=words")).indexing === false, 15_000);
  const pages = ["threads/archived", "decisions", "decided", "approvals", "looks", "artifacts", "artifact-pins", "drafts", "search?q=words", "search?q=plan&group=threads", "search?q=", "search?q=&from=agent", `activity?from=${new Date(Date.now() - 3_600_000).toISOString()}&to=${new Date(Date.now() + 3_600_000).toISOString()}`];
  const seen = await Promise.all(pages.map(async (page) => {
    const of = async (inbox?: string) => says(await get(inbox ? `${page}${page.includes("?") ? "&" : "?"}inbox=${inbox}` : page));
    return [page, await of(), await of(FIRST), await of(WORK)];
  }));
  expect(seen).toEqual(seen.map(([page]) => [page, ["alphaword", "omegaword"], ["alphaword"], ["omegaword"]]));
  expect((await fetch(url("decided?inbox=box_nope"))).status).toBeGreaterThanOrEqual(400);
  const counts = async (inbox: string) => (await get(`projects?inbox=${inbox}`)).projects[0].threads;
  expect([await counts(FIRST), await counts(WORK)]).toEqual([5, 5]);
  const tidy = (inbox: InboxBoxId | "all") => inboxTidyPlan(server.store, { inbox, projectId: null, surface: "list", now: Date.now() + 7 * 86_400_000, reachOf: () => "live", boardOn: true, stepsStale: null, threadIds: null } as never).agents.flatMap((agent) => agent.items.map((item) => item.subject)).filter((subject) => / (question|card)$/.test(subject)).sort();
  expect([tidy("all"), tidy(FIRST), tidy(WORK)]).toEqual([["alphaword card", "alphaword question", "omegaword card", "omegaword question"], ["alphaword card", "alphaword question"], ["omegaword card", "omegaword question"]]);
});

test("the list and the drafts say each row's Inbox", async () => {
  const { drafts, replies } = await get("drafts");
  expect([replies, drafts].map((rows: Json[]) => rows.map((row) => row.inbox ?? null).sort())).toEqual([[FIRST, WORK], [WORK, null]]);
  const rows = ((await get("threads")).sections as { threads: Json[] }[]).flatMap((section) => section.threads);
  const of = (word: string) => new Set(rows.filter((row) => threads[word]!.includes(row.thread_id)).map((row) => row.inbox));
  expect([of("alphaword"), of("omegaword")]).toEqual([new Set([FIRST]), new Set([WORK])]);
});

test("Mark all as read, Archive all and Empty trash change only the Inbox shown, and Undo puts only that back", async () => {
  const { store } = server;
  const state = () => Object.fromEntries(Object.entries(threads).map(([word, ids]) => [word, ids.map((id) => { const row = store.listRow(id)!; return [row.unread, row.resolved_at !== null]; })]));
  const before = state();
  const read = await post(`projects/${project}/read`, { inbox: WORK });
  expect(read.json.batch.read.length + read.json.batch.looked.length).toBeGreaterThan(0);
  const archived = await post(`projects/${project}/resolve`, { inbox: WORK });
  expect(archived.json.batch.resolved.length).toBeGreaterThan(0);
  expect(state().alphaword).toEqual(before.alphaword!);
  expect(threads.omegaword!.every((id) => store.listRow(id)!.resolved_at !== null)).toBe(true);
  await post(`projects/${project}/resolve`, { inbox: WORK, resolved: false, threads: { resolved: archived.json.batch.resolved, read: archived.json.batch.read } });
  await post(`projects/${project}/unread`, { inbox: WORK, threads: read.json.batch.read, looked: read.json.batch.looked });
  expect(state()).toEqual(before);

  const marks = async () => Object.fromEntries(((await get("artifact-marks")).marks as Json[]).map((mark) => [store.message(mark.thread_id)!.subject!.split(" ")[0], mark.removed ? "gone" : "trash"]));
  for (const ids of Object.values(threads)) await post("artifact-marks", { thread_id: ids[0], key: store.message(ids[0]!)!.attachments![0]!.id, trashed: true });
  expect((await post("trash/empty", {})).status).toBeGreaterThanOrEqual(400);
  expect(await marks()).toEqual({ alphaword: "trash", omegaword: "trash" });
  expect((await post("trash/empty", { inbox: WORK })).status).toBe(200);
  expect(await marks()).toEqual({ alphaword: "trash", omegaword: "gone" });
});

test("a review shows where its thread is; a pull request with none, where its project has threads", () => {
  const rows = [
    { id: "a", thread_id: threads.alphaword![0], stacks: [] },
    { id: "b", thread_id: threads.omegaword![0], stacks: [] },
    { id: "both", thread_id: null, stacks: [{ host: "github.com", repo: "Acme/Shop" }] },
    { id: "none", thread_id: null, stacks: [{ host: "github.com", repo: "acme/other" }] },
  ] as unknown as InboxReviewRow[];
  const shown = (inbox: InboxBoxId) => reviewRowsIn(server.store, inbox, rows, new Map([["github.com/acme/shop", [project]]])).map((row) => row.id);
  expect([shown(FIRST), shown(WORK)]).toEqual([["a", "both", "none"], ["b", "both"]]);
});

test("an agent is listed with its Inboxes, one that wrote nothing where its first thread would go, and each Inbox has its own cap", () => {
  const seenIn = server.store.inboxes.seenIn()!;
  expect(seenIn("ses_omegaword", project, null)).toEqual([WORK]);
  expect(seenIn("launch:x", project, threads.omegaword![0]!)).toEqual([WORK]);
  expect(seenIn("ses_never", project, null)).toEqual([FIRST]);
  const at = Date.now();
  const sessions = Array.from({ length: 6 }, (_, i) => ({ session: `s${i}`, host: "codex", root: null, live: true, busy: false, startedAt: at + i, lastSeen: at + i, label: null }));
  const group = inboxAgentsGroup({ sessions, launches: [], waits: [], projectOf: () => null, projectById: () => null, continuesOf: () => [], continuedBy: () => null, lastHeardOf: () => null, labels: true, inboxesOf: (session: string) => [session === "s0" ? WORK : FIRST] } as never, 2);
  expect(group.agents.map((agent: InboxAgent) => [agent.session, agent.inboxes])).toEqual([["s5", [FIRST]], ["s4", [FIRST]], ["s0", [WORK]]]);
});
