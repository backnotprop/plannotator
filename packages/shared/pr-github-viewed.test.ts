import { describe, expect, test } from "bun:test";
import { GH_VIEWED_BATCH, markGhFilesViewed } from "./pr-github";
import type { CommandResult, PRRuntime } from "./pr-types";

const REF = { platform: "github" as const, host: "github.com", owner: "o", repo: "r", number: 7 };
const paths = (n: number) => Array.from({ length: n }, (_, i) => `src/file-${i}.ts`);

/** The paths a stand-in gh call carries, by alias index (`-f p3=src/x.ts`). */
function pathsOf(args: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length - 1; i++) {
    const m = args[i] === "-f" ? /^p(\d+)=(.*)$/s.exec(args[i + 1]) : null;
    if (m) out[Number(m[1])] = m[2];
  }
  return out;
}

/** Stand-in gh runtime: answers each request after a tick, counting how many run at once. */
function ghRuntime(answer: (batch: string[]) => CommandResult) {
  const state = { calls: [] as string[][], running: 0, most: 0 };
  const runtime: PRRuntime = {
    async runCommand(_cmd, args) {
      state.running++;
      state.most = Math.max(state.most, state.running);
      const batch = pathsOf(args);
      state.calls.push(batch);
      await new Promise((resolve) => setTimeout(resolve, 1));
      state.running--;
      return answer(batch);
    },
  };
  return { runtime, state };
}

const allOk = (batch: string[]): CommandResult => ({
  stdout: JSON.stringify({ data: Object.fromEntries(batch.map((_, i) => [`f${i}`, { clientMutationId: null }])) }),
  stderr: "",
  exitCode: 0,
});

describe("markGhFilesViewed: a whole PR at once", () => {
  test("120 files go out as 3 aliased requests, one at a time, each file exactly once", async () => {
    const { runtime, state } = ghRuntime(allOk);
    const files = paths(120);
    await expect(markGhFilesViewed(runtime, REF, "PR_1", files, true)).resolves.toEqual({ failed: [] });
    expect(GH_VIEWED_BATCH).toBe(50);
    expect(state.calls.map((c) => c.length)).toEqual([50, 50, 20]);
    expect(state.most).toBe(1);
    expect(state.calls.flat()).toEqual(files);
  });

  test("one file GitHub refuses is reported by path, and the rest still count as changed", async () => {
    const bad = "src/file-61.ts";
    const { runtime } = ghRuntime((batch) => {
      const at = batch.indexOf(bad);
      if (at < 0) return allOk(batch);
      const data = Object.fromEntries(batch.map((_, i) => [`f${i}`, i === at ? null : { clientMutationId: null }]));
      return { stdout: JSON.stringify({ data, errors: [{ path: [`f${at}`], message: "Could not resolve file" }] }), stderr: "gh: Could not resolve file", exitCode: 1 };
    });
    await expect(markGhFilesViewed(runtime, REF, "PR_1", paths(120), false)).resolves.toEqual({ failed: [bad] });
  });

  test("a request that fails with nothing per file reports its whole batch; all failing throws", async () => {
    const { runtime } = ghRuntime((batch) => (batch.includes("src/file-0.ts") ? { stdout: "", stderr: "HTTP 502", exitCode: 1 } : allOk(batch)));
    const { failed } = await markGhFilesViewed(runtime, REF, "PR_1", paths(60), true);
    expect(failed).toEqual(paths(50));

    const down = ghRuntime(() => ({ stdout: "", stderr: "HTTP 502", exitCode: 1 }));
    await expect(markGhFilesViewed(down.runtime, REF, "PR_1", paths(3), true)).rejects.toThrow("HTTP 502");
  });
});
