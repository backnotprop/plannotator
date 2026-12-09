/**
 * A reply's "Start a new one" (packages/server/inbox-reply-add-launch.ts) on a real launch engine and store over a temp
 * data dir, with the engine's fake host (fake-launch-host.ts): the reply route's three steps (`prepare`, the store's
 * `sendReply`, `settle`), as inbox.ts runs them for a window's press. `turns`: the fake host hands the first message
 * over itself, as T3 Code does (`startsWithTurn`), and keeps each one it was handed; `firstTurn` builds it, as
 * inbox.ts's does. Nothing here starts an Inbox, reads the real home or opens a browser.
 */
import { expect } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxLaunchAgent, InboxMessage } from "@plannotator/core/inbox-types";
import { InboxStore } from "../../packages/shared/inbox/store";
import type { LaunchHost } from "../../packages/server/inbox-launch-host";
import { createInboxLaunch } from "../../packages/server/inbox-launch";
import { createInboxReplyAddLaunch } from "../../packages/server/inbox-reply-add-launch";
import { createInboxReplyLaunch } from "../../packages/server/inbox-reply-launch";
import { FAKE, fakeLaunchHost } from "./fake-launch-host";

const restore: (() => void)[] = [];
/** Each test's `afterEach`: the env and the temp folders as they were. */
export function cleanUp() {
  for (const undo of restore.splice(0).reverse()) undo();
}

function setEnv(name: string, value: string) {
  const before = process.env[name];
  process.env[name] = value;
  restore.push(() => {
    if (before === undefined) delete process.env[name];
    else process.env[name] = before;
  });
}

/** A window's press here: what inbox.ts passes for a Send from this computer's own window. */
export const WINDOW_PRESS = { window: true, owner: true };

export function replyAddLaunchWorld(options: { turns?: boolean; firstTurn?: (store: InboxStore) => (root: InboxMessage) => string; agent?: InboxLaunchAgent } = {}) {
  const root = mkdtempSync(join(tmpdir(), "plannotator-reply-add-launch-"));
  restore.push(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, "data");
  const home = join(root, "home");
  const folder = join(root, "harbor");
  const other = join(root, "fern-api");
  for (const dir of [dataDir, home, folder, other]) mkdirSync(dir, { recursive: true });
  setEnv("PLANNOTATOR_DATA_DIR", dataDir);
  setEnv("PLANNOTATOR_TEST_SANDBOX", "1");
  const config = (enabled: boolean) => writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled } }));
  config(true);
  const clock = { now: Date.parse("2026-12-09T12:00:00.000Z") };
  const store = InboxStore.open(dataDir, { now: () => new Date(clock.now) });
  const project = store.ensureProject({ name: "harbor", root: folder });
  const elsewhere = store.ensureProject({ name: "fern-api", root: other });
  const fake = fakeLaunchHost(options.agent ? { agent: options.agent } : {});
  const turns: (string | undefined)[] = [];
  const host: LaunchHost = options.turns
    ? {
        ...fake.host,
        startsWithTurn: true,
        start: (launch, input) => {
          turns.push(input.firstTurn);
          return fake.host.start(launch, input);
        },
      }
    : fake.host;
  const launch = createInboxLaunch({
    store,
    live: { runStateOf: () => null },
    dataDir,
    serverSession: "srv",
    homeDir: home,
    platform: "darwin",
    loginEnv: async () => ({ HOME: home, PATH: "" }),
    ownEnv: () => ({ HOME: home, PATH: "" }),
    installDirs: [],
    displayFolder: (path) => path,
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
    onChange: () => {},
    selfCommand: ["plannotator"],
    hosts: () => [host],
    now: () => clock.now,
    processListing: async () => "",
    ...(options.firstTurn ? { firstTurn: options.firstTurn(store) } : {}),
  });
  restore.push(() => launch.stop());
  // The session that asked is still running.
  const liveSessions = new Set<string>(["ses-asker"]);
  const resolveProject = async () => project;
  const replyLaunch = createInboxReplyLaunch({ store, launch, live: { askerLive: (session) => liveSessions.has(session) }, resolveProject });
  const addLaunch = createInboxReplyAddLaunch({ store, launch, resolveProject });
  const asked = store.sendMessage({
    project_id: project.id,
    author: { kind: "agent", host: "claude-code", session: "ses-asker", name: "Claude Code" },
    body: "Drop the old retry_count column now, or after one release?",
    subject: "Retry queue for webhook deliveries",
    wakes: true,
    idempotency_key: "asked",
  }).message;
  /** The reply route's three steps, as inbox.ts runs them for a press in this computer's window. */
  const send = async (key: string, words: string, extra: Record<string, unknown> = {}, to: string = asked.id) => {
    const body = { idempotency_key: key, words, add_launch: { agent: options.agent ?? FAKE, label: "Fake Agent (harbor)" }, ...extra };
    const added = await addLaunch.prepare(to, body, null, WINDOW_PRESS);
    const result = store.sendReply(to, { words, idempotency_key: key, ...(added ? { add_launch: added.input } : {}) });
    addLaunch.settle(added, { message: result.reply, replayed: result.replayed });
    return result;
  };
  return { store, clock, project, elsewhere, fake, launch, asked, send, config, addLaunch, replyLaunch, turns, dataDir };
}

export async function until(check: () => boolean) {
  for (let i = 0; i < 200 && !check(); i++) await Bun.sleep(5);
  expect(check()).toBe(true);
}

export const starts = (calls: string[]) => calls.filter((call) => call.startsWith("start "));
