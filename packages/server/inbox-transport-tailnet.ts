/**
 * The tailnet transport (inbox-transport.ts): HTTPS to the other Inbox's
 * device door at `https://<MagicDNS name>:8443/api/inbox/device/<route>`,
 * the door "Reach from my tailnet" publishes with `tailscale serve`. The
 * certificate is Tailscale's real one, so the default TLS check holds.
 *
 * A MagicDNS name (`<machine>.<tailnet>.ts.net`) over https is taken from
 * anyone: never another host or a bare IP, so a pasted code, an `--address`,
 * or a linked machine's `link-back` can never make this Inbox send a pairing
 * secret or a token off the tailnet.
 *
 * Plain `http://` to a loopback host (`localhost`, `127.0.0.1`, `[::1]`, any
 * port: two Inboxes on one computer, as in WSL and Windows) is taken only
 * from this same computer, which the caller says with `AddressSource`, a
 * required argument: an address that did not arrive from this computer is
 * never loopback. Inside a test sandbox (`PLANNOTATOR_TEST_SANDBOX`), where
 * two Inboxes on one computer stand in for two machines, loopback is taken
 * from anywhere, as before.
 */

import { directFetchInit } from "@plannotator/shared/loopback-proxy";
import type { InboxDoorRequest, InboxPeerTransport, InboxTransportSpec } from "./inbox-transport";

const DOOR = "/api/inbox/device/";
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
/** `<machine>.<tailnet>.ts.net`. */
const MAGIC_DNS = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.){2,}ts\.net$/i;

/**
 * Where an address came from. Loopback is taken from the first three only (outside a test sandbox).
 * - `typed_here`: the person typed it on this computer: Settings' address field in this Inbox's own window on its own
 *   port (`isWindowRequest`), or a flag to the CLI. A bare `localhost:59813` is read as `http://`.
 * - `this_computer`: a linked Inbox's `link-back` that reached this Inbox's own port from this computer, on a device
 *   paired the same way (`cameFromThisComputer`, inbox-same-computer.ts).
 * - `kept`: this Inbox's own: its `machines.json`, which holds only addresses checked when they were saved, and the
 *   way back it hands out (its own window port, its own tailnet door).
 * - `elsewhere`: anything else: a pasted code's address, a `link-back` over the tailnet, a broker's introduction, an
 *   address in a request that is not the window's own.
 */
export type AddressSource = "typed_here" | "this_computer" | "kept" | "elsewhere";

/** An address as the person or a pairing link gave it (`mini.tail1234.ts.net:8443`, or a URL), as the origin the link keeps; null when unusable. */
export function checkTailnetAddress(raw: string, source: AddressSource, env: Record<string, string | undefined> = process.env): string | null {
  const text = raw.trim();
  if (!text) return null;
  const schemed = /^[a-z]+:\/\//i.test(text);
  let url: URL;
  try {
    url = new URL(schemed ? text : `https://${text}`);
    // What the person types for an Inbox on this computer (`localhost:59813`): its window's own plain http.
    if (!schemed && source === "typed_here" && LOOPBACK.has(url.hostname)) url = new URL(`http://${text}`);
  } catch {
    return null;
  }
  if (url.username || url.password || (url.pathname !== "/" && url.pathname !== "") || url.search || url.hash) return null;
  if (url.protocol === "https:" && MAGIC_DNS.test(url.hostname)) return url.origin;
  if (url.protocol === "http:" && LOOPBACK.has(url.hostname) && (source !== "elsewhere" || env.PLANNOTATOR_TEST_SANDBOX)) return url.origin;
  return null;
}

/** A link's kept origin names this computer (an Inbox on its loopback): it needs no tailnet door on either side. */
export function isSameComputerAddress(origin: string): boolean {
  try {
    const url = new URL(origin);
    return url.protocol === "http:" && LOOPBACK.has(url.hostname);
  } catch {
    return false;
  }
}

/** What the transport asks the far door for: its JSON answers compressed (inbox-encoding.ts); fetch decodes them. */
export const DOOR_ACCEPT_ENCODING = "br, gzip";

/**
 * A far answer fetch has decoded keeps the headers of the compressed bytes (`Content-Encoding`, and a `Content-Length`
 * of the compressed size). The forward (`passAnswer`, inbox-machines.ts) keeps `Content-Length`, so they would describe
 * a body they are not: they go. An answer that was not encoded is returned as it is.
 */
export function decodedAnswer(response: Response): Response {
  if (!response.headers.has("content-encoding")) return response;
  const headers = new Headers(response.headers);
  headers.delete("content-encoding");
  headers.delete("content-length");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export function tailnetTransport(spec: Extract<InboxTransportSpec, { kind: "tailnet" }>): InboxPeerTransport {
  return httpDoorTransport(spec, isSameComputerAddress(spec.url));
}

export function httpDoorTransport(spec: InboxTransportSpec, directOnly: boolean, available?: (origin: string) => boolean): InboxPeerTransport {
  const origin = spec.url;
  const url = (route: string, search: string) => {
    if (available && !available(origin)) throw new Error("That address is not on this Inbox's enabled LAN.");
    return `${origin}${DOOR}${route}${search}`;
  };
  // Local and LAN requests never send credentials through a proxy the shell exports.
  const direct = directOnly ? directFetchInit : <T extends object>(init: T) => init;
  return {
    spec,
    request: async (route: string, search: string, init: InboxDoorRequest) =>
      decodedAnswer(
        await fetch(url(route, search), direct({ method: init.method, headers: { "Accept-Encoding": DOOR_ACCEPT_ENCODING, ...init.headers }, body: init.body ?? undefined, signal: init.signal, redirect: "error" as const })),
      ),
    events: async (headers: Record<string, string>, search: string, signal: AbortSignal) =>
      fetch(url("events", search), direct({ method: "GET", headers: { Accept: "text/event-stream", ...headers }, signal, redirect: "error" as const })),
    describe: () => new URL(origin).host,
  };
}
