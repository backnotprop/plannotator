/**
 * The toolbar's usage-count route on the Pi plan, review and annotate servers (`handleUsageCountRequest`, handlers.ts),
 * the Bun servers' mirror (packages/server/shared-handlers.test.ts "handleUsageCount"). What regresses: another site's
 * POST read or counted, a large body read, or junk throwing instead of a quiet 204.
 */
import { describe, expect, test } from "bun:test";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { handleUsageCountRequest } from "./handlers.ts";

function exchange(headers: Record<string, string>, text = JSON.stringify({ counts: { comment: 1 } }), path = "/api/usage-count") {
  const seen = { read: false };
  let given = false;
  const stream = new Readable({
    read() {
      seen.read = true;
      if (given) return void this.push(null);
      given = true;
      this.push(text);
    },
  });
  const req = Object.assign(stream, { method: "POST", url: path, headers: { host: "127.0.0.1:4321", ...headers } }) as unknown as IncomingMessage;
  const sent: { status?: number } = {};
  const res = {
    headersSent: false,
    writeHead(status: number) {
      sent.status = status;
      return res;
    },
    end() {},
  } as unknown as ServerResponse;
  return { req, res, sent, seen, url: new URL(`http://127.0.0.1:4321${path}`) };
}

describe("Pi's /api/usage-count", () => {
  test("another site's POST is refused (403) before its body is read", async () => {
    const x = exchange({ origin: "https://evil.example", "sec-fetch-site": "cross-site" });
    expect(await handleUsageCountRequest(x.req, x.res, x.url, "plan")).toBe(true);
    expect(x.sent.status).toBe(403);
    expect(x.seen.read).toBe(false);
  });

  test("the page's own POST answers 204; a body over the cap is not read; junk never throws; other paths pass by", async () => {
    const own = exchange({ origin: "http://127.0.0.1:4321", "sec-fetch-site": "same-origin" });
    await handleUsageCountRequest(own.req, own.res, own.url, "plan");
    expect(own.sent.status).toBe(204);
    expect(own.seen.read).toBe(true);
    const big = exchange({ "content-length": "5000" }, "x".repeat(5000));
    await handleUsageCountRequest(big.req, big.res, big.url, "review");
    expect(big.sent.status).toBe(204);
    expect(big.seen.read).toBe(false);
    const junk = exchange({}, "{not json");
    await handleUsageCountRequest(junk.req, junk.res, junk.url, "annotate");
    expect(junk.sent.status).toBe(204);
    const other = exchange({}, "{}", "/api/other");
    expect(await handleUsageCountRequest(other.req, other.res, other.url, "plan")).toBe(false);
  });

  test("a body with no Content-Length (chunked) is read only up to the cap, then refused: an endless one is never held whole", async () => {
    let pushed = 0;
    const endless = new Readable({
      read() {
        setImmediate(() => {
          pushed++;
          this.push(Buffer.alloc(1024, 32));
        });
      },
    });
    const req = Object.assign(endless, { method: "POST", url: "/api/usage-count", headers: { host: "127.0.0.1:4321", origin: "http://127.0.0.1:4321", "sec-fetch-site": "same-origin" } }) as unknown as IncomingMessage;
    const sent: { status?: number } = {};
    const res = { headersSent: false, writeHead: (status: number) => ((sent.status = status), res), end() {} } as unknown as ServerResponse;
    expect(await handleUsageCountRequest(req, res, new URL("http://127.0.0.1:4321/api/usage-count"), "plan")).toBe(true);
    expect(sent.status).toBe(204);
    const atAnswer = pushed;
    expect(atAnswer).toBeLessThan(64);
    endless.destroy();
  });
});
