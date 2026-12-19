/**
 * A start nothing warmed (a routine's run: no `from`, no New message read ahead) is checked as the start will run: the
 * login shell read first, so a sign-in kept there counts; and an Inbox started over SSH says that cause for it too,
 * not a plain "isn't signed in", with this machine's name, since a routine's thread is read on every linked computer.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { FAKE, fakeLaunchHost } from "../../tests/helpers/fake-launch-host";
import type { LaunchAvailability, LaunchHost } from "./inbox-launch-host";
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

const SIGNED_OUT: LaunchAvailability = { ok: false, missing: false, reason: "Claude Code isn't signed in", code: "signed_out" };

function world(o: { host: (base: LaunchHost) => LaunchHost; login: Record<string, string>; startedOverSsh?: boolean }) {
  const root = mkdtempSync(join(tmpdir(), "plannotator-launch-routine-signin-"));
  restore.push(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, "data");
  const home = join(root, "home");
  const folder = join(root, "project");
  for (const dir of [dataDir, home, folder]) mkdirSync(dir, { recursive: true });
  setEnv("PLANNOTATOR_DATA_DIR", dataDir);
  setEnv("PLANNOTATOR_TEST_SANDBOX", "1");
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
  const store = InboxStore.open(dataDir);
  const project = store.ensureProject({ name: "project", root: folder });
  const host = o.host(fakeLaunchHost().host);
  const launch = createInboxLaunch({
    store,
    live: { runStateOf: () => null },
    dataDir,
    serverSession: "srv",
    homeDir: home,
    platform: "darwin",
    loginEnv: async () => ({ HOME: home, PATH: "", ...o.login }),
    ownEnv: () => ({ HOME: home, PATH: "" }),
    installDirs: [],
    displayFolder: (path) => path,
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
    onChange: () => {},
    selfCommand: ["plannotator"],
    hosts: () => [host],
    startedOverSsh: o.startedOverSsh,
    machineName: () => "Mini",
  });
  restore.push(() => launch.stop());
  // A routine's run: no `from`, and nothing read the login shell before it.
  const prepare = () => launch.prepare(launch.target({ launch: { agent: FAKE, project_id: project.id } })!, { name: "Daily", body: "Run it.", resolveProject: async () => project });
  return { prepare };
}

test("a sign-in only the login shell has (CLAUDE_CONFIG_DIR there) counts for a routine's first run", async () => {
  let shellSeen: Readonly<Record<string, string>> | null = null;
  const { prepare } = world({
    login: { CLAUDE_CONFIG_DIR: "/elsewhere/claude" },
    host: (base) => ({
      ...base,
      loginRead: (login) => void (shellSeen = login),
      available: async () => (shellSeen?.CLAUDE_CONFIG_DIR ? { ok: true, version: "1.0.0" } : SIGNED_OUT),
    }),
  });
  const prepared = await prepare();
  expect(prepared.launch.agent).toBe(FAKE);
});

test("started over SSH: a routine's refusal carries the SSH cause and this machine's name, as a linked machine's start does", async () => {
  const { prepare } = world({ login: {}, startedOverSsh: true, host: (base) => ({ ...base, available: async () => SIGNED_OUT }) });
  const refused = await prepare().then(
    () => null,
    (error: unknown) => error,
  );
  expect(refused).toBeInstanceOf(InboxError);
  const error = refused as InboxError;
  expect(error.code).toBe("agent_unavailable");
  expect(error.details).toMatchObject({ not_ready: "signed_out", over_ssh: true });
  expect(error.message).toContain("Mini");
});

test("not over SSH: a routine's signed-out refusal is the plain one, as before", async () => {
  const { prepare } = world({ login: {}, startedOverSsh: false, host: (base) => ({ ...base, available: async () => SIGNED_OUT }) });
  const error = (await prepare().then(
    () => null,
    (e: unknown) => e,
  )) as InboxError;
  expect(error.code).toBe("agent_unavailable");
  expect(error.details.over_ssh).toBeUndefined();
});
