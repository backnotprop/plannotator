/**
 * "An agent curates": the counts the window's "N events wait for <agent>" line reads (`counts.capped`), and a Save
 * that puts the model or effort back to the agent's default. Through the real engine (no Inbox starts, no agent runs,
 * GitHub is never reached). What this catches: events about to go with the next batch counted as held over the hourly
 * cap (the line coming and going for every normal batch); the capped count missing from the list's read; "Read them
 * now" leaving the count; a model or effort cleared on the record but still used to start the agent.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxSuperIncomingEvent } from "@plannotator/core/inbox-types";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createInboxSuperThreads } from "./inbox-super";

const restore: (() => void)[] = [];
afterEach(() => {
  for (const undo of restore.splice(0).reverse()) undo();
});

const event = (i: number): InboxSuperIncomingEvent => ({
  source: "github",
  external_key: `gh:acme/harbor#${100 + i}`,
  version: `2026-12-09T12:00:0${i}.000Z`,
  title: `PR #${100 + i}: Retry the upload`,
  body: `PR #${100 + i} in acme/harbor.`,
  author: "ada",
  repo: "acme/harbor",
  url: `https://github.com/acme/harbor/pull/${100 + i}`,
  occurred_at: `2026-12-09T12:00:0${i}.000Z`,
  reason: "review_requested",
});

function world() {
  const dataDir = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-super-capped-")));
  restore.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const store = InboxStore.open(dataDir);
  let nowMs = Date.parse("2026-12-09T12:00:00.000Z");
  const delivered: number[] = [];
  const engine = createInboxSuperThreads({
    dataDir,
    store,
    on: () => true,
    resolveProject: async (p) => store.ensureProject({ name: "harbor", root: p }),
    githubToken: async () => null,
    curateMaxPerHour: 4,
    curateSessionBatchMs: 60_000,
    curateSessionDeliver: async ({ promptText }) => {
      delivered.push([...promptText.matchAll(/"event_id":\s*"sev_/g)].length);
      return { ok: true };
    },
    now: () => nowMs,
  });
  restore.push(() => engine.stop?.());
  return { store, engine, delivered, later: (ms: number) => (nowMs += ms) };
}

test("only events held over the hourly cap count as capped, never the ones waiting for the next batch; Read them now clears it", async () => {
  const { engine, delivered, later } = world();
  const row = await engine.create({
    name: "Harbor PRs",
    triggers: [{ kind: "github", repos: ["acme/harbor"] }],
    reach: "needs_me",
    reader: { kind: "session", host: "claude-code", session: "ses-live-1" },
    prompt: "Reviews waiting on me.",
  });
  engine.ingest(row.id, [event(1)]);
  await Bun.sleep(5);
  expect(delivered).toEqual([1]);
  // Two more within the minute: they wait for the next batch, and the cap (4, one used) has room for them.
  later(15_000);
  engine.ingest(row.id, [event(2), event(3)]);
  await Bun.sleep(5);
  expect(engine.get(row.id).counts).toMatchObject({ waiting: 2, capped: 0 });
  // Three more: five wait, three slots are left this hour, so two are held by the cap.
  engine.ingest(row.id, [event(4), event(5), event(6)]);
  await Bun.sleep(5);
  expect(engine.get(row.id).counts).toMatchObject({ waiting: 5, capped: 2 });
  // The list's read (the route's `counts`) carries it too.
  expect(engine.counts()[row.id]).toMatchObject({ waiting: 5, capped: 2 });
  await engine.readNow(row.id);
  expect(engine.get(row.id).counts.capped).toBe(0);
});

test("a Save that sends an empty model and effort starts the agent with its defaults again", async () => {
  const { engine } = world();
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-super-capped-folder-")));
  restore.push(() => rmSync(folder, { recursive: true, force: true }));
  const row = await engine.create({
    name: "Harbor PRs",
    triggers: [{ kind: "github", repos: ["acme/harbor"] }],
    reach: "needs_me",
    reader: { kind: "new" },
    agent: "claude-code",
    model: "opus",
    effort: "high",
    folder: { path: folder },
    prompt: "Reviews waiting on me.",
  } as never);
  expect(engine.get(row.id)).toMatchObject({ model: "opus", effort: "high", curator: { kind: "launch", model: "opus", effort: "high" } });
  const saved = await engine.update(row.id, { reader: { kind: "new" }, agent: "claude-code", model: "", effort: "" } as never);
  expect(saved.model).toBeUndefined();
  expect(saved.effort).toBeUndefined();
  expect(saved.curator).toMatchObject({ kind: "launch", agent: "claude-code" });
  expect(saved.curator && "model" in saved.curator).toBe(false);
  expect(saved.curator && "effort" in saved.curator).toBe(false);
});
