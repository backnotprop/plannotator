/**
 * Routines' switch (inbox-scheduled-routes.ts `scheduledSwitch`) adds nothing at login (the owner, 2026-12-05: "no
 * login item, no new setting"). What regresses: turning Routines on writing a launchd or systemd login item again, or
 * the switch's answer growing a `login` state the window would show; or the switch no longer saving or telling the
 * clock and the windows.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scheduledSwitch } from "./inbox-scheduled-routes";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("Routines on, then off: saved, told once each way, answered with only `on`, and nothing written under home", async () => {
  // HOME pointed at an empty temp folder for this test only, restored after: where a login item would land.
  const home = mkdtempSync(join(tmpdir(), "plannotator-switch-home-"));
  roots.push(home);
  const savedHome = process.env.HOME;
  process.env.HOME = home;
  try {
    let saved: boolean | undefined;
    const told: boolean[] = [];
    const cap = scheduledSwitch({ platform: "darwin", saved: () => saved, save: (on) => void (saved = on), changed: (on) => void told.push(on) });
    expect(await cap.answer({ scheduled_threads: { on: true } })).toEqual({ scheduled_threads: { on: true } });
    expect([saved, told]).toEqual([true, [true]]);
    expect(await cap.answer({ scheduled_threads: { on: false } })).toEqual({ scheduled_threads: { on: false } });
    expect([saved, told]).toEqual([false, [true, false]]);
    expect(readdirSync(home)).toEqual([]);
  } finally {
    if (savedHome === undefined) delete process.env.HOME;
    else process.env.HOME = savedHome;
  }
});
