/**
 * `POST /api/inbox/control/antigravity-link` inside a running Inbox (in-process, scratch data dir and home): the
 * control routes' guards, and a valid hand-over listed at once once the route is called. The agy process is a
 * `sleep` started under the name `agy`; its agent API is the fake (tests/helpers/fake-agy.ts). The real agy is never
 * run.
 */
import { afterEach, expect, test } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createFakeAgy, type FakeAgy } from "../../tests/helpers/fake-agy";
import { startInboxServer, type InboxServer } from "./inbox";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const CONVERSATION = "2cb0b3d5-163d-4a94-a19b-5b564a906739";
const TOKEN = "cli-token-0123456789abcdef";
const ADDRESS = "localhost:57941";

let fake: FakeAgy | null = null;
let server: InboxServer | null = null;
let agy: ChildProcess | null = null;
afterEach(() => {
  server?.stop();
  server = null;
  agy?.kill("SIGKILL");
  agy = null;
  fake?.remove();
  fake = null;
});

test("the route takes the Inbox token only, from no browser, for a conversation id; a valid hand-over is then listed at once", async () => {
  fake = createFakeAgy("plannotator-agy-link-route-");
  fake.server(ADDRESS, { up: true, token: TOKEN, product: "cli", conversations: [CONVERSATION] });
  const dataDir = join(fake.root, "data");
  const project = join(fake.root, "ledger");
  mkdirSync(project, { recursive: true });
  server = await startInboxServer({
    dataDir,
    selfCommand: ["/opt/plannotator"],
    agentEnvironment: createAgentEnvironmentFor({ platform: "linux", homeDir: fake.home, env: { PATH: "/usr/bin:/bin", HOME: fake.home } }),
    antigravityWake: { appClients: [] },
  });
  const s = server;
  const post = (body: unknown, headers: Record<string, string>) =>
    fetch(`http://127.0.0.1:${s.port}/api/inbox/control/antigravity-link`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });

  expect((await post({ conversation: CONVERSATION }, {})).status).toBe(401);
  expect((await post({ conversation: CONVERSATION }, { Authorization: "Bearer wrong" })).status).toBe(401);
  expect((await post({ conversation: CONVERSATION }, { Authorization: `Bearer ${s.token}`, Origin: `http://127.0.0.1:${s.port}` })).status).toBe(403);
  expect((await post({ conversation: "not-a-conversation" }, { Authorization: `Bearer ${s.token}` })).status).toBe(400);
  expect(fake.calls()).toEqual([]);

  const running = spawn("sleep", ["120"], { argv0: join(fake.root, "agy"), stdio: "ignore" });
  agy = running;
  await new Promise((resolve) => running.once("spawn", resolve));
  const linksDir = join(dataDir, "inbox", "antigravity", "links");
  mkdirSync(linksDir, { recursive: true, mode: 0o700 });
  chmodSync(linksDir, 0o700);
  const path = join(linksDir, `${CONVERSATION}.json`);
  writeFileSync(`${path}.tmp`, JSON.stringify({ conversation: CONVERSATION, address: ADDRESS, token: TOKEN, at: new Date().toISOString(), pid: running.pid, cwd: project }), { mode: 0o600 });
  chmodSync(`${path}.tmp`, 0o600);
  renameSync(`${path}.tmp`, path);

  const answer = await post({ conversation: CONVERSATION }, { Authorization: `Bearer ${s.token}` });
  expect(answer.status).toBe(200);
  expect(JSON.stringify(await answer.json())).not.toContain(TOKEN);

  // Listed well inside the folder look's 10 s: the route looked at once.
  const listed = async () => {
    const said = (await (await fetch(`http://127.0.0.1:${s.port}/api/inbox/sessions`)).json()) as { projects: { sessions: { session: string; host: string }[] }[] };
    return said.projects.some((one) => one.sessions.some((entry) => entry.session === CONVERSATION && entry.host === "antigravity"));
  };
  const until = Date.now() + 4_000;
  while (!(await listed()) && Date.now() < until) await Bun.sleep(50);
  expect(await listed()).toBe(true);
  const sessions = await (await fetch(`http://127.0.0.1:${s.port}/api/inbox/sessions`)).text();
  expect(sessions).not.toContain(TOKEN);
});
