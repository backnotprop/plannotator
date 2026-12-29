/** An edit told of too late, or never, because its call's input comes in pieces: the file and the words it takes out are read as soon as each is whole. */
import { expect, test } from "bun:test";
import { InboxEditReader } from "./edit-reader";
import { InboxEditReader as ModReader } from "../../../apps/hook/hooks/mod/edit-reader";

const pieces = (input: object, size = 3) => JSON.stringify(input).match(new RegExp(`[\\s\\S]{1,${size}}`, "g"))!;

for (const [who, Reader] of [["shared", InboxEditReader], ["the mod's", ModReader]] as const) {
  test(`${who}: the file first, then its old words, whole, long before the new ones are typed`, () => {
    const reader = new Reader(() => 0);
    reader.start("1", "toolu_1", "Edit");
    const old = 'say "ten"\n\\ then \u00e9';
    const input = { file_path: "/w/night plan.md", old_string: old, new_string: 'a "path": "/not/this.md"'.repeat(50) };
    const all = pieces(input);
    const said = all.map((piece, i) => ({ i, edit: reader.input("1", piece) })).filter((one) => one.edit);
    expect(said.map((one) => one.edit)).toEqual([
      { kind: "edit", id: "toolu_1", path: "/w/night plan.md" },
      { kind: "edit", id: "toolu_1", path: "/w/night plan.md", old },
    ]);
    expect(said[1]!.i).toBeLessThan(all.length / 4);
  });

  test(`${who}: a file written whole is named by its path, said again while it is still typed; a read is not an edit`, () => {
    let now = 0;
    const reader = new Reader(() => now);
    reader.start("1", "w", "write");
    reader.start("2", "r", "read");
    expect(pieces({ path: "plan.md" }).map((piece) => reader.input("2", piece)).filter(Boolean)).toEqual([]);
    const said = pieces({ path: "plan.md", content: "x".repeat(300) }).map((piece) => ((now += 100), reader.input("1", piece))).filter(Boolean);
    expect(said).toEqual([{ kind: "edit", id: "w", path: "plan.md" }, { kind: "edit", id: "w", path: "plan.md" }]);
  });
}
