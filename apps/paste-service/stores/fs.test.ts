import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { FsPasteStore } from "./fs";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("a running store deletes expired pastes nobody reads again, not only at its next start", async () => {
  const dir = mkdtempSync(join(tmpdir(), "paste-fs-"));
  dirs.push(dir);
  // The interval is a stand-in: the test runs its sweep itself, so no real time passes.
  let tick: (() => void) | undefined;
  let everyMs = 0;
  let unrefed = false;
  const store = new FsPasteStore(dir, 1234, (sweep, ms) => {
    tick = sweep;
    everyMs = ms;
    return { unref: () => { unrefed = true; } } as unknown as ReturnType<typeof setInterval>;
  });
  expect(everyMs).toBe(1234);
  // The timer never holds the process open.
  expect(unrefed).toBe(true);

  // Expired after the start-up sweep already ran, and never read again.
  const past = Date.now() - 60_000;
  for (const id of ["short1", "short2"]) {
    writeFileSync(join(dir, `${id}.json`), JSON.stringify({ data: id, expiresAt: past }));
  }
  await store.put("long", "c", 3600);
  expect(existsSync(join(dir, "short1.json"))).toBe(true);

  tick!();

  expect(existsSync(join(dir, "short1.json"))).toBe(false);
  expect(existsSync(join(dir, "short2.json"))).toBe(false);
  expect(await store.get("long")).toBe("c");
});
