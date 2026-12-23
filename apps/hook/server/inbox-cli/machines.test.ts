/**
 * Computers and phones by command against a stand-in for the window's routes (no Inbox): what can regress is an
 * address, a token or a held reply's words printed, and an older linked computer read as one with no phones.
 */
import { describe, expect, test } from "bun:test";
import { runInboxCommand } from "./run";

const HERE = "ibx_here";
const FAR = "ibx_far1";
const OLD = "ibx_old1";
const WORDS = "Merge it once the tests pass, not before";

const route = async (path: string) => {
  if (path === "/api/inbox/machines") {
    return Response.json({
      self: HERE,
      machines: [
        { id: HERE, name: "Studio", self: true, state: "online", since: "2026-12-16T08:00:00.000Z", version: null, address: "studio.tail0000.ts.net:8443", reason: null, both_ways: true, waiting: 0 },
        { id: FAR, name: "Mini", self: false, state: "offline", since: "2026-12-09T18:22:00.000Z", version: "0.29.1", address: "mini.tail0000.ts.net:8443", reason: "No answer at mini.tail0000.ts.net", both_ways: true, waiting: 1, update: { target: "0.29.4" }, marks: ["command-by"] },
        { id: OLD, name: "Attic", self: false, state: "online", since: "2026-12-16T08:00:00.000Z", version: "0.27.0", address: "attic.tail0000.ts.net:8443", reason: null, both_ways: true, waiting: 0, marks: [] },
      ],
    });
  }
  if (path === "/api/inbox/health") return Response.json({ version: "0.29.4" });
  if (path.startsWith("/api/inbox/settings")) return Response.json({ phones: true });
  if (path === "/api/inbox/devices") return Response.json({ devices: [{ id: "dev_1", name: "Ada's iPhone", platform: "ios", token_sha256: "deadbeef", created_at: "2026-10-01T00:00:00.000Z", last_seen_at: "2026-12-16T09:00:00.000Z", revoked_at: null, app: null }, { id: "dev_2", name: "Mini", platform: "machine", created_at: "2026-10-01T00:00:00.000Z", last_seen_at: "2026-12-16T09:00:00.000Z", revoked_at: null }] });
  if (path === `/api/inbox/m/${OLD}/devices`) return Response.json({ error: "This isn't available from another computer.", code: "device_route_not_found" }, { status: 404 });
  if (path === `/api/inbox/m/${FAR}/devices`) return Response.json({ error: "Mini cannot be reached now.", code: "machine_offline" }, { status: 503 });
  if (path.startsWith("/api/inbox/outbox")) return Response.json({ waiting: [{ key: "k1", machine: FAR, route: "messages/msg_01ABC/reply", state: "queued", queued_at: "2026-12-10T10:00:00.000Z", words: WORDS, thread: "Release notes" }], notices: [] });
  return Response.json({ error: "Not found.", code: "not_found" }, { status: 404 });
};

const run = async (noun: string, argv: string[], json = false) => {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runInboxCommand(noun, argv, { json, self: "plannotator", route: async () => route, caller: () => ({ ok: true, by: { host: "codex", session: "s-1" } }), out: (t) => void out.push(t), err: (t) => void err.push(t) });
  return { code, said: `${out.join("")}${err.join("")}` };
};

describe("computers and phones by command", () => {
  test("no address, token or held words is printed, as words or JSON", async () => {
    for (const json of [false, true]) {
      for (const [noun, argv] of [["machines", ["list"]], ["phones", ["list"]], ["machines", ["outbox"]]] as const) {
        const { code, said } = await run(noun, [...argv], json);
        expect(code).toBe(0);
        for (const secret of ["tail0000", "deadbeef", WORDS]) expect(said).not.toContain(secret);
      }
    }
  });

  test("each computer's phones, or why there are none: away, or an older Plannotator to update there", async () => {
    const { said } = await run("phones", ["list"], true);
    const answer = JSON.parse(said);
    expect(answer.phones.map((p: { name: string }) => p.name)).toEqual(["Ada's iPhone"]);
    expect(answer.not_listed).toEqual(["Not from Mini now: run this again when it is back: plannotator inbox phones list", "Won't go until Plannotator on Attic is updated (it has v0.27.0); run this again then: plannotator inbox phones list"]);
  });

  test("an away computer's last seen is when it went quiet, and this computer's version comes from its health", async () => {
    const { machines } = JSON.parse((await run("machines", ["list"], true)).said);
    expect(machines.find((m: { self: boolean }) => m.self).version).toBe("0.29.4");
    expect(machines.find((m: { name: string }) => m.name === "Mini")).toMatchObject({ state: "asleep", last_seen: "2026-12-09T18:22:00.000Z", update: "0.29.4", waiting: 1 });
  });
});
