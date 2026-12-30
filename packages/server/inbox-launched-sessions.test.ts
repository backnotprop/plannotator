import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxId, type InboxLaunchRecord } from "@plannotator/core/inbox-types";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createLaunchedSessions } from "./inbox-launched-sessions";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("a launch's cached session set follows its start, its session and its deletion", () => {
  const dir = mkdtempSync(join(tmpdir(), "launched-sessions-"));
  dirs.push(dir);
  const store = InboxStore.open(dir);
  const launched = createLaunchedSessions(store);
  const project = store.ensureProject({ name: "app", root: join(dir, "app") });
  expect([...launched.to("pi")]).toEqual([]);

  const launch: InboxLaunchRecord = { id: inboxId("lch"), agent: "pi", session_ref: null, folder: join(dir, "app"), scratch: false, started_at: new Date().toISOString() };
  const root = store.startPersonThread({ project_id: project.id, body: "Go.", to: { host: "pi", session: `launch:${launch.id}` }, idempotency_key: "k1", launch }).message;
  expect([...launched.to("pi")]).toEqual([`launch:${launch.id}`]);

  store.settleLaunch(root.id, { to: { host: "pi", session: "ses_pi_1" }, session_ref: "ref-1" });
  expect([...launched.to("pi")]).toEqual(["ses_pi_1"]);
  expect([...launched.to("codex")]).toEqual([]);

  store.settleLaunch(root.id, { deleted_at: new Date().toISOString() });
  expect([...launched.to("pi")]).toEqual([]);
});
