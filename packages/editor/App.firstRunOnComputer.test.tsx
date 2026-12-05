/**
 * The permission-mode setup and the plan-look chooser, remembered on the computer (#1052: both came back in every
 * browser that keeps no cookies, such as Glimpse's temporary profile). DOM_TESTS=1.
 *
 * Guards, in Claude Code plan review:
 *  - a browser with no record, on a computer where a mode and a look were chosen: neither dialog shows, the saved look
 *    is used, and Approve posts the saved mode;
 *  - a browser that chose its own mode keeps it: Approve posts this browser's mode, never the computer's;
 *  - nothing chosen anywhere: the setup shows, and its Continue saves the mode for the computer;
 *  - a look saved on the computer does not hide the one-time "moved to Clean" notice of a browser that has one.
 */
import { afterEach, describe, expect, test } from "bun:test";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const hasDom = typeof document !== "undefined";

const storageModule = hasDom ? await import("@plannotator/ui/utils/storage") : null;
const configModule = hasDom ? await import("@plannotator/ui/config") : null;
const appModule = hasDom ? await import("./App") : null;
const App = appModule?.default as typeof import("./App")["default"];

const originalFetch = globalThis.fetch;
const originalEventSource = globalThis.EventSource;

// Deliberate copy pin: the setup's own heading is how this test identifies it.
const SETUP_HEADING = "New: Permission Mode Preservation";
const LOOK_DIALOG = '[aria-labelledby="plan-look-choice-title"]';
const V1_KEY = "plannotator-plan-look-choice-resolved";
const V2_KEY = "plannotator-plan-look-v2";
const GRID_KEY = "plannotator-grid-enabled";

const memory = new Map<string, string>();
const memoryBackend = {
  getItem: (key: string) => memory.get(key) ?? null,
  setItem: (key: string, value: string) => void memory.set(key, value),
  removeItem: (key: string) => void memory.delete(key),
};

/** The other one-time dialogs, seen in this browser, so only the two under test can show. */
function seedOtherDialogsSeen(): void {
  memory.set("plannotator-announce-tui-herdr-seen", "1");
  memory.set("plannotator-announce-inbox-seen", "1");
  memory.set("plannotator-vim-mode-announcement-seen", "2");
  memory.set("plannotator-plan-ai-announcement-seen", "1");
  memory.set("plannotator-announce-ask-session-seen", "1");
  memory.set("plannotator-announce-agent-tool-seen", "1");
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
  constructor(url: string | URL) { this.url = String(url); }
  addEventListener(): void {}
  close(): void {}
  dispatchEvent(): boolean { return true; }
  removeEventListener(): void {}
}

let approvals: Record<string, unknown>[] = [];
let storeWrites: Record<string, unknown>[] = [];
let root: Root | null = null;
let host: HTMLElement | null = null;

function stubFetch(serverConfig: Record<string, unknown>): typeof fetch {
  const impl = async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl = input instanceof Request ? input.url : String(input);
    if (rawUrl.startsWith("https://api.github.com/")) return new Response(null, { status: 404 });
    const url = new URL(rawUrl, "http://localhost");
    if (url.pathname === "/api/plan") {
      return Response.json({
        plan: "# Session document\n\nA paragraph to review.",
        origin: "claude-code",
        sharingEnabled: false,
        serverSession: "sess-1",
        serverConfig,
      });
    }
    if (url.pathname === "/api/ai/capabilities") return Response.json({ available: false, providers: [] });
    if (url.pathname === "/api/draft") return Response.json({ error: "Not found" }, { status: 404 });
    if (url.pathname === "/api/approve") {
      approvals.push(JSON.parse(String(init?.body ?? "{}")));
      return Response.json({ ok: true });
    }
    return Response.json({});
  };
  // SAFETY: the app only calls fetch(input, init); the double implements that.
  return impl as unknown as typeof fetch;
}

async function settle(): Promise<void> {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

async function waitFor(check: () => unknown, what: string): Promise<void> {
  for (let attempt = 0; attempt < 40 && !check(); attempt += 1) await settle();
  if (!check()) throw new Error(`timed out waiting for ${what}`);
}

const primaryButton = () => document.querySelector<HTMLButtonElement>("[data-decision-primary]");
const setupShown = () => document.body.textContent?.includes(SETUP_HEADING) ?? false;
const lookDialog = () => document.querySelector<HTMLElement>(LOOK_DIALOG);

async function mountApp(serverConfig: Record<string, unknown>): Promise<void> {
  storageModule?.setStorageBackend(memoryBackend);
  configModule?.configStore.setServerSync((payload) => { storeWrites.push(payload); });
  globalThis.fetch = stubFetch(serverConfig);
  // SAFETY: the App only uses EventSource's constructor, handlers, and close.
  globalThis.EventSource = SilentEventSource as unknown as typeof EventSource;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root?.render(<App />); });
  await waitFor(() => document.body.textContent?.includes("Session document"), "the plan");
  for (let attempt = 0; attempt < 5; attempt += 1) await settle();
}

async function approve(): Promise<Record<string, unknown>> {
  await waitFor(() => primaryButton(), "the decision control");
  await act(async () => primaryButton()!.click());
  await waitFor(() => approvals.length > 0, "approve");
  return approvals[0]!;
}

const waitForStoreWrites = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 350)); });

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  if (hasDom) document.body.replaceChildren();
  // The page's one store outlives each case: end with nothing kept for the computer, sending nowhere.
  configModule?.configStore.setServerSync(() => {});
  configModule?.configStore.set("savedPermissionMode", "");
  configModule?.configStore.set("gridEnabled", false);
  configModule?.configStore.set("firstRunSeen", {});
  await new Promise((resolve) => setTimeout(resolve, 350));
  configModule?.configStore.resetServerSync();
  globalThis.fetch = originalFetch;
  globalThis.EventSource = originalEventSource;
  storageModule?.resetStorageBackend();
  memory.clear();
  approvals = [];
  storeWrites = [];
});

describe.if(hasDom)("first-run setup remembered on the computer", () => {
  test("a browser with no record: neither dialog shows, the saved look is used, and Approve posts the saved mode", async () => {
    seedOtherDialogsSeen();
    await mountApp({ permissionMode: "bypassPermissions", displayOptions: { showGrid: true } });

    expect(setupShown()).toBe(false);
    expect(lookDialog()).toBeNull();
    expect(memory.get(GRID_KEY)).toBe("true");
    expect(memory.get(V2_KEY)).toBe("resolved");
    // The mode is not copied into this browser: it keeps following the computer's.
    expect(memory.has("plannotator-permission-mode-configured")).toBe(false);

    expect((await approve()).permissionMode).toBe("bypassPermissions");
  });

  test("a browser that chose its own mode keeps it: Approve never posts the computer's", async () => {
    seedOtherDialogsSeen();
    memory.set(V2_KEY, "resolved");
    memory.set("plannotator-permission-mode", "default");
    memory.set("plannotator-permission-mode-configured", "true");
    await mountApp({ permissionMode: "bypassPermissions" });

    expect(setupShown()).toBe(false);
    expect((await approve()).permissionMode).toBe("default");
  });

  test("nothing chosen anywhere: the setup shows, and Continue saves the mode for the computer", async () => {
    seedOtherDialogsSeen();
    memory.set(V2_KEY, "resolved");
    await mountApp({});
    expect(setupShown()).toBe(true);

    const auto = document.querySelector<HTMLInputElement>('input[name="permissionMode"][value="auto"]');
    if (!auto) throw new Error("the Auto Mode option did not render");
    await act(async () => auto.click());
    const continueButton = Array.from(document.querySelectorAll<HTMLButtonElement>("button"))
      .find((button) => button.textContent?.trim() === "Continue");
    if (!continueButton) throw new Error("Continue did not render");
    await act(async () => continueButton.click());
    await waitForStoreWrites();

    expect(setupShown()).toBe(false);
    expect(storeWrites.some((payload) => payload.permissionMode === "auto")).toBe(true);
  });

  test("nothing saved on the computer: a browser with no record still gets the look chooser", async () => {
    seedOtherDialogsSeen();
    memory.set("plannotator-permission-mode-configured", "true");
    await mountApp({});
    expect(lookDialog()?.getAttribute("data-plan-look-prompt")).toBe("first-run");
  });

  test("a look saved on the computer leaves a browser's one-time move-to-Clean notice in place", async () => {
    seedOtherDialogsSeen();
    memory.set("plannotator-permission-mode-configured", "true");
    memory.set(V1_KEY, "true");
    memory.set(GRID_KEY, "true");
    await mountApp({ displayOptions: { showGrid: false } });
    expect(lookDialog()?.getAttribute("data-plan-look-prompt")).toBe("moved");
  });
});
