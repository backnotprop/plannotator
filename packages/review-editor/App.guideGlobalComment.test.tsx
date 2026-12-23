/**
 * Guided Review: a global comment made from the guide (DOM_TESTS=1), through
 * the whole review app and the real posted /api/feedback body.
 *
 * Regressions guarded: the guide's "Global comment" button not reaching the
 * app's review-level comment (the decision stays Approve, the comment is
 * dropped from the body); the comment not flipping Approve to Send Feedback
 * the way a line comment does; the export not carrying it under "Global
 * comments" ahead of the per-file sections; the guide not listing it.
 */
import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  resetStorageBackend,
  setStorageBackend,
  type StorageBackend,
} from "@plannotator/ui/utils/storage";
import { configStore } from "@plannotator/ui/config";
import { resetCommentDrafts } from "@plannotator/ui/components/CommentPopover";
import { GUIDE_PROSE_EXPORT_WORDS } from "./utils/exportFeedback";
import { GuideAwayContext } from "./components/guide/guideAway";

// Vite-only virtual module (`?worker&inline`): stubbed like App.panelView.test.tsx.
mock.module("./workerPool", () => ({
  useIsWorkerPoolReadyOrDisabled: () => true,
  useWorkerPoolThemeSync: () => {},
}));

const hasDom = typeof document !== "undefined";

const appModule = hasDom ? await import("./App") : null;
// GuideProseComments pulls in web-highlighter, which reads `window` at module-eval time.
const { useGuideProseRenderer } = (hasDom ? await import("./components/guide/GuideProseComments") : {}) as typeof import("./components/guide/GuideProseComments");
const App = appModule?.default as typeof import("./App")["default"];
const originalFetch = globalThis.fetch;
const originalEventSource = globalThis.EventSource;

const memory = new Map<string, string>();
const memoryBackend: StorageBackend = {
  getItem: (key) => memory.get(key) ?? null,
  setItem: (key, value) => void memory.set(key, value),
  removeItem: (key) => void memory.delete(key),
};

function filePatch(path: string): string[] {
  return [
    `diff --git a/${path} b/${path}`,
    "index 0000001..0000002 100644",
    `--- a/${path}`,
    `+++ b/${path}`,
    "@@ -1 +1 @@",
    "-a",
    "+b",
  ];
}

const PATCH = [...filePatch("src/a.ts"), ...filePatch("src/b.ts"), ...filePatch("src/c.ts"), ""].join("\n");

// src/b.ts is split across chapters 1 and 2; src/gone.ts is a stale ref (not
// in the diff on screen).
const GUIDE = {
  title: "Parser rework",
  intent: "Why the parser changed.",
  sections: [
    { title: "Core", overview: "Core change.", diffs: [{ file: "src/a.ts" }, { file: "src/b.ts" }] },
    { title: "Callers", overview: "Callers follow.", diffs: [{ file: "src/b.ts" }, { file: "src/c.ts" }, { file: "src/gone.ts" }] },
  ],
  reviewed: [false, false],
};
/** The guide /api/guide answers with; a test may swap it (reset after each). */
let guideBody: typeof GUIDE = GUIDE;

const PR_METADATA = {
  platform: "github",
  host: "github.com",
  owner: "acme",
  repo: "parser",
  number: 7,
  title: "Parser rework",
  author: "someone-else",
  baseBranch: "main",
  headBranch: "feature/parser",
  baseSha: "1111111111111111111111111111111111111111",
  headSha: "2222222222222222222222222222222222222222",
  url: "https://github.com/acme/parser/pull/7",
};

function diffPayload(pr: boolean) {
  return {
    rawPatch: PATCH,
    gitRef: "HEAD",
    snapshotId: "snap-1",
    origin: "claude-code",
    diffType: "uncommitted",
    hideWhitespace: false,
    ...(pr
      ? { prMetadata: PR_METADATA }
      : {
          gitContext: {
            vcsType: "git",
            defaultBranch: "main",
            currentBranch: "feature/parser",
            diffOptions: [{ id: "uncommitted", label: "Uncommitted" }],
          },
        }),
    serverConfig: {},
  };
}

const LIVE_JOB = {
  id: "job-1",
  provider: "guide",
  status: "done",
  label: "Guided Review",
  command: [],
  cwd: "/repo",
  startedAt: 1,
  endedAt: 2,
};

class StubEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static instances: StubEventSource[] = [];
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSED = 2;
  readyState = 1;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onopen: ((event: Event) => void) | null = null;
  constructor(readonly url: string) {
    StubEventSource.instances.push(this);
  }
  addEventListener(): void {}
  removeEventListener(): void {}
  close(): void {}
}

interface Calls {
  progress: Array<{ key: string; changes: Array<{ path: string; viewed: boolean; fingerprint: string }> }>;
  prViewed: Array<{ filePaths: string[]; viewed: boolean }>;
  reviewedPuts: Array<{ url: string; reviewed: boolean[] }>;
  feedback: Array<{ approved?: boolean; feedback?: string; annotations?: Array<Record<string, unknown>> }>;
}

let calls: Calls = { progress: [], prViewed: [], reviewedPuts: [], feedback: [] };

function makeFetch(pr: boolean): typeof fetch {
  // SAFETY: the app only ever calls fetch(input, init).
  const impl = async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl = input instanceof Request ? input.url : String(input);
    if (rawUrl.startsWith("https://")) return new Response(null, { status: 404 });
    const url = new URL(rawUrl, "http://localhost");
    const method = init?.method ?? "GET";
    const body = () => JSON.parse(String(init?.body));
    if (url.pathname === "/api/diff") return Response.json(diffPayload(pr));
    if (url.pathname === "/api/diff/fresh") return Response.json({ fresh: true });
    if (url.pathname === "/api/review-progress") {
      if (method === "POST") {
        calls.progress.push(body());
        return Response.json({ ok: true });
      }
      return Response.json({
        available: true,
        key: "scope-1",
        fingerprints: { "src/a.ts": "fa", "src/b.ts": "fb", "src/c.ts": "fc" },
        viewedFiles: [],
        suppressedFiles: [],
      });
    }
    if (url.pathname === "/api/pr-viewed" && method === "POST") {
      calls.prViewed.push(body());
      return Response.json({ ok: true });
    }
    if (url.pathname === "/api/agents/capabilities") return Response.json({ available: true, providers: [] });
    if (url.pathname === "/api/guides") {
      return Response.json([
        { id: "g1", label: "PR #7", title: "Parser rework", savedAt: 1, progress: { reviewed: 0, total: 2 }, moved: false },
      ]);
    }
    if (url.pathname.endsWith("/reviewed") && method === "PUT") {
      calls.reviewedPuts.push({ url: url.pathname, reviewed: body().reviewed });
      return Response.json({ ok: true });
    }
    if (url.pathname === "/api/guide/job-1" || url.pathname === "/api/guide/saved:g1") {
      return Response.json({ ...guideBody, saved: true });
    }
    if (url.pathname === "/api/feedback" && method === "POST") {
      calls.feedback.push(body());
      return Response.json({ ok: true });
    }
    if (url.pathname === "/api/ai/capabilities") return Response.json({ available: false, providers: [] });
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
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (check()) return;
    await settle();
  }
  throw new Error(`timed out waiting for ${label}`);
}

/** Retire every one-time announcement so nothing covers the guide. */
function seedAnnouncementsSeen(): void {
  memory.set("plannotator-plan-look-choice-resolved", "true");
  memory.set("plannotator-announce-tui-herdr-seen", "1");
  memory.set("plannotator-announce-inbox-seen", "1");
  memory.set("plannotator-announce-ask-session-seen", "1");
  memory.set("plannotator-announce-agent-tool-seen", "1");
  memory.set("plannotator-guide-intro-seen", "2");
  memory.set("plannotator-guide-hint-acked", "true");
  memory.set("plannotator-edit-mode-announcement-seen", "3");
  memory.set("plannotator-token-hover-announcement-seen", "1");
  memory.set("plannotator-review-dest-spotlight-seen", "1");
}

async function mount(pr: boolean): Promise<void> {
  seedAnnouncementsSeen();
  setStorageBackend(memoryBackend);
  configStore.loadFromBackend();
  globalThis.fetch = makeFetch(pr);
  // SAFETY: the App only uses EventSource's constructor, handlers, and close.
  globalThis.EventSource = StubEventSource as unknown as typeof EventSource;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root?.render(<App />);
  });
  await waitFor(() => !!document.body.textContent?.includes("a.ts"), "the diff");
  await settle(10);
}

async function unmount(): Promise<void> {
  if (root) await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  if (hasDom) document.body.replaceChildren();
}

/** Push a done guide job through the agent-jobs stream: the guide auto-opens. */
async function openLiveGuide(): Promise<void> {
  const stream = StubEventSource.instances.find((es) => es.url.includes("/api/agents/jobs/stream"));
  if (!stream) throw new Error("agent jobs stream not opened");
  await act(async () => {
    stream.onmessage?.(new MessageEvent("message", { data: JSON.stringify({ type: "snapshot", jobs: [LIVE_JOB] }) }));
  });
  await waitFor(() => tickButtons().length === 2, "the guide's sections");
}

function tickButtons(): HTMLButtonElement[] {
  // One per section: the open card's "Reviewed" button (title), or the
  // collapsed card's checkbox (aria-label) once a section is ticked.
  return Array.from(
    document.querySelectorAll<HTMLButtonElement>('button[title$="as reviewed"], button[aria-label$="as reviewed"]'),
  );
}

afterEach(async () => {
  await unmount();
  globalThis.fetch = originalFetch;
  globalThis.EventSource = originalEventSource;
  StubEventSource.instances = [];
  memory.clear();
  calls = { progress: [], prViewed: [], reviewedPuts: [], feedback: [] };
  guideBody = GUIDE;
  resetCommentDrafts();
  resetStorageBackend();
});

afterAll(() => {
  resetStorageBackend();
});

function primaryButton(): HTMLButtonElement | null {
  return document.querySelector<HTMLButtonElement>("[data-decision-primary]");
}

/** Select the start of the paragraph `paragraph` inside `block` up to `words` and lift the mouse: the composer's field. */
async function selectWords(block: Element, paragraph: string, words: string): Promise<HTMLTextAreaElement> {
  const text = Array.from(block.querySelectorAll("p")).find((p) => p.textContent === paragraph)!.firstChild as Text;
  const range = document.createRange();
  range.setStart(text, 0);
  range.setEnd(text, words.length);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  await act(async () => {
    block.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true }));
  });
  const field = () => document.querySelector<HTMLTextAreaElement>("[data-comment-popover] textarea");
  await waitFor(() => !!field(), "the composer on the selection");
  return field()!;
}

async function typeInto(field: HTMLTextAreaElement, comment: string): Promise<void> {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    setter.call(field, comment);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function typeAndSave(field: HTMLTextAreaElement, comment: string): Promise<void> {
  await typeInto(field, comment);
  const save = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-comment-popover] button")).find((b) => b.textContent?.trim() === "Save");
  if (!save) throw new Error("the composer has no Save");
  await act(async () => save.click());
  await waitFor(() => !document.querySelector("[data-comment-popover]"), "the composer to close");
}

describe.if(hasDom)("Guided Review: a global comment", () => {
  test("the guide's Global comment flips Approve to Send Feedback and rides the posted body under Global comments", async () => {
    await mount(false);
    await openLiveGuide();
    expect(primaryButton()!.textContent).toContain("Approve");
    expect(document.querySelector("[data-guide-global-comments]")).toBeNull();

    const add = document.querySelector<HTMLButtonElement>("[data-guide-global-comment-add]");
    expect(add?.textContent).toBe("Global comment");
    await act(async () => add!.click());
    await settle(2);
    const field = document.querySelector<HTMLTextAreaElement>("textarea");
    if (!field) throw new Error("the global comment composer did not open");
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      setter.call(field, "Split the parser rework into two PRs.");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const save = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent?.trim() === "Add");
    if (!save) throw new Error("the composer has no Add");
    await act(async () => save.click());
    await settle(3);

    // Listed in the guide, and the decision flips the way a line comment flips it.
    expect(document.querySelector("[data-guide-global-comments]")?.textContent).toContain("Split the parser rework into two PRs.");
    expect(primaryButton()!.textContent).toContain("Send Feedback");

    await act(async () => primaryButton()!.click());
    await settle(5);
    expect(calls.feedback).toHaveLength(1);
    const posted = calls.feedback[0]!;
    expect(posted.approved).toBe(false);
    expect(posted.annotations?.find((a) => a.scope === "general")).toMatchObject({ scope: "general", filePath: "", lineStart: 0, lineEnd: 0, text: "Split the parser rework into two PRs." });
    expect(posted.feedback).toContain("## Global comments\n\nSplit the parser rework into two PRs.");
  });

  test("words selected in a chapter's text become a global comment that quotes them, survives a fold, and exports under the chapter", async () => {
    await mount(false);
    await openLiveGuide();
    const chapterText = () => document.querySelector('[data-guide-section="0"] [data-guide-prose-comments="0"]');
    const field = await selectWords(chapterText()!, "Core change.", "Core change");
    // J typed in the composer is a letter, not the guide's next-chapter key (which takes the event).
    const j = new KeyboardEvent("keydown", { key: "j", bubbles: true, cancelable: true });
    await act(async () => {
      field.dispatchEvent(j);
    });
    expect(j.defaultPrevented).toBe(false);
    await typeAndSave(field, "Which callers break?");

    const list = () => document.querySelector("[data-guide-global-comments]");
    await waitFor(() => !!list()?.querySelector("[data-guide-global-comment-quote]"), "the quote in the guide's list");
    expect(list()!.querySelector("[data-guide-global-comment-quote]")!.textContent).toBe("Core change");
    expect(list()!.textContent).toContain("Which callers break?");
    expect(chapterText()!.querySelector("mark.annotation-highlight")?.textContent).toBe("Core change");

    // Fold the chapter (tick it reviewed) and open it again: the mark is painted again.
    await act(async () => tickButtons()[0]!.click());
    await waitFor(() => chapterText() === null, "the chapter to fold");
    await act(async () => tickButtons()[0]!.click());
    await waitFor(() => !!chapterText()?.querySelector("mark.annotation-highlight"), "the mark painted again");
    expect(chapterText()!.querySelector("mark.annotation-highlight")!.textContent).toBe("Core change");

    await act(async () => primaryButton()!.click());
    await waitFor(() => calls.feedback.length === 1, "the posted feedback");
    const posted = calls.feedback[0]!;
    expect(posted.annotations?.find((a) => a.scope === "general")).toMatchObject({
      text: "Which callers break?",
      guideProse: { originalText: "Core change", chapterIndex: 0, chapter: "Core" },
    });
    expect(posted.feedback).toContain(
      `## ${GUIDE_PROSE_EXPORT_WORDS.heading}\n\n### ${GUIDE_PROSE_EXPORT_WORDS.chapter(1, "Core")}\n\n> Core change\n\nWhich callers break?`,
    );
    expect(posted.feedback).not.toContain("## Global comments");

    // The decision went: the guide's prose takes no new comment (no layer to select into, so no composer that drops the words).
    await waitFor(() => document.querySelector("[data-guide-prose-comments]") === null, "the prose layer to go");
  });

  test("two chapters with the same title keep their own marks and export headings", async () => {
    guideBody = {
      ...GUIDE,
      sections: [
        // Same title, same words: only the chapter's place tells them apart.
        { title: "Core", overview: "Core words.", diffs: [{ file: "src/a.ts" }] },
        { title: "Core", overview: "Core words.", diffs: [{ file: "src/b.ts" }, { file: "src/c.ts" }] },
      ],
    };
    await mount(false);
    await openLiveGuide();
    const textOf = (i: number) => document.querySelector(`[data-guide-section="${i}"] [data-guide-prose-comments="${i}"]`);
    await typeAndSave(await selectWords(textOf(1)!, "Core words.", "Core words"), "Why a second Core?");

    await waitFor(() => !!textOf(1)?.querySelector("mark.annotation-highlight"), "the mark in chapter 2");
    // Fold chapter 1 and open it again: it paints its own comments only.
    await act(async () => tickButtons()[0]!.click());
    await waitFor(() => textOf(0) === null, "chapter 1 to fold");
    await act(async () => tickButtons()[0]!.click());
    await waitFor(() => textOf(0) !== null, "chapter 1 to open");
    await settle(3);
    expect(textOf(0)!.querySelector("mark.annotation-highlight")).toBeNull();
    expect(textOf(1)!.querySelector("mark.annotation-highlight")!.textContent).toBe("Core words");

    await act(async () => primaryButton()!.click());
    await waitFor(() => calls.feedback.length === 1, "the posted feedback");
    const feedback = calls.feedback[0]!.feedback!;
    expect(feedback).toContain(`### ${GUIDE_PROSE_EXPORT_WORDS.chapter(2, "Core")}\n\n> Core words\n\nWhy a second Core?`);
    expect(feedback).not.toContain(`### ${GUIDE_PROSE_EXPORT_WORDS.chapter(1, "Core")}`);
  });

  test("words typed on a chapter's text survive Escape: the same words there show them again, the same words in another chapter do not", async () => {
    guideBody = {
      ...GUIDE,
      sections: [
        { title: "Core", overview: "Core words.", diffs: [{ file: "src/a.ts" }] },
        { title: "Core", overview: "Core words.", diffs: [{ file: "src/b.ts" }, { file: "src/c.ts" }] },
      ],
    };
    await mount(false);
    await openLiveGuide();
    const textOf = (i: number) => document.querySelector(`[data-guide-section="${i}"] [data-guide-prose-comments="${i}"]`);
    const escape = async (field: HTMLTextAreaElement) => {
      await act(async () => {
        field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      });
      await waitFor(() => !document.querySelector("[data-comment-popover]"), "the composer to close");
    };

    const first = await selectWords(textOf(1)!, "Core words.", "Core words");
    await typeInto(first, "Why a second Core?");
    await escape(first);

    const elsewhere = await selectWords(textOf(0)!, "Core words.", "Core words");
    expect(elsewhere.value).toBe("");
    await escape(elsewhere);

    expect((await selectWords(textOf(1)!, "Core words.", "Core words")).value).toBe("Why a second Core?");
  });

  test("a comment on the guide's text that is refused keeps its words for the next open on those words", async () => {
    let tries = 0;
    function RefusingProse() {
      const renderProse = useGuideProseRenderer([], () => {
        tries += 1;
        return false;
      }, undefined, null);
      return <>{renderProse!(<p>Core change.</p>, { kind: "chapter", index: 0, title: "Core" })}</>;
    }
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(<RefusingProse />);
    });
    const block = document.querySelector('[data-guide-prose-comments="0"]')!;

    await typeAndSave(await selectWords(block, "Core change.", "Core change"), "Which callers break?");
    expect(tries).toBe(1);
    expect(block.querySelector("mark.annotation-highlight")).toBeNull();

    expect((await selectWords(block, "Core change.", "Core change")).value).toBe("Which callers break?");
  });

  test("a comment box open on the guide's text is not drawn over a file outside the review, and comes back with its words", async () => {
    let setAway: (away: boolean) => void = () => {};
    function AwayProse() {
      const [away, set] = React.useState(false);
      setAway = set;
      const renderProse = useGuideProseRenderer([], () => true, undefined, null);
      return (
        <GuideAwayContext.Provider value={away}>
          {renderProse!(<p>Core change.</p>, { kind: "chapter", index: 0, title: "Core" })}
        </GuideAwayContext.Provider>
      );
    }
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(<AwayProse />);
    });
    const block = document.querySelector('[data-guide-prose-comments="0"]')!;
    await typeInto(await selectWords(block, "Core change.", "Core change"), "Which callers break?");

    // Left for a file outside the review: no box floats over it.
    await act(async () => setAway(true));
    expect(document.querySelector("[data-comment-popover]")).toBeNull();

    // Back: the same box, with the words typed.
    await act(async () => setAway(false));
    await waitFor(() => !!document.querySelector("[data-comment-popover] textarea"), "the box back");
    expect(document.querySelector<HTMLTextAreaElement>("[data-comment-popover] textarea")!.value).toBe("Which callers break?");
  });
});
