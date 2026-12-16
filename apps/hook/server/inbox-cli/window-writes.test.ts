/**
 * Every write the window makes is a command's route, or is on WINDOW_ONLY with a reason; and no project command is
 * open to a paired cloud agent unless its row says so. Read from typed tables, not source text.
 */
import { describe, expect, test } from "bun:test";
import { ROUTES } from "../../../../packages/server/inbox-agent-routes";
import { DOOR_WRITES } from "../../../../packages/server/inbox-outbox";
import { COMMANDS } from "./commands";
import { LOCAL_WINDOW_WRITES, WINDOW_ONLY } from "./window-writes";

const commandWrites = new Set(COMMANDS.filter((c) => c.route.method === "POST").map((c) => `POST ${c.route.path}`));
const windowWrites = new Set([...Object.keys(DOOR_WRITES), ...LOCAL_WINDOW_WRITES]);

describe("window writes and commands", () => {
  test("every window write has a command or a written reason", () => {
    const missing = [...windowWrites].filter((key) => !commandWrites.has(key) && !(key in WINDOW_ONLY));
    if (missing.length > 0) {
      throw new Error(
        `These window writes have no command: ${missing.join(", ")}.\n` +
          "Add a command for each to apps/hook/server/inbox-cli/commands.ts (its `route` is the key), or, if it is not for agents, " +
          'list it in WINDOW_ONLY in apps/hook/server/inbox-cli/window-writes.ts with its reason: "person", "n/a" or "not yet".',
      );
    }
  });

  test("WINDOW_ONLY names only window writes no command makes", () => {
    const stale = Object.keys(WINDOW_ONLY).filter((key) => !windowWrites.has(key) || commandWrites.has(key));
    if (stale.length > 0) throw new Error(`Take these off WINDOW_ONLY in apps/hook/server/inbox-cli/window-writes.ts: ${stale.join(", ")} (gone from the window's writes, or a command makes it now).`);
  });

  test("a project command reaches a paired cloud agent only when its row opens it", () => {
    const open = (c: (typeof COMMANDS)[number]) => ROUTES.some((r) => r.method === c.route.method && r.path.test(`/api/inbox/${c.route.path.replace(":id", "prj_01ARZ3NDEKTSV4RRFFQ69G5FAV")}`));
    const disagree = COMMANDS.filter((c) => open(c) !== (c.paired !== undefined)).map((c) => `${c.noun} ${c.verb}`);
    expect(disagree).toEqual([]);
  });
});
