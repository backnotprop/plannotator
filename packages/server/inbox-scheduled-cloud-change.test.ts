/**
 * A routine a paired cloud agent made or changed waits for the person (`cloud_change`, inbox-scheduled.ts), so the
 * window can say so whatever thread the agent's line went to. What these guard: the person never told (no change
 * kept, or kept for a local agent's or their own edit); one change per wait, with what it was before the first edit;
 * a routine handed back at start told too (also when the agent's line is in another Inbox's thread); the person's turn-on approving exactly the text they were shown, clearing
 * it, and a newer edit than the one shown refused; a later cloud edit raising it again; the look that ends the notice.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { INBOX_CLOUD_HOSTS } from "@plannotator/core/inbox-cloud";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { createInboxScheduled, type InboxScheduledBy } from "./inbox-scheduled";
import { inboxScheduledContentSha } from "./inbox-scheduled-approval";
import { scheduledRoute } from "./inbox-scheduled-routes";

const restore: (() => void)[] = [];
afterEach(() => {
  for (const undo of restore.splice(0).reverse()) undo();
});

const NIGHT: InboxScheduledBy = { kind: "agent", host: INBOX_CLOUD_HOSTS["claude-routine"], session: "ses-night", name: "Night shift", thread_id: null, cloud: true };
const LOCAL: InboxScheduledBy = { kind: "agent", host: "claude-code", session: "ses-local", name: "Claude Code", thread_id: null };
const PERSON: InboxScheduledBy = { kind: "person" };

function world() {
  const root = mkdtempSync(join(tmpdir(), "plannotator-cloud-change-"));
  const dataDir = join(root, "data");
  const folder = join(root, "harbor");
  for (const dir of [dataDir, folder]) mkdirSync(dir, { recursive: true });
  const before = process.env.PLANNOTATOR_DATA_DIR;
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  restore.push(() => {
    if (before === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
    else process.env.PLANNOTATOR_DATA_DIR = before;
    rmSync(root, { recursive: true, force: true });
  });
  // Each step a second on, so every change has its own time.
  const clock = { t: Date.parse("2026-11-30T14:00:00.000Z") };
  const now = () => (clock.t += 1000);
  const store = InboxStore.open(dataDir, { now: () => new Date(clock.t) });
  const harbor = store.ensureProject({ name: "harbor", root: folder });
  const engine = () =>
    createInboxScheduled({
      store,
      launch: { availableFor: () => true, runOfMessage: () => null, startFolder: async (path: string) => path, settingsState: () => ({}) } as never,
      on: () => true,
      launchOn: () => false,
      resolveProject: async (path) => store.projectByRoot(path)!,
      recordAttachments: async () => [],
      displayFolder: (path) => `~/${path.split("/").pop()}`,
      now,
    });
  const scheduled = engine();
  /** One the person made and turned on. */
  const approved = async () =>
    (await scheduled.create({ name: "Nightly build", prompt: "Build harbor.\nPost the result.", schedule: { cron: "0 2 * * *", tz: "UTC" }, agent: "claude-code", folder: { project_id: harbor.id }, enabled: true }, PERSON)).record.id;
  const record = (id: string) => store.scheduledThread(id)!;
  return { store, harbor, scheduled, engine, approved, record };
}

describe("a cloud agent's change to a routine, kept for the person", () => {
  test("its edit turns the routine off and keeps one change, by its name, with what it was before; it stays one through later edits", async () => {
    const w = await world();
    const id = await w.approved();
    // The agent names another thread for its line: the change is kept on the routine all the same.
    const elsewhere = w.store.sendMessage({ project_id: w.harbor.id, author: { kind: "person" }, body: "Unrelated." }).message.id;
    await w.scheduled.update(id, { prompt: "Build harbor.\nPost the summary." }, { ...NIGHT, thread_id: elsewhere });
    const first = w.record(id).cloud_change!;
    expect([w.record(id).enabled, first.by, first.made, first.before?.prompt, first.before?.folder_shown, first.seen_at]).toEqual([false, "Night shift", undefined, "Build harbor.\nPost the result.", "~/harbor", undefined]);
    await w.scheduled.update(id, { schedule: { cron: "0 3 * * *", tz: "UTC" } }, NIGHT);
    const second = w.record(id).cloud_change!;
    // One change: the newest time, still against the routine as the person had it.
    expect(second.at > first.at).toBe(true);
    expect([second.before?.prompt, second.before?.schedule]).toEqual(["Build harbor.\nPost the result.", { cron: "0 2 * * *", tz: "UTC" }]);
    // It is on the window's row.
    expect(w.scheduled.rowOf(w.record(id)).cloud_change).toEqual(second);
  });

  test("one it makes is kept as made; a local agent's edit or make, and the person's own, keep none", async () => {
    const w = await world();
    const made = await w.scheduled.create({ name: "Docs sweep", prompt: "Sweep quill-docs.", agent: "claude-code", folder: { project_id: w.harbor.id } }, NIGHT);
    expect([made.record.cloud_change?.by, made.record.cloud_change?.made, made.record.cloud_change?.before]).toEqual(["Night shift", true, undefined]);
    const id = await w.approved();
    await w.scheduled.update(id, { prompt: "Build harbor twice." }, LOCAL);
    await w.scheduled.update(id, { folder: { scratch: true } }, LOCAL);
    await w.scheduled.update(id, { prompt: "Build harbor once." }, PERSON);
    const local = await w.scheduled.create({ name: "Ledger check", prompt: "Check ledger.", agent: "claude-code", folder: { project_id: w.harbor.id } }, LOCAL);
    expect([w.record(id).cloud_change, local.record.cloud_change]).toEqual([undefined, undefined]);
  });

  test("at start, one handed back to the person is kept too: made by the agent, or changed with the agent's name from its line", async () => {
    const w = await world();
    const id = await w.approved();
    const old = { ...w.record(id), approved_sha256: undefined };
    w.store.putScheduledThread({ ...old, id: "sch_made", made_by: { host: INBOX_CLOUD_HOSTS["claude-routine"], session: "ses-night", thread_id: "" } });
    w.store.putScheduledThread({ ...old, id: "sch_changed" });
    w.store.sendMessage({ project_id: w.harbor.id, author: { kind: "agent", host: INBOX_CLOUD_HOSTS["claude-routine"], session: "ses-night", name: "Night shift" }, body: "Changed the routine.", scheduled_change: { scheduled_id: "sch_changed", name: "Nightly build", op: "update", fields: ["prompt"] } });
    w.store.putScheduledThread({ ...old, id: "sch_local", made_by: { host: "claude-code", session: "ses-local", thread_id: "" } });
    await w.scheduled.check();
    const kept = (one: string) => {
      const change = w.record(one).cloud_change;
      return change ? [w.record(one).enabled, change.by, change.made ?? false, change.before ?? null] : [w.record(one).enabled, null];
    };
    expect([kept("sch_made"), kept("sch_changed"), kept("sch_local"), kept(id)]).toEqual([
      [false, "Claude Code routine", true, null],
      [false, "Night shift", false, null],
      [true, null],
      [true, null],
    ]);
  });

  test("at start, a routine whose cloud agent's change line is in a thread of a second Inbox is handed back too (multiple Inboxes)", async () => {
    const w = await world();
    const id = await w.approved();
    w.store.putScheduledThread({ ...w.record(id), approved_sha256: undefined });
    // The same data folder as every Inbox: the first (the world's store, read again) and a second one.
    const stores = openInboxStores(join(w.store.dir, ".."));
    const box = stores.of("box_01M8PVAZ31XYPWTBAVWNMJYG2W");
    const there = box.ensureProject({ name: "harbor", root: w.harbor.root });
    box.sendMessage({ project_id: there.id, author: { kind: "agent", host: INBOX_CLOUD_HOSTS["claude-routine"], session: "ses-night", name: "Night shift" }, body: "Changed the routine.", scheduled_change: { scheduled_id: id, name: "Nightly build", op: "update", fields: ["prompt"] } });
    const scheduled = createInboxScheduled({
      store: stores.first,
      stores,
      launch: { availableFor: () => true, runOfMessage: () => null, startFolder: async (path: string) => path, settingsState: () => ({}) } as never,
      on: () => true,
      launchOn: () => false,
      resolveProject: async (path) => stores.first.projectByRoot(path)!,
      recordAttachments: async () => [],
      displayFolder: (path) => `~/${path.split("/").pop()}`,
    });
    await scheduled.check();
    const record = stores.first.scheduledThread(id)!;
    expect([record.enabled, record.cloud_change?.by]).toEqual([false, "Night shift"]);
  });
});

describe("the person turns it on", () => {
  test("it approves the text as it is now and clears the change; a newer edit than the one shown is refused; a later cloud edit raises it again", async () => {
    const w = await world();
    const id = await w.approved();
    await w.scheduled.update(id, { prompt: "Build harbor.\nPost the summary." }, NIGHT);
    const shown = w.record(id).cloud_change!.at;
    await w.scheduled.update(id, { prompt: "Build harbor.\nPost the summary to ledger." }, NIGHT);
    const refused = await w.scheduled.setOn(id, true, PERSON, shown).catch((error: unknown) => error);
    expect(refused instanceof InboxError ? [refused.code, refused.message] : refused).toEqual(["routine_changed", "Night shift changed Nightly build again. Look at what changed, then turn it on."]);
    expect([w.record(id).enabled, !!w.record(id).cloud_change]).toEqual([false, true]);
    await w.scheduled.setOn(id, true, PERSON, w.record(id).cloud_change!.at);
    const on = w.record(id);
    expect([on.enabled, on.cloud_change, on.approved_sha256]).toEqual([true, undefined, inboxScheduledContentSha({ ...on, prompt: "Build harbor.\nPost the summary to ledger." })]);
    // What the person turned on runs for the cloud agent now: past every approval check, it stops only at the launch switch.
    expect(await w.scheduled.runNow(id, NIGHT).catch((error: InboxError) => error.code)).toBe("launch_off");
    await w.scheduled.update(id, { name: "Nightly harbor build" }, NIGHT);
    expect([w.record(id).enabled, w.record(id).cloud_change?.before?.prompt, w.record(id).cloud_change?.before?.name]).toEqual([false, "Build harbor.\nPost the summary to ledger.", "Nightly build"]);
  });

  test("through the window's routes: on with the change it showed, and the look that ends the notice", async () => {
    const w = await world();
    const id = await w.approved();
    await w.scheduled.update(id, { prompt: "Build harbor nightly." }, NIGHT);
    const at = w.record(id).cloud_change!.at;
    const post = async (action: string, body: Record<string, unknown>) => {
      const req = new Request(`http://127.0.0.1/api/inbox/scheduled/${id}/${action}`, { method: "POST", body: JSON.stringify(body) });
      const res = await scheduledRoute(req, `/api/inbox/scheduled/${id}/${action}`, {
        scheduled: w.scheduled,
        on: () => true,
        launchOn: () => false,
        serverSession: "srv",
        json: (value, status = 200) => Response.json(value, { status }),
        readBody: async () => body,
        farWindow: () => true,
      });
      return { status: res!.status, body: (await res!.json()) as { scheduled?: { cloud_change?: { seen_at?: string } }; code?: string } };
    };
    // A look at another change (an older window) ends nothing; a look at this one does.
    expect((await post("seen", { at: "2026-01-01T00:00:00.000Z" })).body.scheduled?.cloud_change?.seen_at).toBeUndefined();
    expect(typeof (await post("seen", { at })).body.scheduled?.cloud_change?.seen_at).toBe("string");
    // A newer edit brings the notice back.
    await w.scheduled.update(id, { prompt: "Build harbor every night." }, NIGHT);
    expect(w.record(id).cloud_change?.seen_at).toBeUndefined();
    expect(await post("on", { changed_at: at }).catch((error: InboxError) => error.code)).toBe("routine_changed");
    const turned = await post("on", { changed_at: w.record(id).cloud_change!.at });
    expect([turned.status, turned.body.scheduled?.cloud_change, w.record(id).enabled]).toEqual([200, undefined, true]);
  });
});
