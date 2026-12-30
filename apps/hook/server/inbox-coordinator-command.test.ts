/**
 * `plannotator inbox coordinator …` (inbox-coordinator-command.ts): its arguments, what it sends, and its exit codes,
 * against a stand-in for the Inbox's route (no Inbox is started). What regresses if one fails: a verb or flag read
 * wrong, bad usage that does not exit 2, a refusal that does not exit 1 with `<code>: <message>`, `--json` that prints
 * more than one value, the help shown while the switch is off, or a paired cloud agent let through.
 */
import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxRegistryEntry } from "@plannotator/shared/inbox/registry";
import { parseCoordinatorCommand, runInboxCoordinatorCommand, TAKES } from "./inbox-coordinator-command";
import { INBOX_COORDINATOR_HELP } from "./inbox-coordinator-help";

describe("parse", () => {
  test("an ask takes a stable key, a source on creation and the three request states", () => {
    const args = ["ask", "mac", "--name", "Clean install", "--from", "msg_one", "--state", "in-progress", "--json"];
    expect(parseCoordinatorCommand(args)).toMatchObject({ ok: true, json: true, call: { verb: "ask", key: "mac", from: "msg_one", name: "Clean install", state: "in-progress" } });
    expect(parseCoordinatorCommand(["ask", "mac", "--state", "complete"])).toMatchObject({ ok: true, call: { key: "mac", state: "complete" } });
    expect(parseCoordinatorCommand(["asks"])).toMatchObject({ ok: true, call: { verb: "asks" } });
    expect(parseCoordinatorCommand(["ask", "mac", "--thread", "msg_a", "--thread", "msg_b"])).toEqual({ ok: true, session: null, json: false, stdin: false, call: { verb: "ask", key: "mac", threads: ["msg_a", "msg_b"] } });
    expect(parseCoordinatorCommand(["ask", "mac", "--no-thread"])).toMatchObject({ ok: true, call: { verb: "ask", key: "mac", threads: [] } });
    expect(parseCoordinatorCommand(["ask", "mac", "--no-thread", "--thread", "msg_a"])).toMatchObject({ ok: false });
    expect(parseCoordinatorCommand(["ask", "mac", "--remove"])).toEqual({ ok: true, session: null, json: false, stdin: false, call: { verb: "ask", key: "mac", remove: true } });
    for (const extra of [["--state", "complete"], ["--name", "x"], ["--from", "msg_a"], ["--thread", "msg_a"], ["--no-thread"], ["other"]]) expect(parseCoordinatorCommand(["ask", "mac", "--remove", ...extra])).toMatchObject({ ok: false });
    expect(parseCoordinatorCommand(["ask", "two words", "--remove"])).toMatchObject({ ok: false });
    expect(parseCoordinatorCommand(["asks", "--remove"])).toMatchObject({ ok: false });
    // A goal the Inbox named: kept with why, or folded into another; alone, never with other changes.
    expect(parseCoordinatorCommand(["ask", "mac", "--keep", "Waits for the release."])).toMatchObject({ ok: true, call: { verb: "ask", key: "mac", keep: "Waits for the release." } });
    expect(parseCoordinatorCommand(["ask", "mac", "--keep", "Asked.", "--waits-on", "msg_a/q-1"])).toMatchObject({ ok: true, call: { key: "mac", keep: "Asked.", waits_on: "msg_a/q-1" } });
    for (const argv of [["ask", "mac", "--waits-on", "msg_a/q-1"], ["ask", "mac", "--into", "x", "--waits-on", "msg_a/q-1"]]) expect(parseCoordinatorCommand(argv)).toMatchObject({ ok: false });
    expect(parseCoordinatorCommand(["ask", "mac2", "--into", "mac"])).toMatchObject({ ok: true, call: { verb: "ask", key: "mac2", into: "mac" } });
    for (const argv of [["ask", "mac", "--keep", " "], ["ask", "mac", "--keep", "why", "--state", "open"], ["ask", "mac", "--into", "a b"], ["ask", "mac", "--keep", "why", "--into", "x"], ["ask", "mac", "--into", "x", "--thread", "msg_a"]]) expect(parseCoordinatorCommand(argv)).toMatchObject({ ok: false });
    expect(parseCoordinatorCommand(["ask", "mac", "--unfold"])).toMatchObject({ ok: true, call: { verb: "ask", key: "mac", unfold: true } });
    expect(parseCoordinatorCommand(["ask", "mac", "--unfold", "--state", "open"])).toMatchObject({ ok: false });
    expect(parseCoordinatorCommand(["ask", "mac", "--pause", "Waits for team accounts."])).toMatchObject({ ok: true, call: { verb: "ask", key: "mac", pause: "Waits for team accounts." } });
    for (const argv of [["ask", "mac", "--pause", " "], ["ask", "mac", "--pause", "why", "--state", "open"], ["ask", "mac", "--pause", "why", "--keep", "x"]]) expect(parseCoordinatorCommand(argv)).toMatchObject({ ok: false });
    expect(parseCoordinatorCommand(["asks", "--check"])).toMatchObject({ ok: true, call: { verb: "asks", check: true } });
    for (const argv of [["asks", "--check", "--state", "open"], ["asks", "mac", "--check"]]) expect(parseCoordinatorCommand(argv)).toMatchObject({ ok: false });
    for (const argv of [["ask", "mac"], ["ask", "a b", "--state", "open"], ["ask", "mac", "--state", "working"], ["asks", "--from", "msg_one"], ["list", "--state", "complete"]]) {
      expect(parseCoordinatorCommand(argv).ok).toBe(false);
    }
  });

  test("steps lists or corrects exact labels, never a change without a reason", () => {
    const list = ["steps", "msg_01FERN"];
    expect(parseCoordinatorCommand(list)).toMatchObject({ ok: true, call: { verb: "steps", thread: list[1] } });
    expect(parseCoordinatorCommand([...list, "Open PR", "Merge", "--to", "Codex 2", "--as", "done", "--why", "It landed."])).toMatchObject({
      ok: true, call: { steps: ["Open PR", "Merge"], to: "Codex 2", as: "done", why: "It landed." },
    });
    for (const extra of [["Merge"], ["Merge", "--as", "done"], ["Merge", "--why", "Yes"], ["--as", "done", "--why", "Yes"], ["Merge", "--as", "active", "--why", "Yes"], ["Merge", "--as", "done", "--why", " "]]) {
      expect(parseCoordinatorCommand([...list, ...extra]).ok).toBe(false);
    }
  });

  test("each verb's words and flags", () => {
    const call = (argv: string[]) => {
      const parsed = parseCoordinatorCommand(argv);
      return parsed.ok ? { ...parsed.call, ...(parsed.json ? { json: true } : {}), ...(parsed.stdin ? { stdin: true } : {}) } : parsed.error;
    };
    expect(call(["list", "--state", "stuck", "--json"])).toEqual({ verb: "list", state: "stuck", json: true });
    expect(call(["show", "msg_01FERN", "--any"])).toEqual({ verb: "show", thread: "msg_01FERN", any: true });
    expect(call(["person"])).toEqual({ verb: "person" });
    expect(call(["person", "msg_01LEDGER"])).toEqual({ verb: "person", thread: "msg_01LEDGER" });
    expect(call(["status", "msg_01QUILL", "tests", "red", "since", "08:50"])).toEqual({ verb: "status", thread: "msg_01QUILL", line: "tests red since 08:50" });
    expect(call(["summary", "-"])).toEqual({ verb: "summary", stdin: true });
    expect(call(["summary", "Stuck: Ledger", "Merged: links"])).toEqual({ verb: "summary", text: "Stuck: Ledger\nMerged: links" });
    expect(call(["summary", "--clear"])).toEqual({ verb: "summary", clear: true });
    expect(call(["quiet", "msg_01LEDGER"])).toEqual({ verb: "quiet", thread: "msg_01LEDGER" });
    expect(call(["unquiet", "msg_01LEDGER"])).toEqual({ verb: "unquiet", thread: "msg_01LEDGER" });
    expect(call(["correct", "msg_01LEDGER", "--as", "waiting", "--why", "Waits for Friday."])).toEqual({ verb: "correct", thread: "msg_01LEDGER", as: "waiting", why: "Waits for Friday." });
    expect(call(["correct", "msg_01LEDGER", "--clear"])).toEqual({ verb: "correct", thread: "msg_01LEDGER", clear: true });
    expect(call(["point", "msg_01LEDGER"])).toEqual({ verb: "point", thread: "msg_01LEDGER" });
    expect(call(["start", "--agent", "codex", "--project", "ledger", "--name", "Ledger rounding bug", "--body", "Fix it."])).toEqual({ verb: "start", agent: "codex", project: "ledger", name: "Ledger rounding bug", body: "Fix it." });
    expect(call(["start", "--folder", "~/harbor", "--name", "Dry run", "--body", "-"])).toEqual({ verb: "start", folder: "~/harbor", name: "Dry run", stdin: true });
    expect(call(["start", "--agent", "codex", "--model", "gpt-6.2-astra", "--effort", "high", "--project", "ledger", "--name", "n", "--body", "b"])).toEqual({ verb: "start", agent: "codex", model: "gpt-6.2-astra", effort: "high", project: "ledger", name: "n", body: "b" });
    // `--in boat`: on the person's boat account; anything else there is refused, never started somewhere else.
    expect(call(["start", "--agent", "codex", "--project", "ledger", "--in", "boat", "--name", "n", "--body", "b"])).toEqual({ verb: "start", agent: "codex", project: "ledger", in: "boat", name: "n", body: "b" });
    expect(call(["tell", "msg_01QUILL", "PR", "#212", "merged."])).toEqual({ verb: "tell", thread: "msg_01QUILL", text: "PR #212 merged." });
    expect(call(["tell", "msg_01QUILL", "-"])).toEqual({ verb: "tell", thread: "msg_01QUILL", stdin: true });
    // Another agent there, by a name with a space; the flag in either place, and never read as words.
    for (const argv of [["tell", "msg_01QUILL", "--to", "Claude Code 2", "Look again."], ["tell", "--to", "Claude Code 2", "msg_01QUILL", "Look again."]]) expect(call(argv)).toEqual({ verb: "tell", thread: "msg_01QUILL", to: "Claude Code 2", text: "Look again." });
    expect(parseCoordinatorCommand(["tell", "msg_01QUILL", "--to", " ", "Look again."]).ok).toBe(false);
    // To another coordinator: news unless it asks; an answer goes to the question, not to a name.
    expect(call(["write", "Release desk", "Two", "builds", "start."])).toEqual({ verb: "write", to: "Release desk", kind: "news", text: "Two builds start." });
    expect(call(["write", "Release desk", "--question", "-"])).toEqual({ verb: "write", to: "Release desk", kind: "question", stdin: true });
    expect(call(["write", "--answer", "i4101", "We do."])).toEqual({ verb: "write", item: "i4101", text: "We do." });
    for (const argv of [["write", "Release desk"], ["write", "--answer", "i4101"], ["write", "--answer", "Release desk", "Yes."], ["write", "--answer", "i4101", "--question", "Yes?"]]) expect(parseCoordinatorCommand(argv).ok).toBe(false);
    for (const verb of ["adopt", "release", "done", "stop"]) expect(call([verb, "msg_01HARBOR"])).toEqual({ verb, thread: "msg_01HARBOR" });
    expect(call(["restart", "msg_01LEDGER"])).toEqual({ verb: "restart", thread: "msg_01LEDGER" });
    expect(call(["restart", "msg_01LEDGER", "Fix", "only", "totals.ts."])).toEqual({ verb: "restart", thread: "msg_01LEDGER", text: "Fix only totals.ts." });
    expect(call(["restart", "msg_01LEDGER", "-"])).toEqual({ verb: "restart", thread: "msg_01LEDGER", stdin: true });
    expect(call(["agents", "--json"])).toEqual({ verb: "agents", json: true });
    expect(call(["usage", "--json"])).toEqual({ verb: "usage", json: true });
    expect(call(["usage", "codex"])).toBe("coordinator usage takes no words.");
    expect(call(["send", "cloud.3f9a1c2b7d4e", "--name", "Weekly changelog", "--body", "Draft it."])).toEqual({ verb: "send", to: "cloud.3f9a1c2b7d4e", name: "Weekly changelog", body: "Draft it." });
    expect(call(["send", "ses_ledger", "--name", "Weekly changelog", "--body", "-"])).toEqual({ verb: "send", to: "ses_ledger", name: "Weekly changelog", stdin: true });
    expect(call(["pass", "start"])).toEqual({ verb: "pass", pass: "start" });
    expect(call(["pass", "done", "--json"])).toEqual({ verb: "pass", pass: "done", json: true });
  });

  test("open: an id goes as it is; a path is made absolute against the command's folder", () => {
    expect(parseCoordinatorCommand(["open", "msg_01LEDGER"], "/work/site")).toMatchObject({ ok: true, call: { verb: "open", thread: "msg_01LEDGER" } });
    expect(parseCoordinatorCommand(["open", "design/landing.png", "--json"], "/work/site")).toMatchObject({ ok: true, json: true, call: { verb: "open", path: "/work/site/design/landing.png" } });
    expect(parseCoordinatorCommand(["open", "../shots/a.png"], "/work/site")).toMatchObject({ ok: true, call: { path: "/work/shots/a.png" } });
    expect(parseCoordinatorCommand(["open", "/tmp/x.html"], "/work/site")).toMatchObject({ ok: true, call: { path: "/tmp/x.html" } });
    for (const argv of [["open"], ["open", "a.png", "b.png"], ["open", "a.png", "--any"]]) expect(parseCoordinatorCommand(argv).ok).toBe(false);
  });

  test("a worker's questions and plans: pass-up, take-back, answer with one --pick per choice, plan start or send-back", () => {
    const call = (argv: string[]) => {
      const parsed = parseCoordinatorCommand(argv);
      return parsed.ok ? { ...parsed.call, ...(parsed.stdin ? { stdin: parsed.stdin } : {}) } : parsed.error;
    };
    expect(call(["pass-up", "msg_01Q2/q-9a1c", "--why", "It deletes backups."])).toEqual({ verb: "pass-up", item: "msg_01Q2/q-9a1c", why: "It deletes backups." });
    expect(call(["pass-up", "msg_01PLAN"])).toEqual({ verb: "pass-up", item: "msg_01PLAN" });
    expect(call(["take-back", "msg_01PLAN"])).toEqual({ verb: "take-back", item: "msg_01PLAN" });
    expect(call(["answer", "msg_01Q2/q-9a1c", "--pick", "macOS", "--pick", "Linux", "--why", "Both ship."])).toEqual({ verb: "answer", question: "msg_01Q2/q-9a1c", pick: ["macOS", "Linux"], why: "Both ship." });
    expect(call(["answer", "msg_01Q2/q-9a1c", "--words", "Harbor 2"])).toEqual({ verb: "answer", question: "msg_01Q2/q-9a1c", words: "Harbor 2" });
    expect(call(["answer", "msg_01Q2/q-9a1c", "--words", "-"])).toEqual({ verb: "answer", question: "msg_01Q2/q-9a1c", stdin: "words" });
    expect(call(["plan", "msg_01PLAN", "start"])).toEqual({ verb: "plan", message: "msg_01PLAN", outcome: "start" });
    expect(call(["plan", "msg_01PLAN", "send-back", "--comments", "Keep 03:00."])).toEqual({ verb: "plan", message: "msg_01PLAN", outcome: "send_back", comments: "Keep 03:00." });
    expect(call(["plan", "msg_01PLAN", "send-back", "--comments", "-"])).toEqual({ verb: "plan", message: "msg_01PLAN", outcome: "send_back", stdin: "comments" });
    for (const argv of [["pass-up"], ["pass-up", "a", "b"], ["take-back"], ["take-back", "msg_1", "--why", "x"], ["answer", "msg_1/q"], ["answer", "msg_1", "--pick", "A"], ["answer", "msg_1/q", "--pick", "A", "--words", "w"], ["answer", "msg_1/q", "--pick", " "], ["plan", "msg_1"], ["plan", "msg_1", "approve"], ["plan", "msg_1", "send-back"], ["plan", "msg_1", "start", "--comments", "x"], ["plan", "msg_1", "start", "x"]]) {
      expect(parseCoordinatorCommand(argv).ok).toBe(false);
    }
  });

  test("bad usage is refused with words", () => {
    for (const argv of [["start", "--agent", "codex"], ["start", "--project", "ledger", "--folder", "~/x", "--name", "n", "--body", "b"], ["start", "--project", "ledger", "--name", "n"], ["start", "--project", "ledger", "--name", "n", "--body", "b", "stray"], ["tell", "msg_1"], ["adopt"], ["done", "a", "b"], ["release", "msg_1", "--why", "x"], ["stop"], ["stop", "a", "b"], ["restart"], ["pass"], ["pass", "begin"], ["pass", "start", "x"], ["wait"], ["list", "msg_1"], ["show"], ["status", "msg_1"], ["summary"], ["summary", "--clear", "x"], ["flag", "msg_1/q"], ["flag", "msg_1/q", "--why"], ["show", "msg_1", "--state", "x"], ["list", "--bogus"], ["point", "a", "b"], ["quiet"], ["unquiet", "a", "b"], ["correct", "msg_1"], ["correct", "msg_1", "--as", "done"], ["correct", "msg_1", "--as", "waiting", "--clear"], ["correct", "msg_1", "--clear", "--why", "x"], ["correct", "--as", "working"], ["list", "--state", "shipped"], ["agents", "x"], ["send", "--name", "n", "--body", "b"], ["send", "ses_1", "--name", "n"], ["send", "ses_1", "ses_2", "--name", "n", "--body", "b"], ["send", "ses_1", "--agent", "codex", "--name", "n", "--body", "b"], ["send", "ses_1", "--model", "m", "--name", "n", "--body", "b"], ["start", "--effort", "", "--project", "ledger", "--name", "n", "--body", "b"], ["start", "--in", "rex", "--project", "ledger", "--name", "n", "--body", "b"], ["start", "--in", "--project", "ledger", "--name", "n", "--body", "b"]]) {
      expect(parseCoordinatorCommand(argv).ok).toBe(false);
    }
  });
});

describe("run", () => {
  const ENV = { CLAUDECODE: "1" };
  function harness(answer: { status: number; json: unknown } = { status: 200, json: { text: "msg_1 · working", json: { open: 1 } } }, on = true) {
    const sent: { path: string; body: Record<string, unknown> }[] = [];
    const out: string[] = [];
    const err: string[] = [];
    const deps = {
      env: ENV as Record<string, string | undefined>,
      ensureRunning: async () => {
        throw new Error("no Inbox in this test");
      },
      out: (text: string) => void out.push(text),
      err: (text: string) => void err.push(text),
      readStdin: async () => "Stuck: Ledger\nMerged: links\n",
      fetchRoute: async (path: string, init?: { body?: string }) => {
        sent.push({ path, body: JSON.parse(init?.body ?? "{}") });
        return Response.json(answer.json, { status: answer.status });
      },
      coordinatorOn: () => on,
      runningInbox: async () => null,
    };
    return { deps, sent, out, err };
  }

  test("an ask carries a result and pictures in the same call as completion", () => {
    const flags = ["--result", "The title moved.", "--show", "msg_a/1,msg_b/2"];
    expect(parseCoordinatorCommand(["ask", "title", "--state", "complete", ...flags])).toMatchObject({
      ok: true, call: { key: "title", result: flags[1], show: flags[3], state: "complete" },
    });
    expect(parseCoordinatorCommand(["ask", "title", "--remove", ...flags]).ok).toBe(false);
    expect(parseCoordinatorCommand(["ask", "title", "--show", "msg_a/1 Before, msg_b/2 Now"])).toMatchObject({ ok: true, call: { key: "title", show: "msg_a/1 Before, msg_b/2 Now" } });
    expect(parseCoordinatorCommand(["ask", "title", "--result", "Done."]).ok).toBe(false);
    const given = ["--link", "#12", "--link", "msg_a/1 Sizes", "--unlink", "#9", "--now", "Built.", "--quote", ""];
    expect(parseCoordinatorCommand(["ask", "title", ...given])).toMatchObject({ ok: true, call: { key: "title", links: ["#12", "msg_a/1 Sizes"], unlinks: ["#9"], now: "Built.", quote: "" } });
    for (const argv of [["ask", "title", "--remove", "--link", "#12"], ["asks", "--link", "#12"], ["ask", "title", "--link"]]) expect(parseCoordinatorCommand(argv).ok).toBe(false);
  });

  test("--file gives a command its text from a file, whole, however the shell wrote it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "plannotator-coordinator-file-"));
    const words = 'He said "go", é 日本 “curly”.\n\n100% of $HOME & done.';
    const session = ["--session", "claude-code:ses_coord"];
    try {
      writeFileSync(join(dir, "plain.md"), words);
      writeFileSync(join(dir, "bom.md"), `\uFEFF${words}\r\n`);
      writeFileSync(join(dir, "utf16.md"), Buffer.from(`\uFEFF${words}`, "utf16le"));
      writeFileSync(join(dir, "empty.md"), "\r\n");
      for (const name of ["plain.md", "bom.md", "utf16.md"]) {
        const h = harness();
        expect(await runInboxCoordinatorCommand(["tell", "msg_a", "--file", join(dir, name), ...session], h.deps)).toBe(0);
        expect(h.sent.at(-1)!.body).toMatchObject({ verb: "tell", thread: "msg_a", text: words });
        expect(await runInboxCoordinatorCommand(["start", "--project", "ledger", "--name", "Bug", "--file", join(dir, name), ...session], h.deps)).toBe(0);
        expect(h.sent.at(-1)!.body).toMatchObject({ verb: "start", body: words });
      }
      for (const argv of [["tell", "msg_a", "--file", join(dir, "gone.md")], ["tell", "msg_a", "--file", join(dir, "empty.md")], ["ask", "mac", "--file", join(dir, "empty.md")], ["tell", "msg_a", "and these", "--file", join(dir, "plain.md")], ["start", "--project", "ledger", "--name", "Bug", "--body", "x", "--file", join(dir, "plain.md")], ["stop", "msg_a", "--file", join(dir, "plain.md")]]) {
        const h = harness();
        expect({ argv, code: await runInboxCoordinatorCommand([...argv, ...session], h.deps), calls: h.sent.length }).toEqual({ argv, code: 2, calls: 0 });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("ask --details: text, stdin or empty to clear; a pipe that brought nothing changes nothing; asks takes one key", async () => {
    expect(parseCoordinatorCommand(["ask", "mac", "--details", "Wants: a clean Mac."])).toMatchObject({ ok: true, stdin: false, call: { verb: "ask", key: "mac", details: "Wants: a clean Mac." } });
    expect(parseCoordinatorCommand(["ask", "mac", "--details", ""])).toMatchObject({ ok: true, call: { key: "mac", details: "" } });
    expect(parseCoordinatorCommand(["ask", "mac", "--remove", "--details", "x"]).ok).toBe(false);
    expect(parseCoordinatorCommand(["asks", "mac"])).toMatchObject({ ok: true, call: { verb: "asks", key: "mac" } });
    for (const argv of [["asks", "mac", "two"], ["asks", "two words"], ["asks", "--details", "x"], ["list", "--details", "x"]]) expect(parseCoordinatorCommand(argv).ok).toBe(false);
    const piped = harness();
    const argv = ["ask", "mac", "--state", "complete", "--details", "-", "--session", "claude-code:ses_coord"];
    expect(await runInboxCoordinatorCommand(argv, { ...piped.deps, readStdin: async () => "Wants: a clean Mac.\n\nLeft: the dialog.\n" })).toBe(0);
    expect(piped.sent[0]!.body).toMatchObject({ verb: "ask", key: "mac", state: "complete", details: "Wants: a clean Mac.\n\nLeft: the dialog." });
    const empty = harness();
    expect(await runInboxCoordinatorCommand(argv, { ...empty.deps, readStdin: async () => "\n" })).toBe(2);
    expect(empty.sent).toEqual([]);
  });

  test("several threads in one command: one request each, the same thread once, a line each as it is done; a refusal does not stop the rest", async () => {
    const ids = (argv: string[]) => {
      const parsed = parseCoordinatorCommand(argv);
      return parsed.ok ? (parsed.each ?? [parsed.call]).map((c) => [c.thread ?? c.question ?? c.item, c.text ?? c.words ?? c.pick?.join() ?? c.why]) : parsed.error;
    };
    expect(ids(["tell", "msg_a", "i12", "msg_c", "PR", "#212", "merged."])).toEqual(["msg_a", "i12", "msg_c"].map((id) => [id, "PR #212 merged."]));
    // Words that start with a thread's id are words; ids with no words tell nobody anything.
    expect(ids(["tell", "msg_a", "msg_b is merged."])).toEqual([["msg_a", "msg_b is merged."]]);
    for (const argv of [["tell", "msg_a", "msg_b"], ["tell", "msg_a", "msg_b", "--to", "Codex", "Hi."], ["close", "msg_a", "all of them"], ["stop", "msg_a", "msg_b"], ["answer", "i1", "yes", "--pick", "Yes"]]) expect(parseCoordinatorCommand(argv).ok).toBe(false);
    expect(ids(["answer", "i1", "msg_q/q-1", "--pick", "Yes"])).toEqual([["i1", "Yes"], ["msg_q/q-1", "Yes"]]);
    expect(ids(["pass-up", "msg_p", "i3", "--why", "Theirs."])).toEqual([["msg_p", "Theirs."], ["i3", "Theirs."]]);

    const world = (answer: (body: Record<string, unknown>) => Response) => {
      const h = harness();
      return { ...h, deps: { ...h.deps, fetchRoute: async (path: string, init?: { body?: string }) => {
        const body = JSON.parse(init?.body ?? "{}") as Record<string, unknown>;
        h.sent.push({ path, body });
        return body.op === "threads" ? Response.json({ text: "", json: { threads: { i1: "msg_a", i2: "msg_b", i3: "msg_a" } } }) : answer(body);
      } } };
    };
    const session = ["--session", "claude-code:ses_coord"];
    const some = world((body) => (body.thread === "msg_b" ? Response.json({ code: "agent_working", error: "Its agent works." }, { status: 409 }) : Response.json({ text: "Closed.", json: {} })));
    expect(await runInboxCoordinatorCommand(["close", "i1", "i2", "i3", "msg_c", ...session], some.deps)).toBe(1);
    expect(some.sent.slice(1).map((s) => s.body.thread)).toEqual(["msg_a", "msg_b", "msg_c"]);
    expect(some.out).toEqual(["msg_a: Closed.\n", "msg_b: NOT DONE. agent_working: Its agent works.\n", "msg_c: Closed.\n", "2 of 3 done. Not done: msg_b.\n"]);
    const all = world(() => Response.json({ text: "Told.", json: {} }));
    expect(await runInboxCoordinatorCommand(["tell", "msg_a", "msg_c", "-", ...session], all.deps)).toBe(0);
    expect(all.sent.map((s) => s.body.text)).toEqual(["Stuck: Ledger\nMerged: links", "Stuck: Ledger\nMerged: links"]);

    // No answer: that one may have arrived, so nothing after it is sent and it says which were never tried.
    const gone = world((body) => {
      if (body.thread === "msg_b") throw new Error("timed out");
      return Response.json({ text: "Told.", json: {} });
    });
    expect(await runInboxCoordinatorCommand(["tell", "msg_a", "msg_b", "msg_c", "Go on.", ...session], gone.deps)).toBe(1);
    expect(gone.sent).toHaveLength(2);
    expect(gone.out.at(-1)).toBe("1 of 3 done. Not done: msg_b. Stopped there. Not tried: msg_c\n");
    expect(gone.out[1]).toContain("may have gone through");
  });

  test("remind, forget and wait: each way to be woken parses; wait exits 3 once the chat is no longer a coordinator", async () => {
    expect(parseCoordinatorCommand(["remind", "--thread", "msg_1", "--on", "pr_merged", "--note", "tell Charlie"])).toMatchObject({ ok: true, call: { verb: "remind", thread: "msg_1", on: "pr_merged", note: "tell Charlie" } });
    expect(parseCoordinatorCommand(["remind", "--in", "45m", "--at", "2026-12-04T09:00"]).ok).toBe(false);
    expect(parseCoordinatorCommand(["remind", "--on", "asked"]).ok).toBe(false);
    expect(parseCoordinatorCommand(["forget", "--all"])).toMatchObject({ ok: true, call: { verb: "forget", all: true } });
    expect(parseCoordinatorCommand(["wait", "--any", "--timeout", "30m", "--json"])).toMatchObject({ ok: true, call: { verb: "wait", any: true, timeout: "30m" } });
    expect(parseCoordinatorCommand(["wait", "--thread", "msg_1"]).ok).toBe(false);
    expect(parseCoordinatorCommand(["wait", "--any", "--timeout", "soon"]).ok).toBe(false);
    const ended = harness({ status: 409, json: { code: "coordinator_ended", error: "Stop waiting." } });
    expect(await runInboxCoordinatorCommand(["wait", "--any", "--session", "claude-code:ses_coord"], ended.deps)).toBe(3);
    // Pushed out by newer waits: the loop it ran in ends by itself too.
    const replaced = harness({ status: 409, json: { code: "wait_replaced", error: "More than 4 of your waits were open." } });
    expect(await runInboxCoordinatorCommand(["wait", "--any", "--session", "claude-code:ses_coord"], replaced.deps)).toBe(3);
    const refused = harness({ status: 409, json: { code: "coordinator_ended", error: "That coordinator has ended." } });
    expect(await runInboxCoordinatorCommand(["remind", "--in", "45m", "--session", "claude-code:ses_coord"], refused.deps)).toBe(1);
  });

  test("wait exits 4, never 3, when the Inbox shut down or went away while it waited: a watch loop runs it again", async () => {
    const interrupted = harness({ status: 503, json: { code: "wait_interrupted", error: "The Inbox restarted. Run the same wait again." } });
    expect(await runInboxCoordinatorCommand(["wait", "--any", "--session", "claude-code:ses_coord"], interrupted.deps)).toBe(4);
    expect(interrupted.err.join("")).toBe("wait_interrupted: The Inbox restarted. Run the same wait again.\n");
    const gone = harness();
    gone.deps.fetchRoute = async () => {
      throw new Error("socket closed");
    };
    expect(await runInboxCoordinatorCommand(["wait", "--any", "--session", "claude-code:ses_coord"], gone.deps)).toBe(4);
    // Any other verb whose Inbox did not answer is refused as before.
    expect(await runInboxCoordinatorCommand(["list", "--session", "claude-code:ses_coord"], gone.deps)).toBe(1);
  });

  test("a call sends the verb and who is calling; plain text, or one JSON value with --json; exit 0", async () => {
    const h = harness();
    expect(await runInboxCoordinatorCommand(["list", "--session", "claude-code:ses_coord"], h.deps)).toBe(0);
    expect(h.sent).toEqual([{ path: "/api/inbox/coordinator", body: { verb: "list", by: { host: "claude-code", session: "ses_coord", name: expect.any(String) } } }]);
    expect(h.out).toEqual(["msg_1 · working\n"]);
    expect(await runInboxCoordinatorCommand(["list", "--json", "--session", "claude-code:ses_coord"], h.deps)).toBe(0);
    expect(JSON.parse(h.out[1]!)).toEqual({ open: 1 });
    expect(await runInboxCoordinatorCommand(["summary", "-", "--session", "claude-code:ses_coord"], h.deps)).toBe(0);
    expect(h.sent[2]!.body).toMatchObject({ verb: "summary", text: "Stuck: Ledger\nMerged: links" });
    // `-` reads start's goal (and a tell's words) from stdin.
    expect(await runInboxCoordinatorCommand(["start", "--agent", "codex", "--project", "ledger", "--name", "Ledger rounding bug", "--body", "-", "--session", "claude-code:ses_coord"], h.deps)).toBe(0);
    expect(h.sent[3]!.body).toMatchObject({ verb: "start", agent: "codex", project: "ledger", name: "Ledger rounding bug", body: "Stuck: Ledger\nMerged: links" });
  });

  test("a refusal: exit 1, `<code>: <message>` on stderr, nothing on stdout; the off 404 reads as off", async () => {
    const refused = harness({ status: 409, json: { code: "thread_not_managed", error: "msg_9 is not on your list of threads." } });
    expect(await runInboxCoordinatorCommand(["status", "msg_9", "x", "--session", "claude-code:ses_coord"], refused.deps)).toBe(1);
    expect([refused.out, refused.err]).toEqual([[], ["thread_not_managed: msg_9 is not on your list of threads.\n"]]);
    const off = harness({ status: 404, json: { error: "Not found", code: "not_found" } });
    expect(await runInboxCoordinatorCommand(["list", "--session", "claude-code:ses_coord"], off.deps)).toBe(1);
    expect(off.err[0]).toStartWith("coordinator_off: ");
  });

  test("bad usage: exit 2, nothing sent", async () => {
    const h = harness();
    expect(await runInboxCoordinatorCommand(["start", "--agent", "codex"], h.deps)).toBe(2);
    expect(await runInboxCoordinatorCommand(["status", "msg_1"], h.deps)).toBe(2);
    expect(h.sent).toEqual([]);
    expect(h.err[0]).toStartWith("usage: ");
  });

  test("--help prints the guide while on; while off it says only that it is off", async () => {
    const on = harness();
    expect(await runInboxCoordinatorCommand(["--help"], on.deps)).toBe(0);
    expect(on.out.join("")).toContain("plannotator inbox coordinator point <thread>");
    // The agent learns where the person's instructions and settings reach it, and that it follows them.
    expect(on.out.join("")).toMatch(/`person \[<thread>\]`[^\n]*with no thread, also the instructions and settings/);
    expect(on.out.join("")).toContain("Follow their instructions.");
    const off = harness(undefined, false);
    expect(await runInboxCoordinatorCommand(["--help"], off.deps)).toBe(1);
    expect(await runInboxCoordinatorCommand(["bogus"], off.deps)).toBe(1);
    expect(off.out).toEqual([]);
    expect(off.err.every((line) => line.startsWith("coordinator_off: "))).toBe(true);
  });

  test("off: a valid verb says it is off and starts no Inbox, with the switch read from this computer's config", async () => {
    const starts: string[] = [];
    const run = async (deps: Partial<Parameters<typeof runInboxCoordinatorCommand>[1]>) => {
      const err: string[] = [];
      const code = await runInboxCoordinatorCommand(["list", "--session", "claude-code:ses_coord"], {
        env: ENV,
        ensureRunning: async () => {
          starts.push("started");
          throw new Error("no Inbox in this test");
        },
        out: () => undefined,
        err: (text) => void err.push(text),
        ...deps,
      });
      return { code, err };
    };
    expect(await run({ coordinatorOn: () => false, runningInbox: async () => null })).toEqual({ code: 1, err: ["coordinator_off: The experimental switch coordinator is off in this Plannotator Inbox.\n"] });
    // The default readers: a sandboxed data dir with no config, no PLANNOTATOR_EXPERIMENTAL and no Inbox in its
    // registry, is off.
    const saved = { dir: process.env.PLANNOTATOR_DATA_DIR, experimental: process.env.PLANNOTATOR_EXPERIMENTAL };
    process.env.PLANNOTATOR_DATA_DIR = mkdtempSync(join(tmpdir(), "plannotator-coordinator-cli-"));
    delete process.env.PLANNOTATOR_EXPERIMENTAL;
    try {
      expect((await run({})).err[0]).toStartWith("coordinator_off: ");
    } finally {
      for (const [key, value] of [["PLANNOTATOR_DATA_DIR", saved.dir], ["PLANNOTATOR_EXPERIMENTAL", saved.experimental]] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
    expect(starts).toEqual([]);
    // On, the same call goes to the Inbox.
    expect((await run({ coordinatorOn: () => true })).err[0]).toStartWith("inbox_not_running: ");
    expect(starts).toEqual(["started"]);
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)("a config or an Inbox record this process may not read is out of reach, never off", async () => {
    const saved = { dir: process.env.PLANNOTATOR_DATA_DIR, experimental: process.env.PLANNOTATOR_EXPERIMENTAL };
    const dir = mkdtempSync(join(tmpdir(), "plannotator-coordinator-blocked-"));
    const config = join(dir, "config.json");
    const record = join(dir, "inbox", "inbox.json");
    mkdirSync(join(dir, "inbox"));
    process.env.PLANNOTATOR_DATA_DIR = dir;
    delete process.env.PLANNOTATOR_EXPERIMENTAL;
    try {
      for (const blocked of [config, record]) {
        writeFileSync(config, "{}");
        writeFileSync(record, "{}");
        chmodSync(blocked, 0o000);
        const h = harness();
        expect(await runInboxCoordinatorCommand(["list", "--session", "claude-code:ses_coord"], { ...h.deps, coordinatorOn: () => false, runningInbox: undefined })).toBe(1);
        expect(h.err[0]).toStartWith("inbox_out_of_reach: ");
        chmodSync(blocked, 0o600);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
      for (const [key, value] of [["PLANNOTATOR_DATA_DIR", saved.dir], ["PLANNOTATOR_EXPERIMENTAL", saved.experimental]] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  test("--help prints the coordinator's guide only to one, by the Inbox's record; any other agent gets the one for reading them", async () => {
    const entry = { pid: 1, port: 1, serverSession: "srv_stand_in" } as unknown as InboxRegistryEntry;
    const guide = async (argv: string[], answer: { status: number; json: Record<string, unknown> }) => {
      const h = harness(answer);
      expect(await runInboxCoordinatorCommand(argv, { ...h.deps, env: { PLANNOTATOR_SESSION_TAG: "claude-code:ses_x" }, runningInbox: async () => entry })).toBe(0);
      return h.out.join("").split("\n")[0];
    };
    const no = { status: 403, json: { code: "not_a_coordinator", error: "Your session is not a coordinator's chat agent." } };
    expect(await guide(["--help"], { status: 200, json: { text: "No instructions.", json: null } })).toBe("# The coordinator: a guide for the agent that is one");
    expect(await guide(["--help"], no)).toBe("# Coordinators: reading, acting on and managing them from outside");
    expect(await guide(["--of", "Release week", "--help"], no)).toBe("# The coordinator: a guide for the agent that is one");
  });

  test("off here but on in the running Inbox (started with it on through its own env): the verb and the help go to it; it says off, or none runs: off, nothing started", async () => {
    const running = { pid: 1, port: 1, serverSession: "srv_stand_in" } as unknown as InboxRegistryEntry;
    // A stand-in for the running Inbox's route: 405 to a GET and the verb's answer while on; the plain 404 while off.
    const inbox = (on: boolean) => {
      const asked: string[] = [];
      const starts: string[] = [];
      const out: string[] = [];
      const err: string[] = [];
      const deps = {
        env: ENV as Record<string, string | undefined>,
        ensureRunning: async () => {
          starts.push("started");
          throw new Error("no Inbox may be started here");
        },
        out: (text: string) => void out.push(text),
        err: (text: string) => void err.push(text),
        coordinatorOn: () => false,
        runningInbox: async () => running,
        fetchRoute: async (path: string, init?: { method?: string; body?: string }) => {
          asked.push(`${init?.method ?? "GET"} ${path}${init?.body ? ` ${(JSON.parse(init.body) as { verb: string }).verb}` : ""}`);
          if (!on) return Response.json({ error: "Not found", code: "not_found" }, { status: 404 });
          if ((init?.method ?? "GET") === "GET") return Response.json({ error: "Use POST." }, { status: 405 });
          return Response.json({ text: "msg_1 · working", json: { open: 1 } });
        },
      };
      return { deps, asked, starts, out, err };
    };
    const on = inbox(true);
    expect(await runInboxCoordinatorCommand(["list", "--session", "claude-code:ses_coord"], on.deps)).toBe(0);
    expect(on.out).toEqual(["msg_1 · working\n"]);
    expect(on.asked).toEqual(["GET /api/inbox/coordinator", "POST /api/inbox/coordinator list"]);
    expect(await runInboxCoordinatorCommand(["--help"], on.deps)).toBe(0);
    expect(on.out.join("")).toContain("plannotator inbox coordinator point <thread>");
    expect(on.starts).toEqual([]);
    // The running Inbox has it off: off, and the verb is never sent.
    const off = inbox(false);
    expect(await runInboxCoordinatorCommand(["list", "--session", "claude-code:ses_coord"], off.deps)).toBe(1);
    expect(await runInboxCoordinatorCommand(["--help"], off.deps)).toBe(1);
    expect([off.out, off.asked, off.starts]).toEqual([[], ["GET /api/inbox/coordinator", "GET /api/inbox/coordinator"], []]);
    expect(off.err.every((line) => line.startsWith("coordinator_off: "))).toBe(true);
    // No Inbox running: off, without asking or starting anything.
    const none = inbox(true);
    expect(await runInboxCoordinatorCommand(["list", "--session", "claude-code:ses_coord"], { ...none.deps, runningInbox: async () => null })).toBe(1);
    expect([none.err[0]?.startsWith("coordinator_off: "), none.asked, none.starts]).toEqual([true, [], []]);
  });

  test("a paired cloud agent, and a shell that names no session, are refused before anything is sent", async () => {
    const paired = harness();
    expect(await runInboxCoordinatorCommand(["list"], { ...paired.deps, env: { PLANNOTATOR_PAIRING: "x" } })).toBe(1);
    expect(paired.err[0]).toStartWith("not_on_this_computer: ");
    const bare = harness();
    expect(await runInboxCoordinatorCommand(["list"], { ...bare.deps, env: {} })).toBe(1);
    expect(bare.err[0]).toStartWith("session_unknown: ");
    expect([...paired.sent, ...bare.sent]).toEqual([]);
  });

  test("reading by name needs no session: coordinators, and --of on a reading command; the name goes as typed", async () => {
    for (const [argv, call] of [
      [["coordinators", "--state", "stuck"], { verb: "coordinators", state: "stuck" }],
      [["coordinators", "Release week"], { verb: "coordinators", of: "Release week" }],
      [["--of", "Release week", "list", "--json"], { verb: "list", of: "Release week" }],
    ] as const) {
      const bare = harness();
      expect(await runInboxCoordinatorCommand(argv, { ...bare.deps, env: {} })).toBe(0);
      expect(bare.sent.map((one) => one.body)).toEqual([call]);
    }
    for (const argv of [["coordinators", "Release", "week"], ["coordinators", "--state", "lost"], ["list", "--of"], ["list", "--of", " "]]) expect(parseCoordinatorCommand(argv).ok).toBe(false);
    const help = harness();
    expect(await runInboxCoordinatorCommand(["coordinators", "--help"], help.deps)).toBe(0);
    expect(help.out[0]).not.toContain("This guide is for the agent whose chat the person made a coordinator");
  });
});

test("inbox machines: all, or one by name; anything else is bad usage, never a guess", () => {
  const read = (...argv: string[]) => parseCoordinatorCommand(["machines", ...argv]);
  expect(read()).toMatchObject({ ok: true, call: { verb: "machines" } });
  expect(read("list", "--json")).toMatchObject({ ok: true, json: true });
  expect(read("show", "Mac mini")).toMatchObject({ ok: true, call: { verb: "machines", computer: "Mac mini" } });
  for (const wrong of [["show"], ["list", "Mac mini"], ["Mac mini"], ["show", "Mac", "mini"], ["--of", "Desk"]]) expect(read(...wrong).ok).toBe(false);
});

test("coordinators join: one name, then a line or --thread; anything else is bad usage, never a coordinator's name", () => {
  const read = (...argv: string[]) => parseCoordinatorCommand(["coordinators", ...argv]);
  expect(read("join", "Desk", "Fixing the export")).toMatchObject({ ok: true, call: { verb: "join", of: "Desk", line: "Fixing the export" } });
  expect(read("join", "Desk", "--thread", "msg_01FERN")).toMatchObject({ ok: true, call: { verb: "join", of: "Desk", thread: "msg_01FERN" } });
  for (const wrong of [["join"], ["join", "Desk"], ["join", "Desk", "Fixing", "the export"], ["join", "Desk", "Fixing", "--thread", "msg_01FERN"], ["Desk", "--thread", "msg_01FERN"]]) expect(read(...wrong).ok).toBe(false);
});

describe("the goal commands' help", () => {
  // Ops, 2026-12-16: --pause went in without a line in the help. A flag the help never names is one no coordinator uses.
  test("names every flag that ask and asks take, in its list of commands", () => {
    const list = INBOX_COORDINATOR_HELP.split("## Commands and flags")[1]!.split("\n");
    for (const verb of ["ask", "asks"] as const) {
      const lines = list.filter((line) => line.startsWith(`plannotator inbox coordinator ${verb} `));
      expect(TAKES[verb].filter((flag) => !lines.some((line) => line.includes(flag)))).toEqual([]);
    }
  });
});
