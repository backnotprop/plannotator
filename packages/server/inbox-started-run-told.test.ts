/**
 * The run line of an agent a reply started, in another agent's thread, on an open window: it reads the thread again only
 * when a frame names it (`event: deliveries`, `runs`). What regresses if this fails: a window that read the line in a
 * state no frame told ("working") keeps it after the agent went back to rest.
 */
import "../../tests/setup/sandbox-data-dir";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { FAKE, fakeLaunchHost } from "../../tests/helpers/fake-launch-host";
import { removeOnceFree } from "../../tests/helpers/fake-program";
import { waitFor } from "../../tests/helpers/inbox-world";
import { startInboxServer, type InboxServer } from "./inbox";

type Json = Record<string, any>;
const tailscale: TailscaleRunner = () => ({ status: 1, stdout: "", stderr: "tailscale: not here" });
const fake = fakeLaunchHost();
const abort = new AbortController();
let root = "";
let server: InboxServer;
let thread = "";
let session = "";
/** The window's copy of the line, and how often a frame named its thread. */
let held: string | null = null;
let told = 0;

const at = (path: string) => `http://127.0.0.1:${server.port}${path}`;
const line = async (): Promise<string | null> => {
  const read = (await (await fetch(at(`/api/inbox/threads/${thread}`))).json()) as Json;
  const run = (read.thread.messages as Json[]).find((m) => m.started_with)?.start_run;
  return run ? `${run.state} ${run.since}` : null;
};

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-started-run-told-")));
  mkdirSync(join(root, "harbor"));
  await Bun.write(join(root, "data", "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
  server = await startInboxServer({ dataDir: join(root, "data"), binaryPath: null, phones: false, tailscale, launchHosts: () => [fake.host] });
  const project = server.store.ensureProject({ name: "harbor", root: join(root, "harbor") });
  const asked = server.store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: "ses-asks", name: null }, body: "Ship it?" }).message;
  thread = asked.id;
  const sent = await fetch(at(`/api/inbox/messages/${asked.id}/reply`), {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: at("") },
    body: JSON.stringify({ serverSession: server.serverSession, words: "Yes. @New Fake Agent write the notes.", idempotency_key: "k", starts: [{ id: `new:${FAKE}:1`, label: "New Fake Agent", launch: { agent: FAKE, project_id: project.id } }], seen_through_seq: Number.MAX_SAFE_INTEGER }),
  });
  expect(sent.status).toBe(200);
  const started = () => server.store.thread(thread)!.messages.find((m) => m.launch?.session_ref);
  await waitFor("started", async () => !!started(), 30_000);
  session = started()!.to!.session;
  fake.poll(session, false, Date.now());
  const events = await fetch(at("/api/inbox/events?cursor=0&deliveries=1&moved=1"), { signal: abort.signal });
  void (async () => {
    let text = "";
    const decoder = new TextDecoder();
    for await (const chunk of events.body as unknown as AsyncIterable<Uint8Array>) {
      text += decoder.decode(chunk, { stream: true });
      for (let cut = text.indexOf("\n\n"); cut >= 0; cut = text.indexOf("\n\n")) {
        const data = /^event: deliveries\ndata: (.+)$/m.exec(text.slice(0, cut))?.[1];
        text = text.slice(cut + 2);
        if (!data || !(JSON.parse(data) as { runs?: string[] }).runs?.includes(thread)) continue;
        held = await line();
        told += 1;
      }
    }
  })().catch(() => {});
}, 60_000);
afterAll(async () => {
  abort.abort();
  server?.stop();
  await removeOnceFree(root);
});

/** No frame for longer than the watch's second. */
const quiet = async () => {
  for (let before = -1; before !== told; ) {
    before = told;
    await Bun.sleep(1_500);
  }
};

test("a line read while the agent worked is read again once it rests, though no frame said it worked", async () => {
  await quiet();
  for (let round = 0; round < 4; round++) {
    fake.poll(session, true, Date.now());
    held = await line();
    expect(held).toStartWith("working");
    fake.poll(session, false, Date.now());
    const rest = await line();
    expect(rest).not.toStartWith("working");
    await waitFor(`round ${round}: the line is at rest again`, async () => held === rest, 4_000);
    await quiet();
  }
}, 60_000);

test("however fast it moves, the window ends on the line as it is", async () => {
  for (let round = 0; round < 4; round++) {
    const busy = round % 2 === 0;
    for (let i = 0; i < 12; i++) {
      fake.poll(session, i % 2 === 0, Date.now());
      if (i % 3 === 0) held = await line();
      await Bun.sleep((i * 137 + round * 53) % 400);
    }
    fake.poll(session, busy, Date.now());
    const now = await line();
    await waitFor(`round ${round}: as it is`, async () => held === now, 4_000);
  }
}, 60_000);
