/** Names an agent gives for a project or folder (inbox-coordinator-manage.ts), where the linked test's two Inboxes cannot set the case up. */
import { expect, test } from "bun:test";
import type { InboxCoordinator } from "@plannotator/shared/inbox/coordinator-types";
import { createCoordinatorManage, type CoordinatorManageDeps } from "./inbox-coordinator-manage";

const MINI = "ibx_01M9XPVZTAPRHMJSGZPG38KXZP";
const project = (id: string, name: string) => ({ id, name, root: `/nowhere/${id}` });
function setUp(mini: string[]) {
  const saved: Record<string, unknown>[] = [];
  const manage = createCoordinatorManage({
    routes: { press: async (_id: string, _action: string, body: Record<string, unknown>) => void saved.push(body), make: () => { throw new Error("not used"); } },
    computers: async () => [
      { machine: "here", name: "MacBook", projects: [project("prj_here", "notes on Mini"), project("prj_app", "app")] },
      { machine: MINI, name: "Mini", projects: mini.map((name) => project(`prj_mini${name}`, name)) },
    ],
    start: async () => { throw new Error("started"); },
    offered: () => true,
    trusts: () => null,
    launchOn: () => true,
    fromLinked: { keepsTrust: (agent: string) => agent === "claude-code", projectRootOf: async (folder: string) => folder, projects: () => [project("prj_app", "app")] },
    rename: () => {},
    home: "/nowhere",
    key: () => "key",
  } as unknown as CoordinatorManageDeps);
  return { manage, saved, c: { id: "coo_1", thread_id: "msg_1" } as InboxCoordinator };
}

test("a project here whose own name ends in a computer's is found; when that computer has one too, neither is guessed", async () => {
  const one = setUp(["docs"]);
  await one.manage.on({ verb: "set", looks_after: ["notes on Mini", "docs on Mini"] }, one.c);
  expect(one.saved).toMatchObject([{ settings: { looks_after: ["prj_here"], linked: [{ machine: MINI, project: "prj_minidocs" }] } }]);
  const both = setUp(["notes"]);
  await expect(both.manage.on({ verb: "set", looks_after: ["notes on Mini"] }, both.c)).rejects.toThrow("prj_here");
  expect(both.saved).toEqual([]);
});

test("made from a linked computer, an agent that keeps no list of trusted folders starts only in a project of this Inbox", async () => {
  const { manage } = setUp([]);
  const by = { session: "ses-1", name: "Claude Code on Mini", host: "claude-code" };
  const ask = (folder: string) => ({ verb: "create" as const, name: "Docs", body: "Look after the docs.", agent: "codex", folder });
  await expect(manage.make(ask("/nowhere/other"), by, true)).rejects.toMatchObject({ code: "folder_untrusted" });
  await expect(manage.make(ask("/nowhere/prj_app"), by, true)).rejects.toThrow("started");
  await expect(manage.make(ask("/nowhere/prj_app"), by, false)).rejects.toThrow("started");
});
