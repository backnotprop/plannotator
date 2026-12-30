/**
 * `plannotator inbox call` and local spaces' tools: taken only while the experimental switch `spaces` is on, and
 * never named in a usage or refusal. Off, a space tool is an unknown action and nothing is reached.
 */
import { describe, expect, test } from "bun:test";
import { INBOX_SPACE_TOOLS } from "@plannotator/shared/inbox/spaces/tools";
import { parseCallCommand, runInboxCallCommand } from "./inbox-call-command";

describe("inbox call and the space tools", () => {
  test("off: a space tool is an unknown action, refused before any Inbox is reached, and no refusal names one", async () => {
    let reached = false;
    const errors: string[] = [];
    const code = await runInboxCallCommand(["create_space", '{"title":"x","summary":""}'], {
      cwd: "/",
      env: {},
      spacesOn: () => false,
      ensureRunning: async () => {
        reached = true;
        throw new Error("not here");
      },
      out: () => {},
      err: (text) => void errors.push(text),
    });
    expect([code, reached]).toEqual([2, false]);
    expect(errors.join("")).toStartWith("unknown_action: create_space is not an Inbox action.");
    for (const name of INBOX_SPACE_TOOLS.filter((n) => n !== "create_space")) expect(errors.join("")).not.toContain(name);
  });

  test("on: each space tool is taken, and the refusal for an unknown action still names none", () => {
    for (const name of INBOX_SPACE_TOOLS) expect(parseCallCommand([name, "{}"], undefined, INBOX_SPACE_TOOLS)).toMatchObject({ ok: true, action: name });
    const refused = parseCallCommand(["nope"], undefined, INBOX_SPACE_TOOLS);
    expect(refused.ok).toBe(false);
    for (const name of INBOX_SPACE_TOOLS) expect(JSON.stringify(refused)).not.toContain(name);
  });
});
