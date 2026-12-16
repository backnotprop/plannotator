import { describe, expect, test } from "bun:test";
import { INBOX_RUN_START_GRACE_MS, inboxRunOf, inboxRunSilenceWords, type InboxRunEvidence } from "./inbox-run-line";

const T0 = Date.parse("2026-10-30T16:51:00.000Z");

const evidence = (over: Partial<InboxRunEvidence> = {}): InboxRunEvidence => ({
  launch: { id: "lch_01JZ0000000000000000000000", agent: "claude-code", session_ref: "4f1c9a2e", folder: "/work/app", scratch: false, started_at: new Date(T0).toISOString() },
  project: "app",
  now: T0 + 5_000,
  startedAt: T0,
  again: false,
  cliAvailable: true,
  live: null,
  turnWaiting: false,
  seenLive: false,
  host: null,
  waitingSince: null,
  respawnFailed: null,
  stoppedByPersonAt: null,
  attachCommand: "cd '/work/app' && claude attach 4f1c9a2e",
  ...over,
});

describe("inboxRunOf", () => {
  test("a fresh start that has not connected yet is starting, and a respawn says again", () => {
    expect(inboxRunOf(evidence())?.state).toBe("starting");
    expect(inboxRunOf(evidence({ again: true }))).toMatchObject({ state: "starting", again: true });
  });

  test("live and busy is working since the turn began; live and idle draws no line", () => {
    const busySince = T0 + 30_000;
    expect(inboxRunOf(evidence({ live: { busy: true, busySince }, seenLive: true }))).toMatchObject({ state: "working", since: new Date(busySince).toISOString() });
    expect(inboxRunOf(evidence({ live: { busy: false, busySince: null }, seenLive: true }))).toBeNull();
  });

  test("a working turn is silent once nothing came for 10 min since its last output or its start, never for a host that can't tell", () => {
    const busySince = T0;
    const at = (min: number) => T0 + min * 60_000;
    const working = (lastOutputAt: number | null | undefined, now: number) => inboxRunOf(evidence({ live: { busy: true, busySince, ...(lastOutputAt !== undefined ? { lastOutputAt } : {}) }, seenLive: true, now }))!;
    // Output 3 min ago in a 12-min turn: not silent.
    expect(working(at(9), at(12))).toMatchObject({ state: "working", last_output_at: new Date(at(9)).toISOString() });
    expect(working(at(9), at(12)).silent).toBeUndefined();
    // Output before the turn began counts from the turn's start; none since the process started too.
    expect(working(at(-30), at(9)).silent).toBeUndefined();
    expect(working(at(-30), at(10))).toMatchObject({ silent: true, silent_since: new Date(T0).toISOString() });
    expect(working(null, at(10))).toMatchObject({ last_output_at: null, silent: true });
    expect(working(at(2), at(13))).toMatchObject({ silent: true, silent_since: new Date(at(2)).toISOString() });
    // A host that can't tell: no last output, never silent.
    expect(working(undefined, at(60)).last_output_at).toBeUndefined();
    expect(working(undefined, at(60)).silent).toBeUndefined();
  });

  test("the silence words: only while the server's flag is on, N from its silent_since, hidden when the window's clock is behind", () => {
    const since = new Date(T0).toISOString();
    expect(inboxRunSilenceWords({ state: "working", silent: true, silent_since: since }, T0 + 47 * 60_000 + 5_000)).toBe("no output for 47 min");
    expect(inboxRunSilenceWords({ state: "working", silent_since: since }, T0 + 47 * 60_000)).toBeNull();
    // The window's clock 4 min behind the server's: 6 min is no age the flag can have.
    expect(inboxRunSilenceWords({ state: "working", silent: true, silent_since: since }, T0 + 6 * 60_000)).toBeNull();
    expect(inboxRunSilenceWords({ state: "working", silent: true, silent_since: "not a time" }, T0 + 47 * 60_000)).toBeNull();
  });

  test("connected but not yet on its turn stays starting (the line does not blink out), until the grace runs out", () => {
    const idle = { busy: false, busySince: null };
    expect(inboxRunOf(evidence({ live: idle, turnWaiting: true }))?.state).toBe("starting");
    expect(inboxRunOf(evidence({ live: idle, turnWaiting: true, again: true, seenLive: true }))).toMatchObject({ state: "starting", again: true });
    expect(inboxRunOf(evidence({ live: idle, turnWaiting: true, now: T0 + INBOX_RUN_START_GRACE_MS + 1 }))).toBeNull();
  });

  test("our own open permission question is waiting_answer since it was asked, before the host's waiting_terminal", () => {
    const waiting = { status: "waiting", state: "blocked", waitingFor: "permission prompt" };
    const asked = T0 + 90_000;
    const busy = { busy: true, busySince: T0 + 30_000 };
    expect(inboxRunOf(evidence({ live: busy, seenLive: true, host: waiting, waitingSince: T0, permissionSince: asked }))).toMatchObject({
      state: "waiting_answer",
      since: new Date(asked).toISOString(),
    });
    // Withdrawn (no open question): the host's word decides again.
    expect(inboxRunOf(evidence({ live: busy, seenLive: true, host: waiting, waitingSince: T0, permissionSince: null }))?.state).toBe("waiting_terminal");
  });

  test("answered in Terminal: a live idle session is blocked on nothing, even while the host's last word was waiting", () => {
    const waiting = { status: "waiting", state: "blocked", waitingFor: "permission prompt" };
    expect(inboxRunOf(evidence({ live: { busy: false, busySince: null }, seenLive: true, host: waiting, waitingSince: T0 }))).toBeNull();
    expect(inboxRunOf(evidence({ live: null, seenLive: true, host: waiting, waitingSince: T0 }))?.state).toBe("waiting_terminal");
  });

  test("a respawn that did not take is failed with its cause (missing when the CLI is gone), not starting or stopped", () => {
    const later = T0 + INBOX_RUN_START_GRACE_MS + 1;
    const waits = { seenLive: true, turnWaiting: true };
    expect(inboxRunOf(evidence({ ...waits, now: later, respawnFailed: "It did not connect after starting again." }))).toMatchObject({ state: "failed", cause: "It did not connect after starting again." });
    expect(inboxRunOf(evidence({ ...waits, now: T0 + 1, respawnFailed: "exit 1" }))?.state).toBe("failed");
    // A restart Claude refused for an untrusted folder offers Open in Terminal, as a refused start does.
    expect(inboxRunOf(evidence({ ...waits, now: later, respawnFailed: "x isn't trusted", respawnUntrusted: true }))).toMatchObject({ state: "failed", untrusted: true, again: true });
    expect(inboxRunOf(evidence({ ...waits, now: later, respawnFailed: "exit 1" }))?.untrusted).toBe(false);
    expect(inboxRunOf(evidence({ ...waits, now: later, respawnFailed: "exit 1", cliAvailable: false }))?.state).toBe("missing");
    // The reply went to another session: nothing waits here, so no failure is shown.
    expect(inboxRunOf(evidence({ seenLive: true, now: later, respawnFailed: "exit 1", host: "absent" }))?.state).toBe("stopped");
  });

  test("a session blocked on a permission prompt is waiting_terminal even while its mod still polls busy", () => {
    const run = inboxRunOf(evidence({ live: { busy: true, busySince: T0 }, seenLive: true, host: { status: "waiting", state: "running", waitingFor: "permission prompt" }, waitingSince: T0 + 60_000 }));
    expect(run).toMatchObject({ state: "waiting_terminal", since: new Date(T0 + 60_000).toISOString() });
  });

  test("past the grace, a session the host lists as stopped or done (or drops) is stopped; Stop names the person", () => {
    const later = T0 + INBOX_RUN_START_GRACE_MS + 1;
    for (const host of [{ status: null, state: "stopped", waitingFor: null }, { status: null, state: "done", waitingFor: null }, "absent" as const]) {
      expect(inboxRunOf(evidence({ now: later, seenLive: true, host }))?.state).toBe("stopped");
    }
    expect(inboxRunOf(evidence({ now: later, seenLive: true, host: "absent", stoppedByPersonAt: later - 10 }))).toMatchObject({ state: "stopped", stopped_by_person: true });
  });

  test.each<{ stop: "the person's" | "a coordinator's" | "none" }>([{ stop: "the person's" }, { stop: "a coordinator's" }, { stop: "none" }])("held after a restart with $stop Stop: the person's Stop wins the line, otherwise it may still run", ({ stop }) => {
    const later = T0 + INBOX_RUN_START_GRACE_MS + 1;
    const run = inboxRunOf(evidence({ now: later, seenLive: true, host: "absent", heldAfterBoot: true, stoppedByPersonAt: stop === "the person's" ? later - 10 : null }));
    expect(run).toMatchObject(stop === "the person's" ? { state: "stopped", stopped_by_person: true } : { state: "stopped", stopped_by_person: false, held: "may_run" });
    if (stop === "the person's") expect(run?.held).toBeUndefined();
  });

  test("a start that never connected is failed with the plugin hint, while the host still runs it", () => {
    const run = inboxRunOf(evidence({ now: T0 + INBOX_RUN_START_GRACE_MS + 1, host: { status: "idle", state: "running", waitingFor: null } }));
    expect(run?.state).toBe("failed");
    expect(run?.cause).toContain("plugin");
  });

  test("a recorded error decides first: untrusted offers Open in Terminal, missing CLI is missing", () => {
    const at = new Date(T0).toISOString();
    const untrusted = inboxRunOf(evidence({ launch: { ...evidence().launch, session_ref: null, error: { code: "untrusted", text: "/work/app isn't a trusted folder yet.", at } } }));
    expect(untrusted).toMatchObject({ state: "failed", untrusted: true, cause: "/work/app isn't a trusted folder yet." });
    expect(inboxRunOf(evidence({ launch: { ...evidence().launch, error: { code: "missing", text: "gone", at } } }))?.state).toBe("missing");
  });

  test("a folder the Send made says it stays when the agent didn't start (E8); no other line says so", () => {
    const at = new Date(T0).toISOString();
    const failed = { ...evidence().launch, made_folder: true as const, error: { code: "failed" as const, text: "It isn't signed in.", at } };
    expect(inboxRunOf(evidence({ launch: failed, shownFolder: "~/code/pricing-page" }))).toMatchObject({ state: "failed", made_folder: "~/code/pricing-page" });
    expect(inboxRunOf(evidence({ launch: { ...failed, made_folder: undefined } }))).not.toHaveProperty("made_folder");
    expect(inboxRunOf(evidence({ launch: { ...evidence().launch, made_folder: true }, shownFolder: "~/code/pricing-page" }))).not.toHaveProperty("made_folder");
  });

  test("the CLI gone from PATH while the session is not live is missing", () => {
    expect(inboxRunOf(evidence({ cliAvailable: false, turnWaiting: true }))?.state).toBe("missing");
    // Nothing waits for it (the reply went to another session): no line.
    expect(inboxRunOf(evidence({ cliAvailable: false, turnWaiting: false, seenLive: true }))).toBeNull();
  });
});
