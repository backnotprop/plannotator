/**
 * The Inbox killed while Take back is stopping an agent the reply started, on the thread's own computer and from a
 * linked one. What regresses if this fails: that agent runs on with no line and no Stop, and Take back says it is done.
 */
import "../../tests/setup/sandbox-data-dir";
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxMessageWire } from "@plannotator/core/inbox-types";
import { FAKE } from "../../tests/helpers/fake-launch-host";
import { removeOnceFree } from "../../tests/helpers/fake-program";
import { waitFor } from "../../tests/helpers/inbox-world";
import { NO_BROWSER } from "../../tests/helpers/no-browser";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
import { startInboxServer, type InboxServer } from "./inbox";
realProcessTimeout();

type Json = Record<string, any>;
type At = { port: number; serverSession: string };
const cleanups: (() => unknown)[] = [];
afterAll(async () => {
  for (const undo of cleanups.reverse()) await undo();
});
const url = (at: At, path: string) => `http://127.0.0.1:${at.port}${path}`;
const getJson = async (at: At, path: string) => (await (await fetch(url(at, path))).json()) as Json;
const post = async (at: At, path: string, body: Json) => {
  const res = await fetch(url(at, path), { method: "POST", headers: { "Content-Type": "application/json", Origin: url(at, "") }, body: JSON.stringify({ serverSession: at.serverSession, ...body }) });
  return { status: res.status, ...((await res.json()) as Json) } as Json;
};

for (const place of ["own", "linked"] as const)
  test(`${place}: after the restart the agent has its line and Stop, one that never connected is stopped again, and only then is the reply taken back`, async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-take-back-kill-")));
    cleanups.push(() => removeOnceFree(root));
    const data = join(root, "data");
    for (const dir of [data, join(root, "home"), join(root, "harbor")]) mkdirSync(dir);
    writeFileSync(join(data, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
    const mode = (what: string) => writeFileSync(join(root, "mode"), what);
    const stops = () => (existsSync(join(root, "stops")) ? readFileSync(join(root, "stops"), "utf8").trim().split("\n").length : 0);
    const start = async (ahead: number) => {
      const child = Bun.spawn([process.execPath, join(import.meta.dir, "../../tests/helpers/launch-hold-inbox.ts"), root, String(ahead)], {
        cwd: root,
        env: { PATH: process.env.PATH, HOME: join(root, "home"), PLANNOTATOR_DATA_DIR: data, PLANNOTATOR_TEST_SANDBOX: root, PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER: "1", PLANNOTATOR_RELAY_URL: "http://127.0.0.1:9" },
        stdin: "pipe",
        stdout: "pipe",
        stderr: "inherit",
      });
      cleanups.push(async () => (child.stdin.end(), await child.exited));
      const [port, serverSession] = new TextDecoder().decode((await child.stdout.getReader().read()).value).trim().split(" ");
      return { child, at: { port: Number(port), serverSession: serverSession! } };
    };
    let owner = await start(0);
    let other: InboxServer | null = null;
    let far = "";
    if (place === "linked") {
      const mine = join(root, "other");
      mkdirSync(mine);
      other = await startInboxServer({ dataDir: mine, binaryPath: null, phones: false, tailscale: () => ({ status: 1, stdout: "", stderr: "tailscale: not here" }) });
      cleanups.push(() => other!.stop());
      const offer = await post(owner.at, "/api/inbox/machines/offer", {});
      expect((await post(other, "/api/inbox/machines/link", { link: offer.link, address: url(owner.at, ""), back: url(other, "") })).status).toBe(201);
      far = offer.machine.id;
    }
    const online = async () => !other || ((await getJson(other, "/api/inbox/machines")).machines as Json[]).find((m) => m.id === far)?.state === "online";
    const press = (path: string, body: Json) => (other ? post(other, `/api/inbox/m/${far}${path}`, body) : post(owner.at, `/api/inbox${path}`, body));
    await waitFor("the computer is online", online, 30_000);

    const asked = await fetch(url(owner.at, "/mcp"), { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "send_message", arguments: { body: "Ship it?", project_path: join(root, "harbor"), agent_session: "ses-kill", agent_host: "claude-code" } } }) });
    const thread = /msg_[0-9A-Z]{26}/.exec(await asked.text())![0];
    const messages = async () => (await getJson(owner.at, `/api/inbox/threads/${thread}`)).thread.messages as InboxMessageWire[];
    const line = async () => (await messages()).find((m) => m.started_with);
    const project = (await messages())[0]!.project_id;
    const sent = await press(`/messages/${thread}/reply`, { words: "Yes. @New Fake Agent write the notes.", idempotency_key: "take-back", starts: [{ label: "New Fake Agent", launch: { agent: FAKE, project_id: project } }], seen_through_seq: Number.MAX_SAFE_INTEGER });
    expect([sent.status, sent.error]).toEqual([200, undefined]);
    const reply = sent.reply.id as string;
    const takeBack = () => press(`/messages/${reply}/take-back`, { idempotency_key: crypto.randomUUID() });
    await waitFor("it started", async () => !!(await line())?.launch?.session_ref, 30_000);

    mode("hang");
    void takeBack().catch(() => {});
    await waitFor("the stop is under way", () => stops() === 1, 30_000);
    // Not said before it is true.
    expect((await line())!.launch!.deleted_at ?? null).toBeNull();
    owner.child.kill("SIGKILL"); // inbox-guard: own child
    await owner.child.exited;

    mode("fail");
    owner = await start(90);
    await waitFor("the computer is online again", online, 60_000);
    expect(await line()).toMatchObject({ launch: { stop_failed: true, session_ref: expect.any(String) }, start_run: { state: "failed" } });
    expect((await line())!.launch!.deleted_at ?? null).toBeNull();
    const before = stops();
    await takeBack();
    await waitFor("it was stopped again", () => stops() > before, 30_000);
    await waitFor("its line is back", async () => !(await line())?.launch?.ending_at, 30_000);
    expect((await messages()).map((m) => m.id)).toContain(reply);
    expect((await line())!.launch!.deleted_at ?? null).toBeNull();

    mode("");
    await takeBack();
    await waitFor("taken back", async () => (await messages()).length === 1, 30_000);
    expect(readFileSync(join(root, "gone"), "utf8").trim()).not.toBe("");
  }, 180_000);
