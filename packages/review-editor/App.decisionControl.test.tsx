/**
 * Review (agent-mode) decision-control wiring (DOM_TESTS=1) — spec §8D review
 * payloads + E16-review, through the real posted /api/feedback body.
 *
 * Regressions each test guards:
 *  - Empty-state `Approve` must post the bare approval body (`approved: true`,
 *    `feedback: ''`, `annotations: []`): the LGTM placeholder was removed with
 *    PR5's delivery (spec §6.4) — consumers now print approve-time feedback,
 *    so any filler here would be appended to every approval, and the empty
 *    body is what makes the archive's `lgtm` decision reachable.
 *  - `Send Feedback` must post the live annotations with `approved: false` —
 *    the state where the old header offered a data-destroying Approve.
 *  - `Request changes…` must deliver the note as a `scope:'general'`
 *    CodeAnnotation with the ''/0/0 sentinels riding the annotations array
 *    AND inside the exported `## Global comments` section, one render after the
 *    commit — a same-tick submit posts the pre-note payload and silently
 *    drops it (#1449 transport).
 *  - The discard confirm must post the bare approval (empty annotations), and
 *    nothing before the confirm.
 *  - Mod+Enter always equals the visible primary.
 *  - Approve-carrying menu items must be absent while the server does not
 *    advertise approval-note delivery — an OLD server's payload has no
 *    `approvalNotesSupported`, which must read as false (spec §2.2's "never
 *    render an item that silently drops content") — and under a capable
 *    server's advert `Approve with notes` must deliver the live annotations
 *    on the approval body.
 *  - Compact/touch must offer a visible positive decision row at zero and it
 *    must post (E16-review: touch has no Mod+Enter).
 */
import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { expectFocusOn } from "../../tests/helpers/focus";
import {
  resetStorageBackend,
  setStorageBackend,
  type StorageBackend,
} from "@plannotator/ui/utils/storage";

// Vite-only virtual module (`?worker&inline`) — bun cannot resolve it, so the
// pool hooks are stubbed exactly like AllFilesCodeView.lifecycle.test.tsx does.
mock.module("./workerPool", () => ({
  useIsWorkerPoolReadyOrDisabled: () => true,
  useWorkerPoolThemeSync: () => {},
}));

const hasDom = typeof document !== "undefined";

const appModule = hasDom ? await import("./App") : null;
const App = appModule?.default as typeof import("./App")["default"];
const originalFetch = globalThis.fetch;
const originalEventSource = globalThis.EventSource;
const originalMatchMedia = hasDom ? window.matchMedia : undefined;

const memory = new Map<string, string>();
const memoryBackend: StorageBackend = {
  getItem: (key) => memory.get(key) ?? null,
  setItem: (key, value) => void memory.set(key, value),
  removeItem: (key) => void memory.delete(key),
};

/** Suppress the one-time dialog chain (guide intro → look-and-feel → edit
 *  mode → token hover → terminal tools) so the header is interactable on
 *  first render. */
function seedFirstRunSeen(): void {
  memory.set("plannotator-plan-look-choice-resolved", "true");
  memory.set("plannotator-announce-tui-herdr-seen", "1");
  memory.set("plannotator-announce-inbox-seen", "1");
  memory.set("plannotator-guide-intro-seen", "2");
  memory.set("plannotator-guide-hint-acked", "true");
  memory.set("plannotator-edit-mode-announcement-seen", "3");
  memory.set("plannotator-review-dest-spotlight-seen", "1");
}

/** External annotations delivered as the stream's opening snapshot, so a test
 *  can seed the session with pre-existing findings without driving the diff
 *  annotation flow. Read by the EventSource double at construction time. */
let seededExternalAnnotations: unknown[] = [];

class StubEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;

  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSED = 2;
  readonly readyState = StubEventSource.OPEN;
  readonly url: string;
  readonly withCredentials = false;
  onerror: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onopen: ((event: Event) => void) | null = null;

  constructor(url: string | URL) {
    this.url = String(url);
    // Refused, so the app reads /api/pr-context instead.
    if (prContext && this.url.includes("/api/pr-context/stream")) {
      setTimeout(() => this.onerror?.(new Event("error")), 0);
    }
    if (this.url.includes("external-annotations")) {
      const payload = seededExternalAnnotations;
      if (payload.length > 0) {
        setTimeout(() => {
          this.onmessage?.({
            data: JSON.stringify({ type: "snapshot", annotations: payload }),
          } as MessageEvent);
        }, 0);
      }
    }
  }

  addEventListener(): void {}
  close(): void {}
  dispatchEvent(): boolean { return true; }
  removeEventListener(): void {}
}

interface SubmittedBody {
  endpoint: "feedback" | "exit" | "pr-action";
  /** /api/pr-action only: the review event the dialog posted (#1611). */
  action?: string;
  body?: string;
  approved?: boolean;
  feedback?: string;
  /** /api/feedback only: set by the platform path's status post, never by an agent-path decision. */
  platform?: unknown;
  annotations?: Array<{
    id?: string;
    type?: string;
    scope?: string;
    filePath?: string;
    lineStart?: number;
    lineEnd?: number;
    text?: string;
  }>;
  descriptionAnnotations?: Array<Record<string, unknown>>;
  commentAnnotations?: Array<Record<string, unknown>>;
}

let submissions: SubmittedBody[] = [];
/** How many upcoming /api/feedback POSTs answer 500. Each failed attempt is
 *  still recorded in `submissions` so its captured body can be asserted. */
let failFeedbackPosts = 0;
/** Upcoming /api/feedback POSTs that reject as a network error (a stopped
 *  server), recorded first. */
let feedbackNetworkFailures = 0;
/** When true, /api/diff carries `approvalNotesSupported: true` — the capable
 *  server. Default false mimics an OLD server whose payload has no such
 *  field at all, pinning that absent reads as not-capable. */
let advertiseApprovalNotes = false;
/** Extra fields merged into the /api/diff payload — a PR session is entered by
 *  shipping `prMetadata` (+ `platformUser`) exactly the way the server does. */
let prDiffExtras: Record<string, unknown> | null = null;
/** Set: /api/pr-action answers with this error, as the server does when the forge refuses. */
let prActionRefusal: string | null = null;
/** What /api/live/state answers: the running Inbox's review threads. Null: no Inbox. */
let liveState: Record<string, unknown> | null = null;
/** What /api/ai/capabilities answers; Ask AI is off unless a test says so. */
let aiCapabilities: Record<string, unknown> = { available: false, providers: [] };

/** What /api/draft and /api/pr-context answer; null: no draft, no context. */
let savedDraft: Record<string, unknown> | null = null;
let prContext: Record<string, unknown> | null = null;

/** GithubPRMetadata shape the diff payload carries in PR mode. */
const PR_METADATA = {
  platform: "github",
  host: "github.com",
  owner: "acme",
  repo: "widgets",
  number: 7,
  title: "Add widget parser",
  author: "leoreisdias",
  baseBranch: "main",
  headBranch: "feature/parser",
  baseSha: "aaa1111",
  headSha: "bbb2222",
  url: "https://github.com/acme/widgets/pull/7",
};

const MR_METADATA = {
  platform: "gitlab",
  host: "gitlab.com",
  projectPath: "acme/widgets",
  iid: 7,
  title: "Add widget parser",
  author: "leoreisdias",
  baseBranch: "main",
  headBranch: "feature/parser",
  baseSha: "aaa1111",
  headSha: "bbb2222",
  url: "https://gitlab.com/acme/widgets/-/merge_requests/7",
};

function seedPlatformSession(options?: { selfAuthored?: boolean; gitlab?: boolean }): void {
  const metadata = options?.gitlab ? MR_METADATA : PR_METADATA;
  prDiffExtras = {
    prMetadata: metadata,
    platformUser: options?.selfAuthored ? metadata.author : "reviewer",
  };
  // The submission's success path opens the PR in a new tab by default;
  // window.open is not a browser here, so keep the toggle off.
  memory.set("plannotator-platform-open-pr", "false");
}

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

const EXTERNAL_FINDING = {
  id: "ext-1",
  type: "comment",
  filePath: "src/parse.ts",
  lineStart: 1,
  lineEnd: 1,
  side: "new",
  text: "still drops null",
  createdAt: 1,
  source: "eslint",
};

function makeFetch(): typeof fetch {
  // SAFETY: the app only ever calls fetch(input, init); the double implements
  // that call signature and not `fetch.preconnect`.
  const impl = async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl = input instanceof Request ? input.url : String(input);
    if (rawUrl.startsWith("https://")) return new Response(null, { status: 404 });

    const url = new URL(rawUrl, "http://localhost");
    if (url.pathname === "/api/diff") {
      return Response.json({
        rawPatch: PATCH,
        gitRef: "HEAD",
        snapshotId: "snap-1",
        origin: "claude-code",
        diffType: "uncommitted",
        base: null,
        hideWhitespace: false,
        // Absent (not false) in the old-server shape: the pre-advert payload
        // simply had no such field.
        ...(advertiseApprovalNotes ? { approvalNotesSupported: true } : {}),
        ...(prDiffExtras ?? {}),
      });
    }
    if (url.pathname === "/api/pr-action") {
      const posted = JSON.parse(String(init?.body ?? "{}")) as { action?: string; body?: string };
      submissions.push({ endpoint: "pr-action", action: posted.action, body: posted.body });
      if (prActionRefusal) return Response.json({ error: prActionRefusal }, { status: 500 });
      return Response.json({ ok: true, submission: { status: "complete" } });
    }
    if (url.pathname === "/api/diff/fresh") return Response.json({ fresh: true });
    if (url.pathname === "/api/live/state" && liveState) return Response.json(liveState);
    if (url.pathname === "/api/live/agents") return Response.json({ agents: [], launched_by: null });
    if (url.pathname === "/api/ai/capabilities") return Response.json(aiCapabilities);
    if (url.pathname === "/api/pr-context" && prContext) return Response.json(prContext);
    if (url.pathname === "/api/draft" && savedDraft && !init?.method) return Response.json(savedDraft);
    if (url.pathname === "/api/draft") return Response.json({ error: "Not found" }, { status: 404 });
    if (url.pathname === "/api/feedback") {
      submissions.push({
        endpoint: "feedback",
        ...(JSON.parse(String(init?.body ?? "{}")) as Omit<SubmittedBody, "endpoint">),
      });
      if (failFeedbackPosts > 0) {
        failFeedbackPosts -= 1;
        return Response.json({ error: "boom" }, { status: 500 });
      }
      if (feedbackNetworkFailures > 0) {
        feedbackNetworkFailures -= 1;
        throw new TypeError("Failed to fetch");
      }
      return Response.json({ ok: true });
    }
    if (url.pathname === "/api/exit") {
      submissions.push({ endpoint: "exit" });
      return Response.json({ ok: true });
    }
    return Response.json({});
  };
  return impl as unknown as typeof fetch;
}

let root: Root | null = null;
let host: HTMLElement | null = null;

function primaryButton(): HTMLButtonElement | null {
  return document.querySelector<HTMLButtonElement>("[data-decision-primary]");
}

function caretButton(): HTMLButtonElement | null {
  return document.querySelector<HTMLButtonElement>("[data-decision-caret]");
}

function noteInput(): HTMLTextAreaElement | null {
  return document.querySelector<HTMLTextAreaElement>("[data-decision-note-input]");
}

function menuItem(labelPart: string): HTMLButtonElement | undefined {
  return Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
    .find((el) => el.textContent?.includes(labelPart));
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function mount(
  waitFor: () => unknown,
  seed: () => void = seedFirstRunSeen,
): Promise<void> {
  setStorageBackend(memoryBackend);
  seed();
  globalThis.fetch = makeFetch();
  // SAFETY: the App only uses EventSource's constructor, handlers, and close.
  globalThis.EventSource = StubEventSource as unknown as typeof EventSource;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root?.render(<App />);
  });
  for (let attempt = 0; attempt < 40 && !waitFor(); attempt += 1) {
    await settle();
  }
  if (!waitFor()) throw new Error("app did not finish mounting");
}

const mountReview = () => mount(() => caretButton());

async function openMenu(): Promise<void> {
  await act(async () => caretButton()!.click());
  await settle();
}

async function openComposer(labelPart: string): Promise<void> {
  await openMenu();
  const item = menuItem(labelPart);
  if (!item) throw new Error(`menu item containing "${labelPart}" not found`);
  await act(async () => item.click());
  await settle();
}

async function typeNote(text: string): Promise<void> {
  const input = noteInput();
  if (!input) throw new Error("note field is not open");
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    setter.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function pressNoteKey(key: string, init: KeyboardEventInit = {}): Promise<void> {
  const input = noteInput();
  if (!input) throw new Error("note field is not open");
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
  });
  await settle();
}

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  globalThis.fetch = originalFetch;
  globalThis.EventSource = originalEventSource;
  if (hasDom && originalMatchMedia) window.matchMedia = originalMatchMedia;
  submissions = [];
  failFeedbackPosts = 0;
  feedbackNetworkFailures = 0;
  advertiseApprovalNotes = false;
  prDiffExtras = null;
  prActionRefusal = null;
  liveState = null;
  savedDraft = null;
  prContext = null;
  aiCapabilities = { available: false, providers: [] };
  seededExternalAnnotations = [];
  memory.clear();
  resetStorageBackend();
  if (hasDom) document.body.replaceChildren();
});

afterAll(() => {
  resetStorageBackend();
});

describe.if(hasDom)("review decision control (agent mode)", () => {
  test("empty-state Approve posts the bare approval body (no LGTM placeholder)", async () => {
    await mountReview();

    expect(primaryButton()!.title).toContain("Approve");
    await act(async () => primaryButton()!.click());
    await settle();

    expect(submissions).toHaveLength(1);
    const body = submissions[0]!;
    expect(body.endpoint).toBe("feedback");
    expect(body.approved).toBe(true);
    // Empty since PR5: consumers print approve-time feedback, so the old
    // placeholder would be appended to every approval; '' is also what lets
    // the archive record a bare approval as `lgtm` with no sidecar.
    expect(body.feedback).toBe("");
    expect(body.annotations).toEqual([]);
  });

  test("with annotations the primary posts the real feedback body", async () => {
    seededExternalAnnotations = [EXTERNAL_FINDING];
    await mountReview();
    await settle();
    await settle();

    expect(primaryButton()!.title).toContain("Send");
    await act(async () => primaryButton()!.click());
    await settle();

    expect(submissions).toHaveLength(1);
    const body = submissions[0]!;
    expect(body.approved).toBe(false);
    expect((body.annotations ?? []).some((a) => a.id === "ext-1")).toBe(true);
    expect(body.feedback).toContain("still drops null");
    // Agent-path feedback is never marked as the platform status post: a host
    // that saw the flag would log it instead of delivering it.
    expect("platform" in body).toBe(false);
  });

  test("Request changes… delivers the note as a scope:'general' sentinel annotation and in the export", async () => {
    await mountReview();

    await openComposer("Request changes");
    await typeNote("rebase on main before merging");
    await pressNoteKey("Enter", { metaKey: true });

    expect(submissions).toHaveLength(1);
    const body = submissions[0]!;
    expect(body.approved).toBe(false);
    const notes = (body.annotations ?? []).filter((a) => a.scope === "general");
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({
      scope: "general",
      filePath: "",
      lineStart: 0,
      lineEnd: 0,
      text: "rebase on main before merging",
    });
    // The export the agent reads carries the note under ## Global comments.
    expect(body.feedback).toContain("## Global comments");
    expect(body.feedback).toContain("rebase on main before merging");
  });

  test("discard confirm posts the bare approval, and nothing before the confirm", async () => {
    seededExternalAnnotations = [EXTERNAL_FINDING];
    await mountReview();
    await settle();
    await settle();

    await openMenu();
    const discardItem = menuItem("discard 1 annotation");
    if (!discardItem) throw new Error("discard menu item not found");
    await act(async () => discardItem.click());
    await settle();

    // Frozen copy (maintainer-approved): 'Discard & approve' is the confirm.
    const confirm = Array.from(document.querySelectorAll<HTMLButtonElement>("button"))
      .find((el) => el.textContent === "Discard & approve");
    if (!confirm) throw new Error("discard confirm did not open");
    expect(submissions).toHaveLength(0); // nothing sent before the confirm
    await act(async () => confirm.click());
    await settle();

    expect(submissions).toHaveLength(1);
    const body = submissions[0]!;
    expect(body.approved).toBe(true);
    // Discard means discard: bare approval, no placeholder, no annotations.
    expect(body.feedback).toBe("");
    expect(body.annotations).toEqual([]);
  });

  // HIGH-1 repro (stage review): ConfirmDialog owns Mod+Enter through its own
  // window-level handler, and stopPropagation cannot stop same-target
  // listeners — without the sentinel guard in the app's Mod+Enter effect, one
  // keystroke over the open discard confirm posted TWO contradictory
  // decisions (this effect's approved:false send AND the confirm's
  // approved:true LGTM), leaving the session outcome to a race.
  test("Mod+Enter over the open discard confirm posts exactly one decision — the confirm's", async () => {
    seededExternalAnnotations = [EXTERNAL_FINDING];
    await mountReview();
    await settle();
    await settle();

    await openMenu();
    const discardItem = menuItem("discard 1 annotation");
    if (!discardItem) throw new Error("discard menu item not found");
    await act(async () => discardItem.click());
    await settle();
    if (!document.querySelector('[data-plannotator-confirm-dialog="true"]')) {
      throw new Error("discard confirm did not open");
    }

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true, cancelable: true }));
    });
    await settle();

    expect(submissions).toHaveLength(1);
    const body = submissions[0]!;
    expect(body.approved).toBe(true);
    expect(body.feedback).toBe("");
    expect(body.annotations).toEqual([]);
  });

  // MEDIUM-1 (stage review): the armed-note failure path. A failed POST must
  // keep the committed note in state (the primary flips to Send Feedback with
  // the count), the next primary invocation must retry the SAME note-carrying
  // body, and success must clear the armed decision so nothing re-dispatches.
  test("a failed note submit stays armed; the primary retries the note-carrying body once", async () => {
    failFeedbackPosts = 1;
    await mountReview();

    await openComposer("Request changes");
    await typeNote("hold the line");
    await pressNoteKey("Enter", { metaKey: true });

    // First attempt: captured note body, but the POST failed — no completion.
    expect(submissions).toHaveLength(1);
    expect(submissions[0]!.approved).toBe(false);
    expect((submissions[0]!.annotations ?? []).some((a) => a.scope === "general" && a.text === "hold the line")).toBe(true);
    const primary = primaryButton();
    expect(primary).not.toBeNull(); // still reviewable, not submitted
    expect(primary!.title).toContain("Send"); // the note kept the feedback state

    // Retry via the primary: the same note-carrying body posts and succeeds.
    await act(async () => primary!.click());
    await settle();

    expect(submissions).toHaveLength(2);
    const retry = submissions[1]!;
    expect(retry.approved).toBe(false);
    const notes = (retry.annotations ?? []).filter((a) => a.scope === "general");
    expect(notes).toHaveLength(1);
    expect(notes[0]!.text).toBe("hold the line");
    expect(retry.feedback).toContain("hold the line");

    // Cleared on success: nothing left to re-dispatch.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true, cancelable: true }));
    });
    await settle();
    expect(submissions).toHaveLength(2);
  });

  // #2913 gave plan review and annotate Mod+Shift+Enter for the note
  // composer; code review answered the chord by POSTING the review instead,
  // so a reviewer reaching for a note sent the decision with no note and no
  // way back. Guards the open (nothing posted) and the send through it.
  test("Mod+Shift+Enter opens the note composer instead of posting", async () => {
    seededExternalAnnotations = [EXTERNAL_FINDING];
    await mountReview();
    await settle();
    await settle();

    expect(primaryButton()!.title).toContain("Send");
    expect(noteInput()).toBeNull();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, shiftKey: true, bubbles: true, cancelable: true }));
    });
    await settle();

    expect(noteInput()).not.toBeNull();
    expect(submissions).toHaveLength(0);

    await typeNote("one more pass on the retry path");
    await pressNoteKey("Enter", { metaKey: true });

    expect(submissions).toHaveLength(1);
    expect(submissions[0]!.approved).toBe(false);
    expect(submissions[0]!.feedback).toContain("one more pass on the retry path");
  });

  // The chord's request is a counter the header control reads. A control
  // mounted after one press (the compact layout toggled away and back) must
  // not take that old press as a new one and open the composer by itself.
  test("a remounted header control does not reopen the composer for an old Mod+Shift+Enter", async () => {
    let coarse = false;
    const listeners = new Set<(event: MediaQueryListEvent) => void>();
    // SAFETY: implements the MediaQueryList surface the shell hooks consume;
    // `coarse` flips the compact touch layout, which drops the header control.
    window.matchMedia = ((query: string) => ({
      get matches() { return coarse && query.includes("pointer: coarse"); },
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => listeners.add(listener),
      removeEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => listeners.delete(listener),
      dispatchEvent: () => true,
    })) as unknown as typeof window.matchMedia;
    const setCoarse = async (value: boolean) => {
      coarse = value;
      await act(async () => {
        for (const listener of [...listeners]) listener({ matches: value } as MediaQueryListEvent);
      });
      await settle();
    };

    seededExternalAnnotations = [EXTERNAL_FINDING];
    await mountReview();
    await settle();
    await settle();

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, shiftKey: true, bubbles: true, cancelable: true }));
    });
    await settle();
    expect(noteInput() !== null).toBe(true);
    await pressNoteKey("Escape");
    expect(noteInput() === null).toBe(true);

    await setCoarse(true);
    expect(caretButton() === null).toBe(true);
    await setCoarse(false);
    expect(caretButton() !== null).toBe(true);
    expect(noteInput() === null).toBe(true);

    // A new press still opens it.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, shiftKey: true, bubbles: true, cancelable: true }));
    });
    await settle();
    expect(noteInput() !== null).toBe(true);
    expect(submissions).toHaveLength(0);
  });

  test("Mod+Enter fires the visible primary", async () => {
    await mountReview();

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true, cancelable: true }));
    });
    await settle();

    expect(submissions).toHaveLength(1);
    expect(submissions[0]!.approved).toBe(true);
    expect(submissions[0]!.annotations).toEqual([]);
  });

  // Spec §2.2's single mechanism + the compatibility matrix (spec §6.4):
  // the mock /api/diff here carries NO approvalNotesSupported field — the
  // old-server shape — which must read as not-capable, so an approve-carrying
  // item can never render where its note would be silently discarded.
  test("approve-with-notes items are absent when the server sends no advert (old server)", async () => {
    seededExternalAnnotations = [EXTERNAL_FINDING];
    await mountReview();
    await settle();
    await settle();

    await openMenu();
    expect(menuItem("Approve with notes")).toBeUndefined();
    expect(menuItem("discard 1 annotation")).toBeDefined(); // the menu itself is live
    await act(async () => {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    await settle();
  });

  // PR5 delivery, App-level (spec §6.4): under a capable server's advert the
  // menu offers `Approve with notes`, and choosing it posts `approved: true`
  // with the live annotations riding AND their export as the feedback — the
  // string consumers print after the approved prompt. A regression to the old
  // handleApprove (empty annotations, placeholder feedback) approves while
  // silently discarding the reviewer's findings.
  test("under the advert, Approve with notes delivers the live annotations on the approval", async () => {
    advertiseApprovalNotes = true;
    seededExternalAnnotations = [EXTERNAL_FINDING];
    await mountReview();
    await settle();
    await settle();

    await openMenu();
    const item = menuItem("Approve with notes");
    if (!item) throw new Error("Approve with notes did not render under the advert");
    await act(async () => item.click());
    await settle();

    expect(submissions).toHaveLength(1);
    const body = submissions[0]!;
    expect(body.approved).toBe(true);
    expect((body.annotations ?? []).some((a) => a.id === "ext-1")).toBe(true);
    expect(body.feedback).toContain("still drops null");
  });

  test("empty-state menu carries only Request changes… (no Approve with a note…)", async () => {
    await mountReview();

    await openMenu();
    expect(menuItem("Approve with a note")).toBeUndefined();
    expect(menuItem("Request changes")).toBeDefined();
  });

  // Spec §3.3 / test 17 — the state-driven proof, wired end to end: the
  // sidebar's "+ General comment" goes through the App handler (durable,
  // history-recorded, NOT PR-stamped) and the header control flips on the
  // same state. Guards the wiring a component test cannot see: the prop being
  // dropped from the sidebar mount, or the handler stamping PR context.
  test("a sidebar general comment flips the header to Send Feedback and rides the posted body", async () => {
    await mountReview();
    expect(primaryButton()!.textContent).toContain("Approve");

    await act(async () => {
      document.querySelector<HTMLButtonElement>('button[data-review-panel-toggle]')!.click();
    });
    await settle();

    const addButton = document.querySelector<HTMLButtonElement>("[data-add-general-comment]");
    expect(addButton).not.toBeNull(); // reachable at totalCount === 0
    await act(async () => addButton!.click());
    await settle();

    const input = document.querySelector<HTMLTextAreaElement>(
      "[data-review-general-composer] [data-decision-note-input]",
    );
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      setter.call(input!, "Split this into two PRs.");
      input!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      document.querySelector<HTMLButtonElement>("[data-general-comment-add]")!.click();
    });
    await settle();

    // The control is state-driven: one durable comment flips the primary.
    // The label carries no count (maintainer ruling); the count lives in the menu copy only.
    expect(primaryButton()!.textContent).toContain("Send Feedback");
    expect(primaryButton()!.textContent).not.toMatch(/\d/);

    await act(async () => primaryButton()!.click());
    await settle();

    expect(submissions).toHaveLength(1);
    expect(submissions[0]!.approved).toBe(false);
    const general = submissions[0]!.annotations?.find((a) => a.scope === "general");
    expect(general).toMatchObject({
      scope: "general",
      filePath: "",
      lineStart: 0,
      lineEnd: 0,
      text: "Split this into two PRs.",
    });
    // Not withPRContext-stamped — what lets it survive an in-place PR switch.
    expect((general as Record<string, unknown>).prUrl).toBeUndefined();
  });

  test("code review opens with no first-run announcement, even on a fresh profile", async () => {
    await mount(() => document.body.textContent?.includes("Approve"), () => {});
    for (let attempt = 0; attempt < 5; attempt += 1) await settle();
    expect(document.querySelector("[data-inbox-announcement-dialog], [data-ask-session-announcement-dialog], [data-terminal-tools-announcement-dialog], [data-agent-tool-announcement-dialog]")).toBeNull();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  test("compact touch offers a positive decision row at zero and it posts", async () => {
    // SAFETY: implements the MediaQueryList surface the shell hooks consume;
    // coarse-pointer matches put the app in its compact touch layout.
    window.matchMedia = ((query: string) => ({
      matches: query.includes("pointer: coarse"),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => true,
    })) as unknown as typeof window.matchMedia;

    await mount(() => document.querySelector('button[aria-label="Options"]'));

    await act(async () => {
      document.querySelector<HTMLButtonElement>('button[aria-label="Options"]')!.click();
    });
    await settle();

    // Frozen copy (maintainer-approved): the positive row is 'Approve'.
    const positive = Array.from(document.querySelectorAll<HTMLButtonElement>("button"))
      .find((el) => el.textContent?.trim() === "Approve");
    expect(positive).toBeDefined();
    await act(async () => positive!.click());
    await settle();

    expect(submissions).toHaveLength(1);
    expect(submissions[0]!.approved).toBe(true);
    expect(submissions[0]!.feedback).toBe("");
    expect(submissions[0]!.annotations).toEqual([]);
  });
});

// `review --agent-only`: a saved "platform" choice, the destination menu, the
// compact switch or double-tap Alt must never send this review to the forge.
describe.if(hasDom)("review decision control (--agent-only PR session)", () => {
  const seedAgentOnly = () => {
    seedFirstRunSeen();
    memory.set("plannotator-review-dest", "platform");
  };
  const doubleTapAlt = async () => {
    for (let i = 0; i < 2; i += 1) {
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Alt", altKey: true, bubbles: true }));
        window.dispatchEvent(new KeyboardEvent("keyup", { key: "Alt", bubbles: true }));
      });
    }
    await settle();
  };
  const destinationButton = () =>
    document.querySelector('button[title="Sending to agent session"], button[title^="Posting to"]');

  /** Whether the Threads tab, holding one thread, offers to post it to the pull request. */
  const threadsOfferPost = async () => {
    const tab = () => document.querySelector<HTMLElement>('[data-review-sidebar-tab="threads"]');
    if (!tab()) await act(async () => document.querySelector<HTMLButtonElement>('[data-review-panel-toggle]')!.click());
    await act(async () => tab()!.click());
    await settle();
    expect(document.querySelector('[data-live-row="c1"]')).not.toBeNull();
    return document.querySelector("[data-live-post-all]") !== null;
  };

  beforeEach(() => {
    liveState = {
      inbox: true, review: null, launched_by: null, thread: null,
      messages: [{
        id: "c1", project_id: "p", thread_id: "root", reply_to: null, author: { kind: "person" }, subject: null, body: "Rename it.",
        created_at: "2026-11-14T05:00:00.000Z", resolved_at: null, idempotency_key: null,
        review_anchor: { file: "src/parse.ts", side: "new", line_start: 1, line_end: 1, code: ["b"], context_before: [], context_after: [] },
      }],
    };
  });

  test("no destination choice, the saved one is kept but unused, and Approve goes to the agent", async () => {
    seedPlatformSession();
    prDiffExtras = { ...prDiffExtras, agentOnly: true };
    await mount(() => caretButton(), seedAgentOnly);
    expect(destinationButton()).toBeNull();
    expect(await threadsOfferPost()).toBe(false);
    await doubleTapAlt();

    await act(async () => primaryButton()!.click());
    await settle();
    expect(submissions).toHaveLength(1);
    expect(submissions[0]).toMatchObject({ endpoint: "feedback", approved: true });
    expect(submissions[0]!.platform).toBeUndefined();
    expect(memory.get("plannotator-review-dest")).toBe("platform");
  });

  // The control: the same gesture and lookups find the choice without the option.
  test("without it the menu shows and double-tap Alt switches the destination", async () => {
    seedPlatformSession();
    await mount(() => caretButton(), seedAgentOnly);
    expect(destinationButton()?.getAttribute("title")).toBe("Posting to GitHub PR");
    expect(await threadsOfferPost()).toBe(true);
    await doubleTapAlt();
    expect(destinationButton()?.getAttribute("title")).toBe("Sending to agent session");
    expect(memory.get("plannotator-review-dest")).toBe("agent");
  });

  for (const agentOnly of [true, false]) {
    test(`the compact menu ${agentOnly ? "hides" : "shows"} the destination switch ${agentOnly ? "with" : "without"} it`, async () => {
      // SAFETY: implements the MediaQueryList surface the shell hooks consume;
      // coarse-pointer matches put the app in its compact touch layout.
      window.matchMedia = ((query: string) => ({
        matches: query.includes("pointer: coarse"),
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => true,
      })) as unknown as typeof window.matchMedia;
      seedPlatformSession();
      if (agentOnly) prDiffExtras = { ...prDiffExtras, agentOnly: true };
      await mount(() => document.querySelector('button[aria-label="Options"]'), seedAgentOnly);
      await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Options"]')!.click());
      await settle();
      expect(Array.from(document.querySelectorAll("button")).some((el) => el.textContent?.trim() === "Exit review")).toBe(true);
      expect(document.querySelector('[aria-label="Review destination"]') === null).toBe(agentOnly);
    });
  }
});

// PR6 (§3.4): platform mode adopts the control's SHAPE. Every action must
// open the EXISTING ReviewSubmissionDialog (the only note field on this side)
// and never post a decision by itself — the failures these guard are a menu
// item bypassing the dialog straight into /api/pr-action or /api/feedback,
// the self-approval mute regressing into a dead end or a live approve, and
// Mod+Enter double-firing while the dialog is open.
describe.if(hasDom)("review decision control (platform mode)", () => {
  const submissionDialogOpen = (title: "Post Review Comments" | "Request Changes" | `Approve ${string}`) =>
    Array.from(document.querySelectorAll("h2")).some((el) => el.textContent === title);

  const eventRadio = (value: "comment" | "request_changes") =>
    document.querySelector<HTMLInputElement>(`[data-review-event-choice] input[value="${value}"]`);

  const dialogConfirm = (label: string) =>
    Array.from(document.querySelectorAll<HTMLButtonElement>("button"))
      .find((el) => el.textContent?.trim() === label);

  async function typeGeneralComment(text: string): Promise<void> {
    const input = document.querySelector<HTMLTextAreaElement>('textarea[placeholder="Leave a comment..."]');
    if (!input) throw new Error("general comment field is not open");
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      setter.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  async function pressModEnter(): Promise<void> {
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true, cancelable: true }));
    });
    await settle();
  }

  test("with annotations the primary opens the dialog in comment mode and posts nothing", async () => {
    seedPlatformSession();
    seededExternalAnnotations = [EXTERNAL_FINDING];
    await mountReview();
    await settle();
    await settle();

    // Frozen copy (maintainer-approved): 'Post Comments' is the platform primary.
    expect(primaryButton()!.textContent).toContain("Post Comments");
    await act(async () => primaryButton()!.click());
    await settle();

    expect(submissionDialogOpen("Post Review Comments")).toBe(true);
    // The dialog owns submission: opening it must post NOTHING.
    expect(submissions).toHaveLength(0);
    // #1611: the primary keeps the plain comment flow, no event choice.
    expect(document.querySelector("[data-review-event-choice]")).toBeNull();
  });

  // #1611: the menu promised a request-changes choice that did not exist and
  // every review posted as COMMENT. These guard the choice reaching the wire.
  test("Post comments, then… offers Comment / Request changes and posts the chosen event", async () => {
    seedPlatformSession();
    seededExternalAnnotations = [EXTERNAL_FINDING];
    await mountReview();
    await settle();
    await settle();

    await openMenu();
    const thenItem = menuItem("Post comments, then");
    if (!thenItem) throw new Error("Post comments, then… did not render");
    await act(async () => thenItem.click());
    await settle();

    expect(eventRadio("comment")?.checked).toBe(true);
    const requestChanges = eventRadio("request_changes");
    if (!requestChanges) throw new Error("Request changes choice did not render");
    expect(requestChanges.disabled).toBe(false);
    await act(async () => requestChanges.click());
    await settle();
    expect(submissionDialogOpen("Request Changes")).toBe(true);

    const confirm = dialogConfirm("Request Changes");
    if (!confirm) throw new Error("Request Changes confirm did not render");
    await act(async () => confirm.click());
    await settle();
    const posted = submissions.filter((s) => s.endpoint === "pr-action");
    expect(posted).toHaveLength(1);
    expect(posted[0]!.action).toBe("request_changes");
    // GitHub refuses an empty REQUEST_CHANGES body; inline-only gets the placeholder.
    expect(posted[0]!.body?.trim()).toBeTruthy();
  });

  // The status post that follows a platform submission is the ONLY
  // /api/feedback body that may carry `platform: true`. Hosts used to infer it
  // from an empty annotations array, which silently dropped agent-path
  // feedback made only of PR description / PR comment / editor comments.
  test("the status post after a platform submission marks itself platform: true", async () => {
    seedPlatformSession();
    seededExternalAnnotations = [EXTERNAL_FINDING];
    await mountReview();
    await settle();
    await settle();

    await act(async () => primaryButton()!.click());
    await settle();
    const confirm = dialogConfirm("Post Comments");
    if (!confirm) throw new Error("Post Comments confirm did not render");
    await act(async () => confirm.click());
    await settle();
    await settle();

    expect(submissions.filter((s) => s.endpoint === "pr-action")).toHaveLength(1);
    const status = submissions.filter((s) => s.endpoint === "feedback");
    expect(status).toHaveLength(1);
    expect(status[0]!.platform).toBe(true);
    expect(status[0]!.annotations).toEqual([]);
  });

  test("empty-state Request changes… preselects Request changes and posts it", async () => {
    seedPlatformSession();
    await mountReview();

    await openMenu();
    const requestItem = menuItem("Request changes");
    if (!requestItem) throw new Error("Request changes… did not render");
    expect(requestItem.disabled).toBe(false);
    await act(async () => requestItem.click());
    await settle();

    expect(submissionDialogOpen("Request Changes")).toBe(true);
    expect(eventRadio("request_changes")?.checked).toBe(true);
    await typeGeneralComment("Please split the parser change.");
    await act(async () => dialogConfirm("Request Changes")!.click());
    await settle();
    const posted = submissions.filter((s) => s.endpoint === "pr-action");
    expect(posted).toHaveLength(1);
    expect(posted[0]!.action).toBe("request_changes");
    expect(posted[0]!.body).toBe("Please split the parser change.");
  });

  test("Approve with comments… opens the dialog in approve mode, still posting nothing", async () => {
    seedPlatformSession();
    seededExternalAnnotations = [EXTERNAL_FINDING];
    await mountReview();
    await settle();
    await settle();

    await openMenu();
    const item = menuItem("Approve with comments");
    if (!item) throw new Error("Approve with comments… did not render");
    expect(item.disabled).toBe(false); // not self-authored
    await act(async () => item.click());
    await settle();

    expect(submissionDialogOpen("Approve PR")).toBe(true);
    expect(submissions).toHaveLength(0);
  });

  test("self-authored mutes the approve item while Post comments, then… stays live", async () => {
    seedPlatformSession({ selfAuthored: true });
    seededExternalAnnotations = [EXTERNAL_FINDING];
    await mountReview();
    await settle();
    await settle();

    // The primary is Post Comments — never muted by self-authorship.
    expect(primaryButton()!.getAttribute("aria-disabled")).toBeNull();

    await openMenu();
    const approveItem = menuItem("Approve with comments");
    if (!approveItem) throw new Error("muted approve item must render, not disappear");
    expect(approveItem.disabled).toBe(true);
    expect(approveItem.textContent).toContain("You can't approve your own PR");

    const thenItem = menuItem("Post comments, then");
    if (!thenItem) throw new Error("Post comments, then… did not render");
    expect(thenItem.disabled).toBe(false);
    await act(async () => thenItem.click());
    await settle();

    expect(submissionDialogOpen("Post Review Comments")).toBe(true);
    expect(submissions).toHaveLength(0);
  });

  test("empty-state primary opens approve mode; Mod+Enter over the open dialog submits it exactly once", async () => {
    seedPlatformSession();
    await mountReview();

    expect(primaryButton()!.textContent).toContain("Approve");
    await act(async () => primaryButton()!.click());
    await settle();
    expect(submissionDialogOpen("Approve PR")).toBe(true);
    expect(submissions).toHaveLength(0);

    // While the dialog is open, Mod+Enter belongs to the dialog: exactly one
    // /api/pr-action submit, and the header handler must not also fire (a
    // second dialog or a decision POST of its own).
    await pressModEnter();

    expect(submissions.filter((s) => s.endpoint === "pr-action")).toHaveLength(1);
    // The post-success status message is an FYI to the agent session, not a
    // decision: approved stays false.
    const statuses = submissions.filter((s) => s.endpoint === "feedback");
    expect(statuses).toHaveLength(1);
    expect(statuses[0]!.approved).toBe(false);
    expect(statuses[0]!.feedback).toContain("approved on GitHub");
  });

  // GitLab lets an author approve their own MR unless the project forbids it:
  // Approve stays live, and a refusal shows GitLab's answer in the open
  // dialog, with nothing sent to the agent, so the review goes on.
  test("own GitLab MR: Approve is live; GitLab's refusal shows in the dialog and the review stays open", async () => {
    seedPlatformSession({ selfAuthored: true, gitlab: true });
    const refusal = "GitLab refused the approval (401 Unauthorized). The project may not let you approve this merge request.";
    prActionRefusal = refusal;
    await mountReview();

    const primary = primaryButton()!;
    expect(primary.textContent).toContain("Approve");
    expect(primary.getAttribute("aria-disabled")).toBeNull();
    await act(async () => primary.click());
    await settle();
    expect(submissionDialogOpen("Approve MR")).toBe(true);

    await pressModEnter();

    expect(submissions.filter((s) => s.endpoint === "pr-action").map((s) => s.action)).toEqual(["approve"]);
    expect(submissionDialogOpen("Approve MR")).toBe(true);
    expect(document.body.textContent).toContain(refusal);
    expect(submissions.filter((s) => s.endpoint === "feedback")).toHaveLength(0);

    // Request changes is still there to choose.
    await act(async () => Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "Cancel")?.click());
    await settle();
    await openMenu();
    expect(menuItem("Request changes")?.disabled).toBe(false);
  });

  test("self-authored empty state: muted primary is a no-op (click and Mod+Enter); Request changes… mutes, Comment… stays live", async () => {
    seedPlatformSession({ selfAuthored: true });
    await mountReview();

    const primary = primaryButton()!;
    expect(primary.getAttribute("aria-disabled")).toBe("true");
    // Frozen copy (maintainer-approved): the self-approval reason. The muted
    // primary carries it as a persistent accessible description (the visual
    // tooltip is the Tooltip component, not a native title).
    const describedBy = primary.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)?.textContent)
      .toBe("You can't approve your own pull request on GitHub.");
    expect(primary.title).toBe(""); // no native title doubling the tooltip

    await act(async () => primary.click());
    await settle();
    await pressModEnter();
    expect(submissionDialogOpen("Approve PR")).toBe(false);
    expect(submissions).toHaveLength(0);

    // GitHub refuses REQUEST_CHANGES on your own PR like APPROVE (#1611), so
    // Request changes… mutes with the reason; Comment… is the live path.
    await openMenu();
    const approveItem = menuItem("Approve with a comment");
    if (!approveItem) throw new Error("muted approve item must render, not disappear");
    expect(approveItem.disabled).toBe(true);
    const requestItem = menuItem("Request changes");
    if (!requestItem) throw new Error("Request changes… must render muted, not disappear");
    expect(requestItem.disabled).toBe(true);
    expect(requestItem.textContent).toContain("You can't request changes on your own PR");
    const commentItem = menuItem("Comment…");
    if (!commentItem) throw new Error("Comment… did not render");
    expect(commentItem.disabled).toBe(false);
    // Roving focus skips the dead rows: initial focus lands on the first
    // NON-disabled row, so keyboard users are never stranded on the mute.
    expectFocusOn(commentItem, "the Comment… row");
    await act(async () => requestItem.click());
    await settle();
    expect(submissionDialogOpen("Request Changes")).toBe(false);
    await act(async () => commentItem.click());
    await settle();
    expect(submissionDialogOpen("Post Review Comments")).toBe(true);
    // The dialog's Request changes option is disabled with the reason.
    expect(eventRadio("comment")?.checked).toBe(true);
    expect(eventRadio("request_changes")?.disabled).toBe(true);
    expect(document.getElementById("review-request-changes-reason")?.textContent)
      .toContain("own pull request");
    expect(submissions).toHaveLength(0);
  });

  test("double-tap Alt flips the spec between destinations and strands nothing", async () => {
    seedPlatformSession();
    seededExternalAnnotations = [EXTERNAL_FINDING];
    await mountReview();
    await settle();
    await settle();

    expect(primaryButton()!.textContent).toContain("Post Comments");

    // A tap is Alt going down and coming up alone (the registry's double-tap).
    const tapAlt = () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Alt", altKey: true, bubbles: true }));
      window.dispatchEvent(new KeyboardEvent("keyup", { key: "Alt", bubbles: true }));
    };
    const doubleTapAlt = async () => {
      await act(async () => {
        tapAlt();
        tapAlt();
      });
      await settle();
    };

    await doubleTapAlt();
    // Agent spec, same annotation count — the flip swaps the spec, never the state.
    expect(primaryButton()!.textContent).toContain("Send Feedback");

    await doubleTapAlt();
    expect(primaryButton()!.textContent).toContain("Post Comments");
    expect(submissions).toHaveLength(0);

    // ⌥F5 twice (Next change) and Alt+← twice (Back on Windows) hold Alt
    // around another key: never a destination switch.
    for (const key of ["F5", "ArrowLeft"]) {
      await act(async () => {
        for (let i = 0; i < 2; i += 1) {
          window.dispatchEvent(new KeyboardEvent("keydown", { key: "Alt", altKey: true, bubbles: true }));
          window.dispatchEvent(new KeyboardEvent("keydown", { key, code: key, altKey: true, bubbles: true }));
          window.dispatchEvent(new KeyboardEvent("keyup", { key, code: key, altKey: true, bubbles: true }));
          window.dispatchEvent(new KeyboardEvent("keyup", { key: "Alt", bubbles: true }));
        }
      });
      await settle();
      expect(primaryButton()!.textContent).toContain("Post Comments");
    }
  });
});

/**
 * Notes on the PR description and on PR comments are not code annotations, so
 * a receiver that wants them one by one reads `descriptionAnnotations` and
 * `commentAnnotations`. Dropping either list leaves them in the text only.
 */
describe.if(hasDom)("PR description and PR comment notes in the posted body", () => {
  const DESCRIPTION_NOTE = {
    id: "desc-1", blockId: "", startOffset: 0, endOffset: 0, type: "COMMENT",
    text: "Say which parser.", originalText: "a widget parser", createdA: 1, prUrl: PR_METADATA.url,
  };
  const COMMENT_NOTE = {
    id: "note-1", commentId: "IC_1", commentAuthor: "ada-novak", commentBody: "Is null handled?",
    text: "Answer this one.", createdAt: 2, prUrl: PR_METADATA.url,
  };
  const COMMENT_URL = `${PR_METADATA.url}#issuecomment-1`;
  const THREAD_URL = `${PR_METADATA.url}#discussion_r1`;

  const button = (label: string) =>
    Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find((el) => el.textContent?.trim() === label);
  async function waitFor(check: () => unknown, what: string): Promise<void> {
    for (let attempt = 0; attempt < 40 && !check(); attempt += 1) await settle();
    if (!check()) throw new Error(`timed out waiting for ${what}`);
  }

  async function mountAgentPR(description = "Adds a widget parser."): Promise<void> {
    seedPlatformSession();
    memory.set("plannotator-review-dest", "agent");
    prContext = {
      body: description, state: "OPEN", isDraft: false, labels: [], reviewDecision: "",
      mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviews: [], checks: [], linkedIssues: [],
      reviewThreads: [{
        id: "PRRT_1", isResolved: false, isOutdated: false, path: "src/parse.ts", line: 1, startLine: null, diffSide: "RIGHT",
        comments: [{ id: "PRRC_1", author: "sam-okafor", body: "Rename b.", createdAt: "2026-01-02T00:00:00Z", url: THREAD_URL }],
      }],
      comments: [{ id: "IC_1", author: "ada-novak", body: "Is null handled?", createdAt: "2026-01-01T00:00:00Z", url: COMMENT_URL }],
    };
    await mountReview();
    await waitFor(() => button("Annotate"), "the PR's comment card");
  }

  async function restoreNotes(description?: string): Promise<void> {
    const otherPR = "https://github.com/acme/widgets/pull/8";
    savedDraft = {
      codeAnnotations: [],
      descriptionAnnotations: [DESCRIPTION_NOTE, { ...DESCRIPTION_NOTE, id: "desc-other", text: "Written on PR 8.", prUrl: otherPR }],
      commentAnnotations: [COMMENT_NOTE, { ...COMMENT_NOTE, id: "note-other", text: "Written on PR 8.", prUrl: otherPR }],
      draftGeneration: 1,
      ts: Date.now(),
    };
    await mountAgentPR(description);
    await waitFor(() => button("Restore"), "the draft banner");
    await act(async () => button("Restore")!.click());
    await settle();
  }

  test("Send Feedback posts restored notes of the PR on screen as items, beside the same text", async () => {
    await restoreNotes();
    await act(async () => primaryButton()!.click());
    await settle();

    const body = submissions[0]!;
    expect(body.approved).toBe(false);
    expect(body.descriptionAnnotations).toEqual([DESCRIPTION_NOTE]);
    expect(body.commentAnnotations).toEqual([COMMENT_NOTE]);
    expect(body.annotations).toEqual([]);
    expect(body.feedback).toContain("Say which parser.");
    expect(body.feedback).toContain("Answer this one.");
    expect(body.feedback).not.toContain("Written on PR 8.");
  });

  test("a restored description note is posted as an item when the PR no longer has a description", async () => {
    await restoreNotes("");
    await act(async () => primaryButton()!.click());
    await settle();

    expect(submissions[0]!.descriptionAnnotations).toEqual([DESCRIPTION_NOTE]);
    expect(submissions[0]!.feedback).not.toContain("Say which parser.");
  });

  test("Approve with notes posts the items; Discard & approve posts none", async () => {
    advertiseApprovalNotes = true;
    await restoreNotes();
    failFeedbackPosts = 1; // keeps the review open for the second decision
    await openMenu();
    await act(async () => menuItem("Approve with notes")!.click());
    await settle();
    expect(submissions[0]!.approved).toBe(true);
    expect(submissions[0]!.descriptionAnnotations).toEqual([DESCRIPTION_NOTE]);
    expect(submissions[0]!.commentAnnotations).toEqual([COMMENT_NOTE]);

    await openMenu();
    await act(async () => menuItem("discard 2 annotations")!.click());
    await settle();
    await act(async () => button("Discard & approve")!.click());
    await settle();
    expect(submissions).toHaveLength(2);
    expect("descriptionAnnotations" in submissions[1]!).toBe(false);
    expect("commentAnnotations" in submissions[1]!).toBe(false);
  });

  test.each([
    ["comment", "IC_1", COMMENT_URL, "ada-novak"],
    ["thread", "PRRT_1", THREAD_URL, "sam-okafor"],
  ])("a note made on a PR %s names what it is on, with its link", async (_kind, commentId, commentUrl, commentAuthor) => {
    await mountAgentPR();
    const card = document.querySelector(`[data-comment-id="${commentId}"]`)!;
    const annotate = Array.from(card.querySelectorAll<HTMLButtonElement>("button")).find((el) => el.textContent?.trim() === "Annotate");
    await act(async () => annotate!.click());
    await settle();
    const input = document.querySelector<HTMLTextAreaElement>("[data-comment-popover] textarea");
    if (!input) throw new Error("the comment composer did not open");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, "Add a test for it.");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true, cancelable: true }));
    });
    await settle();
    await act(async () => primaryButton()!.click());
    await settle();

    const body = submissions[0]!;
    expect(body.commentAnnotations).toHaveLength(1);
    expect(body.commentAnnotations![0]).toMatchObject({
      text: "Add a test for it.",
      commentId,
      commentUrl,
      commentAuthor,
      prUrl: PR_METADATA.url,
    });
    expect(body.commentAnnotations![0]!.id).toBeTruthy();
    // No note on the description: no key for it.
    expect("descriptionAnnotations" in body).toBe(false);
  });
});

/**
 * #1392 in code review: a send to a stopped server (or one that answered
 * 500) used to set a "Failed to send" string nothing displayed, so the page
 * looked the same as before the click. It must say the feedback was not sent
 * and offer Retry and Copy feedback, with the review left as it was.
 */
describe.if(hasDom)("review: a send that does not reach Plannotator", () => {
  // Sonner keeps earlier tests' toasts in its module store, so find this one
  // by its title rather than taking the first toast on the page.
  const failureToast = () =>
    Array.from(document.querySelectorAll<HTMLElement>("[data-sonner-toast]"))
      // A dismissed toast stays in the DOM while it animates out.
      .filter((el) => el.getAttribute("data-removed") !== "true")
      .find((el) => el.querySelector("[data-title]")?.textContent?.endsWith(" not sent"));
  const toastButton = (label: string) =>
    Array.from(failureToast()?.querySelectorAll<HTMLButtonElement>("button") ?? []).find((b) => b.textContent === label);
  const completionState = () => document.querySelector("[data-completion-state]")?.getAttribute("data-completion-state") ?? null;

  async function waitFor(check: () => unknown, what: string): Promise<void> {
    for (let attempt = 0; attempt < 40 && !check(); attempt += 1) await settle();
    if (!check()) throw new Error(`timed out waiting for ${what}`);
  }

  test("Send Feedback with the server gone: the message, Copy feedback, then Retry sends it", async () => {
    feedbackNetworkFailures = 1;
    const clipboard = navigator.clipboard;
    const copied: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text: string) => void copied.push(text) },
    });
    try {
      seededExternalAnnotations = [EXTERNAL_FINDING];
      await mountReview();
      await settle();
      await settle();
      expect(primaryButton()!.title).toContain("Send");
      await act(async () => primaryButton()!.click());
      await waitFor(failureToast, "the failure message");

      expect(completionState()).toBeNull();
      // Deliberate copy: the title says the feedback did not go out, and why.
      expect(failureToast()!.textContent).toContain("Feedback not sent");
      expect(failureToast()!.textContent).toContain("isn't running");

      await act(async () => toastButton("Copy feedback")!.click());
      await waitFor(() => copied.length > 0, "the copy");
      // The same markdown the review's Copy feedback copies and the send carried.
      expect(copied[0]).toBe(submissions[0]!.feedback!);

      await act(async () => toastButton("Retry")!.click());
      await waitFor(() => completionState(), "the completion screen");
      expect(submissions).toHaveLength(2);
      expect(submissions[1]!.feedback).toContain("still drops null");
    } finally {
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: clipboard });
    }
  });

  test("a bare Approve answered 500: Approval not sent, nothing to copy, no Approved screen", async () => {
    failFeedbackPosts = 1;
    await mountReview();
    await act(async () => primaryButton()!.click());
    await waitFor(failureToast, "the failure message");

    expect(completionState()).toBeNull();
    expect(failureToast()!.textContent).toContain("Approval not sent");
    expect(failureToast()!.textContent).toContain("500");
    expect(Boolean(toastButton("Copy feedback"))).toBe(false);
    expect(primaryButton()!.title).toContain("Approve");
  });
});
