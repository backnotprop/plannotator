/**
 * A linked machine's door may answer its JSON compressed (inbox-encoding.ts, on its own listeners). The window reads
 * that answer through this Inbox's forward (`passAnswer`, inbox-machines.ts), which copies `Content-Length`. Fetch
 * decodes a compressed answer but keeps the compressed bytes' headers, so a forward that served that length over the
 * decoded body would cut it short: the window would read part of a list or a thread.
 *
 * What regresses:
 *  - an older reader (a plain fetch, which asks for gzip and br by default) forwarding a newer door's compressed answer:
 *    the window must still get every byte (the server sending the forward writes the real length, or chunks);
 *  - this reader's transport (`decodedAnswer`) passing on the compressed bytes' `Content-Encoding` or `Content-Length`;
 *  - the transport no longer asking for a compressed answer, or no longer reading an older door that sends none.
 *
 * In-process stand-in servers on 127.0.0.1 only; no Inbox.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as zlib from "node:zlib";
import { encodeInboxResponse, INBOX_JSON_COMPRESS_MIN_BYTES } from "./inbox-encoding";
import { passAnswer } from "./inbox-machines";
import { openTransport } from "./inbox-transport";
import { DOOR_ACCEPT_ENCODING } from "./inbox-transport-tailnet";

/** A list-like JSON body of about `size` bytes that compresses as a real one does (not one repeated string). */
function listOf(size: number): string {
  const words = ["harbor", "fern-api", "quill-docs", "ledger", "Charlie Dunn", "Bob Tully", "the plan", "a review"];
  const rows: string[] = [];
  let seed = 7;
  let length = 0;
  while (length < size) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    const row = JSON.stringify({ thread_id: `msg_${seed.toString(36)}`, title: `${words[seed % words.length]} ${seed}`, latest_preview: `${words[(seed >> 4) % words.length]} said ${seed % 997}` });
    rows.push(row);
    length += row.length + 1;
  }
  return JSON.stringify({ cursor: 1, sections: [{ threads: rows.map((row) => JSON.parse(row)) }] });
}

const SIZES = { small: 2 * 1024, list: 600 * 1024, big: 5 * 1024 * 1024 } as const;
const bodies = Object.fromEntries(Object.entries(SIZES).map(([name, size]) => [name, listOf(size)])) as Record<keyof typeof SIZES, string>;

describe("a far answer sent compressed reaches the window whole, through the forward", () => {
  let door: ReturnType<typeof Bun.serve>;
  let window: ReturnType<typeof Bun.serve>;
  const asked: (string | null)[] = [];

  beforeAll(() => {
    // The far door: `/<br|gzip|plain>/<size name>`, compressed with the compressed bytes' own Content-Length, as
    // encodeInboxResponse answers.
    door = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        asked.push(req.headers.get("accept-encoding"));
        const [encoding, name] = new URL(req.url).pathname.split("/").slice(-2) as ["br" | "gzip" | "plain", keyof typeof SIZES];
        const plain = Buffer.from(bodies[name]);
        if (encoding === "plain") return new Response(plain, { headers: { "Content-Type": "application/json" } });
        const packed = encoding === "br" ? zlib.brotliCompressSync(plain, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } }) : zlib.gzipSync(plain, { level: 6 });
        return new Response(packed, { headers: { "Content-Type": "application/json", "Content-Encoding": encoding, "Content-Length": String(packed.length) } });
      },
    });
    // This Inbox's window port: `/old/...` forwards as an older reader does (a plain fetch, then passAnswer);
    // `/new/...` through this reader's transport (which asks for br or gzip and hands on the decoded answer).
    const transport = openTransport({ kind: "tailnet", url: `http://127.0.0.1:${door.port}` });
    window = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const [, reader, encoding, name] = new URL(req.url).pathname.split("/");
        const far = reader === "old" ? await fetch(`http://127.0.0.1:${door.port}/${encoding}/${name}`) : await transport.request(`${encoding}/${name}`, "", { method: "GET", headers: {} });
        return passAnswer(far);
      },
    });
  });

  afterAll(() => {
    door?.stop(true);
    window?.stop(true);
  });

  for (const reader of ["old", "new"] as const) {
    for (const encoding of ["br", "gzip", "plain"] as const) {
      for (const name of Object.keys(SIZES) as (keyof typeof SIZES)[]) {
        test(`${reader === "old" ? "an older reader" : "this reader"}, a ${encoding} answer of ${name} (${SIZES[name]} bytes): every byte, and no length but the true one`, async () => {
          const answer = await fetch(`http://127.0.0.1:${window.port}/${reader}/${encoding}/${name}`, { headers: { "Accept-Encoding": "identity" } });
          expect(answer.status).toBe(200);
          expect(answer.headers.get("content-encoding")).toBeNull();
          const bytes = Buffer.from(await answer.arrayBuffer());
          expect(bytes.length).toBe(Buffer.byteLength(bodies[name]));
          expect(bytes.toString("utf8")).toBe(bodies[name]);
          const length = answer.headers.get("content-length");
          if (length !== null) expect(Number(length)).toBe(bytes.length);
        });
      }
    }
  }

  test("this reader's transport asks the door for br or gzip, and what it hands the forward names no compressed length", async () => {
    asked.length = 0;
    const transport = openTransport({ kind: "tailnet", url: `http://127.0.0.1:${door.port}` });
    const zipped = await transport.request("gzip/list", "", { method: "GET", headers: {} });
    expect(asked).toEqual([DOOR_ACCEPT_ENCODING]);
    expect(zipped.headers.get("content-encoding")).toBeNull();
    expect(zipped.headers.get("content-length")).toBeNull();
    expect(await zipped.text()).toBe(bodies.list);
    // An older door that never compresses: read as before, its own length kept.
    const old = await transport.request("plain/list", "", { method: "GET", headers: {} });
    expect(old.headers.get("content-length")).toBe(String(Buffer.byteLength(bodies.list)));
    expect(await old.text()).toBe(bodies.list);
  });
});

describe("the door's encoder compresses only a 200", () => {
  // Regression caught: a refusal or any non-200 JSON answer sent compressed (a door's 401 to a machine that reads its
  // code, a 404 an older reader takes as "no route"). Over the compression threshold, so only the status keeps it plain.
  const body = JSON.stringify({ code: "device_token_invalid", error: "x".repeat(INBOX_JSON_COMPRESS_MIN_BYTES * 2) });
  const ask = () => new Request("http://127.0.0.1/api/inbox/device/threads", { headers: { "Accept-Encoding": "br, gzip" } });

  for (const status of [401, 404, 500]) {
    test(`a ${status} JSON answer over the threshold goes as it is`, async () => {
      const answer = await encodeInboxResponse(ask(), new Response(body, { status, headers: { "Content-Type": "application/json" } }));
      expect(answer.status).toBe(status);
      expect(answer.headers.get("content-encoding")).toBeNull();
      expect(await answer.text()).toBe(body);
    });
  }

  test("the same answer as a 200 goes compressed", async () => {
    const answer = await encodeInboxResponse(ask(), new Response(body, { status: 200, headers: { "Content-Type": "application/json" } }));
    expect(answer.headers.get("content-encoding")).toBe("br");
    expect(Number(answer.headers.get("content-length"))).toBeLessThan(Buffer.byteLength(body));
  });
});
