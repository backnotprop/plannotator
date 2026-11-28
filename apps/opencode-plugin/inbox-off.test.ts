import { afterEach, expect, test } from "bun:test";
import { clearInboxSessionsOff, setInboxSessionOff } from "@plannotator/shared/inbox/session-off";
import { openCodeRootInboxOff } from "./inbox-off";

afterEach(() => clearInboxSessionsOff());

test("OpenCode 1: a subagent of a session turned off is off too; another session's subagent is not", async () => {
  const parents: Record<string, string> = { ses_sub2: "ses_sub1", ses_sub1: "ses_root", ses_other_sub: "ses_other" };
  const parentOf = async (id: string) => parents[id];
  setInboxSessionOff("ses_root", true);
  expect(await openCodeRootInboxOff("ses_sub2", parentOf)).toBe(true);
  expect(await openCodeRootInboxOff("ses_other_sub", parentOf)).toBe(false);
});
