/**
 * The Inbox for the boat parity spec (inbox-boat-parity.spec.ts), run from source as its own process and serving the
 * built window. Two projects of the same name, `side-l/app` and `side-r/app`: an agent started in the second runs its
 * process on the fake boat (tests/helpers/fake-boat.ts, commands really run in a folder per machine), the first runs
 * here. Both are the fake `codex` (tests/helpers/fake-codex-launch.ts), one install, one state, so a step the spec
 * sets reaches both. No real Codex, no boat.dev, made-up key, a temp PLANNOTATOR_DATA_DIR.
 *
 *   bun tests/e2e/inbox-boat-parity-inbox.ts <root> [<name>]
 *
 * Prints one line `{ url, dataDir, here, there }` (the two projects' ids) and runs until `{ "stop": true }`. A JSON line
 * on stdin is a command, answered with one JSON line:
 *  - `{ "codex": { ... } }`: the fake Codex's new state.
 *  - `{ "sleep": true }`: every boat machine falls asleep, as boat's auto-stop does (`{ "slept": n }`).
 *  - `{ "machines": true }`: `{ "machines": [{ id, state }] }`.
 *  - `{ "turns": true }`: `{ "turns": [<text of every turn either Codex took>] }`.
 *  - `{ "procs": true }`: `{ "procs": [{ cwd, alive }] }`, every Codex app-server either side started.
 *
 * With no `<name>` argument the Inbox has a boat account linked, as Settings → Cloud agents links one, with the made-up
 * key. A second Inbox (the linked computer) is started with a name and has none.
 */
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { startInboxServer } from "../../packages/server/inbox";
import { fakeBoat, FAKE_BOAT_KEY } from "../helpers/fake-boat";
import { installFakeCodexLaunch } from "../helpers/fake-codex-launch";
import { refuseRealDataDir } from "../helpers/real-data-dir";
import { E2E_GROUP_TIP_SEEN } from "./inbox-scratch";

const [rawRoot, name] = process.argv.slice(2);
if (!rawRoot) throw new Error("usage: inbox-boat-parity-inbox.ts <root> [<name>]");
const root = realpathSync(rawRoot);
const repo = resolve(import.meta.dir, "../..");
const dataDir = join(root, "data");
refuseRealDataDir(dataDir, "tests/e2e/inbox-boat-parity-inbox.ts");
process.env.PLANNOTATOR_DATA_DIR = dataDir;
const agentsHome = join(dataDir, "agents-home");
for (const dir of [dataDir, join(agentsHome, ".codex")]) mkdirSync(dir, { recursive: true });
writeFileSync(join(agentsHome, ".codex", "config.toml"), '[mcp_servers.plannotator-inbox]\ncommand = "plannotator"\nargs = ["inbox", "mcp"]\n');

const version = (JSON.parse(readFileSync(join(repo, "package.json"), "utf8")) as { version: string }).version;
writeFileSync(join(dataDir, "update-state.json"), JSON.stringify({ inboxVersion: version }));
writeFileSync(
  join(dataDir, "config.json"),
  JSON.stringify({
    inboxLaunch: { enabled: true, fullPermissions: false },
    inboxTour: { version: 2, seen_at: "2026-10-01T10:00:00.000Z", skipped_at: "2026-10-01T10:00:00.000Z" },
    inboxNotifications: { dismissed: true },
    inboxAgentNotes: { offered: true },
    inboxSound: { dialogShownFor: version },
    inboxListIntro: { shownAt: "2026-10-01T10:00:00.000Z", version: 2 },
    favicon: "glass",
    inboxThemeChooser: { notNeededAt: "2026-10-01T10:00:00.000Z" },
    inboxReveals: { ...E2E_GROUP_TIP_SEEN },
  }),
);

const fake = installFakeCodexLaunch(join(root, "codex"), { turnMs: 400 });
const path = `${fake.bin}:/usr/bin:/bin`;
process.env.PLANNOTATOR_TEST_LAUNCH_PATH = path;
const onBoat = !name;
const boat = onBoat ? await fakeBoat({ path }) : null;
/** boat's REST: the fake's, plus the account's own reads, which it doesn't have. */
const boatFetch = async (url: string, init: RequestInit) => {
  const headers = { ...(init.headers as Record<string, string>) };
  if (headers.authorization) headers.Authorization = headers.authorization;
  if (url.endsWith("/api/v1/me")) return Response.json({ ok: true, user: { login: "stand-in" } });
  if (url.endsWith("/api/v1/limits")) return Response.json({ ok: true, canStart: true });
  if (url.includes("/usage?")) return Response.json({ dollars: 0 });
  return boat!.fetch(url, { ...init, headers });
};

const server = await startInboxServer({
  dataDir,
  version,
  binaryPath: null,
  phones: false,
  htmlContent: readFileSync(join(repo, "apps/hook/dist/inbox.html"), "utf8"),
  ...(boat ? { cloudAgents: true, cloudAccountsFetch: boatFetch, boatOrigin: boat.origin, boatHome: (id: string) => boat.machines.get(id)!.home } : {}),
});

if (boat) {
  const linked = await fetch(`${server.url}api/inbox/cloud-accounts/boat`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: server.url.replace(/\/$/, ""), "Sec-Fetch-Site": "same-origin" },
    body: JSON.stringify({ serverSession: server.serverSession, key: FAKE_BOAT_KEY }),
  });
  if (!linked.ok) throw new Error(`boat was not linked: ${await linked.text()}`);
}

const store = server.store;
const folderOf = (side: string) => {
  const folder = join(root, side, "app");
  mkdirSync(folder, { recursive: true });
  return folder;
};
const here = store.ensureProject({ name: "app", root: folderOf("side-l") });
const there = store.ensureProject({ name: "app", root: folderOf("side-r") });
console.log(JSON.stringify({ url: server.url, dataDir, here: here.id, there: there.id, folders: { here: here.root, there: there.root } }));

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buffer += chunk;
  for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
    const line = buffer.slice(0, at);
    buffer = buffer.slice(at + 1);
    if (!line.trim()) continue;
    const command = JSON.parse(line) as { codex?: Parameters<typeof fake.set>[0]; sleep?: boolean; machines?: boolean; turns?: boolean; procs?: boolean; stop?: boolean };
    if (command.codex) (fake.set(command.codex), say({ set: true }));
    if (command.sleep) {
      const ids = [...(boat?.machines.keys() ?? [])].filter((id) => boat!.machines.get(id)!.state === "ready");
      for (const id of ids) boat!.sleep(id);
      say({ slept: ids.length });
    }
    if (command.machines) say({ machines: [...(boat?.machines ?? [])].map(([id, m]) => ({ id, state: m.state })) });
    if (command.turns) say({ turns: fake.turnTexts() });
    if (command.procs) say({ procs: fake.starts().map((start) => ({ cwd: start.cwd, alive: fake.alive(start.pid) })) });
    if (command.stop) finish();
  }
});
process.stdin.on("end", finish);

function say(value: unknown) {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

function finish() {
  try {
    server.stop();
    boat?.stop();
    for (const start of fake.starts()) if (fake.alive(start.pid)) process.kill(start.pid, "SIGKILL"); // inbox-guard: own child (the fake codex)
  } finally {
    process.exit(0);
  }
}
