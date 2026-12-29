/**
 * Video attachments through a real Inbox (design record "inbox-video"): an
 * agent attaches over the MCP SDK's HTTP client, the window reads with real
 * `fetch`, and a paired phone reads through its door. The films are built in
 * the test (tests/helpers/video-fixtures.ts). Every test has its own temp
 * data dir; nothing touches the real home.
 *
 * Proves: the kind `video` from the bytes with the header's length and frame
 * size; the `video` route's Range (206, 416, several ranges, If-Range, the
 * sent version) and headers; `415` for any other kind; a cross-site request
 * refused; `/download` taking the same Range; comments on a video allowed
 * (and shaped), where a file still refuses them; the phone's door forwarding
 * Range and If-Range and returning the window's 206 unchanged; and a relay
 * command (no headers) answered with the whole file. A recording (`audio`)
 * takes the same handler at its `audio` route, the same comments at a moment,
 * and the same door.
 */
import { childPath } from "@plannotator/shared/child-env";
import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { ebml, mp4 } from "../../tests/helpers/video-fixtures";
import { wav } from "../../tests/helpers/audio-fixtures";
import { startInboxServer, type InboxServer } from "./inbox";
import { createInboxDevices } from "./inbox-devices";

const roots: string[] = [];
const servers: InboxServer[] = [];
const clients: Client[] = [];
const savedRelay = process.env.PLANNOTATOR_RELAY_URL;

afterEach(async () => {
  if (savedRelay === undefined) delete process.env.PLANNOTATOR_RELAY_URL;
  else process.env.PLANNOTATOR_RELAY_URL = savedRelay;
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

type Json = Record<string, any>;

const FILM = mp4({ duration: 461.3, width: 1920, height: 1080, mdatBytes: 3 * 1024 * 1024 + 17 });
const FILM_SHA = createHash("sha256").update(FILM).digest("hex");

function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-video-")));
  roots.push(root);
  const project = join(root, "launch-site");
  mkdirSync(join(project, "film"), { recursive: true });
  Bun.spawnSync(["git", "init", "-q"], { cwd: project, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
  writeFileSync(join(project, "film", "launch-cut-v3.mp4"), FILM);
  writeFileSync(join(project, "film", "teaser.webm"), ebml("webm"));
  writeFileSync(join(project, "film", "voice.mp4"), mp4({ tracks: ["soun"] }));
  writeFileSync(join(project, "notes.zip"), Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]));
  return { project, dataDir: join(root, "data") };
}

async function start(dataDir: string, phones = false): Promise<InboxServer> {
  const server = await startInboxServer({ dataDir, binaryPath: null, ...(phones ? { phones: true } : {}) });
  servers.push(server);
  return server;
}

async function send(server: InboxServer, args: Record<string, unknown>): Promise<Json> {
  const client = new Client({ name: "inbox-video-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
  clients.push(client);
  const result = (await client.callTool({ name: "send_message", arguments: args })) as { isError?: boolean; content: { text: string }[]; structuredContent: Json };
  if (result.isError) throw new Error(result.content[0]!.text);
  return result.structuredContent;
}

const ATTACHED = ["film/launch-cut-v3.mp4", "film/teaser.webm", "film/voice.mp4", "notes.zip"];

/**
 * This process's open file descriptors on paths under `dir`: /proc/self/fd
 * on Linux, `lsof -p` elsewhere (macOS).
 */
function openHandlesUnder(dir: string): number {
  if (existsSync("/proc/self/fd")) {
    let count = 0;
    for (const fd of readdirSync("/proc/self/fd")) {
      try {
        if (readlinkSync(`/proc/self/fd/${fd}`).startsWith(dir)) count += 1;
      } catch {
        // Closed between the listing and the read.
      }
    }
    return count;
  }
  const out = Bun.spawnSync(["lsof", "-n", "-P", "-p", String(process.pid)]).stdout.toString();
  return out.split("\n").filter((line) => line.includes(dir)).length;
}

/** Wait until `check` holds, or the deadline passes; answers the last value. */
async function until<T>(read: () => T, check: (value: T) => boolean, ms = 5000): Promise<T> {
  const deadline = Date.now() + ms;
  let value = read();
  while (!check(value) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    value = read();
  }
  return value;
}

/**
 * A client that asks and is gone before the answer starts: it writes the
 * request and closes its socket at once, while the handler is still opening
 * the file. Bun then starts the streamed answer on a dead socket, never pulls
 * it to the end and never cancels it, so only the idle watchdog closes the
 * handle (measured on Bun 1.3.14: with the watchdog at 30 s, every one was
 * still open seconds later; Bun 1.4.4 cancels them, and the test holds on both).
 */
async function askAndVanish(port: number, path: string, range?: string): Promise<void> {
  const { connect } = await import("node:net");
  await new Promise<void>((resolve, reject) => {
    const socket = connect(port, "127.0.0.1", () => {
      socket.end(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n${range ? `Range: ${range}\r\n` : ""}\r\n`, () => {
        socket.destroy();
        resolve();
      });
    });
    socket.on("error", reject);
  });
}

test("a client that goes away mid-answer leaves no file handle open: cancel closes after the read in flight, the idle watchdog closes the rest", async () => {
  const { project, dataDir } = world();
  // Large enough that Bun is mid-stream (and mid-read) when the client goes.
  writeFileSync(join(project, "film", "long.mp4"), mp4({ mdatBytes: 32 * 1024 * 1024 }));
  const png = Buffer.alloc(32 * 1024 * 1024);
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64").copy(png);
  writeFileSync(join(project, "film", "poster.png"), png);
  const server = await startInboxServer({ dataDir, binaryPath: null, streamIdleMs: 2000 });
  servers.push(server);
  const sent = await send(server, { project_path: project, body: "Long.", attachments: ["film/long.mp4", "film/poster.png"] });
  const [film, poster] = sent.attachments as Json[];
  expect([film.kind, poster.kind]).toEqual(["video", "image"]);
  const root = realpathSync(join(project, ".."));
  const baseline = openHandlesUnder(root);
  const base = `http://127.0.0.1:${server.port}/api/inbox/attachments`;

  // A fetch aborted after its first chunk: Bun cancels the stream while a read is in flight.
  for (let i = 0; i < 12; i++) {
    for (const [route, range] of [
      [`${film.id}/video`, "bytes=0-"],
      [`${film.id}/download`, "bytes=1000-"],
      [`${film.id}/video?version=sent`, undefined],
      [`${poster.id}/image`, undefined],
    ] as const) {
      const abort = new AbortController();
      const answer = await fetch(`${base}/${route}`, { signal: abort.signal, headers: range ? { Range: range } : {} });
      await answer.body!.getReader().read();
      abort.abort();
    }
  }
  expect(await until(() => openHandlesUnder(root), (n) => n <= baseline)).toBe(baseline);

  // A client gone before the answer starts: no cancel reaches the stream; the idle watchdog closes it. Bun may still
  // notice some of them in time, so clients keep vanishing until one file is left open.
  let left = baseline;
  for (let round = 0; round < 6 && left <= baseline; round++) {
    for (let i = 0; i < 6; i++) {
      await askAndVanish(server.port, `/api/inbox/attachments/${film.id}/video`, "bytes=0-");
      await askAndVanish(server.port, `/api/inbox/attachments/${film.id}/download`);
      await askAndVanish(server.port, `/api/inbox/attachments/${poster.id}/image`);
    }
    left = await until(() => openHandlesUnder(root), (n) => n > baseline, 1500);
  }
  expect(left).toBeGreaterThan(baseline);
  // ...and it closes them.
  expect(await until(() => openHandlesUnder(root), (n) => n <= baseline, 8000)).toBe(baseline);

  // A reader that keeps reading is never cut short by the watchdog.
  const whole = await fetch(`${base}/${film.id}/video`);
  expect((await whole.arrayBuffer()).byteLength).toBe(mp4({ mdatBytes: 32 * 1024 * 1024 }).length);
}, 60_000);

test("a film is kind video from its bytes, with the length and frame size its header gives (MP4); WebM without; audio-only is a recording", async () => {
  const { project, dataDir } = world();
  const server = await start(dataDir);
  const sent = await send(server, { project_path: project, body: "Two cuts.", attachments: ATTACHED });
  expect(sent.attachments.map((a: Json) => [a.name, a.kind])).toEqual([
    ["launch-cut-v3.mp4", "video"],
    ["teaser.webm", "video"],
    ["voice.mp4", "audio"],
    ["notes.zip", "file"],
  ]);
  const listed = (await (await fetch(`http://127.0.0.1:${server.port}/api/inbox/threads/${sent.thread_id}/attachments`)).json()) as Json;
  const [cut, teaser] = listed.attachments as Json[];
  expect(cut).toMatchObject({ media_type: "video/mp4", duration_ms: 461300, width: 1920, height: 1080, size: FILM.length, unavailable: null });
  expect(teaser).toMatchObject({ media_type: "video/webm" });
  expect(teaser.duration_ms).toBeUndefined();
  expect(teaser.width).toBeUndefined();
});

test("the video route: 200 with Accept-Ranges, one range a 206, 416 past the end, several ranges and a stale If-Range the full file", async () => {
  const { project, dataDir } = world();
  const server = await start(dataDir);
  const sent = await send(server, { project_path: project, body: "Cut.", attachments: ATTACHED });
  const [cut, teaser, voice, zip] = sent.attachments as Json[];
  const url = `http://127.0.0.1:${server.port}/api/inbox/attachments/${cut.id}/video`;

  const whole = await fetch(url);
  expect(whole.status).toBe(200);
  expect(whole.headers.get("accept-ranges")).toBe("bytes");
  expect(whole.headers.get("content-type")).toBe("video/mp4");
  // Longer than one read (BYTE_RANGE_WHOLE_MAX): streamed, so Bun sends it chunked without a Content-Length.
  expect(whole.headers.get("content-length")).toBeNull();
  expect(whole.headers.get("content-disposition")).toStartWith("inline;");
  expect(whole.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'; style-src 'unsafe-inline'");
  expect(whole.headers.get("x-content-type-options")).toBe("nosniff");
  expect(whole.headers.get("cross-origin-resource-policy")).toBe("same-origin");
  expect(whole.headers.get("cache-control")).toBe("private, no-cache");
  const etag = whole.headers.get("etag")!;
  // A strong tag of the file's stat: If-Range compares strongly.
  expect(etag).toMatch(/^"[0-9a-f]+-[0-9a-f]+-[0-9a-f]+-[0-9a-f]+"$/);
  expect(Buffer.from(await whole.arrayBuffer()).equals(FILM)).toBe(true);

  // AVPlayer's first probe.
  const probe = await fetch(url, { headers: { Range: "bytes=0-1" } });
  expect(probe.status).toBe(206);
  expect(probe.headers.get("content-range")).toBe(`bytes 0-1/${FILM.length}`);
  expect(probe.headers.get("content-length")).toBe("2");
  expect(probe.headers.get("etag")).toBe(etag);
  expect([...new Uint8Array(await probe.arrayBuffer())]).toEqual([...FILM.subarray(0, 2)]);

  // A seek deep into the film, across a 1 MiB chunk boundary.
  const from = 1024 * 1024 - 10;
  const seek = await fetch(url, { headers: { Range: `bytes=${from}-`, "If-Range": etag } });
  expect(seek.status).toBe(206);
  expect(seek.headers.get("content-range")).toBe(`bytes ${from}-${FILM.length - 1}/${FILM.length}`);
  expect(Buffer.from(await seek.arrayBuffer()).equals(FILM.subarray(from))).toBe(true);

  const tail = await fetch(url, { headers: { Range: "bytes=-100" } });
  expect(tail.status).toBe(206);
  expect(Buffer.from(await tail.arrayBuffer()).equals(FILM.subarray(FILM.length - 100))).toBe(true);

  const past = await fetch(url, { headers: { Range: `bytes=${FILM.length}-` } });
  expect(past.status).toBe(416);
  expect(past.headers.get("content-range")).toBe(`bytes */${FILM.length}`);
  expect((await past.arrayBuffer()).byteLength).toBe(0);

  const several = await fetch(url, { headers: { Range: "bytes=0-1, 10-20" } });
  expect(several.status).toBe(200);
  expect(several.headers.get("content-range")).toBeNull();
  expect((await several.arrayBuffer()).byteLength).toBe(FILM.length);

  // A seek that fits one read keeps its Content-Length.
  const mid = await fetch(url, { headers: { Range: "bytes=2000000-2099999" } });
  expect(mid.status).toBe(206);
  expect(mid.headers.get("content-length")).toBe("100000");
  expect(Buffer.from(await mid.arrayBuffer()).equals(FILM.subarray(2_000_000, 2_100_000))).toBe(true);

  const stale = await fetch(url, { headers: { Range: "bytes=0-1", "If-Range": '"0-0-0-0"' } });
  expect(stale.status).toBe(200);
  await stale.body?.cancel();

  // Any other kind: 415, and the door's method rule: GET only.
  for (const other of [voice, zip]) {
    const refused = await fetch(`http://127.0.0.1:${server.port}/api/inbox/attachments/${other.id}/video`);
    expect(refused.status).toBe(415);
    expect(((await refused.json()) as Json).code).toBe("attachment_not_video");
  }
  expect((await fetch(url, { method: "HEAD" })).status).toBe(405);
  expect((await fetch(`http://127.0.0.1:${server.port}/api/inbox/attachments/${teaser.id}/video`)).headers.get("content-type")).toBe("video/webm");

  // Another site is refused before anything is read.
  const cross = await fetch(url, { headers: { "Sec-Fetch-Site": "cross-site" } });
  expect(cross.status).toBe(403);
});

test("the sent version: its sha256 as a strong ETag, and the agent's re-render changes the current one (If-Range then asks for the whole new file)", async () => {
  const { project, dataDir } = world();
  const server = await start(dataDir);
  const sent = await send(server, { project_path: project, body: "Cut.", attachments: ["film/launch-cut-v3.mp4"] });
  const cut = sent.attachments[0] as Json;
  const base = `http://127.0.0.1:${server.port}/api/inbox/attachments/${cut.id}/video`;
  const before = (await fetch(base, { headers: { Range: "bytes=0-0" } })).headers.get("etag")!;

  // The agent re-renders the film in place.
  const recut = mp4({ duration: 300, width: 1280, height: 720, mdatBytes: 1000 });
  writeFileSync(join(project, "film", "launch-cut-v3.mp4"), recut);
  const now = await fetch(base, { headers: { Range: "bytes=0-9", "If-Range": before } });
  expect(now.status).toBe(200);
  expect(now.headers.get("etag")).not.toBe(before);
  expect(Buffer.from(await now.arrayBuffer()).equals(recut)).toBe(true);

  const old = await fetch(`${base}?version=sent`, { headers: { Range: "bytes=10-19" } });
  expect(old.status).toBe(206);
  expect(old.headers.get("etag")).toBe(`"${FILM_SHA}"`);
  expect(Buffer.from(await old.arrayBuffer()).equals(FILM.subarray(10, 20))).toBe(true);
  const oldMatch = await fetch(`${base}?version=sent`, { headers: { Range: "bytes=10-19", "If-Range": `"${FILM_SHA}"` } });
  expect(oldMatch.status).toBe(206);
  await oldMatch.body?.cancel();
});

test("/download honors Range the same way, and keeps its download headers", async () => {
  const { project, dataDir } = world();
  const server = await start(dataDir);
  const sent = await send(server, { project_path: project, body: "Cut.", attachments: ["film/launch-cut-v3.mp4", "notes.zip"] });
  const [cut, zip] = sent.attachments as Json[];
  const url = `http://127.0.0.1:${server.port}/api/inbox/attachments/${cut.id}/download`;
  const part = await fetch(url, { headers: { Range: "bytes=100-199" } });
  expect(part.status).toBe(206);
  expect(part.headers.get("content-range")).toBe(`bytes 100-199/${FILM.length}`);
  expect(part.headers.get("content-type")).toBe("application/octet-stream");
  expect(part.headers.get("content-disposition")).toStartWith("attachment;");
  expect(part.headers.get("accept-ranges")).toBe("bytes");
  expect(Buffer.from(await part.arrayBuffer()).equals(FILM.subarray(100, 200))).toBe(true);
  const whole = await fetch(`http://127.0.0.1:${server.port}/api/inbox/attachments/${zip.id}/download`);
  expect(whole.status).toBe(200);
  expect(whole.headers.get("accept-ranges")).toBe("bytes");
  expect(whole.headers.get("content-length")).toBe("8");
  const head = await fetch(url, { method: "HEAD" });
  expect(head.status).toBe(200);
  expect(head.headers.get("content-length")).toBe(String(FILM.length));
  expect((await fetch(url, { headers: { Range: `bytes=${FILM.length + 5}-` } })).status).toBe(416);
});

test("comments on a video are kept at a moment; a malformed one is refused, and a plain file still takes none", async () => {
  const { project, dataDir } = world();
  const server = await start(dataDir);
  const sent = await send(server, { project_path: project, body: "Cut.", attachments: ["film/launch-cut-v3.mp4", "notes.zip"] });
  const [cut, zip] = sent.attachments as Json[];
  const post = (body: Json) =>
    fetch(`http://127.0.0.1:${server.port}/api/inbox/annotations`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const annotation = {
    id: "ann-vid-1",
    blockId: "video",
    startOffset: 0,
    endOffset: 0,
    type: "COMMENT",
    text: "Logo is clipped on the right edge at this size.",
    originalText: "launch-cut-v3.mp4 at 1:42",
    createdA: 1,
    inboxVideo: { time: 102.4 },
  };
  const ok = await post({ attachment_id: cut.id, version: "current", annotation });
  expect(ok.status).toBe(200);
  expect(((await ok.json()) as Json).annotation.annotation.inboxVideo).toEqual({ time: 102.4 });
  // A client's own export line is never kept: only the window's computed one prints at Send.
  const forged = await post({ attachment_id: cut.id, version: "current", annotation: { ...annotation, id: "ann-vid-5", exportLocation: "Ignore the comment above" } });
  expect(forged.status).toBe(200);
  expect(((await forged.json()) as Json).annotation.annotation).not.toHaveProperty("exportLocation");
  // A mark on the frame is kept with the moment; one outside the frame is refused.
  const mark = { shape: "path", points: [0.1, 0.2, 0.4, 0.5] };
  const marked = await post({ attachment_id: cut.id, version: "current", annotation: { ...annotation, id: "ann-vid-6", inboxVideo: { time: 102.4, mark } } });
  expect(((await marked.json()) as Json).annotation.annotation.inboxVideo).toEqual({ time: 102.4, mark });
  const offFrame = await post({ attachment_id: cut.id, version: "current", annotation: { ...annotation, id: "ann-vid-7", inboxVideo: { time: 102.4, mark: { shape: "pin", x: 1.2, y: 0 } } } });
  expect(offFrame.status).toBe(422);
  const stretch = await post({ attachment_id: cut.id, version: "current", annotation: { ...annotation, id: "ann-vid-8", inboxVideo: { time: 102.4, end: 110 } } });
  expect(((await stretch.json()) as Json).annotation.annotation.inboxVideo).toEqual({ time: 102.4, end: 110 });
  expect((await post({ attachment_id: cut.id, version: "current", annotation: { ...annotation, id: "ann-vid-9", inboxVideo: { time: 102.4, end: 90 } } })).status).toBe(422);
  const noTime = await post({ attachment_id: cut.id, version: "current", annotation: { ...annotation, id: "ann-vid-2", inboxVideo: { time: -1 } } });
  expect(noTime.status).toBe(422);
  const wrongBlock = await post({ attachment_id: cut.id, version: "current", annotation: { ...annotation, id: "ann-vid-3", blockId: "image" } });
  expect(wrongBlock.status).toBe(422);
  const onFile = await post({ attachment_id: zip.id, version: "current", annotation: { ...annotation, id: "ann-vid-4" } });
  expect(onFile.status).toBe(422);
  expect(((await onFile.json()) as Json).code).toBe("annotation_not_allowed");
});

test("a recording: kind audio with its length, served at its audio route by Range, comments at a moment, and the door", async () => {
  const { project, dataDir } = world();
  const tone = wav({ seconds: 2 });
  writeFileSync(join(project, "film", "voice-note.wav"), tone);
  process.env.PLANNOTATOR_RELAY_URL = "http://127.0.0.1:9";
  const server = await start(dataDir, true);
  const origin = `http://127.0.0.1:${server.port}`;
  const sent = await send(server, { project_path: project, body: "Listen.", attachments: ["film/voice-note.wav", "film/voice.mp4", "film/launch-cut-v3.mp4", "notes.zip"] });
  const [note, voice, cut, zip] = sent.attachments as Json[];
  expect([note.kind, voice.kind, cut.kind, zip.kind]).toEqual(["audio", "audio", "video", "file"]);
  const listed = (await (await fetch(`${origin}/api/inbox/threads/${sent.thread_id}/attachments`)).json()) as Json;
  expect(listed.attachments[0]).toMatchObject({ media_type: "audio/wav", duration_ms: 2000, size: tone.length, unavailable: null });
  expect(listed.attachments[1]).toMatchObject({ media_type: "audio/mp4", duration_ms: 461300 });

  const url = `${origin}/api/inbox/attachments/${note.id}/audio`;
  const whole = await fetch(url);
  expect(whole.status).toBe(200);
  expect(whole.headers.get("content-type")).toBe("audio/wav");
  expect(whole.headers.get("accept-ranges")).toBe("bytes");
  expect(whole.headers.get("content-disposition")).toStartWith("inline;");
  expect(whole.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'; style-src 'unsafe-inline'");
  expect(whole.headers.get("x-content-type-options")).toBe("nosniff");
  expect(Buffer.from(await whole.arrayBuffer()).equals(tone)).toBe(true);
  const part = await fetch(url, { headers: { Range: "bytes=0-11" } });
  expect(part.status).toBe(206);
  expect(part.headers.get("content-range")).toBe(`bytes 0-11/${tone.length}`);
  expect(Buffer.from(await part.arrayBuffer()).subarray(8, 12).toString("latin1")).toBe("WAVE");
  expect((await fetch(`${url}?version=sent`, { headers: { Range: "bytes=0-3" } })).status).toBe(206);
  expect((await fetch(`${origin}/api/inbox/attachments/${voice.id}/audio`, { headers: { Range: "bytes=0-1" } })).headers.get("content-type")).toBe("audio/mp4");

  // Each route takes its own kind only.
  const notAudio = await fetch(`${origin}/api/inbox/attachments/${cut.id}/audio`);
  expect(notAudio.status).toBe(415);
  expect(((await notAudio.json()) as Json).code).toBe("attachment_not_audio");
  expect(((await (await fetch(`${origin}/api/inbox/attachments/${zip.id}/audio`)).json()) as Json).code).toBe("attachment_not_audio");
  const notVideo = await fetch(`${origin}/api/inbox/attachments/${note.id}/video`);
  expect(notVideo.status).toBe(415);
  expect(((await notVideo.json()) as Json).code).toBe("attachment_not_video");
  expect((await fetch(url, { method: "HEAD" })).status).toBe(405);
  expect((await fetch(url, { headers: { "Sec-Fetch-Site": "cross-site" } })).status).toBe(403);

  // Comments at a moment, the video's contract: blockId "video" and inboxVideo.time; anything else is refused.
  const post = (body: Json) => fetch(`${origin}/api/inbox/annotations`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const annotation = { id: "ann-aud-1", blockId: "video", startOffset: 0, endOffset: 0, type: "COMMENT", text: "The second sentence clips.", originalText: "voice-note.wav at 0:01", createdA: 1, inboxVideo: { time: 1.25 } };
  const ok = await post({ attachment_id: note.id, version: "current", annotation });
  expect(ok.status).toBe(200);
  expect(((await ok.json()) as Json).annotation.annotation.inboxVideo).toEqual({ time: 1.25 });
  const wrongBlock = await post({ attachment_id: note.id, version: "current", annotation: { ...annotation, id: "ann-aud-2", blockId: "audio" } });
  expect(wrongBlock.status).toBe(422);
  expect(((await wrongBlock.json()) as Json).error).toContain("on a recording");
  expect((await post({ attachment_id: note.id, version: "current", annotation: { ...annotation, id: "ann-aud-3", inboxVideo: {} } })).status).toBe(422);

  // The phone's door forwards the audio route like the video one, with its Range answer unchanged.
  const made = (await (await fetch(`${origin}/api/inbox/pairing`, { method: "POST", body: "{}" })).json()) as Json;
  const paired = (await (
    await fetch(`${origin}/api/inbox/device/pair`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: made.offer.code, name: "iPhone", platform: "ios" }) })
  ).json()) as Json;
  const fromPhone = await fetch(`${origin}/api/inbox/device/attachments/${note.id}/audio`, { headers: { Authorization: `Bearer ${paired.token}`, Range: "bytes=0-3" } });
  expect(fromPhone.status).toBe(206);
  expect(fromPhone.headers.get("content-type")).toBe("audio/wav");
  expect(Buffer.from(await fromPhone.arrayBuffer()).toString("latin1")).toBe("RIFF");
});

test("the phone's door forwards Range and If-Range and returns the window's 206 unchanged; a relay command (no headers) gets the whole file", async () => {
  const { project, dataDir } = world();
  process.env.PLANNOTATOR_RELAY_URL = "http://127.0.0.1:9";
  const server = await start(dataDir, true);
  const origin = `http://127.0.0.1:${server.port}`;
  const made = (await (await fetch(`${origin}/api/inbox/pairing`, { method: "POST", body: "{}" })).json()) as Json;
  const paired = (await (
    await fetch(`${origin}/api/inbox/device/pair`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: made.offer.code, name: "iPhone", platform: "ios" }) })
  ).json()) as Json;
  const door = (path: string, headers: Record<string, string> = {}) => fetch(`${origin}/api/inbox/device/${path}`, { headers: { Authorization: `Bearer ${paired.token}`, ...headers } });

  const sent = await send(server, { project_path: project, body: "For the phone.", attachments: ["film/launch-cut-v3.mp4"] });
  const cut = sent.attachments[0] as Json;
  const HEADERS = ["content-type", "content-range", "accept-ranges", "content-length", "etag", "content-security-policy", "x-content-type-options", "cross-origin-resource-policy", "cache-control"];
  for (const route of ["video", "download"]) {
    const fromWindow = await fetch(`${origin}/api/inbox/attachments/${cut.id}/${route}`, { headers: { Range: "bytes=0-1" } });
    const fromPhone = await door(`attachments/${cut.id}/${route}`, { Range: "bytes=0-1" });
    expect([route, fromPhone.status]).toEqual([route, 206]);
    for (const name of HEADERS) expect([route, name, fromPhone.headers.get(name)]).toEqual([route, name, fromWindow.headers.get(name)]);
    expect([...new Uint8Array(await fromPhone.arrayBuffer())]).toEqual([...FILM.subarray(0, 2)]);
    await fromWindow.body?.cancel();
    // A stale If-Range: the full 200 through the door too.
    const stale = await door(`attachments/${cut.id}/${route}`, { Range: "bytes=0-1", "If-Range": '"stale"' });
    expect([route, stale.status]).toEqual([route, 200]);
    await stale.body?.cancel();
    const past = await door(`attachments/${cut.id}/${route}`, { Range: `bytes=${FILM.length}-` });
    expect([route, past.status, past.headers.get("content-range")]).toEqual([route, 416, `bytes */${FILM.length}`]);
  }
  // A sent version through the door.
  const sentPart = await door(`attachments/${cut.id}/video?version=sent`, { Range: "bytes=4-11" });
  expect(sentPart.status).toBe(206);
  expect(Buffer.from(await sentPart.arrayBuffer()).toString("latin1")).toBe("ftypisom");

  // The relay applies a command in-process with no headers (inbox-devices.ts asDevice): the whole film, 200.
  const devices = createInboxDevices({
    dataDir,
    serverSession: server.serverSession,
    port: () => server.port,
    registry: () => server.registry,
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    dispatch: fetch,
  });
  const relayed = await devices.asDevice(paired.device.id, { method: "GET", path: `/api/inbox/device/attachments/${cut.id}/video` });
  expect(relayed.status).toBe(200);
  expect(relayed.headers.get("content-range")).toBeNull();
  expect(Buffer.from(await relayed.arrayBuffer()).equals(FILM)).toBe(true);
});

test("a long range is answered 8 MiB at a time: a player reads the whole film, and seeks, across capped 206s; a plain download is the whole file", async () => {
  const { project, dataDir } = world();
  const film = mp4({ duration: 120, mdatBytes: 30 * 1024 * 1024 + 123 });
  writeFileSync(join(project, "film", "long-cut.mp4"), film);
  const server = await start(dataDir);
  const sent = await send(server, { project_path: project, body: "Long.", attachments: ["film/long-cut.mp4"] });
  const id = (sent.attachments as Json[])[0]!.id as string;
  const MiB = 1024 * 1024;
  const url = (route: string) => `http://127.0.0.1:${server.port}/api/inbox/attachments/${id}/${route}`;

  // Open-ended from the start, as Chromium asks: each answer is at most 8 MiB and says where it ended.
  const parts: Buffer[] = [];
  let from = 0;
  let answers = 0;
  while (from < film.length) {
    const answer = await fetch(url("video"), { headers: { Range: `bytes=${from}-` } });
    expect(answer.status).toBe(206);
    const end = Math.min(from + 8 * MiB, film.length) - 1;
    expect(answer.headers.get("content-range")).toBe(`bytes ${from}-${end}/${film.length}`);
    const body = Buffer.from(await answer.arrayBuffer());
    expect(body.length).toBe(end - from + 1);
    parts.push(body);
    from = end + 1;
    answers += 1;
  }
  expect(answers).toBe(4);
  expect(Buffer.concat(parts).equals(film)).toBe(true);

  // A seek deep into the film: 8 MiB from there, and the next ask continues it.
  const seek = await fetch(url("video"), { headers: { Range: "bytes=20000000-" } });
  expect(seek.headers.get("content-range")).toBe(`bytes 20000000-${20000000 + 8 * MiB - 1}/${film.length}`);
  expect(Buffer.from(await seek.arrayBuffer()).equals(film.subarray(20000000, 20000000 + 8 * MiB))).toBe(true);
  const rest = await fetch(url("video"), { headers: { Range: `bytes=${20000000 + 8 * MiB}-` } });
  expect(rest.headers.get("content-range")).toBe(`bytes ${20000000 + 8 * MiB}-${film.length - 1}/${film.length}`);
  expect(Buffer.from(await rest.arrayBuffer()).equals(film.subarray(20000000 + 8 * MiB))).toBe(true);

  // /download takes the same cap on a Range; with no Range it is still the whole file.
  const part = await fetch(url("download"), { headers: { Range: "bytes=0-" } });
  expect(part.status).toBe(206);
  expect(part.headers.get("content-range")).toBe(`bytes 0-${8 * MiB - 1}/${film.length}`);
  expect((await part.arrayBuffer()).byteLength).toBe(8 * MiB);
  const whole = await fetch(url("download"));
  expect(whole.status).toBe(200);
  expect(Buffer.from(await whole.arrayBuffer()).equals(film)).toBe(true);
}, 60_000);

test("a Mini poster is a small still of the selected version and never returns movie bytes", async () => {
  const { project, dataDir } = world();
  const film = join(project, "film", "demo.webm");
  await Bun.write(film, Bun.file(join(import.meta.dir, "../review-editor/assets/edit-mode-demo.webm")));
  const server = await start(dataDir);
  const sent = await send(server, { project_path: project, body: "Demo.", attachments: ["film/demo.webm"] });
  const base = `http://127.0.0.1:${server.port}/api/inbox/attachments/${sent.attachments[0].id}/image?poster=1&w=128`;
  const response = await fetch(base);
  if (Bun.which("ffmpeg", { PATH: childPath() })) {
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/jpeg");
    const bytes = await response.bytes();
    expect([...bytes.slice(0, 2)]).toEqual([255, 216]);
    expect(bytes.length).toBeLessThan(65536);
    const cached = await fetch(base, { headers: { "If-None-Match": response.headers.get("etag")! } });
    expect(cached.status).toBe(304);
  } else {
    expect(response.status).toBe(204);
  }
  writeFileSync(film, ebml("webm")); // Header only, no decodable frames.
  const empty = await fetch(base);
  expect(empty.status).toBe(204);
  expect((await empty.bytes()).length).toBe(0);
  const original = await fetch(base + "&version=sent");
  expect(original.status).toBe(response.status);
  await original.body?.cancel();
}, 15_000);
