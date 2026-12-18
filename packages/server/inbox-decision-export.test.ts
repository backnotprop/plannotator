/**
 * Export decisions' route on a real Inbox in a temp folder (`GET /api/inbox/threads/:id/decisions`).
 *
 * What regresses: the download not being an attachment named `decisions-<slug>-<date>.<ext>`; the reader's zone not
 * reaching the file; a picture the message names not embedded in the HTML, or one past the cap embedded anyway; the
 * route answering another site, a missing thread or an unknown format; the phone door (and with it a linked machine's
 * forward) not carrying it; a picture whose file is in the trash or removed embedded, or named without its trash words.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxArtifactMarkBook } from "@plannotator/shared/inbox/artifact-marks";
import { inboxId } from "@plannotator/core/inbox-types";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { startInboxServer, type InboxServer } from "./inbox";

const roots: string[] = [];
const servers: InboxServer[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A 1×1 PNG; `pad` bytes after its end make a file of any size the reader still takes as that picture. */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

function seed() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-decision-export-")));
  roots.push(root);
  const project = join(root, "acme-notes");
  mkdirSync(join(project, "mock"), { recursive: true });
  writeFileSync(join(project, "mock", "small.png"), PNG);
  writeFileSync(join(project, "mock", "huge.png"), Buffer.concat([PNG, Buffer.alloc(450 * 1024, 7)]));
  const data = join(root, "data");
  mkdirSync(data, { recursive: true });
  let clock = Date.parse("2026-11-10T07:30:00Z");
  const store = InboxStore.open(data, { now: () => new Date((clock += 60_000)) });
  const p = store.ensureProject({ name: "acme-notes", root: project });
  const author = { kind: "agent" as const, host: "claude-code", session: "ses-a", name: null };
  const body = ":::question\nHow should a conflict show?\n\n- [ ] Banner — ![Yellow banner](mock/small.png)\n- [ ] Panel — ![Side panel](mock/huge.png)\n\nRecommended: Banner\n:::";
  const sent = store.sendMessage({ project_id: p.id, author, body, thread: "t", idempotency_key: "k1", subject: "Offline sync: conflicts" }).message;
  const q = store.questionsOf(sent.id)[0]!;
  store.savePicks(sent.id, [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: "single", prompt: q.prompt, selected: ["Banner"] } }]);
  const after = store.questionsOf(sent.id)[0]!;
  store.sendReply(sent.id, { questions: [{ key: after.key, revision: after.revision }], idempotency_key: "r1" });
  return { data, thread: sent.thread_id };
}

async function start(data: string, options: { phones?: boolean } = {}) {
  const server = await startInboxServer({ dataDir: data, ...options });
  servers.push(server);
  return server;
}
const base = (server: InboxServer) => `http://127.0.0.1:${server.port}`;
const WINDOW = { headers: { "sec-fetch-site": "same-origin" } };

test("Markdown and HTML download as attachments named by subject and the reader's date; HTML embeds the picture within its cap", async () => {
  const world = seed();
  const server = await start(world.data);
  // As the window asks (the browser's own same-origin mark): the person's view.
  const md = await fetch(`${base(server)}/api/inbox/threads/${world.thread}/decisions?format=md&tz=Asia/Tokyo`, WINDOW);
  expect(md.status).toBe(200);
  expect(md.headers.get("content-type")).toStartWith("text/markdown");
  const mdName = /filename="([^"]+)"/.exec(md.headers.get("content-disposition") ?? "")?.[1];
  expect(md.headers.get("content-disposition")).toStartWith("attachment;");
  // The date is the export's, in the zone the window sent.
  const dayIn = (timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  expect(mdName).toBe(`decisions-offline-sync-conflicts-${dayIn("Asia/Tokyo")}.md`);
  expect((await md.text()).split("\n")[0]).toBe(`<!-- plannotator-decisions v1 thread=${world.thread} -->`);

  const html = await fetch(`${base(server)}/api/inbox/threads/${world.thread}/decisions?format=html&tz=America/Los_Angeles`, WINDOW);
  expect(html.status).toBe(200);
  expect(html.headers.get("content-disposition")).toStartWith(`attachment; filename="decisions-offline-sync-conflicts-${dayIn("America/Los_Angeles")}.html"`);
  // Opened in place by mistake, it runs nothing on the Inbox's origin.
  expect(html.headers.get("content-security-policy")).toStartWith("sandbox");
  const page = await html.text();
  const srcs = [...page.matchAll(/<img [^>]*?src="([^"]+)"/g)].map((m) => m[1]!);
  expect(srcs).toEqual([`data:image/png;base64,${PNG.toString("base64")}`]);
  // The picture past 400 KB shows its alt text.
  expect(page).toContain('<span class="noimg">Side panel</span>');

  const json = await fetch(`${base(server)}/api/inbox/threads/${world.thread}/decisions?format=json`, WINDOW);
  const doc = (await json.json()) as { format: string; counts: { decided: number }; images: Record<string, string> };
  expect([doc.format, doc.counts.decided, Object.keys(doc.images).length]).toEqual(["plannotator.decisions", 1, 1]);
});

test("another site, a missing thread and an unknown format are refused", async () => {
  const world = seed();
  const server = await start(world.data);
  const url = `${base(server)}/api/inbox/threads/${world.thread}/decisions`;
  expect((await fetch(url, { headers: { "sec-fetch-site": "cross-site", origin: "https://evil.example" } })).status).toBe(403);
  expect((await fetch(`${base(server)}/api/inbox/threads/msg_01M62DTT05NJ59ZR4AJCDJ70XK/decisions`)).status).toBe(404);
  expect((await fetch(`${url}?format=pdf`)).status).toBe(422);
  expect((await fetch(url, { method: "POST" })).status).toBe(405);
});

test("the phone door carries it (a linked machine's forward goes through the same door)", async () => {
  const world = seed();
  const server = await start(world.data, { phones: true });
  const made = (await (await fetch(`${base(server)}/api/inbox/pairing`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ serverSession: server.serverSession }) })).json()) as { offer: { code: string } };
  const paired = await fetch(`${base(server)}/api/inbox/device/pair`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: made.offer.code, name: "iPhone", platform: "ios" }) });
  const { token } = (await paired.json()) as { token: string };
  const read = await fetch(`${base(server)}/api/inbox/device/threads/${world.thread}/decisions?format=md`, { headers: { Authorization: `Bearer ${token}` } });
  expect(read.status).toBe(200);
  expect(read.headers.get("content-disposition")).toStartWith("attachment;");
  expect((await read.text()).startsWith("<!-- plannotator-decisions v1")).toBe(true);
});

test("a trashed or removed picture is never embedded: its file's name and the window's words stand in", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-decision-export-")));
  roots.push(root);
  const project = join(root, "harbor");
  mkdirSync(join(project, "mock"), { recursive: true });
  const data = join(root, "data");
  const store = InboxStore.open(data);
  mkdirSync(join(store.dir, "blobs"), { recursive: true });
  const at = new Date().toISOString();
  const shot = (name: string) => {
    const bytes = Buffer.concat([PNG, Buffer.from(name)]);
    writeFileSync(join(project, "mock", name), bytes);
    const sha = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
    writeFileSync(join(store.dir, "blobs", sha), bytes);
    return { id: inboxId("att"), path: join(project, "mock", name), named_path: null, name, kind: "image" as const, sent_sha256: sha, size: bytes.length, sent_at: at, sent_mtime: at, ref: `mock/${name}` };
  };
  const [dock, map] = [shot("dock.png"), shot("map.png")];
  const p = store.ensureProject({ name: "harbor", root: project });
  const author = { kind: "agent" as const, host: "claude-code", session: "ses-a", name: null };
  const body = ":::question\nWhich berth?\n\n- [ ] North — ![North berth](mock/dock.png)\n- [ ] South — ![South berth](mock/map.png)\n:::";
  const sent = store.sendMessage({ project_id: p.id, author, body, thread: "t", idempotency_key: "k1", subject: "Berths", inline_images: [dock, map] }).message;
  const q = store.questionsOf(sent.id)[0]!;
  store.savePicks(sent.id, [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: "single", prompt: q.prompt, selected: ["North"] } }]);
  const picked = store.questionsOf(sent.id)[0]!;
  store.sendReply(sent.id, { questions: [{ key: picked.key, revision: picked.revision }], idempotency_key: "r1" });
  const book = new InboxArtifactMarkBook(store, { now: () => new Date("2026-12-18T10:00:00Z") });
  for (const file of [dock, map]) book.set(sent.thread_id, file.id, { trashed: true }, { kind: "person" });
  book.empty([map.id]);
  const server = await start(data);
  const md = await (await fetch(`${base(server)}/api/inbox/threads/${sent.thread_id}/decisions?format=md&tz=UTC`, WINDOW)).text();
  expect(md.split("\n").filter((line) => line.includes("picture:"))).toHaveLength(2);
  expect(md).toContain("_(picture: dock.png · In trash)_");
  expect(md).toContain("_(picture: map.png · Removed Dec 18)_");
  const page = await (await fetch(`${base(server)}/api/inbox/threads/${sent.thread_id}/decisions?format=html&tz=UTC`, WINDOW)).text();
  expect(page).not.toContain("<img ");
  expect(page).toContain('<span class="noimg">dock.png · In trash</span>');
});
