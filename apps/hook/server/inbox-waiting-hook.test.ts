/**
 * `plannotator inbox waiting-hook`: what it hands the Inbox from Claude Code's Stop input. What breaks if this fails: the
 * row names nothing or the wrong job, an older Claude Code (no list) clears what is known, or a session the Inbox did
 * not start reports to it.
 */
import { expect, test } from "bun:test";
import { sendWaiting } from "./inbox-waiting-hook";

const ENV = { PLANNOTATOR_LAUNCH: "lch_01J00000000000000000000000", PLANNOTATOR_LAUNCH_KEY: "k".repeat(64) };

async function sent(stop: object, env: Record<string, string> = ENV) {
  const calls: { url: string; body: unknown; auth: string | null }[] = [];
  await sendWaiting({
    stdin: JSON.stringify({ hook_event_name: "Stop", ...stop }),
    env,
    dataDir: "/nowhere",
    at: 1_700,
    registry: () => ({ port: 4100, token: "tok" }),
    fetch: (async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)), auth: new Headers(init.headers).get("authorization") });
      return Response.json({ ok: true });
    }) as unknown as typeof fetch,
  });
  return calls;
}

test("each job goes by its own description, else its command; none left is an empty list, which clears", async () => {
  const background_tasks = [
    { id: "b1", type: "shell", status: "running", description: "Run the boat tests", command: "offload run" },
    { id: "m1", type: "monitor", status: "running", description: " ", command: "tail -f build.log" },
    { id: "x1", type: "shell", status: "running", description: "" },
  ];
  expect(await sent({ background_tasks })).toEqual([
    { url: `http://127.0.0.1:4100/api/inbox/launch/${ENV.PLANNOTATOR_LAUNCH}/waiting`, auth: "Bearer tok", body: { key: ENV.PLANNOTATOR_LAUNCH_KEY, jobs: [{ id: "b1", what: "Run the boat tests" }, { id: "m1", what: "tail -f build.log" }], at: 1_700 } },
  ]);
  expect((await sent({ background_tasks: [] }))[0]!.body).toMatchObject({ jobs: [] });
});

test("an older Claude Code's Stop (no list) and a session the Inbox did not start send nothing", async () => {
  expect(await sent({})).toEqual([]);
  expect(await sent({ background_tasks: [{ id: "b1", description: "x" }] }, {})).toEqual([]);
});

test("every job is sent, however many, each with its words kept short", async () => {
  const background_tasks = Array.from({ length: 120 }, (_, i) => ({ id: `b${i}`, description: "x".repeat(5_000) }));
  const { jobs } = (await sent({ background_tasks }))[0]!.body as { jobs: { id: string; what: string }[] };
  expect(jobs).toHaveLength(120);
  expect(Math.max(...jobs.map((job) => job.what.length))).toBeLessThanOrEqual(300);
});
