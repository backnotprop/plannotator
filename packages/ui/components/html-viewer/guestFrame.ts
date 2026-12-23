/**
 * A live page in Plannotator Desktop's browser panel: an Electron `<webview>`, not an iframe. Its window is not
 * reachable from here, so the bridge rides the guest's IPC instead (Desktop's browser-preload.ts): the host sends
 * on `pn-bridge-in` and hears `pn-bridge-out`, and the page's own scripts see neither. Everything above this file
 * treats the guest like a framed window: `bridgeWindowOf` returns its port, and `listenBridgeMessages` hears it
 * as it hears a window's message events, with the same token and origin checks.
 */
import { ANNOTATION_HIGHLIGHT_CSS, BRIDGE_SCRIPT, LIVE_BRIDGE_BOOTSTRAP } from "./bridge-script";

export const GUEST_BRIDGE_ORIGIN = "plannotator-desktop-browser";

interface GuestElement extends HTMLElement {
  send(channel: string, ...args: unknown[]): void;
}
interface GuestIpcEvent extends Event {
  channel: string;
  args: unknown[];
}

export function isGuestFrame(el: Element | null | undefined): el is GuestElement {
  return !!el && el.tagName === "WEBVIEW" && typeof (el as Partial<GuestElement>).send === "function";
}

type Handler = (event: MessageEvent<unknown>) => void;
const handlers = new Set<Handler>();
const ports = new WeakMap<GuestElement, Window>();

/** The guest's stand-in window: `postMessage` sends to its bridge. One per element, so `e.source` comparisons hold. */
export function guestPortOf(el: GuestElement): Window {
  let port = ports.get(el);
  if (port) return port;
  const made = {
    postMessage: (data: unknown) => {
      try {
        el.send("pn-bridge-in", data);
      } catch {
        // A guest mid-navigation or detached drops the post, as a window does.
      }
    },
  } as unknown as Window;
  el.addEventListener("ipc-message", (event) => {
    const { channel, args } = event as GuestIpcEvent;
    if (channel !== "pn-bridge-out") return;
    const message = { source: made, origin: GUEST_BRIDGE_ORIGIN, data: args[0], ports: [] } as unknown as MessageEvent<unknown>;
    for (const handler of handlers) handler(message);
  });
  ports.set(el, made);
  return made;
}

/** A window's message events and every guest's bridge messages, to one handler. */
export function listenBridgeMessages(handler: Handler): () => void {
  window.addEventListener("message", handler);
  handlers.add(handler);
  return () => {
    window.removeEventListener("message", handler);
    handlers.delete(handler);
  };
}

/** Put the bridge into the guest's current page (the preload runs it once per page). */
export function loadGuestBridge(el: GuestElement, token: string) {
  guestPortOf(el);
  const config = { live: true, token, editorOrigins: [GUEST_BRIDGE_ORIGIN], css: ANNOTATION_HIGHLIGHT_CSS };
  el.send("pn-bridge-load", `window.__plannotatorLiveConfig = ${JSON.stringify(config)};\n${LIVE_BRIDGE_BOOTSTRAP}\n${BRIDGE_SCRIPT}`);
}
