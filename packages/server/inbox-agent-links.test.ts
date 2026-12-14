/**
 * The address in the links the Inbox hands agents (inbox-agent-links.ts) and the
 * way a tailnet link opened on this computer lands on the local address
 * (inbox-canonical.ts, `ownNode`). Pure: no Inbox, no server. The same rules
 * against a real Inbox are in inbox-agent-links-world.test.ts.
 */
import { describe, expect, spyOn, test } from "bun:test";
import { INBOX_PUBLIC_URL_MAX, inboxPublicUrlForLog, resolveInboxPublicUrl } from "@plannotator/shared/config";
import { inboxAgentBaseUrl, inboxThreadLink } from "./inbox-agent-links";
import { inboxCanonicalRedirect } from "./inbox-canonical";

const LOCAL = "http://localhost:5555/";
const TAILNET = "https://macbook-pro.tail0000.ts.net:5555/";
const SET = "https://inbox.example.com/plannotator/";

describe("the base of an agent's link", () => {
  test("the address the person set, else the tailnet's while it serves, else localhost", () => {
    expect(inboxAgentBaseUrl({ configured: SET, tailnet: TAILNET, local: LOCAL })).toBe(SET);
    expect(inboxAgentBaseUrl({ configured: SET, tailnet: null, local: LOCAL })).toBe(SET);
    expect(inboxAgentBaseUrl({ configured: undefined, tailnet: TAILNET, local: LOCAL })).toBe(TAILNET);
    expect(inboxAgentBaseUrl({ configured: undefined, tailnet: null, local: LOCAL })).toBe(LOCAL);
    expect(inboxThreadLink(inboxAgentBaseUrl({ configured: undefined, tailnet: TAILNET, local: LOCAL }), "msg_1")).toBe(`${TAILNET}#thread=msg_1`);
  });

  test("the set address: the env var wins over config.json, an empty one turns it off, anything but a plain http(s) address is refused", () => {
    const config = { inboxPublicUrl: "https://inbox.example.com/sub/" };
    expect(resolveInboxPublicUrl(config, {})).toBe("https://inbox.example.com/sub/");
    expect(resolveInboxPublicUrl({ inboxPublicUrl: "https://inbox.example.com/sub" }, {})).toBe("https://inbox.example.com/sub/");
    expect(resolveInboxPublicUrl(config, { PLANNOTATOR_INBOX_PUBLIC_URL: "https://other.example.com" })).toBe("https://other.example.com/");
    expect(resolveInboxPublicUrl(config, { PLANNOTATOR_INBOX_PUBLIC_URL: "" })).toBeUndefined();
    expect(resolveInboxPublicUrl({}, {})).toBeUndefined();
    for (const bad of ["https://x.example.com/?a=1", "https://x.example.com/#top", "https://me:pw@x.example.com/", "ftp://x.example.com", "not a url"]) {
      expect(resolveInboxPublicUrl({}, { PLANNOTATOR_INBOX_PUBLIC_URL: bad })).toBeUndefined();
    }
  });

  test("an address over 2,048 characters is refused; one at the limit is taken", () => {
    const at = `https://inbox.example.com/${"a".repeat(INBOX_PUBLIC_URL_MAX - "https://inbox.example.com/".length)}`;
    expect(at.length).toBe(INBOX_PUBLIC_URL_MAX);
    expect(resolveInboxPublicUrl({ inboxPublicUrl: at }, {})).toBe(`${at}/`);
    expect(resolveInboxPublicUrl({ inboxPublicUrl: `${at}b` }, {})).toBeUndefined();
  });

  test("the warning for a refused address never shows its credentials", () => {
    const written: string[] = [];
    const spy = spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => (written.push(String(chunk)), true));
    try {
      resolveInboxPublicUrl({}, { PLANNOTATOR_INBOX_PUBLIC_URL: "https://ada:s3cret-pw@inbox.example.com/" });
      resolveInboxPublicUrl({}, { PLANNOTATOR_INBOX_PUBLIC_URL: "ada:other-pw@inbox.example.com" });
    } finally {
      spy.mockRestore();
    }
    expect(written.length).toBe(2);
    for (const line of written) expect(line).not.toMatch(/s3cret-pw|other-pw|ada/);
    expect(written[0]).toContain("https://***@inbox.example.com/");
    expect(inboxPublicUrlForLog("https://inbox.example.com/a@b")).toBe("https://inbox.example.com/a@b");
  });
});

/** A browser's top-level navigation, as it reaches the window's handler through the tailnet listener. */
function navigation(path: string, headers: Record<string, string> = {}, method = "GET"): [Request, URL] {
  const req = new Request(`http://127.0.0.1:40000${path}`, {
    method,
    headers: { Host: "macbook-pro.tail0000.ts.net:5555", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document", "Sec-Fetch-Site": "none", ...headers },
  });
  return [req, new URL(req.url)];
}

describe("a tailnet link opened on this computer", () => {
  test("a browser on this computer is sent to the local address with the query; the browser keeps the #thread", () => {
    const [req, url] = navigation("/?from=agent");
    const response = inboxCanonicalRedirect(req, url, LOCAL, "tailnet", true);
    expect(response?.status).toBe(307);
    expect(response?.headers.get("location")).toBe(`${LOCAL}?from=agent`);
    expect(response?.headers.get("cache-control")).toBe("no-store");
    // A 307 whose Location has no fragment keeps the one the browser opened (Fetch, "HTTP-redirect fetch").
    expect(new URL(response!.headers.get("location")!).hash).toBe("");
  });

  test("the target is this Inbox's own address, never a name the request carries", () => {
    const [req, url] = navigation("/", { Host: "evil.example:5555", "X-Forwarded-Host": "evil.example", Origin: "https://evil.example" });
    expect(inboxCanonicalRedirect(req, url, LOCAL, "tailnet", true)?.headers.get("location")).toBe(LOCAL);
    const [named, namedUrl] = navigation("/");
    expect(inboxCanonicalRedirect(named, namedUrl, "http://plannotator.localhost:5555/", "tailnet", true)?.headers.get("location")).toBe("http://plannotator.localhost:5555/");
  });

  test("a phone or another computer stays on the tailnet page", () => {
    const [req, url] = navigation("/");
    expect(inboxCanonicalRedirect(req, url, LOCAL, "tailnet", false)).toBeNull();
    expect(inboxCanonicalRedirect(req, url, LOCAL, "tailnet")).toBeNull();
  });

  test("only a top-level GET of the window: a frame, a fetch, a browser without fetch metadata, another path or method stay put", () => {
    const cases: [string, Record<string, string>, string?][] = [
      ["/", { "Sec-Fetch-Dest": "iframe" }],
      ["/", { "Sec-Fetch-Mode": "cors", "Sec-Fetch-Dest": "empty" }],
      ["/api/inbox/threads", {}],
      ["/api/inbox/attachments/att_1/page", {}],
      ["/", {}, "HEAD"],
      ["/", {}, "POST"],
    ];
    for (const [path, headers, method] of cases) {
      const [req, url] = navigation(path, headers, method);
      expect(inboxCanonicalRedirect(req, url, LOCAL, "tailnet", true)).toBeNull();
    }
    const bare = new Request("http://127.0.0.1:40000/", { headers: { Host: "macbook-pro.tail0000.ts.net:5555" } });
    expect(inboxCanonicalRedirect(bare, new URL(bare.url), LOCAL, "tailnet", true)).toBeNull();
  });

  test("on the window's own port nothing changes: a request already at the local address is answered there", () => {
    const req = new Request("http://localhost:5555/", { headers: { Host: "localhost:5555", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document" } });
    expect(inboxCanonicalRedirect(req, new URL(req.url), LOCAL, "local", true)).toBeNull();
    const other = new Request("http://127.0.0.1:5555/?a=1", { headers: { Host: "127.0.0.1:5555", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document" } });
    expect(inboxCanonicalRedirect(other, new URL(other.url), LOCAL, "local")?.headers.get("location")).toBe(`${LOCAL}?a=1`);
  });

  test("a Spaces page address keeps its path on the way to the one origin; an API path is never moved", () => {
    const at = (path: string) => new Request(`http://127.0.0.1:5555${path}`, { headers: { Host: "127.0.0.1:5555", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document" } });
    const space = at("/spaces/pln_3de1a8f1e2b043cd?a=1");
    expect(inboxCanonicalRedirect(space, new URL(space.url), LOCAL, "local")?.headers.get("location")).toBe(`${LOCAL}spaces/pln_3de1a8f1e2b043cd?a=1`);
    const [far, farUrl] = navigation("/spaces");
    expect(inboxCanonicalRedirect(far, farUrl, LOCAL, "tailnet", true)?.headers.get("location")).toBe(`${LOCAL}spaces`);
    const api = at("/api/inbox/spaces");
    expect(inboxCanonicalRedirect(api, new URL(api.url), LOCAL, "local")).toBeNull();
  });
});
