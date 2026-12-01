/**
 * `plannotator inbox squad` and its legacy alias `swarm` (the feature's name before the rename): an agent that learned
 * `plannotator inbox swarm …` still reaches the command. What this catches: the alias dropped, or another word let in.
 */
import { expect, test } from "bun:test";
import { isInboxSquadCommand } from "./inbox-squad-alias";

test("inbox squad runs the command, and so does the old word swarm; nothing else does", () => {
  expect(isInboxSquadCommand(["inbox", "squad", "join", "msg_1"])).toBe(true);
  expect(isInboxSquadCommand(["inbox", "swarm", "join", "msg_1"])).toBe(true);
  expect(isInboxSquadCommand(["inbox", "squads"])).toBe(false);
  expect(isInboxSquadCommand(["inbox"])).toBe(false);
  expect(isInboxSquadCommand(["squad", "join"])).toBe(false);
});
