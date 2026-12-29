/**
 * Running-app prototypes in the Plannotator Inbox (packages/server/inbox-live.ts,
 * the engine of #2258): a question's option names an app running on this
 * computer (`Prototype: http://localhost:…`), checked and probed at send and
 * shown in the question's prototype window through the loopback live proxy.
 *
 * Proved through the real doors: a running Inbox on loopback in a temp data
 * dir, the MCP SDK client for the agent, real `fetch` for the window, and a
 * scratch dev app (Bun.serve on a free loopback port). The owner's phone over
 * the tailnet (the prototype relay) is in inbox-tailscale.test.ts.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { INBOX_LIVE_SITES_MAX, type InboxAnnotationRecord, type InboxThread } from "@plannotator/core/inbox-types";
import { PLANNOTATOR_SERVER_HEADER } from "@plannotator/shared/plannotator-server-marker";
import { attachmentFeedback, liveSiteFeedback } from "../inbox/attachments";
import { INBOX_WINDOW_CSP, startInboxServer, type InboxServer } from "./inbox";
import { checkInboxLiveUrl, inboxLiveSiteId, liveFrameCsp } from "./inbox-live";
import { createInboxDevices } from "./inbox-devices";

const BRIDGE = { bridgeScript: "/* bridge */", bridgeBootstrap: "/* bootstrap */", annotationCss: "" };

const roots: string[] = [];
const servers: InboxServer[] = [];
const clients: Client[] = [];
const apps: { stop: (force?: boolean) => unknown }[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const server of servers.splice(0)) server.stop();
  for (const app of apps.splice(0)) app.stop(true);
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-live-")));
  roots.push(root);
  const project = join(root, "shop");
  mkdirSync(project, { recursive: true });
  return { root, project, dataDir: join(root, "data") };
}

/** A scratch dev app: two pages, refusing to be framed (the proxy strips that), on a free loopback port. */
function devApp(headers: Record<string, string> = {}): { url: string; port: number } {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      const page = path === "/settings" ? '<button id="cancel">Cancel plan</button>' : '<p id="price">$240</p><button id="pay">Pay</button>';
      return new Response(`<!doctype html><html><head><title>Shop</title></head><body>${page}</body></html>`, {
        headers: { "Content-Type": "text/html; charset=utf-8", "X-Frame-Options": "DENY", ...headers },
      });
    },
  });
  apps.push(server);
  return { url: `http://localhost:${server.port}/`, port: server.port as number };
}

/** A loopback port nothing listens on. */
function closedPort(): number {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("") });
  const port = server.port as number;
  server.stop(true);
  return port;
}

async function start(dataDir: string, extra: Partial<Parameters<typeof startInboxServer>[0]> = {}): Promise<InboxServer> {
  const server = await startInboxServer({ dataDir, liveBridge: BRIDGE, ...extra });
  servers.push(server);
  return server;
}

async function agent(server: InboxServer): Promise<Client> {
  const client = new Client({ name: "inbox-live-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
  clients.push(client);
  return client;
}

type ToolAnswer = { isError?: boolean; text: string; structured: Record<string, any> };
async function tool(client: Client, name: string, args: Record<string, unknown>): Promise<ToolAnswer> {
  const result = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[]; structuredContent: Record<string, any> };
  return { isError: result.isError, text: result.content.map((c) => c.text).join("\n"), structured: result.structuredContent };
}

/**
 * A question whose options' prototypes are these apps (`live_sites` here is the test's shorthand: option "Page 1"
 * names the first, and so on), or a plain message without them.
 */
function bodyFor(urls: readonly string[] | undefined): string {
  if (!urls || urls.length === 0) return "The checkout and settings pages are done; try them.";
  const options = urls.map((url, i) => `- [ ] Page ${i + 1}\n    Prototype: ${url}`).join("\n");
  return `The checkout and settings pages are done; try them.\n\n:::question\nWhich page ships?\n${options}\n:::`;
}

async function send(client: Client, project: string, extra: Record<string, unknown> = {}): Promise<ToolAnswer> {
  const { live_sites: urls, ...rest } = extra as { live_sites?: string[] };
  return tool(client, "send_message", {
    project_path: project,
    body: bodyFor(urls),
    agent_session: "ses_shop",
    agent_name: "Claude Code",
    agent_host: "claude-code",
    ...rest,
  });
}

const base = (server: InboxServer) => `http://127.0.0.1:${server.port}`;

function post(server: InboxServer, path: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${base(server)}${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
}

async function threads(server: InboxServer): Promise<unknown[]> {
  return server.store.listRows();
}

async function thread(server: InboxServer, threadId: string): Promise<InboxThread> {
  return ((await (await fetch(`${base(server)}/api/inbox/threads/${threadId}`)).json()) as { thread: InboxThread }).thread;
}

async function pending(server: InboxServer, threadId: string): Promise<InboxAnnotationRecord[]> {
  return ((await (await fetch(`${base(server)}/api/inbox/threads/${threadId}/attachments`)).json()) as { annotations: InboxAnnotationRecord[] }).annotations;
}

async function openSite(server: InboxServer, threadId: string, siteId: string) {
  const response = await fetch(`${base(server)}/api/inbox/threads/${threadId}/live/${siteId}`);
  expect(response.status).toBe(200);
  return ((await response.json()) as { site: { id: string; url: string; app_url: string; frame_url: string; proxy_origin: string; token: string; opened_by: string } }).site;
}

/** A pin on an element, as the live bridge makes it. */
function pin(id: string, text: string, pageUrl: string | undefined, selector: string, label = "Cancel plan") {
  return {
    id,
    blockId: "html-element",
    startOffset: 0,
    endOffset: 0,
    type: "COMMENT",
    text,
    originalText: label,
    createdA: 1,
    ...(pageUrl ? { pageUrl } : {}),
    htmlAnchor: { selector },
    elementContext: { tag: "button", path: `body > ${selector}`, role: "button", text: label },
  };
}

const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));

describe("checkInboxLiveUrl", () => {
  test("takes http on a loopback host, and drops the fragment", () => {
    expect(checkInboxLiveUrl("http://localhost:5173/checkout?step=2#total", []).href).toBe("http://localhost:5173/checkout?step=2");
    expect(checkInboxLiveUrl("http://127.0.0.2:8080/", []).host).toBe("127.0.0.2:8080");
    expect(checkInboxLiveUrl("http://[::1]:3000/", []).hostname).toBe("[::1]");
  });

  test("refuses another computer, other schemes, credentials and Plannotator's ports, naming the field", () => {
    const refusal = (raw: unknown, reserved: number[] = []) => {
      try {
        checkInboxLiveUrl(raw, reserved);
        return null;
      } catch (error) {
        return error as { code: string; field?: string; message: string };
      }
    };
    for (const raw of ["https://localhost:5173/", "file:///etc/passwd", "ws://localhost:5173/", "http://example.com/", "http://192.168.1.20:5173/", "http://user:pw@localhost:5173/", "", "nonsense", 42]) {
      expect(refusal(raw)?.code).toBe("validation_error");
    }
    expect(refusal("http://localhost:59812/", [59812])?.message).toContain("Plannotator's own");
    expect(refusal(`http://localhost:5173/${"a".repeat(2100)}`)?.message).toContain("at most");
  });

  test("one id per site in every thread: the URL's identity, not the spelling of its host", () => {
    expect(inboxLiveSiteId("http://localhost:5173/")).toMatch(/^liv_[0-9a-f]{16}$/);
    expect(inboxLiveSiteId("http://localhost:5173/settings")).not.toBe(inboxLiveSiteId("http://localhost:5173/"));
  });
});

describe("an option's prototype is a public https page", () => {
  test("a local agent's https page is kept unproxied; a page that refuses frames is flagged for the window and named in the send result; a failed check never blocks", async () => {
    const { project, dataDir } = world();
    const checked: string[] = [];
    const server = await start(dataDir, {
      webPrototypeFraming: async (url) => {
        checked.push(url.href);
        if (url.pathname === "/broken") throw new Error("reset");
        return url.pathname === "/b" ? "not_framed" : "framed";
      },
    });
    const client = await agent(server);
    const a = "https://preview.example.com/a";
    const b = "https://preview.example.com/b";
    const sent = await send(client, project, { live_sites: [a, `${b}#total`, "https://preview.example.com/broken"] });
    expect(sent.isError).toBeFalsy();
    expect(checked).toEqual([a, b, "https://preview.example.com/broken"]);
    expect(sent.structured.prototypes_not_framed).toEqual([b]);
    expect(sent.text).toContain(`The prototype ${b} does not allow being shown inside another page`);
    expect(sent.text).not.toContain(`The prototype ${a} `);

    const sites = (await thread(server, sent.structured.thread_id)).messages[0]!.live_sites!;
    expect(sites.map((site) => [site.url, site.web, site.framed])).toEqual([
      [a, true, undefined],
      [b, true, false],
      ["https://preview.example.com/broken", true, undefined],
    ]);

    const frame = await fetch(`${base(server)}/api/inbox/threads/${sent.structured.thread_id}/live/${inboxLiveSiteId(a)}/frame`);
    expect(frame.status).toBe(200);
    expect(frame.headers.get("content-security-policy")).toContain("frame-src https://preview.example.com;");
    expect(frame.headers.get("referrer-policy")).toBe("no-referrer");
    expect(await frame.text()).toContain(`src="${a}"`);
    expect(server.liveSites.running()).toEqual([]);

    const again = await send(client, project, { live_sites: [a], idempotency_key: "k1" });
    const replay = await send(client, project, { live_sites: [a], idempotency_key: "k1" });
    expect([again.isError, replay.isError]).toEqual([undefined, undefined]);
    expect(checked.filter((href) => href === a)).toHaveLength(2);
  });
});

describe("an option's prototype is a running app", () => {
  test("send_message checks and records it; the window opens it through a proxy with its own token, and the proxy strips the frame refusal", async () => {
    const { project, dataDir } = world();
    const server = await start(dataDir);
    const client = await agent(server);
    const app = devApp();

    const sent = await send(client, project, { live_sites: [app.url] });
    expect(sent.isError).toBeFalsy();
    const id = inboxLiveSiteId(app.url);
    // Nothing runs until the person opens it.
    expect(server.liveSites.running()).toEqual([]);

    const shown = await thread(server, sent.structured.thread_id);
    expect(shown.messages[0]!.live_sites).toEqual([{ id, url: app.url, opened_by: "agent", opened_at: expect.any(String) }]);
    // #2258's list is not here, and Desktop's browser naming a site gets its id only: no proxy, nothing recorded.
    expect((await fetch(`${base(server)}/api/inbox/threads/${sent.structured.thread_id}/live`)).status).toBe(405);
    const named = await post(server, `/api/inbox/threads/${sent.structured.thread_id}/live`, { url: app.url, serverSession: server.serverSession });
    expect(await named.json()).toEqual({ site: { id, url: app.url } });

    const site = await openSite(server, sent.structured.thread_id, id);
    expect(site.token).toMatch(/^[0-9a-f]{32}$/);
    expect(site.app_url).toBe(`${site.proxy_origin}/`);
    expect(site.proxy_origin).toMatch(/^http:\/\/localhost:\d+$/);
    expect(server.liveSites.running()).toEqual([{ origin: `http://localhost:${app.port}`, port: Number(new URL(site.proxy_origin).port) }]);

    const page = await fetch(site.app_url);
    expect(page.status).toBe(200);
    expect(page.headers.get("x-frame-options")).toBeNull();
    expect(page.headers.get("content-security-policy") ?? "").toContain(`frame-ancestors http://localhost:${server.port} http://127.0.0.1:${server.port}`);
    expect(await page.text()).toContain("$240");
    // The bridge carries this proxy's token, and only the editor's origins may fetch it.
    const bridge = await fetch(`${site.proxy_origin}/__plannotator__/bridge.js`, { headers: { "Sec-Fetch-Site": "same-origin" } });
    expect(await bridge.text()).toContain(site.token);
  });

  test("refused before anything is written, naming the question and the option: another computer, an Inbox port, a registry's port, a Plannotator server, one not answering, too many", async () => {
    const { project, dataDir } = world();
    const server = await start(dataDir);
    const client = await agent(server);
    const app = devApp();

    // A live session's port in the data dir's registry (this process: alive).
    const registered = devApp();
    mkdirSync(join(dataDir, "sessions"), { recursive: true });
    writeFileSync(join(dataDir, "sessions", `${process.pid}.json`), JSON.stringify({ pid: process.pid, port: registered.port }));
    // A Plannotator server no registry names (another data dir), known by its header.
    const marked = devApp({ [PLANNOTATOR_SERVER_HEADER]: "inbox" });
    const dead = `http://localhost:${closedPort()}/`;

    const cases: [string[], string][] = [
      [["http://example.com/"], "give its https:// address"],
      [[`http://localhost:${server.port}/`], "Plannotator's own"],
      [[registered.url], "Plannotator"],
      [[marked.url], "Plannotator"],
      [[dead], dead],
      [[app.url, "ftp://localhost:1234/"], "ftp://localhost:1234/"],
      [Array.from({ length: INBOX_LIVE_SITES_MAX + 1 }, (_, i) => `${app.url}p${i}`), `at most ${INBOX_LIVE_SITES_MAX}`],
    ];
    for (const [urls, words] of cases) {
      const refused = await send(client, project, { live_sites: urls });
      expect([urls, refused.isError]).toEqual([urls, true]);
      expect(refused.text).toContain("body");
      expect(refused.text).toContain(words);
      if (urls.length <= INBOX_LIVE_SITES_MAX) expect(refused.text).toContain('question "Which page ships?", option "Page');
    }
    const dying = await send(client, project, { live_sites: [app.url, dead] });
    expect(dying.text).toContain(`question "Which page ships?", option "Page 2": The prototype ${dead} cannot be shown: `);
    expect(await threads(server)).toEqual([]);
    expect(server.liveSites.running()).toEqual([]);
  });

  test("one proxy per site origin, each with its own token; an idle proxy stops, and reopening gets a new port and token", async () => {
    const { project, dataDir } = world();
    const server = await start(dataDir, { liveIdleMs: 60_000 });
    const client = await agent(server);
    const a = devApp();
    const b = devApp();
    const sent = await send(client, project, { live_sites: [a.url, `${a.url}settings`, b.url] });
    const threadId = sent.structured.thread_id;
    const [home, settings, other] = await Promise.all([
      openSite(server, threadId, inboxLiveSiteId(a.url)),
      openSite(server, threadId, inboxLiveSiteId(`${a.url}settings`)),
      openSite(server, threadId, inboxLiveSiteId(b.url)),
    ]);
    // Two pages of one app share its proxy; another app gets its own.
    expect(settings.proxy_origin).toBe(home.proxy_origin);
    expect(settings.token).toBe(home.token);
    expect(settings.app_url).toBe(`${home.proxy_origin}/settings`);
    expect(other.proxy_origin).not.toBe(home.proxy_origin);
    expect(other.token).not.toBe(home.token);
    expect(server.liveSites.running()).toHaveLength(2);
    server.stop();

    // Idle: a short idle time, swept by hand.
    const idle = await start(dataDir, { liveIdleMs: 300 });
    const first = await openSite(idle, threadId, inboxLiveSiteId(a.url));
    await Bun.sleep(320);
    idle.liveSites.sweep();
    expect(idle.liveSites.running()).toEqual([]);
    await expect(fetch(first.app_url)).rejects.toThrow();
    const again = await openSite(idle, threadId, inboxLiveSiteId(a.url));
    expect(again.token).not.toBe(first.token);
    expect((await fetch(again.app_url)).status).toBe(200);
  });

  test("a proxy never outlives the Inbox", async () => {
    const { project, dataDir } = world();
    const server = await start(dataDir);
    const client = await agent(server);
    const app = devApp();
    const sent = await send(client, project, { live_sites: [app.url] });
    const site = await openSite(server, sent.structured.thread_id, inboxLiveSiteId(app.url));
    expect((await fetch(site.app_url)).status).toBe(200);
    await client.close();
    server.stop();
    await expect(fetch(site.app_url)).rejects.toThrow();
  });
});

describe("checks at every step", () => {
  test("a port that becomes Plannotator's after the site was recorded is refused when the site opens", async () => {
    const { project, dataDir } = world();
    const server = await start(dataDir);
    const client = await agent(server);
    const app = devApp();
    const sent = await send(client, project, { live_sites: [app.url] });
    // A Plannotator session takes the site's port in the registry afterwards (this process: alive).
    mkdirSync(join(dataDir, "sessions"), { recursive: true });
    writeFileSync(join(dataDir, "sessions", `${process.pid}.json`), JSON.stringify({ pid: process.pid, port: app.port }));
    const opened = await fetch(`${base(server)}/api/inbox/threads/${sent.structured.thread_id}/live/${inboxLiveSiteId(app.url)}`);
    expect(opened.status).toBe(422);
    expect(((await opened.json()) as { error: string }).error).toContain("Plannotator's own");
    expect(server.liveSites.running()).toEqual([]);
  });

  test("the probe follows a redirect only on the site's own origin, and never sends a request elsewhere; one refusal for every kind of no", async () => {
    const { project, dataDir } = world();
    const server = await start(dataDir);
    const client = await agent(server);
    const elsewhere: string[] = [];
    const other = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => (elsewhere.push(new URL(req.url).pathname), new Response("<p>admin</p>", { headers: { "Content-Type": "text/html" } })) });
    apps.push(other);
    const redirecting = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const path = new URL(req.url).pathname;
        if (path === "/away") return Response.redirect(`http://127.0.0.1:${other.port}/admin/delete?id=1`, 302);
        if (path === "/home") return Response.redirect("/login", 302);
        if (path === "/login") return new Response("<p>Sign in</p>", { headers: { "Content-Type": "text/html" } });
        if (path === "/json") return Response.json({ ok: true });
        return new Response("not found", { status: 404, headers: { "Content-Type": "text/html" } });
      },
    });
    apps.push(redirecting);
    const at = (path: string) => `http://localhost:${redirecting.port}${path}`;

    const away = await send(client, project, { live_sites: [at("/away")] });
    expect(away.isError).toBe(true);
    expect(elsewhere).toEqual([]);
    const json = await send(client, project, { live_sites: [at("/json")] });
    const dead = `http://localhost:${closedPort()}/`;
    const nothing = await send(client, project, { live_sites: [dead] });
    // The same words whatever the reason, so a refusal maps no ports.
    const reason = (text: string, url: string) => text.slice(text.lastIndexOf(url) + url.length);
    expect(reason(away.text, at("/away"))).toBe(reason(json.text, at("/json")));
    expect(reason(json.text, at("/json"))).toBe(reason(nothing.text, dead));

    const followed = await send(client, project, { live_sites: [at("/home")] });
    expect(followed.isError).toBeFalsy();
  });

  test("a retry with the same idempotency key is not probed again; other sites under the key are refused as reused", async () => {
    const { project, dataDir } = world();
    const server = await start(dataDir);
    const client = await agent(server);
    const app = devApp();
    const first = await send(client, project, { live_sites: [app.url], idempotency_key: "k1" });
    expect(first.isError).toBeFalsy();
    // The dev server stops; the agent retries after a timeout.
    apps.pop()!.stop(true);
    const retry = await send(client, project, { live_sites: [app.url], idempotency_key: "k1" });
    expect(retry.isError).toBeFalsy();
    expect(retry.structured.message_id).toBe(first.structured.message_id);
    for (const changed of [{ live_sites: [`${app.url}other`] }, {}]) {
      const reused = await send(client, project, { ...changed, idempotency_key: "k1" });
      expect(reused.isError).toBe(true);
      expect(reused.text).toContain("idempotency_key");
    }
    expect(server.store.listRows()).toHaveLength(1);
  });

  test("PLANNOTATOR_LIVE_PORT (annotate's one port) never pins the Inbox's proxies: two sites run at once", async () => {
    const saved = process.env.PLANNOTATOR_LIVE_PORT;
    const pinned = closedPort();
    process.env.PLANNOTATOR_LIVE_PORT = String(pinned);
    try {
      const { project, dataDir } = world();
      const server = await start(dataDir);
      const client = await agent(server);
      const a = devApp();
      const b = devApp();
      const sent = await send(client, project, { live_sites: [a.url, b.url] });
      const one = await openSite(server, sent.structured.thread_id, inboxLiveSiteId(a.url));
      const two = await openSite(server, sent.structured.thread_id, inboxLiveSiteId(b.url));
      expect(one.proxy_origin).not.toBe(two.proxy_origin);
      expect([one.proxy_origin, two.proxy_origin]).not.toContain(`http://localhost:${pinned}`);
    } finally {
      if (saved === undefined) delete process.env.PLANNOTATOR_LIVE_PORT;
      else process.env.PLANNOTATOR_LIVE_PORT = saved;
    }
  });
});

describe("the doors", () => {
  test("another site's page is refused, reads included: the proxied app (same-site) and a cross-site page", async () => {
    const { project, dataDir } = world();
    const server = await start(dataDir);
    const client = await agent(server);
    const app = devApp();
    const sent = await send(client, project, { live_sites: [app.url] });
    const threadId = sent.structured.thread_id;
    const id = inboxLiveSiteId(app.url);
    const site = await openSite(server, threadId, id);
    const live = `/api/inbox/threads/${threadId}/live`;

    for (const headers of [{ "Sec-Fetch-Site": "same-site" }, { "Sec-Fetch-Site": "cross-site" }, { Origin: site.proxy_origin }]) {
      expect((await fetch(`${base(server)}${live}/${id}`, { headers })).status).toBe(403);
      // The wrapper page too: an HTML attachment's frame (an opaque origin, so cross-site) never loads it.
      expect((await fetch(`${base(server)}${live}/${id}/frame`, { headers })).status).toBe(403);
      expect((await fetch(`${base(server)}${live}`, { headers })).status).toBe(403);
      // A comment forged from the proxied page is never saved.
      expect((await post(server, `${live}/${id}/annotations`, { annotation: pin("ann-forged", "Ship it", "/", "#pay") }, headers)).status).toBe(403);
      expect((await post(server, live, { url: app.url }, headers)).status).toBe(403);
    }
    expect(await pending(server, threadId)).toEqual([]);
  });

  test("the window's policy names no local port; the site's wrapper page frames its own proxy's port and nothing else", async () => {
    const { project, dataDir } = world();
    const server = await start(dataDir, { htmlContent: "<!doctype html><title>Inbox</title>" });
    // An HTML attachment's frame navigating ITSELF is checked against the window's policy: no local port there, ever.
    const page = await fetch(`${base(server)}/`);
    expect(page.headers.get("content-security-policy")).toBe(INBOX_WINDOW_CSP);
    expect(INBOX_WINDOW_CSP).not.toContain("localhost");
    expect(INBOX_WINDOW_CSP).not.toContain("frame-src");

    const client = await agent(server);
    const app = devApp();
    const sent = await send(client, project, { live_sites: [app.url + "settings?tab=plan"] });
    const threadId = sent.structured.thread_id;
    const id = inboxLiveSiteId(app.url + "settings?tab=plan");
    const site = await openSite(server, threadId, id);
    expect(site.frame_url).toBe(`/api/inbox/threads/${threadId}/live/${id}/frame`);
    const wrapper = await fetch(`${base(server)}${site.frame_url}`, { headers: { "Sec-Fetch-Site": "same-origin", "Sec-Fetch-Dest": "iframe" } });
    expect(wrapper.status).toBe(200);
    expect(wrapper.headers.get("content-type")).toContain("text/html");
    const csp = wrapper.headers.get("content-security-policy") ?? "";
    expect(csp).toBe(liveFrameCsp(site.proxy_origin));
    expect(csp).toContain(`frame-src ${site.proxy_origin};`);
    expect(csp).not.toContain("*");
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("frame-ancestors 'self'");
    const html = await wrapper.text();
    // One frame, on the proxy at the site's own path and query, and no script.
    expect(html.match(/<iframe /g)).toHaveLength(1);
    expect(html).toContain(`<iframe src="${site.app_url.replace(/&/g, "&amp;")}"`);
    expect(site.app_url).toBe(`${site.proxy_origin}/settings?tab=plan`);
    expect(html).not.toContain("<script");
    // The proxy's bridge knows its editor is the wrapper's parent.
    const bridge = await fetch(`${site.proxy_origin}/__plannotator__/bridge.js`, { headers: { "Sec-Fetch-Site": "same-origin" } });
    expect(await bridge.text()).toContain('"nested":true');
    // A site the thread does not show has no wrapper.
    expect((await fetch(`${base(server)}/api/inbox/threads/${threadId}/live/${inboxLiveSiteId("http://localhost:9/")}/frame`)).status).toBe(404);
    expect((await post(server, site.frame_url, {})).status).toBe(405);
  });

  test("the device door does not list the live routes: a paired phone never reaches them", async () => {
    const root = world().root;
    let dispatched = 0;
    const phones = createInboxDevices({
      dataDir: join(root, "phones"),
      serverSession: "0".repeat(32),
      port: () => 1,
      registry: () => ({ v: 1, pid: process.pid, port: 1, url: "", version: "dev", token: "t".repeat(64), serverSession: "0".repeat(32), startedAt: "" }),
      readBody: async (req) => (await req.json()) as Record<string, unknown>,
      dispatch: async () => {
        dispatched += 1;
        return Response.json({});
      },
    });
    const made = (await (await phones.windowRoute(new Request("http://127.0.0.1/api/inbox/pairing", { method: "POST", body: "{}" }), new URL("http://127.0.0.1/api/inbox/pairing")))!.json()) as {
      offer: { code: string };
    };
    const pairUrl = new URL("http://127.0.0.1/api/inbox/device/pair");
    const paired = (await (
      await phones.door(new Request(pairUrl, { method: "POST", body: JSON.stringify({ code: made.offer.code, name: "iPhone", platform: "ios" }) }), pairUrl)
    ).json()) as { token: string };
    const site = inboxLiveSiteId("http://localhost:5173/");
    for (const [method, path] of [
      ["GET", "threads/msg_x/live"],
      ["POST", "threads/msg_x/live"],
      ["GET", `threads/msg_x/live/${site}`],
      ["POST", `threads/msg_x/live/${site}/annotations`],
      ["POST", `threads/msg_x/live/${site}/ping`],
    ] as const) {
      const url = new URL(`http://127.0.0.1/api/inbox/device/${path}`);
      const answer = await phones.door(
        new Request(url, { method, headers: { Authorization: `Bearer ${paired.token}` }, ...(method === "POST" ? { body: JSON.stringify({ url: "http://localhost:5173/", idempotency_key: "k" }) } : {}) }),
        url,
      );
      expect([path, answer.status]).toEqual([path, 404]);
    }
    expect(dispatched).toBe(0);
  });
});

describe("the person comments on a running-app prototype", () => {
  test("comments are comment-only, on a site the thread shows, with the page a path on that site", async () => {
    const { project, dataDir } = world();
    const server = await start(dataDir);
    const client = await agent(server);
    const app = devApp();
    const sent = await send(client, project, { live_sites: [app.url] });
    const threadId = sent.structured.thread_id;
    const id = inboxLiveSiteId(app.url);
    const route = `/api/inbox/threads/${threadId}/live/${id}/annotations`;
    const save = (annotation: unknown) => post(server, route, { annotation });

    for (const pageUrl of ["//evil.example/x", "http://localhost:1/", "/\\evil", "settings", "/a\nb"]) {
      expect([pageUrl, (await save(pin("ann-p", "x", pageUrl, "#pay"))).status]).toEqual([pageUrl, 422]);
    }
    expect((await save({ ...pin("ann-d", "x", "/", "#pay"), type: "DELETION" })).status).toBe(422);
    expect((await save(pin("ann-e", "", "/", "#pay"))).status).toBe(422);
    // What the page supplies is capped: the quoted text, the element's context and anchor, the whole object.
    const huge = "x".repeat(200 * 1024);
    expect((await save(pin("ann-q", "x", "/", "#pay", "q".repeat(10_001)))).status).toBe(422);
    expect((await save({ ...pin("ann-c", "x", "/", "#pay"), elementContext: { tag: "div", text: huge } })).status).toBe(422);
    expect((await save({ ...pin("ann-a", "x", "/", "#pay"), htmlAnchor: { selector: huge } })).status).toBe(422);
    expect((await save({ ...pin("ann-x", "x", "/", "#pay"), extra: huge })).status).toBe(422);
    // What the person wrote is not.
    expect((await save(pin("ann-long", huge, "/", "#pay"))).status).toBe(200);
    expect((await pending(server, threadId)).map((record) => (record.annotation as { text: string }).text.length)).toEqual([huge.length]);
    expect((await post(server, "/api/inbox/annotations/ann-long/remove", {})).status).toBe(200);
    // 40 KB: past the element cap (32 KB) but under the whole-object cap (128 KB), so only the element cap refuses it.
    const forty = "x".repeat(40 * 1024);
    for (const [key, value] of [["elementContext", { tag: "div", text: forty }], ["htmlAnchor", { selector: forty }]] as const) {
      const refused = await save({ ...pin(`ann-40-${key}`, "x", "/", "#pay"), [key]: value });
      expect([key, refused.status]).toEqual([key, 422]);
      expect(((await refused.json()) as { field?: string }).field).toBe(`annotation.${key}`);
    }
    expect(await pending(server, threadId)).toEqual([]);
    expect((await post(server, `/api/inbox/threads/${threadId}/live/${inboxLiveSiteId("http://localhost:9/")}/annotations`, { annotation: pin("ann-n", "x", "/", "#pay") })).status).toBe(404);

    const saved = await save(pin("ann-ok", "Price should say per month", "/", "#price"));
    expect(saved.status).toBe(200);
    const record = ((await saved.json()) as { annotation: InboxAnnotationRecord }).annotation;
    expect(record.live).toEqual({ site_id: id, url: app.url, page_url: "/" });
    expect(record.message_id).toBe(sent.structured.message_id);
    expect(record.sent_reply_id).toBeNull();
  });

  test("Desktop's browser: any http(s) site by its origin, kept as the person's; a picture alone is a comment; Send carries them under their own heading", async () => {
    const { project, dataDir } = world();
    const server = await start(dataDir);
    const client = await agent(server);
    const sent = await send(client, project, {});
    const threadId = sent.structured.thread_id;
    const live = `/api/inbox/threads/${threadId}/live`;
    for (const url of ["file:///etc/passwd", "javascript:alert(1)", "https://user:pw@example.com/", "nope"]) {
      expect([url, (await post(server, live, { url })).status]).toEqual([url, 422]);
    }
    const opened = (await (await post(server, live, { url: "https://example.com/pricing?plan=team#top" })).json()) as { site: { id: string; url: string } };
    expect(opened.site).toEqual({ id: inboxLiveSiteId("https://example.com/"), url: "https://example.com/" });
    const route = `${live}/${opened.site.id}/annotations`;
    expect((await post(server, route, { annotation: pin("ann-b", "Say per seat", "/pricing", "#team"), url: "https://other.example/" })).status).toBe(422);
    expect((await post(server, route, { annotation: pin("ann-b", "", "/pricing", "#team"), url: opened.site.url })).status).toBe(422);
    const saved = (await (await post(server, route, { annotation: pin("ann-b", "Say per seat", "/pricing", "#team"), url: opened.site.url })).json()) as { annotation: InboxAnnotationRecord };
    expect(saved.annotation.live).toEqual({ site_id: opened.site.id, url: opened.site.url, page_url: "/pricing", opened_by: "person" });
    const upload = (await (await fetch(`${base(server)}/api/inbox/uploads?name=page.png`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: PNG })).json()) as { upload: { upload_id: string; name: string } };
    const picture = { path: `${upload.upload.upload_id}/${upload.upload.name}`, name: upload.upload.name };
    const shot = await post(server, route, { annotation: { ...pin("ann-s", "", "/pricing", "#team"), type: "GLOBAL_COMMENT", images: [picture] }, url: opened.site.url });
    expect(shot.status).toBe(200);
    expect((await thread(server, threadId)).messages[0]!.live_sites ?? []).toEqual([]);

    const records = await pending(server, threadId);
    expect(records).toHaveLength(2);
    const feedback = attachmentFeedback(records, [], new Map(), project);
    const reply = await post(server, `/api/inbox/messages/${sent.structured.message_id}/reply`, { serverSession: server.serverSession, idempotency_key: "browser-send", words: "", feedback, annotation_ids: records.map((r) => r.id) });
    expect(reply.status).toBe(200);
    const body = (await tool(client, "read_thread", { thread_id: threadId, agent_session: "ses_shop" })).text;
    expect(body).toContain("# Feedback on web pages");
    expect(body).not.toContain("# Feedback on your running app");
    expect(body).toContain("## https://example.com/");
    expect(body).toContain("Say per seat");
    expect(body).toContain(picture.name);
  });

  test("Send carries the comments by page with each element's context; the agent reads them in read_thread", async () => {
    const { project, dataDir } = world();
    const server = await start(dataDir);
    const client = await agent(server);
    const app = devApp();
    const sent = await send(client, project, { live_sites: [app.url] });
    const threadId = sent.structured.thread_id;
    const route = `/api/inbox/threads/${threadId}/live/${inboxLiveSiteId(app.url)}/annotations`;
    expect((await post(server, route, { annotation: pin("ann-home", "Say per month next to the price.", "/", "#price", "$240") })).status).toBe(200);
    await Bun.sleep(5);
    expect((await post(server, route, { annotation: pin("ann-cancel", "Ask before cancelling.", "/settings", "#cancel") })).status).toBe(200);

    const records = await pending(server, threadId);
    expect(records).toHaveLength(2);
    // The window builds the feedback exactly as on Send (packages/inbox/attachments.ts).
    const feedback = attachmentFeedback(records, [], new Map(), project);
    expect(feedback).toBe(liveSiteFeedback(records));
    const reply = await post(server, `/api/inbox/messages/${sent.structured.message_id}/reply`, {
      serverSession: server.serverSession,
      idempotency_key: "send-live",
      words: "Two things on the running app.",
      feedback,
      annotation_ids: records.map((r) => r.id),
    });
    expect(reply.status).toBe(200);
    expect(await pending(server, threadId)).toEqual([]);

    // What the agent reads: read_thread's transcript (wait_for_reply is gone from the Inbox).
    const answer = await tool(client, "read_thread", { thread_id: threadId, agent_session: "ses_shop" });
    expect(answer.isError).toBeFalsy();
    const body = answer.text;
    const at = (part: string) => body.indexOf(part);
    for (const part of [
      "Two things on the running app.",
      "# Feedback on your running app",
      `## ${app.url} (live site)`,
      "I've reviewed this site and have 2 pieces of feedback:",
      "Page: /",
      "Page: /settings",
      'Feedback on: "$240"',
      "#price",
      "#cancel",
      "Say per month next to the price.",
      "Ask before cancelling.",
    ]) {
      expect([part, at(part) >= 0]).toEqual([part, true]);
    }
    expect(at("Page: /settings")).toBeGreaterThan(at("Say per month next to the price."));
    expect(at("Ask before cancelling.")).toBeGreaterThan(at("Page: /settings"));
  });
});
