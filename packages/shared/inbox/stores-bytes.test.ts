/**
 * Multiple Inboxes, switched off: the same scripted world written through a bare store and through the way the
 * server opens its stores (one Inbox, on its own clock) leaves the same files, byte for byte, and answers every
 * read the same.
 *
 * The failure this guards: the multiple-Inboxes plumbing (the shared seq clock, `openAt`, the Inbox router)
 * changing a seq, a line, a file or a folder for a person who has only one Inbox (every person today).
 */
import { afterAll, describe, expect, setSystemTime, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { InboxStore } from "./store";
import { everyRead } from "./store-log/reads";
import { seeded, writeInboxWorld } from "./store-log/world";
import { type InboxStores, openInboxStores } from "./stores";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const SESSIONS = ["ses_world_a", "ses_world_b", "ses_world_c"];

/** Every file under `dir`, by path relative to it, with its bytes and mode. */
function files(dir: string): Record<string, { bytes: string; mode: number }> {
  const out: Record<string, { bytes: string; mode: number }> = {};
  const walk = (at: string) => {
    for (const name of readdirSync(at).sort()) {
      const path = join(at, name);
      const stat = statSync(path);
      if (stat.isDirectory()) {
        out[`${relative(dir, path)}/`] = { bytes: "", mode: stat.mode & 0o777 };
        walk(path);
      } else out[relative(dir, path)] = { bytes: readFileSync(path).toString("base64"), mode: stat.mode & 0o777 };
    }
  };
  walk(dir);
  return out;
}

/** The world written with ids and times made the same on every run: random bytes from `seed`, the system clock frozen. */
function sameWorld(dataDir: string, seed: number, open?: (now: () => Date) => InboxStore) {
  const crypto = globalThis.crypto as { getRandomValues: <T extends ArrayBufferView | null>(array: T) => T };
  const realRandomValues = crypto.getRandomValues;
  const realRandom = Math.random;
  const random = seeded(seed ^ 0x5eed);
  crypto.getRandomValues = <T extends ArrayBufferView | null>(array: T): T => {
    if (array) {
      const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
      for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(random() * 256);
    }
    return array;
  };
  Math.random = random;
  setSystemTime(new Date("2026-10-01T08:00:00.000Z"));
  try {
    const world = writeInboxWorld({ dataDir, seed, steps: 260, open });
    // Every answer, with the data folder's own path (Settings → Storage names it) written as one name.
    const read = JSON.parse(JSON.stringify(everyRead(world.store, { sessions: SESSIONS, bytes: true })).split(dataDir).join("<dataDir>"));
    return { world, read };
  } finally {
    crypto.getRandomValues = realRandomValues;
    Math.random = realRandom;
    setSystemTime();
  }
}

describe("one Inbox through the Inbox router", () => {
  for (const seed of [7, 1234, 98765]) {
    test(`seed ${seed}: the same files, byte for byte, and the same answers as a bare store`, () => {
      const bareDir = mkdtempSync(join(tmpdir(), "plannotator-stores-bare-"));
      const routedDir = mkdtempSync(join(tmpdir(), "plannotator-stores-routed-"));
      roots.push(bareDir, routedDir);
      const bare = sameWorld(bareDir, seed);
      let stores: InboxStores | null = null;
      const routed = sameWorld(routedDir, seed, (now) => (stores = openInboxStores(routedDir, { now })).first);
      // One Inbox: the router's feed is the store's own answer.
      const router = stores as unknown as InboxStores;
      expect(router.everywhere("feed")).toEqual([router.first]);
      expect(router.changesSince(0)).toEqual(router.first.changesSince(0));
      expect(router.cursor()).toBe(router.first.cursor());

      // The world wrote something worth comparing.
      expect((bare.read.threads as unknown[]).length).toBeGreaterThan(10);
      expect(routed.read).toEqual(bare.read);
      expect(files(routedDir)).toEqual(files(bareDir));
      // Nothing for a second Inbox is made while there is none.
      expect(existsSync(join(routedDir, "inboxes"))).toBe(false);
    }, 60_000);
  }
});
