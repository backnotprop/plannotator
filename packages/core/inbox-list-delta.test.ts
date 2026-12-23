import { describe, expect, test } from "bun:test";
import { applyInboxListDelta, type InboxListDelta } from "./inbox-list-delta";
import type { InboxListRow, InboxListSection } from "./inbox-types";

type Model = { sections: InboxListSection[]; list_version: string; labels?: Record<string, string>; tags?: string[] };

const row = (id: string, body: string) => ({ thread_id: id, body }) as unknown as InboxListRow;
const section = (threads: InboxListRow[]) => ({ id: "today" as InboxListSection["id"], label: "Today", threads });

describe("applyInboxListDelta and the fields a delta leaves out (delta.same)", () => {
  const base: Model = { sections: [section([row("t1", "one"), row("t2", "two")])], list_version: "r.1.1", labels: { ses_1: "Charlie" } };
  const answer = (same: string[]) => {
    const delta: InboxListDelta = { since: "r.1.1", rows: [row("t2", "two, again")], sections: [{ ...section([]), threads: ["t2", "t1"] }], lists: {}, same };
    return { list_version: "r.1.2", delta } as Omit<Model, "sections"> & { delta: InboxListDelta };
  };

  test("a field named in same is taken from the held list", () => {
    const model = applyInboxListDelta<Model>(base, answer(["labels"]));
    expect(model?.labels).toEqual({ ses_1: "Charlie" });
    expect(model?.sections[0]!.threads.map((r) => (r as unknown as { body: string }).body)).toEqual(["two, again", "one"]);
  });

  test("a field named in same that the held list lacks: null, so the window reads the whole list instead of dropping it", () => {
    expect(applyInboxListDelta<Model>(base, answer(["labels", "tags"]))).toBeNull();
  });
});
