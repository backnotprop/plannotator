/**
 * An outside tool's context notes in code review (DOM_TESTS=1, issue #2588):
 * annotations posted to /api/external-annotations with `role: "context"`.
 *
 * Regressions guarded: the notes counted as the reviewer's comments (the
 * review panel's badge), saved in the reviewer's draft, sent back to the agent
 * with the reviewer's feedback, or listed as the reviewer's comments; and the
 * reviewer's own comment, written beside them, left out of any of those.
 */
import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { toast } from "sonner";
import {
  resetStorageBackend,
  setStorageBackend,
  type StorageBackend,
} from "@plannotator/ui/utils/storage";
import { configStore } from "@plannotator/ui/config";

// Vite-only virtual module (`?worker&inline`): stubbed like App.panelView.test.tsx.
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

const PATCH = [
  "diff --git a/src/parse.ts b/src/parse.ts",
  "index 0000001..0000002 100644",
  "--- a/src/parse.ts",
  "+++ b/src/parse.ts",
  "@@ -1 +1 @@",
  "-a",
  "+b",
  "",
].join("\n");

const LINE_NOTE = "Retries moved here so the caller stops double counting.";
const FILE_NOTE = "Split out of the old reader in the design notes.";
const MINE = "Cap the retries at three.";

const CONTEXT_NOTES = [
  { id: "note-line", type: "comment", scope: "line", filePath: "src/parse.ts", lineStart: 1, lineEnd: 1, side: "new", text: LINE_NOTE, createdAt: 1, source: "why", role: "context" },
  { id: "note-file", type: "comment", scope: "file", filePath: "src/parse.ts", lineStart: 0, lineEnd: 0, side: "new", text: FILE_NOTE, createdAt: 2, source: "why", role: "context" },
];

function diffPayload() {
  return {
    rawPatch: PATCH,
    gitRef: "HEAD",
    snapshotId: "snap-1",
    origin: "claude-code",
    diffType: "uncommitted",
    hideWhitespace: false,
    gitContext: {
      vcsType: "git",
      defaultBranch: "main",
      currentBranch: "feature/parser",
      diffOptions: [{ id: "uncommitted", label: "Uncommitted" }],
    },
    serverConfig: {},
  };
}

const streams: StubEventSource[] = [];

class StubEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSED = 2;
  readyState = 1;
  readonly url: string;
  constructor(url: string | URL) {
    this.url = String(url);
    streams.push(this);
  }
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onopen: ((event: Event) => void) | null = null;
  addEventListener(): void {}
  removeEventListener(): void {}
  close(): void {}
}

let draftPosts: string[] = [];
let draftOnDisk: unknown = null;
let feedbackPosts: Array<{ feedback?: string; annotations?: Array<{ id?: string; text?: string }> }> = [];

function makeFetch(): typeof fetch {
  // SAFETY: the app only ever calls fetch(input, init).
  const impl = async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl = input instanceof Request ? input.url : String(input);
    if (rawUrl.startsWith("https://")) return new Response(null, { status: 404 });
    const url = new URL(rawUrl, "http://localhost");
    if (url.pathname === "/api/diff") return Response.json(diffPayload());
    if (url.pathname === "/api/diff/fresh") return Response.json({ fresh: true });
    if (url.pathname === "/api/ai/capabilities") return Response.json({ available: false, providers: [] });
    if (url.pathname === "/api/draft" && init?.method === "POST") {
      draftPosts.push(String(init.body));
      return Response.json({ ok: true });
    }
    if (url.pathname === "/api/draft") {
      return draftOnDisk ? Response.json(draftOnDisk) : Response.json({ error: "Not found" }, { status: 404 });
    }
    if (url.pathname === "/api/feedback" && init?.method === "POST") {
      feedbackPosts.push(JSON.parse(String(init.body)));
      return Response.json({ ok: true });
    }
    return Response.json({});
  };
  return impl as unknown as typeof fetch;
}

let root: Root | null = null;
let host: HTMLElement | null = null;

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function waitFor(check: () => boolean, attempts = 60): Promise<void> {
  for (let attempt = 0; attempt < attempts && !check(); attempt += 1) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
  }
}

/** Retire every earlier one-time announcement. */
function seedEarlierChainSeen(): void {
  memory.set("plannotator-plan-look-choice-resolved", "true");
  memory.set("plannotator-announce-tui-herdr-seen", "1");
  memory.set("plannotator-announce-inbox-seen", "1");
  memory.set("plannotator-announce-ask-session-seen", "1");
  memory.set("plannotator-guide-intro-seen", "2");
  memory.set("plannotator-guide-hint-acked", "true");
  memory.set("plannotator-edit-mode-announcement-seen", "3");
  memory.set("plannotator-token-hover-announcement-seen", "1");
  memory.set("plannotator-review-dest-spotlight-seen", "1");
}

async function mount(): Promise<void> {
  setStorageBackend(memoryBackend);
  configStore.loadFromBackend();
  globalThis.fetch = makeFetch();
  // SAFETY: the App only uses EventSource's constructor, handlers, and close.
  globalThis.EventSource = StubEventSource as unknown as typeof EventSource;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root?.render(<App />);
  });
  for (let attempt = 0; attempt < 40 && !document.body.textContent?.includes("parse.ts"); attempt += 1) {
    await settle();
  }
  for (let attempt = 0; attempt < 10; attempt += 1) await settle();
}

async function unmount(): Promise<void> {
  if (root) await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  if (hasDom) document.body.replaceChildren();
}

const annotationStreams = () => streams.filter((stream) => stream.url.includes("/api/external-annotations/stream"));

async function streamEvent(event: Record<string, unknown>): Promise<void> {
  await act(async () => {
    for (const stream of annotationStreams()) stream.onmessage?.({ data: JSON.stringify(event) } as MessageEvent);
  });
  for (let attempt = 0; attempt < 5; attempt += 1) await settle();
}

async function addGeneralComment(text: string): Promise<void> {
  await act(async () => {
    document.querySelector<HTMLButtonElement>("button[data-review-panel-toggle]")!.click();
  });
  await settle();
  await act(async () => document.querySelector<HTMLButtonElement>("[data-add-general-comment]")!.click());
  await settle();
  const input = document.querySelector<HTMLTextAreaElement>("[data-review-general-composer] [data-decision-note-input]")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => document.querySelector<HTMLButtonElement>("[data-general-comment-add]")!.click());
  await settle();
}

afterEach(async () => {
  toast.dismiss();
  await unmount();
  globalThis.fetch = originalFetch;
  globalThis.EventSource = originalEventSource;
  memory.clear();
  draftPosts = [];
  draftOnDisk = null;
  feedbackPosts = [];
  streams.length = 0;
  resetStorageBackend();
});

afterAll(() => {
  resetStorageBackend();
});

const panelToggle = () => document.querySelector<HTMLButtonElement>("button[data-review-panel-toggle]");
const badge = () => panelToggle()?.querySelector<HTMLElement>("[data-review-panel-count]") ?? null;
const primaryButton = () => document.querySelector<HTMLButtonElement>("[data-decision-primary]");
// The review sidebar (ReviewSidebar's root), found by the general-comment button it holds.
const sidebar = () => document.querySelector<HTMLElement>("[data-add-general-comment]")?.closest<HTMLElement>("aside") ?? null;

describe.if(hasDom)("an outside tool's context notes in code review", () => {
  test("are not counted, listed, saved or sent as the reviewer's comments; the reviewer's own comment is", async () => {
    seedEarlierChainSeen();
    await mount();
    expect(annotationStreams().length).toBeGreaterThan(0);
    await streamEvent({ type: "snapshot", annotations: CONTEXT_NOTES });
    // Two notes and no comment of the reviewer's: nothing to count.
    expect(badge()).toBeNull();
    // Still drawn on the diff for the reviewer to read.
    await waitFor(() => !!document.body.textContent?.includes(LINE_NOTE) && !!document.body.textContent?.includes(FILE_NOTE), 20);
    expect(document.body.textContent).toContain(LINE_NOTE);
    expect(document.body.textContent).toContain(FILE_NOTE);

    await addGeneralComment(MINE);
    expect(badge()?.textContent).toBe("1");
    expect(panelToggle()!.getAttribute("aria-label")).toContain(": 1 comment");
    const listed = sidebar()?.textContent ?? "";
    expect(listed).toContain(MINE);
    expect(listed).not.toContain(LINE_NOTE);
    expect(listed).not.toContain(FILE_NOTE);

    await waitFor(() => draftPosts.some((body) => body.includes(MINE)));
    expect(draftPosts.some((body) => body.includes(MINE))).toBe(true);
    expect(draftPosts.some((body) => body.includes(LINE_NOTE) || body.includes(FILE_NOTE))).toBe(false);

    await act(async () => primaryButton()!.click());
    await waitFor(() => feedbackPosts.length > 0);
    expect(feedbackPosts).toHaveLength(1);
    const sent = feedbackPosts[0]!;
    expect(sent.feedback).toContain(MINE);
    expect(sent.feedback).not.toContain(LINE_NOTE);
    expect(sent.feedback).not.toContain(FILE_NOTE);
    expect(sent.annotations?.map((a) => a.text)).toEqual([MINE]);
  }, 20_000);

  test("a context note does not hide the same tool's comment restored from the draft on the same lines", async () => {
    seedEarlierChainSeen();
    const TOOL_COMMENT = "This loop never ends when the input is empty.";
    draftOnDisk = {
      codeAnnotations: [
        { id: "tool-comment", type: "comment", scope: "line", filePath: "src/parse.ts", lineStart: 1, lineEnd: 1, side: "new", text: TOOL_COMMENT, createdAt: 3, source: "why" },
      ],
      ts: Date.now(),
    };
    await mount();
    await waitFor(() => [...document.querySelectorAll("button")].some((b) => b.textContent === "Restore"), 20);
    const restore = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Restore");
    expect(restore).toBeDefined();
    await act(async () => restore!.click());
    await settle();
    expect(badge()?.textContent).toBe("1");

    // Same source, type, file, lines and side as the restored comment, but a context note.
    await streamEvent({ type: "snapshot", annotations: [CONTEXT_NOTES[0]] });
    expect(badge()?.textContent).toBe("1");
    await act(async () => panelToggle()!.click());
    await settle();
    expect(sidebar()?.textContent ?? "").toContain(TOOL_COMMENT);
  }, 20_000);
});
