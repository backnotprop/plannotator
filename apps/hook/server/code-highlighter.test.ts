import { describe, expect, test } from "bun:test";
import { workerHighlighter } from "./code-highlighter";

/** A worker that speaks the real protocol: it answers "ok.ts", and "dies.ts" kills it before it answers. */
const FRAGILE_WORKER = `
  self.onmessage = ({ data }) => {
    if (data.file.name === "waits.ts") return;
    if (data.file.name === "dies.ts") return void setTimeout(() => { throw new Error("out of luck"); });
    self.postMessage({ kind: "highlighted", id: data.id, html: "<b>" + data.file.contents + "</b>" });
  };
  self.postMessage({ kind: "ready" });
`;
const bytes = (source: string) => async () => new TextEncoder().encode(source);
const file = (name: string) => ({ name, contents: name });

describe("the highlighter's worker", () => {
  test("a worker that dies answers every file still waiting, and the next file gets a new worker", async () => {
    let started = 0;
    const highlighter = workerHighlighter(() => {
      started++;
      return bytes(FRAGILE_WORKER)();
    });

    const [waiting, killer] = await Promise.all([highlighter.highlight(file("waits.ts")), highlighter.highlight(file("dies.ts"))]);
    expect(waiting).toMatchObject({ ok: false, error: { kind: "worker-died" } });
    expect(killer).toMatchObject({ ok: false, error: { kind: "worker-died" } });

    const afterwards = await Promise.all([highlighter.highlight(file("ok.ts")), highlighter.highlight(file("ok.ts"))]);
    expect(afterwards).toEqual([
      { ok: true, html: "<b>ok.ts</b>" },
      { ok: true, html: "<b>ok.ts</b>" },
    ]);
    expect(started).toBe(2);
  });

  test.each([
    ["cannot be read", () => Promise.reject(new Error("no such file"))],
    ["is cut short", bytes(FRAGILE_WORKER.slice(0, 80))],
    ["throws while it loads", bytes("throw new Error('bad build')")],
    ["ends without being ready", bytes("process.exit(0)")],
  ])("a worker whose code %s is a load-failed answer, not a wait", async (_, readSource) => {
    const highlighter = workerHighlighter(readSource);
    highlighter.prepare();
    expect(await highlighter.highlight(file("ok.ts"))).toMatchObject({ ok: false, error: { kind: "load-failed" } });
  });
});
