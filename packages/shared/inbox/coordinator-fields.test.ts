import { expect, test } from "bun:test";
import { coordinatorWelcomeOf, isFieldRefusal, settingsOf } from "./coordinator-fields";

test("the same launch kind can be chosen once on each linked computer", () => {
  const laptop = { machine: "ibx_01KBZ0000000000000000000AB", agent: "codex" };
  const studio = { ...laptop, machine: "ibx_01KBZ0000000000000000000AC" };
  const answers = coordinatorWelcomeOf({ workers: [laptop, laptop, studio], cloud: { providers: ["boat", "boat"], rule: "  Tests\nonly. " } });
  expect(answers).toEqual({ workers: [laptop, studio], cloud: { providers: ["boat"], rule: "Tests only." } });
  for (const worker of [{ ...laptop, machine: "Laptop" }, { ...studio, agent: "constructor" }]) {
    expect(isFieldRefusal(coordinatorWelcomeOf({ workers: [worker] }))).toBe(true);
  }
});

test("a welcome cannot overwrite project scope, damaged fields on disk leave unrelated choices intact", () => {
  expect(isFieldRefusal(coordinatorWelcomeOf({ looks_after: "all" }))).toBe(true);
  const kept = settingsOf({ workers: [], cloud: { providers: ["missing"] }, starts_with: "pi" });
  expect(kept.cloud).toBeUndefined();
  expect(kept.workers).toEqual([]);
  expect(kept.starts_with).toBe("pi");
});
