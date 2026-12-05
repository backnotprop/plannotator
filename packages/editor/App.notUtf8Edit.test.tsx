/**
 * A single file whose bytes are not UTF-8 (Windows-1252): the server says so
 * when it opens (`sourceSave: { enabled: false, reason: "not-utf8" }`), so
 * Edit Mode offers no Save, which could never work, and Done puts the edits in
 * the feedback as Direct Edits, the way every document that cannot be saved
 * sends them. Nothing asks the person to "Save or discard".
 *
 * Mounts the real App; /api/plan carries the capability the real shared
 * builder (`createSourceSaveCapability`) gives a real Windows-1252 file.
 */

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createSourceSaveCapability } from "@plannotator/shared/source-save-node";
import {
  resetStorageBackend,
  setStorageBackend,
  type StorageBackend,
} from "@plannotator/ui/utils/storage";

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

function seedAnnouncementsSeen(): void {
  memory.set("plannotator-look-feel-announcement-seen", "2");
  memory.set("plannotator-announce-tui-herdr-seen", "1");
  memory.set("plannotator-announce-inbox-seen", "1");
  memory.set("plannotator-vim-mode-announcement-seen", "2");
  memory.set("plannotator-plan-ai-announcement-seen", "1");
}

class SilentEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;

  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSED = 2;
  readonly readyState = SilentEventSource.OPEN;
  readonly url: string;
  readonly withCredentials = false;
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

interface FeedbackBody {
  feedback?: string;
}

let submissions: FeedbackBody[] = [];
let sourceSaves = 0;
const tempDirs: string[] = [];

function fetchFor(plan: Record<string, unknown>): typeof fetch {
  const impl = async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl = input instanceof Request ? input.url : String(input);
    if (rawUrl.startsWith("https://api.github.com/")) return new Response(null, { status: 404 });
    const url = new URL(rawUrl, "http://localhost");
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.pathname === "/api/plan") return Response.json(plan);
    if (url.pathname === "/api/ai/capabilities") return Response.json({ available: false, providers: [] });
    if (url.pathname === "/api/draft") {
      if (method === "GET") return Response.json({ error: "Not found" }, { status: 404 });
      return Response.json({ ok: true });
    }
    if (url.pathname === "/api/source/save") {
      sourceSaves += 1;
      return Response.json({ ok: false, code: "not-writable", message: "refused" }, { status: 403 });
    }
    if (url.pathname === "/api/feedback") {
      submissions.push(JSON.parse(String(init?.body ?? "{}")) as FeedbackBody);
      return Response.json({ ok: true });
    }
    return Response.json({});
  };
  // SAFETY: the app only ever calls fetch(input, init).
  return impl as unknown as typeof fetch;
}

let root: Root | null = null;
let host: HTMLElement | null = null;

async function settle(ms = 0): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

/** Writes `bytes` to a new temp file and answers /api/plan as the server does for it. */
async function mountFile(bytes: Buffer): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-not-utf8-app-"));
  tempDirs.push(dir);
  const filePath = join(dir, "harbor-notes.md");
  writeFileSync(filePath, bytes);
  setStorageBackend(memoryBackend);
  seedAnnouncementsSeen();
  globalThis.fetch = fetchFor({
    plan: bytes.toString("utf8"),
    origin: "claude-code",
    mode: "annotate",
    filePath,
    sourceSave: createSourceSaveCapability("single-file", filePath),
    sharingEnabled: false,
    serverConfig: {},
  });
  // SAFETY: the App only uses EventSource's constructor, handlers, and close.
  globalThis.EventSource = SilentEventSource as unknown as typeof EventSource;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root?.render(<App />); });
  for (let attempt = 0; attempt < 10; attempt += 1) await settle();
}

const editToggle = (): HTMLButtonElement | undefined =>
  Array.from(document.querySelectorAll<HTMLButtonElement>("button[aria-pressed]"))
    .find((button) => ["Edit", "Done", "Cancel"].includes(button.textContent?.trim() ?? ""));

/** The toolstrip's Save control: it carries a width-reserving "Saving" ghost span. */
const saveControl = (): HTMLButtonElement | undefined =>
  Array.from(document.querySelectorAll<HTMLButtonElement>("button"))
    .find((button) => button.textContent?.startsWith("Saving"));

async function typeAtEnd(text: string): Promise<void> {
  const content = document.querySelector<HTMLElement>(".cm-editor .cm-content");
  if (!content) throw new Error("CodeMirror content DOM did not render");
  // A document-changing dispatch on the mounted view (see
  // App.editModeShortcut.test.tsx for why not a DOM mutation).
  const backRef = content as unknown as {
    cmTile?: { view?: { state: { doc: { toString(): string } }; dispatch(spec: unknown): void } };
    cmView?: { view?: { state: { doc: { toString(): string } }; dispatch(spec: unknown): void } };
  };
  const view = backRef.cmTile?.view ?? backRef.cmView?.view;
  if (!view) throw new Error("EditorView not found from CodeMirror DOM back-reference");
  await act(async () => {
    view.dispatch({ changes: { from: view.state.doc.toString().length, insert: text } });
  });
  for (let attempt = 0; attempt < 10; attempt += 1) await settle();
}

// "# Harbor notes\n\nCafé “quoted”.\n" in Windows-1252.
const WINDOWS_1252 = Buffer.concat([
  Buffer.from("# Harbor notes\n\nCaf", "latin1"),
  Buffer.from([0xe9, 0x20, 0x93]),
  Buffer.from("quoted", "latin1"),
  Buffer.from([0x94, 0x2e, 0x0a]),
]);

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  globalThis.fetch = originalFetch;
  globalThis.EventSource = originalEventSource;
  if (hasDom) document.body.replaceChildren();
  submissions = [];
  sourceSaves = 0;
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  memory.clear();
  resetStorageBackend();
});

afterAll(() => {
  resetStorageBackend();
});

describe.if(hasDom)("editing a file that is not UTF-8", () => {
  test("Edit Mode has no Save, and Done sends the edits to the agent as Direct Edits", async () => {
    await mountFile(WINDOWS_1252);
    await act(async () => { editToggle()?.click(); });
    expect(document.querySelector(".cm-editor")).not.toBeNull();
    expect(saveControl()).toBeUndefined();

    await typeAtEnd("Dock B opens at nine.\n");
    expect(saveControl()).toBeUndefined();
    // Done, not a two-step Cancel: Done keeps the edits.
    expect(editToggle()?.textContent?.trim()).toBe("Done");
    await act(async () => { editToggle()?.click(); });
    for (let attempt = 0; attempt < 10; attempt += 1) await settle();
    expect(document.querySelector(".cm-editor")).toBeNull();

    const primary = document.querySelector<HTMLButtonElement>("[data-decision-primary]");
    if (!primary) throw new Error("decision control did not render");
    await act(async () => { primary.click(); });
    for (let attempt = 0; attempt < 10 && submissions.length === 0; attempt += 1) await settle(10);

    expect(document.body.textContent).not.toContain("Save or discard");
    expect(submissions).toHaveLength(1);
    const feedback = submissions[0]?.feedback ?? "";
    expect(feedback).toContain("# Direct Edits");
    expect(feedback).toContain("+Dock B opens at nine.");
    expect(sourceSaves).toBe(0);
  });

  test("a UTF-8 file keeps its Save control", async () => {
    await mountFile(Buffer.from("# Harbor notes\n\nCafé “quoted”.\n", "utf8"));
    await act(async () => { editToggle()?.click(); });
    expect(document.querySelector(".cm-editor")).not.toBeNull();
    expect(saveControl()).not.toBeUndefined();
  });
});
