/**
 * The lookup of what agents settled without asking (inbox-decided.ts), on two real Inboxes linked both ways. Starts two
 * Inboxes: CI runs it.
 *
 * What regresses if this fails: a linked computer's lines missing or not named by it; a computer that is away taking the
 * whole list with it; a person's own words, or an older page's lines, listed; another site reading the list.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitFor } from "../../tests/helpers/inbox-world";
import { startInboxServer, type InboxServer } from "./inbox";
import { ownDecided } from "./inbox-decided";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

type Json = Record<string, any>;
const envWas = { sandbox: process.env.PLANNOTATOR_TEST_SANDBOX, home: process.env.HOME };
let root = "";
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-decided-")));
  process.env.PLANNOTATOR_TEST_SANDBOX = root;
  process.env.HOME = join(root, "home");
  mkdirSync(process.env.HOME, { recursive: true });
});
afterAll(() => {
  for (const [name, was] of [["PLANNOTATOR_TEST_SANDBOX", envWas.sandbox], ["HOME", envWas.home]] as const) {
    if (was === undefined) delete process.env[name];
    else process.env[name] = was;
  }
  rmSync(root, { recursive: true, force: true });
});

test("each computer lists the other's lines by name, newest first, page by page, and its own while the other is away", async () => {
  const start = (name: string) => {
    const dataDir = join(root, name);
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(join(dataDir, "config.json"), "{}");
    return startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale: () => ({ status: 1, stdout: "", stderr: "" }) });
  };
  const studio = await start("studio");
  const laptop = await start("laptop");
  const at = (server: InboxServer) => `http://127.0.0.1:${server.port}`;
  const post = (url: string, body: Json) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const read = async (server: InboxServer, search = "?machines=1") => (await (await fetch(`${at(server)}/api/inbox/decided${search}`)).json()) as Json;
  const send = async (server: InboxServer, body: string) => {
    const project = server.store.ensureProject({ name: "shop", root: "/work/shop" });
    const { message } = server.store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "codex", session: "ses_a", name: null }, body, subject: "The week's tickets" });
    await Bun.sleep(3);
    return message;
  };
  try {
    const offered = (await (await post(`${at(laptop)}/api/inbox/machines/offer`, {})).json()) as Json;
    expect((await post(`${at(studio)}/api/inbox/machines/link`, { link: offered.link, address: at(laptop), back: at(studio) })).status).toBe(201);
    const first = await send(laptop, "Done.\n\nDecided: Moved 74 customers to an archive file.\nDecided: Dates read 20 December.");
    const query = { limit: 10, before: null, project: null, inbox: "all" as const };
    const rule = { text: "Keep a backup.", at: new Date().toISOString(), host: "codex", session: "ses_a" };
    const sources = () => ownDecided(laptop.store, query, [rule]).filter(entry => entry.rule);
    expect(sources()).toMatchObject([{ message_id: first.id, thread: { id: first.thread_id } }]);
    await send(laptop, "Nothing decided here.");
    // A session alone no longer identifies a thread. The rule stays in the shared list without a guessed link.
    expect(sources()).toEqual([]);
    laptop.store.sendReply(first.id, { words: "Decided: these are the person's own words.", questions: [], idempotency_key: "r1" } as never);
    await send(studio, "Decided: Kept the old header.");
    const texts = (answer: Json) => (answer.decided as Json[]).map((d) => d.text);
    await waitFor("Laptop's lines on Studio", async () => (await read(studio)).decided.length === 3, 15_000);
    const all = await read(studio);
    expect(texts(all)).toEqual(["Kept the old header.", "Moved 74 customers to an archive file.", "Dates read 20 December."]);
    const [own, far] = all.decided as Json[];
    expect(own!.machine).toBeUndefined();
    expect(typeof far!.machine).toBe("string");
    expect(far).toMatchObject({ message_id: first.id, thread: { id: first.thread_id, subject: "The week's tickets" }, project: { name: "shop" }, agent: { host: "codex" } });

    const page = await read(studio, "?machines=1&limit=1");
    expect([texts(page), page.more]).toEqual([["Kept the old header."], true]);
    expect(texts(await read(studio, `?machines=1&limit=1&before=${encodeURIComponent(page.decided[0].at)}`))).toEqual(["Moved 74 customers to an archive file.", "Dates read 20 December."]);

    expect((await fetch(`${at(studio)}/api/inbox/decided`, { headers: { Origin: "https://elsewhere.example" } })).status).toBe(403);
    laptop.stop();
    await waitFor("Studio alone", async () => (await read(studio)).away.length === 1, 15_000);
    expect(texts(await read(studio))).toEqual(["Kept the old header."]);
  } finally {
    studio.stop();
    laptop.stop();
  }
}, 60_000);
