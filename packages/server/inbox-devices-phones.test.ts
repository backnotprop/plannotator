/**
 * A linked computer's door `devices` (for `plannotator inbox phones list` there) hands over only what that list shows:
 * phones still paired. What can regress: a removed phone, or the linked computers' own tokens, read by another computer.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInboxDevices, doorRouteOf } from "./inbox-devices";

type Json = Record<string, any>;
const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

describe("a linked computer's read of the phones", () => {
  test("the door's devices answers the phones still paired, never a removed one", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "plannotator-inbox-devices-phones-"));
    roots.push(dataDir);
    const phones = createInboxDevices({
      dataDir,
      serverSession: "0".repeat(32),
      port: () => 1,
      registry: () => ({ v: 1, pid: process.pid, port: 1, url: "", version: "dev", token: "t".repeat(64), serverSession: "0".repeat(32), startedAt: "" }),
      readBody: async (req) => (await req.json()) as Record<string, unknown>,
      dispatch: async () => Response.json({}),
    });
    const win = async (path: string, body?: unknown) => (await phones.windowRoute(new Request(`http://127.0.0.1${path}`, body ? { method: "POST", body: JSON.stringify(body) } : undefined), new URL(`http://127.0.0.1${path}`)))!;
    const pair = async (name: string, platform: string) => {
      const offer = (await (await win("/api/inbox/pairing", {})).json()) as Json;
      const url = new URL("http://127.0.0.1/api/inbox/device/pair");
      return (await (await phones.door(new Request(url, { method: "POST", body: JSON.stringify({ code: offer.offer.code, name, platform }) }), url)).json()) as Json;
    };
    await pair("Ada's iPhone", "ios");
    const old = await pair("Old Pixel", "android");
    const revokeUrl = new URL("http://127.0.0.1/api/inbox/device/revoke");
    await phones.door(new Request(revokeUrl, { method: "POST", headers: { Authorization: `Bearer ${old.token}` }, body: "{}" }), revokeUrl);

    const door = doorRouteOf("GET", "devices", true);
    expect(door?.windowPath).toBe("/api/inbox/devices/phones");
    const read = (await (await win(door!.windowPath)).json()) as Json;
    expect(read.devices.map((d: Json) => d.name)).toEqual(["Ada's iPhone"]);
    expect(JSON.stringify(read)).not.toContain(old.token);
  });
});
