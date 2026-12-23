/**
 * The Composio app list "Any app" searches (`listToolkits`), over a stand-in Composio. What this catches: an app with no
 * triggers (PagerDuty: tools only) left out, so a scheduled watch of it can never be started; a connected app pushed
 * past the list's limit by the apps before it in the catalog.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createComposioClient } from "./inbox-super-composio";

const catalog = [
  { slug: "asana", name: "Asana", meta: { triggers_count: 3 } },
  { slug: "bitbucket", name: "Bitbucket", meta: { triggers_count: 4 } },
  { slug: "pagerduty", name: "PagerDuty", meta: { triggers_count: 0, description: "Incidents" } },
  { slug: "zendesk", name: "Zendesk", meta: { triggers_count: 5 } },
];

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "composio-catalog-"));
  tempDirs.push(dir);
  return dir;
};

const client = () =>
  createComposioClient({
    dataDir: tempDir(),
    apiKey: async () => "ak_made_up_key",
    apiBase: "https://composio.test",
    fetchImpl: (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/v3/connected_accounts")) return Response.json({ items: [{ id: "ca_1", toolkit: { slug: "pagerduty" }, status: "ACTIVE" }] });
      if (url.includes("/api/v3/toolkits")) return Response.json({ items: catalog });
      return Response.json({});
    }) as typeof fetch,
  });

test("an app with no triggers is listed and found by name, connected first", async () => {
  const c = client();
  const found = await c.listToolkits({ q: "pager" });
  expect(found.data?.map((t) => [t.slug, t.triggers_count, t.connected])).toEqual([["pagerduty", 0, true]]);
  const first = await c.listToolkits({ limit: 2 });
  expect(first.data?.map((t) => t.slug)).toEqual(["pagerduty", "asana"]);
});
