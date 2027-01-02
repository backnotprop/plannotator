/** A missing entry in the idempotency key index can cause a retry to post the same message twice. */
import { expect, test } from "bun:test";
import { InboxKeyIndex } from "./store-indexes";

test("growing the index preserves all entries for a key in insertion order", () => {
  const index = new InboxKeyIndex();
  const entries = Array.from({ length: 1025 }, (_, i) => i);
  for (const entry of entries) index.add("release-notes", entry);
  expect(index.get("release-notes")).toEqual(entries);
});
