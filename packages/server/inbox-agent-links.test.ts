/**
 * The address in the links the Inbox hands agents (inbox-agent-links.ts), and a
 * tailnet link opened on this computer staying on the tailnet address
 * (inbox-canonical.ts). Pure: no Inbox, no server. The same rules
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
  test("the tailnet address is never moved: the window answers there, on this computer too", () => {
    for (const path of ["/?from=agent", "/spaces"]) {
      const [req, url] = navigation(path);
      expect(inboxCanonicalRedirect(req, url, LOCAL, "tailnet")).toBeNull();
    }
  });

  test("on the window's own port nothing changes: a request already at the local address is answered there", () => {
    const req = new Request("http://localhost:5555/", { headers: { Host: "localhost:5555", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document" } });
    expect(inboxCanonicalRedirect(req, new URL(req.url), LOCAL, "local")).toBeNull();
    const other = new Request("http://127.0.0.1:5555/?a=1", { headers: { Host: "127.0.0.1:5555", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document" } });
    expect(inboxCanonicalRedirect(other, new URL(other.url), LOCAL, "local")?.headers.get("location")).toBe(`${LOCAL}?a=1`);
  });

  test("a Spaces page address keeps its path on the way to the one origin; an API path is never moved", () => {
    const at = (path: string) => new Request(`http://127.0.0.1:5555${path}`, { headers: { Host: "127.0.0.1:5555", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document" } });
    const space = at("/spaces/pln_3de1a8f1e2b043cd?a=1");
    expect(inboxCanonicalRedirect(space, new URL(space.url), LOCAL, "local")?.headers.get("location")).toBe(`${LOCAL}spaces/pln_3de1a8f1e2b043cd?a=1`);
    const api = at("/api/inbox/spaces");
    expect(inboxCanonicalRedirect(api, new URL(api.url), LOCAL, "local")).toBeNull();
  });
});
