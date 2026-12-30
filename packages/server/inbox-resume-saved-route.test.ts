/**
 * The saved line's Resume through the real Inbox handler (inbox.ts), not the route alone (inbox-resume-saved.test.ts):
 * another site's page never reaches it (the general POST guard answers 403 before the route runs, and nothing is
 * written or started), and the window's own POST does reach it (here the session asked is still within the Inbox's
 * start grace, so the route itself refuses it as still running). A fake agent stands in for OpenCode
 * (tests/helpers/fake-launch-host.ts): no agent CLI runs. Starts an Inbox: CI runs it.
 */
import "../../tests/setup/sandbox-data-dir";
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FAKE, fakeLaunchHost } from "../../tests/helpers/fake-launch-host";
import { startInboxServer } from "./inbox";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of cleanup.splice(0).reverse()) await undo();
});

function sandbox() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-resume-saved-route-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, "data");
  const folder = join(root, "harbor");
  for (const dir of [dataDir, folder]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
  for (const [name, value] of [["PLANNOTATOR_DATA_DIR", dataDir], ["PLANNOTATOR_RELAY_URL", "http://127.0.0.1:9"]] as const) {
    const before = process.env[name];
    process.env[name] = value;
    cleanup.push(() => {
      if (before === undefined) delete process.env[name];
      else process.env[name] = before;
    });
  }
  return { dataDir, folder };
}

test("another site's POST is refused with 403 before the route, and the window's reaches it", async () => {
  const { dataDir, folder } = sandbox();
  const fake = fakeLaunchHost({ adopts: true });
  const server = await startInboxServer({ dataDir, binaryPath: null, launchHosts: () => [fake.host] });
  cleanup.push(() => server.stop());
  const project = server.store.ensureProject({ name: "harbor", root: folder });
  const asked = server.store.sendMessage({
    project_id: project.id,
    author: { kind: "agent", host: FAKE, session: "ses-ended", name: "Fake Agent" },
    body: "Retry 3 times?",
    subject: "Retry policy",
    wakes: true,
    idempotency_key: "asked",
  }).message;
  const saved = server.store.sendReply(asked.id, { words: "Yes.", idempotency_key: "r1" }).reply;
  const press = (origin: string) =>
    fetch(`http://127.0.0.1:${server.port}/api/inbox/messages/${saved.id}/resume`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin, "Sec-Fetch-Site": origin.includes("127.0.0.1") ? "same-origin" : "cross-site" },
      body: JSON.stringify({ serverSession: server.serverSession }),
    });

  const foreign = await press("http://evil.example");
  expect(foreign.status).toBe(403);
  expect(server.store.message(saved.id)!.launch).toBeUndefined();

  const own = await press(`http://127.0.0.1:${server.port}`);
  expect(own.status).toBe(422);
  expect(((await own.json()) as { code?: string }).code).toBe("session_still_live");
  expect(server.store.message(saved.id)!.launch).toBeUndefined();
  await Bun.sleep(50);
  expect(fake.calls).toEqual([]);
}, 30_000);
