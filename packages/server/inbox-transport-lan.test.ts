import { expect, test } from "bun:test";
import { inboxId } from "@plannotator/core/inbox-types";
import { sha256Hex } from "@plannotator/shared/inbox/devices";
import { lanProof, lanTransport, LAN_PROOF_HEADER } from "./inbox-transport-lan";

const token = "test-only-transport-token";
const post = {
  method: "POST" as const,
  headers: { Authorization: `Bearer ${token}` },
  body: "A test message body",
};

for (const scenario of ["different Inbox", "replayed proof", "closed socket"] as const) {
  test(`a ${scenario} gets no LAN token or message body`, async () => {
    const received: Array<{ path: string; token: string | null; body: string }> = [];
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
      const url = new URL(req.url);
      received.push({ path: url.pathname, token: req.headers.get("authorization"), body: await req.text() });
      const nonce = scenario === "replayed proof" ? "0".repeat(64) : url.searchParams.get("nonce")!;
      const hash = sha256Hex(scenario === "different Inbox" ? "another token" : token);
      const headers = { [LAN_PROOF_HEADER]: lanProof(hash, nonce), ...(scenario === "closed socket" ? { Connection: "close" } : {}) };
      return new Response(null, { status: 204, headers });
    } });
    try {
      const transport = lanTransport({ kind: "lan", url: server.url.origin, peerDevice: inboxId("dev") }, () => "127.0.0.1");
      await expect(transport.request("messages", "", { ...post, signal: AbortSignal.timeout(3000) })).rejects.toThrow(
        scenario === "closed socket" ? "verified LAN connection closed" : "could not be verified",
      );
      expect(received).toEqual([{ path: "/api/inbox/device/lan-proof", token: null, body: "" }]);
    } finally {
      server.stop(true);
    }
  });
}

// Linux and Windows route the other loopback addresses without adding an interface alias.
test.skipIf(process.platform === "darwin")("LAN requests and events use the selected source address and the socket that proved the peer", async () => {
  const sockets: { address?: string; port?: number; bearer: string | null }[] = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req, listener) {
    const url = new URL(req.url);
    const peer = listener.requestIP(req);
    sockets.push({ address: peer?.address, port: peer?.port, bearer: req.headers.get("authorization") });
    if (url.pathname.endsWith("/lan-proof")) {
      return new Response(null, { status: 204, headers: { [LAN_PROOF_HEADER]: lanProof(sha256Hex(token), url.searchParams.get("nonce")!) } });
    }
    if (url.pathname.endsWith("/events")) return new Response("event: hello\n\n");
    return new Response(req.body);
  } });
  try {
    const transport = lanTransport({ kind: "lan", url: server.url.origin, peerDevice: inboxId("dev") }, () => "127.0.0.2");
    const response = await transport.request("messages", "", { ...post, signal: AbortSignal.timeout(3000) });
    expect(await response.text()).toBe(post.body);
    const stream = await transport.events(post.headers, "", AbortSignal.timeout(3000));
    expect(await stream.text()).toBe("event: hello\n\n");
    expect(sockets.map((s) => s.address)).toEqual(Array(4).fill("127.0.0.2"));
    expect(sockets.map((s) => s.bearer)).toEqual([null, post.headers.Authorization, null, post.headers.Authorization]);
    expect(sockets[0]?.port).toBe(sockets[1]?.port);
    expect(sockets[2]?.port).toBe(sockets[3]?.port);
  } finally {
    server.stop(true);
  }
});
