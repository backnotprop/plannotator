/**
 * Multiple Inboxes: an agent's send whose thread the person moves while the send reads its files (sendAgentMessage),
 * no Inbox running. What can regress: the send writes into the Inbox the thread left, so a thread name starts a twin
 * thread there and a reply_to fails with message_not_found; or the message names files left in the old Inbox's folder.
 */
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { inboxBlobPath, recordInboxAttachments } from "@plannotator/shared/inbox/attachments";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { sendAgentMessage, type InboxMcpContext } from "./inbox-mcp";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const WORK = `box_01KWRQ${"8".repeat(20)}`;
const agent: InboxAuthor = { kind: "agent", host: "claude-code", session: "ses_moved_mid_send", name: null };

function seeded() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-send-moved-")));
  roots.push(root);
  const stores = openInboxStores(join(root, "data"));
  stores.of(WORK);
  const first = stores.first;
  const fern = first.ensureProject({ name: "fern-api", root: "/work/fern-api" });
  const tls = first.sendMessage({ project_id: fern.id, author: agent, body: "Charlie Dunn: the renewal is due.", thread: "TLS renewal" }).message;
  const file = join(root, "cert.txt");
  writeFileSync(file, "the new certificate");
  // The person moves the thread while the send copies its files (the first copy only).
  let moved = false;
  const context = {
    store: first,
    stores,
    baseUrl: () => "http://127.0.0.1:9",
    recordAttachments: async (paths, _project, base, dir, held) => {
      if (!moved) {
        moved = true;
        stores.moveThread(tls.id, WORK);
      }
      return recordInboxAttachments(dir ?? first.dir, paths, { base, at: new Date().toISOString(), ...(held ? { held } : {}) });
    },
  } as InboxMcpContext;
  return { stores, first, fern, tls: tls.id, file, context };
}

test("a send by thread name whose thread moved mid-send lands in that thread in its new Inbox, its file there, with no twin", async () => {
  const w = seeded();
  const sent = await sendAgentMessage(w.context, w.fern, { body: "Renewed.", thread: "TLS renewal", attachments: [w.file], agent_host: "claude-code", agent_session: agent.session! } as never);
  const work = w.stores.opened(WORK)!;
  expect(sent.structured.thread_id).toBe(w.tls);
  expect(sent.store).toBe(work);
  const message = work.message(String(sent.structured.message_id))!;
  expect(existsSync(inboxBlobPath(work.dir, message.attachments![0]!.sent_sha256))).toBe(true);
  expect(w.first.threadRoutedBy(w.fern.id, "TLS renewal")).toBeNull();
  expect(w.first.listRows({})).toEqual([]);
});

test("a reply_to whose thread moved mid-send is written there, not refused", async () => {
  const w = seeded();
  const sent = await sendAgentMessage(w.context, w.fern, { body: "Done.", reply_to: w.tls, attachments: [w.file], agent_host: "claude-code", agent_session: agent.session! } as never);
  expect(sent.structured.thread_id).toBe(w.tls);
  expect(w.stores.opened(WORK)!.message(String(sent.structured.message_id))?.body).toBe("Done.");
});
