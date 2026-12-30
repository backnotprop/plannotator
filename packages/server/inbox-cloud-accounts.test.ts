import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLOUD_ACCOUNTS_FILE, createCloudAccounts } from "./inbox-cloud-accounts";
import { fileVault } from "./inbox-secret-vault";

const json = (body: unknown, status = 200) => Response.json(body, { status });
const readBody = async (req: Request) => (await req.json()) as Record<string, unknown>;
const post = (provider: string, key: unknown, headers: Record<string, string> = {}) =>
  new Request(`http://127.0.0.1:1/api/inbox/cloud-accounts/${provider}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ serverSession: "s", key }) });
const list = () => new Request("http://127.0.0.1:1/api/inbox/cloud-accounts");

const GOOD = "boat_stand_in_key_7abc";
const CONDUCTOR = "conductor_stand_in_key_9xyz";

/** boat and Conductor as stand-ins: two of the Inbox's machines (one up, one stopped this morning) and one older. */
function services(answers: { limits?: unknown; usage?: unknown } = {}) {
  const seen: string[] = [];
  const reply = (body: unknown, status = 200) => Promise.resolve(Response.json(body, { status }));
  const fake = (url: string, init: RequestInit) => {
    seen.push(url);
    const auth = (init.headers as Record<string, string>).authorization;
    if (auth !== `Bearer ${GOOD}` && auth !== `Bearer ${CONDUCTOR}`) return reply({ ok: false, code: "unauthorized", message: "unauthorized" }, 401);
    if (url === "https://boat.dev/api/v1/me") return reply({ ok: true, user: { login: "stand-in", email: "x@example.invalid" } });
    if (url === "https://api.conductor.build/me") return reply({ userId: "u1", authMethod: "api-key", name: "Stand-in" });
    if (url.startsWith("https://boat.dev/api/v1/sandboxes?")) {
      expect(url).toContain("label=made-by%3Dplannotator-inbox");
      return reply({
        ok: true,
        sandboxes: [
          { id: "bx_aaaaaaaa", state: "running", stoppedAt: null },
          { id: "bx_bbbbbbbb", state: "archived", stoppedAt: "2026-12-14T09:00:00.000Z" },
          { id: "bx_cccccccc", state: "archived", stoppedAt: "2026-12-12T09:00:00.000Z" },
        ],
        pageInfo: { hasMore: false, nextCursor: null },
      });
    }
    if (url === "https://boat.dev/api/v1/limits") return reply(answers.limits ?? { ok: true, canStart: true, activeSandboxes: 3, maxActiveSandboxes: 100, starts: { unlimited: false, day: { limit: 150, used: 47, remaining: 103 } } });
    if (url === "https://boat.dev/api/v1/usage?groupBy=label%3Amade-by&since=2026-12-14T00%3A00%3A00.000Z") {
      return reply(answers.usage ?? { ok: true, groups: [{ value: null, dollars: 9.5, sandboxes: 4, seconds: 950, hours: 0.26 }, { value: "plannotator-inbox", dollars: 1.844, sandboxes: 2, seconds: 184, hours: 0.05 }], hasMore: false });
    }
    return reply({}, 404);
  };
  return { fake, seen };
}

function setup(answers?: Parameters<typeof services>[0]) {
  const dataDir = mkdtempSync(join(tmpdir(), "cloud-accounts-"));
  const vault = fileVault(join(dataDir, "inbox", "secrets"));
  const { fake, seen } = services(answers);
  const accounts = createCloudAccounts({ dataDir, vault, serverSession: "s", json, readBody, fetch: fake, now: () => new Date("2026-12-14T15:00:00.000Z") });
  return { dataDir, vault, accounts, seen };
}

test("a key is kept only once its service accepts it; no answer or file beside the vault holds it", async () => {
  const { dataDir, vault, accounts } = setup();
  await expect(accounts.route(post("boat", "boat_wrong_key_0000"), "/api/inbox/cloud-accounts/boat", "local")).rejects.toThrow("did not accept this key");
  expect(await vault.get("cloud:boat:api_key")).toBeNull();

  const linked = await accounts.route(post("boat", `  ${GOOD} `), "/api/inbox/cloud-accounts/boat", "local");
  const text = await linked!.text();
  expect(text).not.toContain(GOOD);
  const boat = JSON.parse(text).accounts.find((a: { provider: string }) => a.provider === "boat");
  expect(boat).toEqual({ provider: "boat", linked: true, account: "stand-in", last4: "7abc", store: "file", now: { working: 1, asleep: 2, dollars_today: 1.84 }, problem: null });
  expect(await vault.get("cloud:boat:api_key")).toBe(GOOD);
  const meta = join(dataDir, CLOUD_ACCOUNTS_FILE);
  expect(readFileSync(meta, "utf8")).not.toContain(GOOD);
  expect(statSync(meta).mode & 0o777).toBe(0o600);

  const conductor = await accounts.route(post("conductor", CONDUCTOR), "/api/inbox/cloud-accounts/conductor", "local");
  expect((await conductor!.json()).accounts[1]).toEqual({ provider: "conductor", linked: true, account: "Stand-in", last4: "9xyz", store: "file", now: null, problem: null });

  const unlinked = await accounts.route(post("boat", null), "/api/inbox/cloud-accounts/boat", "local");
  expect((await unlinked!.json()).accounts[0]).toMatchObject({ provider: "boat", linked: false, last4: null, now: null });
  expect(await vault.get("cloud:boat:api_key")).toBeNull();
  expect(existsSync(meta)).toBe(true);
});

test("a key boat stops accepting shows boat's words, not a crash", async () => {
  const { vault, accounts } = setup();
  await accounts.route(post("boat", GOOD), "/api/inbox/cloud-accounts/boat", "local");
  await vault.set("cloud:boat:api_key", "boat_revoked_key_1111");
  const shown = await (await accounts.route(list(), "/api/inbox/cloud-accounts", "local"))!.json();
  expect(shown.accounts[0]).toMatchObject({ linked: true, now: null, problem: "boat: It did not accept this key." });
});

test("refused: plain http from the tailnet, a stale page, a value that is not a key; not linked reads nothing", async () => {
  const { accounts, seen } = setup();
  const first = await (await accounts.route(list(), "/api/inbox/cloud-accounts", "local"))!.json();
  expect(first.accounts.map((a: { linked: boolean }) => a.linked)).toEqual([false, false]);
  expect(seen).toEqual([]);
  expect((await accounts.route(post("boat", GOOD), "/api/inbox/cloud-accounts/boat", "tailnet"))!.status).toBe(403);
  expect((await accounts.route(post("boat", GOOD, { "x-forwarded-proto": "https" }), "/api/inbox/cloud-accounts/boat", "tailnet"))!.status).toBe(200);
  const stale = new Request("http://127.0.0.1:1/api/inbox/cloud-accounts/boat", { method: "POST", body: JSON.stringify({ serverSession: "old", key: GOOD }) });
  expect((await accounts.route(stale, "/api/inbox/cloud-accounts/boat", "local"))!.status).toBe(409);
  await expect(accounts.route(post("boat", "short"), "/api/inbox/cloud-accounts/boat", "local")).rejects.toThrow("doesn't look like an API key");
  expect(await accounts.route(list(), "/api/inbox/cloud-accounts/other", "local")).toBeNull();
});

test("the coordinator's read: what is linked, from the file alone; its room, from boat's own limits", async () => {
  const { accounts, seen } = setup();
  const read = async () => (await accounts.route(new Request("http://127.0.0.1:1/api/inbox/cloud-accounts/linked"), "/api/inbox/cloud-accounts/linked", "local"))!.json();
  expect(await read()).toEqual({ linked: [] });
  expect(await accounts.room()).toEqual([]);
  await accounts.route(post("boat", GOOD), "/api/inbox/cloud-accounts/boat", "local");
  await accounts.route(post("conductor", CONDUCTOR), "/api/inbox/cloud-accounts/conductor", "local");
  seen.length = 0;
  expect(await read()).toEqual({ linked: [{ provider: "boat", account: "stand-in" }, { provider: "conductor", account: "Stand-in" }] });
  expect(seen).toEqual([]);
  expect(await accounts.room()).toEqual([
    "boat (stand-in): 3 of 100 machines running, 103 included starts left today; start agents there only when the person has said when and how: coordinator start --in boat.",
    "Conductor (Stand-in): linked; start agents there only when the person has said when and how: coordinator start --agent conductor.",
  ]);
});

test("no included starts left is not no starts: the price of the next one, and a stop only when boat refuses it", async () => {
  const room = async (more: Record<string, unknown>) => {
    const { accounts } = setup({ limits: { canStart: true, activeSandboxes: 3, maxActiveSandboxes: 100, starts: { unlimited: false, day: { limit: 924, used: 924, remaining: 0 } }, ...more } });
    await accounts.route(post("boat", GOOD), "/api/inbox/cloud-accounts/boat", "local");
    return (await accounts.room())[0]!;
  };
  const paid = await room({ nextStartDollars: 0.03 });
  expect(paid).toContain("the included starts are used up and each further one costs $0.03; start agents there only when");
  expect(paid).not.toContain("0 included");
  expect(await room({ nextStartDollars: 0.004 })).toContain("each further one costs less than $0.01");
  for (const refused of [{ nextStartDollars: null }, { canStart: false, nextStartDollars: null }, { canStart: false }]) {
    expect(await room(refused)).toBe("boat (stand-in): 3 of 100 machines running, boat starts no more machines for now; start agents elsewhere until it does.");
  }
});

test("boat's own answers: no start limit on an unlimited account, and a cost it left out is unknown, not $0", async () => {
  const { accounts } = setup({ limits: { canStart: true, activeSandboxes: 12, maxActiveSandboxes: null, starts: { unlimited: true } }, usage: { groups: [{ value: null, dollars: 3 }], hasMore: true } });
  await accounts.route(post("boat", GOOD), "/api/inbox/cloud-accounts/boat", "local");
  expect(await accounts.room()).toEqual(["boat (stand-in): 12 machines running; start agents there only when the person has said when and how: coordinator start --in boat."]);
  expect((await accounts.view()).accounts[0]!.now?.dollars_today).toBeNull();
});
