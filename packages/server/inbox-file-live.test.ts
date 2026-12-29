/**
 * Whose name a file being worked on carries, and until when (inbox-file-live.ts): a person's save was credited to an
 * agent that only read the file, and a save nobody named kept the file "worked on" after the turn it was made in.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAttachment } from "@plannotator/core/inbox-types";
import { createFileLive, type FileLiveSaid } from "./inbox-file-live";

const ID = "att_01MAZJNB4JJDXREQJE9JKRGSQY";
const other = { host: "codex", name: "Other" };
const undo: (() => void)[] = [];
afterEach(() => undo.splice(0).reverse().forEach((one) => one()));

async function shown(resting: () => boolean, workMs?: number) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-file-live-")));
  const path = join(dir, "plan.md");
  writeFileSync(path, "Berth 0.\n");
  const attachment = { id: ID, path, name: "plan.md", kind: "markdown" } as unknown as InboxAttachment;
  const live = createFileLive({ dir, attachment: () => attachment, resting, workMs });
  undo.push(() => rmSync(dir, { recursive: true, force: true }), () => live.stop());
  const said: FileLiveSaid[] = [];
  live.subscribe(({ file }) => said.push(file));
  const heard = async (count: number) => {
    const until = Date.now() + 5_000;
    while (said.filter((one) => one.state === "saved").length < count) {
      if (Date.now() > until) throw new Error(`save ${count} was not heard`);
      await Bun.sleep(10);
    }
    return said.findLast((one) => one.state === "saved")!;
  };
  live.want([ID]);
  await heard(1);
  let saves = 1;
  const save = async () => {
    writeFileSync(path, `Berth ${saves}.\n`);
    return heard(++saves);
  };
  const does = (what: "read" | "edit" | "done", by = "ses_other") => live.working({ by, path, agent: other, does: what });
  return { live, said, save, does };
}

test("the file's own agent rests and another only reads: the person's save never makes it the editor, nor lengthens its stay", async () => {
  const { said, save, does } = await shown(() => true);
  does("read");
  expect(said.at(-1)).toMatchObject({ state: "working", agent: other, reads: true });
  const { left } = said.at(-1) as { left: number };
  await Bun.sleep(100);
  const saved = await save();
  expect(saved).toMatchObject({ agent: other, reads: true });
  expect((saved as { left: number }).left).toBeLessThan(left - 50);
  does("edit");
  expect(await save()).toMatchObject({ agent: other, reads: false });
});

test("an agent that edited once and only reads since is a reader again", async () => {
  const { said, save, does } = await shown(() => true, 400);
  does("edit");
  does("done");
  for (let i = 0; i < 3; i++) {
    await Bun.sleep(200);
    does("read");
  }
  expect(said.at(-1)).toMatchObject({ state: "working", reads: true });
  does("edit");
  await Bun.sleep(300);
  does("read");
  expect(said.at(-1)).toMatchObject({ state: "working", reads: false });
  await Bun.sleep(200);
  expect(said.at(-1)).toMatchObject({ state: "working", reads: true });
  expect(await save()).toMatchObject({ agent: other, reads: true });
});

test("a save nobody named ends with the turn: the reader's, though its read ran out before, or the resting agent's own", async () => {
  let rests = false;
  const { live, said, save, does } = await shown(() => rests, 1_000);
  does("read");
  await Bun.sleep(700);
  expect((await save()) as object).not.toHaveProperty("agent");
  await Bun.sleep(500);
  expect(said.at(-1)!.state).not.toBe("still");
  live.over("ses_other");
  expect(said.at(-1)).toEqual({ state: "still" });

  // Its agent never named the file at all.
  await Bun.sleep(200);
  await save();
  live.over("ses_somebody_else");
  expect(said.at(-1)!.state).toBe("saved");
  rests = true;
  live.over("ses_own");
  expect(said.at(-1)).toEqual({ state: "still" });
});

test("an edit that never closed names nobody once its turn is over", async () => {
  const { live, save, does } = await shown(() => true);
  does("edit");
  live.over("ses_other");
  await Bun.sleep(200);
  const saved = await save();
  expect(saved).not.toHaveProperty("agent");
  expect(saved).not.toHaveProperty("left");
});

// A person saves on and on, at shorter gaps than an agent's work lasts.
for (const [what, before, rests] of [
  ["an agent that edited once", ["edit", "done"], true],
  ["an agent whose edit never closed", ["edit"], false],
  ["nobody, while the file's agent works", [], false],
] as const)
  test(`saves no edit explains never lengthen the work of ${what}`, async () => {
    const { said, save, does } = await shown(() => rests, 1_000);
    for (const one of before) does(one);
    const from = Date.now();
    await Bun.sleep(200);
    const first = await save();
    expect((first as { left?: number }).left).toBeGreaterThan(0);
    if (before.length) expect(first).toMatchObject({ agent: other, reads: false });
    while (Date.now() - from < 3_500) {
      await Bun.sleep(200);
      const at = Date.now();
      const saved = await save();
      if (at - from > 1_500) {
        expect(saved).not.toHaveProperty("agent");
        expect(saved).not.toHaveProperty("left");
      }
    }
    expect(said.filter((one) => one.state === "still").length).toBe(1);
  }, 10_000);

test("two agents on one file: the one whose turn ended before its save was read is not named again", async () => {
  const { live, said, save, does } = await shown(() => false);
  does("read", "ses_reader");
  does("edit", "ses_editor");
  const saved = save();
  does("done", "ses_editor");
  live.over("ses_editor");
  expect(await saved).toMatchObject({ reads: true });
  live.over("ses_reader");
  expect(said.at(-1)).toEqual({ state: "still" });
});
