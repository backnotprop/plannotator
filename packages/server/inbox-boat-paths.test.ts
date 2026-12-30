import { expect, test } from "bun:test";
import { boatFolderSwap, boatPathThere } from "./inbox-boat-paths";

const HERE = "C:\\Users\\Jo\\code\\it's app";
const THERE = "/home/user/it-s-app";

test("a Windows folder in what goes to a boat machine is the machine's own path, whole, and comes back a Windows one", () => {
  const { toThere, toHere } = boatFolderSwap(HERE, THERE, true);
  const said = (text: string) => JSON.parse(toThere(JSON.stringify({ text }))).text;
  expect(said(`Look at ${HERE}\\src\\a.ts, then ${HERE}.\nnext`)).toBe(`Look at ${THERE}/src/a.ts, then ${THERE}.\nnext`);
  expect(said("c:/users/jo/code/it's app/src/a.ts")).toBe(`${THERE}/src/a.ts`);
  expect(said(`${HERE}-two\\a.ts`)).toBe(`${HERE}-two\\a.ts`);
  expect(JSON.parse(toHere(JSON.stringify({ attachments: [`${THERE}/out/shot.png`], body: `![x](${THERE}/shot.png)` })))).toEqual({
    attachments: [`${HERE}\\out\\shot.png`],
    body: `![x](${HERE}\\shot.png)`,
  });
});

test("a file the agent names is looked for on its machine by the machine's path, in the project or outside it", () => {
  expect(boatPathThere(`${HERE}\\out\\shot.png`, HERE, THERE, true)).toBe(`${THERE}/out/shot.png`);
  expect(boatPathThere("D:\\tmp\\shot.png", HERE, THERE, true)).toBe("/tmp/shot.png");
  expect(boatPathThere("/Users/jo/app/shot.png", "/Users/jo/app", "/home/user/app", false)).toBe("/home/user/app/shot.png");
  expect(boatPathThere("/tmp/shot.png", "/Users/jo/app", "/home/user/app", false)).toBe("/tmp/shot.png");
});
