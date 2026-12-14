/**
 * The host's only reader of a page's action (artifact-action.ts), and the words built from it. What regresses: a
 * host taking an envelope Spaces refuses (or the other way round); page-made text drawn as markdown links or pictures
 * in the person's row; a retry with its keys in another order read as a different action.
 */
import { describe, expect, test } from "bun:test";
import { artifactActionsShownBody, readArtifactAction, sameArtifactAction } from "./artifact-action";

const ID = `act_${"a1".repeat(16)}`;
const base = { v: 1, id: ID, action: "ship", label: "Ship", gesture: "submit" };

describe("readArtifactAction", () => {
  test("takes the envelope Spaces takes, the name trimmed", () => {
    expect(readArtifactAction({ ...base, action: "  ship ", value: { channel: "beta", tags: ["a"] }, type: "plannotator-bridge-action" })).toEqual({ ...base, value: { channel: "beta", tags: ["a"] } } as never);
    expect(readArtifactAction({ ...base, label: "" })?.label).toBe("");
  });

  test("refuses anything else", () => {
    for (const bad of [
      null,
      { ...base, v: 2 },
      { ...base, id: "act_xyz" },
      { ...base, id: ID.toUpperCase() },
      { ...base, action: "  " },
      { ...base, action: "a".repeat(101) },
      { ...base, label: "x".repeat(201) },
      { ...base, gesture: "timer" },
      { ...base, value: Number.NaN },
      { ...base, value: { when: new Date() } },
    ]) {
      expect(readArtifactAction(bad)).toBeNull();
    }
  });

  test("a retry is the same action whatever its keys' order; another value is not", () => {
    const a = readArtifactAction({ ...base, value: { a: 1, b: [1, { c: 2 }] } })!;
    expect(sameArtifactAction(a, readArtifactAction({ ...base, value: { b: [1, { c: 2 }], a: 1 } })!)).toBe(true);
    expect(sameArtifactAction(a, readArtifactAction({ ...base, value: { a: 2, b: [1, { c: 2 }] } })!)).toBe(false);
  });
});

test("the person's row keeps page-made words as text", () => {
  const body = artifactActionsShownBody([readArtifactAction({ ...base, label: "![x](https://t.example/p.png) <img src=x>", value: "[a](javascript:alert(1))" })!]);
  // Every markdown or HTML opener the page wrote is escaped.
  expect(body).not.toMatch(/(^|[^\\])(!|<|\[|\]|\()/m);
});
