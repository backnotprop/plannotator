/**
 * The hidden switch `views` (a person's clicks in an agent's html block reach its thread and its agent), against real
 * Inboxes. What this catches: the action route, the page's guard or a setting that gives the switch away while it is
 * off, as everyone has it; and a click on a linked computer's thread that lands here, lands twice, or wakes its agent
 * per click or before the burst is quiet.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ARTIFACT_ACTION_MESSAGE } from "@plannotator/core/artifact-action";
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

async function inbox(views?: boolean): Promise<{ server: InboxServer; base: string }> {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "views-switch-")));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const server = await startInboxServer({ dataDir: dir, binaryPath: null, phones: false, tailscale: scriptedTailscale(), ...(views === undefined ? {} : { views }) });
  cleanup.push(() => server.stop());
  return { server, base: `http://127.0.0.1:${server.port}` };
}

/** A press as the window sends it: its own Origin and this run's page session. */
const windowPost = (base: string, server: InboxServer, path: string, body: object) =>
  fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: base, "Sec-Fetch-Site": "same-origin" }, body: JSON.stringify({ serverSession: server.serverSession, ...body }) });
const post = (url: string, body: object) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const said = async (res: Response) => ({ status: res.status, text: await res.text() });
const AGENT = "ses_views_agent";

function agentPage(server: InboxServer) {
  const project = server.store.ensureProject({ name: "fern-api", root: join(tmpdir(), "fern-api") });
  return server.store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: AGENT, name: null }, body: "Pick a channel.\n\n```html\n<button data-pn-action=\"ship\">Ship</button>\n```", thread: "Release" }).message;
}
const click = (n: number, extra: object = {}) => ({ idempotency_key: `act_${String(n).padStart(32, "0")}`, v: 1, id: `act_${String(n).padStart(32, "0")}`, action: "ship", label: "Ship", gesture: "click", block: 1, ...extra });

test("off, as everyone has it: no action route, no guard in the page, nothing in settings, nothing written", async () => {
  delete process.env.PLANNOTATOR_EXPERIMENTAL;
  const { server, base } = await inbox();
  const message = agentPage(server);
  const unknown = await said(await windowPost(base, server, "/api/inbox/no-such-route", {}));
  expect(await said(await windowPost(base, server, `/api/inbox/messages/${message.id}/action`, click(1)))).toEqual(unknown);
  expect(server.store.thread(message.thread_id)!.messages).toHaveLength(1);
  expect(await (await fetch(`${base}/api/inbox/settings`)).text()).not.toContain('"views"');
  // A window that asks for a keyed page anyway gets the plain page: no guard, no port, no `plannotator.send`.
  const made = (await (await windowPost(base, server, "/api/inbox/embeds", { html: '<button data-pn-action="ship">Ship</button>' })).json()) as { url: string };
  const page = await (await fetch(`${base}${made.url}?__pnk=${"a".repeat(32)}`)).text();
  expect(page).toContain("data-pn-action");
  expect(page).not.toContain(ARTIFACT_ACTION_MESSAGE);
}, 30_000);

test("on: the keyed page carries the guard, and settings say so", async () => {
  const { server, base } = await inbox(true);
  expect(await (await fetch(`${base}/api/inbox/settings`)).text()).toContain('"views":{"on":true');
  const made = (await (await windowPost(base, server, "/api/inbox/embeds", { html: '<button data-pn-action="ship">Ship</button>' })).json()) as { url: string };
  expect(await (await fetch(`${base}${made.url}?__pnk=${"a".repeat(32)}`)).text()).toContain(ARTIFACT_ACTION_MESSAGE);
  expect(await (await fetch(`${base}${made.url}`)).text()).not.toContain(ARTIFACT_ACTION_MESSAGE);
}, 30_000);

test("two linked computers: clicks in Studio on Laptop's thread land on Laptop, once, and wake its agent once", async () => {
  delete process.env.PLANNOTATOR_EXPERIMENTAL;
  const studio = await inbox(true);
  const laptop = await inbox(true);
  const offer = (await (await post(`${laptop.base}/api/inbox/machines/offer`, {})).json()) as { link: string };
  expect((await post(`${studio.base}/api/inbox/machines/link`, { link: offer.link, address: laptop.base, back: studio.base })).status).toBe(201);
  const idOf = async (base: string) => ((await (await fetch(`${base}/api/inbox/threads?machines=1`)).json()) as { self: string }).self;
  const laptopId = await idOf(laptop.base);
  await waitFor("linked", async () => (await fetch(`${studio.base}/api/inbox/m/${laptopId}/threads`)).ok);

  const message = agentPage(laptop.server);
  const path = `/api/inbox/m/${laptopId}/messages/${message.id}/action`;
  const first = await windowPost(studio.base, studio.server, path, click(1));
  expect(first.status).toBe(200);
  expect((await windowPost(studio.base, studio.server, path, click(2, { label: "Ship to beta", value: { channel: "beta" } }))).status).toBe(200);
  // The same click again (a retry) changes nothing.
  expect((await windowPost(studio.base, studio.server, path, click(1))).status).toBe(200);

  const rows = laptop.server.store.thread(message.thread_id)!.messages.filter((m) => m.page_actions);
  expect(rows).toHaveLength(1);
  expect(rows[0]!.page_actions!.actions.map((a) => a.id)).toEqual([click(1).id, click(2).id]);
  expect(rows[0]!.author.kind).toBe("person");
  // Nothing of it on Studio's own store.
  expect(studio.server.store.thread(message.thread_id)).toBeNull();
  // Still in its burst: the agent has nothing yet; once quiet, one row with both clicks.
  expect(laptop.server.store.pendingReplies(AGENT)).toHaveLength(0);
  const pending = await waitFor("the burst settles", () => {
    const p = laptop.server.store.pendingReplies(AGENT);
    return p.length > 0 ? p : null;
  });
  expect(pending).toHaveLength(1);
  expect(pending[0]!.body).toContain('"ship" "Ship to beta" {"channel":"beta"}');

  // With the switch off on the computer that owns the thread, the click is refused there, never kept or held.
  const off = await inbox(false);
  const offer2 = (await (await post(`${off.base}/api/inbox/machines/offer`, {})).json()) as { link: string };
  expect((await post(`${studio.base}/api/inbox/machines/link`, { link: offer2.link, address: off.base, back: studio.base })).status).toBe(201);
  const offId = await idOf(off.base);
  await waitFor("linked to the third", async () => (await fetch(`${studio.base}/api/inbox/m/${offId}/threads`)).ok);
  const offMessage = agentPage(off.server);
  const refused = await windowPost(studio.base, studio.server, `/api/inbox/m/${offId}/messages/${offMessage.id}/action`, click(3));
  expect(refused.status).toBe(404);
  expect(off.server.store.thread(offMessage.thread_id)!.messages).toHaveLength(1);
}, 45_000);
