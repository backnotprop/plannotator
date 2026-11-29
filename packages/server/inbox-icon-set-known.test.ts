/**
 * The default pointer's sets known before it is read (inbox-icon-set-known.ts), and Sets' pointer and Get when the
 * site cannot be reached (inbox-icon-set-fetch.ts). No network: a stand-in `fetch` answers the site's two files from
 * the repo and generated pictures for every other address (tests/helpers/fake-icon-set.ts), and counts every request.
 * Temp data dirs only; no Inbox is started (the route is driven directly).
 *
 * What this catches: anything fetched at start or by a list read without the picker; the default pointer's sets
 * missing from Sets while the pointer is unread or unreachable, with no reason given, or a failure Try again cannot
 * clear for ten minutes; a page that is not the list (a portal's) read as an empty list; a failed Get that does not say whether the link was why; the known sets drifting from the
 * site's file.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { creature } from "../../tests/helpers/fake-icon-set";
import { createBuiltInIconSets, createInboxIconSets } from "./inbox-icon-sets";
import { carefulGet, createIconSetFetcher, INBOX_ICON_SETS_POINTER_DEFAULT } from "./inbox-icon-set-fetch";
import { KNOWN_DEFAULT_ICON_SETS } from "./inbox-icon-set-known";

const SITE = join(import.meta.dir, "../../apps/marketing/public");
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const scratch = () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pn-icon-set-known-")));
  roots.push(root);
  return join(root, "icon-sets");
};

/** The site and its sources as a stand-in: `down` makes every request fail as offline would. */
function site() {
  const asked: string[] = [];
  const state = { down: false };
  const pointer = JSON.parse(readFileSync(join(SITE, "assets/icon-sets/v1/index.json"), "utf8"));
  const fetchStand = (async (input: URL | string) => {
    const url = new URL(String(input));
    asked.push(`${url.host}${url.pathname}${url.search}`);
    if (state.down) throw new TypeError("fetch failed");
    if (url.href === INBOX_ICON_SETS_POINTER_DEFAULT) return Response.json(pointer);
    if (url.host === "plannotator.ai" && url.pathname.startsWith("/assets/")) return new Response(readFileSync(join(SITE, url.pathname)));
    const at = /\/(\d+)\.png$/.exec(url.pathname);
    if (at) return new Response(creature(Number(at[1])));
    if (url.search.includes("limit=")) return Response.json({ results: Array.from({ length: 1025 }, (_, i) => ({ name: `name-${i + 1}` })) });
    return new Response("no", { status: 404 });
  }) as unknown as typeof fetch;
  return { asked, state, fetch: fetchStand };
}

const fetcherFor = (dir: string, stand: ReturnType<typeof site>, pointer: string | null = INBOX_ICON_SETS_POINTER_DEFAULT) =>
  createIconSetFetcher({ dir, pointer, builtIn: new Set(), fetch: stand.fetch, classify: async () => "public" });

function routeFor(fetcher: ReturnType<typeof createIconSetFetcher>) {
  const { route } = createInboxIconSets({
    builtIn: createBuiltInIconSets({}),
    fetcher,
    serverSession: "s",
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
  });
  return (path: string, init?: RequestInit) => {
    const url = new URL(`http://127.0.0.1:1${path}`);
    return route(new Request(url, init), url) as Promise<Response>;
  };
}

test("nothing is fetched at start or by a list read without the picker; the default pointer's sets are listed before it is read", async () => {
  const stand = site();
  const fetcher = fetcherFor(scratch(), stand);
  fetcher.resume();
  const sets = await fetcher.list(false);
  expect(sets.map((set) => [set.id, set.name, set.count, set.get?.state])).toEqual([["pokemon", "Pokémon", 1025, "none"]]);
  const answer = (await (await routeFor(fetcher)("/api/inbox/icon-sets")).json()) as { sets: { id: string }[]; unreachable?: string };
  expect(answer.sets.map((set) => set.id)).toEqual(["pokemon"]);
  expect(answer.unreachable).toBeUndefined();
  expect(stand.asked).toEqual([]);
  // Another pointer (the person's own) lists nothing it has not read.
  expect(await fetcherFor(scratch(), stand, "https://example.org/sets.json").list(false)).toEqual([]);
});

test("a pointer that cannot be read still lists its set, says which host, and Try again reads it at once", async () => {
  const stand = site();
  stand.state.down = true;
  const fetcher = fetcherFor(scratch(), stand);
  const ask = routeFor(fetcher);
  const first = (await (await ask("/api/inbox/icon-sets?remote=1")).json()) as { sets: { id: string; get?: { state: string } }[]; unreachable?: string };
  expect(first.sets.map((set) => set.id)).toEqual(["pokemon"]);
  expect(first.unreachable).toBe("plannotator.ai");
  // Opening Sets again soon is not a new request (the failure is remembered), but says so again.
  const asked = stand.asked.length;
  expect(((await (await ask("/api/inbox/icon-sets?remote=1")).json()) as { unreachable?: string }).unreachable).toBe("plannotator.ai");
  expect(stand.asked).toHaveLength(asked);
  // Try again: read at once; the link is back, so the reason goes.
  stand.state.down = false;
  const healed = (await (await ask("/api/inbox/icon-sets?remote=1&again=1")).json()) as { sets: { id: string }[]; unreachable?: string };
  expect(stand.asked.length).toBe(asked + 1);
  expect(healed.unreachable).toBeUndefined();
  expect(healed.sets.map((set) => set.id)).toEqual(["pokemon"]);
});

test("a 200 answer that is not the list (a portal's page) is a failed read; a real empty list is a good one", async () => {
  let body: BodyInit = "<html><body>Sign in to the WiFi</body></html>";
  const fetchPage = (async () => new Response(body, { headers: { "content-type": "text/html" } })) as unknown as typeof fetch;
  const fetcher = createIconSetFetcher({ dir: scratch(), pointer: INBOX_ICON_SETS_POINTER_DEFAULT, builtIn: new Set(), fetch: fetchPage, classify: async () => "public" });
  const ask = routeFor(fetcher);
  const page = (await (await ask("/api/inbox/icon-sets?remote=1")).json()) as { sets: { id: string }[]; unreachable?: string };
  expect(page.sets.map((set) => set.id)).toEqual(["pokemon"]);
  expect(page.unreachable).toBe("plannotator.ai");
  // JSON, but not the list's shape: failed too.
  body = JSON.stringify({ v: 2, sets: [] });
  expect(((await (await ask("/api/inbox/icon-sets?remote=1&again=1")).json()) as { unreachable?: string }).unreachable).toBe("plannotator.ai");
  // The site's real list with no sets: read, and nothing on offer.
  body = JSON.stringify({ v: 1, sets: [] });
  const empty = (await (await ask("/api/inbox/icon-sets?remote=1&again=1")).json()) as { sets: { id: string }[]; unreachable?: string };
  expect(empty.unreachable).toBeUndefined();
  expect(empty.sets).toEqual([]);
});

test("a Get that fails says whether the link was why (the window says to check the connection only then)", async () => {
  const stateAfterGet = async (answer: (url: URL) => Response | null) => {
    const stand = site();
    const fetchSome = (async (input: URL | string, init?: RequestInit) => answer(new URL(String(input))) ?? stand.fetch(input, init)) as unknown as typeof fetch;
    const fetcher = createIconSetFetcher({ dir: scratch(), pointer: INBOX_ICON_SETS_POINTER_DEFAULT, builtIn: new Set(), fetch: fetchSome, classify: async () => "public", retryWaitsMs: [1, 1, 1] });
    await fetcher.list(true);
    await fetcher.get("pokemon");
    await fetcher.running("pokemon");
    return (await fetcher.list(false)).find((set) => set.id === "pokemon")!.get;
  };
  // The site no longer has the set's manifest, or one icon (anywhere): not the link.
  expect(await stateAfterGet((url) => (url.pathname.endsWith("/pokemon.json") ? new Response("gone", { status: 404 }) : null))).toEqual({ state: "failed", have: 0 });
  expect(await stateAfterGet((url) => (url.pathname.endsWith("/7.png") ? new Response("gone", { status: 404 }) : null))).toEqual({ state: "failed", have: 1024 });
  // The link down for the manifest, or for the pictures: said.
  const down = (url: URL): Response | null => {
    throw new TypeError(`fetch failed: ${url.host}`);
  };
  expect(await stateAfterGet((url) => (url.pathname.endsWith("/pokemon.json") ? down(url) : null))).toEqual({ state: "failed", have: 0, unreachable: true });
  expect(await stateAfterGet((url) => (url.pathname.endsWith(".png") ? down(url) : null))).toEqual({ state: "failed", have: 0, unreachable: true });
});

test("a host that does not resolve is refused as the network being down, and nothing is requested", async () => {
  let asked = 0;
  const policy = {
    fetch: (async () => {
      asked += 1;
      return new Response("x");
    }) as unknown as typeof fetch,
    classify: async () => "unresolved" as const,
    allowPrivate: false,
  };
  expect(await carefulGet("https://plannotator.ai/assets/icon-sets/v1/index.json", 1024, policy)).toEqual({ ok: false, reason: "network" });
  expect(asked).toBe(0);
});

test("the default pointer's known sets are the ones the site serves", () => {
  const served = JSON.parse(readFileSync(join(SITE, "assets/icon-sets/v1/index.json"), "utf8")) as { sets: unknown[] };
  expect(KNOWN_DEFAULT_ICON_SETS).toEqual(served.sets as typeof KNOWN_DEFAULT_ICON_SETS);
});
