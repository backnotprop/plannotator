/**
 * Rendering-neutrality contract for the HTML viewer (see srcdoc.ts).
 *
 * Arbitrary customer HTML must render exactly as in a plain browser tab: the
 * viewer writes NOTHING into the document's namespace — no bare CSS custom
 * properties (a host `--muted` clobbering an author `--muted` visibly corrupts
 * documents), no `color-scheme`, no root classes, no styling of author
 * elements on screen. Print-only pagination defaults are the exception.
 * Host tokens travel only under the viewer-owned `--pn-*` prefix
 * unless the document opts in via <meta name="plannotator-theme" content="host">.
 *
 * These tests are the mutation guard: reintroducing any bare-token injection
 * for non-opted-in documents must go red here.
 */
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { parseHtmlElementContext, parseHtmlDisplayedContextAttributes } from "@plannotator/core/html-anchor";
import { exportAnnotations, exportAnnotationEntry } from "../../utils/parser";
import { parseBridgeMessage } from "./useHtmlAnnotation";
import { ANNOTATION_HIGHLIGHT_CSS, BRIDGE_SCRIPT } from "./bridge-script";
import {
  DIFF_HIGHLIGHT_CSS,
  SELF_CONTAINED_CSP,
  applySelfContainedPolicy,
  buildSrcdocInjection,
  buildThemeTokenPayload,
  NO_NETWORK_CSP_META,
  hasHostThemeOptIn,
  hasNoNetworkMarker,
  injectIntoHead,
  injectLinkGuard,
  injectNoNetworkCsp,
  injectPrintDefaults,
  injectSandboxShim,
} from "./srcdoc";
import { linkGuardScriptTag } from "./linkGuard";

const HOST_TOKENS = {
  "--background": "oklch(0.15 0.02 260)",
  "--muted": "oklch(0.26 0.02 260)",
  "--border": "oklch(0.35 0.02 260)",
  "--destructive": "oklch(0.65 0.20 25)",
  "--focus-highlight": "#4493f8",
};

/** Matches a bare (non --pn-) custom-property declaration like `--muted:`. */
const BARE_TOKEN_DECL = /(^|[^-\w])--(?!pn-)[\w-]+\s*:/m;

describe("buildThemeTokenPayload", () => {
  test("default (arbitrary document): every pushed property is --pn- prefixed", () => {
    const payload = buildThemeTokenPayload(HOST_TOKENS, false);
    expect(Object.keys(payload).length).toBe(Object.keys(HOST_TOKENS).length);
    for (const key of Object.keys(payload)) {
      expect(key.startsWith("--pn-")).toBe(true);
    }
    expect(payload["--pn-muted"]).toBe(HOST_TOKENS["--muted"]);
    expect(payload["--muted"]).toBeUndefined();
  });

  test("host-theme opt-in: bare tokens ride along with the --pn- set", () => {
    const payload = buildThemeTokenPayload(HOST_TOKENS, true);
    expect(payload["--muted"]).toBe(HOST_TOKENS["--muted"]);
    expect(payload["--pn-muted"]).toBe(HOST_TOKENS["--muted"]);
  });
});

describe("buildSrcdocInjection", () => {
  const base = { tokens: HOST_TOKENS, isLight: true, hostTheme: false, diffActive: false };

  test("arbitrary document: no bare custom-property declarations reach the doc", () => {
    const injection = buildSrcdocInjection(base);
    const [themeBlock] = injection.split(ANNOTATION_HIGHLIGHT_CSS);
    expect(themeBlock).toContain("--pn-muted:");
    expect(BARE_TOKEN_DECL.test(themeBlock!.replace(/--pn-[\w-]+\s*:/g, ""))).toBe(false);
  });

  test("arbitrary document: no color-scheme injection in either host theme", () => {
    expect(buildSrcdocInjection({ ...base, isLight: true })).not.toContain("color-scheme");
    expect(buildSrcdocInjection({ ...base, isLight: false })).not.toContain("color-scheme");
  });

  test("host-theme opt-in: bare tokens and symmetric color-scheme are injected", () => {
    const light = buildSrcdocInjection({ ...base, hostTheme: true, isLight: true });
    expect(light).toContain("--muted:");
    expect(light).toContain("color-scheme: light");
    const dark = buildSrcdocInjection({ ...base, hostTheme: true, isLight: false });
    expect(dark).toContain("color-scheme: dark");
  });

  test("diff CSS is absent on plain renders and scoped when active", () => {
    expect(buildSrcdocInjection(base)).not.toContain("plannotator-diff");
    const active = buildSrcdocInjection({ ...base, diffActive: true });
    expect(active).toContain(DIFF_HIGHLIGHT_CSS);
    // Scoped to diff-generated markup only — never bare ins/del selectors that
    // would restyle author elements.
    expect(DIFF_HIGHLIGHT_CSS).toContain("ins.plannotator-diff");
    expect(DIFF_HIGHLIGHT_CSS).toContain("del.plannotator-diff");
    expect(/(^|[}\s;])(ins|del)\s*\{/.test(DIFF_HIGHLIGHT_CSS)).toBe(false);
  });
});

describe("viewer CSS/script namespace", () => {
  test("annotation CSS reads only --pn- variables", () => {
    expect(ANNOTATION_HIGHLIGHT_CSS).toContain("var(--pn-");
    expect(/var\(--(?!pn-)/.test(ANNOTATION_HIGHLIGHT_CSS)).toBe(false);
    expect(ANNOTATION_HIGHLIGHT_CSS).toContain("[data-plannotator-vim-reticle]");
    expect(ANNOTATION_HIGHLIGHT_CSS).toContain("@media (prefers-reduced-motion: reduce)");
    expect(BRIDGE_SCRIPT).toContain("return 'PREVIOUS BLOCK'");
    expect(BRIDGE_SCRIPT).toContain("return 'NEXT BLOCK'");
    expect(BRIDGE_SCRIPT).toContain("return 'SWAPPED ENDS'");
  });

  test("bridge script reads only --pn- variables and guards bare writes", () => {
    expect(/var\(--(?!pn-)/.test(BRIDGE_SCRIPT)).toBe(false);
    // The theme handler's non-opt-in guard: only --pn-* may be set on the root.
    expect(BRIDGE_SCRIPT).toContain("key.indexOf('--pn-') !== 0");
  });
});

describe("hasHostThemeOptIn", () => {
  test("detects the meta tag across attribute order and quoting", () => {
    expect(
      hasHostThemeOptIn('<head><meta name="plannotator-theme" content="host"></head>'),
    ).toBe(true);
    expect(
      hasHostThemeOptIn("<head><meta content='host' name='plannotator-theme'/></head>"),
    ).toBe(true);
    expect(hasHostThemeOptIn("<head><meta name=plannotator-theme content=host></head>")).toBe(
      true,
    );
  });

  test("does not trigger on absent, foreign, or mismatched metas", () => {
    expect(hasHostThemeOptIn("<html><body><p>hi</p></body></html>")).toBe(false);
    expect(hasHostThemeOptIn('<meta name="viewport" content="host">')).toBe(false);
    expect(hasHostThemeOptIn('<meta name="plannotator-theme" content="self">')).toBe(false);
  });
});

// The link guard (linkGuard.ts) must run before every script in the document,
// a page's own head script included: it owns the only port the host takes
// links on, and a script before it could take that port.
describe("link guard placement", () => {
  const KEY = "0123456789abcdef0123456789abcdef";
  const GUARD = linkGuardScriptTag(KEY);
  const INJECTION = "<style></style><script>bridge()</script>";

  // Placement read by a spec parser, page tricks included: packages/shared/link-guard-placement.test.ts.
  test("right after the doctype: before the sandbox shim, the page's head script and the bridge", () => {
    const page = `<!DOCTYPE html><html><head><script>window.headScript = 1</script></head><body></body></html>`;
    const out = injectLinkGuard(injectSandboxShim(injectIntoHead(page, INJECTION)), KEY);
    const at = out.indexOf(GUARD);
    expect(out.startsWith(`<!DOCTYPE html>${GUARD}<html><head>`)).toBe(true);
    expect(at).toBeLessThan(out.indexOf("plannotatorSandboxShim"));
    expect(at).toBeLessThan(out.indexOf("window.headScript"));
    expect(at).toBeLessThan(out.indexOf("bridge()"));
  });

  test("a script ahead of <head>, or no <head> at all: still first", () => {
    const early = injectLinkGuard(`<!doctype html><script>window.early = 1</script><html><head></head></html>`, KEY);
    expect(early.indexOf(GUARD)).toBe("<!doctype html>".length);
    const bare = injectLinkGuard(`<p>hi</p><script>window.late = 1</script>`, KEY);
    expect(bare.startsWith(GUARD)).toBe(true);
  });

  test("a marked page keeps its policy first, then the guard", () => {
    const out = injectNoNetworkCsp(injectLinkGuard(`<!DOCTYPE html><html><head><script>fetch("/x")</script></head></html>`, KEY));
    expect(out.indexOf(NO_NETWORK_CSP_META)).toBe("<!DOCTYPE html>".length);
    expect(out.indexOf(NO_NETWORK_CSP_META)).toBeLessThan(out.indexOf(GUARD));
    expect(out.indexOf(GUARD)).toBeLessThan(out.indexOf('fetch("/x")'));
  });
});

// A document its server opened outside the session's roots carries the
// no-network marker (packages/shared HTML_NO_NETWORK_MARKER); the srcdoc then
// starts with `connect-src 'none'`, ahead of every page script.
describe("no-network documents", () => {
  const MARKER = '<meta name="plannotator-network" content="none">';
  const INJECTION = "<style></style><script>bridge()</script>";

  test("the marker is read across attribute order and quoting, wherever the page put text around it", () => {
    expect(hasNoNetworkMarker(`<!DOCTYPE html><html><head>${MARKER}</head></html>`)).toBe(true);
    expect(hasNoNetworkMarker("<meta content='none' name='plannotator-network'/>")).toBe(true);
    expect(hasNoNetworkMarker("<meta name=plannotator-network content=none>")).toBe(true);
    // Inside a comment or a script string the page opened before it: still read.
    expect(hasNoNetworkMarker(`<!-- ${MARKER} -->`)).toBe(true);
    expect(hasNoNetworkMarker(`<script>var s = "${MARKER.replace(/"/g, "'")}";</script>`)).toBe(true);
  });

  test("no marker, another name or another value: no policy", () => {
    expect(hasNoNetworkMarker("<!DOCTYPE html><html><body><p>hi</p></body></html>")).toBe(false);
    expect(hasNoNetworkMarker('<meta name="plannotator-theme" content="none">')).toBe(false);
    expect(hasNoNetworkMarker('<meta name="plannotator-network" content="all">')).toBe(false);
  });

  test("the policy goes right after the doctype, before any page script", () => {
    const page = `<!DOCTYPE html><html lang="en"><head><script>fetch("/x")</script></head><body></body></html>`;
    const out = injectNoNetworkCsp(page);
    expect(out.startsWith(`<!DOCTYPE html>${NO_NETWORK_CSP_META}<html lang="en">`)).toBe(true);
    expect(out.indexOf(NO_NETWORK_CSP_META)).toBeLessThan(out.indexOf("<script>"));
    expect(NO_NETWORK_CSP_META).toContain(`content="connect-src 'none'"`);
  });

  test("comments and a BOM before the doctype stay before it; no doctype puts the policy first", () => {
    expect(injectNoNetworkCsp("\uFEFF <!-- built --> <!doctype html><p>x</p>"))
      .toBe(`\uFEFF <!-- built --> <!doctype html>${NO_NETWORK_CSP_META}<p>x</p>`);
    expect(injectNoNetworkCsp("<script>fetch('/x')</script><p>x</p>"))
      .toBe(`${NO_NETWORK_CSP_META}<script>fetch('/x')</script><p>x</p>`);
    // A "</head>" in an early script string does not move it.
    const tricky = `<!DOCTYPE html><html><head><script>var s = "</head>"; fetch("/x")</script></head></html>`;
    expect(injectNoNetworkCsp(tricky).indexOf(NO_NETWORK_CSP_META)).toBe("<!DOCTYPE html>".length);
  });

  test("a </head> written inside the page's own script is not the splice point", () => {
    const script = `<script>const wrap = "<html><head></head><body>";</script>`;
    const page = `<!DOCTYPE html><html><head>${script}</head><body></body></html>`;
    expect(injectIntoHead(page, INJECTION)).toBe(`<!DOCTYPE html><html><head>${script}${INJECTION}</head><body></body></html>`);
  });

  test("the page's own CSP is still removed, and the viewer's survives the head injection", () => {
    const page = `<!DOCTYPE html><html><head>${MARKER}<meta http-equiv="Content-Security-Policy" content="default-src 'none'"></head><body></body></html>`;
    const out = injectNoNetworkCsp(injectIntoHead(page, INJECTION));
    expect(out).not.toContain("default-src 'none'");
    expect(out.split("Content-Security-Policy").length - 1).toBe(1);
    expect(out).toContain(NO_NETWORK_CSP_META);
    expect(out).toContain(INJECTION);
  });
});

// Exercises the real bridge theme handler (the inline-setProperty site): on a
// host theme flip, nothing may land on the author's documentElement except
// --pn-* properties — no bare tokens, no `light` class — unless the document
// opted in to host theming. Requires DOM_TESTS=1 (happy-dom preload).
const hasDom = typeof document !== "undefined";
describe.if(hasDom)("bridge theme handler (DOM)", () => {
  function bridgeMessageData(event: MessageEvent): Record<string, unknown> | null {
    if (!event.data || typeof event.data !== "object") return null;
    return event.data instanceof Object
      ? Object.fromEntries(Object.entries(event.data))
      : null;
  }

  /** The bridge's page MutationObservers, captured at load: callback plus
   * every observe() target. happy-dom stops delivering mutation records once
   * the overlay host holds an SVG marker button (environment bug — see
   * bumpDomGeneration), so observer-scope tests assert the observed target
   * and drive the captured callback with synthetic records directly. */
  /**
   * The link guard the bridge hands a followed click to (linkGuard.ts; tested
   * in linkGuard.test.ts). Here a recorder stands in for it, installed before
   * the bridge runs as the inline guard is: what the bridge decides to follow.
   */
  const guardFollows: Array<Record<string, unknown>> = [];
  const guardKinds: string[] = [];
  const capturedObservers: Array<{
    callback: (mutations: MutationRecord[], observer: MutationObserver) => void;
    targets: Node[];
  }> = [];

  beforeAll(() => {
    const RealMutationObserver = globalThis.MutationObserver;
    (globalThis as unknown as { MutationObserver: unknown }).MutationObserver =
      class CapturingMutationObserver extends RealMutationObserver {
        private readonly entry: { callback: MutationCallback; targets: Node[] };
        constructor(callback: MutationCallback) {
          super(callback);
          this.entry = { callback, targets: [] };
          capturedObservers.push(this.entry as (typeof capturedObservers)[number]);
        }
        override observe(target: Node, options?: MutationObserverInit) {
          this.entry.targets.push(target);
          super.observe(target, options);
        }
      };
    Object.defineProperty(window, "__plannotatorLinkGuard", {
      configurable: true,
      value: {
        follow: (kind: string, msg: Record<string, unknown>) => {
          guardKinds.push(kind);
          guardFollows.push({ ...msg });
          return true;
        },
      },
    });
    try {
      new Function(BRIDGE_SCRIPT)();
    } finally {
      (globalThis as unknown as { MutationObserver: unknown }).MutationObserver =
        RealMutationObserver;
    }
  });

  /** Deliver synthetic mutation records straight to the bridge's page
   * observer (bypassing happy-dom's broken delivery). */
  function deliverPageMutations(records: Array<Partial<MutationRecord>>) {
    const observer = capturedObservers[0];
    if (!observer) throw new Error("bridge page observer was not captured");
    observer.callback(records as MutationRecord[], null as unknown as MutationObserver);
  }

  function postBridge(data: Record<string, unknown>) {
    window.dispatchEvent(
      new MessageEvent("message", {
        data,
        source: window,
      }),
    );
  }

  test("print requests run only for messages from the parent", () => {
    const originalPrint = window.print;
    let prints = 0;
    window.print = () => { prints += 1; };
    try {
      window.dispatchEvent(new MessageEvent("message", {
        data: { type: "plannotator-bridge-print" },
        source: null,
      }));
      expect(prints).toBe(0);
      postBridge({ type: "plannotator-bridge-print" });
      expect(prints).toBe(1);
    } finally {
      window.print = originalPrint;
    }
  });

  /** find-and-mark renders through the rAF-coalesced overlay scheduler (a
   * batch restore renders once instead of once per annotation); happy-dom's
   * requestAnimationFrame is setImmediate-backed, so yielding one macrotask
   * turn (the suite's standard flush) settles the pending overlay render. */
  const flushOverlay = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  /** Poll until `probe` returns a value, up to 2 s. For what lands after the
   * bridge's selection debounce or a queued postMessage: a fixed sleep there
   * is too short on a loaded CI runner. */
  async function waitUntil<T>(what: string, probe: () => T | null | undefined | false): Promise<T> {
    const deadline = Date.now() + 2_000;
    for (;;) {
      const value = probe();
      if (value) return value;
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  /** Failed dead-target searches also carry a wall-clock backoff (300ms
   * doubling to a 5s cap) on top of the generation gate. Tests asserting
   * legitimate recovery after a new generation jump the bridge's monotonic
   * clock (performance.now) past the cap instead of sleeping. */
  let monotonicOffsetMs = 0;
  beforeAll(() => {
    const realNow = performance.now.bind(performance);
    performance.now = () => realNow() + monotonicOffsetMs;
  });
  function advancePastDeadSearchBackoff() {
    monotonicOffsetMs += 6000;
  }

  // --- Annotation overlay helpers -------------------------------------------
  // Committed annotation visuals live in a shadow-rooted overlay host on the
  // root element; nothing annotation-related is written into the page's DOM.

  function overlayHost(): HTMLElement | null {
    return document.querySelector<HTMLElement>("[data-plannotator-overlay-host]");
  }

  function overlayRoot(): ParentNode | null {
    const host = overlayHost();
    if (!host) return null;
    return host.shadowRoot ?? host;
  }

  function allMarkers(): HTMLButtonElement[] {
    const root = overlayRoot();
    if (!root) return [];
    return Array.from(root.querySelectorAll<HTMLButtonElement>("button[data-plannotator-marker]"));
  }

  function visibleMarkers(): HTMLButtonElement[] {
    return allMarkers().filter((b) => b.style.display !== "none");
  }

  function markersFor(id: string): HTMLButtonElement[] {
    return visibleMarkers().filter((b) => b.getAttribute("data-annotation-id") === id);
  }

  function markerNumber(button: HTMLButtonElement): string {
    return button.querySelector(".pn-marker-num")?.textContent ?? "";
  }

  function visibleHighlights(cls?: string): HTMLElement[] {
    const root = overlayRoot();
    if (!root) return [];
    const selector = cls ? `.pn-hl.${cls}` : ".pn-hl";
    return Array.from(root.querySelectorAll<HTMLElement>(selector)).filter(
      (el) => el.style.display !== "none",
    );
  }

  /** Committed range targets for one annotation id (cloned), via the
   * bridge's test-only introspection hook. Range EXTENT — which exact text a
   * committed annotation binds — has no other observable in the overlay
   * model (happy-dom lays nothing out, so highlight geometry is all 0x0). */
  function committedRanges(id: string): Range[] {
    const internals = (window as unknown as {
      __plannotatorBridgeInternals?: { committedRanges: (annId: string) => Range[] };
    }).__plannotatorBridgeInternals;
    return internals ? internals.committedRanges(id) : [];
  }

  /** Record every element scrollIntoView lands on across one action. */
  function collectScrollTargets(action: () => void): Element[] {
    const scrolled: Element[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    try {
      action();
    } finally {
      Element.prototype.scrollIntoView = original;
    }
    return scrolled;
  }

  test("author root only receives --pn-* on theme flip; opt-in restores bare push", () => {
    const root = document.documentElement;

    postBridge({
      type: "plannotator-bridge-theme",
      tokens: { "--pn-muted": "red", "--muted": "blue" },
      isLight: true,
      hostTheme: false,
    });
    expect(root.style.getPropertyValue("--pn-muted")).toBe("red");
    expect(root.style.getPropertyValue("--muted")).toBe("");
    expect(root.classList.contains("light")).toBe(false);

    postBridge({
      type: "plannotator-bridge-theme",
      tokens: { "--pn-muted": "red", "--muted": "blue" },
      isLight: true,
      hostTheme: true,
    });
    expect(root.style.getPropertyValue("--muted")).toBe("blue");
    expect(root.classList.contains("light")).toBe(true);

    root.style.removeProperty("--pn-muted");
    root.style.removeProperty("--muted");
    root.classList.remove("light");
  });

  test("Vim navigation is block-first, focus-safe, and posts through the normal selection protocol", async () => {
    document.body.innerHTML = [
      "<h1>Keyboard document</h1>",
      "<p>First paragraph</p>",
      "<p>Second paragraph</p>",
      '<a href="#destination">Native link</a>',
      '<input value="native typing">',
    ].join("");

    postBridge({
      type: "plannotator-bridge-set-input-method",
      method: "pinpoint",
    });
    postBridge({
      type: "plannotator-bridge-set-vim-mode",
      enabled: false,
    });

    const disabledMove = new KeyboardEvent("keydown", {
      key: "j",
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(disabledMove);
    expect(disabledMove.defaultPrevented).toBe(false);
    expect(document.querySelector("[data-plannotator-vim-badge]")).toBeNull();

    postBridge({
      type: "plannotator-bridge-set-vim-mode",
      enabled: true,
    });
    postBridge({
      type: "plannotator-bridge-focus-vim",
    });
    expect(document.body.getAttribute("tabindex")).toBe("-1");
    expect(document.body.hasAttribute("data-plannotator-vim-focus-owner")).toBe(true);
    const initial = document.querySelector(".plannotator-pinpoint-hover");
    expect(initial?.textContent).toBe("Keyboard document");
    expect(document.querySelector("[data-plannotator-vim-badge]")?.textContent)
      .toBe("BLOCK · PINPOINT");

    const tab = new KeyboardEvent("keydown", {
      key: "Tab",
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(false);
    expect(document.querySelector(".plannotator-pinpoint-hover")?.textContent)
      .toBe("Keyboard document");

    const move = new KeyboardEvent("keydown", {
      key: "j",
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(move);
    expect(move.defaultPrevented).toBe(true);
    expect(document.querySelector(".plannotator-pinpoint-hover")?.textContent)
      .toBe("First paragraph");

    const bridgeMessages: Array<Record<string, unknown>> = [];
    const capture = (event: MessageEvent) => {
      const data = bridgeMessageData(event);
      if (data?.type === "plannotator-bridge-selection") bridgeMessages.push(data);
    };
    window.addEventListener("message", capture);
    const comment = new KeyboardEvent("keydown", {
      key: "c",
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(comment);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    window.removeEventListener("message", capture);
    expect(comment.defaultPrevented).toBe(true);
    expect(bridgeMessages.at(-1)).toMatchObject({
      type: "plannotator-bridge-selection",
      text: "First paragraph",
      modeOverride: "comment",
    });

    const input = document.querySelector<HTMLInputElement>("input");
    if (!input) throw new Error("Missing bridge input fixture");
    const typing = new KeyboardEvent("keydown", {
      key: "d",
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(typing);
    expect(typing.defaultPrevented).toBe(false);

    const link = document.querySelector<HTMLAnchorElement>("a");
    if (!link) throw new Error("Missing bridge link fixture");
    const activateLink = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    });
    link.dispatchEvent(activateLink);
    expect(activateLink.defaultPrevented).toBe(false);

    postBridge({
      type: "plannotator-bridge-cancel-selection",
    });
    document.body.innerHTML = [
      "<table><tbody>",
      "<tr><td>A1</td><td>A2</td></tr>",
      "<tr><td>B1</td><td>B2</td></tr>",
      "</tbody></table>",
      "<p>After table</p>",
    ].join("");
    postBridge({
      type: "plannotator-bridge-set-input-method",
      method: "pinpoint",
    });
    for (const key of ["l", "l"]) {
      document.body.dispatchEvent(new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
      }));
    }
    const a1 = document.querySelector(".plannotator-pinpoint-hover");
    expect(a1?.tagName).toBe("TD");
    expect(a1?.textContent).toBe("A1");
    document.body.dispatchEvent(new KeyboardEvent("keydown", {
      key: "j",
      bubbles: true,
      cancelable: true,
    }));
    expect(document.querySelector(".plannotator-pinpoint-hover")?.textContent).toBe("A2");
    document.body.dispatchEvent(new KeyboardEvent("keydown", {
      key: "h",
      bubbles: true,
      cancelable: true,
    }));
    expect(document.querySelector(".plannotator-pinpoint-hover")?.tagName).toBe("TR");
    document.body.dispatchEvent(new KeyboardEvent("keydown", {
      key: "j",
      bubbles: true,
      cancelable: true,
    }));
    expect(document.querySelector(".plannotator-pinpoint-hover")?.textContent).toBe("B1B2");
    document.body.dispatchEvent(new KeyboardEvent("keydown", {
      key: "h",
      bubbles: true,
      cancelable: true,
    }));
    expect(document.querySelector(".plannotator-pinpoint-hover")?.tagName).toBe("TABLE");
    document.body.dispatchEvent(new KeyboardEvent("keydown", {
      key: "j",
      bubbles: true,
      cancelable: true,
    }));
    expect(document.querySelector(".plannotator-pinpoint-hover")?.textContent)
      .toBe("After table");

    postBridge({
      type: "plannotator-bridge-set-vim-mode",
      enabled: false,
    });
    document.body.innerHTML = "<p>Alpha <strong>bravo</strong> charlie</p>";
    postBridge({
      type: "plannotator-bridge-set-vim-mode",
      enabled: true,
    });
    postBridge({
      type: "plannotator-bridge-focus-vim",
    });
    document.body.dispatchEvent(new KeyboardEvent("keydown", {
      key: "l",
      bubbles: true,
      cancelable: true,
    }));
    expect(document.querySelector(".plannotator-pinpoint-hover")?.tagName).toBe("STRONG");
    document.body.dispatchEvent(new KeyboardEvent("keydown", {
      key: "v",
      bubbles: true,
      cancelable: true,
    }));
    for (const key of ["w", "e"]) {
      document.body.dispatchEvent(new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
      }));
      expect(window.getSelection()?.toString()).toBe("bravo");
    }

    postBridge({
      type: "plannotator-bridge-set-vim-mode",
      enabled: false,
    });
    document.body.innerHTML = "<p>Alpha bravo charlie</p>";
    postBridge({
      type: "plannotator-bridge-set-input-method",
      method: "drag",
    });
    postBridge({
      type: "plannotator-bridge-set-vim-mode",
      enabled: true,
    });
    postBridge({
      type: "plannotator-bridge-focus-vim",
    });
    const visual = new KeyboardEvent("keydown", {
      key: "v",
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(visual);
    const word = new KeyboardEvent("keydown", {
      key: "w",
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(word);
    expect(window.getSelection()?.toString()).toBe("Alpha ");
    const action = new KeyboardEvent("keydown", {
      key: " ",
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(action);
    expect(document.querySelector("[data-plannotator-vim-badge]")?.textContent)
      .toBe("ACTION · SELECT");

    postBridge({
      type: "plannotator-bridge-cancel-selection",
    });
    expect(document.querySelector("[data-plannotator-vim-badge]")?.textContent)
      .toBe("VISUAL · SELECT");
    expect(window.getSelection()?.toString()).toBe("Alpha ");

    postBridge({
      type: "plannotator-bridge-set-vim-mode",
      enabled: false,
    });
    document.body.innerHTML = "<p>Collapsed text target</p>";
    postBridge({
      type: "plannotator-bridge-set-vim-mode",
      enabled: true,
    });
    postBridge({
      type: "plannotator-bridge-focus-vim",
    });
    document.body.dispatchEvent(new KeyboardEvent("keydown", {
      key: "l",
      bubbles: true,
      cancelable: true,
    }));
    const collapsedAction = new KeyboardEvent("keydown", {
      key: "c",
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(collapsedAction);
    expect(collapsedAction.defaultPrevented).toBe(false);
    const collapsedCopy = new KeyboardEvent("keydown", {
      key: "y",
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(collapsedCopy);
    expect(collapsedCopy.defaultPrevented).toBe(false);
    expect(document.querySelector("[data-plannotator-vim-badge]")?.textContent)
      .toBe("NORMAL · SELECT");
    document.body.dispatchEvent(new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    }));
    document.body.dispatchEvent(new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    }));
    const inactiveEscape = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(inactiveEscape);
    expect(inactiveEscape.defaultPrevented).toBe(false);

    postBridge({
      type: "plannotator-bridge-set-vim-mode",
      enabled: false,
    });
    document.body.innerHTML = "<p>Block one</p><p>Block two</p>";
    postBridge({
      type: "plannotator-bridge-set-vim-mode",
      enabled: true,
    });
    postBridge({
      type: "plannotator-bridge-focus-vim",
    });
    for (const key of ["V", "j"]) {
      document.body.dispatchEvent(new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
      }));
    }
    expect(window.getSelection()?.toString()).toContain("Block two");
    document.body.dispatchEvent(new KeyboardEvent("keydown", {
      key: "k",
      bubbles: true,
      cancelable: true,
    }));
    expect(window.getSelection()?.toString()).toBe("Block one");

    postBridge({
      type: "plannotator-bridge-set-vim-mode",
      enabled: false,
    });
    expect(document.body.hasAttribute("tabindex")).toBe(false);
    document.body.replaceChildren();
  });

  test("a Vim comment carries the root labels only once the parent configured them", async () => {
    const root = document.documentElement;
    root.setAttribute("data-demo-state", "keyboard");
    const selections: Array<Record<string, unknown>> = [];
    const capture = (event: MessageEvent) => {
      const data = bridgeMessageData(event);
      if (data?.type === "plannotator-bridge-selection") selections.push(data);
    };
    // A fresh Vim session on the same fixture for each press.
    const commentOnFirstParagraph = async () => {
      postBridge({ type: "plannotator-bridge-set-vim-mode", enabled: false });
      document.body.innerHTML = "<h1>Keyboard document</h1><p>First paragraph</p>";
      postBridge({ type: "plannotator-bridge-set-input-method", method: "pinpoint" });
      postBridge({ type: "plannotator-bridge-set-vim-mode", enabled: true });
      postBridge({ type: "plannotator-bridge-focus-vim" });
      for (const key of ["j", "c"]) {
        document.body.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      postBridge({ type: "plannotator-bridge-cancel-selection" });
      return selections.at(-1);
    };
    window.addEventListener("message", capture);
    try {
      // Not configured (every Plannotator screen): the attribute is on the page, the message has no snapshot.
      const unconfigured = await commentOnFirstParagraph();
      expect(unconfigured).toMatchObject({ text: "First paragraph", modeOverride: "comment" });
      expect(unconfigured).not.toHaveProperty("displayedContext");
      postBridge({
        type: "plannotator-bridge-set-displayed-context",
        attributes: [{ key: "state", attribute: "data-demo-state" }],
      });
      const configured = await commentOnFirstParagraph();
      expect(configured).toMatchObject({
        text: "First paragraph",
        modeOverride: "comment",
        displayedContext: { entries: [{ key: "state", value: "keyboard" }] },
      });
    } finally {
      window.removeEventListener("message", capture);
      postBridge({ type: "plannotator-bridge-set-displayed-context", attributes: [] });
      postBridge({ type: "plannotator-bridge-set-vim-mode", enabled: false });
      root.removeAttribute("data-demo-state");
      document.body.replaceChildren();
    }
  });

  test("Vim HUD mode suppresses the iframe badge and emits handled command DTOs", async () => {
    document.body.innerHTML = "<h1>First block</h1><p>Second block</p>";
    const hudMessages: Array<Record<string, unknown>> = [];
    const capture = (event: MessageEvent) => {
      const data = bridgeMessageData(event);
      if (
        data
        && [
          "plannotator-bridge-vim-command",
          "plannotator-bridge-vim-state",
          "plannotator-bridge-vim-help",
        ]
          .includes(typeof data.type === "string" ? data.type : "")
      ) {
        hudMessages.push(data);
      }
    };
    window.addEventListener("message", capture);

    postBridge({
      type: "plannotator-bridge-set-vim-mode",
      enabled: true,
      hudEnabled: false,
    });
    postBridge({ type: "plannotator-bridge-focus-vim" });
    document.body.dispatchEvent(new KeyboardEvent("keydown", {
      key: "j",
      bubbles: true,
      cancelable: true,
    }));
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(hudMessages).toEqual([]);
    expect(document.querySelector("[data-plannotator-vim-badge]")).not.toBeNull();

    postBridge({
      type: "plannotator-bridge-set-vim-mode",
      enabled: false,
    });
    document.body.innerHTML = "<h1>First block</h1><p>Second block</p>";
    postBridge({
      type: "plannotator-bridge-set-input-method",
      method: "pinpoint",
    });
    postBridge({
      type: "plannotator-bridge-set-vim-mode",
      enabled: true,
      hudEnabled: true,
    });
    postBridge({ type: "plannotator-bridge-focus-vim" });
    document.body.dispatchEvent(new KeyboardEvent("keydown", {
      key: "j",
      bubbles: true,
      cancelable: true,
    }));
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    expect(document.querySelector("[data-plannotator-vim-badge]")).toBeNull();
    expect(hudMessages).toContainEqual({
      type: "plannotator-bridge-vim-state",
      phase: "block",
    });
    expect(hudMessages).toContainEqual({
      type: "plannotator-bridge-vim-command",
      actionId: "moveDown",
      key: "j",
      context: "block",
    });
    const reticle = document.querySelector<HTMLElement>(
      "[data-plannotator-vim-reticle]",
    );
    expect(reticle).not.toBeNull();
    expect(reticle?.dataset.vimTargetPhase).toBe("block");
    expect(reticle?.dataset.vimTargetLabel).toBe("BLOCK · PARAGRAPH");
    expect(reticle?.querySelectorAll("[data-vim-reticle-corner]")).toHaveLength(4);
    expect(document.querySelector(".plannotator-pinpoint-hover")).toBeNull();

    document.body.dispatchEvent(new KeyboardEvent("keydown", {
      key: "?",
      bubbles: true,
      cancelable: true,
    }));
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(hudMessages).toContainEqual({
      type: "plannotator-bridge-vim-help",
      open: true,
    });
    expect(document.querySelector("[data-plannotator-vim-help]")).toBeNull();

    postBridge({
      type: "plannotator-bridge-set-vim-help",
      open: false,
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(hudMessages).toContainEqual({
      type: "plannotator-bridge-vim-help",
      open: false,
    });

    document.body.dispatchEvent(new KeyboardEvent("keydown", {
      key: "l",
      bubbles: true,
      cancelable: true,
    }));
    expect(reticle?.dataset.vimTargetPhase).toBe("text");
    expect(reticle?.dataset.vimTargetLabel).toBe("CURSOR · INLINE TEXT");

    for (const key of ["v", "e"]) {
      document.body.dispatchEvent(new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
      }));
    }
    expect(reticle?.dataset.vimTargetPhase).toBe("visual");
    expect(reticle?.dataset.vimTargetLabel).toBe("VISUAL · EXACT TOKEN");

    postBridge({
      type: "plannotator-bridge-set-vim-mode",
      enabled: false,
    });
    window.removeEventListener("message", capture);
    document.body.replaceChildren();
  });

  test("routes Vim yank text to the trusted parent without sandbox clipboard access", async () => {
    document.body.innerHTML = "<h1>Keyboard review fixture</h1><p>After</p>";
    const copyMessages: Array<Record<string, unknown>> = [];
    const capture = (event: MessageEvent) => {
      const data = bridgeMessageData(event);
      if (data?.type === "plannotator-bridge-vim-copy") {
        copyMessages.push(data);
      }
    };
    window.addEventListener("message", capture);

    postBridge({
      type: "plannotator-bridge-set-vim-mode",
      enabled: true,
      hudEnabled: true,
    });
    postBridge({ type: "plannotator-bridge-focus-vim" });
    for (const key of ["V", "y"]) {
      document.body.dispatchEvent(new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
      }));
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    window.removeEventListener("message", capture);

    expect(copyMessages).toContainEqual({
      type: "plannotator-bridge-vim-copy",
      text: "Keyboard review fixture",
    });
    const reticle = document.querySelector<HTMLElement>(
      "[data-plannotator-vim-reticle]",
    );
    expect(reticle?.dataset.vimTargetPhase).toBe("block");
    expect(reticle?.dataset.vimTargetLabel).toBe("BLOCK · HEADING");

    postBridge({
      type: "plannotator-bridge-set-vim-mode",
      enabled: false,
    });
    document.body.replaceChildren();
  });

  test("restores the committed Visual range after annotation markup mutates the DOM", () => {
    postBridge({
      type: "plannotator-bridge-set-vim-mode",
      enabled: false,
    });
    document.body.innerHTML = "<p>Alpha bravo charlie</p>";
    postBridge({
      type: "plannotator-bridge-set-input-method",
      method: "drag",
    });
    postBridge({
      type: "plannotator-bridge-set-vim-mode",
      enabled: true,
      hudEnabled: false,
    });
    postBridge({ type: "plannotator-bridge-focus-vim" });

    for (const key of ["v", "w", "c"]) {
      document.body.dispatchEvent(new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
      }));
    }
    expect(document.querySelector("[data-plannotator-vim-badge]")?.textContent)
      .toBe("ACTION · SELECT");

    postBridge({
      type: "plannotator-bridge-create-mark",
      id: "vim-committed-range",
      annotationType: "comment",
    });

    expect(document.querySelector("[data-plannotator-vim-badge]")?.textContent)
      .toBe("VISUAL · SELECT");
    expect(window.getSelection()?.toString()).toBe("Alpha ");
    // Committed range EXTENT: the record's range binds exactly the visual
    // selection ("Alpha ") — the pre-overlay test verified the inline mark
    // wrapped exactly this text.
    const committedVisualRanges = committedRanges("vim-committed-range");
    expect(committedVisualRanges.length).toBe(1);
    expect(committedVisualRanges[0]!.toString()).toBe("Alpha ");
    // The committed annotation renders as an overlay marker + highlight —
    // never as inline markup inside the page.
    expect(markersFor("vim-committed-range").length).toBe(1);
    expect(
      visibleHighlights("pn-hl-comment").some(
        (el) => el.getAttribute("data-annotation-id") === "vim-committed-range",
      ),
    ).toBe(true);
    expect(document.querySelector("[data-bind-id]")).toBeNull();
    expect(document.querySelector("mark")).toBeNull();

    postBridge({ type: "plannotator-bridge-clear-marks" });
    postBridge({
      type: "plannotator-bridge-set-vim-mode",
      enabled: false,
    });
    document.body.replaceChildren();
  });

  test("restores a whole-block Visual range after annotation markup mutates the DOM", () => {
    postBridge({
      type: "plannotator-bridge-set-vim-mode",
      enabled: false,
    });
    document.body.innerHTML = "<p>Whole block target</p><p>After</p>";
    postBridge({
      type: "plannotator-bridge-set-input-method",
      method: "drag",
    });
    postBridge({
      type: "plannotator-bridge-set-vim-mode",
      enabled: true,
      hudEnabled: false,
    });
    postBridge({ type: "plannotator-bridge-focus-vim" });

    for (const key of ["V", "c"]) {
      document.body.dispatchEvent(new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
      }));
    }
    expect(document.querySelector("[data-plannotator-vim-badge]")?.textContent)
      .toBe("ACTION · SELECT");

    postBridge({
      type: "plannotator-bridge-create-mark",
      id: "vim-committed-block-range",
      annotationType: "comment",
    });

    expect(document.querySelector("[data-plannotator-vim-badge]")?.textContent)
      .toBe("VISUAL BLOCK · SELECT");
    expect(window.getSelection()?.toString()).toBe("Whole block target");
    // Committed range EXTENT: the whole-block commit binds exactly the
    // block's text, not merely "some range that produced one marker".
    const committedBlockRanges = committedRanges("vim-committed-block-range");
    expect(committedBlockRanges.length).toBe(1);
    expect(committedBlockRanges[0]!.toString()).toBe("Whole block target");
    expect(markersFor("vim-committed-block-range").length).toBe(1);
    expect(document.querySelector("[data-bind-id]")).toBeNull();

    postBridge({ type: "plannotator-bridge-clear-marks" });
    postBridge({
      type: "plannotator-bridge-set-vim-mode",
      enabled: false,
    });
    document.body.replaceChildren();
  });

  test("pinpoint click posts an anchored selection and never mutates the hovered element", async () => {
    document.body.innerHTML = [
      '<div id="hero"><p class="intro">Anchor target text</p><p>Second paragraph</p></div>',
    ].join("");
    postBridge({
      type: "plannotator-bridge-set-vim-mode",
      enabled: false,
    });
    postBridge({
      type: "plannotator-bridge-set-input-method",
      method: "pinpoint",
    });
    postBridge({ type: "plannotator-bridge-set-annotate-mode", active: true });
    // Mode affordance: crosshair cursor attribute while pinpoint is active.
    expect(document.body.hasAttribute("data-plannotator-pinpoint-cursor")).toBe(true);

    const target = document.querySelector<HTMLElement>("p.intro");
    if (!target) throw new Error("target paragraph missing");

    // Hover: the overlay box appears; the page element gains no class/style.
    target.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, cancelable: true }));
    const box = document.querySelector<HTMLElement>("[data-plannotator-pinpoint-box]");
    if (!box) throw new Error("pinpoint hover box missing");
    expect(box.style.display).toBe("block");
    expect(target.className).toBe("intro");
    expect(target.getAttribute("style")).toBeNull();

    // Click-to-pin: posts a selection carrying a validated anchor + pinpoint flag.
    // Flush selection posts queued by earlier tests before collecting.
    await new Promise((resolve) => setTimeout(resolve, 0));
    const messages: Array<Record<string, unknown>> = [];
    const collect = (event: MessageEvent) => {
      const data = bridgeMessageData(event);
      if (data?.type === "plannotator-bridge-selection") messages.push(data);
    };
    window.addEventListener("message", collect);
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    target.dispatchEvent(click);
    // postMessage delivery is task-queued — let it flush before collecting.
    await new Promise((resolve) => setTimeout(resolve, 0));
    window.removeEventListener("message", collect);

    expect(click.defaultPrevented).toBe(true); // page behavior suppressed
    expect(messages.length).toBe(1);
    const posted = messages[0]!;
    expect(posted.pinpoint).toBe(true);
    expect(posted.text).toBe("Anchor target text");
    const anchor = posted.anchor as { selector: string; tagName: string; text?: string };
    expect(anchor.tagName).toBe("p");
    expect(anchor.text).toBe("Anchor target text");
    // The serialized selector must uniquely resolve back to the pinned element.
    const matches = document.querySelectorAll(anchor.selector);
    expect(matches.length).toBe(1);
    expect(matches[0]).toBe(target);

    postBridge({ type: "plannotator-bridge-cancel-selection" });

    // Restoration writes NOTHING into the page: every restore below must
    // leave the author DOM byte-identical.
    const pageSnapshot = document.body.innerHTML;

    // Anchor-first restore: the resolved element owns the placed marker and
    // the scoped text range paints the overlay highlight.
    postBridge({
      type: "plannotator-bridge-find-and-mark",
      id: "pin-restore",
      originalText: "Anchor target text",
      annotationType: "comment",
      anchor,
    });
    await flushOverlay();
    expect(markersFor("pin-restore").length).toBe(1);
    expect(
      visibleHighlights("pn-hl-comment").some(
        (el) => el.getAttribute("data-annotation-id") === "pin-restore",
      ),
    ).toBe(true);
    // Committed range EXTENT: the restored scoped text range binds INSIDE
    // the anchored element and covers exactly the stored text. The scroll
    // proxy below only checks the ELEMENT target — without this, the range
    // could bind anywhere in the document and still pass.
    const restoredRanges = committedRanges("pin-restore");
    expect(restoredRanges.length).toBe(1);
    expect(restoredRanges[0]!.toString()).toBe("Anchor target text");
    expect(target.contains(restoredRanges[0]!.startContainer)).toBe(true);
    expect(target.contains(restoredRanges[0]!.endContainer)).toBe(true);
    // Scrolling the annotation lands on the anchored element itself.
    const anchoredScroll = collectScrollTargets(() => {
      postBridge({ type: "plannotator-bridge-scroll-to", id: "pin-restore" });
    });
    expect(anchoredScroll[0]).toBe(target);
    expect(document.body.innerHTML).toBe(pageSnapshot);
    postBridge({ type: "plannotator-bridge-remove-mark", id: "pin-restore" });
    expect(markersFor("pin-restore").length).toBe(0);

    // Text drift under a STABLE anchor (#id): the element still identifies
    // itself, so when the text is gone everywhere it gets a placed marker
    // (still counts as restored).
    postBridge({
      type: "plannotator-bridge-find-and-mark",
      id: "pin-badge",
      originalText: "Text that no longer exists anywhere",
      annotationType: "comment",
      anchor: { selector: "#hero", tagName: "div" },
    });
    await flushOverlay();
    const driftMarkers = markersFor("pin-badge");
    expect(driftMarkers.length).toBe(1);
    expect(markerNumber(driftMarkers[0]!)).toBe("1");
    expect(driftMarkers[0]!.getAttribute("aria-label")).toBe("Comment 1");
    expect(driftMarkers[0]!.tagName).toBe("BUTTON");
    expect(document.body.innerHTML).toBe(pageSnapshot);

    // A weak anchor with NO text snapshot is rejected outright (a missing
    // snapshot is a rejection, not an exemption): restoration falls back to
    // the document-wide text search instead of trusting the element.
    postBridge({
      type: "plannotator-bridge-find-and-mark",
      id: "pin-no-snapshot",
      originalText: "Second paragraph",
      annotationType: "comment",
      anchor: { selector: anchor.selector, tagName: "p" },
    });
    await flushOverlay();
    expect(markersFor("pin-no-snapshot").length).toBe(1);
    const fallbackScroll = collectScrollTargets(() => {
      postBridge({ type: "plannotator-bridge-scroll-to", id: "pin-no-snapshot" });
    });
    // The text was found in the SECOND paragraph, not the anchored element.
    expect(fallbackScroll[0]?.textContent).toBe("Second paragraph");
    expect(fallbackScroll[0]).not.toBe(target);
    postBridge({ type: "plannotator-bridge-remove-mark", id: "pin-no-snapshot" });

    // Fail-closed anchors: a weak selector whose text snapshot no longer
    // matches must not resolve (falls back to document-wide text search).
    postBridge({
      type: "plannotator-bridge-find-and-mark",
      id: "pin-stale",
      originalText: "Second paragraph",
      annotationType: "comment",
      anchor: { selector: anchor.selector, tagName: "p", text: "Stale snapshot" },
    });
    await flushOverlay();
    expect(markersFor("pin-stale").length).toBe(1);
    const staleScroll = collectScrollTargets(() => {
      postBridge({ type: "plannotator-bridge-scroll-to", id: "pin-stale" });
    });
    expect(staleScroll[0]?.textContent).toBe("Second paragraph");
    expect(staleScroll[0]).not.toBe(target);
    expect(document.body.innerHTML).toBe(pageSnapshot);

    postBridge({ type: "plannotator-bridge-clear-marks" });
    expect(visibleMarkers().length).toBe(0);
    postBridge({
      type: "plannotator-bridge-set-input-method",
      method: "drag",
    });
    expect(document.body.hasAttribute("data-plannotator-pinpoint-cursor")).toBe(false);
    document.body.replaceChildren();
  });

  // An EMBEDDED local document is one element from the outer page's point of
  // view: the bridge is never injected into a nested frame, so a click inside
  // it lands in another document and annotates nothing. Armed pinpoint makes
  // frames transparent to the pointer so the click pins the <iframe> itself;
  // Interact hands the embed back so it can be used natively.
  test("armed pinpoint makes nested frames pointer-transparent and Interact restores them", async () => {
    document.body.innerHTML = '<iframe src="about:blank"></iframe>';
    postBridge({ type: "plannotator-bridge-set-input-method", method: "pinpoint" });
    postBridge({ type: "plannotator-bridge-set-annotate-mode", active: true });
    expect(document.body.hasAttribute("data-plannotator-frame-inert")).toBe(true);

    postBridge({ type: "plannotator-bridge-set-annotate-mode", active: false });
    expect(document.body.hasAttribute("data-plannotator-frame-inert")).toBe(false);

    // Re-arming, then switching input method away, also clears it.
    postBridge({ type: "plannotator-bridge-set-annotate-mode", active: true });
    expect(document.body.hasAttribute("data-plannotator-frame-inert")).toBe(true);
    postBridge({ type: "plannotator-bridge-set-input-method", method: "drag" });
    expect(document.body.hasAttribute("data-plannotator-frame-inert")).toBe(false);

    // String-level guard: happy-dom honors neither pointer-events nor :is(),
    // so the attribute alone would pass with a typo'd rule. The rule that
    // actually makes the embed pinnable must ship in the annotation CSS.
    expect(ANNOTATION_HIGHLIGHT_CSS).toContain(
      "body[data-plannotator-frame-inert] :is(iframe, frame, embed, object) {",
    );
    postBridge({ type: "plannotator-bridge-set-input-method", method: "pinpoint" });
    document.body.replaceChildren();
  });

  // Consequence of making frames pointer-transparent: hit-testing passes
  // THROUGH the embed to the container painted behind it, so without the
  // frame preference an armed click on an embed would pin its wrapper div —
  // the reviewer's comment would name the wrong element.
  test("an armed click inside an embed's box pins the frame, not the container behind it", async () => {
    document.body.innerHTML = '<div class="frame"><iframe title="Prototype"></iframe></div>';
    const wrapper = document.querySelector<HTMLElement>("div.frame")!;
    const frame = document.querySelector<HTMLElement>("iframe")!;
    frame.getBoundingClientRect = () => rectOf(0, 0, 600, 400);
    postBridge({ type: "plannotator-bridge-set-input-method", method: "pinpoint" });
    postBridge({ type: "plannotator-bridge-set-annotate-mode", active: true });

    await new Promise((resolve) => setTimeout(resolve, 0));
    const messages: Array<Record<string, unknown>> = [];
    const collect = (event: MessageEvent) => {
      const data = bridgeMessageData(event);
      if (data?.type === "plannotator-bridge-selection") messages.push(data);
    };
    window.addEventListener("message", collect);
    wrapper.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, clientX: 100, clientY: 100 }),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    window.removeEventListener("message", collect);

    expect(messages.length).toBe(1);
    const context = messages[0]!.context as { tag?: string; path?: string } | undefined;
    expect(context?.tag).toBe("iframe");
    expect(context?.path).toContain("> iframe");
    // The pin box covers the embed, not the wrapper.
    expect(messages[0]!.rect).toMatchObject({ width: 600, height: 400 });

    postBridge({ type: "plannotator-bridge-cancel-selection" });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "pinpoint" });
    document.body.replaceChildren();
  });

  test("deeply nested targets get no anchor instead of a quadratic selector walk", async () => {
    // Each ancestor step costs a document-wide uniqueness query against a
    // growing selector, so unbounded depth freezes the tab on one click
    // (measured ~58s at depth 800 pre-cap). Past MAX_ANCHOR_PATH_DEPTH the
    // anchor is abandoned and restoration falls back to text search.
    // Two structurally identical chains: every positional selector along the
    // walk matches both branches, so uniqueness cannot short-circuit before
    // the depth cap fires (the branch point sits above it).
    const DEPTH = 60;
    let chainA = "<p>Deeply buried text</p>";
    let chainB = "<p>Other branch text</p>";
    for (let i = 0; i < DEPTH; i++) {
      chainA = `<div>${chainA}</div>`;
      chainB = `<div>${chainB}</div>`;
    }
    document.body.innerHTML = chainA + chainB;
    const target = document.querySelector<HTMLElement>("p");
    if (!target || target.textContent !== "Deeply buried text") throw new Error("deep target missing");
    postBridge({ type: "plannotator-bridge-set-input-method", method: "pinpoint" });

    const messages: Array<Record<string, unknown>> = [];
    const collect = (event: MessageEvent) => {
      const data = bridgeMessageData(event);
      if (data?.type === "plannotator-bridge-selection") messages.push(data);
    };
    window.addEventListener("message", collect);
    const started = performance.now();
    target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    const elapsed = performance.now() - started;
    await new Promise((resolve) => setTimeout(resolve, 0));
    window.removeEventListener("message", collect);

    expect(messages.length).toBe(1);
    expect(messages[0]!.text).toBe("Deeply buried text");
    expect((messages[0] as { anchor?: unknown }).anchor).toBeUndefined();
    // Bounded work: the capped walk must complete in interactive time even
    // under happy-dom's slow selector engine.
    expect(elapsed).toBeLessThan(2000);

    postBridge({ type: "plannotator-bridge-cancel-selection" });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "drag" });
    document.body.replaceChildren();
  });

  test("behavioral-attribute anchors never bypass the text check", async () => {
    // Regenerated page: the button kept its role but its meaning flipped; the
    // annotated text moved into a sibling paragraph. The role anchor must NOT
    // resolve (role names behavior, not content) — the annotation follows the
    // text via the document-wide search, and no pin lands on the button.
    document.body.innerHTML = [
      '<button role="button">Delete everything</button>',
      "<p>Save draft</p>",
    ].join("");
    postBridge({
      type: "plannotator-bridge-find-and-mark",
      id: "role-anchor",
      originalText: "Save draft",
      annotationType: "comment",
      anchor: { selector: 'button[role="button"]', tagName: "button", text: "Save draft" },
    });
    await flushOverlay();
    expect(markersFor("role-anchor").length).toBe(1);
    const roleScroll = collectScrollTargets(() => {
      postBridge({ type: "plannotator-bridge-scroll-to", id: "role-anchor" });
    });
    // The annotation followed the TEXT into the paragraph — never the button.
    expect(roleScroll[0]?.tagName).toBe("P");
    postBridge({ type: "plannotator-bridge-clear-marks" });

    // data-* attributes ARE author-controlled identity: a data-testid anchor
    // whose text drifted still resolves, and with the text gone everywhere the
    // element gets the placed marker.
    document.body.innerHTML = '<div data-testid="stats">New numbers</div>';
    postBridge({
      type: "plannotator-bridge-find-and-mark",
      id: "data-anchor",
      originalText: "Old numbers",
      annotationType: "comment",
      anchor: { selector: 'div[data-testid="stats"]', tagName: "div", text: "Old numbers" },
    });
    await flushOverlay();
    expect(markersFor("data-anchor").length).toBe(1);
    const dataScroll = collectScrollTargets(() => {
      postBridge({ type: "plannotator-bridge-scroll-to", id: "data-anchor" });
    });
    expect(dataScroll[0]).toBe(document.querySelector('div[data-testid="stats"]'));
    postBridge({ type: "plannotator-bridge-clear-marks" });
    document.body.replaceChildren();
  });

  test("data-test-id/data-cy/data-qa are author-controlled identity attrs", async () => {
    // Same trust class as data-testid: the anchor resolves without a text
    // check even after the element's content drifted completely.
    document.body.innerHTML = '<div data-cy="metrics">Fresh content</div>';
    postBridge({
      type: "plannotator-bridge-find-and-mark",
      id: "cy-anchor",
      originalText: "Stale content gone from the page",
      annotationType: "comment",
      anchor: { selector: 'div[data-cy="metrics"]', tagName: "div", text: "Stale content gone from the page" },
    });
    await flushOverlay();
    expect(markersFor("cy-anchor").length).toBe(1);
    expect(document.querySelector("[data-bind-id]")).toBeNull();
    postBridge({ type: "plannotator-bridge-clear-marks" });
    document.body.replaceChildren();
  });

  // --- New hit-testing contract: hover targets the real element under the
  // cursor (no tag whitelist, no has-text requirement). happy-dom has no
  // layout, so document.elementFromPoint yields nothing and resolution runs
  // from the event target — which in a real browser IS the deepest rendered
  // element under the pointer, the exact geometry these tests model.

  /** Signoff-page-shaped fixture: styled div/span chips, buttons, cards. */
  const SIGNOFF_MARKUP = [
    "<section><div class=\"frame\">",
    "<div class=\"ihead\"><span class=\"dnum\">R1</span>",
    "<span class=\"ibehav\">Empty library state</span></div>",
    "<div class=\"rline\"><span class=\"rkey\">no-jargon</span>",
    "<span class=\"rowchip\">adopted by 1</span></div>",
    "<span class=\"btn primary\">Create</span>",
    "</div></section>",
  ].join("");

  function hoverAt(el: Element, x: number, y: number) {
    el.dispatchEvent(new MouseEvent("mousemove", {
      bubbles: true,
      cancelable: true,
      clientX: x,
      clientY: y,
    }));
  }

  /** `init`: modifiers; a link pins only with Cmd or Ctrl held (a plain click follows it). */
  async function clickAndCollectSelection(el: Element, x: number, y: number, init: MouseEventInit = {}) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    const messages: Array<Record<string, unknown>> = [];
    const collect = (event: MessageEvent) => {
      const data = bridgeMessageData(event);
      if (data?.type === "plannotator-bridge-selection") messages.push(data);
    };
    window.addEventListener("message", collect);
    const click = new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      clientX: x,
      clientY: y,
      ...init,
    });
    el.dispatchEvent(click);
    await new Promise((resolve) => setTimeout(resolve, 0));
    window.removeEventListener("message", collect);
    return { click, messages };
  }

  test("chips and small buttons on div/span markup are individually targetable", async () => {
    document.body.innerHTML = SIGNOFF_MARKUP;
    postBridge({ type: "plannotator-bridge-set-vim-mode", enabled: false });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "pinpoint" });

    const chip = document.querySelector<HTMLElement>("span.rowchip");
    if (!chip) throw new Error("chip fixture missing");

    // Hover resolves the chip itself — not the enclosing section.
    hoverAt(chip, 100, 100);
    const box = document.querySelector<HTMLElement>("[data-plannotator-pinpoint-box]");
    expect(box?.style.display).toBe("block");
    expect(
      document.querySelector<HTMLElement>("[data-plannotator-pinpoint-label]")?.textContent,
    ).toBe("rowchip");
    expect(chip.className).toBe("rowchip"); // page DOM untouched

    const { click, messages } = await clickAndCollectSelection(chip, 100, 100);
    expect(click.defaultPrevented).toBe(true);
    expect(messages.length).toBe(1);
    expect(messages[0]!.pinpoint).toBe(true);
    expect(messages[0]!.text).toBe("adopted by 1");
    const chipAnchor = messages[0]!.anchor as { selector: string; tagName: string; text?: string };
    expect(chipAnchor.tagName).toBe("span");
    const chipMatches = document.querySelectorAll(chipAnchor.selector);
    expect(chipMatches.length).toBe(1);
    expect(chipMatches[0]).toBe(chip);
    postBridge({ type: "plannotator-bridge-cancel-selection" });

    // The R1 chip and the small button resolve the same way.
    const dnum = document.querySelector<HTMLElement>("span.dnum");
    if (!dnum) throw new Error("dnum fixture missing");
    hoverAt(dnum, 200, 100);
    expect(
      document.querySelector<HTMLElement>("[data-plannotator-pinpoint-label]")?.textContent,
    ).toBe("dnum");
    const dnumResult = await clickAndCollectSelection(dnum, 200, 100);
    expect(dnumResult.messages.length).toBe(1);
    expect(dnumResult.messages[0]!.text).toBe("R1");
    postBridge({ type: "plannotator-bridge-cancel-selection" });

    const btn = document.querySelector<HTMLElement>("span.btn");
    if (!btn) throw new Error("button fixture missing");
    hoverAt(btn, 300, 100);
    expect(
      document.querySelector<HTMLElement>("[data-plannotator-pinpoint-label]")?.textContent,
    ).toBe("btn primary");
    const btnResult = await clickAndCollectSelection(btn, 300, 100);
    expect(btnResult.messages.length).toBe(1);
    expect(btnResult.messages[0]!.text).toBe("Create");

    postBridge({ type: "plannotator-bridge-cancel-selection" });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "drag" });
    document.body.replaceChildren();
  });

  test("pointing at a container's uncovered area selects the container", async () => {
    // The geometric scope rule (matches the markdown surface): the deepest
    // element under the pointer wins, so a pointer over the card's padding —
    // where the card itself is the deepest rendered element — selects the
    // card, no keyboard or cycling involved.
    document.body.innerHTML = SIGNOFF_MARKUP;
    postBridge({ type: "plannotator-bridge-set-vim-mode", enabled: false });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "pinpoint" });

    const frame = document.querySelector<HTMLElement>("div.frame");
    if (!frame) throw new Error("frame fixture missing");
    hoverAt(frame, 400, 150);
    expect(
      document.querySelector<HTMLElement>("[data-plannotator-pinpoint-label]")?.textContent,
    ).toBe("frame");
    const { messages } = await clickAndCollectSelection(frame, 400, 150);
    expect(messages.length).toBe(1);
    expect((messages[0]!.anchor as { tagName: string }).tagName).toBe("div");
    expect(String(messages[0]!.text)).toContain("no-jargon");

    postBridge({ type: "plannotator-bridge-cancel-selection" });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "drag" });
    document.body.replaceChildren();
  });

  test("tiny elements promote to the nearest ancestor with a >=16px axis", () => {
    document.body.innerHTML = '<div class="card"><span class="dot"></span></div>';
    const card = document.querySelector<HTMLElement>("div.card");
    const dot = document.querySelector<HTMLElement>("span.dot");
    if (!card || !dot) throw new Error("promotion fixture missing");

    const mockRect = (x: number, y: number, width: number, height: number) => ({
      x, y, width, height,
      top: y, left: x, right: x + width, bottom: y + height,
      toJSON: () => ({}),
    }) as DOMRect;
    const originalBodyRect = document.body.getBoundingClientRect;
    document.body.getBoundingClientRect = () => mockRect(0, 0, 800, 600);
    dot.getBoundingClientRect = () => mockRect(10, 10, 8, 8);
    card.getBoundingClientRect = () => mockRect(5, 5, 200, 100);

    try {
      postBridge({ type: "plannotator-bridge-set-vim-mode", enabled: false });
      postBridge({ type: "plannotator-bridge-set-input-method", method: "pinpoint" });
      hoverAt(dot, 12, 12);
      const box = document.querySelector<HTMLElement>("[data-plannotator-pinpoint-box]");
      // The 8x8 dot is under 16px on both axes — the hover box outlines the
      // 200x100 card instead (a floor, not a whitelist).
      expect(box?.style.display).toBe("block");
      expect(box?.style.left).toBe("5px");
      expect(box?.style.width).toBe("200px");
      expect(
        document.querySelector<HTMLElement>("[data-plannotator-pinpoint-label]")?.textContent,
      ).toBe("card");
    } finally {
      document.body.getBoundingClientRect = originalBodyRect;
      postBridge({ type: "plannotator-bridge-set-input-method", method: "drag" });
      document.body.replaceChildren();
    }
  });

  test("generic-container labels follow the aria-label/role/class/text cascade", () => {
    document.body.innerHTML = [
      '<div class="stage">',
      '<div id="l-aria" aria-label="Close dialog" class="rowchip">x</div>',
      '<div id="l-role" role="tablist" class="abc12345">x</div>',
      '<div id="l-class" class="styles_Card_a1b2c3">x</div>',
      '<span id="l-text">R9</span>',
      '<div id="l-container"><span>This text is far too long to serve as a hover label for anything</span></div>',
      '<div id="l-long" class="extraverboseclasstokennameone extraverboseclasstokennametwo">x</div>',
      "<p id=\"l-known\">Paragraph text</p>",
      '<video id="l-video-aria" aria-label="Product demo"></video>',
      '<video id="l-video"></video>',
      "</div>",
    ].join("");
    postBridge({ type: "plannotator-bridge-set-vim-mode", enabled: false });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "pinpoint" });

    const label = () =>
      document.querySelector<HTMLElement>("[data-plannotator-pinpoint-label]")?.textContent;
    const cases: Array<[string, string]> = [
      ["#l-aria", "Close dialog"], // aria-label beats classes
      ["#l-role", "tablist"], // role beats a hash-looking class
      ["#l-class", "styles Card"], // meaningful tokens, hash token stripped
      ["#l-text", "R9"], // short own text for class-less spans
      ["#l-container", "container"], // nothing meaningful -> container
      // Class-token labels obey the 40-char cap like every other rung.
      ["#l-long", "extraverboseclasstokennameone extraverbo"],
      ["#l-known", "Paragraph"], // known tags keep their names
      // A media element's accessible name beats its kind; the kind only
      // replaces "container" when the page names nothing.
      ["#l-video-aria", "Product demo"],
      ["#l-video", "Video"],
    ];
    let x = 10;
    for (const [selector, expected] of cases) {
      const el = document.querySelector<HTMLElement>(selector);
      if (!el) throw new Error(`label fixture ${selector} missing`);
      hoverAt(el, (x += 50), 40);
      expect(label()).toBe(expected);
    }

    postBridge({ type: "plannotator-bridge-set-input-method", method: "drag" });
    document.body.replaceChildren();
  });

  test("text-less elements anchor only through a stable-identity rung", async () => {
    // A text-less element has no snapshot to verify a weak anchor against, so
    // it gets an anchor ONLY when the element itself carries stable identity
    // (#id or an author-controlled data-* identity attribute). It is still
    // annotatable either way — the selection describes the element.
    document.body.innerHTML = [
      '<div class="toolbar">',
      '<span class="icon-close" data-testid="close-btn"></span>',
      '<span class="icon-menu"></span>',
      "<p>Sibling text</p></div>",
    ].join("");
    postBridge({ type: "plannotator-bridge-set-vim-mode", enabled: false });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "pinpoint" });

    const close = document.querySelector<HTMLElement>("span.icon-close");
    if (!close) throw new Error("icon fixture missing");
    hoverAt(close, 60, 60);
    const { click, messages } = await clickAndCollectSelection(close, 60, 60);
    expect(click.defaultPrevented).toBe(true);
    expect(messages.length).toBe(1);
    // No text to quote: the posted selection describes the element.
    expect(messages[0]!.text).toBe("[element: icon close]");
    const anchor = messages[0]!.anchor as { selector: string; tagName: string; text?: string };
    expect(anchor.selector).toBe('span[data-testid="close-btn"]');
    expect(anchor.text).toBe("");
    postBridge({ type: "plannotator-bridge-cancel-selection" });

    // Round trip: the stable-identity anchor resolves without a text check,
    // so the icon gets a placed marker even though text search can never
    // succeed ("[element: icon close]" appears nowhere in the page).
    postBridge({
      type: "plannotator-bridge-find-and-mark",
      id: "identity-pin",
      originalText: "[element: icon close]",
      annotationType: "comment",
      anchor,
    });
    await flushOverlay();
    expect(markersFor("identity-pin").length).toBe(1);
    expect(document.querySelector("[data-bind-id]")).toBeNull();
    postBridge({ type: "plannotator-bridge-clear-marks" });
    expect(visibleMarkers().length).toBe(0);

    // A text-less element with only classes (weak selector) ships NO anchor:
    // there is nothing to verify against, and a wrong-binding anchor is
    // worse than no anchor.
    const menu = document.querySelector<HTMLElement>("span.icon-menu");
    if (!menu) throw new Error("menu icon fixture missing");
    hoverAt(menu, 90, 60);
    const menuResult = await clickAndCollectSelection(menu, 90, 60);
    expect(menuResult.messages.length).toBe(1);
    expect(menuResult.messages[0]!.text).toBe("[element: icon menu]");
    expect(menuResult.messages[0]!.anchor).toBeUndefined();

    postBridge({ type: "plannotator-bridge-cancel-selection" });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "drag" });
    document.body.replaceChildren();
  });

  // Failure to catch: a pinpoint on one of several images quoting only
  // "[element: Image]", so the agent cannot tell which image was meant.
  test("a text-less pinpoint names WHICH element: alt, else the source file, never a query or data payload", async () => {
    document.body.innerHTML = [
      '<div class="gallery">',
      '<img id="i-alt" alt="Team photo" src="https://cdn.test/img/team.jpg?sig=SECRET#frag">',
      '<img id="i-file" src="/assets/avatars/jane%20doe.png?v=3">',
      '<img id="i-data" src="data:image/png;base64,iVBORw0KGgoSECRETPAYLOAD">',
      '<img id="i-lazy" src="data:image/gif;base64,R0lGOD" data-src="/img/hero-banner.webp">',
      '<img id="i-bracket" alt="Chart [Q3] &quot;final&quot;" src="chart.svg">',
      '<button id="b-icon" aria-label="Open menu"><svg></svg></button>',
      '<video id="v-title" title="Product demo"><source src="/media/demo.mp4?t=1"></video>',
      '<iframe id="f-src" src="prototype.html?step=2"></iframe>',
      '<video id="v-aria" aria-label="Launch clip" src="/media/launch.mp4"></video>',
      '<img id="i-srcset" srcset="small.png, large.png 2x">',
      '<img id="i-srcset-w" srcset="hero-480.jpg 480w, hero-960.jpg 960w">',
      "</div>",
    ].join("");
    postBridge({ type: "plannotator-bridge-set-vim-mode", enabled: false });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "pinpoint" });

    const cases: Array<[string, string]> = [
      ["#i-alt", '[element: Image "Team photo" (team.jpg)]'],
      ["#i-file", "[element: Image (jane doe.png)]"],
      ["#i-data", "[element: Image (data:image/png)]"],
      ["#i-lazy", "[element: Image (hero-banner.webp)]"],
      // Brackets and double quotes cannot break the one-token placeholder.
      ["#i-bracket", "[element: Image \"Chart (Q3) 'final'\" (chart.svg)]"],
      ["#b-icon", '[element: Button "Open menu"]'],
      ["#v-title", '[element: Video "Product demo" (demo.mp4)]'],
      ["#f-src", "[element: Frame (prototype.html)]"],
      // The aria-label is the label, so it is not repeated as the name.
      ["#v-aria", "[element: Launch clip (launch.mp4)]"],
      // srcset candidates split on commas first: no trailing comma.
      ["#i-srcset", "[element: Image (small.png)]"],
      ["#i-srcset-w", "[element: Image (hero-480.jpg)]"],
    ];
    let x = 10;
    for (const [selector, expected] of cases) {
      const el = document.querySelector<HTMLElement>(selector)!;
      hoverAt(el, (x += 40), 40);
      const { messages } = await clickAndCollectSelection(el, x, 40);
      expect(messages.length).toBe(1);
      expect(messages[0]!.text).toBe(expected);
      postBridge({ type: "plannotator-bridge-cancel-selection" });
    }

    postBridge({ type: "plannotator-bridge-set-input-method", method: "drag" });
    document.body.replaceChildren();
  });

  // Failure to catch (0.28.1 smoke): the composer quote naming the real file
  // while the exported heading said only "<img> element" or "(data:image/gif)",
  // because the export read the src attribute alone. The context now carries
  // the bridge's own resolution, so quote and heading name the same file.
  test("the exported heading names the same file the composer quote does, whatever attribute carries it", async () => {
    document.body.innerHTML = [
      "<div>",
      '<img id="p-srcset" srcset="hero-480.jpg 480w, hero-960.jpg 960w">',
      '<img id="p-lazy" src="data:image/gif;base64,R0lGOD" data-src="/img/real.png?v=2">',
      '<picture><source srcset="/img/pic.avif 1x, /img/pic@2x.avif 2x"><img id="p-picture"></picture>',
      '<video id="p-poster" poster="/media/cover.jpg?sig=x"></video>',
      '<video id="p-source"><source src="/media/clip.mp4"></video>',
      '<img id="p-src" alt="Team" src="https://cdn.test/team.jpg?sig=SECRET">',
      "</div>",
    ].join("");
    postBridge({ type: "plannotator-bridge-set-vim-mode", enabled: false });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "pinpoint" });

    const cases: Array<[string, string, string]> = [
      ["#p-srcset", "[element: Image (hero-480.jpg)]", "Feedback on the <img> element (hero-480.jpg)"],
      ["#p-lazy", "[element: Image (real.png)]", "Feedback on the <img> element (real.png)"],
      ["#p-picture", "[element: Image (pic.avif)]", "Feedback on the <img> element (pic.avif)"],
      ["#p-poster", "[element: Video (cover.jpg)]", "Feedback on the <video> element (cover.jpg)"],
      ["#p-source", "[element: Video (clip.mp4)]", "Feedback on the <video> element (clip.mp4)"],
      ["#p-src", '[element: Image "Team" (team.jpg)]', 'Feedback on the <img> element — "Team" (team.jpg)'],
    ];
    let x = 10;
    for (const [selector, quote, heading] of cases) {
      const el = document.querySelector<HTMLElement>(selector)!;
      hoverAt(el, (x += 40), 40);
      const { messages } = await clickAndCollectSelection(el, x, 40);
      expect(messages.length).toBe(1);
      expect(messages[0]!.text).toBe(quote);
      // Through the parent's trust boundary, then the export.
      const elementContext = parseHtmlElementContext(messages[0]!.context);
      expect(JSON.stringify(elementContext)).not.toContain("SECRET");
      const out = exportAnnotations([], [{
        id: "a", blockId: "", startOffset: 0, endOffset: 0, type: "COMMENT", text: "note",
        originalText: quote, createdA: 1, elementContext,
      }]);
      expect(out).toContain(`## 1. ${heading}\n`);
      postBridge({ type: "plannotator-bridge-cancel-selection" });
    }

    postBridge({ type: "plannotator-bridge-set-input-method", method: "drag" });
    document.body.replaceChildren();
  });

  test("an image pin saved with the old bare placeholder still restores through its anchor", async () => {
    // Restore never reads the quote for a text-less element: the anchor binds
    // it. Drafts saved before the description grew must keep their marker.
    document.body.innerHTML = '<div><img id="hero" alt="Hero" src="hero.png"><p>Body</p></div>';
    postBridge({
      type: "plannotator-bridge-find-and-mark",
      id: "old-image-pin",
      originalText: "[element: Image]",
      annotationType: "comment",
      anchor: { selector: "#hero", tagName: "img", text: "" },
    });
    await flushOverlay();
    expect(markersFor("old-image-pin").length).toBe(1);
    postBridge({ type: "plannotator-bridge-clear-marks" });
    document.body.replaceChildren();
  });

  test("identical text-less siblings fail closed instead of rebinding (D1)", async () => {
    // Two structurally identical icons: any structure-derived signature
    // (tag/classes/child count/size) is identical across them, so a
    // positional selector whose sibling was removed would resolve to the
    // WRONG element and still "verify". The contract is therefore: no anchor
    // at all for weak text-less targets, and a crafted positional anchor
    // with no snapshot never resolves.
    document.body.innerHTML = [
      '<div class="strip">',
      '<span class="icon"></span>',
      '<span class="icon"></span>',
      "</div>",
    ].join("");
    postBridge({ type: "plannotator-bridge-set-vim-mode", enabled: false });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "pinpoint" });

    const second = document.querySelectorAll<HTMLElement>("span.icon")[1];
    if (!second) throw new Error("sibling fixture missing");
    hoverAt(second, 120, 60);
    const { messages } = await clickAndCollectSelection(second, 120, 60);
    expect(messages.length).toBe(1);
    expect(messages[0]!.anchor).toBeUndefined();
    postBridge({ type: "plannotator-bridge-cancel-selection" });

    // The old-world failure mode, replayed: after the first icon is removed,
    // span.icon:nth-of-type(2) is gone and span.icon:nth-of-type(1) IS a
    // different element. A crafted positional anchor (empty snapshot) must
    // resolve nothing — no pin, no mark, anywhere.
    second.parentElement!.removeChild(document.querySelectorAll("span.icon")[0]!);
    for (const selector of ["div.strip > span:nth-of-type(2)", "div.strip > span:nth-of-type(1)"]) {
      postBridge({
        type: "plannotator-bridge-find-and-mark",
        id: `rebind-${selector}`,
        originalText: "[element: icon]",
        annotationType: "comment",
        anchor: { selector, tagName: "span", text: "" },
      });
      await flushOverlay();
    }
    expect(visibleMarkers().length).toBe(0);
    expect(document.querySelector("[data-bind-id]")).toBeNull();

    postBridge({ type: "plannotator-bridge-set-input-method", method: "drag" });
    document.body.replaceChildren();
  });

  // Failure to catch: a pin on an <img> with no id or data-* identity never
  // restoring, because it got no anchor at all (every screenshot in an HTML
  // report, every chart in a generated page). The D1 contract must survive
  // the fix: a source two elements share, or an inline data:/blob: source,
  // gives no anchor, and a crafted source anchor never binds an ambiguous
  // match.
  test("a media pin without stable identity restores by its source; shared and inline sources fail closed", async () => {
    document.body.innerHTML = [
      '<div class="gallery">',
      '<img src="charts/a.png">',
      '<img src="charts/b.png?sig=SECRET#frag">',
      '<img src="charts/dup.png"><img src="charts/dup.png">',
      '<img src="data:image/png;base64,iVBORw0KGgo=">',
      "</div>",
    ].join("");
    postBridge({ type: "plannotator-bridge-set-vim-mode", enabled: false });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "pinpoint" });

    type Anchor = { selector: string; tagName: string; text?: string };
    const images = () => document.querySelectorAll<HTMLElement>("div.gallery > img");
    const pin = async (el: HTMLElement, x: number): Promise<Anchor | undefined> => {
      hoverAt(el, x, 40);
      const { messages } = await clickAndCollectSelection(el, x, 40);
      expect(messages.length).toBe(1);
      postBridge({ type: "plannotator-bridge-cancel-selection" });
      return messages[0]!.anchor as Anchor | undefined;
    };
    const restore = async (id: string, anchor: Anchor) => {
      postBridge({
        type: "plannotator-bridge-find-and-mark",
        id,
        originalText: "[element: Image]",
        annotationType: "comment",
        anchor,
      });
      await flushOverlay();
      return markersFor(id).length;
    };

    // The anchor checks the image by its path; the signed query reaches it
    // only as a digest, never in plain text.
    const anchor = await pin(images()[1]!, 80);
    expect(anchor?.text).toMatch(/^src:charts\/b\.png\?[0-9a-f]{8}$/);
    expect(JSON.stringify(anchor)).not.toContain("SECRET");
    expect(await restore("b", anchor!)).toBe(1);
    postBridge({ type: "plannotator-bridge-clear-marks" });

    // A sibling inserted in front moves the positional selector onto charts/a.png;
    // the source check rejects that element and finds charts/b.png by its source.
    const inserted = document.createElement("img");
    inserted.setAttribute("src", "charts/new.png");
    images()[0]!.before(inserted);
    expect(await restore("b-moved", anchor!)).toBe(1);
    postBridge({ type: "plannotator-bridge-clear-marks" });
    // Once no element shows charts/b.png, nothing binds, at any position.
    images()[2]!.setAttribute("src", "charts/c.png");
    expect(await restore("b-gone", anchor!)).toBe(0);

    // Shared and inline sources: no anchor at all.
    expect(await pin(images()[3]!, 120)).toBeUndefined();
    expect(await pin(images()[5]!, 160)).toBeUndefined();
    // A crafted anchor naming the shared source binds neither copy.
    expect(await restore("dup", { selector: "div.gallery > img:nth-of-type(9)", tagName: "img", text: "src:charts/dup.png" })).toBe(0);
    expect(visibleMarkers().length).toBe(0);
    expect(document.querySelector("[data-bind-id]")).toBeNull();

    postBridge({ type: "plannotator-bridge-set-input-method", method: "drag" });
    document.body.replaceChildren();
  });

  // Failures to catch: (1) a source told apart only by its query
  // (/_next/image?url=…, /thumb?id=…) binding a pin to a DIFFERENT image once
  // the query changes, because the key dropped the query; (2) a pin saved in
  // one session not restoring in the next because the key carried the
  // session's asset route (port + token) instead of the author's path.
  test("a media source anchor tells queries apart and survives a re-rooted base", async () => {
    const baseEl = document.createElement("base");
    baseEl.setAttribute("href", "http://127.0.0.1:41111/api/html-assets/TOKEN-ONE/");
    document.head.prepend(baseEl);
    try {
      document.body.innerHTML = '<div class="gallery"><p>Report</p><img src="thumb?id=1"><img src="charts/a.png"></div>';
      postBridge({ type: "plannotator-bridge-set-vim-mode", enabled: false });
      postBridge({ type: "plannotator-bridge-set-input-method", method: "pinpoint" });

      type Anchor = { selector: string; tagName: string; text?: string };
      const images = () => document.querySelectorAll<HTMLElement>("div.gallery > img");
      const pin = async (el: HTMLElement, x: number): Promise<Anchor | undefined> => {
        hoverAt(el, x, 40);
        const { messages } = await clickAndCollectSelection(el, x, 40);
        expect(messages.length).toBe(1);
        postBridge({ type: "plannotator-bridge-cancel-selection" });
        return messages[0]!.anchor as Anchor | undefined;
      };
      const restore = async (id: string, anchor: Anchor) => {
        postBridge({ type: "plannotator-bridge-find-and-mark", id, originalText: "[element: Image]", annotationType: "comment", anchor });
        await flushOverlay();
        const count = markersFor(id).length;
        postBridge({ type: "plannotator-bridge-clear-marks" });
        return count;
      };

      const thumb = await pin(images()[0]!, 80);
      const chart = await pin(images()[1]!, 120);
      expect(thumb).toBeDefined();
      expect(chart?.text).toBe("src:charts/a.png");

      // The next session serves the same file under another port and token.
      baseEl.setAttribute("href", "http://127.0.0.1:42222/api/html-assets/TOKEN-TWO/");
      expect(await restore("chart-next-session", chart!)).toBe(1);

      // Same path, another query: a different image, at the same position.
      images()[0]!.setAttribute("src", "thumb?id=2");
      expect(await restore("thumb-other-query", thumb!)).toBe(0);
      images()[0]!.setAttribute("src", "thumb?id=1");
      expect(await restore("thumb-same-query", thumb!)).toBe(1);
    } finally {
      postBridge({ type: "plannotator-bridge-set-input-method", method: "drag" });
      baseEl.remove();
      document.body.replaceChildren();
    }
  });

  // --- Element context: the agent-facing description a pinpoint carries ---
  // Failures to catch: silent regression to label-only capture; secrets or
  // handlers leaking into feedback on disk; unbounded growth on a container
  // click; the skeleton dropping the grep keys (id/class) an agent needs.

  const CONTEXT_MARKUP = [
    '<div id="root"><header class="site-header"><h1>Acme Analytics</h1>',
    '<nav id="site-nav" class="site-nav sticky" aria-label="Primary" data-component="AppNav">',
    '<ul class="nav-list"><li><a href="https://acme.test/home?token=abc#frag">Home</a></li>',
    '<li><a href="/about?tab=2">About</a></li></ul>',
    '<button class="nav-toggle" aria-label="Open menu" onclick="steal()" style="color:red" data-secret="s3cr3t"><svg></svg></button>',
    "<script>var secret = 'do-not-export';</script>",
    "</nav></header><main><h2>Usage</h2><p>Body</p></main></div>",
  ].join("");

  test("a pinpointed <nav> carries an element context: identity, path, role, name, hooks, skeleton, surroundings", async () => {
    document.body.innerHTML = CONTEXT_MARKUP;
    postBridge({ type: "plannotator-bridge-set-vim-mode", enabled: false });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "pinpoint" });
    const nav = document.querySelector<HTMLElement>("nav#site-nav")!;
    hoverAt(nav, 30, 30);
    const { messages } = await clickAndCollectSelection(nav, 30, 30);
    expect(messages.length).toBe(1);
    const context = messages[0]!.context as Record<string, unknown>;
    expect(context).toBeDefined();
    expect(context.tag).toBe("nav");
    expect(context.id).toBe("site-nav");
    expect(context.classes).toEqual(["site-nav", "sticky"]);
    expect(context.path).toBe("body > div#root > header.site-header > nav#site-nav");
    expect(context.role).toBe("navigation"); // implicit role, no role attribute
    expect(context.name).toBe("Primary"); // aria-label wins the accessible name
    expect(context.attrs).toEqual([["aria-label", "Primary"], ["data-component", "AppNav"]]);
    expect(context.component).toBe("data-component=AppNav");
    expect(context.landmark).toBe("header.site-header");
    expect(context.heading).toBe('h1 "Acme Analytics"');
    expect(context.children).toBe(2); // ul + button; the <script> is skipped
    const outline = String(context.outline);
    // The root tag prints its grep keys and its allowlisted attributes.
    expect(outline.startsWith('<nav id="site-nav" class="site-nav sticky" aria-label="Primary" data-component="AppNav">')).toBe(true);
    // Children as bare tags, leaves with their short text.
    expect(outline).toContain('<ul class="nav-list">');
    expect(outline).toContain("<li>Home</li>");
    expect(outline).toContain('<button class="nav-toggle">');
    expect(outline.endsWith("</nav>")).toBe(true);
    // Never: script text, inline handlers, style, non-allowlisted data-*.
    expect(JSON.stringify(context)).not.toContain("do-not-export");
    expect(JSON.stringify(context)).not.toContain("steal");
    expect(JSON.stringify(context)).not.toContain("color:red");
    expect(JSON.stringify(context)).not.toContain("s3cr3t");
    // Srcdoc sessions carry no page identity (that is live-mode only).
    expect(context.page).toBeUndefined();
    postBridge({ type: "plannotator-bridge-cancel-selection" });

    // A text-less icon button: the quote stays the placeholder the export
    // rewrites, and the context names the element the placeholder cannot.
    const toggle = document.querySelector<HTMLElement>("button.nav-toggle")!;
    hoverAt(toggle, 60, 30);
    const button = await clickAndCollectSelection(toggle, 60, 30);
    expect(button.messages[0]!.text).toBe('[element: Button "Open menu"]');
    const buttonContext = button.messages[0]!.context as Record<string, unknown>;
    expect(buttonContext.name).toBe("Open menu");
    expect(buttonContext.role).toBe("button");
    expect(buttonContext.landmark).toBe('nav#site-nav "Primary"');
    expect(buttonContext.attrs).toEqual([["aria-label", "Open menu"]]);
    postBridge({ type: "plannotator-bridge-cancel-selection" });

    // URLs lose their query and fragment (tokens live there) and keep their
    // path, in every form: absolute and relative alike.
    const home = document.querySelector<HTMLElement>('a[href^="https://acme.test"]')!;
    hoverAt(home, 10, 10);
    const link = await clickAndCollectSelection(home, 10, 10, { metaKey: true });
    const linkContext = link.messages[0]!.context as { attrs: Array<[string, string]>; role: string };
    expect(linkContext.attrs).toEqual([["href", "https://acme.test/home?…"]]);
    expect(linkContext.role).toBe("link");
    expect(JSON.stringify(linkContext)).not.toContain("token=abc");
    postBridge({ type: "plannotator-bridge-cancel-selection" });
    // Fresh coordinates: the hover hit-test is keyed on the pointer position.
    const about = document.querySelector<HTMLElement>('a[href="/about?tab=2"]')!;
    hoverAt(about, 90, 12);
    const rel = await clickAndCollectSelection(about, 90, 12, { metaKey: true });
    expect((rel.messages[0]!.context as { attrs: Array<[string, string]> }).attrs).toEqual([["href", "/about?…"]]);
    expect(JSON.stringify(rel.messages[0]!.context)).not.toContain("tab=2");
    postBridge({ type: "plannotator-bridge-cancel-selection" });

    postBridge({ type: "plannotator-bridge-set-input-method", method: "drag" });
    document.body.replaceChildren();
  });

  test("a container with hundreds of children stays under the byte budget and collapses its skeleton", async () => {
    const items: string[] = [];
    for (let i = 0; i < 400; i++) items.push(`<li class="row">Row number ${i} with some words in it</li>`);
    document.body.innerHTML = `<main><ul id="big" class="list">${items.join("")}</ul></main>`;
    postBridge({ type: "plannotator-bridge-set-vim-mode", enabled: false });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "pinpoint" });
    const list = document.querySelector<HTMLElement>("ul#big")!;
    hoverAt(list, 30, 30);
    const { messages } = await clickAndCollectSelection(list, 30, 30);
    const context = messages[0]!.context as Record<string, unknown>;
    expect(context.children).toBe(400);
    expect(new TextEncoder().encode(JSON.stringify(context)).length).toBeLessThanOrEqual(2048);
    const outline = String(context.outline);
    expect(outline.length).toBeLessThanOrEqual(600);
    // The adaptive skeleton shows a few children and counts the rest.
    expect(outline).toContain("more: li×");
    expect(String(context.text).length).toBeLessThanOrEqual(301); // 300 + ellipsis
    postBridge({ type: "plannotator-bridge-cancel-selection" });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "drag" });
    document.body.replaceChildren();
  });

  test("marker click ownership is identity-gated, not selector-gated (D5)", async () => {
    // A page element spoofing our marker attributes is NOT a viewer overlay:
    // it hovers and annotates like any other element.
    document.body.innerHTML = "<div data-plannotator-marker class=\"fake-marker\">7</div><p id=\"pin-me\">Pinned text</p>";
    postBridge({ type: "plannotator-bridge-set-vim-mode", enabled: false });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "pinpoint" });

    const spoof = document.querySelector<HTMLElement>("div.fake-marker");
    if (!spoof) throw new Error("spoof fixture missing");
    hoverAt(spoof, 40, 40);
    expect(
      document.querySelector<HTMLElement>("[data-plannotator-pinpoint-box]")?.style.display,
    ).toBe("block");
    const { click, messages } = await clickAndCollectSelection(spoof, 40, 40);
    expect(click.defaultPrevented).toBe(true);
    expect(messages.length).toBe(1);
    expect(messages[0]!.text).toBe("7");

    // A REAL placed marker owns its click: it posts mark-click (which the
    // parent maps to focusing the annotation in the panel), not a selection.
    postBridge({
      type: "plannotator-bridge-find-and-mark",
      id: "badge-owner",
      originalText: "Text that exists nowhere on this page",
      annotationType: "comment",
      anchor: { selector: "#pin-me", tagName: "p" },
    });
    await flushOverlay();
    const realMarker = markersFor("badge-owner")[0];
    if (!realMarker) throw new Error("real marker missing");
    const collected: Array<Record<string, unknown>> = [];
    const collect = (event: MessageEvent) => {
      const data = bridgeMessageData(event);
      if (
        data?.type === "plannotator-bridge-selection"
        || data?.type === "plannotator-bridge-mark-click"
      ) collected.push(data);
    };
    window.addEventListener("message", collect);
    realMarker.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    window.removeEventListener("message", collect);
    expect(collected).toEqual([
      { type: "plannotator-bridge-mark-click", id: "badge-owner" },
    ]);

    postBridge({ type: "plannotator-bridge-clear-marks" });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "drag" });
    document.body.replaceChildren();
  });

  // --- Shift-click multi-select: several elements, ONE draft comment ---

  const MULTI_MARKUP = [
    '<div id="hero">',
    '<p class="alpha">Alpha text</p>',
    '<p class="beta">Beta text</p>',
    '<p class="gamma">Gamma text</p>',
    "</div>",
  ].join("");

  type BridgeData = Record<string, unknown>;

  /** Collect bridge messages of the given types across one synchronous action. */
  async function collectMessages(
    types: string[],
    action: () => void,
  ): Promise<BridgeData[]> {
    await new Promise((resolve) => setTimeout(resolve, 0)); // flush queued posts
    const messages: BridgeData[] = [];
    const collect = (event: MessageEvent) => {
      const data = bridgeMessageData(event);
      if (data && types.includes(String(data.type))) messages.push(data);
    };
    window.addEventListener("message", collect);
    action();
    await new Promise((resolve) => setTimeout(resolve, 0));
    window.removeEventListener("message", collect);
    return messages;
  }

  function clickAt(el: Element, x: number, y: number, shift: boolean) {
    el.dispatchEvent(new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      clientX: x,
      clientY: y,
      shiftKey: shift,
    }));
  }

  function pinnedBoxCount(): number {
    return document.querySelectorAll("[data-plannotator-pinpoint-box][data-pinned]").length;
  }

  async function startMultiDraft(options?: { arm?: boolean }): Promise<{
    primaryKey: string;
    keys: Map<string, string>; // className -> target key
  }> {
    postBridge({ type: "plannotator-bridge-set-vim-mode", enabled: false });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "pinpoint" });
    const alpha = document.querySelector<HTMLElement>("p.alpha")!;
    const selections = await collectMessages(
      ["plannotator-bridge-selection"],
      () => clickAt(alpha, 20, 20, false),
    );
    expect(selections.length).toBe(1);
    expect(selections[0]!.pinpoint).toBe(true);
    expect(typeof selections[0]!.targetKey).toBe("string");
    expect(selections[0]!.targetLabel).toBe("Paragraph");
    const primaryKey = String(selections[0]!.targetKey);
    // The parent arms multi-select only when its comment composer mirrors the
    // draft — replayed here unless the test wants an UNARMED draft.
    if (options?.arm !== false) {
      postBridge({ type: "plannotator-bridge-arm-multi-select", key: primaryKey });
    }
    const keys = new Map<string, string>();
    keys.set("alpha", primaryKey);
    return { primaryKey, keys };
  }

  test("pinpoint and shift-click take separate displayed context snapshots", async () => {
    document.body.innerHTML = '<img id="cart-image" alt="Cart illustration">' + MULTI_MARKUP;
    const root = document.documentElement;
    const postConfig = (attributes: unknown) => postBridge({ type: "plannotator-bridge-set-displayed-context", attributes });
    postConfig([{ key: "state", attribute: "data-demo-state" }]);
    postBridge({ type: "plannotator-bridge-set-vim-mode", enabled: false });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "pinpoint" });
    try {
      root.setAttribute("data-demo-state", "empty");
      const [pin] = await collectMessages(["plannotator-bridge-selection"], () =>
        clickAt(document.querySelector("#cart-image")!, 10, 10, false));
      expect(pin).toMatchObject({ pinpoint: true, displayedContext: { entries: [{ key: "state", value: "empty" }] } });
      postBridge({ type: "plannotator-bridge-arm-multi-select", key: pin!.targetKey });
      root.setAttribute("data-demo-state", "full");
      const [extra] = await collectMessages(["plannotator-bridge-multi-target-added"], () =>
        clickAt(document.querySelector(".beta")!, 40, 40, true));
      expect(extra).toMatchObject({ text: "Beta text", displayedContext: { entries: [{ key: "state", value: "full" }] } });
    } finally {
      postConfig([]);
      postBridge({ type: "plannotator-bridge-cancel-selection" });
      root.removeAttribute("data-demo-state");
      document.body.replaceChildren();
    }
  });

  test("shift-click additional targets carry their own (smaller) element context", async () => {
    document.body.innerHTML = MULTI_MARKUP;
    const { keys } = await startMultiDraft();
    const beta = document.querySelector<HTMLElement>("p.beta")!;
    const added = await collectMessages(
      ["plannotator-bridge-multi-target-added"],
      () => clickAt(beta, 40, 40, true),
    );
    expect(added.length).toBe(1);
    const context = added[0]!.context as Record<string, unknown>;
    expect(context.tag).toBe("p");
    expect(context.path).toBe("body > div#hero > p.beta");
    expect(context.text).toBe("Beta text");
    expect(new TextEncoder().encode(JSON.stringify(context)).length).toBeLessThanOrEqual(1024);
    expect(keys.get("alpha")).toBeTruthy();
    postBridge({ type: "plannotator-bridge-cancel-selection" });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "drag" });
    document.body.replaceChildren();
  });

  test("a shift-clicked image names which image it is, like the primary", async () => {
    document.body.innerHTML = MULTI_MARKUP + '<img id="extra" alt="Pricing chart" src="/img/pricing.png?x=1">';
    await startMultiDraft();
    const img = document.querySelector<HTMLElement>("img#extra")!;
    const added = await collectMessages(
      ["plannotator-bridge-multi-target-added"],
      () => clickAt(img, 60, 60, true),
    );
    expect(added.length).toBe(1);
    expect(added[0]!.text).toBe('[element: Image "Pricing chart" (pricing.png)]');
    postBridge({ type: "plannotator-bridge-cancel-selection" });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "drag" });
    document.body.replaceChildren();
  });

  test("shift-click adds targets to the SAME draft and toggles them off again", async () => {
    document.body.innerHTML = MULTI_MARKUP;
    const { keys } = await startMultiDraft();
    const beta = document.querySelector<HTMLElement>("p.beta")!;
    const gamma = document.querySelector<HTMLElement>("p.gamma")!;

    // Shift-click beta: joins the draft, posts a validated target DTO, and
    // gets its own pinned outline box (primary keeps the main box).
    const added = await collectMessages(
      ["plannotator-bridge-multi-target-added"],
      () => clickAt(beta, 40, 40, true),
    );
    expect(added.length).toBe(1);
    expect(added[0]!.label).toBe("Paragraph");
    expect(added[0]!.text).toBe("Beta text");
    const betaAnchor = added[0]!.anchor as { selector: string };
    const betaMatches = document.querySelectorAll(betaAnchor.selector);
    expect(betaMatches.length).toBe(1);
    expect(betaMatches[0]).toBe(beta);
    keys.set("beta", String(added[0]!.key));
    expect(pinnedBoxCount()).toBe(2);

    const addedGamma = await collectMessages(
      ["plannotator-bridge-multi-target-added"],
      () => clickAt(gamma, 60, 60, true),
    );
    expect(addedGamma.length).toBe(1);
    expect(pinnedBoxCount()).toBe(3);

    // Shift-click beta AGAIN: toggle-off by DOM identity — the removal is
    // echoed to the parent and beta's outline box disappears.
    const removed = await collectMessages(
      ["plannotator-bridge-multi-target-added", "plannotator-bridge-multi-target-removed"],
      () => clickAt(beta, 40, 40, true),
    );
    expect(removed.length).toBe(1);
    expect(removed[0]!.type).toBe("plannotator-bridge-multi-target-removed");
    expect(removed[0]!.key).toBe(keys.get("beta"));
    expect(pinnedBoxCount()).toBe(2);

    postBridge({ type: "plannotator-bridge-cancel-selection" });
    expect(pinnedBoxCount()).toBe(0);
    postBridge({ type: "plannotator-bridge-set-input-method", method: "drag" });
    document.body.replaceChildren();
  });

  test("create-mark commits every draft target under ONE id with ONE badge number", async () => {
    document.body.innerHTML = MULTI_MARKUP;
    await startMultiDraft();
    clickAt(document.querySelector("p.beta")!, 40, 40, true);
    clickAt(document.querySelector("p.gamma")!, 60, 60, true);
    await new Promise((resolve) => setTimeout(resolve, 0));

    postBridge({
      type: "plannotator-bridge-create-mark",
      id: "multi-commit",
      annotationType: "comment",
    });

    // Primary + beta + gamma all render placed markers under the SAME id —
    // and every marker for this grouped annotation shows the SAME number.
    // Numbering derives from the annotation collection, never target count.
    const commitMarkers = markersFor("multi-commit");
    expect(commitMarkers.length).toBeGreaterThanOrEqual(2);
    for (const marker of commitMarkers) {
      expect(markerNumber(marker)).toBe("1");
      expect(marker.getAttribute("aria-label")).toBe("Comment 1");
    }
    expect(pinnedBoxCount()).toBe(0); // draft state fully cleared

    // A SECOND annotation numbers 2 — multi-target markers consumed one slot.
    postBridge({
      type: "plannotator-bridge-find-and-mark",
      id: "second-ann",
      originalText: "Text that exists nowhere on this page",
      annotationType: "comment",
      anchor: { selector: "#hero", tagName: "div" },
    });
    await flushOverlay();
    const numbers = visibleMarkers().map((b) => markerNumber(b));
    expect(numbers).toContain("2");
    expect(numbers.filter((n) => n === "1").length).toBeGreaterThanOrEqual(2);
    expect(numbers.filter((n) => n === "2").length).toBe(1);

    postBridge({ type: "plannotator-bridge-clear-marks" });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "drag" });
    document.body.replaceChildren();
  });

  test("removing the primary promotes the next target; removing the last cancels", async () => {
    document.body.innerHTML = MULTI_MARKUP;
    const { primaryKey } = await startMultiDraft();
    const beta = document.querySelector<HTMLElement>("p.beta")!;
    clickAt(beta, 40, 40, true);
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Shift-click the PRIMARY: it is removed and beta is promoted.
    const removals = await collectMessages(
      ["plannotator-bridge-multi-target-removed"],
      () => clickAt(document.querySelector("p.alpha")!, 20, 20, true),
    );
    expect(removals.length).toBe(1);
    expect(removals[0]!.key).toBe(primaryKey);
    expect(pinnedBoxCount()).toBe(1); // only the promoted primary's main box

    // Committing now marks the PROMOTED element (beta), not alpha.
    postBridge({
      type: "plannotator-bridge-create-mark",
      id: "promoted-commit",
      annotationType: "comment",
    });
    const promotedMarkers = markersFor("promoted-commit");
    expect(promotedMarkers.length).toBe(1);
    const promotedScroll = collectScrollTargets(() => {
      postBridge({ type: "plannotator-bridge-scroll-to", id: "promoted-commit" });
    });
    expect(promotedScroll[0]).toBe(document.querySelector("p.beta"));
    postBridge({ type: "plannotator-bridge-clear-marks" });

    // Fresh draft with ONLY a primary: shift-clicking it cancels the draft —
    // a later create-mark must commit nothing.
    const again = await startMultiDraft();
    const cancel = await collectMessages(
      ["plannotator-bridge-multi-target-removed"],
      () => clickAt(document.querySelector("p.alpha")!, 20, 20, true),
    );
    expect(cancel.length).toBe(1);
    expect(cancel[0]!.key).toBe(again.primaryKey);
    expect(pinnedBoxCount()).toBe(0);
    postBridge({
      type: "plannotator-bridge-create-mark",
      id: "cancelled-commit",
      annotationType: "comment",
    });
    expect(markersFor("cancelled-commit").length).toBe(0);
    expect(visibleMarkers().length).toBe(0);

    postBridge({ type: "plannotator-bridge-set-input-method", method: "drag" });
    document.body.replaceChildren();
  });

  test("UNARMED pinpoint drafts refuse the shift-toggle (D1: quickLabel-style modes)", async () => {
    // The parent only mirrors targets while the comment composer owns the
    // draft; quickLabel/redline drafts never send arm-multi-select. A
    // shift-click on such a draft must NOT accumulate bridge-side targets the
    // saved annotation would not carry — it behaves as a plain click.
    document.body.innerHTML = MULTI_MARKUP;
    await startMultiDraft({ arm: false });
    const beta = document.querySelector<HTMLElement>("p.beta")!;

    const messages = await collectMessages(
      ["plannotator-bridge-multi-target-added", "plannotator-bridge-selection"],
      () => clickAt(beta, 40, 40, true),
    );
    // No multi-target-added; the shift-click replaced the draft instead.
    expect(messages.length).toBe(1);
    expect(messages[0]!.type).toBe("plannotator-bridge-selection");
    expect(messages[0]!.text).toBe("Beta text");
    expect(pinnedBoxCount()).toBe(1); // only the (new) primary's main box

    // Committing registers nothing beyond the new primary — no orphan pins.
    postBridge({
      type: "plannotator-bridge-create-mark",
      id: "unarmed-commit",
      annotationType: "comment",
    });
    expect(markersFor("unarmed-commit").length).toBeLessThanOrEqual(1);

    postBridge({ type: "plannotator-bridge-clear-marks" });
    postBridge({ type: "plannotator-bridge-cancel-selection" });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "drag" });
    document.body.replaceChildren();
  });

  test("a stale or mismatched arm key never arms a draft", async () => {
    document.body.innerHTML = MULTI_MARKUP;
    await startMultiDraft({ arm: false });
    postBridge({ type: "plannotator-bridge-arm-multi-select", key: "not-the-primary" });
    const messages = await collectMessages(
      ["plannotator-bridge-multi-target-added"],
      () => clickAt(document.querySelector("p.beta")!, 40, 40, true),
    );
    expect(messages.length).toBe(0);
    postBridge({ type: "plannotator-bridge-cancel-selection" });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "drag" });
    document.body.replaceChildren();
  });

  test("arming is per-draft: a NEW draft after an armed one starts unarmed (D1-R)", async () => {
    // The stale-arm regression: comment-mode draft gets armed, the user
    // switches to a mode the parent does not mirror (quick label posts
    // nothing to the bridge), then starts a NEW draft with a plain click.
    // Without a per-draft reset the old arm leaks into the new draft and the
    // bridge accumulates outlines/pins the saved annotation will not carry.
    document.body.innerHTML = MULTI_MARKUP;
    const { primaryKey } = await startMultiDraft(); // armed comment draft
    postBridge({ type: "plannotator-bridge-arm-multi-select", key: primaryKey });

    // New draft via plain click (no cancel-selection, no re-arm) — exactly
    // what a toolbar mode change followed by a pinpoint click produces.
    const beta = document.querySelector<HTMLElement>("p.beta")!;
    await collectMessages(["plannotator-bridge-selection"], () => clickAt(beta, 40, 40, false));

    // Shift-click on the unarmed new draft must NOT add a target.
    const added = await collectMessages(
      ["plannotator-bridge-multi-target-added"],
      () => clickAt(document.querySelector("p.gamma") ?? document.querySelector("p.alpha")!, 40, 40, true),
    );
    expect(added.length).toBe(0);

    // Committing the new draft registers at most its own primary: no orphans.
    postBridge({
      type: "plannotator-bridge-create-mark",
      id: "stale-arm-commit",
      annotationType: "comment",
    });
    expect(markersFor("stale-arm-commit").length).toBeLessThanOrEqual(1);

    postBridge({ type: "plannotator-bridge-clear-marks" });
    postBridge({ type: "plannotator-bridge-cancel-selection" });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "drag" });
    document.body.replaceChildren();
  });

  test("remove-target is idempotent and resyncs a forged primary removal (D4)", async () => {
    document.body.innerHTML = MULTI_MARKUP;
    const { primaryKey } = await startMultiDraft();
    const added = await collectMessages(
      ["plannotator-bridge-multi-target-added"],
      () => clickAt(document.querySelector("p.beta")!, 40, 40, true),
    );
    const betaKey = String(added[0]!.key);
    expect(pinnedBoxCount()).toBe(2);

    // Forged-removal scenario: the parent believed the primary was removed
    // (hostile multi-target-removed) and echoes remove-target back. The
    // bridge, which never removed it, now performs the SAME promotion —
    // both sides converge on beta as the primary.
    postBridge({ type: "plannotator-bridge-remove-target", key: primaryKey });
    expect(pinnedBoxCount()).toBe(1);

    // Idempotency: the same removal again (double echo) is a no-op.
    postBridge({ type: "plannotator-bridge-remove-target", key: primaryKey });
    expect(pinnedBoxCount()).toBe(1);

    // Committing pins the promoted element (beta), matching the parent model.
    postBridge({
      type: "plannotator-bridge-create-mark",
      id: "resync-commit",
      annotationType: "comment",
    });
    expect(markersFor("resync-commit").length).toBe(1);
    postBridge({ type: "plannotator-bridge-clear-marks" });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "drag" });
    void betaKey;
    document.body.replaceChildren();
  });

  test("parent-initiated remove-target mirrors without echoing back", async () => {
    document.body.innerHTML = MULTI_MARKUP;
    await startMultiDraft();
    const added = await collectMessages(
      ["plannotator-bridge-multi-target-added"],
      () => clickAt(document.querySelector("p.beta")!, 40, 40, true),
    );
    const betaKey = String(added[0]!.key);
    expect(pinnedBoxCount()).toBe(2);

    const echoes = await collectMessages(
      ["plannotator-bridge-multi-target-removed"],
      () => postBridge({ type: "plannotator-bridge-remove-target", key: betaKey }),
    );
    expect(echoes.length).toBe(0); // the parent already updated its own list
    expect(pinnedBoxCount()).toBe(1);

    // flash-target on the survivor must not throw or change draft state.
    postBridge({ type: "plannotator-bridge-flash-target", key: betaKey });
    expect(pinnedBoxCount()).toBe(1);

    postBridge({ type: "plannotator-bridge-cancel-selection" });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "drag" });
    document.body.replaceChildren();
  });

  test("the multi-target draft is capped at 16 additional targets in the bridge", async () => {
    const paragraphs: string[] = [];
    for (let i = 0; i < 20; i++) paragraphs.push(`<p class="cap-${i}">Cap target ${i}</p>`);
    document.body.innerHTML = `<div id="cap-stage">${paragraphs.join("")}</div>`;
    postBridge({ type: "plannotator-bridge-set-vim-mode", enabled: false });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "pinpoint" });
    const primarySelections = await collectMessages(
      ["plannotator-bridge-selection"],
      () => clickAt(document.querySelector("p.cap-0")!, 10, 10, false), // primary
    );
    postBridge({
      type: "plannotator-bridge-arm-multi-select",
      key: String(primarySelections[0]!.targetKey),
    });

    const added = await collectMessages(
      ["plannotator-bridge-multi-target-added"],
      () => {
        for (let i = 1; i < 20; i++) {
          clickAt(document.querySelector(`p.cap-${i}`)!, 10 + i, 10, true);
        }
      },
    );
    expect(added.length).toBe(16);

    postBridge({ type: "plannotator-bridge-cancel-selection" });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "drag" });
    document.body.replaceChildren();
  });

  test("arm-multi-select { max } lowers the draft cap for THAT draft only; absent max keeps 16", async () => {
    // A host with a smaller product cap arms the draft with it so the in-page
    // shift-toggle stops where the saved annotation would, instead of letting
    // pins accumulate that the host will later trim. The cap is per draft:
    // the next draft armed without one is back at the package's 16.
    const paragraphs: string[] = [];
    for (let i = 0; i < 20; i++) paragraphs.push(`<p class="hcap-${i}">Host cap target ${i}</p>`);
    document.body.innerHTML = `<div id="hcap-stage">${paragraphs.join("")}</div>`;
    postBridge({ type: "plannotator-bridge-set-vim-mode", enabled: false });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "pinpoint" });
    const first = await collectMessages(
      ["plannotator-bridge-selection"],
      () => clickAt(document.querySelector("p.hcap-0")!, 10, 10, false),
    );
    postBridge({
      type: "plannotator-bridge-arm-multi-select",
      key: String(first[0]!.targetKey),
      max: 2,
    });
    const capped = await collectMessages(
      ["plannotator-bridge-multi-target-added"],
      () => {
        for (let i = 1; i < 10; i++) clickAt(document.querySelector(`p.hcap-${i}`)!, 10 + i, 10, true);
      },
    );
    expect(capped.length).toBe(2);
    postBridge({ type: "plannotator-bridge-cancel-selection" });

    // Next draft, armed without a max: the package cap applies again.
    const second = await collectMessages(
      ["plannotator-bridge-selection"],
      () => clickAt(document.querySelector("p.hcap-0")!, 10, 10, false),
    );
    postBridge({
      type: "plannotator-bridge-arm-multi-select",
      key: String(second[0]!.targetKey),
    });
    const uncapped = await collectMessages(
      ["plannotator-bridge-multi-target-added"],
      () => {
        for (let i = 1; i < 20; i++) clickAt(document.querySelector(`p.hcap-${i}`)!, 10 + i, 10, true);
      },
    );
    expect(uncapped.length).toBe(16);

    // A max above the package cap, or garbage, never raises it.
    postBridge({ type: "plannotator-bridge-cancel-selection" });
    const third = await collectMessages(
      ["plannotator-bridge-selection"],
      () => clickAt(document.querySelector("p.hcap-0")!, 10, 10, false),
    );
    postBridge({
      type: "plannotator-bridge-arm-multi-select",
      key: String(third[0]!.targetKey),
      max: 999,
    });
    const clamped = await collectMessages(
      ["plannotator-bridge-multi-target-added"],
      () => {
        for (let i = 1; i < 20; i++) clickAt(document.querySelector(`p.hcap-${i}`)!, 10 + i, 10, true);
      },
    );
    expect(clamped.length).toBe(16);

    postBridge({ type: "plannotator-bridge-cancel-selection" });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "drag" });
    document.body.replaceChildren();
  });

  test("report-unanchored answers with the complete set once, empty included, after the restore batch", async () => {
    // A fresh document whose restores all succeed never changes the set
    // from its initial empty state, so change-only emission stays silent
    // and a host could never learn that a previous orphan re-anchored. The
    // parent's explicit request forces one emission after the next complete
    // pass; ordinary change-only behavior resumes after it.
    const reports: string[][] = [];
    const listener = (e: MessageEvent) => {
      const d = bridgeMessageData(e);
      if (d && d.type === "plannotator-bridge-unanchored") reports.push(d.ids as string[]);
    };
    window.addEventListener("message", listener);
    try {
      document.body.innerHTML = "<p>Report target copy</p>";
      postBridge({ type: "plannotator-bridge-clear-marks" });
      await flushOverlay();
      const baseline = reports.length;
      // Everything restores: change-only would emit nothing.
      postBridge({
        type: "plannotator-bridge-find-and-mark",
        id: "report-live",
        originalText: "Report target copy",
        annotationType: "comment",
      });
      postBridge({ type: "plannotator-bridge-report-unanchored" });
      await flushOverlay();
      expect(reports.length).toBe(baseline + 1);
      expect(reports.at(-1)).toEqual([]);
      // The request is consumed: an idle pass emits nothing more.
      postBridge({ type: "plannotator-bridge-sync-annotations", annotations: [] });
      await flushOverlay();
      expect(reports.length).toBe(baseline + 1);
      // With a failure in the batch the forced report carries it, once.
      postBridge({
        type: "plannotator-bridge-find-and-mark",
        id: "report-ghost",
        originalText: "Text this page never had",
        annotationType: "comment",
      });
      postBridge({ type: "plannotator-bridge-report-unanchored" });
      await flushOverlay();
      expect(reports.at(-1)).toEqual(["report-ghost"]);
      expect(reports.length).toBe(baseline + 2);
    } finally {
      window.removeEventListener("message", listener);
      postBridge({ type: "plannotator-bridge-clear-marks" });
      document.body.replaceChildren();
    }
  });

  test("scroll-to honors an explicit behavior and stays smooth without one", async () => {
    // Reduced motion is not observable across the iframe boundary, so the
    // parent passes it as behavior: 'auto'. Absent, the scroll must stay
    // smooth: hosts that never pass it see no change.
    document.body.innerHTML = "<p class=\"scroll-target\">Scroll behavior target</p>";
    postBridge({
      type: "plannotator-bridge-find-and-mark",
      id: "scroll-behavior",
      originalText: "Scroll behavior target",
      annotationType: "comment",
    });
    await flushOverlay();
    const behaviors: Array<ScrollBehavior | undefined> = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element, arg?: boolean | ScrollIntoViewOptions) {
      behaviors.push(typeof arg === "object" && arg ? arg.behavior : undefined);
    };
    try {
      postBridge({ type: "plannotator-bridge-scroll-to", id: "scroll-behavior" });
      postBridge({ type: "plannotator-bridge-scroll-to", id: "scroll-behavior", behavior: "auto" });
      postBridge({ type: "plannotator-bridge-scroll-to", id: "scroll-behavior", behavior: "instant" });
    } finally {
      Element.prototype.scrollIntoView = original;
    }
    // Absent: smooth. 'auto': honored. Anything else: smooth (fail closed).
    expect(behaviors).toEqual(["smooth", "auto", "smooth"]);
    postBridge({ type: "plannotator-bridge-remove-mark", id: "scroll-behavior" });
    document.body.replaceChildren();
  });

  test("find-and-mark restores additional anchors as same-numbered pins, fail-closed", async () => {
    document.body.innerHTML = MULTI_MARKUP;
    postBridge({
      type: "plannotator-bridge-find-and-mark",
      id: "restore-multi",
      originalText: "Alpha text",
      annotationType: "comment",
      anchor: { selector: "p.alpha", tagName: "p", text: "Alpha text" },
      additionalAnchors: [
        { selector: "p.beta", tagName: "p", text: "Beta text" },
        // Stale snapshot: this anchor must NOT resolve (no pin, no mis-mark).
        { selector: "p.gamma", tagName: "p", text: "Stale snapshot" },
      ],
    });
    await flushOverlay();

    // Primary restored as an anchored element marker + overlay highlight;
    // beta restored as a marker sharing the SAME number; gamma failed closed
    // (stale snapshot resolves nothing — no marker, no mis-highlight).
    const restoreMarkers = markersFor("restore-multi");
    expect(restoreMarkers.length).toBe(2);
    for (const marker of restoreMarkers) expect(markerNumber(marker)).toBe("1");
    expect(
      visibleHighlights("pn-hl-comment").some(
        (el) => el.getAttribute("data-annotation-id") === "restore-multi",
      ),
    ).toBe(true);
    expect(document.querySelector("[data-bind-id]")).toBeNull();

    postBridge({ type: "plannotator-bridge-remove-mark", id: "restore-multi" });
    expect(markersFor("restore-multi").length).toBe(0);
    expect(
      visibleHighlights().some(
        (el) => el.getAttribute("data-annotation-id") === "restore-multi",
      ),
    ).toBe(false);
    document.body.replaceChildren();
  });

  test("hover hit-testing never storms document-wide queries per mousemove", () => {
    // The old hover path rebuilt the semantic target graph (three
    // document-wide querySelectorAll sweeps) on every pointer frame. The new
    // path is per-event hit-testing: element identity plus closest() walks,
    // zero document-wide queries. Graph builds remain click/vim-time only.
    document.body.innerHTML = SIGNOFF_MARKUP;
    postBridge({ type: "plannotator-bridge-set-vim-mode", enabled: false });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "pinpoint" });

    const targets = Array.from(document.querySelectorAll<HTMLElement>("span, div, section"));
    const originalQsa = document.querySelectorAll.bind(document);
    let documentWideQueries = 0;
    (document as { querySelectorAll: typeof document.querySelectorAll }).querySelectorAll = ((
      ...args: Parameters<typeof document.querySelectorAll>
    ) => {
      documentWideQueries += 1;
      return originalQsa(...args);
    }) as typeof document.querySelectorAll;

    try {
      let x = 0;
      for (let i = 0; i < 30; i++) {
        const el = targets[i % targets.length]!;
        hoverAt(el, (x += 23), 90);
      }
      expect(documentWideQueries).toBe(0);
    } finally {
      (document as { querySelectorAll: typeof document.querySelectorAll }).querySelectorAll = originalQsa;
      postBridge({ type: "plannotator-bridge-set-input-method", method: "drag" });
      document.body.replaceChildren();
    }
  });

  // --- Placed-marker overlay: geometry, lifecycle, and isolation ------------

  const rectOf = (x: number, y: number, width: number, height: number) => ({
    x, y, width, height,
    top: y, left: x, right: x + width, bottom: y + height,
    toJSON: () => ({}),
  }) as DOMRect;

  /** Enable "layout" in happy-dom: give the body a real rect. */
  async function withLayout(run: () => void | Promise<void>) {
    const originalBodyRect = document.body.getBoundingClientRect;
    document.body.getBoundingClientRect = () => rectOf(0, 0, 1024, 768);
    try {
      await run();
    } finally {
      document.body.getBoundingClientRect = originalBodyRect;
    }
  }

  test("annotation overlay is layout-neutral: page DOM untouched, host outside body, pointer-transparent", async () => {
    document.body.innerHTML = [
      '<div id="hero"><p class="intro">Anchor target text</p><p>Second paragraph</p></div>',
    ].join("");
    const pageSnapshot = document.body.innerHTML;

    postBridge({
      type: "plannotator-bridge-find-and-mark",
      id: "neutral-a",
      originalText: "Anchor target text",
      annotationType: "comment",
      anchor: { selector: "#hero", tagName: "div" },
    });
    await flushOverlay();
    postBridge({
      type: "plannotator-bridge-find-and-mark",
      id: "neutral-b",
      originalText: "Second paragraph",
      annotationType: "deletion",
    });
    await flushOverlay();
    postBridge({
      type: "plannotator-bridge-sync-annotations",
      annotations: [{ id: "neutral-a", number: 1 }, { id: "neutral-b", number: 2 }],
    });
    postBridge({ type: "plannotator-bridge-focus-mark", id: "neutral-b" });
    collectScrollTargets(() => {
      postBridge({ type: "plannotator-bridge-scroll-to", id: "neutral-a" });
    });

    // The author DOM is byte-identical after restore + sync + focus + scroll.
    expect(document.body.innerHTML).toBe(pageSnapshot);
    // Overlay artifacts live OUTSIDE the page's layout, on the root element.
    const host = overlayHost();
    if (!host) throw new Error("overlay host missing");
    expect(host.parentElement).toBe(document.documentElement);
    expect(document.body.contains(host)).toBe(false);
    expect(document.body.querySelector("[data-plannotator-marker]")).toBeNull();
    expect(host.style.position).toBe("fixed");
    expect(host.style.pointerEvents).toBe("none");
    expect(host.style.zIndex).toBe("2147483647");
    // Markers render (numbered, accessible buttons) despite touching nothing.
    expect(markersFor("neutral-a").length).toBe(1);
    expect(markersFor("neutral-b").length).toBe(1);

    postBridge({ type: "plannotator-bridge-focus-mark", id: null });
    postBridge({ type: "plannotator-bridge-clear-marks" });
    document.body.replaceChildren();
  });

  test("marker reprojects the stored relative point against fresh geometry (no stored pixels)", async () => {
    document.body.innerHTML = '<div id="geo">Geo target</div>';
    const geo = document.querySelector<HTMLElement>("#geo")!;
    await withLayout(async () => {
      geo.getBoundingClientRect = () => rectOf(100, 50, 200, 100);
      postBridge({
        type: "plannotator-bridge-find-and-mark",
        id: "geo-ann",
        originalText: "Text that exists nowhere on this page",
        annotationType: "comment",
        anchor: { selector: "#geo", tagName: "div", point: { x: 0.25, y: 0.5 } },
      });
      await flushOverlay();
      const first = markersFor("geo-ann");
      expect(first.length).toBe(1);
      expect(first[0]!.style.left).toBe("150px");
      expect(first[0]!.style.top).toBe("100px");

      // The element moves and resizes (responsive rerender): the marker
      // reprojects the NORMALIZED point against the new rect — it never
      // reuses the old pixels.
      geo.getBoundingClientRect = () => rectOf(300, 50, 100, 100);
      postBridge({ type: "plannotator-bridge-sync-annotations", annotations: [] });
      const moved = markersFor("geo-ann");
      expect(moved.length).toBe(1);
      expect(moved[0]!.style.left).toBe("325px");
      expect(moved[0]!.style.top).toBe("100px");
    });
    postBridge({ type: "plannotator-bridge-clear-marks" });
    document.body.replaceChildren();
  });

  test("pinpoint click captures the normalized selected point onto the posted anchor", async () => {
    document.body.innerHTML = '<p id="cap">Capture me</p>';
    const cap = document.querySelector<HTMLElement>("#cap")!;
    postBridge({ type: "plannotator-bridge-set-vim-mode", enabled: false });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "pinpoint" });
    const originalBodyRect = document.body.getBoundingClientRect;
    document.body.getBoundingClientRect = () => rectOf(0, 0, 1024, 768);
    cap.getBoundingClientRect = () => rectOf(100, 50, 200, 100);
    try {
      const { messages } = await clickAndCollectSelection(cap, 150, 100);
      expect(messages.length).toBe(1);
      const anchor = messages[0]!.anchor as { point?: { x: number; y: number } };
      expect(anchor.point).toEqual({ x: 0.25, y: 0.5 });

      // Committing places the marker at the captured point's projection.
      postBridge({
        type: "plannotator-bridge-create-mark",
        id: "cap-ann",
        annotationType: "comment",
      });
      const committed = markersFor("cap-ann");
      expect(committed.length).toBe(1);
      expect(committed[0]!.style.left).toBe("150px");
      expect(committed[0]!.style.top).toBe("100px");
    } finally {
      document.body.getBoundingClientRect = originalBodyRect;
    }
    postBridge({ type: "plannotator-bridge-clear-marks" });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "drag" });
    document.body.replaceChildren();
  });

  /** Advance the bridge's re-search generation like a real invalidation
   * signal would. Dead-target re-resolution is generation-gated (M3): only
   * text-capable signals (page mutations, settle events, frame loads) unlock
   * it. happy-dom's MutationObserver stops delivering once the overlay host
   * holds an SVG marker (environment bug — real browsers are unaffected), so
   * tests use the settle-event signal, which is synchronous and equivalent. */
  function bumpDomGeneration() {
    document.body.dispatchEvent(new Event("animationend", { bubbles: true }));
  }

  test("unresolved targets omit their markers instead of guessing", async () => {
    document.body.innerHTML = '<div data-testid="vanishing">Now you see me</div>';
    postBridge({
      type: "plannotator-bridge-find-and-mark",
      id: "vanish-ann",
      originalText: "Text that exists nowhere on this page",
      annotationType: "comment",
      anchor: { selector: 'div[data-testid="vanishing"]', tagName: "div" },
    });
    await flushOverlay();
    expect(markersFor("vanish-ann").length).toBe(1);

    // The page rerenders without the element: the anchor no longer resolves,
    // so the marker is omitted — never left floating over unrelated content.
    document.body.innerHTML = "<p>Completely different content</p>";
    bumpDomGeneration();
    postBridge({ type: "plannotator-bridge-sync-annotations", annotations: [] });
    expect(markersFor("vanish-ann").length).toBe(0);
    // The annotation record survives (it stays reachable via the panel), so
    // a page that brings the element back re-resolves and re-renders it
    // (once BOTH a new generation and the failure backoff have passed).
    document.body.innerHTML = '<div data-testid="vanishing">Back again</div>';
    advancePastDeadSearchBackoff();
    bumpDomGeneration();
    postBridge({ type: "plannotator-bridge-sync-annotations", annotations: [] });
    expect(markersFor("vanish-ann").length).toBe(1);

    postBridge({ type: "plannotator-bridge-clear-marks" });
    document.body.replaceChildren();
  });

  test("targets scrolled or clipped out of the viewport omit their markers", async () => {
    document.body.innerHTML = '<div id="offscreen">Off screen</div>';
    const el = document.querySelector<HTMLElement>("#offscreen")!;
    await withLayout(async () => {
      el.getBoundingClientRect = () => rectOf(100, -500, 200, 100); // above viewport
      postBridge({
        type: "plannotator-bridge-find-and-mark",
        id: "off-ann",
        originalText: "Text that exists nowhere on this page",
        annotationType: "comment",
        anchor: { selector: "#offscreen", tagName: "div" },
      });
      await flushOverlay();
      expect(markersFor("off-ann").length).toBe(0);

      el.getBoundingClientRect = () => rectOf(100, 2000, 200, 100); // below viewport
      postBridge({ type: "plannotator-bridge-sync-annotations", annotations: [] });
      expect(markersFor("off-ann").length).toBe(0);

      el.getBoundingClientRect = () => rectOf(100, 300, 200, 100); // scrolled back in
      postBridge({ type: "plannotator-bridge-sync-annotations", annotations: [] });
      expect(markersFor("off-ann").length).toBe(1);
    });
    postBridge({ type: "plannotator-bridge-clear-marks" });
    document.body.replaceChildren();
  });

  test("edge clamping keeps the full marker reachable; visually detached clamps are omitted", async () => {
    document.body.innerHTML = '<div id="edge">Edge</div><div id="sliver">S</div>';
    const edge = document.querySelector<HTMLElement>("#edge")!;
    const sliver = document.querySelector<HTMLElement>("#sliver")!;
    await withLayout(async () => {
      // A point at the exact left edge clamps to the 29px inset and stays
      // associated with its (40px-wide) target.
      edge.getBoundingClientRect = () => rectOf(0, 40, 40, 40);
      postBridge({
        type: "plannotator-bridge-find-and-mark",
        id: "edge-ann",
        originalText: "Text that exists nowhere on this page",
        annotationType: "comment",
        anchor: { selector: "#edge", tagName: "div", point: { x: 0, y: 0.5 } },
      });
      await flushOverlay();
      const clamped = markersFor("edge-ann");
      expect(clamped.length).toBe(1);
      expect(clamped[0]!.style.left).toBe("29px");
      expect(clamped[0]!.style.top).toBe("60px");

      // A fully visible 4px corner sliver still gets its marker: viewport
      // edges CLAMP, never omit (per the contract only clip-container
      // detachment omits). The raw point (2,4) sits inside the visible rect,
      // so association holds and the 29px inset is rendering-only. The old
      // behavior measured association AFTER clamping, creating a dead band
      // where fully visible edge-flush elements lost their markers.
      sliver.getBoundingClientRect = () => rectOf(0, 2, 4, 4);
      postBridge({
        type: "plannotator-bridge-find-and-mark",
        id: "sliver-ann",
        originalText: "Text that exists nowhere on this page either",
        annotationType: "comment",
        anchor: { selector: "#sliver", tagName: "div" },
      });
      await flushOverlay();
      const sliverMarkers = markersFor("sliver-ann");
      expect(sliverMarkers.length).toBe(1);
      expect(sliverMarkers[0]!.style.left).toBe("29px");
      expect(sliverMarkers[0]!.style.top).toBe("29px");
    });
    postBridge({ type: "plannotator-bridge-clear-marks" });
    document.body.replaceChildren();
  });

  test("coincident markers spread horizontally and deterministically", async () => {
    document.body.innerHTML = [
      '<div data-testid="co-a">A</div>',
      '<div data-testid="co-b">B</div>',
    ].join("");
    const a = document.querySelector<HTMLElement>('div[data-testid="co-a"]')!;
    const b = document.querySelector<HTMLElement>('div[data-testid="co-b"]')!;
    await withLayout(async () => {
      a.getBoundingClientRect = () => rectOf(100, 100, 50, 50);
      b.getBoundingClientRect = () => rectOf(100, 100, 50, 50);
      for (const [id, selector] of [["co-1", 'div[data-testid="co-a"]'], ["co-2", 'div[data-testid="co-b"]']] as const) {
        postBridge({
          type: "plannotator-bridge-find-and-mark",
          id,
          originalText: "Text that exists nowhere on this page",
          annotationType: "comment",
          anchor: { selector, tagName: "div" },
        });
        await flushOverlay();
      }
      // Same rounded point (125,125): the group spreads by 12.5px steps,
      // centered on the shared point, ordered by comment number.
      const one = markersFor("co-1");
      const two = markersFor("co-2");
      expect(one.length).toBe(1);
      expect(two.length).toBe(1);
      expect(one[0]!.style.left).toBe("118.75px");
      expect(two[0]!.style.left).toBe("131.25px");
      expect(one[0]!.style.top).toBe("125px");
      expect(two[0]!.style.top).toBe("125px");
      // Deterministic: a re-render yields identical placement.
      postBridge({ type: "plannotator-bridge-sync-annotations", annotations: [] });
      expect(markersFor("co-1")[0]!.style.left).toBe("118.75px");
      expect(markersFor("co-2")[0]!.style.left).toBe("131.25px");
    });
    postBridge({ type: "plannotator-bridge-clear-marks" });
    document.body.replaceChildren();
  });

  test("parent-synced numbering overrides registration order and renumbers markers", async () => {
    document.body.innerHTML = [
      '<div data-testid="n-a">A</div>',
      '<div data-testid="n-b">B</div>',
    ].join("");
    for (const [id, selector] of [["n-1", 'div[data-testid="n-a"]'], ["n-2", 'div[data-testid="n-b"]']] as const) {
      postBridge({
        type: "plannotator-bridge-find-and-mark",
        id,
        originalText: "Text that exists nowhere on this page",
        annotationType: "comment",
        anchor: { selector, tagName: "div" },
      });
      await flushOverlay();
    }
    // Pre-sync fallback: registration order.
    expect(markerNumber(markersFor("n-1")[0]!)).toBe("1");
    expect(markerNumber(markersFor("n-2")[0]!)).toBe("2");

    // The parent's ordered collection is authoritative — numbers follow it.
    postBridge({
      type: "plannotator-bridge-sync-annotations",
      annotations: [{ id: "n-2", number: 1 }, { id: "n-1", number: 2 }],
    });
    expect(markerNumber(markersFor("n-2")[0]!)).toBe("1");
    expect(markersFor("n-2")[0]!.getAttribute("aria-label")).toBe("Comment 1");
    expect(markerNumber(markersFor("n-1")[0]!)).toBe("2");
    expect(markersFor("n-1")[0]!.getAttribute("aria-label")).toBe("Comment 2");

    postBridge({ type: "plannotator-bridge-clear-marks" });
    document.body.replaceChildren();
  });

  test("malformed sync payloads are ignored or skipped at the bridge boundary", async () => {
    document.body.innerHTML = [
      '<div data-testid="m-a">A</div>',
      '<div data-testid="m-b">B</div>',
    ].join("");
    for (const [id, selector] of [["m-1", 'div[data-testid="m-a"]'], ["m-2", 'div[data-testid="m-b"]']] as const) {
      postBridge({
        type: "plannotator-bridge-find-and-mark",
        id,
        originalText: "Text that exists nowhere on this page",
        annotationType: "comment",
        anchor: { selector, tagName: "div" },
      });
      await flushOverlay();
    }
    postBridge({
      type: "plannotator-bridge-sync-annotations",
      annotations: [{ id: "m-1", number: 5 }, { id: "m-2", number: 6 }],
    });
    expect(markerNumber(markersFor("m-1")[0]!)).toBe("5");

    // A completely malformed list leaves the previous numbering untouched.
    postBridge({ type: "plannotator-bridge-sync-annotations", annotations: 42 });
    postBridge({ type: "plannotator-bridge-sync-annotations" });
    expect(markerNumber(markersFor("m-1")[0]!)).toBe("5");
    expect(markerNumber(markersFor("m-2")[0]!)).toBe("6");

    // Junk entries are skipped; only well-formed (id, integer >= 1) apply.
    postBridge({
      type: "plannotator-bridge-sync-annotations",
      annotations: [
        { id: "m-1", number: 7 },
        { id: "m-2", number: 0 },
        { id: "m-2", number: 2.5 },
        { id: "m-2", number: -3 },
        { id: 5, number: 2 },
        "junk",
        { id: "x".repeat(300), number: 2 },
      ],
    });
    expect(markerNumber(markersFor("m-1")[0]!)).toBe("7");
    // m-2 fell back to registration order (2), not a hostile number.
    expect(markerNumber(markersFor("m-2")[0]!)).toBe("2");

    postBridge({ type: "plannotator-bridge-clear-marks" });
    document.body.replaceChildren();
  });

  test("focus highlight covers EVERY rect of a multi-paragraph selection (partial-blue regression)", async () => {
    document.body.innerHTML = "<p>Alpha beta gamma delta</p>";
    const originalGetClientRects = Range.prototype.getClientRects;
    const originalBodyRect = document.body.getBoundingClientRect;
    document.body.getBoundingClientRect = () => rectOf(0, 0, 1024, 768);
    // A wrapped multi-line/multi-paragraph selection yields SEVERAL client
    // rects. The old .focused class landed on querySelector's FIRST inline
    // mark only; the overlay must cover every rect.
    (Range.prototype as unknown as { getClientRects: () => DOMRect[] }).getClientRects = () => [
      rectOf(10, 10, 100, 20),
      rectOf(10, 40, 80, 20),
    ];
    try {
      postBridge({
        type: "plannotator-bridge-find-and-mark",
        id: "focus-multi",
        originalText: "Alpha beta gamma delta",
        annotationType: "comment",
      });
      await flushOverlay();
      // Persistent comment highlight paints both rects.
      const commentRects = visibleHighlights("pn-hl-comment").filter(
        (el) => el.getAttribute("data-annotation-id") === "focus-multi",
      );
      expect(commentRects.length).toBe(2);

      postBridge({ type: "plannotator-bridge-focus-mark", id: "focus-multi" });
      const focusRects = visibleHighlights("pn-hl-focus").filter(
        (el) => el.getAttribute("data-annotation-id") === "focus-multi",
      );
      expect(focusRects.length).toBe(2);
      expect(focusRects.map((el) => el.style.top).sort()).toEqual(["10px", "40px"]);

      postBridge({ type: "plannotator-bridge-focus-mark", id: null });
      expect(visibleHighlights("pn-hl-focus").length).toBe(0);
    } finally {
      (Range.prototype as { getClientRects: typeof originalGetClientRects }).getClientRects =
        originalGetClientRects;
      document.body.getBoundingClientRect = originalBodyRect;
    }
    postBridge({ type: "plannotator-bridge-clear-marks" });
    document.body.replaceChildren();
  });

  test("a host's marker states and layout: a selected element keeps a ring, and the host hears where each marker is", async () => {
    document.body.innerHTML = '<p id="one">One</p><p id="two">Two</p>';
    const one = document.getElementById("one")!;
    const two = document.getElementById("two")!;
    one.getBoundingClientRect = () => rectOf(100, 100, 200, 40);
    two.getBoundingClientRect = () => rectOf(100, 300, 200, 40);
    const layouts: Record<string, unknown>[] = [];
    const collect = (event: MessageEvent) => {
      const message = bridgeMessageData(event);
      if (message?.type === "plannotator-bridge-marker-layout") layouts.push(message);
    };
    window.addEventListener("message", collect);
    try {
      await withLayout(async () => {
        for (const id of ["one", "two"]) {
          postBridge({
            type: "plannotator-bridge-find-and-mark",
            id,
            originalText: "",
            annotationType: "comment",
            anchor: { selector: `#${id}`, tagName: "p" },
          });
        }
        await flushOverlay();
        expect(layouts).toEqual([]);

        postBridge({ type: "plannotator-bridge-set-marker-layout", active: true });
        await flushOverlay();
        expect(layouts.at(-1)).toMatchObject({ markers: [["one", 200, 120], ["two", 200, 320]], selected: null });

        postBridge({ type: "plannotator-bridge-set-marker-states", states: { one: "selected", two: "resolved", three: "bogus" } });
        await flushOverlay();
        expect(markersFor("one")[0]!.getAttribute("data-state")).toBe("selected");
        expect(markersFor("two")[0]!.getAttribute("data-state")).toBe("resolved");
        const rings = visibleHighlights("pn-hl-ring");
        expect(rings.map((el) => [el.style.left, el.style.top, el.style.width, el.style.height])).toEqual([["96px", "96px", "208px", "48px"]]);
        expect(layouts.at(-1)).toMatchObject({ selected: { left: 100, top: 100, width: 200, height: 40 } });

        // The page scrolled: the next pass reports the new place, once.
        one.getBoundingClientRect = () => rectOf(100, 60, 200, 40);
        const before = layouts.length;
        window.dispatchEvent(new Event("scroll"));
        await flushOverlay();
        await flushOverlay();
        expect(layouts.length).toBe(before + 1);
        expect(layouts.at(-1)).toMatchObject({ markers: [["one", 200, 80], ["two", 200, 320]], selected: { top: 60 } });

        postBridge({ type: "plannotator-bridge-set-marker-states", states: null });
        await flushOverlay();
        expect(markersFor("one")[0]!.hasAttribute("data-state")).toBe(false);
        expect(visibleHighlights("pn-hl-ring")).toEqual([]);
      });
    } finally {
      window.removeEventListener("message", collect);
      postBridge({ type: "plannotator-bridge-set-marker-layout", active: false });
      postBridge({ type: "plannotator-bridge-clear-marks" });
      document.body.replaceChildren();
    }
  });

  test("a drag selection exports the root labels from when the real bridge captured it", async () => {
    document.body.innerHTML = '<p data-demo-missing="nested">Cart items</p>';
    const root = document.documentElement;
    root.setAttribute("data-demo-state", "empty");
    root.setAttribute("data-demo-blank", "");
    root.setAttribute("data-demo-unconfigured", "private");
    postBridge({ type: "plannotator-bridge-set-vim-mode", enabled: false });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "drag" });
    postBridge({
      type: "plannotator-bridge-set-displayed-context",
      attributes: parseHtmlDisplayedContextAttributes([
        { key: "state", attribute: "data-demo-state" },
        { key: "missing", attribute: "data-demo-missing" },
        { key: "blank", attribute: "data-demo-blank" },
      ]),
    });
    function drag() {
      const p = document.querySelector("p")!;
      const range = document.createRange();
      range.selectNodeContents(p);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      p.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true }));
    }
    const posted: Record<string, unknown>[] = [];
    const collect = (event: MessageEvent) => {
      const message = bridgeMessageData(event);
      if (message?.type === "plannotator-bridge-selection") posted.push(message);
    };
    const exportSelection = (message: unknown) => {
      const selection = parseBridgeMessage(message);
      if (selection?.type !== "plannotator-bridge-selection") throw new Error("Selection missing");
      return exportAnnotationEntry(
        { ...selection, type: "COMMENT", originalText: selection.text, text: "Clarify this" },
        { includeDisplayedContext: true },
      );
    };
    window.addEventListener("message", collect);
    try {
      drag();
      const first = await waitUntil("the empty cart selection", () => posted[0]);
      root.setAttribute("data-demo-state", "full");
      const firstExport = exportSelection(first);
      expect(firstExport).toContain('Feedback on: "Cart items"');
      expect(firstExport).toContain("\n- **Displayed context:** `state: empty`\n");
      postBridge({ type: "plannotator-bridge-cancel-selection" });
      drag();
      const second = await waitUntil("the full cart selection", () => posted[1]);
      expect(exportSelection(second)).toContain("`state: full`");
      postBridge({ type: "plannotator-bridge-cancel-selection" });
      root.setAttribute("data-demo-state", "x".repeat(161));
      drag();
      const overLimit = await waitUntil("the selection with an oversized label", () => posted[2]);
      expect(overLimit).toMatchObject({ text: "Cart items" });
      expect(overLimit).not.toHaveProperty("displayedContext");
    } finally {
      window.removeEventListener("message", collect);
      postBridge({ type: "plannotator-bridge-set-displayed-context", attributes: [] });
      postBridge({ type: "plannotator-bridge-cancel-selection" });
      for (const attr of ["data-demo-state", "data-demo-blank", "data-demo-unconfigured"]) root.removeAttribute(attr);
      document.body.replaceChildren();
    }
  });

  test("draft selection highlight is overlay-projected and clears on cancel", async () => {
    document.body.innerHTML = "<p>Draft highlight target</p>";
    postBridge({ type: "plannotator-bridge-set-vim-mode", enabled: false });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "drag" });
    const p = document.querySelector("p")!;
    const range = document.createRange();
    range.selectNodeContents(p);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
    p.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true }));
    await waitUntil("the draft highlight", () => visibleHighlights("pn-hl-draft").length > 0);

    expect(visibleHighlights("pn-hl-draft").length).toBeGreaterThanOrEqual(1);
    // Draft state never mutates the page.
    expect(document.body.innerHTML).toBe("<p>Draft highlight target</p>");

    postBridge({ type: "plannotator-bridge-cancel-selection" });
    expect(visibleHighlights("pn-hl-draft").length).toBe(0);
    document.body.replaceChildren();
  });

  test("rich copy: the selection only flags support; the markup is built when the parent asks", async () => {
    document.body.innerHTML = '<p>Plain <strong>bold <a href="/docs">link</a></strong> tail</p>';
    postBridge({ type: "plannotator-bridge-set-vim-mode", enabled: false });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "drag" });
    const received: Record<string, unknown>[] = [];
    const collect = (event: MessageEvent) => {
      const data = bridgeMessageData(event);
      if (data && /^plannotator-bridge-(selection|rich-copy)$/.test(String(data.type))) received.push(data);
    };
    window.addEventListener("message", collect);
    try {
      const strong = document.querySelector("strong")!;
      const range = document.createRange();
      range.selectNodeContents(strong);
      window.getSelection()!.removeAllRanges();
      window.getSelection()!.addRange(range);
      strong.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true }));
      const selection = await waitUntil("the selection message", () =>
        received.find((m) => m.type === "plannotator-bridge-selection"),
      );
      expect(selection.richCopy).toBe(true);
      expect(selection).not.toHaveProperty("html");

      postBridge({ type: "plannotator-bridge-rich-copy-request", id: "rc-test" });
      const answer = await waitUntil("the rich copy answer", () =>
        received.find((m) => m.type === "plannotator-bridge-rich-copy"),
      );
      expect(answer.id).toBe("rc-test");
      expect(answer.text).toBe("bold link");
      expect(answer.tooLarge).toBe(false);
      expect(String(answer.html)).toContain("<strong>bold <a href=");
    } finally {
      window.removeEventListener("message", collect);
      postBridge({ type: "plannotator-bridge-cancel-selection" });
      document.body.replaceChildren();
    }
  });

  test("rich copy: a throw while building the markup still answers, without markup", async () => {
    document.body.innerHTML = "<p>Throwing target</p>";
    postBridge({ type: "plannotator-bridge-set-vim-mode", enabled: false });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "drag" });
    const received: Record<string, unknown>[] = [];
    let selected = false;
    const collect = (event: MessageEvent) => {
      const data = bridgeMessageData(event);
      if (data && data.type === "plannotator-bridge-selection") selected = true;
      if (data && data.type === "plannotator-bridge-rich-copy") received.push(data);
    };
    window.addEventListener("message", collect);
    const realClone = Range.prototype.cloneContents;
    try {
      const p = document.querySelector("p")!;
      const range = document.createRange();
      range.selectNodeContents(p);
      window.getSelection()!.removeAllRanges();
      window.getSelection()!.addRange(range);
      p.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true }));
      await waitUntil("the selection message", () => selected);
      Range.prototype.cloneContents = () => { throw new Error("boom"); };
      postBridge({ type: "plannotator-bridge-rich-copy-request", id: "rc-throw" });
      await waitUntil("the rich copy answer", () => received.length > 0);
      expect(received).toEqual([
        { type: "plannotator-bridge-rich-copy", id: "rc-throw", html: "", text: "Throwing target", truncated: false, tooLarge: false },
      ]);
    } finally {
      Range.prototype.cloneContents = realClone;
      window.removeEventListener("message", collect);
      postBridge({ type: "plannotator-bridge-cancel-selection" });
      document.body.replaceChildren();
    }
  });

  test("rich copy: past 256 KiB the bridge sends the text cut and marked, and no markup", async () => {
    document.body.innerHTML = `<p>${"y".repeat(300_000)}</p>`;
    postBridge({ type: "plannotator-bridge-set-vim-mode", enabled: false });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "drag" });
    const received: Record<string, unknown>[] = [];
    const collect = (event: MessageEvent) => {
      const data = bridgeMessageData(event);
      if (data && /^plannotator-bridge-(selection|rich-copy)$/.test(String(data.type))) received.push(data);
    };
    window.addEventListener("message", collect);
    try {
      const p = document.querySelector("p")!;
      const range = document.createRange();
      range.selectNodeContents(p);
      window.getSelection()!.removeAllRanges();
      window.getSelection()!.addRange(range);
      p.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true }));
      const until = (type: string) => waitUntil(type, () => received.find((m) => m.type === type));
      const selection = await until("plannotator-bridge-selection");
      expect(selection.textCut).toBe(true);
      expect(String(selection.text)).toHaveLength(10_000);

      postBridge({ type: "plannotator-bridge-rich-copy-request", id: "rc-long" });
      const answer = await until("plannotator-bridge-rich-copy");
      expect(String(answer.text)).toHaveLength(262_144);
      expect(answer).toMatchObject({ id: "rc-long", html: "", truncated: true, tooLarge: true });
    } finally {
      window.removeEventListener("message", collect);
      postBridge({ type: "plannotator-bridge-cancel-selection" });
      document.body.replaceChildren();
    }
  });

  test("rich copy: the plain text is the selection's own text, with its line breaks", async () => {
    document.body.innerHTML = "<h1>Heading</h1>\n    <p>Para</p>\n    <ul><li>Item one</li><li>Item two</li></ul>";
    postBridge({ type: "plannotator-bridge-set-vim-mode", enabled: false });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "drag" });
    const received: Record<string, unknown>[] = [];
    const collect = (event: MessageEvent) => {
      const data = bridgeMessageData(event);
      if (data && /^plannotator-bridge-(selection|rich-copy)$/.test(String(data.type))) received.push(data);
    };
    const until = async (type: string) => {
      for (let i = 0; i < 200 && !received.some((m) => m.type === type); i++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      return received.find((m) => m.type === type)!;
    };
    // happy-dom's Selection.toString() is the range's raw text; a browser's
    // puts line breaks between blocks. Stand in for the browser here.
    const rendered = "Heading\nPara\n\nItem one\nItem two";
    const realToString = Selection.prototype.toString;
    Selection.prototype.toString = function () { return rendered; };
    window.addEventListener("message", collect);
    try {
      const range = document.createRange();
      range.selectNodeContents(document.body);
      expect(range.toString()).not.toBe(rendered);
      window.getSelection()!.removeAllRanges();
      window.getSelection()!.addRange(range);
      document.querySelector("li")!.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true }));
      const selection = await until("plannotator-bridge-selection");
      expect(selection.text).toBe(rendered);

      postBridge({ type: "plannotator-bridge-rich-copy-request", id: "rc-blocks" });
      const answer = await until("plannotator-bridge-rich-copy");
      expect(answer).toMatchObject({ id: "rc-blocks", text: rendered, truncated: false, tooLarge: false });
      expect(String(answer.html)).toContain("<li>Item one</li>");
    } finally {
      Selection.prototype.toString = realToString;
      window.removeEventListener("message", collect);
      postBridge({ type: "plannotator-bridge-cancel-selection" });
      document.body.replaceChildren();
    }
  });

  test("hit-testing for new selections yields placed markers to reach the page beneath", async () => {
    document.body.innerHTML = '<p id="beneath">Beneath text</p><div data-testid="hit">H</div>';
    postBridge({ type: "plannotator-bridge-set-vim-mode", enabled: false });
    // Materialize the overlay host + a marker.
    postBridge({
      type: "plannotator-bridge-find-and-mark",
      id: "hit-ann",
      originalText: "Text that exists nowhere on this page",
      annotationType: "comment",
      anchor: { selector: 'div[data-testid="hit"]', tagName: "div" },
    });
    await flushOverlay();
    const host = overlayHost();
    if (!host) throw new Error("overlay host missing");
    const beneath = document.querySelector<HTMLElement>("#beneath")!;
    const originalElementFromPoint = document.elementFromPoint;
    // Simulate the real browser: the probe lands on the overlay host while
    // markers accept hits, and on the page element once they are yielded.
    (document as { elementFromPoint: typeof document.elementFromPoint }).elementFromPoint = () =>
      host.hasAttribute("data-pn-hittest") ? beneath : host;
    try {
      postBridge({ type: "plannotator-bridge-set-input-method", method: "pinpoint" });
      hoverAt(beneath, 77, 77);
      const label = document.querySelector<HTMLElement>("[data-plannotator-pinpoint-label]");
      expect(label?.style.display).toBe("block");
      expect(label?.textContent).toBe("Paragraph");
      const box = document.querySelector<HTMLElement>("[data-plannotator-pinpoint-box]");
      expect(box?.style.display).toBe("block");
      // The yield is transient: hit-testing restored marker interactivity.
      expect(host.hasAttribute("data-pn-hittest")).toBe(false);
    } finally {
      (document as { elementFromPoint: typeof document.elementFromPoint }).elementFromPoint =
        originalElementFromPoint;
    }
    // String-level guard: happy-dom cannot honor pointer-events, and the
    // elementFromPoint mock above IMPLEMENTS the yield keyed on the
    // data-pn-hittest attribute — a typo in the CSS rule would still pass
    // it. The exact rule must ship in the overlay CSS.
    expect(BRIDGE_SCRIPT).toContain(
      ":host([data-pn-hittest]) .pn-marker, [data-plannotator-overlay-host][data-pn-hittest] .pn-marker { pointer-events: none !important; }",
    );
    postBridge({ type: "plannotator-bridge-set-input-method", method: "drag" });
    postBridge({ type: "plannotator-bridge-clear-marks" });
    document.body.replaceChildren();
  });

  // --- Fix-round regressions: clipping, visibility, search gating, print,
  // --- click-to-select, containment, dedup, numbering, marker anchoring ----

  test("highlight rects are clip-tested against inner scroll containers (M1)", async () => {
    document.body.innerHTML =
      '<div id="scroller"><p id="clipped-p">Clipped highlight text</p></div>';
    const scroller = document.querySelector<HTMLElement>("#scroller")!;
    const clippedP = document.querySelector<HTMLElement>("#clipped-p")!;
    scroller.style.overflow = "hidden";
    const originalGetClientRects = Range.prototype.getClientRects;
    await withLayout(async () => {
      scroller.getBoundingClientRect = () => rectOf(0, 0, 200, 100);
      clippedP.getBoundingClientRect = () => rectOf(0, 50, 200, 120);
      (Range.prototype as unknown as { getClientRects: () => DOMRect[] }).getClientRects = () => [
        rectOf(0, 50, 200, 20), // fully inside the container
        rectOf(0, 90, 200, 20), // straddles the container edge -> trimmed to 10px
        rectOf(0, 150, 200, 20), // fully scrolled past the edge -> dropped
      ];
      try {
        postBridge({
          type: "plannotator-bridge-find-and-mark",
          id: "clip-hl",
          originalText: "Clipped highlight text",
          annotationType: "comment",
        });
        await flushOverlay();
        const painted = visibleHighlights("pn-hl-comment")
          .filter((el) => el.getAttribute("data-annotation-id") === "clip-hl")
          .map((el) => ({ top: el.style.top, height: el.style.height }))
          .sort((a, b) => parseFloat(a.top) - parseFloat(b.top));
        expect(painted).toEqual([
          { top: "50px", height: "20px" },
          { top: "90px", height: "10px" },
        ]);
        // The focus flash paints the same clip-tested rects.
        postBridge({ type: "plannotator-bridge-focus-mark", id: "clip-hl" });
        const focusRects = visibleHighlights("pn-hl-focus").filter(
          (el) => el.getAttribute("data-annotation-id") === "clip-hl",
        );
        expect(focusRects.length).toBe(2);
        postBridge({ type: "plannotator-bridge-focus-mark", id: null });
      } finally {
        (Range.prototype as { getClientRects: typeof originalGetClientRects }).getClientRects =
          originalGetClientRects;
      }
    });
    postBridge({ type: "plannotator-bridge-clear-marks" });
    document.body.replaceChildren();
  });

  test("pending pins hide with their slide, restore on return, and survive ordinary scrolling", async () => {
    document.body.innerHTML = '<div id="draft-slide"><div id="draft-pin" aria-label="Diagram"></div></div>';
    const slide = document.querySelector<HTMLElement>('#draft-slide')!;
    const pin = document.querySelector<HTMLElement>('#draft-pin')!;
    const visibility: boolean[] = [];
    const listener = (event: MessageEvent) => {
      const data = bridgeMessageData(event);
      if (data?.type === 'plannotator-bridge-pin-visibility') visibility.push(data.visible as boolean);
    };
    window.addEventListener('message', listener);
    try {
      await withLayout(async () => {
        let top = 100;
        pin.getBoundingClientRect = () => slide.style.display === 'none'
          ? rectOf(0, 0, 0, 0) : rectOf(100, top, 200, 100);
        postBridge({ type: 'plannotator-bridge-set-input-method', method: 'pinpoint' });
        const selected = await collectMessages(['plannotator-bridge-selection'], () => clickAt(pin, 110, 110, false));
        const reconcile = async () => {
          window.dispatchEvent(new Event('resize'));
          await flushOverlay();
          await flushOverlay();
        };
        slide.style.display = 'none';
        await reconcile();
        expect(visibility.at(-1)).toBe(false);
        expect(document.querySelector<HTMLElement>('[data-plannotator-pinpoint-box]')?.style.display).toBe('none');
        slide.style.display = '';
        await reconcile();
        expect(visibility.at(-1)).toBe(true);
        pin.style.visibility = 'hidden';
        await reconcile();
        expect(visibility.at(-1)).toBe(false);
        pin.style.visibility = '';
        top = -1000;
        await reconcile();
        expect(visibility.at(-1)).toBe(true);
        // A removed target that cannot be found again keeps the composer
        // visible: hiding it would leave the draft where nobody can reach it.
        pin.remove();
        await reconcile();
        expect(visibility.at(-1)).toBe(true);
        slide.appendChild(pin);
        await reconcile();
        expect(visibility.at(-1)).toBe(true);
        // A draft spanning slides stays available while any target is shown.
        const other = document.createElement('div');
        other.setAttribute('aria-label', 'Other diagram');
        slide.appendChild(other);
        other.getBoundingClientRect = () => rectOf(400, 100, 100, 100);
        postBridge({ type: 'plannotator-bridge-arm-multi-select', key: selected[0]!.targetKey, max: 16 });
        pin.style.visibility = 'hidden';
        await reconcile();
        expect(visibility.at(-1)).toBe(false);
        clickAt(other, 410, 110, true);
        await flushOverlay();
        await flushOverlay();
        expect(visibility.at(-1)).toBe(true);
        other.style.visibility = 'hidden';
        await reconcile();
        expect(visibility.at(-1)).toBe(false);
        other.style.visibility = '';
        await reconcile();
        expect(visibility.at(-1)).toBe(true);
        clickAt(other, 410, 110, true);
        await flushOverlay();
        await flushOverlay();
        expect(visibility.at(-1)).toBe(false);
      });
    } finally {
      window.removeEventListener('message', listener);
      postBridge({ type: 'plannotator-bridge-cancel-selection' });
      postBridge({ type: 'plannotator-bridge-set-input-method', method: 'drag' });
      document.body.replaceChildren();
    }
  });

  test("a pending pin the page replaces is found again through its anchor", async () => {
    document.body.innerHTML = '<section id="deck-slide"><div id="deck-chart">Revenue chart</div></section>';
    const slide = document.querySelector<HTMLElement>('#deck-slide')!;
    const first = document.querySelector<HTMLElement>('#deck-chart')!;
    const visibility: boolean[] = [];
    const rects: Array<{ top: number }> = [];
    const listener = (event: MessageEvent) => {
      const data = bridgeMessageData(event);
      if (data?.type === 'plannotator-bridge-pin-visibility') visibility.push(data.visible as boolean);
      if (data?.type === 'plannotator-bridge-selection-rect') rects.push(data.rect as { top: number });
    };
    window.addEventListener('message', listener);
    try {
      await withLayout(async () => {
        first.getBoundingClientRect = () => slide.style.display === 'none'
          ? rectOf(0, 0, 0, 0) : rectOf(100, 100, 200, 100);
        postBridge({ type: 'plannotator-bridge-set-input-method', method: 'pinpoint' });
        await collectMessages(['plannotator-bridge-selection'], () => clickAt(first, 110, 110, false));
        const reconcile = async () => {
          await flushOverlay(); // let the mutation observer advance the generation
          window.dispatchEvent(new Event('resize'));
          await flushOverlay();
          await flushOverlay();
        };
        // The deck hides the slide: the composer hides with it.
        slide.style.display = 'none';
        await reconcile();
        expect(visibility.at(-1)).toBe(false);
        // Coming back, the framework renders a NEW element for the same chart.
        const second = document.createElement('div');
        second.id = 'deck-chart';
        second.textContent = 'Revenue chart';
        second.getBoundingClientRect = () => rectOf(100, 260, 200, 100);
        first.replaceWith(second);
        slide.style.display = '';
        await reconcile();
        expect(visibility.at(-1)).toBe(true);
        // The composer is re-anchored on the new element.
        expect(rects.at(-1)?.top).toBe(260);
        const box = document.querySelector<HTMLElement>('[data-plannotator-pinpoint-box][data-pinned]');
        expect(box?.style.display).toBe('block');
        expect(box?.style.top).toBe('260px');
        // The new element hiding hides the composer again: it is the target now.
        second.style.visibility = 'hidden';
        await reconcile();
        expect(visibility.at(-1)).toBe(false);
        second.style.visibility = '';
        await reconcile();
        expect(visibility.at(-1)).toBe(true);
        // Gone with nothing to find: the composer stays visible, the outline goes.
        second.remove();
        await reconcile();
        expect(visibility.at(-1)).toBe(true);
        expect(box?.style.display).toBe('none');
      });
    } finally {
      window.removeEventListener('message', listener);
      postBridge({ type: 'plannotator-bridge-cancel-selection' });
      postBridge({ type: 'plannotator-bridge-set-input-method', method: 'drag' });
      document.body.replaceChildren();
    }
  });

  test("style-hidden targets are unresolved-for-display (M2 visibility gate)", async () => {
    document.body.innerHTML = '<div id="slide">Slide content</div>';
    const slide = document.querySelector<HTMLElement>("#slide")!;
    await withLayout(async () => {
      slide.getBoundingClientRect = () => rectOf(100, 100, 200, 100);
      postBridge({
        type: "plannotator-bridge-find-and-mark",
        id: "vis-ann",
        originalText: "Text that exists nowhere on this page",
        annotationType: "comment",
        anchor: { selector: "#slide", tagName: "div" },
      });
      await flushOverlay();
      expect(markersFor("vis-ann").length).toBe(1);

      // visibility:hidden keeps a full-size rect — the marker must not
      // render over whatever visible content stacks in the same box.
      slide.style.visibility = "hidden";
      postBridge({ type: "plannotator-bridge-sync-annotations", annotations: [] });
      expect(markersFor("vis-ann").length).toBe(0);
      slide.style.visibility = "";

      // opacity:0 deliberately does NOT hide the marker: it is the standard
      // invisible-hit-target pattern (transparent input over a styled
      // control) where the annotation legitimately sits over the visible
      // control — and computed opacity doesn't inherit, so an opacity gate
      // wouldn't catch faded containers' descendants anyway.
      slide.style.opacity = "0";
      postBridge({ type: "plannotator-bridge-sync-annotations", annotations: [] });
      expect(markersFor("vis-ann").length).toBe(1);
      slide.style.opacity = "";

      postBridge({ type: "plannotator-bridge-sync-annotations", annotations: [] });
      expect(markersFor("vis-ann").length).toBe(1);
    });
    postBridge({ type: "plannotator-bridge-clear-marks" });
    document.body.replaceChildren();
  });

  test("dead-target re-search is generation-gated, never per-render (M3)", async () => {
    document.body.innerHTML = "<p>Ephemeral searchable text</p>";
    postBridge({
      type: "plannotator-bridge-find-and-mark",
      id: "gen-ann",
      originalText: "Ephemeral searchable text",
      annotationType: "comment",
    });
    await flushOverlay();
    expect(
      visibleHighlights("pn-hl-comment").some(
        (el) => el.getAttribute("data-annotation-id") === "gen-ann",
      ),
    ).toBe(true);

    // The text disappears; the next invalidation triggers ONE failed search.
    document.body.innerHTML = "<p>Different content</p>";
    bumpDomGeneration();
    postBridge({ type: "plannotator-bridge-sync-annotations", annotations: [] });

    // Repeated renders WITHOUT a new text-capable invalidation must not
    // re-run the whole-document sweep (findTextRange = createTreeWalker).
    const originalCreateTreeWalker = document.createTreeWalker.bind(document);
    let sweeps = 0;
    (document as { createTreeWalker: typeof document.createTreeWalker }).createTreeWalker = ((
      ...args: Parameters<typeof document.createTreeWalker>
    ) => {
      sweeps += 1;
      return originalCreateTreeWalker(...args);
    }) as typeof document.createTreeWalker;
    try {
      for (let i = 0; i < 5; i++) {
        postBridge({ type: "plannotator-bridge-sync-annotations", annotations: [] });
      }
      expect(sweeps).toBe(0);

      // A text-capable invalidation (plus an elapsed failure backoff)
      // unlocks exactly one more search…
      advancePastDeadSearchBackoff();
      bumpDomGeneration();
      postBridge({ type: "plannotator-bridge-sync-annotations", annotations: [] });
      expect(sweeps).toBeGreaterThan(0);
      const afterUnlock = sweeps;
      // …whose failure is cached again for that generation.
      postBridge({ type: "plannotator-bridge-sync-annotations", annotations: [] });
      expect(sweeps).toBe(afterUnlock);
    } finally {
      (document as { createTreeWalker: typeof document.createTreeWalker }).createTreeWalker =
        originalCreateTreeWalker;
    }

    // The text returning re-resolves after the next invalidation (and an
    // elapsed backoff).
    document.body.innerHTML = "<p>Ephemeral searchable text</p>";
    advancePastDeadSearchBackoff();
    bumpDomGeneration();
    postBridge({ type: "plannotator-bridge-sync-annotations", annotations: [] });
    expect(
      visibleHighlights("pn-hl-comment").some(
        (el) => el.getAttribute("data-annotation-id") === "gen-ann",
      ),
    ).toBe(true);

    postBridge({ type: "plannotator-bridge-clear-marks" });
    document.body.replaceChildren();
  });

  test("unanchored ids are reported on change: restore failures, late deaths, recovery, and clear", async () => {
    // The fail-closed transparency contract (onUnanchoredChange): the bridge
    // names WHICH annotations currently have no live representation — total
    // restore failures (whose records are removed) and records whose every
    // target died — re-reporting the full set only when it changes.
    const reports: string[][] = [];
    const listener = (e: MessageEvent) => {
      const d = bridgeMessageData(e);
      if (d && d.type === "plannotator-bridge-unanchored") reports.push(d.ids as string[]);
    };
    window.addEventListener("message", listener);
    try {
      document.body.innerHTML = "<p>Anchored copy</p>";
      postBridge({
        type: "plannotator-bridge-find-and-mark",
        id: "live-ann",
        originalText: "Anchored copy",
        annotationType: "comment",
      });
      postBridge({
        type: "plannotator-bridge-find-and-mark",
        id: "ghost-ann",
        originalText: "Text this page never contained",
        annotationType: "comment",
      });
      await flushOverlay();
      // Only the total restore failure reports; the resolved one does not.
      expect(reports.at(-1)).toEqual(["ghost-ann"]);

      // Change-only: an idle re-render must not repeat the report. (Bridge
      // emissions deliver async like all postMessage traffic, so the flush
      // guarantees any duplicate would have arrived before the count check.)
      const countAfterRestore = reports.length;
      postBridge({ type: "plannotator-bridge-sync-annotations", annotations: [] });
      await flushOverlay();
      expect(reports.length).toBe(countAfterRestore);

      // A re-restore that now resolves clears the failed id.
      document.body.innerHTML =
        "<p>Anchored copy</p><p>Text this page never contained</p>";
      postBridge({
        type: "plannotator-bridge-find-and-mark",
        id: "ghost-ann",
        originalText: "Text this page never contained",
        annotationType: "comment",
      });
      await flushOverlay();
      expect(reports.at(-1)).toEqual([]);

      // Late death: both texts vanish, both records go dead after the
      // generation-gated re-search fails.
      document.body.innerHTML = "<p>Unrelated content</p>";
      advancePastDeadSearchBackoff();
      bumpDomGeneration();
      postBridge({ type: "plannotator-bridge-sync-annotations", annotations: [] });
      await flushOverlay();
      expect(reports.at(-1)).toEqual(["ghost-ann", "live-ann"]);

      // Partial recovery: one text returns, the other stays dead.
      document.body.innerHTML = "<p>Anchored copy</p>";
      advancePastDeadSearchBackoff();
      bumpDomGeneration();
      postBridge({ type: "plannotator-bridge-sync-annotations", annotations: [] });
      await flushOverlay();
      expect(reports.at(-1)).toEqual(["ghost-ann"]);

      // clear-marks empties the report along with the records.
      postBridge({ type: "plannotator-bridge-clear-marks" });
      await flushOverlay();
      expect(reports.at(-1)).toEqual([]);
    } finally {
      window.removeEventListener("message", listener);
      postBridge({ type: "plannotator-bridge-clear-marks" });
      document.body.replaceChildren();
    }
  });

  test("mutation-heavy pages: failed re-searches back off on the wall clock and are budgeted per pass (A)", async () => {
    // A page that mutates every frame advances domGeneration every frame, so
    // the generation gate alone would re-run the whole-document sweep per
    // frame forever for permanently unresolvable targets. Failed searches
    // must (1) run at most 2 per reconcile pass and (2) back off on the
    // wall clock even across generation bumps.
    document.body.innerHTML = [0, 1, 2, 3]
      .map((i) => `<p>Backoff text ${i}</p>`)
      .join("");
    for (let i = 0; i < 4; i++) {
      postBridge({
        type: "plannotator-bridge-find-and-mark",
        id: `boff-${i}`,
        originalText: `Backoff text ${i}`,
        annotationType: "comment",
      });
    }
    await flushOverlay();

    // Every target's text disappears: all four ranges are dead.
    document.body.innerHTML = "<p>Rewritten content</p>";

    const originalCreateTreeWalker = document.createTreeWalker.bind(document);
    let sweeps = 0;
    (document as { createTreeWalker: typeof document.createTreeWalker }).createTreeWalker = ((
      ...args: Parameters<typeof document.createTreeWalker>
    ) => {
      sweeps += 1;
      return originalCreateTreeWalker(...args);
    }) as typeof document.createTreeWalker;
    try {
      // Pass 1: only the per-pass budget (2) may search, even though all
      // four targets are eligible.
      bumpDomGeneration();
      postBridge({ type: "plannotator-bridge-sync-annotations", annotations: [] });
      expect(sweeps).toBe(2);
      // The skipped-but-eligible targets get a scheduled follow-up pass.
      await flushOverlay();
      expect(sweeps).toBe(4);
      // No eligible targets remain: no further passes run searches.
      await flushOverlay();
      postBridge({ type: "plannotator-bridge-sync-annotations", annotations: [] });
      expect(sweeps).toBe(4);

      // Mutation-heavy page: generation bumps every "frame". The wall-clock
      // backoff must keep every failed target locked regardless.
      for (let i = 0; i < 5; i++) {
        bumpDomGeneration();
        postBridge({ type: "plannotator-bridge-sync-annotations", annotations: [] });
        await flushOverlay();
      }
      expect(sweeps).toBe(4);

      // Once the backoff elapses AND the generation has advanced, searching
      // resumes (still budgeted per pass).
      advancePastDeadSearchBackoff();
      bumpDomGeneration();
      postBridge({ type: "plannotator-bridge-sync-annotations", annotations: [] });
      expect(sweeps).toBe(6);
      await flushOverlay();
      expect(sweeps).toBe(8);
    } finally {
      (document as { createTreeWalker: typeof document.createTreeWalker }).createTreeWalker =
        originalCreateTreeWalker;
    }

    // A successful search resets the backoff: the text returning re-resolves
    // on the next unlocked pass.
    document.body.innerHTML = [0, 1, 2, 3]
      .map((i) => `<p>Backoff text ${i}</p>`)
      .join("");
    advancePastDeadSearchBackoff();
    bumpDomGeneration();
    postBridge({ type: "plannotator-bridge-sync-annotations", annotations: [] });
    await flushOverlay();
    expect(committedRanges("boff-0").length).toBe(1);
    expect(committedRanges("boff-3").length).toBe(1);

    postBridge({ type: "plannotator-bridge-clear-marks" });
    document.body.replaceChildren();
  });

  test("offscreen targets are culled before style/clip reads (B1)", async () => {
    document.body.innerHTML = '<div id="cull-el">Cull element</div><p>Cull range text</p>';
    const el = document.querySelector<HTMLElement>("#cull-el")!;
    await withLayout(async () => {
      // Element target far below the viewport (beyond the cull margin).
      el.getBoundingClientRect = () => rectOf(100, 2000, 200, 100);
      postBridge({
        type: "plannotator-bridge-find-and-mark",
        id: "cull-el-ann",
        originalText: "Text that exists nowhere on this page",
        annotationType: "comment",
        anchor: { selector: "#cull-el", tagName: "div" },
      });
      await flushOverlay();
      expect(markersFor("cull-el-ann").length).toBe(0);

      // A re-render of the culled element does none of the per-target style
      // work (targetStyleHidden / clipBoundsFor both read computed styles).
      const realGetComputedStyle = window.getComputedStyle.bind(window);
      let styleReads = 0;
      (window as { getComputedStyle: typeof window.getComputedStyle }).getComputedStyle = ((
        ...args: Parameters<typeof window.getComputedStyle>
      ) => {
        styleReads += 1;
        return realGetComputedStyle(...args);
      }) as typeof window.getComputedStyle;
      try {
        postBridge({ type: "plannotator-bridge-sync-annotations", annotations: [] });
        expect(markersFor("cull-el-ann").length).toBe(0);
        expect(styleReads).toBe(0);
      } finally {
        (window as { getComputedStyle: typeof window.getComputedStyle }).getComputedStyle =
          realGetComputedStyle;
      }

      // Scrolled back into view, the marker renders again.
      el.getBoundingClientRect = () => rectOf(100, 300, 200, 100);
      postBridge({ type: "plannotator-bridge-sync-annotations", annotations: [] });
      expect(markersFor("cull-el-ann").length).toBe(1);
      postBridge({ type: "plannotator-bridge-remove-mark", id: "cull-el-ann" });

      // Range targets cull on the range's bounding rect BEFORE collecting
      // client rects (the per-rect clip/containment work never runs).
      const originalGetClientRects = Range.prototype.getClientRects;
      const originalRangeBounds = Range.prototype.getBoundingClientRect;
      let rectCollections = 0;
      (Range.prototype as unknown as { getBoundingClientRect: () => DOMRect })
        .getBoundingClientRect = () => rectOf(10, 2000, 100, 20);
      (Range.prototype as unknown as { getClientRects: () => DOMRect[] }).getClientRects = () => {
        rectCollections += 1;
        return [rectOf(10, 2000, 100, 20)];
      };
      try {
        postBridge({
          type: "plannotator-bridge-find-and-mark",
          id: "cull-range-ann",
          originalText: "Cull range text",
          annotationType: "comment",
        });
        await flushOverlay();
        expect(rectCollections).toBe(0);
        expect(
          visibleHighlights("pn-hl-comment").some(
            (hl) => hl.getAttribute("data-annotation-id") === "cull-range-ann",
          ),
        ).toBe(false);
      } finally {
        (Range.prototype as { getClientRects: typeof originalGetClientRects }).getClientRects =
          originalGetClientRects;
        (Range.prototype as { getBoundingClientRect: typeof originalRangeBounds })
          .getBoundingClientRect = originalRangeBounds;
      }
    });
    postBridge({ type: "plannotator-bridge-clear-marks" });
    document.body.replaceChildren();
  });

  test("batch restore renders the overlay once, not once per annotation (B3)", async () => {
    document.body.innerHTML =
      '<div id="b3-0">A</div><div id="b3-1">B</div><div id="b3-2">C</div>';
    const counts = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
      const target = document.querySelector<HTMLElement>(`#b3-${i}`)!;
      const rect = rectOf(50 + i * 100, 100, 50, 50);
      target.getBoundingClientRect = () => {
        counts[i] += 1;
        return rect;
      };
    }
    await withLayout(async () => {
      for (let i = 0; i < 3; i++) {
        postBridge({
          type: "plannotator-bridge-find-and-mark",
          id: `b3-ann-${i}`,
          originalText: "Text that exists nowhere on this page",
          annotationType: "comment",
          anchor: { selector: `#b3-${i}`, tagName: "div" },
        });
      }
      // The projection is deferred: no render (no geometry reads) ran yet.
      expect(counts).toEqual([0, 0, 0]);
      await flushOverlay();
      // ONE coalesced pass rendered the whole batch: each target's geometry
      // was read exactly once (the old synchronous per-restore render read
      // the first target three times: [3, 2, 1]).
      expect(counts).toEqual([1, 1, 1]);
      expect(visibleMarkers().length).toBe(3);
    });
    postBridge({ type: "plannotator-bridge-clear-marks" });
    document.body.replaceChildren();
  });

  test("page mutations schedule no reconcile when the overlay has zero work (B4)", async () => {
    postBridge({ type: "plannotator-bridge-clear-marks" });
    postBridge({ type: "plannotator-bridge-cancel-selection" });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "drag" });
    document.body.innerHTML = "<p>B4 idle text</p>";
    await flushOverlay(); // drain anything pending before counting

    const realRaf = window.requestAnimationFrame.bind(window);
    let scheduled = 0;
    (window as { requestAnimationFrame: typeof window.requestAnimationFrame })
      .requestAnimationFrame = ((cb: FrameRequestCallback) => {
        scheduled += 1;
        return realRaf(cb);
      }) as typeof window.requestAnimationFrame;
    try {
      // Zero records, no draft, pinpoint inactive: a page mutation bumps the
      // generation but must not schedule the reconcile frame.
      deliverPageMutations([{
        type: "characterData",
        target: document.body,
      } as Partial<MutationRecord>]);
      expect(scheduled).toBe(0);

      // With a committed record, the same mutation schedules the reconcile.
      postBridge({
        type: "plannotator-bridge-find-and-mark",
        id: "b4-ann",
        originalText: "B4 idle text",
        annotationType: "comment",
      });
      await flushOverlay();
      const before = scheduled;
      deliverPageMutations([{
        type: "characterData",
        target: document.body,
      } as Partial<MutationRecord>]);
      expect(scheduled).toBeGreaterThan(before);
      await flushOverlay();
    } finally {
      (window as { requestAnimationFrame: typeof window.requestAnimationFrame })
        .requestAnimationFrame = realRaf;
    }
    postBridge({ type: "plannotator-bridge-clear-marks" });
    document.body.replaceChildren();
  });

  test("hovering a committed highlight brightens its overlay rects without touching the page (D)", async () => {
    document.body.innerHTML = "<p>Hover affordance text</p>";
    const pageSnapshot = document.body.innerHTML;
    const originalGetClientRects = Range.prototype.getClientRects;
    await withLayout(async () => {
      (Range.prototype as unknown as { getClientRects: () => DOMRect[] }).getClientRects = () => [
        rectOf(100, 100, 200, 20),
      ];
      try {
        postBridge({ type: "plannotator-bridge-set-input-method", method: "drag" });
        postBridge({
          type: "plannotator-bridge-find-and-mark",
          id: "hover-ann",
          originalText: "Hover affordance text",
          annotationType: "comment",
        });
        await flushOverlay();
        const painted = visibleHighlights("pn-hl-comment").filter(
          (hl) => hl.getAttribute("data-annotation-id") === "hover-ann",
        );
        expect(painted.length).toBeGreaterThan(0);
        expect(painted[0]!.classList.contains("pn-hl-hover")).toBe(false);

        // Pointer over the painted rect: the hover class lands on the rect
        // divs inside the shadow root; the page DOM stays byte-identical.
        document.dispatchEvent(new MouseEvent("mousemove", {
          bubbles: true,
          clientX: 150,
          clientY: 110,
        }));
        await flushOverlay();
        expect(painted[0]!.classList.contains("pn-hl-hover")).toBe(true);
        expect(document.body.innerHTML).toBe(pageSnapshot);

        // Pointer off the rect clears the affordance.
        document.dispatchEvent(new MouseEvent("mousemove", {
          bubbles: true,
          clientX: 600,
          clientY: 500,
        }));
        await flushOverlay();
        expect(painted[0]!.classList.contains("pn-hl-hover")).toBe(false);
      } finally {
        (Range.prototype as { getClientRects: typeof originalGetClientRects }).getClientRects =
          originalGetClientRects;
      }
    });
    postBridge({ type: "plannotator-bridge-clear-marks" });
    document.body.replaceChildren();
  });

  test("switching to pinpoint before a scheduled hover hit test fires leaves no stale hover (1)", async () => {
    document.body.innerHTML = "<p>Hover race text</p>";
    const originalGetClientRects = Range.prototype.getClientRects;
    await withLayout(async () => {
      (Range.prototype as unknown as { getClientRects: () => DOMRect[] }).getClientRects = () => [
        rectOf(100, 100, 200, 20),
      ];
      try {
        postBridge({ type: "plannotator-bridge-set-input-method", method: "drag" });
        postBridge({
          type: "plannotator-bridge-find-and-mark",
          id: "race-ann",
          originalText: "Hover race text",
          annotationType: "comment",
        });
        await flushOverlay();
        const painted = visibleHighlights("pn-hl-comment").filter(
          (hl) => hl.getAttribute("data-annotation-id") === "race-ann",
        );
        expect(painted.length).toBeGreaterThan(0);

        // Schedule a hover hit test, then switch to pinpoint BEFORE the rAF
        // fires: the pending callback must not re-apply the class, and no
        // later re-render may resurrect it from stale hover state.
        document.dispatchEvent(new MouseEvent("mousemove", {
          bubbles: true,
          clientX: 150,
          clientY: 110,
        }));
        postBridge({ type: "plannotator-bridge-set-input-method", method: "pinpoint" });
        await flushOverlay();
        expect(painted[0]!.classList.contains("pn-hl-hover")).toBe(false);
        // Pinpoint-mode mousemoves skip the hover-clearing branch, so a
        // re-render is where stale state would resurface — it must not.
        postBridge({ type: "plannotator-bridge-sync-annotations", annotations: [] });
        await flushOverlay();
        expect(painted[0]!.classList.contains("pn-hl-hover")).toBe(false);
      } finally {
        (Range.prototype as { getClientRects: typeof originalGetClientRects }).getClientRects =
          originalGetClientRects;
      }
    });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "drag" });
    postBridge({ type: "plannotator-bridge-clear-marks" });
    document.body.replaceChildren();
  });

  test("print passes are never budget-starved: every dead-but-recoverable target re-searches (3)", async () => {
    document.body.innerHTML = [0, 1, 2]
      .map((i) => `<p>Print recover text ${i}</p>`)
      .join("");
    for (let i = 0; i < 3; i++) {
      postBridge({
        type: "plannotator-bridge-find-and-mark",
        id: `print-recover-${i}`,
        originalText: `Print recover text ${i}`,
        annotationType: "comment",
      });
    }
    await flushOverlay();

    // Recreate identical content: every range dies, but the text is still
    // findable (dead-but-recoverable).
    document.body.innerHTML = [0, 1, 2]
      .map((i) => `<p>Print recover text ${i}</p>`)
      .join("");

    const originalGetClientRects = Range.prototype.getClientRects;
    const originalCreateTreeWalker = document.createTreeWalker.bind(document);
    let sweeps = 0;
    (document as { createTreeWalker: typeof document.createTreeWalker }).createTreeWalker = ((
      ...args: Parameters<typeof document.createTreeWalker>
    ) => {
      sweeps += 1;
      return originalCreateTreeWalker(...args);
    }) as typeof document.createTreeWalker;
    await withLayout(async () => {
      (Range.prototype as unknown as { getClientRects: () => DOMRect[] }).getClientRects = () => [
        rectOf(10, 20, 100, 20),
      ];
      try {
        // Printing is a user-initiated one-shot with no follow-up pass: the
        // 2-search reconcile budget must not apply, or a page with 3+ dead
        // targets silently prints fewer highlights.
        window.dispatchEvent(new Event("beforeprint"));
        expect(sweeps).toBe(3);
        const layer = document.querySelector<HTMLElement>("[data-plannotator-print-layer]");
        if (!layer) throw new Error("print layer missing");
        expect(layer.childNodes.length).toBe(3);
        window.dispatchEvent(new Event("afterprint"));
      } finally {
        (Range.prototype as { getClientRects: typeof originalGetClientRects }).getClientRects =
          originalGetClientRects;
        (document as { createTreeWalker: typeof document.createTreeWalker }).createTreeWalker =
          originalCreateTreeWalker;
      }
    });
    postBridge({ type: "plannotator-bridge-clear-marks" });
    document.body.replaceChildren();
  });

  test("printing re-projects committed highlights into a paginating absolute layer (M4)", async () => {
    document.body.innerHTML = "<p>Printable highlight text</p>";
    const originalGetClientRects = Range.prototype.getClientRects;
    await withLayout(async () => {
      (Range.prototype as unknown as { getClientRects: () => DOMRect[] }).getClientRects = () => [
        rectOf(10, 20, 100, 20),
      ];
      try {
        postBridge({
          type: "plannotator-bridge-find-and-mark",
          id: "print-ann",
          originalText: "Printable highlight text",
          annotationType: "comment",
        });
        await flushOverlay();
        window.dispatchEvent(new Event("beforeprint"));
        const layer = document.querySelector<HTMLElement>(
          "[data-plannotator-print-layer]",
        );
        if (!layer) throw new Error("print layer missing");
        // On the ROOT element (not <body>): a page styling body
        // { position: relative } would otherwise shift every stripe by
        // body's document offset.
        expect(layer.parentElement).toBe(document.documentElement);
        // Absolute (not fixed) so it paginates with the content.
        expect(layer.style.position).toBe("absolute");
        const stripes = Array.from(layer.children) as HTMLElement[];
        expect(stripes.length).toBe(1);
        expect(stripes[0]!.style.position).toBe("absolute");
        expect(stripes[0]!.style.left).toBe("10px");
        expect(stripes[0]!.style.top).toBe("20px");
        expect(stripes[0]!.style.width).toBe("100px");
        expect(stripes[0]!.style.height).toBe("20px");
        // Highlights print; markers don't (parity with pre-overlay badges).
        expect(layer.querySelector("button")).toBeNull();
        window.dispatchEvent(new Event("afterprint"));
        expect(document.querySelector("[data-plannotator-print-layer]")).toBeNull();
      } finally {
        (Range.prototype as { getClientRects: typeof originalGetClientRects }).getClientRects =
          originalGetClientRects;
      }
    });
    // The injected CSS guards the layer against ever painting on screen.
    expect(ANNOTATION_HIGHLIGHT_CSS).toContain("[data-plannotator-print-layer]");
    postBridge({ type: "plannotator-bridge-clear-marks" });
    document.body.replaceChildren();
  });

  test("clicking a committed highlight selects its annotation (M5 click-to-select)", async () => {
    document.body.innerHTML = "<p>big highlight target</p><p>small nested note</p>";
    postBridge({ type: "plannotator-bridge-set-vim-mode", enabled: false });
    postBridge({ type: "plannotator-bridge-set-input-method", method: "drag" });
    const originalGetClientRects = Range.prototype.getClientRects;
    const originalBodyRect = document.body.getBoundingClientRect;
    document.body.getBoundingClientRect = () => rectOf(0, 0, 1024, 768);
    (Range.prototype as unknown as { getClientRects: (this: Range) => DOMRect[] }).getClientRects =
      function (this: Range) {
        return this.toString().indexOf("small") >= 0
          ? [rectOf(40, 20, 60, 12)]
          : [rectOf(10, 10, 300, 100)];
      };
    const clickBody = (x: number, y: number, shift = false) => {
      document.body.dispatchEvent(new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: y,
        shiftKey: shift,
      }));
    };
    try {
      postBridge({
        type: "plannotator-bridge-find-and-mark",
        id: "click-big",
        originalText: "big highlight target",
        annotationType: "comment",
      });
      await flushOverlay();
      postBridge({
        type: "plannotator-bridge-find-and-mark",
        id: "click-small",
        originalText: "small nested note",
        annotationType: "comment",
      });
      await flushOverlay();

      // Inside both rects: the smallest highlight wins the overlap.
      const overlapping = await collectMessages(
        ["plannotator-bridge-mark-click"],
        () => clickBody(50, 25),
      );
      expect(overlapping).toEqual([
        { type: "plannotator-bridge-mark-click", id: "click-small" },
      ]);

      // Inside only the big rect.
      const bigOnly = await collectMessages(
        ["plannotator-bridge-mark-click"],
        () => clickBody(200, 90),
      );
      expect(bigOnly).toEqual([
        { type: "plannotator-bridge-mark-click", id: "click-big" },
      ]);

      // Outside every rect: page clicks pass through untouched.
      const missed = await collectMessages(
        ["plannotator-bridge-mark-click"],
        () => clickBody(600, 600),
      );
      expect(missed.length).toBe(0);

      // Shift-clicks belong to multi-select, never click-to-select.
      const shifted = await collectMessages(
        ["plannotator-bridge-mark-click"],
        () => clickBody(50, 25, true),
      );
      expect(shifted.length).toBe(0);
    } finally {
      (Range.prototype as { getClientRects: typeof originalGetClientRects }).getClientRects =
        originalGetClientRects;
      document.body.getBoundingClientRect = originalBodyRect;
    }
    postBridge({ type: "plannotator-bridge-clear-marks" });
    document.body.replaceChildren();
  });

  test("fixed-position targets ignore static overflow clippers (m3)", async () => {
    document.body.innerHTML =
      '<div id="wrap"><div id="fixed-el">Pinned banner</div></div>';
    const wrap = document.querySelector<HTMLElement>("#wrap")!;
    const fixedEl = document.querySelector<HTMLElement>("#fixed-el")!;
    wrap.style.overflow = "hidden";
    fixedEl.style.position = "fixed";
    await withLayout(async () => {
      wrap.getBoundingClientRect = () => rectOf(0, 0, 100, 50);
      // Fully visible in the viewport but entirely outside the static
      // clipper's box: overflow clipping does not apply to a fixed target
      // whose containing-block chain skips the clipper.
      fixedEl.getBoundingClientRect = () => rectOf(300, 300, 200, 50);
      postBridge({
        type: "plannotator-bridge-find-and-mark",
        id: "fixed-ann",
        originalText: "Text that exists nowhere on this page",
        annotationType: "comment",
        anchor: { selector: "#fixed-el", tagName: "div" },
      });
      await flushOverlay();
      expect(markersFor("fixed-ann").length).toBe(1);

      // Same geometry with static positioning: the clipper applies and the
      // detached marker is omitted (clip-container omission preserved).
      fixedEl.style.position = "";
      postBridge({ type: "plannotator-bridge-sync-annotations", annotations: [] });
      expect(markersFor("fixed-ann").length).toBe(0);

      // contain:layout makes the clipper a fixed containing block: its
      // overflow clipping then APPLIES to the fixed target again (5a).
      fixedEl.style.position = "fixed";
      wrap.style.contain = "layout";
      postBridge({ type: "plannotator-bridge-sync-annotations", annotations: [] });
      expect(markersFor("fixed-ann").length).toBe(0);
      wrap.style.contain = "";
    });
    postBridge({ type: "plannotator-bridge-clear-marks" });
    document.body.replaceChildren();
  });

  test("markers omit when the target scrolls out of its clip container (omission preserved)", async () => {
    document.body.innerHTML =
      '<div id="clipwrap"><div id="clipped-el">Clipped away</div></div>';
    const clipwrap = document.querySelector<HTMLElement>("#clipwrap")!;
    const clippedEl = document.querySelector<HTMLElement>("#clipped-el")!;
    clipwrap.style.overflow = "hidden";
    await withLayout(async () => {
      clipwrap.getBoundingClientRect = () => rectOf(0, 0, 200, 100);
      clippedEl.getBoundingClientRect = () => rectOf(0, 150, 200, 50); // scrolled past the edge
      postBridge({
        type: "plannotator-bridge-find-and-mark",
        id: "clip-omit",
        originalText: "Text that exists nowhere on this page",
        annotationType: "comment",
        anchor: { selector: "#clipped-el", tagName: "div" },
      });
      await flushOverlay();
      expect(markersFor("clip-omit").length).toBe(0);

      clippedEl.getBoundingClientRect = () => rectOf(0, 20, 200, 50); // scrolled back in
      postBridge({ type: "plannotator-bridge-sync-annotations", annotations: [] });
      expect(markersFor("clip-omit").length).toBe(1);
    });
    postBridge({ type: "plannotator-bridge-clear-marks" });
    document.body.replaceChildren();
  });

  test("border boxes that duplicate line rects are dropped (m7 containment filter)", async () => {
    document.body.innerHTML = "<p>Redline paragraph text</p>";
    const originalGetClientRects = Range.prototype.getClientRects;
    await withLayout(async () => {
      // Range.getClientRects() returns BOTH the contained element's border
      // box AND its line boxes; painting all three double-paints the
      // translucent fill and duplicates the strike line.
      (Range.prototype as unknown as { getClientRects: () => DOMRect[] }).getClientRects = () => [
        rectOf(10, 10, 300, 60), // border box containing both lines
        rectOf(10, 10, 300, 20), // line 1
        rectOf(10, 40, 200, 20), // line 2
      ];
      try {
        postBridge({
          type: "plannotator-bridge-find-and-mark",
          id: "redline-ann",
          originalText: "Redline paragraph text",
          annotationType: "deletion",
        });
        await flushOverlay();
        const painted = visibleHighlights("pn-hl-deletion").filter(
          (el) => el.getAttribute("data-annotation-id") === "redline-ann",
        );
        expect(painted.length).toBe(2);
        expect(painted.map((el) => el.style.height)).toEqual(["20px", "20px"]);
      } finally {
        (Range.prototype as { getClientRects: typeof originalGetClientRects }).getClientRects =
          originalGetClientRects;
      }
    });
    postBridge({ type: "plannotator-bridge-clear-marks" });
    document.body.replaceChildren();
  });

  test("anchors re-resolving to one element render one marker (m10 refresh dedup)", async () => {
    document.body.innerHTML =
      '<div id="m10-a">First</div><div data-testid="m10-b">Second</div>';
    postBridge({
      type: "plannotator-bridge-find-and-mark",
      id: "dedup-ann",
      originalText: "Text that exists nowhere on this page",
      annotationType: "comment",
      anchor: { selector: "#m10-a", tagName: "div" },
      additionalAnchors: [{ selector: 'div[data-testid="m10-b"]', tagName: "div" }],
    });
    await flushOverlay();
    expect(markersFor("dedup-ann").length).toBe(2);

    // The page rerenders so BOTH anchors resolve to the same element: only
    // one marker may render (coincident same-number markers would spread).
    document.body.innerHTML = '<div id="m10-a" data-testid="m10-b">Merged</div>';
    bumpDomGeneration();
    postBridge({ type: "plannotator-bridge-sync-annotations", annotations: [] });
    expect(markersFor("dedup-ann").length).toBe(1);

    postBridge({ type: "plannotator-bridge-clear-marks" });
    document.body.replaceChildren();
  });

  test("clear-marks clears synced numbering (m11)", async () => {
    document.body.innerHTML = '<div id="renum">Target</div>';
    postBridge({
      type: "plannotator-bridge-find-and-mark",
      id: "renum-ann",
      originalText: "Text that exists nowhere on this page",
      annotationType: "comment",
      anchor: { selector: "#renum", tagName: "div" },
    });
    await flushOverlay();
    postBridge({
      type: "plannotator-bridge-sync-annotations",
      annotations: [{ id: "renum-ann", number: 7 }],
    });
    expect(markerNumber(markersFor("renum-ann")[0]!)).toBe("7");

    // clear-marks then re-register the SAME id: the stale synced number must
    // not leak — fallback numbering restarts at 1.
    postBridge({ type: "plannotator-bridge-clear-marks" });
    postBridge({
      type: "plannotator-bridge-find-and-mark",
      id: "renum-ann",
      originalText: "Text that exists nowhere on this page",
      annotationType: "comment",
      anchor: { selector: "#renum", tagName: "div" },
    });
    await flushOverlay();
    expect(markerNumber(markersFor("renum-ann")[0]!)).toBe("1");

    postBridge({ type: "plannotator-bridge-clear-marks" });
    document.body.replaceChildren();
  });

  test("marker anchors to the TRUE last client rect past the paint cap (m12)", async () => {
    document.body.innerHTML = "<p>Long wrapped selection</p>";
    const originalGetClientRects = Range.prototype.getClientRects;
    await withLayout(async () => {
      const rects: DOMRect[] = [];
      for (let i = 0; i < 60; i++) rects.push(rectOf(10, 10 + i * 5, 100, 5));
      (Range.prototype as unknown as { getClientRects: () => DOMRect[] }).getClientRects = () =>
        rects;
      try {
        postBridge({
          type: "plannotator-bridge-find-and-mark",
          id: "long-ann",
          originalText: "Long wrapped selection",
          annotationType: "comment",
        });
        await flushOverlay();
        // Painting caps at 48 rects…
        const painted = visibleHighlights("pn-hl-comment").filter(
          (el) => el.getAttribute("data-annotation-id") === "long-ann",
        );
        expect(painted.length).toBe(48);
        // …but the marker sits at the selection TAIL (60th rect), not at the
        // 48th rect mid-selection.
        const longMarkers = markersFor("long-ann");
        expect(longMarkers.length).toBe(1);
        // Its end (110) plus half the 25 px bubble: the bubble starts where the tail ends.
        expect(longMarkers[0]!.style.left).toBe("122.5px");
        expect(longMarkers[0]!.style.top).toBe("307.5px");
      } finally {
        (Range.prototype as { getClientRects: typeof originalGetClientRects }).getClientRects =
          originalGetClientRects;
      }
    });
    postBridge({ type: "plannotator-bridge-clear-marks" });
    document.body.replaceChildren();
  });

  test("a text highlight's marker never covers the highlighted words: one line, or wrapped onto a second", async () => {
    const originalGetClientRects = Range.prototype.getClientRects;
    const px = (v: string) => Number.parseFloat(v);
    const cases: [string, DOMRect[]][] = [
      // Ends mid-line: "Tide window number 40" in a sentence.
      ["one-line", [rectOf(224, 300, 157, 18)]],
      // Wraps: runs to the line's end, then ends mid-line on the next.
      ["wrapped", [rectOf(500, 300, 200, 18), rectOf(100, 323, 120, 18)]],
    ];
    await withLayout(async () => {
      for (const [id, rects] of cases) {
        document.body.innerHTML = "<p>Tide window number 40 opens two hours before high water</p>";
        (Range.prototype as unknown as { getClientRects: () => DOMRect[] }).getClientRects = () => rects;
        try {
          postBridge({ type: "plannotator-bridge-find-and-mark", id, originalText: "Tide window number 40", annotationType: "comment" });
          await flushOverlay();
          const painted = visibleHighlights("pn-hl-comment").filter((el) => el.getAttribute("data-annotation-id") === id);
          expect(painted.length).toBe(rects.length);
          const [marker] = markersFor(id);
          // The 25 px bubble is centred on its point (translate(-50%, -50%)).
          const box = { left: px(marker!.style.left) - 12.5, right: px(marker!.style.left) + 12.5, top: px(marker!.style.top) - 12.5, bottom: px(marker!.style.top) + 12.5 };
          for (const el of painted) {
            const r = { left: px(el.style.left), top: px(el.style.top), right: px(el.style.left) + px(el.style.width), bottom: px(el.style.top) + px(el.style.height) };
            const overlaps = box.left < r.right && box.right > r.left && box.top < r.bottom && box.bottom > r.top;
            expect({ id, overlaps }).toEqual({ id, overlaps: false });
          }
          // Still on the highlight's last line, right after its end.
          const last = rects[rects.length - 1]!;
          expect(box.left).toBe(last.left + last.width);
          expect(px(marker!.style.top)).toBe(last.top + last.height / 2);
        } finally {
          (Range.prototype as { getClientRects: typeof originalGetClientRects }).getClientRects = originalGetClientRects;
        }
        postBridge({ type: "plannotator-bridge-clear-marks" });
        document.body.replaceChildren();
      }
    });
  });

  test("pinpoint hover over a placed marker advertises the marker, not the element beneath (m6)", async () => {
    document.body.innerHTML = '<p id="under">Beneath paragraph</p><div id="m6-t">Marked</div>';
    postBridge({ type: "plannotator-bridge-set-vim-mode", enabled: false });
    postBridge({
      type: "plannotator-bridge-find-and-mark",
      id: "hover-ann",
      originalText: "Text that exists nowhere on this page",
      annotationType: "comment",
      anchor: { selector: "#m6-t", tagName: "div" },
    });
    await flushOverlay();
    postBridge({
      type: "plannotator-bridge-sync-annotations",
      annotations: [{ id: "hover-ann", number: 3 }],
    });
    const markerBtn = markersFor("hover-ann")[0];
    if (!markerBtn) throw new Error("marker missing");
    const originalElementFromPoint = document.elementFromPoint;
    (document as { elementFromPoint: typeof document.elementFromPoint }).elementFromPoint = () =>
      markerBtn as unknown as Element;
    try {
      postBridge({ type: "plannotator-bridge-set-input-method", method: "pinpoint" });
      hoverAt(document.body, 60, 60);
      // Hover shows the MARKER's identity (the click selects its comment)…
      const label = document.querySelector<HTMLElement>("[data-plannotator-pinpoint-label]");
      expect(label?.style.display).toBe("block");
      expect(label?.textContent).toBe("Comment 3");
      // …with no annotate affordance for the element beneath.
      const box = document.querySelector<HTMLElement>("[data-plannotator-pinpoint-box]");
      expect(box?.style.display ?? "none").toBe("none");
      // m8: the label paints AFTER the overlay host (equal z-index resolves
      // by DOM order), so marker bubbles can never occlude it.
      const host = overlayHost()!;
      expect(label!.parentElement).toBe(document.documentElement);
      expect(
        (label!.compareDocumentPosition(host) & Node.DOCUMENT_POSITION_PRECEDING) !== 0,
      ).toBe(true);

      // Moving off the bubble restores normal element hover/annotate.
      const under = document.querySelector<HTMLElement>("#under")!;
      (document as { elementFromPoint: typeof document.elementFromPoint }).elementFromPoint =
        () => under;
      hoverAt(under, 200, 200);
      expect(label?.textContent).toBe("Paragraph");
    } finally {
      (document as { elementFromPoint: typeof document.elementFromPoint }).elementFromPoint =
        originalElementFromPoint;
    }
    postBridge({ type: "plannotator-bridge-set-input-method", method: "drag" });
    postBridge({ type: "plannotator-bridge-clear-marks" });
    document.body.replaceChildren();
  });

  test("rect collection is capped at 48 with the containment filter, marker at the true tail (perf bound)", async () => {
    document.body.innerHTML = "<p>Huge wrapped selection</p>";
    const originalGetClientRects = Range.prototype.getClientRects;
    await withLayout(async () => {
      // 60 rects: index 0 is a border box strictly containing lines 1..10;
      // only the first 48 may ever be materialized (a huge selection can
      // yield thousands of rects per reconcile frame), the containment
      // filter runs on that capped list, and the marker still anchors the
      // TRUE final rect read by index off the live list.
      const rects: DOMRect[] = [rectOf(10, 10, 100, 50)];
      for (let i = 1; i < 60; i++) rects.push(rectOf(10, 10 + (i - 1) * 5, 100, 5));
      (Range.prototype as unknown as { getClientRects: () => DOMRect[] }).getClientRects = () =>
        rects;
      try {
        postBridge({
          type: "plannotator-bridge-find-and-mark",
          id: "huge-ann",
          originalText: "Huge wrapped selection",
          annotationType: "comment",
        });
        await flushOverlay();
        const painted = visibleHighlights("pn-hl-comment").filter(
          (el) => el.getAttribute("data-annotation-id") === "huge-ann",
        );
        // 48 collected minus the containment-dropped border box.
        expect(painted.length).toBe(47);
        expect(painted.some((el) => el.style.height === "50px")).toBe(false);
        // True tail: rects[59] (top 300, height 5) — not the 48th entry.
        const hugeMarkers = markersFor("huge-ann");
        expect(hugeMarkers.length).toBe(1);
        // Its end (110) plus half the 25 px bubble: the bubble starts where the tail ends.
        expect(hugeMarkers[0]!.style.left).toBe("122.5px");
        expect(hugeMarkers[0]!.style.top).toBe("302.5px");
      } finally {
        (Range.prototype as { getClientRects: typeof originalGetClientRects }).getClientRects =
          originalGetClientRects;
      }
    });
    postBridge({ type: "plannotator-bridge-clear-marks" });
    document.body.replaceChildren();
  });

  test("the page observer watches documentElement; body swaps unlock re-search (M3 scope)", async () => {
    const observer = capturedObservers[0];
    if (!observer) throw new Error("bridge page observer was not captured");
    // Scope: a body-scoped observer sees NO record when the page swaps the
    // <body> element itself (documentElement.replaceChild), permanently
    // locking dead-target re-search behind a generation that never advances.
    expect(observer.targets).toContain(document.documentElement);
    for (const observed of observer.targets) {
      expect(observed.nodeName).not.toBe("BODY");
    }

    document.body.innerHTML = "<p>Body swap text</p>";
    postBridge({
      type: "plannotator-bridge-find-and-mark",
      id: "swap-ann",
      originalText: "Body swap text",
      annotationType: "comment",
    });
    await flushOverlay();
    expect(
      visibleHighlights("pn-hl-comment").some(
        (el) => el.getAttribute("data-annotation-id") === "swap-ann",
      ),
    ).toBe(true);

    // The body is swapped for an interim skeleton: the record lands on
    // documentElement. The free retry runs against the skeleton and fails.
    document.body.innerHTML = "<p>interim skeleton</p>";
    deliverPageMutations([{
      type: "childList",
      target: document.documentElement,
      addedNodes: [document.body] as unknown as NodeList,
      removedNodes: [] as unknown as NodeList,
    }]);
    postBridge({ type: "plannotator-bridge-sync-annotations", annotations: [] });
    expect(
      visibleHighlights("pn-hl-comment").some(
        (el) => el.getAttribute("data-annotation-id") === "swap-ann",
      ),
    ).toBe(false);

    // Overlay-only childList writes on the root (host/label/print-layer
    // appends) must NOT bump the generation: no re-search may run.
    const host = overlayHost();
    if (!host) throw new Error("overlay host missing");
    const originalCreateTreeWalker = document.createTreeWalker.bind(document);
    let sweeps = 0;
    (document as { createTreeWalker: typeof document.createTreeWalker }).createTreeWalker = ((
      ...args: Parameters<typeof document.createTreeWalker>
    ) => {
      sweeps += 1;
      return originalCreateTreeWalker(...args);
    }) as typeof document.createTreeWalker;
    try {
      deliverPageMutations([{
        type: "childList",
        target: document.documentElement,
        addedNodes: [host] as unknown as NodeList,
        removedNodes: [] as unknown as NodeList,
      }]);
      postBridge({ type: "plannotator-bridge-sync-annotations", annotations: [] });
      postBridge({ type: "plannotator-bridge-sync-annotations", annotations: [] });
      expect(sweeps).toBe(0);
    } finally {
      (document as { createTreeWalker: typeof document.createTreeWalker }).createTreeWalker =
        originalCreateTreeWalker;
    }

    // The text returns inside the (new) body — inside the documentElement
    // observer's subtree — and the next real record (after the failure
    // backoff) unlocks re-search.
    document.body.innerHTML = "<p>Body swap text</p>";
    advancePastDeadSearchBackoff();
    deliverPageMutations([{
      type: "childList",
      target: document.documentElement,
      addedNodes: [document.body] as unknown as NodeList,
      removedNodes: [] as unknown as NodeList,
    }]);
    postBridge({ type: "plannotator-bridge-sync-annotations", annotations: [] });
    expect(
      visibleHighlights("pn-hl-comment").some(
        (el) => el.getAttribute("data-annotation-id") === "swap-ann",
      ),
    ).toBe(true);

    postBridge({ type: "plannotator-bridge-clear-marks" });
    document.body.replaceChildren();
  });

  test("dedup keeps the VISIBLE marker when a hidden sibling target shares the element (5b)", async () => {
    document.body.innerHTML =
      '<div id="m10-a">First</div><div data-testid="m10-b">Second</div>';
    postBridge({
      type: "plannotator-bridge-find-and-mark",
      id: "dedup-vis",
      originalText: "Text that exists nowhere on this page",
      annotationType: "comment",
      anchor: { selector: "#m10-a", tagName: "div", point: { x: 0.05, y: 0.5 } },
      additionalAnchors: [
        { selector: 'div[data-testid="m10-b"]', tagName: "div", point: { x: 0.75, y: 0.5 } },
      ],
    });
    await flushOverlay();
    // Both anchors re-resolve to ONE merged element inside a clipper that
    // hides the FIRST target's point but not the second's: dedup must run
    // among PLACED markers, keeping the visible one — not consume the
    // element's slot on the hidden first target and render nothing.
    document.body.innerHTML =
      '<div id="m10-wrap"><div id="m10-a" data-testid="m10-b">Merged</div></div>';
    const wrap = document.querySelector<HTMLElement>("#m10-wrap")!;
    const merged = document.querySelector<HTMLElement>("#m10-a")!;
    wrap.style.overflow = "hidden";
    await withLayout(async () => {
      wrap.getBoundingClientRect = () => rectOf(100, 0, 100, 100);
      merged.getBoundingClientRect = () => rectOf(0, 0, 200, 50);
      bumpDomGeneration();
      postBridge({ type: "plannotator-bridge-sync-annotations", annotations: [] });
      const dedupMarkers = markersFor("dedup-vis");
      expect(dedupMarkers.length).toBe(1);
      // The SECOND target's point (x 0.75 -> 150px) survived; y 25 clamps
      // to the 29px viewport inset (rendering-only clamp).
      expect(dedupMarkers[0]!.style.left).toBe("150px");
      expect(dedupMarkers[0]!.style.top).toBe("29px");
    });
    postBridge({ type: "plannotator-bridge-clear-marks" });
    document.body.replaceChildren();
  });

  // --- Local-site link navigation -----------------------------------------
  // A srcdoc document's base URL is the PARENT page's, so an unhandled link
  // resolves onto the Plannotator server and its catch-all answers with the
  // app itself: the whole editor rendered inside the annotated document.
  // The bridge must therefore never let this frame navigate.
  describe("link navigation", () => {
    /** Link-clicks the bridge handed to the link guard. */
    let capturedLinkPosts: Array<Record<string, unknown>> = guardFollows;
    /** Link-clicks posted on the window, where the host never takes them. */
    let windowLinkPosts: Array<Record<string, unknown>> = [];
    let stopCapture: (() => void) | null = null;

    function startCapture() {
      guardFollows.length = 0;
      guardKinds.length = 0;
      capturedLinkPosts = guardFollows;
      windowLinkPosts = [];
      const capture = (event: MessageEvent) => {
        const data = bridgeMessageData(event);
        if (data && data.type === "plannotator-bridge-link-click") windowLinkPosts.push(data);
      };
      window.addEventListener("message", capture);
      stopCapture = () => window.removeEventListener("message", capture);
    }

    /** postMessage delivery is queued; one macrotask turn settles it. */
    const flushPosts = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

    /** A person's click: `isTrusted`, which only the browser sets (a page script's a.click() is untrusted). */
    function trusted<T extends Event>(event: T): T {
      Object.defineProperty(event, "isTrusted", { value: true });
      return event;
    }

    function clickLink(selector: string): MouseEvent {
      const el = document.querySelector<HTMLElement>(selector);
      if (!el) throw new Error("missing link " + selector);
      const event = trusted(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
      el.dispatchEvent(event);
      return event;
    }

    function setUp(html: string, armed: boolean) {
      document.body.innerHTML = html;
      postBridge({ type: "plannotator-bridge-set-input-method", method: "pinpoint" });
      postBridge({ type: "plannotator-bridge-set-annotate-mode", active: armed });
      startCapture();
    }

    afterEach(() => {
      stopCapture?.();
      stopCapture = null;
      postBridge({ type: "plannotator-bridge-set-annotate-mode", active: true });
      postBridge({ type: "plannotator-bridge-set-input-method", method: "drag" });
      document.body.replaceChildren();
    });

    test("Interact: a relative document link is swallowed and reported, never navigated", async () => {
      setUp('<a id="rel" href="01-entry-point.html">Entry</a>', false);
      const event = clickLink("#rel");
      await flushPosts();
      // The default action is what would load the app into this frame.
      expect(event.defaultPrevented).toBe(true);
      expect(capturedLinkPosts.map((p) => p.href)).toEqual(["01-entry-point.html"]);
    });

    test("a person's click goes to the link guard as a link, never on the window a page script shares", async () => {
      setUp('<a id="rel" href="next.html">Next</a>', false);
      clickLink("#rel");
      await flushPosts();
      expect(capturedLinkPosts.map((p) => p.href)).toEqual(["next.html"]);
      expect(guardKinds).toEqual(["link"]);
      expect(windowLinkPosts).toEqual([]);
    });

    test("Interact: the RAW href travels — resolution belongs to the parent", async () => {
      setUp('<a id="rel" href="./sub/02-detail.html?v=2#top">Detail</a>', false);
      clickLink("#rel");
      await flushPosts();
      expect(capturedLinkPosts[0]?.href).toBe("./sub/02-detail.html?v=2#top");
    });

    test("Interact: a click on a child of the link still resolves to the link", async () => {
      setUp('<a id="rel" href="a.html"><span id="inner">deep</span></a>', false);
      const event = clickLink("#inner");
      await flushPosts();
      expect(event.defaultPrevented).toBe(true);
      expect(capturedLinkPosts[0]?.href).toBe("a.html");
    });

    test("Interact: an off-origin link is reported too — the parent opens the tab", async () => {
      setUp('<a id="ext" href="https://example.com">Example</a>', false);
      const event = clickLink("#ext");
      await flushPosts();
      expect(event.defaultPrevented).toBe(true);
      expect(capturedLinkPosts[0]?.href).toBe("https://example.com");
    });

    test("an in-page #fragment scrolls locally and is never reported", async () => {
      setUp('<a id="frag" href="#target">Jump</a><h2 id="target">Target</h2>', false);
      const target = document.querySelector<HTMLElement>("#target")!;
      let scrolled = 0;
      target.scrollIntoView = () => { scrolled += 1; };
      const event = clickLink("#frag");
      await flushPosts();
      // Still prevented: in a srcdoc document the browser treats #target as a
      // cross-document navigation to the PARENT's URL.
      expect(event.defaultPrevented).toBe(true);
      expect(scrolled).toBe(1);
      expect(capturedLinkPosts).toEqual([]);
    });

    test("scroll-to-fragment replays a linked document's fragment after load", () => {
      setUp('<h2 id="deep">Deep</h2>', false);
      const target = document.querySelector<HTMLElement>("#deep")!;
      let scrolled = 0;
      target.scrollIntoView = () => { scrolled += 1; };
      postBridge({ type: "plannotator-bridge-scroll-to-fragment", fragment: "deep" });
      expect(scrolled).toBe(1);
    });

    function collectSelections() {
      const selections: Array<Record<string, unknown>> = [];
      const collect = (event: MessageEvent) => {
        const data = bridgeMessageData(event);
        if (data?.type === "plannotator-bridge-selection") selections.push(data);
      };
      window.addEventListener("message", collect);
      return { selections, stop: () => window.removeEventListener("message", collect) };
    }

    function clickWith(selector: string, init: MouseEventInit): MouseEvent {
      const el = document.querySelector<HTMLElement>(selector)!;
      const event = trusted(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init }));
      el.dispatchEvent(event);
      return event;
    }

    for (const armed of [false, true]) {
      test(`${armed ? "armed" : "Interact"}: the page's own script clicking its link on a timer never follows it`, async () => {
        setUp('<a id="rel" href="next.html">Next</a>', armed);
        await flushPosts();
        let prevented: boolean | null = null;
        const link = document.querySelector<HTMLAnchorElement>("#rel")!;
        link.addEventListener("click", (e) => { prevented = e.defaultPrevented; });
        // What a page would do: a.click() from its own script, later.
        await new Promise<void>((resolve) => setTimeout(() => { link.click(); resolve(); }, 5));
        await flushPosts();
        expect(prevented).toBe(true); // the frame still never navigates itself
        expect(capturedLinkPosts).toEqual([]);
      });
    }

    for (const [label, markup] of [
      ['href="#"', '<a id="go" href="#" class="btn">Save</a>'],
      ['href=""', '<a id="go" href="" class="btn">Save</a>'],
      ["javascript:", '<a id="go" href="javascript:void 0" class="btn">Save</a>'],
      ["no href", '<a id="go" class="btn">Save</a>'],
    ] as const) {
      test(`armed pinpoint: a link that goes nowhere (${label}) pins on a plain click, as before`, async () => {
        setUp(`<p>Intro</p>${markup}`, true);
        await flushPosts();
        const { selections, stop } = collectSelections();
        const event = clickLink("#go");
        await flushPosts();
        stop();
        expect(event.defaultPrevented).toBe(true);
        expect(capturedLinkPosts).toEqual([]);
        expect(selections.length).toBe(1);
        expect(selections[0]!.pinpoint).toBe(true);
        postBridge({ type: "plannotator-bridge-cancel-selection" });
      });
    }

    test("armed pinpoint: no pin outline over a link a click follows, until Cmd/Ctrl is held (key or pointer)", () => {
      setUp('<p id="intro">Intro</p><a id="rel" href="next.html">Next</a><a id="btn" href="#">Button</a>', true);
      postBridge({ type: "plannotator-bridge-set-vim-mode", enabled: false });
      let at = 0;
      const box = () => document.querySelector<HTMLElement>("[data-plannotator-pinpoint-box]")?.style.display ?? "none";
      const move = (selector: string, init: MouseEventInit = {}) =>
        document.querySelector(selector)!.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, cancelable: true, clientX: 5 + (at += 7), clientY: 5, ...init }));
      move("#intro");
      expect(box()).toBe("block");
      move("#rel");
      expect(box()).toBe("none");
      expect(document.body.hasAttribute("data-plannotator-pin-modifier")).toBe(false);
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Meta", metaKey: true, bubbles: true }));
      expect(document.body.hasAttribute("data-plannotator-pin-modifier")).toBe(true);
      expect(box()).toBe("block");
      document.dispatchEvent(new KeyboardEvent("keyup", { key: "Meta", bubbles: true }));
      expect(box()).toBe("none");
      // Held during the move itself (focus elsewhere when the key went down).
      move("#rel", { ctrlKey: true });
      expect(box()).toBe("block");
      move("#rel");
      expect(box()).toBe("none");
      // A link that goes nowhere outlines like any element.
      move("#btn");
      expect(box()).toBe("block");
    });

    // One rule while armed (owner's ruling html-link-click, 2026-10-20): a plain click follows, the modifier pins.
    test("armed pinpoint: a plain click on a link follows it, exactly as in Interact, and pins nothing", async () => {
      setUp('<a id="rel" href="./sub/02-detail.html#top">Entry</a>', true);
      await flushPosts();
      const { selections, stop } = collectSelections();
      const event = clickLink("#rel");
      await flushPosts();
      stop();
      expect(event.defaultPrevented).toBe(true);
      expect(capturedLinkPosts.map((p) => p.href)).toEqual(["./sub/02-detail.html#top"]);
      expect(selections).toEqual([]);
    });

    test("armed pinpoint: a click on a child of the link follows the link too", async () => {
      setUp('<a id="rel" href="a.html"><span id="inner">deep</span></a>', true);
      clickLink("#inner");
      await flushPosts();
      expect(capturedLinkPosts.map((p) => p.href)).toEqual(["a.html"]);
    });

    for (const [name, init] of [["Cmd", { metaKey: true }], ["Ctrl", { ctrlKey: true }]] as const) {
      test(`armed pinpoint: ${name}-click pins the link for a comment, with its anchor, and never follows it`, async () => {
        setUp('<p>Intro</p><a id="rel" href="01-entry-point.html">Entry point</a>', true);
        await flushPosts();
        const { selections, stop } = collectSelections();
        const event = clickWith("#rel", init);
        await flushPosts();
        stop();
        expect(event.defaultPrevented).toBe(true);
        expect(capturedLinkPosts).toEqual([]);
        expect(selections.length).toBe(1);
        expect(selections[0]!.pinpoint).toBe(true);
        const anchor = selections[0]!.anchor as { selector: string; tagName: string };
        expect(anchor.tagName).toBe("a");
        expect(document.querySelector(anchor.selector)).toBe(document.querySelector("#rel"));
        postBridge({ type: "plannotator-bridge-cancel-selection" });
      });
    }

    test("Interact: Cmd-click still follows (the modifier pins only while armed)", async () => {
      setUp('<a id="rel" href="a.html">A</a>', false);
      clickWith("#rel", { metaKey: true });
      await flushPosts();
      expect(capturedLinkPosts.map((p) => p.href)).toEqual(["a.html"]);
    });

    test("armed pinpoint: a #fragment link scrolls on a plain click and pins on a Cmd-click", async () => {
      setUp('<a id="frag" href="#target">Jump</a><h2 id="target">Target</h2>', true);
      const target = document.querySelector<HTMLElement>("#target")!;
      let scrolled = 0;
      target.scrollIntoView = () => { scrolled += 1; };
      clickLink("#frag");
      expect(scrolled).toBe(1);
      await flushPosts();
      const { selections, stop } = collectSelections();
      clickWith("#frag", { metaKey: true });
      await flushPosts();
      stop();
      expect(scrolled).toBe(1);
      expect(selections.length).toBe(1);
      postBridge({ type: "plannotator-bridge-cancel-selection" });
    });

    test("armed pinpoint: a drag that selected text and ended on a link neither follows nor pins", async () => {
      setUp('<p id="p">Read <a id="rel" href="a.html">the detail page</a> next.</p>', true);
      await flushPosts();
      const { selections, stop } = collectSelections();
      const text = document.querySelector("#rel")!.firstChild!;
      // A real drag: mousedown, a move past the 4 px threshold, a selection, mouseup, then the trailing click.
      document.querySelector("#rel")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 10, clientY: 10 }));
      document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, buttons: 1, clientX: 40, clientY: 10 }));
      const range = document.createRange();
      range.setStart(text, 0);
      range.setEnd(text, 8);
      window.getSelection()!.removeAllRanges();
      window.getSelection()!.addRange(range);
      document.querySelector("#rel")!.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0, clientX: 40, clientY: 10 }));
      const event = clickLink("#rel");
      await new Promise((r) => setTimeout(r, 30));
      stop();
      expect(event.defaultPrevented).toBe(true);
      expect(capturedLinkPosts).toEqual([]);
      // The drag's own text comment may post; the link element is never pinned.
      expect(selections.filter((s) => s.pinpoint === true)).toEqual([]);
      window.getSelection()!.removeAllRanges();
    });

    // Touch (owner's amendment to html-link-click, 2026-10-20): a tap follows, press-and-hold pins.
    function touch(type: string, selector: string, x: number, y: number, live = true): Event {
      const el = document.querySelector(selector)!;
      const event = new Event(type, { bubbles: true, cancelable: true });
      const point = { identifier: 1, clientX: x, clientY: y, target: el };
      Object.defineProperty(event, "touches", { value: live ? [point] : [] });
      Object.defineProperty(event, "changedTouches", { value: [point] });
      el.dispatchEvent(event);
      return event;
    }
    const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

    test("touch, armed: a tap on a link follows it and pins nothing", async () => {
      setUp('<p>Intro</p><a id="rel" href="next.html">Next</a>', true);
      await flushPosts();
      const { selections, stop } = collectSelections();
      touch("touchstart", "#rel", 10, 10);
      await wait(60);
      const end = touch("touchend", "#rel", 10, 10, false);
      clickLink("#rel");
      await wait(600);
      stop();
      expect(end.defaultPrevented).toBe(false);
      expect(capturedLinkPosts.map((p) => p.href)).toEqual(["next.html"]);
      expect(selections).toEqual([]);
      expect(document.body.hasAttribute("data-plannotator-touch")).toBe(true);
      document.body.removeAttribute("data-plannotator-touch");
    });

    test("touch, armed: press-and-hold pins the link for a comment, and the release never follows it", async () => {
      setUp('<p>Intro</p><a id="rel" href="next.html">Entry point</a>', true);
      await flushPosts();
      const { selections, stop } = collectSelections();
      touch("touchstart", "#rel", 10, 10);
      await wait(400);
      expect(selections).toEqual([]); // not yet: the hold is 500 ms
      await wait(200);
      await flushPosts();
      expect(selections.length).toBe(1);
      expect(selections[0]!.pinpoint).toBe(true);
      const anchor = selections[0]!.anchor as { selector: string; tagName: string };
      expect(anchor.tagName).toBe("a");
      expect(document.querySelector(anchor.selector)).toBe(document.querySelector("#rel"));
      // The same pin a Cmd-click makes: the link's words as a text range, not a bare element.
      expect(selections[0]!.text).toBe("Entry point");
      expect(selections[0]!.element).toBeUndefined();
      // Selection is off on links only while the finger is down.
      expect(document.body.hasAttribute("data-plannotator-link-hold")).toBe(true);
      // The release: cancelled, so no click is synthesized; one that arrives anyway is swallowed.
      const end = touch("touchend", "#rel", 10, 10, false);
      expect(end.defaultPrevented).toBe(true);
      const click = clickLink("#rel");
      await flushPosts();
      stop();
      expect(click.defaultPrevented).toBe(true);
      expect(capturedLinkPosts).toEqual([]);
      expect(selections.length).toBe(1);
      expect(document.body.hasAttribute("data-plannotator-link-hold")).toBe(false);
      // The next tap is a tap again.
      touch("touchstart", "#rel", 10, 10);
      touch("touchend", "#rel", 10, 10, false);
      clickLink("#rel");
      await flushPosts();
      expect(capturedLinkPosts.map((p) => p.href)).toEqual(["next.html"]);
      postBridge({ type: "plannotator-bridge-cancel-selection" });
      document.body.removeAttribute("data-plannotator-touch");
    });

    function pointer(type: string, selector: string, pointerType: string, pointerId = 1): Event {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, "pointerType", { value: pointerType });
      Object.defineProperty(event, "pointerId", { value: pointerId });
      document.querySelector(selector)!.dispatchEvent(event);
      return event;
    }

    for (const [label, next] of [
      ["a mouse press", () => pointer("pointerdown", "#rel", "mouse", 9)],
      ["a key", () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))],
      ["a new touch", () => { touch("touchstart", "#rel", 10, 10); touch("touchend", "#rel", 10, 10, false); }],
    ] as const) {
      test(`touch, armed: after a hold's release with no click, ${label} ends the swallow, so its click follows`, async () => {
        setUp('<a id="rel" href="next.html">Next</a>', true);
        await flushPosts();
        touch("touchstart", "#rel", 10, 10);
        await wait(560);
        touch("touchend", "#rel", 10, 10, false);
        postBridge({ type: "plannotator-bridge-cancel-selection" });
        await flushPosts();
        next();
        const click = clickLink("#rel");
        await flushPosts();
        expect(click.defaultPrevented).toBe(true); // the frame never navigates itself
        expect(capturedLinkPosts.map((p) => p.href)).toEqual(["next.html"]);
        document.body.removeAttribute("data-plannotator-touch");
      });
    }

    test("touch, armed: a hold whose release was never seen (the page stopped touchend) does not eat the next tap", async () => {
      setUp('<a id="rel" href="next.html">Next</a>', true);
      await flushPosts();
      touch("touchstart", "#rel", 10, 10);
      await wait(560);
      postBridge({ type: "plannotator-bridge-cancel-selection" });
      // No touchend reached the bridge. The next tap is a tap.
      touch("touchstart", "#rel", 10, 10);
      touch("touchend", "#rel", 10, 10, false);
      clickLink("#rel");
      await flushPosts();
      expect(capturedLinkPosts.map((p) => p.href)).toEqual(["next.html"]);
      document.body.removeAttribute("data-plannotator-touch");
    });

    test("touch, armed: a tap never turns selection off, so link text stays quotable by a drag", async () => {
      setUp('<p>Start with <a id="rel" href="next.html">the detail page</a> today.</p>', true);
      await flushPosts();
      touch("touchstart", "#rel", 10, 10);
      expect(document.body.hasAttribute("data-plannotator-link-hold")).toBe(true);
      touch("touchend", "#rel", 10, 10, false);
      expect(document.body.hasAttribute("data-plannotator-link-hold")).toBe(false);
      clickLink("#rel");
      await flushPosts();
      // The only rule that turns link selection off is scoped to a hold in progress.
      const css = ANNOTATION_HIGHLIGHT_CSS.replace(/\/\*[\s\S]*?\*\//g, "");
      const rules = css.split("}").filter((r) => /user-select:\s*none/.test(r));
      expect(rules.length).toBeGreaterThan(0);
      for (const rule of rules) {
        const selectors = rule.slice(0, rule.indexOf("{"));
        if (/:is\(a, area\)/.test(selectors)) {
          for (const sel of selectors.split(/,\s*\n/)) expect(sel).toContain("data-plannotator-link-hold");
        }
      }
      document.body.removeAttribute("data-plannotator-touch");
    });

    test("touch, armed: a finger that moves past the slop (a scroll) cancels the hold", async () => {
      setUp('<a id="rel" href="next.html">Next</a>', true);
      await flushPosts();
      const { selections, stop } = collectSelections();
      touch("touchstart", "#rel", 10, 10);
      await wait(100);
      touch("touchmove", "#rel", 10, 34);
      await wait(550);
      const end = touch("touchend", "#rel", 10, 34, false);
      await flushPosts();
      stop();
      expect(selections).toEqual([]);
      expect(end.defaultPrevented).toBe(false);
      document.body.removeAttribute("data-plannotator-touch");
    });

    test("touch, armed: Android's long-press contextmenu fires the hold at once and shows no menu", async () => {
      setUp('<a id="rel" href="next.html">Next</a>', true);
      await flushPosts();
      const { selections, stop } = collectSelections();
      touch("touchstart", "#rel", 10, 10);
      await wait(50);
      const menu = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 });
      document.querySelector("#rel")!.dispatchEvent(menu);
      await flushPosts();
      expect(menu.defaultPrevented).toBe(true);
      expect(selections.length).toBe(1);
      await wait(500); // the timer does not pin a second time
      touch("touchend", "#rel", 10, 10, false);
      await flushPosts();
      stop();
      expect(selections.length).toBe(1);
      postBridge({ type: "plannotator-bridge-cancel-selection" });
      document.body.removeAttribute("data-plannotator-touch");
    });

    test("touch, Interact: a hold pins nothing (the platform's own long-press), a tap follows", async () => {
      setUp('<a id="rel" href="next.html">Next</a>', false);
      await flushPosts();
      const { selections, stop } = collectSelections();
      touch("touchstart", "#rel", 10, 10);
      await wait(600);
      const end = touch("touchend", "#rel", 10, 10, false);
      clickLink("#rel");
      await flushPosts();
      stop();
      expect(selections).toEqual([]);
      expect(end.defaultPrevented).toBe(false);
      expect(capturedLinkPosts.map((p) => p.href)).toEqual(["next.html"]);
      document.body.removeAttribute("data-plannotator-touch");
    });

    test("javascript: hrefs stay the page's own scripting", async () => {
      setUp('<a id="js" href="javascript:void 0">Run</a>', false);
      const event = clickLink("#js");
      await flushPosts();
      expect(event.defaultPrevented).toBe(false);
      expect(capturedLinkPosts).toEqual([]);
    });
  });
});

describe("injectIntoHead", () => {
  test("splices before </head> when present, else prepends", () => {
    expect(injectIntoHead("<html><head><title>t</title></head><body/></html>", "[X]")).toBe(
      "<html><head><title>t</title>[X]</head><body/></html>",
    );
    expect(injectIntoHead("<p>no head</p>", "[X]")).toBe("[X]<p>no head</p>");
  });

  test("removes document-authored CSP meta tags so the bridge can execute", () => {
    // The exact tag Plannotator's own portable guided-review exports embed;
    // with it present the inline bridge script is blocked and annotation dies.
    const csp =
      '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; font-src \'none\'; connect-src \'none\'; media-src \'none\'; object-src \'none\'; base-uri \'none\'; form-action \'none\'; frame-src \'none\'">';
    const out = injectIntoHead(`<html><head>${csp}<title>t</title></head><body/></html>`, "[X]");
    expect(out).not.toMatch(/content-security-policy/i);
    expect(out).toContain("[X]</head>");
    expect(out).toContain("<title>t</title>");

    // Attribute-order, quoting, casing, and self-closing variants.
    const variants = [
      "<meta content=\"default-src 'none'\" http-equiv=content-security-policy>",
      "<META HTTP-EQUIV='Content-Security-Policy' CONTENT=\"script-src 'none'\" />",
      "<meta http-equiv = \" content-security-policy \" content=\"default-src 'self'\">",
    ];
    for (const tag of variants) {
      expect(injectIntoHead(`<head>${tag}</head>`, "[X]")).not.toMatch(/http-equiv/i);
    }

    // Other meta tags survive untouched.
    const keep = '<meta http-equiv="refresh" content="0"><meta charset="utf-8">';
    expect(injectIntoHead(`<head>${keep}</head>`, "[X]")).toContain(keep);
  });
});

describe("injectPrintDefaults", () => {
  const STYLE = /<style>[\s\S]*?<\/style>/;
  const styleAt = (html: string) => html.search(STYLE);

  // Before the doctype, the page would render in quirks mode on screen.
  test("a document with a doctype and no <head> gets the style after the doctype", () => {
    const out = injectPrintDefaults("<!DOCTYPE html>\n<p>no head</p>");
    expect(out.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(styleAt(out)).toBe("<!DOCTYPE html>".length);
    expect(out.endsWith("\n<p>no head</p>")).toBe(true);
  });

  test("a comment before the doctype is not mistaken for the insertion point", () => {
    const out = injectPrintDefaults("<!-- built by x --><!doctype html><p>body</p>");
    expect(styleAt(out)).toBe("<!-- built by x --><!doctype html>".length);
  });

  test("a <head> inside a comment or an early script is skipped for the real one", () => {
    const real = "<head><title>t</title>";
    const commented = `<!doctype html><!-- <head> moved below --><html>${real}</head><body></body></html>`;
    const out = injectPrintDefaults(commented);
    expect(out).toContain("<!-- <head> moved below -->");
    expect(styleAt(out)).toBe(commented.indexOf(real) + "<head>".length);

    const scripted = `<script>document.write("<head>")</script><html>${real}</head></html>`;
    expect(styleAt(injectPrintDefaults(scripted))).toBe(scripted.indexOf(real) + "<head>".length);
  });

  test("a <head> with attributes takes the style just inside it, ahead of author styles", () => {
    const html = '<!doctype html><html><head lang="en"><style>@layer a{}</style></head></html>';
    const out = injectPrintDefaults(html);
    expect(styleAt(out)).toBe(html.indexOf('<head lang="en">') + '<head lang="en">'.length);
  });

  test("a fragment with no doctype and no <head> gets the style first", () => {
    expect(styleAt(injectPrintDefaults("<p>x</p>"))).toBe(0);
  });

  test("without sectionBreaks only the no-clip and pre-wrap rules are added, no pagination", () => {
    const out = injectPrintDefaults("<!doctype html><html><head></head><body><section>a</section></body></html>");
    const css = out.match(STYLE)?.[0] ?? "";
    expect(css).toContain("overflow: visible");
    expect(css).toContain("pre-wrap");
    expect(css).not.toContain("break-inside");
    expect(css).not.toContain("break-after");
    expect(css).not.toContain("min-height");
  });
});

describe.if(hasDom)("bridge start mode (the srcdoc tag)", () => {
  /** Run the bridge the way a framed srcdoc page does: the script element
   * buildSrcdocInjection wrote is the document's currentScript while it runs.
   * Its own frame, so it never meets the shared bridge above. */
  function startBridge(startInteract: boolean | undefined) {
    const posts: Array<Record<string, unknown>> = [];
    const fakeParent = {
      postMessage(data: unknown) {
        if (data && typeof data === "object") posts.push(data as Record<string, unknown>);
      },
    };
    const frame = document.createElement("iframe");
    document.documentElement.appendChild(frame);
    const win = frame.contentWindow!;
    const doc = frame.contentDocument!;
    const holder = doc.createElement("template");
    holder.innerHTML = buildSrcdocInjection({ tokens: {}, isLight: true, hostTheme: false, diffActive: false, startInteract });
    const script = holder.content.querySelector("script")!;
    Object.defineProperty(doc, "currentScript", { configurable: true, get: () => script });
    new Function("window", "document", "location", "history", "parent", "top", script.textContent!)(
      win, doc, win.location, win.history, fakeParent, fakeParent,
    );
    Object.defineProperty(doc, "currentScript", { configurable: true, get: () => null });
    if (!posts.some((p) => p.type === "plannotator-bridge-ready")) doc.dispatchEvent(new Event("DOMContentLoaded"));
    const post = (data: Record<string, unknown>) => win.dispatchEvent(new MessageEvent("message", {
      data, source: fakeParent as unknown as Window,
    }));
    const target = doc.createElement("p");
    target.textContent = "A paragraph on the page";
    doc.body.appendChild(target);
    const click = () => {
      const before = posts.filter((p) => p.type === "plannotator-bridge-selection").length;
      const event = new MouseEvent("click", { bubbles: true, cancelable: true });
      target.dispatchEvent(event);
      return { prevented: event.defaultPrevented, selections: posts.filter((p) => p.type === "plannotator-bridge-selection").length - before };
    };
    const cursor = () => doc.body.hasAttribute("data-plannotator-pinpoint-cursor");
    return { frame, post, click, cursor };
  }

  test("by default the page is armed from the first message: no Interact gap before set-annotate-mode", () => {
    const bridge = startBridge(undefined);
    try {
      // The parent's first message is the input method; set-annotate-mode comes after it.
      bridge.post({ type: "plannotator-bridge-set-input-method", method: "pinpoint" });
      expect(bridge.cursor()).toBe(true);
      expect(bridge.click()).toEqual({ prevented: true, selections: 1 });
    } finally {
      bridge.frame.remove();
    }
  });

  test("with startInteract the page starts in Interact until the parent arms it", () => {
    const bridge = startBridge(true);
    try {
      bridge.post({ type: "plannotator-bridge-set-input-method", method: "pinpoint" });
      expect(bridge.cursor()).toBe(false);
      expect(bridge.click()).toEqual({ prevented: false, selections: 0 });
      bridge.post({ type: "plannotator-bridge-set-annotate-mode", active: true });
      expect(bridge.cursor()).toBe(true);
      expect(bridge.click()).toEqual({ prevented: true, selections: 1 });
    } finally {
      bridge.frame.remove();
    }
  });
});

describe("self-contained host policy", () => {
  const cases: Array<[string, string]> = [
    ["<!doctype html>", "<html lang='en'><head></head><body>text</body></html>"],
    ["<!DOCTYPE html>", "<head></head>"],
    [" \t\n\f\r<!-- lead --><!-- another --><!doctype html>", "<head></head>"],
    ["<!--><!---><!-- lead --!><!doctype html>", "<head></head>"],
    ["", "\u00a0<!doctype html><head></head><p>Author text</p>"],
    ["", "<!--><p>Author text</p><!-- tail --><!doctype html><head></head>"],
    ["", "<!-- lead --!><p>Author text</p><!-- tail --><!doctype html><head></head>"],
    ["", "<html><head></head><body>no doctype</body></html>"],
    ["<!doctype html>", "<html><body>no head</body></html>"],
    ["<!doctype html>", '<script src="remote.js"></script><head></head>'],
    ["<!doctype html>", '<img src="remote.png"><head></head>'],
    ["", "<!-- <head> --><p>fragment</p>"],
    ["", '<script>var fake = "<head>";</script><head></head>'],
    ["", '<div title="<head>">attribute</div><head></head>'],
    ["<!doctype html>", '<head><meta http-equiv="Content-Security-Policy" content="default-src *"></head>'],
    ["", "<p>fragment</p>"],
    ["", "<p>before doctype</p><!doctype html><head></head>"],
  ];
  for (const [prefix, rest] of cases) {
    test(`policy precedes author elements in ${prefix + rest}`, () => {
      const output = applySelfContainedPolicy(prefix + rest);
      const meta = `<meta http-equiv="Content-Security-Policy" content="${SELF_CONTAINED_CSP}">`;
      expect(output.startsWith(prefix + meta + '<script>')).toBe(true);
      const end = output.indexOf('</script>') + '</script>'.length;
      expect(output.slice(end)).toBe(rest);
      expect(output.slice(prefix.length, end)).toContain('Object.defineProperty(window, "__plannotatorLiveConfig", { value: null, writable: false, configurable: false, enumerable: false });');
    });
  }
  test("the policy permits inline interaction and only embedded image/font resources", () => {
    expect(SELF_CONTAINED_CSP).toBe("default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'");
  });
});
