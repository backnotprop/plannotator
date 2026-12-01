import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { resetStorageBackend, setStorageBackend, type StorageBackend } from "@plannotator/ui/utils/storage";
import { configStore } from "@plannotator/ui/config";

// #4147: the semantic diff and the all-files view each read every file the
// semantic engine supports. Both reads ask the server for the same file of the
// same diff, so while one is on its way the other must wait for it, not ask again.

mock.module("./workerPool", () => ({
  useIsWorkerPoolReadyOrDisabled: () => true,
  useWorkerPoolThemeSync: () => {},
}));

mock.module("./semDiff/createSemDiffWorker", () => ({
  createSemDiffWorker: () => ({ postMessage() {}, terminate() {}, addEventListener() {}, removeEventListener() {}, onmessage: null, onerror: null }),
}));

const hasDom = typeof document !== "undefined";
const App = hasDom ? (await import("./App")).default : null;
const originalFetch = globalThis.fetch;
const originalEventSource = globalThis.EventSource;

const memory = new Map<string, string>();
const memoryBackend: StorageBackend = {
  getItem: (key) => memory.get(key) ?? null,
  setItem: (key, value) => void memory.set(key, value),
  removeItem: (key) => void memory.delete(key),
};

const PATCH = [
  "diff --git a/harbor/dock.ts b/harbor/dock.ts",
  "index 0000001..0000002 100644",
  "--- a/harbor/dock.ts",
  "+++ b/harbor/dock.ts",
  "@@ -1 +1 @@",
  "-export function moor() { return 1; }",
  "+export function moor() { return 2; }",
  "",
].join("\n");

/** Every /api/file-content request, held open until the test answers them. */
let reads: { url: string; answer: () => void }[] = [];

const fetchStub = (async (input: RequestInfo | URL) => {
  const url = new URL(input instanceof Request ? input.url : String(input), "http://localhost");
  if (url.pathname === "/api/diff") {
    return Response.json({
      rawPatch: PATCH,
      gitRef: "HEAD",
      snapshotId: "snap-1",
      origin: "claude-code",
      diffType: "uncommitted",
      gitContext: { vcsType: "git", defaultBranch: "main", currentBranch: "feature", diffOptions: [{ id: "uncommitted", label: "Uncommitted" }] },
      semDiff: { runtime: "/assets/sem-diff/runtime.wasm", grammars: { "tree-sitter-typescript.wasm": "/assets/sem-diff/tree-sitter-typescript.wasm" } },
      serverConfig: {},
    });
  }
  if (url.pathname === "/api/file-content") {
    const { promise, resolve } = Promise.withResolvers<Response>();
    reads.push({
      url: `${url.pathname}${url.search}`,
      answer: () => resolve(Response.json({ oldContent: "export function moor() { return 1; }\n", newContent: "export function moor() { return 2; }\n" })),
    });
    return promise;
  }
  if (url.pathname === "/api/draft") return Response.json({ error: "Not found" }, { status: 404 });
  return Response.json({});
}) as unknown as typeof fetch;

class StubEventSource {
  readyState = 1;
  onmessage = null;
  onerror = null;
  onopen = null;
  constructor(readonly url: string) {}
  addEventListener(): void {}
  removeEventListener(): void {}
  close(): void {}
}

let root: Root | null = null;
let host: HTMLElement | null = null;

async function settle(times = 1): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

afterEach(async () => {
  for (const read of reads) read.answer();
  reads = [];
  if (root) await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  document.body.replaceChildren();
  globalThis.fetch = originalFetch;
  globalThis.EventSource = originalEventSource;
  memory.clear();
  resetStorageBackend();
});

afterAll(() => resetStorageBackend());

describe.if(hasDom)("code review reads each file once (#4147)", () => {
  test("the semantic diff and the all-files view share one read of a file", async () => {
    memory.set("plannotator-plan-look-choice-resolved", "true");
    setStorageBackend(memoryBackend);
    configStore.loadFromBackend();
    globalThis.fetch = fetchStub;
    globalThis.EventSource = StubEventSource as unknown as typeof EventSource;
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(App ? <App /> : null);
    });
    for (let i = 0; i < 80 && !document.querySelector("[data-changes-tree]")?.shadowRoot?.textContent?.includes("dock.ts"); i += 1) await settle();
    // Both readers have had every chance to ask while the first read is still open.
    await settle(30);
    const urls = reads.map((read) => read.url);
    expect(urls.length).toBeGreaterThan(0);
    expect(urls).toEqual([...new Set(urls)]);
    expect(urls).toEqual(["/api/file-content?path=harbor%2Fdock.ts&snapshot=snap-1"]);
  });
});
