/**
 * Multiple Inboxes: a stale send temp left by a crash is removed at start in every Inbox, not only the first (no
 * Inbox running). What can regress: a second Inbox's temp blobs kept forever.
 */
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxBlobsDir, STALE_SEND_TEMP_MS } from "@plannotator/shared/inbox/attachments";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { sweepStaleSendTempsEverywhere } from "./inbox-send-temps-stores";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const BOX = "box_01M8PV7Z31XYPWTBAVWNMJYG2W";

test("a stale send temp is removed from every Inbox's blobs folder", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-send-temps-stores-")));
  roots.push(root);
  const stores = openInboxStores(join(root, "data"));
  const box = stores.of(BOX);
  const temps = [stores.first.dir, box.dir].map((dir) => {
    mkdirSync(inboxBlobsDir(dir), { recursive: true });
    const path = join(inboxBlobsDir(dir), ".send.crash.tmp");
    writeFileSync(path, "half a file");
    return path;
  });
  sweepStaleSendTempsEverywhere(stores, Date.now() + STALE_SEND_TEMP_MS + 60_000);
  expect(temps.map((path) => existsSync(path))).toEqual([false, false]);
});
