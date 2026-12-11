/**
 * The share portal loads the Markdown editor on the first Edit (its build
 * points the page's editor import at ./lazyParts). The page swaps the document for the editor's
 * text at once, and the editor replaces that text when its chunk arrives. A
 * real browser clamps the scroll to the top at that second swap, so the page
 * must write the offset back once the editor is there, or the first Edit
 * jumps to the top (#1479 on first use).
 *
 * Runs the real App with the portal's editor part; the editor's chunk is held
 * back until the test lets it arrive.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */

import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  resetStorageBackend,
  setStorageBackend,
  type StorageBackend,
} from "@plannotator/ui/utils/storage";

const hasDom = typeof document !== "undefined";

let letEditorArrive!: () => void;
const editorArrives = new Promise<void>((resolve) => { letEditorArrive = resolve; });

if (hasDom) {
  // The share portal's configuration of the editor (apps/portal/vite.config.ts
  // points App's import of it at ./lazyParts), with its chunk held back.
  const real = await import("@plannotator/ui/components/MarkdownEditor");
  const RealEditor = real.MarkdownEditor;
  const { lazyMarkdownEditor } = await import("./lazyParts");
  mock.module("@plannotator/ui/components/MarkdownEditor", () => ({
    ...real,
    MarkdownEditor: lazyMarkdownEditor(async () => {
      await editorArrives;
      return { MarkdownEditor: RealEditor };
    }),
  }));
}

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

class SilentEventSource {
  readonly readyState = 1;
  readonly url: string;
  onerror: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onopen: ((event: Event) => void) | null = null;
  constructor(url: string | URL) {
    this.url = String(url);
  }
  addEventListener(): void {}
  close(): void {}
  dispatchEvent(): boolean { return true; }
  removeEventListener(): void {}
}

const PLAN = {
  plan: "# Harbor rollout\n\nFirst body paragraph.\n\n## Ledger cutover\n\nSecond body paragraph.\n",
  origin: "claude-code",
  mode: "annotate",
  filePath: "/tmp/harbor.md",
  sharingEnabled: false,
  serverConfig: {},
};

function fetchForPlan(plan: Record<string, unknown>): typeof fetch {
  return async (input) => {
    const rawUrl = input instanceof Request ? input.url : String(input);
    if (rawUrl.startsWith("https://api.github.com/")) return new Response(null, { status: 404 });
    const url = new URL(rawUrl, "http://localhost");
    if (url.pathname === "/api/plan") return Response.json(plan);
    if (url.pathname === "/api/archive/plans") return Response.json({ plans: [] });
    if (url.pathname === "/api/ai/capabilities") return Response.json({ available: false, providers: [] });
    if (url.pathname === "/api/draft") return Response.json({ error: "Not found" }, { status: 404 });
    return Response.json({});
  };
}

let root: Root | null = null;
let host: HTMLElement | null = null;

/** Let timers, chunk promises and animation frames run. */
async function settle(ms = 20): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

async function mount(): Promise<void> {
  setStorageBackend(memoryBackend);
  for (const key of [
    "plannotator-look-feel-announcement-seen",
    "plannotator-vim-mode-announcement-seen",
  ]) memory.set(key, "2");
  for (const key of [
    "plannotator-announce-tui-herdr-seen",
    "plannotator-announce-inbox-seen",
    "plannotator-plan-ai-announcement-seen",
  ]) memory.set(key, "1");
  globalThis.fetch = fetchForPlan(PLAN);
  // SAFETY: the App only uses EventSource's constructor, handlers, and close.
  globalThis.EventSource = SilentEventSource as unknown as typeof EventSource;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root?.render(<App />); });
  for (let attempt = 0; attempt < 10; attempt += 1) await settle(0);
}

function pressModE(target: EventTarget): void {
  target.dispatchEvent(new KeyboardEvent("keydown", { key: "e", metaKey: true, bubbles: true, cancelable: true }));
}

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  globalThis.fetch = originalFetch;
  globalThis.EventSource = originalEventSource;
  if (hasDom) document.body.replaceChildren();
  memory.clear();
  resetStorageBackend();
});

afterAll(() => {
  mock.restore();
  resetStorageBackend();
});

describe.if(hasDom)("the first Edit in the share portal", () => {
  test("keeps the scroll offset when the editor arrives after the swap", async () => {
    await mount();
    const viewport = document.querySelector<HTMLElement>('main[data-print-region="document"]');
    if (!viewport) throw new Error("Document viewport did not render");

    // happy-dom has no layout: record the offset the page writes instead.
    let current = 0;
    Object.defineProperty(viewport, "scrollTop", {
      configurable: true,
      get: () => current,
      set: (next: number) => { current = next; },
    });
    viewport.scrollTop = 480;

    await act(async () => { pressModE(document.body); });
    // Frames pass while the editor's chunk is on its way; its text stands in.
    for (let i = 0; i < 5; i += 1) await settle();
    expect(document.querySelector(".cm-editor")).toBeNull();
    expect(viewport.textContent).toContain("Second body paragraph.");

    // The editor replacing its text clamps a real browser's scroll to the top.
    current = 0;
    await act(async () => { letEditorArrive(); });
    for (let i = 0; i < 30 && !document.querySelector(".cm-editor"); i += 1) await settle();
    expect(document.querySelector(".cm-editor")).not.toBeNull();
    for (let i = 0; i < 5; i += 1) await settle();

    expect(current).toBe(480);
  });
});
