/**
 * The switch `cloud-agents` (the person's boat and Conductor accounts), on by default, against real Inboxes. What this
 * catches: a request to boat or Conductor before anything is linked; one with the switch off, whoever asks and whatever was linked before; a route,
 * a setting or an agent's words that give away it exists; and either side of two linked computers answering for it.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scriptedTailscale } from "../../tests/helpers/scripted-tailscale";
import { waitFor } from "../../tests/helpers/inbox-world";
import { startInboxServer, type InboxServer } from "./inbox";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const cleanup: (() => void)[] = [];
const saved = process.env.PLANNOTATOR_EXPERIMENTAL;
afterEach(() => {
  for (const undo of cleanup.splice(0).reverse()) undo();
  if (saved === undefined) delete process.env.PLANNOTATOR_EXPERIMENTAL;
  else process.env.PLANNOTATOR_EXPERIMENTAL = saved;
});

/** Every request an Inbox would make to boat or Conductor. */
const left: string[] = [];
const reach = async (url: string) => {
  left.push(url);
  return Response.json(url.includes("conductor") ? { user: { id: "u", name: "Dana" }, organization: { name: "Acme" }, name: "Dana" } : { ok: true, login: "dana", user: { login: "dana" }, sandboxes: [], groups: [], hasMore: false, canStart: true });
};

async function inbox(dataDir?: string, cloudAgents?: boolean): Promise<{ server: InboxServer; base: string; dataDir: string }> {
  const dir = dataDir ?? realpathSync(mkdtempSync(join(tmpdir(), "cloud-switch-")));
  if (!dataDir) cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const server = await startInboxServer({ dataDir: dir, binaryPath: null, phones: false, tailscale: scriptedTailscale(), coordinator: true, cloudAccountsFetch: reach, ...(cloudAgents === undefined ? {} : { cloudAgents }) });
  cleanup.push(() => server.stop());
  return { server, base: `http://127.0.0.1:${server.port}`, dataDir: dir };
}
const post = (url: string, body: object) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const said = async (res: Response) => ({ status: res.status, text: await res.text() });

async function linkBoth(base: string) {
  const { serverSession } = (await (await fetch(`${base}/api/inbox/settings`)).json()) as { serverSession: string };
  for (const provider of ["boat", "conductor"]) {
    const res = await post(`${base}/api/inbox/cloud-accounts/${provider}`, { key: `${provider}_made_up_key_0000`, serverSession });
    expect([provider, res.status]).toEqual([provider, 200]);
  }
}

async function usageOf({ server, base }: { server: InboxServer; base: string }): Promise<string> {
  const project = server.store.ensureProject({ name: "ledger", root: join(tmpdir(), "ledger") });
  const chat = server.store.startPersonThread({
    project_id: project.id, body: "Keep it moving.", to: { host: "claude-code", session: "launch:lch_switch" }, idempotency_key: "switch-1",
    launch: { id: "lch_switch", agent: "claude-code", session_ref: null, folder: join(tmpdir(), "ledger"), scratch: false, started_at: new Date().toISOString() },
  }).message;
  const made = await fetch(`${base}/api/inbox/coordinators`, { method: "POST", headers: { Origin: base, "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json" }, body: JSON.stringify({ thread_id: chat.thread_id, serverSession: server.serverSession }) });
  expect(made.status).toBe(200);
  const res = await post(`${base}/api/inbox/coordinator`, { verb: "usage", by: { host: "claude-code", session: server.store.threadOwner(chat.thread_id)!.session } });
  expect(res.status).toBe(200);
  return ((await res.json()) as { text: string }).text;
}

test("on, as everyone has it, with nothing linked: both can be linked, and nothing leaves before that; Move to boat stays hidden", async () => {
  delete process.env.PLANNOTATOR_EXPERIMENTAL;
  left.length = 0;
  const a = await inbox();
  expect(await (await fetch(`${a.base}/api/inbox/settings`)).text()).toContain('"cloud_agents":{"on":true');
  const { accounts } = (await (await fetch(`${a.base}/api/inbox/cloud-accounts`)).json()) as { accounts: { provider: string; linked: boolean }[] };
  expect(accounts.map((one) => [one.provider, one.linked])).toEqual([["boat", false], ["conductor", false]]);
  expect(await (await fetch(`${a.base}/api/inbox/sessions`)).text()).not.toContain("boat");
  expect(await usageOf(a)).not.toMatch(/boat|Conductor/);
  const unknown = await said(await post(`${a.base}/api/inbox/no-such-route`, {}));
  expect(await said(await post(`${a.base}/api/inbox/cloud-moves/ses_1/move`, { thread_id: "msg_1" }))).toEqual(unknown);
  await Bun.sleep(1_500);
  expect(left).toEqual([]);
}, 30_000);

test("off: nothing leaves for boat or Conductor, though both were linked, and nothing says they exist", async () => {
  process.env.PLANNOTATOR_EXPERIMENTAL = "-cloud-agents";
  const on = await inbox(undefined, true);
  await linkBoth(on.base);
  expect(left.some((url) => url.includes("boat.dev"))).toBe(true);
  expect(left.some((url) => url.includes("conductor"))).toBe(true);
  on.server.stop();

  left.length = 0;
  const off = await inbox(on.dataDir);
  const { base } = off;
  const unknownGet = await said(await fetch(`${base}/api/inbox/no-such-route`));
  const unknownPost = await said(await post(`${base}/api/inbox/no-such-route`, {}));
  for (const path of ["cloud-accounts", "cloud-accounts/linked", "cloud-accounts/boat"]) expect([path, await said(await fetch(`${base}/api/inbox/${path}`))]).toEqual([path, unknownGet]);
  for (const path of ["cloud-accounts/boat", "cloud-accounts/conductor", "cloud-moves/ses_1/move", "cloud-moves/ses_1/move-cancel", "cloud-moves/ses_1/bring-back"]) {
    expect([path, await said(await post(`${base}/api/inbox/${path}`, { key: "boat_made_up_key_0001" }))]).toEqual([path, unknownPost]);
  }
  expect(await (await fetch(`${base}/api/inbox/settings`)).text()).not.toMatch(/cloud_agents|boat|conductor\.build/);
  // New message offers no such place, and a start there is refused with nothing written.
  const sessions = await fetch(`${base}/api/inbox/sessions`);
  expect(sessions.status).toBe(200);
  expect(await sessions.text()).not.toContain("boat");
  expect(await usageOf(off)).not.toMatch(/boat|Conductor/);
  // A list read and the Inbox's own first seconds: no background read of either.
  await fetch(`${base}/api/inbox/threads?machines=1`);
  await Bun.sleep(1_500);
  expect(left).toEqual([]);
}, 30_000);

test("on: linked accounts are there for the person and for their coordinator", async () => {
  delete process.env.PLANNOTATOR_EXPERIMENTAL;
  const a = await inbox();
  await linkBoth(a.base);
  const { linked } = (await (await fetch(`${a.base}/api/inbox/cloud-accounts/linked`)).json()) as { linked: { provider: string }[] };
  expect(linked.map((l) => l.provider)).toEqual(["boat", "conductor"]);
  expect(await (await fetch(`${a.base}/api/inbox/settings`)).text()).toContain('"cloud_agents":{"on":true');
  expect(await usageOf(a)).toContain("boat (dana)");
}, 30_000);

test("two linked computers, one with it on: neither asks for the other's accounts across, and nothing leaves for the one with it off", async () => {
  delete process.env.PLANNOTATOR_EXPERIMENTAL;
  const a = await inbox(undefined, true);
  const b = await inbox(undefined, false);
  await linkBoth(a.base);
  const offer = (await (await post(`${b.base}/api/inbox/machines/offer`, {})).json()) as { link: string };
  expect((await post(`${a.base}/api/inbox/machines/link`, { link: offer.link, address: b.base, back: a.base })).status).toBe(201);
  const idOf = async (base: string) => ((await (await fetch(`${base}/api/inbox/threads?machines=1`)).json()) as { self: string }).self;
  const [idA, idB] = [await idOf(a.base), await idOf(b.base)];
  await waitFor("linked both ways", async () => (await fetch(`${b.base}/api/inbox/m/${idA}/threads`)).ok && (await fetch(`${a.base}/api/inbox/m/${idB}/threads`)).ok);
  left.length = 0;
  // The one with it off says it has no such thing, also to the one with it on.
  expect((await fetch(`${a.base}/api/inbox/m/${idB}/cloud-accounts/linked`)).status).toBe(404);
  // What the one with it on has linked is a name from its own file: no request either way.
  const across = await fetch(`${b.base}/api/inbox/m/${idA}/cloud-accounts/linked`);
  expect([200, 404]).toContain(across.status);
  expect(left).toEqual([]);
}, 30_000);
