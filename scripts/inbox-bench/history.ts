// Open, reopen and switch threads over a large made-up history. See README.md ("History benchmark").
// Linux on boat only (offload); never on a person's computer: it starts a browser.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { getPlannotatorDataDir } from "../../packages/shared/data-dir";
import { NO_BROWSER } from "../../tests/helpers/no-browser";
import { refuseRealDataDir } from "../../tests/helpers/real-data-dir";
import { markTourDecided } from "../../tests/helpers/tour-decided";

/** Threads switched between: opened once (unseen), then again (seen). */
const PROBES = 6;
/** Threads opened only after the reopen, never before. */
const UNSEEN_AFTER = 3;
const LONG_MESSAGES = Number(process.env.BENCH_LONG || 1200);
const PICTURES = 6;

/** A noise PNG (does not compress): about width × height × 3 bytes. */
function noisePng(width: number, height: number, seed: number): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc((width * 3 + 1) * height);
  let s = seed >>> 0;
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    raw[row] = 0;
    for (let i = 1; i <= width * 3; i++) {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      // Soft bands plus noise: a screenshot-sized picture that does not compress much.
      raw[row + i] = ((s >>> 24) & 0x3f) + (((y >> 5) * 37 + i) & 0xbf);
    }
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 1 })), chunk("IEND", Buffer.alloc(0))]);
}

async function run(size: string) {
  const dataDir = getPlannotatorDataDir();
  if (dataDir !== join(process.env.HOME!, "data")) throw new Error("Expected scratch data directory");
  refuseRealDataDir(dataDir, "inbox-bench/history");
  const { seedInboxSearchWorld, WORST_CASE } = await import("../inbox-large-store");
  const { startInboxServer } = await import("../../packages/server/inbox");
  const htmlContent = await Bun.file("apps/inbox/dist/index.html").text();
  markTourDecided(dataDir);
  // BENCH_VIEW=list: the Inbox starts on Simple list (`inboxListStart`, which a release build stamps at its first start).
  if (process.env.BENCH_VIEW === "list") (await import("../../packages/shared/config")).saveConfig({ inboxListStart: "list" });
  const seeded = Date.now();
  // BENCH_THREADS=50: an ordinary Inbox (plus the harbor threads below), to check a change does not slow a small one.
  const threads = Number(process.env.BENCH_THREADS || 0);
  const shape = threads > 0 ? { threads, messages: threads * 8, projects: Math.max(2, Math.round(threads / 25)), textBytes: threads * 16 * 1024 }
    : process.env.BENCH_SMALL ? { threads: 300, messages: 2000, projects: 8, textBytes: 4 * 1024 * 1024 } : WORST_CASE;
  const { store } = seedInboxSearchWorld(dataDir, shape);
  const root = join(dataDir, "harbor");
  mkdirSync(root, { recursive: true });
  const project = store.ensureProject({ name: "harbor", root });
  const author = (i: number) => ({ kind: "agent", host: "pi", session: "probe-" + i, name: null }) as const;
  const paragraph = (i: number, m: number) =>
    "Checked **step " + m + "** of change " + i + ". The preview builds, the layout holds at both widths, and the copy reads the same as the approved mock.\n\n" +
    "- Ran the suite on boat: green.\n- Looked at the phone size: no overflow.\n\nNext I check the empty state and the long-name case.";
  /** The last message asks a question: the row stays under "Waiting on you" once read, so it is still drawn after a reopen. */
  const asking = (i: number, m: number, of: number) => paragraph(i, m) + (m === of ? "\n\n:::question\nShip change " + i + " as it is?\n\n- [ ] Yes\n- [ ] After the phone check\n:::" : "");
  function thread(i: number, title: string, messages: number, body = paragraph) {
    let id: string | null = null;
    for (let m = 1; m <= messages; m++) {
      const { message } = store.sendMessage({ author: author(i), project_id: project.id, subject: id ? null : title, reply_to: id, thread: null, body: body(i, m) });
      id ??= message.id;
    }
    return id!;
  }
  // Oldest first: the last written is the top of its group.
  const long = thread(100, "Long thread: release desk", LONG_MESSAGES);
  const pictureDir = join(dataDir, "pictures");
  mkdirSync(pictureDir, { recursive: true });
  const pictureFiles = Array.from({ length: PICTURES }, (_, k) => {
    const file = join(pictureDir, "shot-" + k + ".png");
    writeFileSync(file, noisePng(1700, 1500, k + 1));
    return file;
  });
  const pictures = thread(101, "Pictures: layout check", PICTURES, (_i, m) => "Screenshot " + m + " of the layout.\n\n![screen " + m + "](" + pictureFiles[m - 1] + ")" + (m === PICTURES ? "\n\n:::question\nDo the screens look right?\n\n- [ ] Yes\n- [ ] No\n:::" : ""));
  const unseenAfter = Array.from({ length: UNSEEN_AFTER }, (_, k) => thread(200 + k, "Later change " + (k + 1), 12));
  const probes = Array.from({ length: PROBES }, (_, k) => thread(k + 1, "Change " + (k + 1) + ": review", 12, (i, m) => asking(i, m, 12)));
  // BENCH_CHAT=1000 (or 1000:200, the last 200 not seen yet): one coordinator chat of that many reports per open (README.md).
  const [chatSize = 0, chatNew = 0] = (process.env.BENCH_CHAT || "").split(":").map(Number);
  const chats: { thread: string; coordinator: string }[] = [];
  if (chatSize) {
    const report = (m: number) => paragraph(300, m) + "\n\n```ts\nexport const step" + m + " = await check(" + m + ", { widths: [390, 1440] });\n```\n\n| Check | Result |\n|---|---|\n| Phone | ok |\n| Desktop | ok |";
    for (const k of [0, 1, 2, 3]) {
      let id: string | null = null;
      let seen = 0;
      for (let m = 1; m <= chatSize; m++) {
        const { message } = store.sendMessage({ author: author(300 + k), project_id: project.id, subject: id ? null : "Release coordinator " + (k + 1), reply_to: id, thread: null, body: report(m) });
        id ??= message.id;
        if (m === chatSize - chatNew) seen = store.messageCursor(message.id)!;
      }
      chats.push({ thread: id!, coordinator: "coo_01KBZ0000000000000000000A" + "BCDE"[k] });
      if (chatNew) store.markSeen(id!, seen);
      else store.markSeen(id!);
    }
    writeFileSync(join(dataDir, "inbox", "coordinators.json"), JSON.stringify({ v: 1, coordinators: chats.map((chat, k) => ({
      id: chat.coordinator, thread_id: chat.thread, created_at: new Date().toISOString(), name: "Release coordinator " + (k + 1), managed: [], welcome: "done",
    })) }));
  }
  console.log("Seeded", size, "in", Date.now() - seeded, "ms");
  const server = await startInboxServer({ dataDir, htmlContent, phones: false, binaryPath: null });
  try {
    const origin = "http://127.0.0.1:" + server.port;
    // Capture the pictures before timing anything (the first read of their thread copies them in the background).
    for (let tries = 0; ; tries++) {
      const read = await (await fetch(origin + "/api/inbox/threads/" + pictures, { headers: { "Sec-Fetch-Site": "same-origin" } })).json();
      const captured = (read.messages ?? read.thread?.messages ?? []).filter((m: { inline_images?: unknown[] }) => m.inline_images?.length).length;
      if (captured === PICTURES) break;
      if (tries > 120) throw new Error("Pictures not captured: " + captured);
      await Bun.sleep(500);
    }
    const list = await (await fetch(origin + "/api/inbox/threads?archived=exclude&snoozed=exclude&machines=1")).text();
    const rows = (JSON.parse(list).sections as { threads: unknown[] }[]).flatMap((s) => s.threads).length;
    const longRead = await (await fetch(origin + "/api/inbox/threads/" + long, { headers: { "Sec-Fetch-Site": "same-origin" } })).text();
    console.log("Fixture ready", size, JSON.stringify({ rows, listBytes: list.length, longBytes: longRead.length }));
    const fixture = { size, origin, probes, unseenAfter, long, pictures, probeSessions: probes.map((_, k) => "probe-" + (k + 1)), rows, chats };
    const browser = Bun.spawn([process.env.BENCH_NODE!, "scripts/inbox-bench/history-window.ts"], {
      stdin: new TextEncoder().encode(JSON.stringify(fixture)), stdout: "inherit", stderr: "inherit", windowsHide: true,
    });
    if ((await browser.exited) !== 0) throw new Error("Failed " + size + " run");
  } finally {
    server.stop();
  }
}

if (import.meta.main) {
  if (process.platform !== "linux") throw new Error("Run on Linux with offload");
  if (process.argv[2] === "--sandbox") {
    if (process.env.PLANNOTATOR_TEST_SANDBOX !== process.env.HOME) throw new Error("Missing scratch home");
    await run(process.argv[3]!);
  } else {
    const node = Bun.which("node");
    if (!node) throw new Error("Node 24 required");
    for (const size of process.env.BENCH_SIZES?.split(",") ?? ["desktop"]) {
      const home = mkdtempSync(join(tmpdir(), "inbox-history-"));
      try {
        const child = Bun.spawn([process.execPath, import.meta.path, "--sandbox", size], {
          windowsHide: true, stdout: "inherit", stderr: "inherit",
          env: {
            HOME: home, PLANNOTATOR_TEST_SANDBOX: home, PATH: "/usr/bin:/bin", BENCH_NODE: node, PLANNOTATOR_DATA_DIR: join(home, "data"),
            PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, BENCH_LONG: process.env.BENCH_LONG ?? "", BENCH_SMALL: process.env.BENCH_SMALL ?? "", BENCH_THREADS: process.env.BENCH_THREADS ?? "", BENCH_FRAMES: process.env.BENCH_FRAMES ?? "", BENCH_VIEW: process.env.BENCH_VIEW ?? "", BENCH_CHAT: process.env.BENCH_CHAT ?? "",
            PLANNOTATOR_EXPERIMENTAL: process.env.BENCH_CHAT ? "coordinator" : "",
            BENCH_CPU: process.env.BENCH_CPU ?? "", BENCH_NET: process.env.BENCH_NET ?? "", BENCH_PROFILE: process.env.BENCH_PROFILE ?? "", BENCH_CONTEXTS: process.env.BENCH_CONTEXTS ?? "",
            PLANNOTATOR_INBOX_CONNECT: "0", PLANNOTATOR_INBOX_TAILSCALE: "0", PLANNOTATOR_INBOX_PHONES: "0",
            PLANNOTATOR_UPDATE_CHECK: "0", PLANNOTATOR_INBOX_NOTES: "0", NO_ANON_PING: "1",
            PLANNOTATOR_RELAY_URL: "http://127.0.0.1:9", PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH,
          },
        });
        if ((await child.exited) !== 0) process.exit(1);
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    }
  }
}
