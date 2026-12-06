/**
 * An Oh My Pi session polls as host `pi` (it runs Plannotator's Pi extension); the Inbox knows it from its poll
 * (`runtimeOfSession`). Combine's "Who writes it" and Tidy's picker name each agent "<Agent> · <title or project>"
 * (`inboxCombineAgentLabel`) from the name the server gives: an Oh My Pi session reads "Oh My Pi · …", as New message's
 * To list names it, and a plain Pi session still reads "Pi · …".
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_OH_MY_PI_RUNTIME, inboxCombineAgentLabel, type InboxAgentRuntime, type InboxCombinePlan, type InboxTidyPlan, type InboxTidyRun } from "@plannotator/core/inbox-types";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createInboxCombine } from "./inbox-combine";
import { createInboxTidy } from "./inbox-tidy";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-omp-name-"));
  roots.push(dir);
  const clock = { now: Date.parse("2026-12-06T10:00:00.000Z") };
  const store = InboxStore.open(dir, { now: () => new Date((clock.now += 1000)) });
  const quill = store.ensureProject({ name: "quill-docs", root: "/work/quill-docs" });
  const harbor = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  // Both poll as host `pi`; only ses_omp's poll said it runs in Oh My Pi. ses_omp_idle wrote in no picked thread.
  const live = new Set(["ses_omp", "ses_pi", "ses_omp_idle"]);
  const runtimeOf = (session: string): InboxAgentRuntime | undefined => (session.startsWith("ses_omp") ? INBOX_OH_MY_PI_RUNTIME : undefined);
  const common = {
    store,
    serverSession: "srv",
    idleSince: () => null,
    runtimeOf,
    readBody: (req: Request) => req.json() as Promise<Record<string, unknown>>,
    json: (body: unknown, status = 200) => Response.json(body, { status }),
    now: () => clock.now,
  };
  const tidy = createInboxTidy({ ...common, deliveryConnectionOf: (session) => (live.has(session) ? { busy: false } : null), mcpAgents: () => [], boardOn: () => false });
  const combine = createInboxCombine({
    ...common,
    reachFor: () => tidy.reachFor(),
    liveSessions: () => [...live].map((session) => ({ session, host: "pi", root: session === "ses_omp_idle" ? "/work/harbor" : null })),
  });
  const send = (session: string, projectId: string, subject: string) =>
    store.sendMessage({ project_id: projectId, author: { kind: "agent", host: "pi", session, name: null }, subject, body: `${subject}.` }).message;
  const omp = send("ses_omp", quill.id, "Docs nav");
  const pi = send("ses_pi", harbor.id, "Retry worker backoff");
  send("ses_omp_idle", harbor.id, "Deploy keys");
  const route = async (handler: { route: (req: Request, url: URL) => Promise<Response | null> | Response | null }, method: string, path: string, body?: Record<string, unknown>) => {
    const url = `http://127.0.0.1${path}`;
    const res = await handler.route(new Request(url, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify({ serverSession: "srv", ...body }) : undefined }), new URL(url));
    return (await res!.json()) as Record<string, unknown>;
  };
  return { tidy, combine, route, omp, pi };
}

test("Combine names an Oh My Pi session's agent Oh My Pi, a Pi session's Pi, whether it wrote in a pick or not", async () => {
  const { combine, route, omp, pi } = setup();
  const plan = (await route(combine, "GET", `/api/inbox/combine?threads=${omp.id},${pi.id}&all=1`)) as unknown as InboxCombinePlan;
  const agents = plan.agents!;
  expect(Object.fromEntries(agents.map((a) => [a.session, inboxCombineAgentLabel(a, agents)]))).toEqual({
    ses_omp: "Oh My Pi · quill-docs",
    ses_pi: "Pi · harbor",
    ses_omp_idle: "Oh My Pi · harbor",
  });
  // The window's own list (no `all`): only the ones that wrote in a pick.
  const wrote = ((await route(combine, "GET", `/api/inbox/combine?threads=${omp.id},${pi.id}`)) as unknown as InboxCombinePlan).agents!;
  expect(wrote.map((a) => inboxCombineAgentLabel(a, wrote)).sort()).toEqual(["Oh My Pi · quill-docs", "Pi · harbor"]);
});

test("Tidy's picker and its run name an Oh My Pi session's agent Oh My Pi, a Pi session's Pi", async () => {
  const { tidy, route, omp, pi } = setup();
  const plan = (await route(tidy, "GET", `/api/inbox/tidy?threads=${omp.id},${pi.id}`)) as unknown as InboxTidyPlan;
  expect(Object.fromEntries(plan.agents.map((a) => [a.session, inboxCombineAgentLabel(a, plan.agents)]))).toEqual({
    ses_omp: "Oh My Pi · quill-docs",
    ses_pi: "Pi · harbor",
  });
  await route(tidy, "POST", "/api/inbox/tidy", { sessions: ["ses_omp", "ses_pi"], idempotency_key: "k1", thread_ids: [omp.id, pi.id] });
  const run = ((await route(tidy, "GET", "/api/inbox/tidy")) as unknown as InboxTidyPlan).run as InboxTidyRun;
  expect(Object.fromEntries(run.agents.map((a) => [a.session, a.name]))).toEqual({ ses_omp: "Oh My Pi", ses_pi: "Pi" });
});
