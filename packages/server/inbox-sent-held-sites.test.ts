/**
 * A send's files kept from the store's sweeps until its line lands (sent-files-held.ts), for every send that copies
 * files into a store's folder before it writes: a routine's run, New message (compose), an agent's answer to a
 * linked computer's thread (its files kept here for the outbox), a comment on a file a message names (open-in's
 * attach), and Combine across computers' copies onto the new thread. No Inbox running.
 *
 * What can regress: the person deletes another thread while the send is between its copy and its write (a launch's
 * Trust, a routine's later file, the outbox keep): the store is read again and swept, and the copies no message names
 * yet go, so the new message names files that are not there.
 */
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxId, type InboxAuthor } from "@plannotator/core/inbox-types";
import { inboxBlobPath, recordInboxAttachments } from "@plannotator/shared/inbox/attachments";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { inboxUploadAttachments, receiveInboxUpload } from "@plannotator/shared/inbox/uploads";
import { FAKE, fakeLaunchHost } from "../../tests/helpers/fake-launch-host";
import { createCombineAcross } from "./inbox-combine-across";
import { createInboxCompose } from "./inbox-compose";
import { createInboxLaunch } from "./inbox-launch";
import { farAgentReply, readFarFiles, type FarReplyDeps } from "./inbox-mcp-far-reply";
import { createInboxOpenInRoute } from "./inbox-open-in";
import { holdOutboxFiles, type OutboxFile } from "./inbox-outbox-files";
import { createInboxScheduled } from "./inbox-scheduled";
import { createInboxLiveSessions } from "./inbox-sessions";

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

const agent: InboxAuthor = { kind: "agent", host: "claude-code", session: "ses_other", name: null };

function temp() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-sent-held-sites-")));
  restore.push(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, "data");
  const home = join(root, "home");
  const folder = join(root, "harbor");
  for (const dir of [dataDir, home, folder]) mkdirSync(dir, { recursive: true });
  setEnv("PLANNOTATOR_DATA_DIR", dataDir);
  setEnv("PLANNOTATOR_TEST_SANDBOX", "1");
  setEnv("PLANNOTATOR_RELAY_URL", "http://127.0.0.1:9");
  writeFileSync(join(folder, "plan.md"), "# The harbor plan\n");
  return { root, dataDir, home, folder };
}

/** Another thread the person deletes while the send is under way: the store is read again and swept. */
const otherThread = (store: InboxStore, projectId: string) => store.sendMessage({ project_id: projectId, author: agent, body: "Bob Tully's old notes.", subject: "Old notes" }).message.id;

test("a routine's run: its file copied before its line is still there when another thread is deleted meanwhile", async () => {
  const t = temp();
  writeFileSync(join(t.dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
  const stores = openInboxStores(t.dataDir);
  const store = stores.first;
  const project = store.ensureProject({ name: "harbor", root: t.folder });
  const other = otherThread(store, project.id);
  const fake = fakeLaunchHost();
  const launch = createInboxLaunch({
    store,
    stores,
    live: { runStateOf: () => null },
    dataDir: t.dataDir,
    serverSession: "srv",
    homeDir: t.home,
    platform: "darwin",
    loginEnv: async () => ({ HOME: t.home, PATH: "" }),
    ownEnv: () => ({ HOME: t.home, PATH: "" }),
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
  const scheduled = createInboxScheduled({
    store,
    stores,
    launch,
    on: () => true,
    launchOn: () => launch.settingsState().enabled,
    resolveProject: async () => project,
    // The copy, then the person's delete of another thread before the run's line is written.
    recordAttachments: async (paths, _project, base, dir, held) => {
      const recorded = await recordInboxAttachments(dir, paths, { base, at: new Date().toISOString(), ...(held ? { held } : {}) });
      store.deleteThread(other);
      return recorded;
    },
    displayFolder: (path) => path,
  });
  restore.push(() => scheduled.stop());
  const at = new Date().toISOString();
  const routine = store.putScheduledThread({
    id: inboxId("sch"),
    name: "Harbor check",
    enabled: true,
    approved_at: at,
    prompt: "Read the plan.",
    schedule: null,
    if_missed: "run_once",
    runs_on: "this_computer",
    folder: { project_id: project.id },
    agent: FAKE,
    attachments: [join(t.folder, "plan.md")],
    thread_id: null,
    handled_through: at,
    created_at: at,
    updated_at: at,
  });
  const { message } = await scheduled.runNow(routine.id, { kind: "person" });
  const file = store.message(message.id)!.attachments![0]!;
  expect(existsSync(file.path)).toBe(true);
  expect(existsSync(inboxBlobPath(store.dir, file.sent_sha256))).toBe(true);
});

test("New message with a launch: its pasted file is still there when another thread is deleted during the folder's Trust", async () => {
  const t = temp();
  const store = InboxStore.open(t.dataDir);
  const project = store.ensureProject({ name: "harbor", root: t.folder });
  const other = otherThread(store, project.id);
  const upload = await receiveInboxUpload(store.dir, "plan.md", new Blob(["# The harbor plan\n"]).stream(), { at: new Date().toISOString() });
  const record = { id: "lch_01KAAAAAAAAAAAAAAAAAAAAAAB", agent: "claude-code", session_ref: null, folder: t.folder, scratch: false, started_at: new Date().toISOString() };
  const launch = {
    enabled: () => true,
    target: () => ({ agent: "claude-code", project_id: project.id }),
    prepare: async () => ({ to: { host: "claude-code", session: `launch:${record.id}` }, project, launch: record, trust: { folder: t.folder } }),
    // The Trust's wait: the person deletes another thread meanwhile.
    acceptTrust: async (_trust: unknown, check: () => boolean) => {
      store.deleteThread(other);
      check();
    },
    abandon: () => {},
    begin: () => {},
  };
  const compose = createInboxCompose({
    store,
    serverSession: "srv",
    live: createInboxLiveSessions({ store, serverSession: "srv", resolveRoot: async (path) => path }),
    resolveProject: async () => project,
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
    launch: launch as unknown as NonNullable<Parameters<typeof createInboxCompose>[0]["launch"]>,
  });
  const url = new URL("http://127.0.0.1:4000/api/inbox/messages");
  const body = { serverSession: "srv", idempotency_key: "k1", body: "Start on the harbor plan.", to: { launch: { agent: "claude-code", project_id: project.id } }, uploads: [upload.upload_id] };
  const answer = await compose.route(new Request(url, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", host: "127.0.0.1:4000", origin: "http://127.0.0.1:4000", "sec-fetch-site": "same-origin" } }), url, true, null);
  const sent = (await answer!.json()) as { thread_id: string };
  const file = store.message(sent.thread_id)!.attachments![0]!;
  expect(existsSync(file.path)).toBe(true);
  expect(existsSync(inboxBlobPath(store.dir, file.sent_sha256))).toBe(true);
});

test("an agent's answer to a linked computer's thread: the files it read here are kept for the outbox when another thread is deleted meanwhile", async () => {
  const t = temp();
  const store = InboxStore.open(t.dataDir);
  const project = store.ensureProject({ name: "harbor", root: t.folder });
  const other = otherThread(store, project.id);
  let kept: OutboxFile[] = [];
  const deps: FarReplyDeps = {
    placeOf: async () => ({ machine: "mch_studio", thread_id: "msg_far_thread" }),
    nameOf: () => "Studio",
    takes: () => true,
    holdWrite: (_machine, _route, _body, _thread, _waitMs, own) => {
      kept = own?.files ?? [];
      return null;
    },
    heldWrite: () => null,
    dismissHeld: () => {},
    readFiles: (paths, base, held) => readFarFiles(store.dir, paths, base, held),
    // Between the read and the keep, the person deletes another thread.
    holdFiles: (files) => {
      store.deleteThread(other);
      return holdOutboxFiles(store.dir, files, new Date().toISOString());
    },
  };
  await farAgentReply(deps, { body: "The plan is attached.", reply_to: "msg_far_thread", agent_session: "ses_laptop", agent_host: "claude-code", attachments: [join(t.folder, "plan.md")], project_path: t.folder }, async () => "", t.folder);
  expect(kept).toHaveLength(1);
});

// The two copies below have no wait between their copy and their write: the only window is inside the copy (its
// awaits), so the copy is passed in and the delete happens at its end, after its file is in place.

test("a comment on a file an agent's message names: the file's sent version is still there when another thread is deleted during its copy", async () => {
  const t = temp();
  const store = InboxStore.open(t.dataDir);
  const project = store.ensureProject({ name: "harbor", root: t.folder });
  const other = otherThread(store, project.id);
  const message = store.sendMessage({ project_id: project.id, author: agent, body: "See plan.md.", subject: "Harbor plan" }).message;
  const route = createInboxOpenInRoute({
    store,
    serverSession: "srv",
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
    localOnly: () => Response.json({ code: "local_only" }, { status: 403 }),
    launcher: { platform: "darwin", apps: () => [], reveal: async () => ({ ok: false }) as never, openWithApp: async () => ({ ok: false }) as never, openWithSystemDefault: async () => ({ ok: false }) as never },
    codeReviewOn: () => false,
    repoRoots: () => [],
    threadPulls: () => [],
    pullFile: async () => null,
    home: t.home,
    recordAttachments: async (dir, paths, options) => {
      const recorded = await recordInboxAttachments(dir, paths, options);
      store.deleteThread(other);
      return recorded;
    },
  });
  const request = new Request("http://127.0.0.1/api/inbox/open-in/file/attach", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ serverSession: "srv", thread: message.thread_id, message: message.id, path: "plan.md" }) });
  const answer = (await route(request, "/api/inbox/open-in/file/attach", "local"))!;
  expect(answer.status).toBe(200);
  const file = store.message(message.id)!.attachments![0]!;
  expect(existsSync(inboxBlobPath(store.dir, file.sent_sha256))).toBe(true);
});

test("Combine across computers: this computer's file copied onto the new thread is still there when another thread is deleted during its copy", async () => {
  const t = temp();
  const store = InboxStore.open(t.dataDir);
  const project = store.ensureProject({ name: "harbor", root: t.folder });
  const other = otherThread(store, project.id);
  const attachments = await recordInboxAttachments(store.dir, [join(t.folder, "plan.md")], { base: t.folder, at: new Date().toISOString() });
  const picked = store.sendMessage({ project_id: project.id, author: agent, body: "The plan.", subject: "Plan", attachments }).message;
  const made = store.sendMessage({ project_id: project.id, author: agent, body: "Combined.", subject: "Harbor, combined" }).message;
  const across = createCombineAcross({
    store,
    far: () => null,
    now: () => Date.now(),
    save: () => {},
    nameOf: () => "Studio",
    uploadAttachments: async (...args) => {
      const copied = await inboxUploadAttachments(...args);
      store.deleteThread(other);
      return copied;
    },
  });
  const record = { id: "cmb_harbor", state: "done", at: new Date().toISOString(), threads: [], thread: { id: made.thread_id }, files: [{ local: true as const, from: picked.id, file: attachments[0]!.id, name: "plan.md" }] };
  await across.finish(record);
  const file = store.message(made.thread_id)!.attachments![0]!;
  expect(existsSync(file.path)).toBe(true);
});
