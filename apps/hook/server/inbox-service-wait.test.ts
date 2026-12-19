import { describe, expect, test } from "bun:test";
import { inboxServiceWaitWords, startedBySystemd, waitWhileAlive } from "./inbox-service-wait";

describe("a systemd start that finds another Inbox serving", () => {
  test("only a start systemd made counts (INVOCATION_ID), so a shell's or an agent's start still hands over at once", () => {
    expect(startedBySystemd({ INVOCATION_ID: "5f1c0e8f2a7b4d3c9e6a1b2c3d4e5f60" })).toBe(true);
    expect(startedBySystemd({})).toBe(false);
    expect(startedBySystemd({ INVOCATION_ID: "" })).toBe(false);
  });

  test("it waits for that Inbox to exit, however long it runs, instead of exiting into a restart loop", async () => {
    let looks = 0;
    await waitWhileAlive(4242, 1, () => ++looks < 4);
    expect(looks).toBe(4);
  });

  test("the journal says which process holds it and how to hand over", () => {
    expect(inboxServiceWaitWords(3676376)).toContain("pid 3676376");
    expect(inboxServiceWaitWords(3676376)).toContain("kill 3676376");
  });
});
