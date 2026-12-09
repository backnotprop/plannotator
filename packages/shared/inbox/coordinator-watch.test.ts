/**
 * The watch's words (coordinator-watch-words.ts): each line in the plan's form (WORDS-DRAFT v1 §3a, §3b, v2 §3c, §5),
 * third-party text quoted, and the bounds. What regresses if one fails: a note that tells a coordinator "finished" for a
 * turn that ended, a digest whose head line no longer picks its notice, a recap whose counts leave a thread out, a
 * duration the commands misread.
 */
import { describe, expect, test } from "bun:test";
import {
  COORDINATOR_DIGEST_NOTICE,
  COORDINATOR_MADE_NOTE,
  COORDINATOR_REMINDER_NOTICE,
  COORDINATOR_WATCH_NOTE_LINES,
  COORDINATOR_WATCH_NOTICE,
  coordinatorDigest,
  coordinatorDuration,
  coordinatorDurationWords,
  coordinatorRecap,
  coordinatorReminderLine,
  coordinatorWatchLine,
  coordinatorWatchNote,
  coordinatorWatchNoticeOf,
} from "./coordinator-watch-words";
import { coordinatorDigestChange, coordinatorWatchHash } from "./coordinator-watch";
import { coordinatorWakeOf } from "./coordinator-words";
import { INBOX_MOVED_WAKE_INSTRUCTION, inboxWakeText } from "./connection";

const quill = { id: "msg_01QUILL", name: "Fix broken links in the guides", agent: "Claude Code", project: "quill-docs", steps: { done: 4, total: 5 } };

describe("the change note", () => {
  test("each kind in the plan's form; finished says what says so", () => {
    expect(coordinatorWatchLine(quill, { kind: "finished", said: "PR #212 merged" })).toBe('Finished: "Fix broken links in the guides" (Claude Code in quill-docs, msg_01QUILL). PR #212 merged.');
    expect(coordinatorWatchLine(quill, { kind: "stale" })).toBe('Not moving: "Fix broken links in the guides" (Claude Code in quill-docs, msg_01QUILL). Nothing new for 3 h, steps 4/5.');
    expect(coordinatorWatchLine({ ...quill, project: 'x" (y)' }, { kind: "failed", why: 'codex said "no"\nretry' })).toBe('Failed: "Fix broken links in the guides" (Claude Code in x y, msg_01QUILL). "codex said \\"no\\" retry"');
  });

  test("past its lines, one overflow line; the closing line last", () => {
    const body = coordinatorWatchNote(Array.from({ length: COORDINATOR_WATCH_NOTE_LINES + 3 }, (_, i) => `line ${i}`));
    expect(body.split("\n")).toHaveLength(COORDINATOR_WATCH_NOTE_LINES + 3);
    expect(body).toContain("And 3 more: plannotator inbox coordinator list");
    expect(body.endsWith("· help: plannotator inbox coordinator --help]")).toBe(true);
    expect(coordinatorWatchNoticeOf(body)).toBe(COORDINATOR_WATCH_NOTICE);
  });
});

test("a digest: its head line picks its notice; changed threads first; nothing changed says so; 'not seen' only counts what moved since the person was here", () => {
  const base = { state: "working", pr: null, question: null, last_word: "20 min", line: null, wonder: null };
  const threads = [{ ...base, thread: { ...quill, id: "msg_A" }, changed: null }, { ...base, thread: quill, state: "merged", pr: "#212 merged", changed: "finished", line: { text: "PR open", age: "3 h" } }];
  const body = coordinatorDigest({ since: "09:15", last_here: "15 h", unseen: 1, threads });
  const [head, first, second] = body.split("\n");
  expect(head).toBe("2 open threads, 1 changed since 09:15. The person was last here 15 h ago and has not seen 1 of the changes.");
  expect(first).toBe('msg_01QUILL "Fix broken links in the guides": merged, Claude Code in quill-docs, steps 4/5, PR #212 merged, last word 20 min ago. Your line, 3 h old: "PR open". Changed: finished.');
  expect(second).toEndWith("Changed: nothing.");
  expect(coordinatorWatchNoticeOf(body)).toBe(COORDINATOR_DIGEST_NOTICE);
  expect(coordinatorDigest({ since: "09:15", last_here: "5 min", unseen: 0, threads }).split("\n")[0]).toBe("2 open threads, 1 changed since 09:15. The person was last here 5 min ago.");
});

test("a reminder's line, and its notice; its time in the local form --at was typed in; one on a thread no longer held says it was dropped", () => {
  const line = coordinatorReminderLine({ id: "rem_7k2", note: "tell Charlie the links fix is out", hit: { thread: quill, detail: "had #212 merged" }, at: null });
  expect(line).toBe('Reminder rem_7k2: "Fix broken links in the guides" (msg_01QUILL) had #212 merged. Your note: tell Charlie the links fix is out.');
  expect(coordinatorWatchNoticeOf(line)).toBe(COORDINATOR_REMINDER_NOTICE);
  // `--at 2026-12-04T09:00` typed in New York is kept as 14:00 UTC; the wake names the time as it was typed.
  const zone = process.env.TZ;
  process.env.TZ = "America/New_York";
  try {
    expect(coordinatorReminderLine({ id: "rem_9p4", note: null, hit: null, at: "2026-12-04T14:00:00.000Z" })).toBe("Reminder rem_9p4: the time you set (2026-12-04T09:00) has come.");
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
  expect(coordinatorReminderLine({ id: "rem_9p5", note: "check the harbor dry run", hit: null, at: null, dropped: "msg_01HARBOR" })).toBe("Reminder rem_9p5: dropped, because you no longer coordinate msg_01HARBOR. Your note: check the harbor dry run.");
});

test("the recap is the plan's line: a thread done or not known is left out of the counts, never called 'not known'", () => {
  expect(coordinatorRecap({ states: ["needs_person", "needs_person", "stuck", "unknown", "done", "merged"], started: { open: 4, limit: 6 }, reminders: 2 })).toBe(
    "[Threads you coordinate now: 2 need the person, 1 stuck, 0 working, 0 in review, 1 merged or shipped. 4 of 6 started threads open. 2 reminders set. Each one: plannotator inbox coordinator list]",
  );
  // None open: the help command, since a list would show nothing.
  expect(coordinatorRecap({ states: [], started: { open: 0, limit: 6 }, reminders: 1 })).toBe("[Threads you coordinate now: none open. 0 of 6 started threads open. 1 reminder set. Help: plannotator inbox coordinator --help]");
});

test("the note that the chat was just made a coordinator wakes it as the Inbox's notice, its words whole, never a watch change", () => {
  const wake = coordinatorWakeOf({ coordinator_note: { kind: "watch" } }, COORDINATOR_MADE_NOTE, "Codex")!;
  expect(wake.notice).toBe(INBOX_MOVED_WAKE_INSTRUCTION);
  expect(inboxWakeText({ id: "msg_01NOTE", thread_id: "msg_01CHAT", subject: "Release desk", body: wake.body, moved: wake.moved, notice: wake.notice }).split("\n")).toEqual([
    "Plannotator Inbox: Release desk (msg_01NOTE)",
    INBOX_MOVED_WAKE_INSTRUCTION,
    "",
    COORDINATOR_MADE_NOTE,
    "",
    "[thread msg_01CHAT]",
  ]);
  // A change note still takes its own line.
  expect(coordinatorWakeOf({ coordinator_note: { kind: "watch" } }, "Failed: x", "Codex")!.notice).toBe(COORDINATOR_WATCH_NOTICE);
});

test("a digest names a state change as the old and the new state, never a vague 'state changed'", () => {
  const read = { state: "unknown" as const, key: "", change: null, person: null, fields: ["unknown", "", "", "", ""], fingerprint: "unknown\u001f\u001f\u001f\u001f" };
  const told = { state: "stopped", at: "2026-12-04T09:00:00Z", key: coordinatorWatchHash("stop@"), seen: `stopped\u001f${coordinatorWatchHash("stop@")}\u001f\u001f\u001f` };
  expect(coordinatorDigestChange(read, told)).toBe("stopped → state not known");
});

test("durations as the commands take and print them", () => {
  expect([coordinatorDuration("90s"), coordinatorDuration("45m"), coordinatorDuration("3h"), coordinatorDuration("2d"), coordinatorDuration("3 h"), coordinatorDuration("-1m")]).toEqual([90_000, 2_700_000, 10_800_000, 172_800_000, null, null]);
  expect([coordinatorDurationWords(1_800_000), coordinatorDurationWords(7_200_000), coordinatorDurationWords(90_000)]).toEqual(["30m", "2h", "90s"]);
});
