/**
 * What the upload sweep (`timer:upload-sweep`) costs on a big Inbox: the longest the event loop was held and the whole
 * sweep's time, twice over one made-up folder: a sweep with thousands of expired uploads, then one with none.
 *
 *   bun scripts/inbox-perf/upload-sweep.ts --root <seeded world (seed.ts)> [--uploads 8000] [--drafts 4000] [--blobs 20000]
 *
 * It copies the world to a new temp folder and works there; no server starts. To time another commit, copy this file
 * into its worktree's scripts/inbox-perf/ and run it there on the same root.
 */
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxId } from "../../packages/core/inbox-types";
import { createInboxCompose } from "../../packages/server/inbox-compose";
import { InboxStore } from "../../packages/shared/inbox/store";
import { refuseRealDataDir } from "../../tests/helpers/real-data-dir";

const arg = (name: string, fallback: string) => {
  const at = process.argv.indexOf(`--${name}`);
  return at < 0 ? fallback : process.argv[at + 1]!;
};
const root = arg("root", "");
const uploads = Number(arg("uploads", "8000"));
const drafts = Number(arg("drafts", "4000"));
const blobs = Number(arg("blobs", "20000"));

const work = mkdtempSync(join(tmpdir(), "inbox-perf-sweep-"));
const dataDir = join(work, "data");
refuseRealDataDir(dataDir);
try {
  cpSync(join(root, "data"), dataDir, { recursive: true });
  const store = InboxStore.open(dataDir);
  const dir = store.dir;
  const threads = store.threadIds("all").slice(0, 500);
  for (const name of ["blobs", "blob-copies", "drafts", "comment-drafts", "uploads/pending"]) mkdirSync(join(dir, name), { recursive: true });
  const sha = (i: number) => (i + 1).toString(16).padStart(64, "0");
  const old = new Date(Date.now() - 3 * 86_400_000).toISOString();
  for (let i = 0; i < blobs; i++) writeFileSync(join(dir, "blobs", sha(i)), "bytes");
  // A copy for one blob in three, and as many again whose blob is long gone.
  for (let i = 0; i < blobs; i += 3) for (const of of [i, i + 10_000_000]) writeFileSync(join(dir, "blob-copies", `${sha(of)}.w640.webp`), "copy");
  const made = Array.from({ length: uploads }, (_, i) => ({ upload_id: inboxId("upl"), name: `file-${i}.txt`, size: 5, kind: "text", sha256: sha(i), created_at: old }));
  for (const upload of made) writeFileSync(join(dir, "uploads/pending", `${upload.upload_id}.json`), JSON.stringify(upload));
  // Half the uploads are named by a draft: New message's, and as many comment drafts.
  const body = "A draft of a few lines, as the person left it. ".repeat(20);
  for (let i = 0; i < drafts; i++) {
    const file = made[i % (uploads / 2)]!;
    if (i % 2) {
      const id = inboxId("drf");
      writeFileSync(join(dir, "drafts", `${id}.json`), JSON.stringify({ v: 1, id, body, to: null, project: null, files: [file], created_at: old, updated_at: old }));
    } else {
      const thread = threads[i % threads.length]!;
      writeFileSync(join(dir, "comment-drafts", `${thread}-${sha(i).slice(24)}.json`), JSON.stringify({ v: 1, thread_id: thread, key: `c${i}`, text: body, images: [{ path: `${file.upload_id}/${file.name}`, name: file.name }], updated_at: old }));
    }
  }
  const compose = createInboxCompose({ store } as unknown as Parameters<typeof createInboxCompose>[0]);
  const sweep = async (label: string) => {
    Bun.gc(true);
    let longest = 0;
    let last = performance.now();
    const probe = setInterval(() => {
      const now = performance.now();
      longest = Math.max(longest, now - last);
      last = now;
    }, 1);
    await Bun.sleep(50);
    longest = 0;
    const started = performance.now();
    await compose.sweep();
    const total = performance.now() - started;
    await Bun.sleep(5);
    clearInterval(probe);
    console.log(JSON.stringify({ label, longest_block_ms: Math.round(longest * 10) / 10, total_ms: Math.round(total), uploads_left: readdirSync(join(dir, "uploads/pending")).length, blobs_left: readdirSync(join(dir, "blobs")).length, copies_left: readdirSync(join(dir, "blob-copies")).length }));
  };
  await sweep("expired uploads and orphan copies");
  await sweep("nothing to delete");
} finally {
  rmSync(work, { recursive: true, force: true });
}
