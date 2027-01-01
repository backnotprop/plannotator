/**
 * Plannotator Inbox: how one Inbox reaches another machine's Inbox
 * (docs/agent-guides/inbox-machines.md). The seam is two calls: one request
 * to the other Inbox's device door, and its event stream. Everything a link
 * does goes through these two; nothing outside a transport's own file knows
 * how the bytes travel.
 *
 * `tailnet` reaches the Tailscale door over HTTPS or a local Inbox over
 * loopback. `lan` reaches an explicitly configured LAN machine door over
 * HTTP. The link, the outbox and the routes work the same on both.
 */

import { isInboxId } from "@plannotator/core/inbox-types";
import { tailnetTransport, checkTailnetAddress, type AddressSource } from "./inbox-transport-tailnet";
import { lanTransport } from "./inbox-transport-lan";
import { machineLanOrigin } from "./inbox-machine-lan";

/** How a link reaches its machine, as `machines.json` keeps it. */
export type InboxTransportSpec = { kind: "tailnet"; url: string } | { kind: "lan"; url: string; peerDevice?: string };

export interface InboxDoorRequest {
  method: "GET" | "POST";
  /** Sent as they are: the link adds `Authorization`, the caller what it forwards. */
  headers: Record<string, string>;
  body?: BodyInit | null;
  signal?: AbortSignal;
}

export interface InboxPeerTransport {
  readonly spec: InboxTransportSpec;
  /** One request to the door: `route` is the door route (`threads`, `messages/msg_…/reply`), `search` its query (`?a=b` or ""). */
  request(route: string, search: string, init: InboxDoorRequest): Promise<Response>;
  /** The door's event stream (`events`), held open until `signal` aborts. */
  events(headers: Record<string, string>, search: string, signal: AbortSignal): Promise<Response>;
  /** Where it reaches, for the person (`mini.tail1234.ts.net:8443`). */
  describe(): string;
}

export function openTransport(spec: InboxTransportSpec, sourceForLan: (origin: string) => string | null = () => null): InboxPeerTransport {
  switch (spec.kind) {
    case "lan":
      return lanTransport(spec, sourceForLan);
    case "tailnet":
      return tailnetTransport(spec);
  }
}

/**
 * A spec checked before a link is opened; null when it is not one. `source` as `checkTailnetAddress` takes it: this
 * Inbox's own `machines.json` is `kept`, so a link made on this computer to an Inbox on its loopback lasts a restart.
 */
export function parseTransportSpec(value: unknown, source: AddressSource): InboxTransportSpec | null {
  if (!value || typeof value !== "object") return null;
  const spec = value as Record<string, unknown>;
  if (typeof spec.url !== "string") return null;
  if (spec.kind === "lan" && source === "kept") {
    const url = machineLanOrigin(spec.url);
    // A saved link must identify the device on the other Inbox's door so it can prove it knows this token.
    return url && isInboxId("dev", spec.peerDevice) ? { kind: "lan", url, peerDevice: spec.peerDevice } : null;
  }
  if (spec.kind === "tailnet") {
    const url = checkTailnetAddress(spec.url, source);
    return url ? { kind: "tailnet", url } : null;
  }
  return null;
}
