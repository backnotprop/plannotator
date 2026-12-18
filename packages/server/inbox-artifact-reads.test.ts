/**
 * Every read of a sent file asks the trash first. What can regress: a removed file's bytes served because another
 * message still holds the same bytes, an agent reading a file the person put in the trash, and a route that reads
 * the blob without asking (the window's attachment routes, a message's picture, the agent's fetch_file at the door,
 * a linked computer's agent read).
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxId } from "@plannotator/core/inbox-types";
import { InboxArtifactMarkBook } from "@plannotator/shared/inbox/artifact-marks";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { inboxAgentFetchAction } from "./inbox-agent-files";
import { createInboxAttachmentRoutes } from "./inbox-attachments";
import { agentFileDoorAnswer } from "./inbox-far-read";
import { inboxMessageImageRoute } from "./inbox-message-images";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

test("a removed file is refused by every read, its bytes shared or not; a trashed one only to agents", async () => {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-artifact-reads-"));
  roots.push(dir);
  const store = InboxStore.open(dir);
  const project = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  const at = new Date().toISOString();
  mkdirSync(join(store.dir, "blobs"), { recursive: true });
  const blob = (bytes: Buffer | string) => {
    const sha = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
    writeFileSync(join(store.dir, "blobs", sha), bytes);
    return sha;
  };
  const shared = blob("shared bytes");
  const file = (name: string, kind: "markdown" | "image", sha: string, size: number) => ({ id: inboxId("att"), path: `/work/harbor/${name}`, named_path: null, name, kind, sent_sha256: sha, size, sent_at: at, sent_mtime: at });
  const gone = file("gone.md", "markdown", shared, 12);
  const twin = file("twin.md", "markdown", shared, 12);
  const binned = file("binned.md", "markdown", blob("in the trash"), 12);
  const shot = { ...file("shot.png", "image", blob(PNG), PNG.length), ref: "shot.png" };
  const author = { kind: "agent" as const, host: "claude-code", session: "ses_a", name: "Claude Code" };
  const root = store.sendMessage({ project_id: project.id, author, body: "Files ![shot](shot.png)", attachments: [gone, twin, binned], inline_images: [shot] }).message;
  const book = new InboxArtifactMarkBook(store);
  const person = { kind: "person" } as const;
  for (const id of [gone.id, binned.id, shot.id]) book.set(root.thread_id, id, { trashed: true }, person);
  expect(book.empty([gone.id, shot.id])).toMatchObject({ artifacts: 2 });

  const routes = createInboxAttachmentRoutes({ store, serverSession: "s", readBody: async () => ({}), removedFile: (thread, id) => book.removedFile(thread, id) });
  const answer = async (call: () => Promise<Response | null | unknown>) => {
    try {
      const res = await call();
      if (res instanceof Response && res.status === 200) {
        // Read to the end: a file body left unread keeps its file open until GC closes it, which Bun throws into a later test.
        await res.arrayBuffer();
        return "200";
      }
      if (res instanceof Response) return String(((await res.json()) as { code?: string }).code ?? res.status);
      return "ok";
    } catch (error) {
      return error instanceof InboxError ? error.code : String(error);
    }
  };
  const windowRead = (id: string, route: string) => answer(() => { const url = `http://127.0.0.1/api/inbox/attachments/${id}${route}?version=sent`; return routes(new Request(url), new URL(url)); });
  const picture = () => answer(() => { const url = `http://127.0.0.1/api/inbox/messages/${root.id}/image?path=shot.png`; return inboxMessageImageRoute(new Request(url), new URL(url), store); });
  const agentFetch = (id: string) => answer(() => inboxAgentFetchAction(store, "ses_a", "fetch_file", { message_id: root.id, file: id }));
  const linkedRead = (id: string) => answer(() => agentFileDoorAnswer(store, new URL(`http://127.0.0.1/api/inbox/device/agent-file?message_id=${root.id}&file=${id}`)));

  // Removed, its bytes still on disk for the twin: refused everywhere.
  for (const route of ["", "/download", "/image", "/view"]) expect(await windowRead(gone.id, route)).toBe("attachment_removed");
  expect(await windowRead(shot.id, "/image")).toBe("attachment_removed");
  expect(await picture()).toBe("attachment_removed");
  expect(await agentFetch(gone.id)).toBe("attachment_removed");
  expect(await linkedRead(gone.id)).toBe("attachment_removed");
  // In the trash: the person's window reads it (Restore's preview); an agent does not.
  expect(await windowRead(binned.id, "/download")).toBe("200");
  expect(await agentFetch(binned.id)).toBe("attachment_in_trash");
  expect(await linkedRead(binned.id)).toBe("attachment_in_trash");
  // The live twin with the same bytes is served to all.
  expect(await windowRead(twin.id, "/download")).toBe("200");
  expect(await agentFetch(twin.id)).toBe("ok");
  expect(await linkedRead(twin.id)).toBe("200");
  book.set(root.thread_id, binned.id, { trashed: false }, person);
  expect(await agentFetch(binned.id)).toBe("ok");
});
