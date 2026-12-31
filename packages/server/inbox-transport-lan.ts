import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { Agent, request, type IncomingMessage } from "node:http";
import type { Socket } from "node:net";
import { Readable } from "node:stream";
import { sha256Hex } from "@plannotator/shared/inbox/devices";
import type { InboxDoorRequest, InboxPeerTransport, InboxTransportSpec } from "./inbox-transport";

export const LAN_PROOF_HEADER = "x-plannotator-lan-proof";
export const LAN_PROOF_NONCE = /^[a-f0-9]{64}$/;

/** The door already keeps the hash of each high-entropy machine token, even after revocation. */
export function lanProof(tokenHash: string, nonce: string): string {
  return createHmac("sha256", Buffer.from(tokenHash, "hex")).update(`plannotator/inbox/lan-proof/v1:${nonce}`).digest("hex");
}

/** HTTP without proxying or redirects. Never release credentials or a body until the socket is known. */
function send(
  url: URL, init: InboxDoorRequest, agent: Agent, localAddress: string, expected?: Socket,
): Promise<{ reply: IncomingMessage; socket: Socket }> {
  return new Promise((resolve, reject) => {
    let socket: Socket;
    const req = request(url, { method: init.method, localAddress, agent, signal: init.signal }, (reply) => resolve({ reply, socket }));
    req.once("error", reject);
    req.once("socket", (assigned: Socket) => {
      socket = assigned;
      if (expected && expected !== assigned) {
        req.destroy(new Error("The verified LAN connection closed before the request."));
        return;
      }
      const ready = () => {
        if (req.destroyed) return;
        // Also fail closed on a runtime that silently ignores localAddress.
        if (assigned.localAddress !== localAddress) {
          req.destroy(new Error("The connection did not use this Inbox's configured LAN address."));
          return;
        }
        const body = init.body == null ? null : new Response(init.body);
        const headers = new Headers(body?.headers);
        for (const [name, value] of Object.entries(init.headers)) headers.set(name, value);
        headers.set("Accept-Encoding", "identity");
        headers.forEach((value, name) => req.setHeader(name, value));
        if (body?.body) {
          // Bun and node:stream/web declare different types for the same Web stream at runtime.
          const stream = Readable.fromWeb(body.body as unknown as Parameters<typeof Readable.fromWeb>[0]);
          stream.once("error", (error) => req.destroy(error));
          req.once("close", () => stream.destroy());
          stream.pipe(req);
        } else req.end();
      };
      if (assigned.connecting) assigned.once("connect", ready);
      else ready();
    });
  });
}

export function lanTransport(spec: Extract<InboxTransportSpec, { kind: "lan" }>, sourceFor: (origin: string) => string | null): InboxPeerTransport {
  const call = async (route: string, search: string, init: InboxDoorRequest): Promise<Response> => {
    const localAddress = sourceFor(spec.url);
    if (!localAddress) throw new Error("That address is not on this Inbox's enabled LAN.");
    const door = (path: string, query: string) => new URL(`${spec.url}/api/inbox/device/${path}${query}`);
    // This one-connection agent belongs only to the request and its proof, not to other work on the link.
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    try {
      let verified: Socket | undefined;
      if (route !== "pair") {
        const token = new Headers(init.headers).get("authorization")?.replace(/^Bearer /i, "");
        if (!spec.peerDevice || !token) throw new Error("Pair this Inbox again to verify its LAN connection.");
        const nonce = randomBytes(32).toString("hex");
        const query = new URLSearchParams({ device: spec.peerDevice, nonce });
        const { reply, socket } = await send(door("lan-proof", `?${query}`), { method: "GET", headers: {}, signal: init.signal }, agent, localAddress);
        const proof = reply.headers[LAN_PROOF_HEADER];
        if (reply.statusCode !== 204 || typeof proof !== "string" || !LAN_PROOF_NONCE.test(proof) ||
            !timingSafeEqual(Buffer.from(proof, "hex"), Buffer.from(lanProof(sha256Hex(token), nonce), "hex"))) {
          throw new Error("The previously paired Inbox could not be verified at this LAN address.");
        }
        await new Promise<void>((resolve, reject) => {
          reply.once("end", resolve).once("error", reject);
          reply.resume();
        });
        verified = socket;
      }
      const { reply } = await send(door(route, search), init, agent, localAddress, verified);
      reply.once("close", () => agent.destroy());
      const status = reply.statusCode ?? 502;
      const headers = new Headers();
      for (const [name, value] of Object.entries(reply.headers)) {
        if (typeof value === "string") headers.set(name, value);
        else for (const item of value ?? []) headers.append(name, item);
      }
      if (status === 204 || status === 205 || status === 304) {
        reply.resume();
        return new Response(null, { status, headers });
      }
      return new Response(Readable.toWeb(reply) as unknown as ReadableStream<Uint8Array>, { status, headers });
    } catch (error) {
      agent.destroy();
      throw error;
    }
  };
  return {
    spec,
    request: call,
    events: (headers, search, signal) => call("events", search, { method: "GET", headers: { Accept: "text/event-stream", ...headers }, signal }),
    describe: () => new URL(spec.url).host,
  };
}
