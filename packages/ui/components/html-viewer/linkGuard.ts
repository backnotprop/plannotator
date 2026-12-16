/**
 * The link guard: the only way a link in the viewer's frame reaches the host.
 * The guard itself lives in @plannotator/core/frame-guard (the Inbox's served
 * embed document puts the same one first), re-exported here unchanged.
 *
 * A link the person followed moves the host (in the Inbox: to another thread),
 * so it never rides the window-wide postMessage the page's own script can
 * forge. The guard runs FIRST in the frame's document, before any page script
 * (`injectLinkGuard`, at the start of `<head>` or before a script that comes
 * ahead of it):
 *
 * - It makes a MessageChannel and offers one end to the host at once
 *   (`plannotator-bridge-link-offer`, with the key of this load). It keeps the
 *   other end in its closure: no page script can ever reach it.
 * - It records, in a capture listener on the window registered before any page
 *   listener, the person's click being dispatched (`isTrusted`).
 * - It exposes one function, `window.__plannotatorLinkGuard.follow(kind, msg)`,
 *   which the bridge calls from its click handlers. It sends a `link-click` on
 *   its port only while a person's click is being dispatched, and only for the
 *   link that click is on (`kind: 'link'`: the same href, read from the
 *   clicked element at that moment), or for a GET form's address (`kind:
 *   'form'`: the click is on a button or input; a query, no fragment). The
 *   page owns its DOM: during a real click its script can rewrite the link or
 *   wrap the clicked element in one, so it controls the address sent (never
 *   `javascript:`), and the host's own scheme and origin checks decide what
 *   that opens. It can never send anything without a person's click.
 * - With actions on for the load (a host that passed `onArtifactAction`), it
 *   also sends a person's actions in the page on the same port (frame-guard.ts).
 *
 * The host takes ONE offer per document it loaded itself, and only with that
 * load's key (`armLinkOffer` in useHtmlAnnotation): the key is new for every
 * srcdoc the viewer builds, and for every address it gives a served frame
 * (`__pnk` in the query, read and removed here before any page script sees
 * it). A forged `ready`, a second offer, a page that navigated its own frame
 * elsewhere (the asset route's copy has no guard) or rewrote itself with
 * `document.open()`: none of them gets a port.
 */
import { LINK_KEY_PARAM } from "@plannotator/core/frame-guard";

export { LINK_CLICK_MESSAGE, LINK_GUARD_FUNCTION, LINK_KEY_PARAM, LINK_KEY_RE, LINK_OFFER_MESSAGE, linkGuardScriptTag } from "@plannotator/core/frame-guard";

/** A fresh key for one load of the frame. */
export function newLinkKey(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * `url` with this load's key as its last `__pnk` query parameter (any other
 * `__pnk` removed). The rest of the query and the fragment are kept as they
 * are, so the page reads the same `location.search` once the guard removes it.
 */
export function withLinkKey(url: string, key: string, base: string): string {
  // A path on the host's own server stays a path (the address the host gave),
  // whatever the base is (a host document at about:blank included).
  const rootPath = isRootPath(url);
  let next: URL;
  try {
    next = new URL(url, rootPath ? "http://root-path.invalid/" : base);
  } catch {
    return url;
  }
  const kept = next.search.slice(1).split("&").filter((part) => part !== "" && !part.startsWith(`${LINK_KEY_PARAM}=`));
  kept.push(`${LINK_KEY_PARAM}=${key}`);
  next.search = `?${kept.join("&")}`;
  return rootPath ? `${next.pathname}${next.search}${next.hash}` : next.href;
}

/** A path on the host's own server (`/x`, not `//host/x`). */
export function isRootPath(url: string): boolean {
  return url.startsWith("/") && !url.startsWith("//");
}
