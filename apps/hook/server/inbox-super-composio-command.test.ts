/**
 * `plannotator inbox composio <run> list|run` (inbox-super-composio-command.ts): what it sends to the Inbox, what it
 * prints, and that it sends nothing when Super Threads are off or its arguments are wrong. A fake route: no Inbox.
 */
import { describe, expect, test } from "bun:test";
import { runInboxSuperComposioCommand } from "./inbox-super-composio-command";

function harness(answer: { status: number; json: unknown } = { status: 200, json: { ok: true, text: "PAGERDUTY_LIST_INCIDENTS: List incidents." } }, superOn = true) {
  const sent: Array<{ path: string; body: unknown }> = [];
  const out: string[] = [];
  const err: string[] = [];
  const run = (argv: string[]) =>
    runInboxSuperComposioCommand(argv, {
      ensureRunning: async () => {
        throw new Error("no Inbox in a test");
      },
      superOn: () => superOn,
      out: (t) => void out.push(t),
      err: (t) => void err.push(t),
      fetchRoute: async (path, init) => {
        sent.push({ path, body: JSON.parse(String(init?.body)) });
        return Response.json(answer.json, { status: answer.status });
      },
    });
  return { run, sent, out, err };
}

const RUN = "swr_01JX0000000000000000000000";

describe("plannotator inbox composio", () => {
  test("list and run send the check's run to the watch route and print the Inbox's answer", async () => {
    const h = harness();
    expect(await h.run([RUN, "list", "--search", "incidents"])).toBe(0);
    expect(await h.run([RUN, "run", "PAGERDUTY_LIST_INCIDENTS", '{"statuses":["triggered"]}'])).toBe(0);
    expect(await h.run([RUN, "list", "--app=linear", "--search", "open issues"])).toBe(0);
    expect(h.sent).toEqual([
      { path: "/api/inbox/super/watch/composio", body: { run: RUN, action: "list", search: "incidents" } },
      { path: "/api/inbox/super/watch/composio", body: { run: RUN, action: "run", tool: "PAGERDUTY_LIST_INCIDENTS", arguments: { statuses: ["triggered"] } } },
      { path: "/api/inbox/super/watch/composio", body: { run: RUN, action: "list", app: "linear", search: "open issues" } },
    ]);
    expect(h.out[0]).toBe("PAGERDUTY_LIST_INCIDENTS: List incidents.\n");
  });

  test("a refusal prints its code and words and exits 1", async () => {
    const h = harness({ status: 400, json: { code: "watch_looks_only", error: "A watch only looks. PAGERDUTY_CREATE_INCIDENT changes things, so it was not run." } });
    expect(await h.run([RUN, "run", "PAGERDUTY_CREATE_INCIDENT", "{}"])).toBe(1);
    expect(h.err.join("")).toBe("watch_looks_only: A watch only looks. PAGERDUTY_CREATE_INCIDENT changes things, so it was not run.\n");
  });

  test("arguments that are not one JSON object, or Super Threads off, send nothing", async () => {
    const h = harness();
    expect(await h.run([RUN, "run", "PAGERDUTY_LIST_INCIDENTS", "{not json"])).toBe(2);
    expect(await h.run([RUN, "run", "PAGERDUTY_LIST_INCIDENTS", "[1]"])).toBe(2);
    expect(await h.run([RUN, "delete"])).toBe(2);
    const off = harness(undefined, false);
    expect(await off.run([RUN, "list"])).toBe(1);
    expect(off.err.join("")).toContain("super_threads_off");
    expect([...h.sent, ...off.sent]).toEqual([]);
  });
});
