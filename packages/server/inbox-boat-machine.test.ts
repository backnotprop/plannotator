import { expect, test } from "bun:test";
import { boatAccount } from "./inbox-boat-machine";

test("a machine is made with none of the account's secrets, and deleted with the id boat asks to repeat", async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (init.method === "POST") return Response.json({ sandbox: { id: "bx_abcdefgh", state: "provisioning" } }, { status: 202 });
    if (init.method === "GET") return Response.json({ sandbox: { id: "bx_abcdefgh", state: "ready" } });
    return Response.json({ ok: true }, { status: 202 });
  };
  const account = boatAccount("boat_stand_in", f, async () => {});
  expect(await account.make("plannotator-claude-code-app")).toBe("bx_abcdefgh");
  expect(JSON.parse(String(calls[0]!.init.body))).toMatchObject({ noEnv: true, labels: { "made-by": "plannotator-inbox" } });
  await account.remove("bx_abcdefgh");
  const del = calls.at(-1)!;
  expect(del.init.method).toBe("DELETE");
  expect((del.init.headers as Record<string, string>)["X-Ascii-Confirm-Delete"]).toBe("bx_abcdefgh");
});
