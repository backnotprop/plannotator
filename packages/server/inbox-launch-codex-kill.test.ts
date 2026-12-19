/**
 * A real Inbox, killed hard (SIGKILL: no exit handler runs) while Codex holds a person's reply in memory, steered into
 * the running turn as Codex does today (tests/helpers/fake-codex-launch.ts `steer`). Only the claim on disk is left:
 * the next Inbox's start reads it, the reply waits again, and it is sent once. Against the fake `codex`, in a scratch
 * HOME and data dir, signalled only through tests/helpers/inbox-process.ts.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { stubbedAgentClis } from "../../tests/helpers/agent-cli-guard";
import { installFakeCodexLaunch } from "../../tests/helpers/fake-codex-launch";
import { removeStubbedHtml, stubHookDistHtml } from "../../tests/helpers/hook-dist-stub";
import { type InboxEntry, inboxEntryOf, mustSignalInbox, stopInboxesUnder, stopInboxesUnderWhenGone, stopProvenInboxes, waitGone } from "../../tests/helpers/inbox-process";
import { NO_BROWSER } from "../../tests/helpers/no-browser";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const entry = resolve(import.meta.dir, "../../apps/hook/server/index.ts");
const roots: string[] = [];
const started: { entry: InboxEntry; root: string }[] = [];
let stubs: string[] = [];
const ends: (() => void)[] = [];

beforeAll(() => {
  stubs = stubHookDistHtml();
});
afterAll(() => {
  removeStubbedHtml(stubs);
});
afterEach(async () => {
  await stopProvenInboxes(started.splice(0), { signal: "SIGKILL" });
  for (const end of ends.splice(0)) end();
  for (const root of roots.splice(0)) {
    await stopInboxesUnder(root);
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
const agents = stubbedAgentClis();

async function until<T>(what: string, check: () => T | null | undefined | false | Promise<T | null | undefined | false>, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await Bun.sleep(50);
  }
}

describe("a reply Codex holds in memory when the Inbox is killed", () => {
  test("SIGKILL with the reply steered into the running turn: the next start sends it once, and it is delivered", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-codex-kill-")));
    roots.push(root);
    stopInboxesUnderWhenGone(root);
    const dataDir = join(root, "data");
    const home = join(dataDir, "agents-home");
    mkdirSync(join(home, ".codex"), { recursive: true });
    writeFileSync(join(home, ".codex", "config.toml"), '[mcp_servers.plannotator-inbox]\ncommand = "plannotator"\nargs = ["inbox", "mcp"]\n');
    writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
    const fake = installFakeCodexLaunch(join(root, "codex"), { turnMs: 100, steer: true, holdSteer: true });
    ends.push(() => fake.endAll());
    const env = {
      ...agents.env,
      HOME: root,
      USERPROFILE: root,
      TMPDIR: tmpdir(),
      PLANNOTATOR_DATA_DIR: dataDir,
      PLANNOTATOR_TEST_LAUNCH_PATH: `${fake.bin}:/usr/bin:/bin`,
      PLANNOTATOR_BROWSER: NO_BROWSER,
      BROWSER: NO_BROWSER,
      PLANNOTATOR_RELAY_URL: "http://127.0.0.1:9",
      PLANNOTATOR_INBOX_CONNECT: "0",
      PLANNOTATOR_INBOX_PHONES: "0",
      PLANNOTATOR_UPDATE_CHECK: "0",
      NO_ANON_PING: "1",
    };
    const start = async () => {
      const proc = Bun.spawn([process.execPath, "run", entry, "inbox", "--background"], { cwd: root, env, stdout: "pipe", stderr: "pipe", stdin: "ignore" });
      const [, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
      expect(code, stderr).toBe(0);
      const named = inboxEntryOf(dataDir)!;
      started.push({ entry: named, root });
      const base = `http://127.0.0.1:${named.port}`;
      const post = async (path: string, body: object) => {
        const response = await fetch(`${base}${path}`, { method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify({ serverSession: named.serverSession, ...body }) });
        const text = await response.text();
        expect(response.status, text).toBe(200);
        return JSON.parse(text) as Record<string, any>;
      };
      return { named, post };
    };
    const words = "Then the tests.";
    const steeredIn = () => fake.began().filter((line) => line.text.includes(words)).length;
    const sent = () => fake.rpc("turn/start").filter((call) => JSON.stringify(call.params.input).includes(words)).length;
    const claimsOf = () => {
      const dir = join(dataDir, "inbox", "codex-queue");
      return existsSync(dir) ? readdirSync(dir).filter((name) => name.includes(".")).map((name) => join(dir, name, "queued.json")) : [];
    };

    const first = await start();
    const made = await first.post("/api/inbox/messages", { to: { launch: { agent: "codex", scratch: true } }, body: "A SLOW job.", idempotency_key: "kill-start", thread_name: "A SLOW job" });
    const rootId = made.message.id as string;
    await until("the slow turn runs", () => fake.began().some((line) => line.text.includes("A SLOW job.")));
    const replied = await first.post(`/api/inbox/messages/${rootId}/reply`, { words, idempotency_key: "kill-reply" });
    const replyId = (replied.reply ?? replied.message).id as string;
    await until("the reply steered into the running turn", () => sent() === 1);
    // On disk with the turn it was steered into, before Codex took it.
    const claim = await until("the claim on disk", () => claimsOf().find((file) => existsSync(file) && JSON.parse(readFileSync(file, "utf8")).launched === true));
    const turn = JSON.parse(readFileSync(claim, "utf8")).turn as string;
    expect(fake.began().find((line) => line.text.includes("A SLOW job."))!.id).toBe(turn);
    expect(steeredIn()).toBe(0);

    await mustSignalInbox(first.named, root, "SIGKILL");
    expect(await waitGone([first.named.pid], 5_000)).toEqual([]);
    for (const { pid } of fake.starts()) await until("its app-server ended with it", () => !fake.alive(pid));
    // Killed: no exit handler wrote the `again` marker; only the claim says Codex held it.
    expect(existsSync(claim)).toBe(true);
    expect(steeredIn()).toBe(0);

    fake.set({ turnMs: 100, steer: true });
    await start();
    await until("sent again by the next start and taken in", () => steeredIn() === 1, 30_000);
    await Bun.sleep(1_000);
    expect([steeredIn(), sent()]).toEqual([1, 2]);
    await stopProvenInboxes(started.splice(0));
    const store = InboxStore.open(dataDir);
    expect(store.message(replyId)!.delivery).toBeTruthy();
    expect(existsSync(claim)).toBe(false);
  }, 90_000);
});
