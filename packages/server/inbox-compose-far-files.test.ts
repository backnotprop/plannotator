/**
 * Files in a New message to another computer, on two real Inboxes in process, linked both ways on loopback (A and B,
 * each its own temp data dir, Phones off, the test sandbox on). New message uploads its files to the Inbox whose window
 * it is (A), whatever its To says; the Send goes through A's forward to B. What regresses (the owner's report: "Can't
 * send images across computers"): B refusing "uploads[0]: that file is no longer here; attach it again." because A's
 * upload ids were sent on as they were; the files lost while B is away; "Send to that thread" into B's thread losing
 * its files; a reply box's own B upload ids changed on the way.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxMessage, InboxUpload } from "@plannotator/core/inbox-types";
import { INBOX_BRIDGE_POLL_PATH, INBOX_CONTINUES_POLL_FIELD, parseInboxBridgeCommands } from "@plannotator/shared/inbox/connection";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { startInboxServer, type InboxServer } from "./inbox";
import { waitFor } from "../../tests/helpers/inbox-world";
import { joinThreadKey } from "../inbox/compose/model";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

type Json = Record<string, any>;

const PNG = Uint8Array.from(Buffer.from("89504e470d0a1a0a0000000d49484452000000020000000308060000009d74c6e10000000d49444154789c636060000000040001f61738550000000049454e44ae426082", "hex"));
const sha = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
/** No Tailscale here: every call fails, and nothing in these tests needs one. */
const noTailscale: TailscaleRunner = () => ({ status: 1, stdout: "", stderr: "tailscale: not here" });

describe("files in a New message to another computer", () => {
  const dirs: string[] = [];
  const servers: InboxServer[] = [];
  const sandboxWas = process.env.PLANNOTATOR_TEST_SANDBOX;
  beforeAll(() => {
    process.env.PLANNOTATOR_TEST_SANDBOX = "1";
  });
  afterAll(() => {
    for (const server of servers) server.stop();
    if (sandboxWas === undefined) delete process.env.PLANNOTATOR_TEST_SANDBOX;
    else process.env.PLANNOTATOR_TEST_SANDBOX = sandboxWas;
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });
  const scratch = (prefix: string) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
    dirs.push(dir);
    return dir;
  };
  const start = async (dataDir: string) => {
    const server = await startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale: noTailscale });
    servers.push(server);
    return server;
  };
  const url = (server: InboxServer, path: string) => `http://127.0.0.1:${server.port}${path}`;
  const getJson = async (server: InboxServer, path: string) => (await (await fetch(url(server, path))).json()) as Json;
  /** A write as the window sends it: its own Origin and page session. */
  const windowPost = (server: InboxServer, path: string, body: Json) =>
    fetch(url(server, path), { method: "POST", headers: { "Content-Type": "application/json", Origin: url(server, "") }, body: JSON.stringify({ serverSession: server.serverSession, ...body }) });
  /** A file the window uploads, as compose does: to its own Inbox (`machine` null), or to B's for B's thread's reply box. */
  const upload = async (server: InboxServer, name: string, bytes: Uint8Array | string, machine: string | null = null) => {
    const query = new URLSearchParams({ name, serverSession: server.serverSession, ...(machine ? { idempotency_key: crypto.randomUUID() } : {}) });
    const response = await fetch(url(server, `/api/inbox/${machine ? `m/${machine}/` : ""}uploads?${query}`), { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: bytes });
    expect(response.status).toBe(200);
    return ((await response.json()) as { upload: InboxUpload }).upload.upload_id;
  };
  /** One poll of a session on `server`: it is live for a while after. */
  const poll = async (server: InboxServer, session: string, project: string, continues?: string[]) => {
    const response = await fetch(url(server, INBOX_BRIDGE_POLL_PATH), {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` },
      body: JSON.stringify({ session, host: "pi", waitMs: 0, project_path: project, started_at: Date.now(), busy: false, ...(continues ? { [INBOX_CONTINUES_POLL_FIELD]: continues } : {}) }),
    });
    expect(response.status).toBe(200);
    return parseInboxBridgeCommands(await response.text());
  };

  test("a new thread to an old session reaches its continuation from either linked machine", async () => {
    const a = await start(scratch("plannotator-continued-a-"));
    const b = await start(scratch("plannotator-continued-b-"));
    const offered = (await (await fetch(url(b, "/api/inbox/machines/offer"), { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
    const linked = await fetch(url(a, "/api/inbox/machines/link"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: url(b, ""), back: url(a, "") }) });
    expect(linked.status).toBe(201);
    const aid = (await getJson(a, "/api/inbox/health")).inbox_id as string;
    const bid = offered.machine.id as string;
    for (const [here, there, id, suffix] of [[a, b, bid, "b"], [b, a, aid, "a"]] as const) {
      await waitFor(`the linked machine ${suffix} is online`, async () => ((await getJson(here, "/api/inbox/machines")).machines as Json[]).some((m) => m.id === id && m.state === "online"));
      const project = scratch(`plannotator-continued-project-${suffix}-`);
      const old = `ses-old-${suffix}`;
      const next = `ses-new-${suffix}`;
      await poll(there, next, project, [old]);
      const response = await windowPost(here, `/api/inbox/m/${id}/messages`, { to: { host: "pi", session: old }, body: "Start the release checks.", idempotency_key: `continued-${suffix}` });
      expect(response.status, await response.clone().text()).toBe(200);
      const sent = (await response.json()) as { thread_id: string; message: InboxMessage };
      expect(sent.message.to).toEqual({ host: "pi", session: next });
      expect(await poll(there, next, project, [old])).toMatchObject([{ type: "message", id: sent.message.id, thread_id: sent.thread_id, new_thread: true }]);
    }
  }, 60_000);

  test("a picture and a file to a running session on B, from A: the Send lands, B's thread and A's view show both, B's agent is woken with B's paths; Send to that thread and B away too", async () => {
    const dataA = scratch("plannotator-far-files-a-");
    const dataB = scratch("plannotator-far-files-b-");
    const a = await start(dataA);
    let b = await start(dataB);
    const offered = (await (await fetch(url(b, "/api/inbox/machines/offer"), { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
    const linked = await fetch(url(a, "/api/inbox/machines/link"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: url(b, ""), back: url(a, "") }) });
    expect(linked.status).toBe(201);
    const B = offered.machine.id as string;
    const stateOfB = async () => ((await getJson(a, "/api/inbox/machines")).machines as Json[]).find((m) => m.id === B)?.state ?? null;
    await waitFor("A sees B online", async () => (await stateOfB()) === "online");
    const project = scratch("plannotator-far-files-project-");
    await poll(b, "ses-far", project);

    // New message: two files uploaded to A's own Inbox, then Send to B's running session through A's forward.
    const shot = await upload(a, "shot.png", PNG);
    const notes = await upload(a, "notes.md", "# Notes\n\nThe export.");
    const sent = await windowPost(a, `/api/inbox/m/${B}/messages`, { to: { host: "pi", session: "ses-far" }, body: "See the files.", thread_name: "Export", idempotency_key: "far-files-1", uploads: [shot, notes] });
    const answer = (await sent.json()) as { thread_id: string; message: InboxMessage };
    expect([sent.status, sent.headers.get("x-plannotator-outbox")]).toEqual([200, "delivered"]);
    // On B: the same names and bytes, as B's own attachments.
    const onB = ((await getJson(b, `/api/inbox/threads/${answer.thread_id}`)).thread.messages as InboxMessage[])[0]!;
    expect(onB.attachments!.map((f) => [f.name, f.sent_sha256])).toEqual([
      ["shot.png", sha(PNG)],
      ["notes.md", sha("# Notes\n\nThe export.")],
    ]);
    // The sender's own view (A's read of B's thread) shows them too.
    const fromA = await getJson(a, `/api/inbox/m/${B}/threads/${answer.thread_id}`);
    expect(((fromA.thread.messages as InboxMessage[])[0]!.attachments ?? []).map((f) => f.name)).toEqual(["shot.png", "notes.md"]);
    // B's agent reads B's own copies.
    const wake = (await poll(b, "ses-far", project)).find((command) => command.id === onB.id);
    expect(onB.attachments![0]!.path.startsWith(realpathSync(join(dataB, "inbox", "uploads")))).toBe(true);
    expect(wake!.body).toContain(`Attached: shot.png (${onB.attachments![0]!.path})\nAttached: notes.md (${onB.attachments![1]!.path})`);

    // Send to that thread, as compose does it: a Send whose name B's open thread holds is refused (409, with that
    // thread), then the press sends the reply under the key compose makes from the Send's (`joinThreadKey`): the Send's
    // own is held for the messages route. A's upload goes as a reply's; the reply box's own upload, made on B, goes as it is.
    const seen = (await getJson(a, `/api/inbox/m/${B}/threads/${answer.thread_id}`)).cursor as number;
    const more = await upload(a, "more.png", PNG);
    const own = await upload(a, "own.txt", "made on B", B);
    const taken = await windowPost(a, `/api/inbox/m/${B}/messages`, { to: { host: "pi", session: "ses-far" }, body: "And these.", thread_name: "Export", idempotency_key: "far-files-2", uploads: [more, own] });
    expect([taken.status, ((await taken.json()) as Json).code]).toEqual([409, "thread_name_taken"]);
    const replied = await windowPost(a, `/api/inbox/m/${B}/messages/${onB.id}/reply`, { idempotency_key: joinThreadKey("far-files-2"), words: "And these.", questions: [], seen_through_seq: seen, uploads: [more, own] });
    expect([replied.status, replied.headers.get("x-plannotator-outbox")]).toEqual([200, "delivered"]);
    const replyOnB = () => getJson(b, `/api/inbox/threads/${answer.thread_id}`).then((read) => (read.thread.messages as InboxMessage[]).filter((m) => m.author.kind === "person"));
    expect((await replyOnB())[1]!.attachments!.map((f) => [f.name, f.sent_sha256])).toEqual([
      ["more.png", sha(PNG)],
      ["own.txt", sha("made on B")],
    ]);

    // B asleep: the reply with A's file waits on A (202, queued), and lands once, file and all, when B is back. What the
    // person saw is read while B is there, as the window had it open.
    const seenNow = (await getJson(a, `/api/inbox/m/${B}/threads/${answer.thread_id}`)).cursor as number;
    expect(typeof seenNow).toBe("number");
    b.stop();
    await waitFor("A sees B away", async () => (await stateOfB()) === "offline", 30_000);
    const later = await upload(a, "later.md", "# Later\n");
    const held = await windowPost(a, `/api/inbox/m/${B}/messages/${onB.id}/reply`, { idempotency_key: "far-files-3", words: "While you slept.", questions: [], seen_through_seq: seenNow, uploads: [later] });
    expect(held.status).toBe(202);
    expect(((await held.json()) as Json).outbox.state).toBe("queued");
    b = await start(dataB);
    await waitFor("the held reply on B", async () => (await replyOnB()).length === 3, 45_000);
    const landed = (await replyOnB())[2]!;
    expect([landed.body, landed.attachments!.map((f) => [f.name, f.sent_sha256])]).toEqual(["While you slept.", [["later.md", sha("# Later\n")]]]);
    // Once: a retried Send under its key answers the same entry, and nothing more lands.
    const again = await windowPost(a, `/api/inbox/m/${B}/messages/${onB.id}/reply`, { idempotency_key: "far-files-3", words: "While you slept.", questions: [], seen_through_seq: seenNow, uploads: [later] });
    expect(again.headers.get("idempotent-replayed")).toBe("true");
    await Bun.sleep(300);
    expect(await replyOnB()).toHaveLength(3);
  }, 120_000);
});
