/**
 * Which folders a coordinator's agent opens (inbox-coordinator-folders.ts). What regresses if one fails: the agent may
 * write in a repository the person never picked, or a project ticked now stays closed to it.
 */
import { expect, test } from "bun:test";
import { coordinatorFolders } from "./inbox-coordinator-folders";

const rootOf = (id: string) => ({ app: "/code/app", ledger: "/code/ledger" })[id] ?? null;

test("a project ticked now opens by its root, or by the folder picked of it; an unticked one closes", () => {
  const picked = [{ folder: "/code/app-fix", projects: ["app"] }];
  expect(coordinatorFolders({ ids: ["app", "ledger"], before: [], picked, rootOf })).toEqual(["/code/app-fix", "/code/ledger"]);
  expect(coordinatorFolders({ ids: ["ledger"], before: ["app", "ledger"], picked: [...picked, { folder: "/code/ledger", projects: ["ledger"] }], rootOf })).toEqual(["/code/ledger"]);
});

test("the chat's own project, ticked again, opens by the folder the chat started in, not its whole repository", () => {
  const home = { folder: "/code/app-fix", project: "app" };
  expect(coordinatorFolders({ ids: ["app", "ledger"], before: ["ledger"], picked: [{ folder: "/code/ledger", projects: ["ledger"] }], home, rootOf })).toEqual(["/code/app-fix", "/code/ledger"]);
  // Another folder of it is open already: the one it started in is not added beside it.
  expect(coordinatorFolders({ ids: ["app"], before: [], picked: [{ folder: "/code/app-two", projects: ["app"] }], home, rootOf })).toEqual(["/code/app-two"]);
});

test("a picked folder that is gone closes: its project never opens whole because of it", () => {
  const picked = [{ folder: "/code/app-fix", projects: [] }];
  expect(coordinatorFolders({ ids: ["app", "ledger"], before: ["app"], picked, rootOf })).toEqual(["/code/ledger"]);
});

test("a picked folder git could not place in time stays open while its project may still be ticked, and closes once none is", () => {
  const picked = [{ folder: "/code/app-fix", projects: [], unknown: true }, { folder: "/code/ledger", projects: ["ledger"] }];
  expect(coordinatorFolders({ ids: ["app", "ledger"], before: ["app"], picked, rootOf })).toEqual(["/code/ledger", "/code/app-fix"]);
  expect(coordinatorFolders({ ids: ["ledger"], before: ["app", "ledger"], picked, rootOf })).toEqual(["/code/ledger"]);
});
