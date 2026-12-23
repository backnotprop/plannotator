import { expect, test } from "bun:test";
import { ReviewGuideError } from "@plannotator/shared/review-guide-open";
import { exitOnPortInUse } from "./port-in-use";

class Exited extends Error {}

// What regresses: `review --guide <wrong id>` ends the CLI with a stack trace
// (or, worse, is swallowed) instead of its one line and a non-zero exit.
test("a --guide id not saved for the review ends the start with its one line", async () => {
  const lines: string[] = [];
  const exit = (message: string): never => {
    lines.push(message);
    throw new Exited();
  };
  const start = exitOnPortInUse(async () => {
    throw new ReviewGuideError("guide.json");
  }, exit);
  await expect(start()).rejects.toBeInstanceOf(Exited);
  expect(lines).toEqual([new ReviewGuideError("guide.json").message]);

  const other = exitOnPortInUse(async () => {
    throw new Error("boom");
  }, exit);
  await expect(other()).rejects.toThrow("boom");
  expect(lines.length).toBe(1);
});
