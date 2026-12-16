/**
 * A folder's right-click "Mark N files viewed" across the whole review app (DOM_TESTS=1): the files it marks are
 * saved to review progress (`POST /api/review-progress`) and, in PR mode, to GitHub's Viewed state
 * (`POST /api/pr-viewed`), as the per-file Viewed checkbox saves them; the reverse unmarks them the same way.
 */
import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { resetStorageBackend, setStorageBackend, type StorageBackend } from "@plannotator/ui/utils/storage";
import { configStore } from "@plannotator/ui/config";

// Vite-only virtual module (`?worker&inline`): stubbed like App.guideViewed.test.tsx.
mock.module("./workerPool", () => ({
  useIsWorkerPoolReadyOrDisabled: () => true,
  useWorkerPoolThemeSync: () => {},
}));

const hasDom = typeof document !== "undefined";
const appModule = hasDom ? await import("./App") : null;
const App = appModule?.default as typeof import("./App")["default"];
const originalFetch = globalThis.fetch;
const originalEventSource = globalThis.EventSource;

const memory = new Map<string, string>();
const memoryBackend: StorageBackend = {
  getItem: (key) => memory.get(key) ?? null,
  setItem: (key, value) => void memory.set(key, value),
  removeItem: (key) => void memory.delete(key),
};

const filePatch = (path: string) => [`diff --git a/${path} b/${path}`, "index 0000001..0000002 100644", `--- a/${path}`, `+++ b/${path}`, "@@ -1 +1 @@", "-a", "+b"];
const PATCH = [...filePatch("src/routes/users.ts"), ...filePatch("src/routes/orders.ts"), ...filePatch("README.md"), ""].join("\n");

const PR_METADATA = {
  platform: "github", host: "github.com", owner: "acme", repo: "fern-api", number: 12, title: "Order routes",
  author: "someone-else", baseBranch: "main", headBranch: "feature/orders",
  baseSha: "1111111111111111111111111111111111111111", headSha: "2222222222222222222222222222222222222222",
  url: "https://github.com/acme/fern-api/pull/12",
};

class StubEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSED = 2;
  readyState = 1;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onopen: ((event: Event) => void) | null = null;
  constructor(readonly url: string) {}
  addEventListener(): void {}
  removeEventListener(): void {}
  close(): void {}
}

let progress: Array<{ path: string; viewed: boolean }> = [];
let prViewed: Array<{ filePaths: string[]; viewed: boolean }> = [];
// Without server-side review progress the viewed state (and auto-view suppression) rides in the draft.
let progressAvailable = true;
let initialViewed: string[] = [];
let drafts: Array<{ viewedFiles?: string[]; autoViewSuppressed?: string[] }> = [];

function makeFetch(): typeof fetch {
  // SAFETY: the app only ever calls fetch(input, init).
  const impl = async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl = input instanceof Request ? input.url : String(input);
    if (rawUrl.startsWith("https://")) return new Response(null, { status: 404 });
    const url = new URL(rawUrl, "http://localhost");
    const method = init?.method ?? "GET";
    const body = () => JSON.parse(String(init?.body));
    if (url.pathname === "/api/diff") {
      return Response.json({ rawPatch: PATCH, gitRef: "HEAD", snapshotId: "snap-1", origin: "claude-code", diffType: "uncommitted", hideWhitespace: false, prMetadata: PR_METADATA, viewedFiles: initialViewed, serverConfig: {} });
    }
    if (url.pathname === "/api/diff/fresh") return Response.json({ fresh: true });
    if (url.pathname === "/api/review-progress") {
      if (method === "POST") {
        for (const change of body().changes) progress.push({ path: change.path, viewed: change.viewed });
        return Response.json({ ok: true });
      }
      if (!progressAvailable) return Response.json({ available: false });
      return Response.json({ available: true, key: "scope-1", fingerprints: { "src/routes/users.ts": "fu", "src/routes/orders.ts": "fo", "README.md": "fr" }, viewedFiles: [], suppressedFiles: [] });
    }
    if (url.pathname === "/api/pr-viewed" && method === "POST") {
      prViewed.push(body());
      return Response.json({ ok: true });
    }
    if (url.pathname === "/api/agents/capabilities" || url.pathname === "/api/ai/capabilities") return Response.json({ available: false, providers: [] });
    if (url.pathname === "/api/guides") return Response.json([]);
    if (url.pathname === "/api/draft" && method === "POST") {
      drafts.push(body());
      return Response.json({ ok: true });
    }
    if (url.pathname === "/api/draft") return Response.json({ error: "Not found" }, { status: 404 });
    return Response.json({});
  };
  return impl as unknown as typeof fetch;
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

async function waitFor(check: () => boolean, label: string): Promise<void> {
  for (let attempt = 0; attempt < 150; attempt += 1) {
    if (check()) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  throw new Error(`timed out waiting for ${label}; rows: ${rowEls().map((r) => r.dataset.itemPath).join(", ")}; tree: ${!!shadow()}`);
}

const shadow = () => document.querySelector<HTMLElement>("[data-changes-tree]")?.shadowRoot ?? null;
const rowEls = () => [...(shadow()?.querySelectorAll<HTMLElement>('[data-type="item"]') ?? [])];
// The app groups by kind by default: the two route files sit under the Code heading.
const folderRow = () => rowEls().find((r) => r.dataset.itemPath === "Code/")!;
const menuItems = () => [...document.querySelectorAll<HTMLElement>('.review-tree-menu [role="menuitem"]')];

async function chooseOnFolder(label: string): Promise<void> {
  await act(async () => folderRow().dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, composed: true, cancelable: true, button: 2, clientX: 10, clientY: 10 })));
  await waitFor(() => menuItems().length > 0, "the folder menu");
  const item = menuItems().find((i) => i.textContent === label);
  if (!item) throw new Error(`no "${label}" in ${menuItems().map((i) => i.textContent).join(", ")}`);
  await act(async () => item.click());
  await settle(5);
}

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  if (hasDom) document.body.replaceChildren();
  globalThis.fetch = originalFetch;
  globalThis.EventSource = originalEventSource;
  memory.clear();
  progress = [];
  prViewed = [];
  drafts = [];
  progressAvailable = true;
  initialViewed = [];
  resetStorageBackend();
});

async function mountApp(): Promise<void> {
  for (const key of ["plannotator-plan-look-choice-resolved", "plannotator-announce-inbox-seen", "plannotator-announce-ask-session-seen", "plannotator-announce-agent-tool-seen", "plannotator-review-dest-spotlight-seen", "plannotator-token-hover-announcement-seen"]) memory.set(key, "1");
  setStorageBackend(memoryBackend);
  configStore.loadFromBackend();
  globalThis.fetch = makeFetch();
  // SAFETY: the App only uses EventSource's constructor, handlers, and close.
  globalThis.EventSource = StubEventSource as unknown as typeof EventSource;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root?.render(<App />));
  await waitFor(() => !!folderRow(), "the Code heading row");
  await settle(10);
}

afterAll(() => {
  resetStorageBackend();
});

describe.if(hasDom)("Code review: a folder's right-click marks its files viewed", () => {
  test("marking and unmarking a folder saves each file's Viewed state and syncs GitHub's", async () => {
    await mountApp();
    await chooseOnFolder("Mark 2 files viewed");
    const muted = () => rowEls().filter((r) => r.dataset.itemMuted === "true").map((r) => r.dataset.itemPath?.split("/").pop()).sort();
    await waitFor(() => muted().length === 2, "the folder's files dimmed");
    expect(muted()).toEqual(["orders.ts", "users.ts"]);
    expect(progress.sort((a, b) => a.path.localeCompare(b.path))).toEqual([
      { path: "src/routes/orders.ts", viewed: true },
      { path: "src/routes/users.ts", viewed: true },
    ]);
    expect(prViewed).toHaveLength(1);
    expect(prViewed[0].viewed).toBe(true);
    expect([...prViewed[0].filePaths].sort()).toEqual(["src/routes/orders.ts", "src/routes/users.ts"]);

    progress = [];
    await chooseOnFolder("Mark 2 files not viewed");
    await waitFor(() => muted().length === 0, "the folder's files undimmed");
    expect(progress.every((write) => !write.viewed)).toBe(true);
    expect(progress).toHaveLength(2);
    expect(prViewed.at(-1)?.viewed).toBe(false);
  });

  test("auto-view suppression follows the per-file Viewed button's rule: unmarking suppresses each file, marking lifts it", async () => {
    progressAvailable = false;
    initialViewed = ["README.md"];
    await mountApp();
    const lastDraft = () => drafts.at(-1);
    const sorted = (list?: string[]) => [...(list ?? [])].sort();

    await chooseOnFolder("Mark 2 files viewed");
    await waitFor(() => lastDraft()?.viewedFiles?.length === 3, "a draft with the folder's files viewed");
    expect(lastDraft()?.autoViewSuppressed).toBeUndefined();

    await chooseOnFolder("Mark 2 files not viewed");
    await waitFor(() => lastDraft()?.viewedFiles?.length === 1, "a draft with the folder's files unmarked");
    expect(sorted(lastDraft()?.autoViewSuppressed)).toEqual(["src/routes/orders.ts", "src/routes/users.ts"]);

    await chooseOnFolder("Mark 2 files viewed");
    await waitFor(() => lastDraft()?.viewedFiles?.length === 3, "a draft with the folder's files marked again");
    expect(lastDraft()?.autoViewSuppressed).toBeUndefined();
  });
});
