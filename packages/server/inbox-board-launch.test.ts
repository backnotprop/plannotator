import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeLaunchHost, FAKE } from "../../tests/helpers/fake-launch-host";
import { startInboxServer } from "./inbox";

test("a Board launch sends the existing card to a fresh session and replays without a second launch", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-board-launch-")));
  const dataDir = join(root, "data");
  const folder = join(root, "dev");
  mkdirSync(dataDir);
  mkdirSync(folder);
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxBoard: true, inboxLaunch: { enabled: true } }));
  const fake = fakeLaunchHost();
  const previousDataDir = process.env.PLANNOTATOR_DATA_DIR;
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  const server = await startInboxServer({ dataDir, binaryPath: null, launchHosts: () => [fake.host] });
  try {
    const project = server.store.ensureProject({ name: "dev", root: folder });
    const card = server.store.createCard({ project_id: project.id, title: "Check backups", column: "backlog", by: { kind: "agent", host: FAKE, session: "ended" } }).card;
    const origin = `http://127.0.0.1:${server.port}`;
    const send = (key = "launch-backup-card", projectId = project.id) => fetch(`${origin}/api/inbox/cards/${card.id}/launch`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin },
      body: JSON.stringify({
        serverSession: server.serverSession,
        to: { launch: { agent: FAKE, project_id: projectId } },
        body: "Check the backup coverage.",
        idempotency_key: key,
      }),
    });
    const otherProject = server.store.ensureProject({ name: "other", root });
    const wrongProject = await send("wrong-project", otherProject.id);
    expect(wrongProject.status).toBe(422);
    expect(server.store.launchedRoots()).toHaveLength(0);
    const response = await send();
    if (!response.ok) throw new Error(`Launch failed (${response.status}): ${await response.text()}`);
    expect(response.status).toBe(200);
    const { thread_id: threadId } = await response.json() as { thread_id: string };
    expect(server.store.card(card.id)).toMatchObject({ column: "todo", threads: [threadId] });
    for (let i = 0; !server.store.message(threadId)?.launch?.session && i < 200; i++) await Bun.sleep(10);
    const session = server.store.message(threadId)?.launch?.session;
    expect(session).toBeTruthy();
    expect(server.store.card(card.id)).toMatchObject({
      agent: { session },
      sent: { thread_id: threadId, to: { session } },
    });
    expect(session).not.toBe("ended");

    const replay = await send();
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({ thread_id: threadId, replayed: true });
    expect((await send("second-window")).status).toBe(422);
    expect(server.store.launchedRoots()).toHaveLength(1);
  } finally {
    await server.stop();
    if (previousDataDir === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
    else process.env.PLANNOTATOR_DATA_DIR = previousDataDir;
    rmSync(root, { recursive: true, force: true });
  }
});
