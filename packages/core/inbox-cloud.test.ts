/**
 * The text a paired cloud agent's wake carries (inbox-cloud.ts `inboxCloudWakeText`). What regresses if one fails: a
 * coordinator's words handed to a cloud agent as the person's (its first line, its heading, or its notice missing), or
 * a wake of the person's own words changed by the coordinator's marking.
 */
import { describe, expect, test } from "bun:test";
import { inboxCloudWakeBody, inboxCloudWakeText, type InboxCloudWakeInput, type InboxCloudWakeItem } from "./inbox-cloud";

// The server hands in shared's approved notice (inbox-cloud-wake.ts); core only places what it is given.
const TELL = "(A coordinator's notice, as the server hands it in.)";
const input = (items: InboxCloudWakeItem[]): InboxCloudWakeInput => ({
  name: "Nightly fixer",
  thread: { id: "msg_t", subject: "Flaky checkout tests", url: "http://127.0.0.1:4100/inbox/t/msg_t" },
  items,
  open: { questions: 1, actions: 0 },
});
const person = (id: string, body: string): InboxCloudWakeItem => ({ id, at: "2026-12-06T10:00:00.000Z", body, files: 0 });
const told = (id: string, body: string): InboxCloudWakeItem => ({ ...person(id, body), coordinator: TELL });

describe("the cloud wake's words: whose they are", () => {
  test("the person's own words: the wake as it always was, byte for byte", () => {
    expect(inboxCloudWakeText(input([person("msg_a", "Fix the flaky login test.")]))).toBe(
      [
        "Plannotator Inbox: the person wrote to you (Nightly fixer).",
        "Thread: Flaky checkout tests",
        "Thread id: msg_t",
        "Thread link (opens only on the person's computer): http://127.0.0.1:4100/inbox/t/msg_t",
        "Still open in the thread: 1 question.",
        "",
        "Their message:",
        "",
        "Fix the flaky login test.",
      ].join("\n"),
    );
    const two = inboxCloudWakeText(input([person("msg_a", "First."), { ...person("msg_b", "Second."), files: 2 }]));
    expect(two).toBe(
      [
        "Plannotator Inbox: the person wrote to you (Nightly fixer).",
        "Thread: Flaky checkout tests",
        "Thread id: msg_t",
        "Thread link (opens only on the person's computer): http://127.0.0.1:4100/inbox/t/msg_t",
        "Still open in the thread: 1 question.",
        "",
        "Their 2 messages, oldest first:",
        "",
        "First.",
        "",
        "---",
        "",
        "Second.",
        "",
        "(2 files attached in the Inbox; files are not sent with a wake.)",
      ].join("\n"),
    );
    expect((inboxCloudWakeBody("hermes", input([person("msg_a", "First.")])).messages as unknown[])[0]).toEqual({ id: "msg_a", at: "2026-12-06T10:00:00.000Z", body: "First.", files: 0 });
  });

  test("a coordinator's tell: its own first line and heading, and the approved notice before its words", () => {
    const text = inboxCloudWakeText(input([told("msg_c", "Rebase on main and rerun the checks.")]));
    expect(text.split("\n")[0]).toBe("Plannotator Inbox: the person's coordinator wrote to you (Nightly fixer).");
    expect(text).not.toContain("the person wrote to you");
    expect(text).not.toContain("Their message:");
    expect(text.endsWith(["The coordinator's message:", "", TELL, "", "Rebase on main and rerun the checks."].join("\n"))).toBe(true);
    const many = inboxCloudWakeText(input([told("msg_c", "One."), told("msg_d", "Two.")]));
    expect(many).toContain("The coordinator's 2 messages, oldest first:");
    expect(many.split(TELL)).toHaveLength(3);
    expect((inboxCloudWakeBody("hermes", input([told("msg_c", "One.")])).messages as Record<string, unknown>[])[0]!.coordinator).toBe(TELL);
  });

  test("the person's and the coordinator's in one wake: the person's first line, and each of the coordinator's marked by its notice", () => {
    const text = inboxCloudWakeText(input([person("msg_a", "Please also check signup."), told("msg_c", "Rebase on main.")]));
    expect(text.split("\n")[0]).toBe("Plannotator Inbox: the person wrote to you (Nightly fixer).");
    expect(text).toContain("Their 2 messages, oldest first:");
    expect(text.endsWith(["Please also check signup.", "", "---", "", TELL, "", "Rebase on main."].join("\n"))).toBe(true);
    expect(text.split(TELL)).toHaveLength(2);
  });
});

test("a cloud wake says above its words that a message waited for hours", () => {
  const late = "This was written 43 hours ago.";
  const text = inboxCloudWakeText({ name: "Cloud", thread: { id: "msg_t", subject: "S", url: "http://x" }, items: [{ id: "msg_a", at: "2026-12-23T06:07:19.000Z", body: "Merge it.", files: 0, late }], open: { questions: 0, actions: 0 } });
  expect(text).toContain(`${late}\n\nMerge it.`);
});
