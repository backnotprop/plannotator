import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { directFetchInit } from "@plannotator/shared/loopback-proxy";
import { waitFor } from "../../tests/helpers/inbox-world";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
import { startInboxServer, type InboxServer } from "./inbox";
import { InboxLinks, buildLinkOffer } from "./inbox-links";
import { machineLanContains, machineLanOrigin } from "./inbox-machine-lan";

realProcessTimeout();

test("LAN addresses cannot dial public IPs, localhost, names, or another private subnet", () => {
  for (const url of ["http://127.0.0.1:4100", "http://192.0.2.1:4100", "http://100.64.0.1:4100", "http://inbox.local:4100", "http://192.168.5.2:4100/mcp", "http://192.168.5.2:4100#x", "http://0252.0.0.1:4100"]) {
    expect(machineLanOrigin(url)).toBeNull();
  }
  const interfaces = { lan: [{ address: "192.168.5.1", netmask: "255.255.255.0", family: "IPv4" as const, cidr: "192.168.5.1/24", mac: "", internal: false }] };
  expect(machineLanContains("192.168.5.1", "192.168.5.2", interfaces)).toBe(true);
  expect(machineLanContains("192.168.5.1", "192.168.6.2", interfaces)).toBe(false);
  expect(machineLanContains("192.168.6.1", "192.168.6.2", interfaces)).toBe(false);
});

// Two real Inbox listeners on a private IPv4 interface, never the running user Inbox. Hosts with no private
// interface can run the subnet test above, but cannot exercise a production LAN bind.
const privateHost = Object.values(networkInterfaces()).flat().find((entry) => entry && !entry.internal && machineLanOrigin(`http://${entry.address}`))?.address;
const base = (inbox: InboxServer) => `http://127.0.0.1:${inbox.port}`;
const json = async (res: Response) => await res.json() as Record<string, any>;
const fetchLocal = (url: string, init = {}) => fetch(url, directFetchInit(init));
const post = (url: string, body: unknown, headers: Record<string, string> = {}) => fetchLocal(url, {
  method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
});
const control = (inbox: InboxServer, route: string, body: unknown) => post(`${base(inbox)}/api/inbox/control/machines/${route}`, body, { Authorization: `Bearer ${inbox.registry.token}` });
const windowPost = (inbox: InboxServer, route: string, body: Record<string, unknown>) => post(`${base(inbox)}/api/inbox/${route}`, { serverSession: inbox.registry.serverSession, ...body }, { Origin: base(inbox) });

async function send(inbox: InboxServer, project_path: string, body: string) {
  const client = new Client({ name: "inbox-lan-test", version: "1.0.0" });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base(inbox)}/mcp`)));
    const sent = await client.callTool({ name: "send_message", arguments: { project_path, body } });
    return sent.structuredContent as { thread_id: string; message_id: string };
  } finally {
    await client.close();
  }
}

test("a LAN listener that is not up still permits a local offer without publishing Tailscale", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-lan-fallback-"));
  const calls: string[][] = [];
  const inbox = await startInboxServer({ dataDir, phones: false, binaryPath: null, machineLan: "http://127.0.0.1:4310",
    tailscale: (args) => { calls.push(args); return { status: 1, stdout: "", stderr: "not installed" }; },
  });
  try {
    for (const response of [await control(inbox, "offer", {}), await windowPost(inbox, "machines/offer", { tailscale: true })]) {
      expect(response.status).toBe(201);
      const offer = await json(response);
      expect(offer.code).toMatch(/^\d{6}$/);
      expect(offer.lan).toBeUndefined();
      expect(offer.lan_error).toBeTruthy();
    }
    expect(calls).toEqual([]);
  } finally {
    inbox.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test.skipIf(!privateHost)("two Inboxes exchange threads and replies, reconnect and finish an offline unlink over the LAN", async () => {
  const reserve = () => Bun.serve({ hostname: privateHost, port: 0, fetch: () => new Response() });
  const p = reserve(), q = reserve();
  const lanA = `http://${privateHost}:${p.port}`;
  const lanB = `http://${privateHost}:${q.port}`;
  p.stop(true);
  q.stop(true);
  const dataA = mkdtempSync(join(tmpdir(), "plannotator-machine-lan-a-"));
  const dataB = mkdtempSync(join(tmpdir(), "plannotator-machine-lan-b-"));
  const tailscaleCalls: unknown[] = [];
  const start = (dataDir: string, machineLan: string, phones = false) => startInboxServer({
    dataDir, machineLan, phones, binaryPath: null,
    tailscale: (args) => { tailscaleCalls.push(args); return { status: 1, stdout: "", stderr: "not installed" }; },
  });
  let a: InboxServer | undefined, b: InboxServer | undefined;
  try {
    a = await start(dataA, lanA);
    b = await start(dataB, lanB, true);
    const offerResponse = await windowPost(b, "machines/offer", { tailscale: true });
    expect(offerResponse.status).toBe(201);
    const offer = await json(offerResponse);
    expect(offer.lan).toBe(lanB);
    expect(new URL(offer.link).searchParams.has("tailnet")).toBe(false);
    expect((await post(`${lanB}/api/inbox/device/pair`, { name: "Phone", platform: "ios", code: offer.code })).status).toBe(404);
    const tamperedCode = new URL(offer.link);
    tamperedCode.searchParams.set("tailnet", lanB);
    expect((await control(a, "link", { link: tamperedCode.href })).status).toBe(422);
    expect((await windowPost(a, "machines/link", { address: lanB, code: offer.code })).status).toBe(201);
    const linksA = InboxLinks.open(dataA).list();
    const linksB = InboxLinks.open(dataB).list();
    expect(linksA).toHaveLength(1);
    expect(linksB).toHaveLength(1);
    expect(linksA[0]?.device_id).not.toBeNull();
    expect(linksB[0]?.device_id).not.toBeNull();
    const auth = { Authorization: `Bearer ${linksA[0]!.token}` };
    for (const path of ["/", "/api/inbox/machines", "/api/inbox/control/machines", "/mcp"]) {
      expect((await fetchLocal(lanB + path, { headers: auth })).status).toBe(404);
    }
    expect((await fetchLocal(`${lanB}/api/inbox/device/health`)).status).toBe(404);
    expect((await fetchLocal(`${lanB}/api/inbox/device/health`, { headers: { ...auth, Origin: lanB } })).status).toBe(403);
    // A recognized machine cannot nominate a different host as the reverse address, even via a forwarding header.
    const fakePeer = privateHost === "192.168.1.2" ? "192.168.1.3" : "192.168.1.2";
    const back = buildLinkOffer({ id: linksB[0]!.id, name: "A", tailnet: `http://${fakePeer}:4310`, secret: "unused", code: null });
    const refused = await post(`${lanB}/api/inbox/device/link-back`, { link: back }, { ...auth, "X-Forwarded-For": fakePeer });
    expect(refused.status).toBe(422);

    const aBeforeRestart = a;
    const bBeforeRestart = b;
    const online = async (inbox: InboxServer) => (await json(await fetchLocal(`${base(inbox)}/api/inbox/machines`))).machines.some((m: { self: boolean; state: string }) => !m.self && m.state === "online");
    await waitFor("each LAN link is online", async () => await online(aBeforeRestart) && await online(bBeforeRestart));
    for (const [reader, writer, owner, dataDir] of [[a, b, linksA[0]!.id, dataB], [b, a, linksB[0]!.id, dataA]] as const) {
      const sent = await send(writer, dataDir, "A message from a linked LAN Inbox");
      const merged = async () => json(await fetchLocal(`${base(reader)}/api/inbox/threads?machines=1`));
      await waitFor("the linked message on the reader's merged list", async () => (await merged()).sections.some((s: any) => s.threads.some((row: any) => row.thread_id === sent.thread_id && row.machine === owner)));
      const opened = await json(await fetchLocal(`${base(reader)}/api/inbox/m/${owner}/threads/${sent.thread_id}`));
      const reply = await windowPost(reader, `m/${owner}/messages/${sent.message_id}/reply`, {
        idempotency_key: `reply-${sent.message_id}`, words: "Delivered over the LAN", seen_through_seq: opened.cursor,
      });
      expect(reply.status).toBe(200);
      const thread = await json(await fetchLocal(`${base(writer)}/api/inbox/threads/${sent.thread_id}`));
      expect(thread.thread.messages.some((message: { body: string }) => message.body === "Delivered over the LAN")).toBe(true);
    }
    a.stop();
    a = await start(dataA, lanA);
    const restarted = a;
    await waitFor("saved link coming online after a restart", async () => await online(restarted) && await online(bBeforeRestart));
    // B revokes while A is asleep. On restart A can still verify the door before the revoked token is refused.
    a.stop();
    const unlinked = await windowPost(b, `machines/${linksB[0]!.id}/unlink`, {});
    expect(unlinked.status).toBe(200);
    expect((await json(unlinked)).told).toBe(false);
    a = await start(dataA, lanA);
    await waitFor("the restarted Inbox hearing that the other side unlinked", () => InboxLinks.open(dataA).list().length === 0);
    expect(InboxLinks.open(dataB).list()).toHaveLength(0);
    expect(tailscaleCalls).toEqual([]);
  } finally {
    a?.stop();
    b?.stop();
    rmSync(dataA, { recursive: true, force: true });
    rmSync(dataB, { recursive: true, force: true });
  }
});
