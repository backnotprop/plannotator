import { describe, expect, test } from "bun:test";
import { isInboxCoordinatorPick } from "./inbox-types";

describe("isInboxCoordinatorPick", () => {
  test("only a picker whose id starts coo_ is a coordinator's; any other stored shape is not, and none throws", () => {
    const shapes: [unknown, boolean][] = [
      [{ id: "coo_01ABC", name: "Release week" }, true],
      [{ id: "person", name: null }, false],
      [null, false],
      [undefined, false],
      ["person", false],
      [{ kind: "person", name: "Alice" }, false],
      [{ id: 7 }, false],
      [{}, false],
    ];
    for (const [picker, coordinator] of shapes) expect(isInboxCoordinatorPick(picker as never)).toBe(coordinator);
  });
});
