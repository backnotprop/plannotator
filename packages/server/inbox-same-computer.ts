/**
 * Two Inboxes on one computer (WSL and Windows, say) link over loopback (docs/agent-guides/inbox-machines.md). The
 * guard: an address or a `link-back` that did not arrive from this same computer is never loopback
 * (inbox-transport-tailnet.ts `AddressSource`). This says whether a door request did: it reached the Inbox's own
 * window port (the caller checks the door's `via` is `local`, never the tailnet's door listener or the Wi-Fi's), its
 * Host is a literal loopback name (localhost, 127.x.x.x, [::1]) with that port, never a name PLANNOTATOR_ALLOWED_HOSTS
 * adds, and it carries none of the headers in CARRIED nor Cloudflare's edge headers. The window's port already refuses
 * Tailscale's marks and a non-loopback `X-Forwarded-For` (inbox.ts); this refuses any of these headers at all.
 *
 * What it cannot tell, as for `/mcp` and the agent door: a tunnel or proxy the person set up into this port from
 * another computer that adds none of these headers (`ssh -L`, a bare TCP forward, a reverse proxy configured to add
 * no forwarding header) reads as this computer.
 */

import { isLoopbackHostHeader } from "@plannotator/shared/loopback-host";
import { hasCfEdgeHeaders } from "@plannotator/shared/inbox/cf-access";
import { TAILSCALE_FUNNEL_HEADER, TAILSCALE_LOGIN_HEADER } from "@plannotator/shared/inbox/tailnet";

/** Headers a proxy or `tailscale serve` adds; any one of them means the request was carried here. */
const CARRIED = [
  "forwarded",
  "via",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-port",
  "x-forwarded-proto",
  "x-forwarded-server",
  "x-real-ip",
  "tailscale-headers-info",
  TAILSCALE_LOGIN_HEADER,
  TAILSCALE_FUNNEL_HEADER,
] as const;

/** Whether a request that reached the window's own port (`port`) came from this computer, by the rules above. */
export function cameFromThisComputer(req: Request, port: number): boolean {
  if (!isLoopbackHostHeader(req.headers.get("host"), port)) return false;
  if (CARRIED.some((name) => req.headers.has(name))) return false;
  return !hasCfEdgeHeaders(req.headers);
}
