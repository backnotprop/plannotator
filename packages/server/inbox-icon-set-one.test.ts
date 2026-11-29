/**
 * A fetchable set's icon fetched by itself (inbox-icon-set-fetch.ts `one` and `random`), and Sets' pointer when it
 * cannot be read. No network: a stand-in `fetch` answers the site's two files from the repo and generated pictures
 * for every other address (tests/helpers/fake-icon-set.ts), and counts every request. Temp data dirs only; no Inbox
 * is started (the route is driven directly).
 *
 * What this catches: a face picked on a linked computer that never draws on this one (its icon not fetched here), or
 * that fetches more than that one icon, keeps a set.json or a `.getting` (so a restart would download the whole set);
 * anything fetched at start or by a list read without the picker; the default pointer's sets missing from Sets while
 * the pointer is unread or unreachable, with no reason given, or a failure Try again cannot clear for ten minutes;
 * "A Pokémon" that picks outside the set, repeats the one it is asked not to, or hides that it could not fetch.
 */
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isInboxAgentFace } from "@plannotator/core/inbox-types";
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
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pn-icon-set-one-")));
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

test("a face picked on another computer draws here: its one icon is fetched the first time it is asked for, and nothing more", async () => {
  const stand = site();
  const dir = scratch();
  const ask = routeFor(fetcherFor(dir, stand));
  const res = await ask("/api/inbox/icon-sets/pokemon/25");
  expect(res.status).toBe(200);
  expect(new Uint8Array(await res.arrayBuffer()).slice(1, 4)).toEqual(new TextEncoder().encode("PNG"));
  // The pointer, the set's manifest and that one picture: no names, no other icon.
  expect(stand.asked).toEqual(["plannotator.ai/assets/icon-sets/v1/index.json", "plannotator.ai/assets/icon-sets/v1/pokemon.json", "raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/25.png"]);
  // Kept beside a download's icons, with no set.json and no `.getting`: the set is not "kept", and nothing resumes.
  expect(readdirSync(join(dir, "pokemon"))).toEqual(["25.png"]);
  expect(existsSync(join(dir, "pokemon", ".getting"))).toBe(false);

  // Drawn again, and after a restart: no request at all.
  expect((await ask("/api/inbox/icon-sets/pokemon/25")).status).toBe(200);
  const again = fetcherFor(dir, stand);
  again.resume();
  expect((await routeFor(again)("/api/inbox/icon-sets/pokemon/25")).status).toBe(200);
  expect(stand.asked).toHaveLength(3);
  // The set still shows Get, with nothing of it counted as kept.
  expect((await again.list(false)).find((set) => set.id === "pokemon")).toMatchObject({ get: { state: "none", have: 0 } });
  expect(again.listing("pokemon")).toBeNull();

  // Get later fetches the rest and leaves the one already here.
  await again.get("pokemon");
  await again.running("pokemon");
  expect(stand.asked.filter((a) => a.endsWith("/25.png"))).toHaveLength(1);
});

test("an icon this computer cannot fetch is a 404 (the window draws the agent's own mark), asked again only after a while", async () => {
  const stand = site();
  stand.state.down = true;
  const ask = routeFor(fetcherFor(scratch(), stand));
  expect((await ask("/api/inbox/icon-sets/pokemon/7")).status).toBe(404);
  const tried = stand.asked.length;
  expect(tried).toBeGreaterThan(0);
  // Drawn again at once (every row of the agent): no new request.
  expect((await ask("/api/inbox/icon-sets/pokemon/7")).status).toBe(404);
  expect(stand.asked).toHaveLength(tried);
  // Out of the set's range, or a set the pointer does not offer: nothing is fetched.
  stand.state.down = false;
  expect((await ask("/api/inbox/icon-sets/pokemon/1026")).status).toBe(404);
  expect((await ask("/api/inbox/icon-sets/other/1")).status).toBe(404);
  expect(stand.asked.filter((a) => a.endsWith(".png"))).toHaveLength(0);
  // A set the site does not offer, asked of a fresh Inbox (the window's bundled demo icon, say): not even the pointer.
  const fresh = site();
  expect((await routeFor(fetcherFor(scratch(), fresh))("/api/inbox/icon-sets/view-choice/1")).status).toBe(404);
  expect(fresh.asked).toEqual([]);
  // With the pointer off, as on an Inbox that fetches no set: no request, a 404.
  const off = site();
  expect((await routeFor(fetcherFor(scratch(), off, null))("/api/inbox/icon-sets/pokemon/25")).status).toBe(404);
  expect(off.asked).toEqual([]);
});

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

test("A Pokémon: one random icon in the set, fetched alone and named; `not` is never picked again; offline is said, not hidden", async () => {
  const stand = site();
  const dir = scratch();
  const fetcher = fetcherFor(dir, stand);
  const ask = routeFor(fetcher);
  const post = (body: Record<string, unknown>) => ask("/api/inbox/icon-sets", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const res = await post({ random: "pokemon" });
  expect(res.status).toBe(200);
  const picked = (await res.json()) as { face: string; name: string; set: string };
  expect(isInboxAgentFace(picked.face)).toBe(true);
  const n = Number(/^set:pokemon\/(\d+)$/.exec(picked.face)![1]);
  expect(n >= 1 && n <= 1025).toBe(true);
  expect(picked).toMatchObject({ name: `Name ${n}`, set: "Pokémon" });
  // Exactly that picture is kept, and served with no further request.
  expect(readdirSync(join(dir, "pokemon"))).toEqual([`${n}.png`]);
  expect(stand.asked.filter((a) => a.endsWith(".png"))).toEqual([`raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/${n}.png`]);
  const before = stand.asked.length;
  expect((await ask(`/api/inbox/icon-sets/pokemon/${n}`)).status).toBe(200);
  expect(stand.asked).toHaveLength(before);

  // Another: never the one it replaces.
  for (let i = 0; i < 8; i++) {
    const next = (await (await post({ random: "pokemon", not: picked.face.split("/")[1] })).json()) as { face: string };
    expect(next.face).not.toBe(picked.face);
  }

  // Offline: a 502 the window turns into words and Try again; nothing kept.
  const down = site();
  down.state.down = true;
  const offline = routeFor(fetcherFor(scratch(), down));
  const refused = await offline("/api/inbox/icon-sets", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ random: "pokemon" }) });
  expect(refused.status).toBe(502);
  expect(((await refused.json()) as { code: string }).code).toBe("icon_set_unreachable");
  // A set that is not offered at all.
  expect((await post({ random: "nope" })).status).toBe(404);
});

/** A gate that holds what waits on it until opened. */
function gate() {
  let open = () => {};
  const shut = new Promise<void>((done) => {
    open = done;
  });
  return { shut, open: () => open() };
}

test("a stalled link never holds a draw past the short wait; the fetch goes on and the next draw has the icon", async () => {
  const stand = site();
  const stalled = gate();
  // The picture's host answers nothing until the gate opens (a link that stalls without closing).
  let pictureAsks = 0;
  const stallFetch = (async (input: URL | string, init?: RequestInit) => {
    if (String(input).endsWith(".png")) {
      pictureAsks++;
      await stalled.shut;
    }
    return stand.fetch(input, init);
  }) as unknown as typeof fetch;
  const fetcher = createIconSetFetcher({ dir: scratch(), pointer: INBOX_ICON_SETS_POINTER_DEFAULT, builtIn: new Set(), fetch: stallFetch, classify: async () => "public", oneWaitMs: 60 });
  const ask = routeFor(fetcher);
  const started = performance.now();
  const res = await ask("/api/inbox/icon-sets/pokemon/25");
  // Answered as a missing icon is (the window draws the agent's own mark), within the wait.
  expect(res.status).toBe(404);
  expect(performance.now() - started).toBeLessThan(2_000);
  // Asked again while it is still fetching: the same fetch, no second request, still within the wait.
  expect((await ask("/api/inbox/icon-sets/pokemon/25")).status).toBe(404);
  expect(pictureAsks).toBe(1);
  // The link comes back: the fetch finishes by itself, and the wait was not taken for a failure (no two-minute pause).
  stalled.open();
  expect((await ask("/api/inbox/icon-sets/pokemon/25")).status).toBe(200);
  expect(pictureAsks).toBe(1);
});

test("many faces drawn at once on a stalled lookup each answer within the wait, not one after another", async () => {
  const stand = site();
  const stalled = gate();
  // The pictures' host does not resolve until the gate opens (a lookup outside any one GET's deadline).
  const classify = async (host: string) => {
    if (host === "raw.githubusercontent.com") await stalled.shut;
    return "public" as const;
  };
  const fetcher = createIconSetFetcher({ dir: scratch(), pointer: INBOX_ICON_SETS_POINTER_DEFAULT, builtIn: new Set(), fetch: stand.fetch, classify, oneWaitMs: 200 });
  const ask = routeFor(fetcher);
  const started = performance.now();
  const answers = await Promise.all([1, 4, 7, 25, 39, 52, 133, 151].map((n) => ask(`/api/inbox/icon-sets/pokemon/${n}`)));
  expect(answers.map((res) => res.status)).toEqual(Array(8).fill(404));
  // Eight waits side by side, not eight in a row (1.6 s).
  expect(performance.now() - started).toBeLessThan(1_200);
  stalled.open();
  expect((await ask("/api/inbox/icon-sets/pokemon/151")).status).toBe(200);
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
