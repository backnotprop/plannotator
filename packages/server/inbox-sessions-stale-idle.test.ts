/**
 * A session's busy word against an idle word said before it. A poll built idle just before a turn began waits on its
 * project's root, so it can land after the turn's busy `state` event. Taken as it came, the session read idle for a
 * second after busy was seen: a routine's run read "didn't finish" and a window that read then kept it. The rule: an
 * idle word whose `idle_since` (the connection's last idle start, ms) equals the standing busy word's is dropped, for
 * STALE_IDLE_MS after that busy word. What else must hold: a turn's real end (a newer `idle_since`) goes idle at once;
 * an older `idle_since` (another process of the session, or a turn that ended after the clock stepped back) goes idle
 * at once; a connection that sends no `idle_since` (Pi before its first idle, older connections, the fakes) keeps the
 * latest word standing; and even the same `idle_since` stands once the busy word has gone quiet, so no session stays
 * busy for good.
 * A real store in a temp folder: no server.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createInboxLiveSessions, STALE_IDLE_MS } from "./inbox-sessions";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function world() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-stale-idle-"));
  roots.push(dir);
  const store = InboxStore.open(dir);
  let now = 1_000_000;
  // The project root a poll waits on before its word is taken: held until the test lets it go.
  let held: (() => void) | null = null;
  let hold = false;
  const resolveRoot = (path: string) =>
    hold
      ? new Promise<string>((resolve) => {
          held = () => resolve(path);
        })
      : Promise.resolve(path);
  const live = createInboxLiveSessions({ store, serverSession: "s", resolveRoot, now: () => now });
  const poll = async (body: Record<string, unknown>) => (await live.pollStarted("ses-1", "claude-code", { project_path: "/w/app", ...body }))();
  /** A poll that waits on its root: its word lands when `land` is called. */
  const slowPoll = (body: Record<string, unknown>) => {
    hold = true;
    const started = live.pollStarted("ses-1", "claude-code", { project_path: "/w/app", ...body });
    hold = false;
    const release = held!;
    return async () => {
      release();
      (await started)();
    };
  };
  const state = (body: Record<string, unknown>) => live.stateChanged("ses-1", "claude-code", { type: "state", ...body });
  const busy = () => live.runStateOf("ses-1")?.busy ?? null;
  return { live, poll, slowPoll, state, busy, pass: (ms: number) => void (now += ms) };
}

test("an idle poll built before the turn's busy event, landing after it, leaves the session busy", async () => {
  const { live, poll, slowPoll, state, busy } = world();
  await poll({ busy: false, idle_since: 100 });
  // The connection builds its idle poll, then the turn starts and its busy event lands first.
  const land = slowPoll({ busy: false, idle_since: 100 });
  state({ busy: true, idle_since: 100 });
  expect(busy()).toBe(true);
  await land();
  expect(busy()).toBe(true);
  expect(live.runStateOf("ses-1")?.idleSince).toBeNull();
  // The same word again (a poll, or a state event): still the turn.
  await poll({ busy: false, idle_since: 100 });
  state({ busy: false, idle_since: 100 });
  expect(busy()).toBe(true);
});

test("the turn's real end (a newer idle_since) goes idle at once", async () => {
  const { live, poll, state, busy, pass } = world();
  await poll({ busy: false, idle_since: 100 });
  state({ busy: true, idle_since: 100 });
  pass(1_000);
  state({ busy: false, idle_since: 2_000 });
  expect(busy()).toBe(false);
  expect(live.runStateOf("ses-1")?.idleSince).toBe(2_000);
  // A poll saying it again agrees.
  await poll({ busy: false, idle_since: 2_000 });
  expect(busy()).toBe(false);
});

test("no idle_since (or not in ms): the latest word stands, as before", async () => {
  const { poll, slowPoll, state, busy } = world();
  await poll({ busy: false });
  const land = slowPoll({ busy: false });
  state({ busy: true });
  await land();
  expect(busy()).toBe(false);
  // A busy word with idle_since, then an idle one without: the idle one stands.
  state({ busy: true, idle_since: 100 });
  state({ busy: false });
  expect(busy()).toBe(false);
  // A busy word without idle_since (a link before its first idle) clears the mark: a later idle word stands.
  state({ busy: true, idle_since: 100 });
  state({ busy: true });
  await poll({ busy: false, idle_since: 100 });
  expect(busy()).toBe(false);
  // An ISO idle_since (the test fakes' older shape) is no mark either.
  state({ busy: true, idle_since: "2026-11-30T10:00:00.000Z" });
  await poll({ busy: false, idle_since: "2026-11-30T10:00:00.000Z" });
  expect(busy()).toBe(false);
});

test("the clock stepping back does not hold the session busy: the turn's real end lands", async () => {
  const { poll, state, busy, pass } = world();
  await poll({ busy: false, idle_since: 999_000 });
  state({ busy: true, idle_since: 999_000 });
  // The computer's clock steps back ten minutes, then the turn ends: its idle_since, by the stepped clock, is older.
  pass(-600_000);
  state({ busy: false, idle_since: 400_500 });
  expect(busy()).toBe(false);
});

test("an older idle word right after the busy word stands at once: it is no stale poll of that connection", async () => {
  const { live, poll, state, busy } = world();
  await poll({ busy: false, idle_since: 500 });
  // Process A takes the turn, then quits mid-turn; process B, idle since before A's last idle, polls at once.
  state({ busy: true, idle_since: 900 });
  await poll({ busy: false, idle_since: 500 });
  expect(busy()).toBe(false);
  expect(live.runStateOf("ses-1")?.idleSince).toBe(500);
  // The clock stepped back before a short turn: the turn's real end is older than the idle start it began from.
  state({ busy: true, idle_since: 999_000 });
  state({ busy: false, idle_since: 998_000 });
  expect(busy()).toBe(false);
  expect(live.runStateOf("ses-1")?.idleSince).toBe(998_000);
});

test("once the busy word has gone quiet, even its own idle_since stands: a session never stays busy for good", async () => {
  const { poll, state, busy, pass } = world();
  await poll({ busy: false, idle_since: 500 });
  state({ busy: true, idle_since: 500 });
  await poll({ busy: false, idle_since: 500 });
  expect(busy()).toBe(true);
  pass(STALE_IDLE_MS);
  await poll({ busy: false, idle_since: 500 });
  expect(busy()).toBe(false);
});
