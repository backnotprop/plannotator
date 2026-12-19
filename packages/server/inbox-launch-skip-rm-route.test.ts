/**
 * The Claude Code mod's question about a launch's skip-rm-prompts switch, through a running Inbox's real door (temp data
 * dir, loopback): the path reaches its route behind the same guard as the launch's permission hook. What can regress:
 * the path falling through to "not found" (every launched agent then gets a card again), or answering without the
 * Inbox's token, or to a page in a browser.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startInboxServer, type InboxServer } from "./inbox";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const roots: string[] = [];
const servers: InboxServer[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("POST /api/inbox/launch/:id/skip-rm-prompts: the launch's key decides behind the Inbox's token; no token or a page is refused", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-skip-rm-route-")));
  roots.push(root);
  const server = await startInboxServer({ dataDir: join(root, "data") });
  servers.push(server);
  const path = `/api/inbox/launch/lch_01J00000000000000000000000/skip-rm-prompts`;
  const post = (headers: Record<string, string>) =>
    fetch(`http://127.0.0.1:${server.port}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ key: "k".repeat(64) }) });

  // A launch the Inbox has no file for: the route answers, and refuses the key.
  const known = await post({ authorization: `Bearer ${server.token}` });
  expect(known.status).toBe(403);
  expect(((await known.json()) as { code?: string }).code).toBe("wrong_key");
  expect((await post({})).status).toBe(401);
  expect((await post({ authorization: `Bearer ${server.token}`, origin: "http://evil.example" })).status).toBe(403);
});
