/**
 * An outside tool's context notes in code review (DOM_TESTS=1, issue #2588):
 * annotations posted to /api/external-annotations with `role: "context"`.
 *
 * Regressions guarded: live notes remain visible across refreshes and diff
 * switches. Saved notes recover automatically, without stale anchors, missing
 * files, or duplicate live notes. Recovered notes with valid anchors survive
 * refreshes without a local draft target. Context stays separate from the
 * reviewer's draft comments, panel badge, sidebar list, and submitted feedback,
 * and the reviewer's own comment still appears in each of those places.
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
import type { CodeAnnotation } from "@plannotator/ui/types";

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

const SHIFTED_PATCH = PATCH.replace("@@ -1 +1 @@\n-a\n+b", "@@ -1,2 +1,2 @@\n-old prefix\n-a\n+new prefix\n+b");
const LINE_NOTE = "Retries moved here so the caller stops double counting.";
const FILE_NOTE = "Split out of the old reader in the design notes.";
const MINE = "Cap the retries at three.";

const CONTEXT_NOTES: CodeAnnotation[] = [
  { id: "note-line", type: "comment", scope: "line", filePath: "src/parse.ts", lineStart: 1, lineEnd: 1, side: "new", text: LINE_NOTE, createdAt: 1, source: "why", role: "context" },
  { id: "note-file", type: "comment", scope: "file", filePath: "src/parse.ts", lineStart: 0, lineEnd: 0, side: "new", text: FILE_NOTE, createdAt: 2, source: "why", role: "context" },
];

let patchOnScreen = PATCH;
let snapshotOnScreen = "snap-1";
let diffIsFresh = true;
let useLocalDraftTargets = false;

function diffPayload(diffType = "uncommitted") {
  return {
    rawPatch: patchOnScreen,
    gitRef: "HEAD",
    snapshotId: snapshotOnScreen,
    origin: "claude-code",
    diffType,
    localDraftTarget: useLocalDraftTargets ? `local-${diffType}` : undefined,
    hideWhitespace: false,
    gitContext: {
      vcsType: "git",
      defaultBranch: "main",
      currentBranch: "feature/parser",
      diffOptions: [{ id: "uncommitted", label: "Uncommitted" }, { id: "staged", label: "Staged changes" }],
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

interface DraftOnDisk {
  codeAnnotations: CodeAnnotation[];
  contextNotes?: CodeAnnotation[];
  patchChanged?: boolean;
  ts: number;
}

let draftOnDisk: DraftOnDisk | null = null;
let waitForDraft: Promise<void> | undefined;
const targetDrafts = new Map<string, DraftOnDisk>();
let feedbackPosts: Array<{ feedback?: string; annotations?: Array<{ id?: string; text?: string }> }> = [];

function makeFetch(): typeof fetch {
  // SAFETY: the app only ever calls fetch(input, init).
  const impl = async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl = input instanceof Request ? input.url : String(input);
    if (rawUrl.startsWith("https://")) return new Response(null, { status: 404 });
    const url = new URL(rawUrl, "http://localhost");
    if (url.pathname === "/api/diff") return Response.json(diffPayload());
    if (url.pathname === "/api/diff/fresh") return Response.json({ fresh: diffIsFresh });
    if (url.pathname === "/api/diff/switch") {
      const { diffType } = JSON.parse(String(init?.body));
      return Response.json({ ...diffPayload(diffType), draftState: { found: false, draftGeneration: null } });
    }
    if (url.pathname === "/api/ai/capabilities") return Response.json({ available: false, providers: [] });
    if (url.pathname === "/api/draft") {
      const target = url.searchParams.get("target");
      if (init?.method === "POST") {
        const draft: DraftOnDisk = JSON.parse(String(init.body));
        if (target) targetDrafts.set(target, draft);
        else draftOnDisk = draft;
        return Response.json({ ok: true });
      }
      if (init?.method === "DELETE") {
        if (target) targetDrafts.delete(target);
        else draftOnDisk = null;
        return Response.json({ ok: true });
      }
      await waitForDraft;
      const draft = target ? targetDrafts.get(target) : draftOnDisk;
      return draft ? Response.json(draft) : new Response(null, { status: 204 });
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

async function restore(): Promise<void> {
  const restoreButton = () => [...document.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent === "Restore");
  await waitFor(() => !!restoreButton(), 20);
  expect(restoreButton()).toBeDefined();
  await act(async () => restoreButton()!.click());
  await settle();
}

async function refreshDiff(patch: string): Promise<void> {
  diffIsFresh = false;
  const refresh = () => document.querySelector<HTMLButtonElement>("[data-review-status='stale-diff'] button");
  await waitFor(() => !!refresh(), 140);
  expect(refresh()).not.toBeNull();
  patchOnScreen = patch;
  snapshotOnScreen = "snap-2";
  diffIsFresh = true;
  await act(async () => refresh()!.click());
  await waitFor(() => !refresh());
  expect(refresh()).toBeNull();
}

afterEach(async () => {
  toast.dismiss();
  await unmount();
  globalThis.fetch = originalFetch;
  globalThis.EventSource = originalEventSource;
  memory.clear();
  draftOnDisk = null;
  waitForDraft = undefined;
  targetDrafts.clear();
  patchOnScreen = PATCH;
  snapshotOnScreen = "snap-1";
  diffIsFresh = true;
  useLocalDraftTargets = false;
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
  test("restore beside the diff and stay out of the reviewer's comments and feedback", async () => {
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

    await waitFor(() => draftOnDisk?.codeAnnotations.some(note => note.text === MINE) === true);
    expect(draftOnDisk?.codeAnnotations.map(note => note.text)).toEqual([MINE]);
    expect(draftOnDisk?.contextNotes?.map(note => note.text)).toEqual([LINE_NOTE, FILE_NOTE]);

    await unmount();
    streams.length = 0;
    await mount();
    await waitFor(() => !!document.body.textContent?.includes(LINE_NOTE) && !!document.body.textContent?.includes(FILE_NOTE), 20);
    expect(document.body.textContent).toContain(LINE_NOTE);
    expect(document.body.textContent).toContain(FILE_NOTE);
    expect(badge()).toBeNull();
    await restore();
    expect(badge()?.textContent).toBe("1");

    await act(async () => primaryButton()!.click());
    await waitFor(() => feedbackPosts.length > 0);
    expect(feedbackPosts).toHaveLength(1);
    const sent = feedbackPosts[0]!;
    expect(sent.feedback).toContain(MINE);
    expect(sent.feedback).not.toContain(LINE_NOTE);
    expect(sent.feedback).not.toContain(FILE_NOTE);
    expect(sent.annotations?.map((a) => a.text)).toEqual([MINE]);
  }, 20_000);

  test("restores context alone without duplicating a live copy or reviving it after removal", async () => {
    seedEarlierChainSeen();
    draftOnDisk = { codeAnnotations: [], contextNotes: [CONTEXT_NOTES[1]], ts: Date.now() };
    await mount();
    await waitFor(() => !!document.body.textContent?.includes(FILE_NOTE), 20);
    expect(document.body.textContent).not.toContain("Draft Recovered");
    expect(badge()).toBeNull();
    expect(document.body.textContent).toContain(FILE_NOTE);

    const liveNote = { ...CONTEXT_NOTES[1], id: "live-file-note" };
    await streamEvent({ type: "snapshot", annotations: [liveNote] });
    expect(document.body.textContent?.split(FILE_NOTE)).toHaveLength(2);
    await streamEvent({ type: "remove", ids: [liveNote.id] });
    expect(document.body.textContent).not.toContain(FILE_NOTE);
    await waitFor(() => draftOnDisk?.contextNotes?.length === 0);
    expect(draftOnDisk?.contextNotes).toEqual([]);
  }, 20_000);

  test("skips a saved note when its live copy arrives before the draft loads", async () => {
    seedEarlierChainSeen();
    const { promise, resolve } = Promise.withResolvers<void>();
    waitForDraft = promise;
    const savedNote = CONTEXT_NOTES[1];
    draftOnDisk = { codeAnnotations: [], contextNotes: [savedNote], ts: Date.now() };
    await mount();
    const liveNote = { ...savedNote, id: "live-file-note" };
    await streamEvent({ type: "snapshot", annotations: [liveNote] });
    await act(async () => resolve());
    await waitFor(() => draftOnDisk?.contextNotes?.[0]?.id === liveNote.id);
    expect(draftOnDisk?.contextNotes?.map(note => note.id)).toEqual([liveNote.id]);
    expect(document.body.textContent?.split(FILE_NOTE)).toHaveLength(2);
  }, 20_000);

  test("drops saved context for a changed line anchor or a missing file", async () => {
    seedEarlierChainSeen();
    await mount();
    await streamEvent({ type: "snapshot", annotations: CONTEXT_NOTES });
    await waitFor(() => draftOnDisk?.contextNotes?.length === 2);
    expect(draftOnDisk?.contextNotes?.[0]).toMatchObject({ anchorText: "b", anchorSnapshot: "snap-1" });
    await unmount();

    draftOnDisk = {
      ...draftOnDisk!,
      contextNotes: [...draftOnDisk!.contextNotes!, { ...CONTEXT_NOTES[1], id: "missing-file", filePath: "src/absent.ts" }],
      patchChanged: true,
    };
    patchOnScreen = PATCH.replace("+b", "+different");
    snapshotOnScreen = "snap-2";
    streams.length = 0;
    await mount();
    await waitFor(() => !!document.body.textContent?.includes(FILE_NOTE), 20);
    expect(document.body.textContent).toContain(FILE_NOTE);
    expect(document.body.textContent).not.toContain(LINE_NOTE);
    await waitFor(() => draftOnDisk?.contextNotes?.length === 1);
    expect(draftOnDisk?.contextNotes?.map(note => note.id)).toEqual([CONTEXT_NOTES[1].id]);
  }, 20_000);

  test("clears a context-only draft when none of its line anchors can be restored", async () => {
    seedEarlierChainSeen();
    draftOnDisk = {
      codeAnnotations: [], contextNotes: [CONTEXT_NOTES[0]], patchChanged: true, ts: Date.now(),
    };
    await mount();
    await waitFor(() => draftOnDisk?.contextNotes?.length === 0);
    expect(draftOnDisk?.contextNotes).toEqual([]);
    expect(document.body.textContent).not.toContain(LINE_NOTE);
  }, 20_000);

  test("keeps recovered context with an unchanged anchor after refreshing without a local draft target", async () => {
    seedEarlierChainSeen();
    patchOnScreen = PATCH + "@@ -10 +10 @@\n-c\n+d\n";
    const unchangedNote = {
      ...CONTEXT_NOTES[0], id: "unchanged-line", lineStart: 10, lineEnd: 10, text: "The fallback is shared with the reader.",
    };
    await mount();
    await streamEvent({ type: "snapshot", annotations: [CONTEXT_NOTES[0], unchangedNote] });
    await waitFor(() => draftOnDisk?.contextNotes?.length === 2);
    expect(draftOnDisk?.contextNotes?.map(note => note.anchorText)).toEqual(["b", "d"]);

    await unmount();
    streams.length = 0;
    await mount();
    await waitFor(() => !!document.body.textContent?.includes(unchangedNote.text), 20);
    expect(document.body.textContent).toContain(LINE_NOTE);
    expect(document.body.textContent).toContain(unchangedNote.text);

    await refreshDiff(patchOnScreen.replace("+b", "+different"));
    expect(document.body.textContent).not.toContain(LINE_NOTE);
    expect(document.body.textContent).toContain(unchangedNote.text);
    await waitFor(() => draftOnDisk?.contextNotes?.[0]?.anchorSnapshot === "snap-2");
    expect(draftOnDisk?.contextNotes?.map(note => [note.id, note.anchorSnapshot])).toEqual([[unchangedNote.id, "snap-2"]]);
  }, 20_000);

  test("keeps a live line note visible after refreshing a shifted diff", async () => {
    seedEarlierChainSeen();
    useLocalDraftTargets = true;
    await mount();
    await streamEvent({ type: "snapshot", annotations: [CONTEXT_NOTES[0]] });
    await waitFor(() => !!document.body.textContent?.includes(LINE_NOTE), 20);
    expect(document.body.textContent).toContain(LINE_NOTE);
    const savedNote = () => targetDrafts.get("local-uncommitted")?.contextNotes?.[0];
    await waitFor(() => savedNote()?.anchorSnapshot === "snap-1");
    expect(savedNote()).toMatchObject({ anchorText: "b", anchorSnapshot: "snap-1" });

    await refreshDiff(SHIFTED_PATCH);
    expect(document.body.textContent).toContain(LINE_NOTE);
  }, 20_000);

  test("keeps a live line note visible after switching diff types without copying it to the new draft", async () => {
    seedEarlierChainSeen();
    useLocalDraftTargets = true;
    await mount();
    await streamEvent({ type: "snapshot", annotations: [CONTEXT_NOTES[0]] });
    await waitFor(() => !!document.body.textContent?.includes(LINE_NOTE), 20);
    expect(document.body.textContent).toContain(LINE_NOTE);

    const picker = document.querySelector<HTMLButtonElement>("button[aria-label='Changes shown: Uncommitted']");
    expect(picker).not.toBeNull();
    await act(async () => picker!.click());
    const stagedOption = () => [...document.querySelectorAll<HTMLElement>("[role='menuitem']")]
      .find(item => item.textContent?.trim() === "Staged changes");
    await waitFor(() => !!stagedOption(), 20);
    expect(stagedOption()).toBeDefined();
    snapshotOnScreen = "snap-2";
    await act(async () => stagedOption()!.click());
    const stagedPicker = () => document.querySelector("button[aria-label='Changes shown: Staged changes']");
    await waitFor(() => !!stagedPicker());
    expect(stagedPicker()).not.toBeNull();
    expect(document.body.textContent).toContain(LINE_NOTE);
    expect(targetDrafts.get("local-uncommitted")?.contextNotes?.map(note => note.id)).toEqual([CONTEXT_NOTES[0].id]);

    await addGeneralComment(MINE);
    await waitFor(() => !!targetDrafts.get("local-staged"));
    expect(targetDrafts.get("local-staged")?.codeAnnotations.map(note => note.text)).toEqual([MINE]);
    expect(targetDrafts.get("local-staged")?.contextNotes).toBeUndefined();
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
    await restore();
    expect(badge()?.textContent).toBe("1");

    // Same source, type, file, lines and side as the restored comment, but a context note.
    await streamEvent({ type: "snapshot", annotations: [CONTEXT_NOTES[0]] });
    expect(badge()?.textContent).toBe("1");
    await act(async () => panelToggle()!.click());
    await settle();
    expect(sidebar()?.textContent ?? "").toContain(TOOL_COMMENT);
  }, 20_000);
});
