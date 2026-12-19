/**
 * The rolling lines of a Claude Code session the Inbox started (inbox-launch.md, "The rolling lines"), on a real
 * launch engine and store over a temp data dir, with the engine's fake host standing in for Claude Code. The session's
 * plugin is told to send its steps only when the Inbox started it (`claudeLaunchOf`, read for `steps_wanted` and for a
 * `steps` event), its steps reach the launch's steps route, and they go when the launch is deleted.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxRunSteps } from "@plannotator/core/inbox-run-steps";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { fakeLaunchHost } from "../../tests/helpers/fake-launch-host";
import { createInboxLaunch } from "./inbox-launch";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const restore: (() => void)[] = [];
afterEach(() => {
  for (const undo of restore.splice(0).reverse()) undo();
});

function setEnv(name: string, value: string) {
  const before = process.env[name];
  process.env[name] = value;
  restore.push(() => {
    if (before === undefined) delete process.env[name];
    else process.env[name] = before;
  });
}

async function until(check: () => boolean) {
  for (let i = 0; i < 200 && !check(); i++) await Bun.sleep(5);
  expect(check()).toBe(true);
}

test("a Claude Code session the Inbox started sends its steps to its launch's lines; no other session's are kept; Delete forgets them", async () => {
  const root = mkdtempSync(join(tmpdir(), "plannotator-run-steps-claude-"));
  restore.push(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, "data");
  const home = join(root, "home");
  const folder = join(root, "ledger");
  for (const dir of [dataDir, home, folder]) mkdirSync(dir, { recursive: true });
  setEnv("PLANNOTATOR_DATA_DIR", dataDir);
  setEnv("PLANNOTATOR_TEST_SANDBOX", "1");
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
  const store = InboxStore.open(dataDir);
  const project = store.ensureProject({ name: "ledger", root: folder });
  const fake = fakeLaunchHost({ agent: "claude-code" });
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
    hosts: () => [fake.host],
    processListing: async () => "",
  });
  restore.push(() => launch.stop());
  const target = launch.target({ launch: { agent: "claude-code", project_id: project.id } })!;
  const prepared = await launch.prepare(target, { name: "Ledger", body: "Retry the nightly sync.", resolveProject: async () => project });
  const first = store.startPersonThread({ project_id: project.id, body: "Retry the nightly sync.", to: prepared.to, idempotency_key: "send-1", thread_name: "Ledger", launch: prepared.launch }).message;
  launch.begin(first);
  await until(() => !!store.message(first.id)?.launch?.session_ref);
  const launchId = store.message(first.id)!.launch!.id;
  const session = store.message(first.id)!.to!.session;
  const read = async () =>
    ((await (await launch.route(new Request(`http://127.0.0.1/api/inbox/launch/${launchId}/steps`, { headers: { Host: "127.0.0.1" } }), `/api/inbox/launch/${launchId}/steps`, "local"))!.json()) as { steps: InboxRunSteps | null }).steps;

  // Asked of this session only: another one (the person's own Claude Code) is never told to send its steps.
  expect(launch.claudeLaunchOf(session)).toBe(launchId);
  expect(launch.claudeLaunchOf("ses-somebody-else")).toBeNull();
  expect(await read()).toBeNull();

  launch.claudeSteps(launchId, [{ kind: "turn_start" }, { kind: "tool", id: "toolu_1", name: "Read" }, { kind: "tool", id: "toolu_1", name: "Read", input: { file_path: "/w/sync.ts" } }]);
  await Bun.sleep(300);
  expect((await read())!.steps.map((step) => step.label)).toEqual(["Read sync.ts"]);

  // Deleted: the session is no longer the Inbox's, and its lines are gone.
  const deleted = await launch.route(
    new Request(`http://127.0.0.1/api/inbox/launch/${launchId}/delete`, { method: "POST", headers: { Origin: "http://127.0.0.1", Host: "127.0.0.1" }, body: JSON.stringify({ serverSession: "srv" }) }),
    `/api/inbox/launch/${launchId}/delete`,
    "local",
  );
  expect(deleted!.status).toBe(200);
  expect(launch.claudeLaunchOf(session)).toBeNull();
  expect(await read()).toBeNull();
});
