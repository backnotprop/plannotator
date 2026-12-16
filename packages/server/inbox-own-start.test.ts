/**
 * New message's own start commands (issue #4209): config.json's `inboxStarts` read without ever crashing, the command
 * run with its variables and never through a shell, its failure's last stderr line, Stop and archive, and its pairing
 * made per start and kept to that thread. Every command here is a tiny script in the test's temp folder.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxOwnRunWords } from "@plannotator/core/inbox-types";
import { startedScope } from "./inbox-agent-door";
import { createInboxCloudAgents } from "./inbox-cloud-agents";
import { createInboxOwnStarts, readInboxStarts, type InboxOwnStartEntry } from "./inbox-own-start";

const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "own-start-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A script that writes what it got (its variables, its stdin) into `out`, then says `stderr` and exits with `code`. */
function script(dir: string, name: string, code = 0, stderr = "") {
  const path = join(dir, name);
  writeFileSync(
    path,
    `#!/bin/sh\nout="$1"\nmkdir -p "$out"\nfor v in PLANNOTATOR_START_ID PLANNOTATOR_START_NAME PLANNOTATOR_START_AGENT PLANNOTATOR_START_THREAD PLANNOTATOR_START_PROJECT PLANNOTATOR_START_MESSAGE PLANNOTATOR_PAIRING PLANNOTATOR_LEAK; do\n  eval "val=\\\${$v-unset}"\n  printf '%s' "$val" > "$out/$v"\ndone\ncat > "$out/stdin"\n${stderr ? `printf '%s\\n' ${stderr} >&2\n` : ""}exit ${code}\n`,
  );
  chmodSync(path, 0o755);
  return path;
}

const until = async (ok: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!ok() && Date.now() < end) await Bun.sleep(20);
  expect(ok()).toBe(true);
};

/** The engine with a fake pairing maker (the real one is below), the project "harbor" in a temp folder. */
function world(entry: InboxOwnStartEntry, timeoutMs?: number) {
  const dataDir = temp();
  const root = temp();
  const agents = new Map<string, { session: string; connected_at: string | null }>();
  let n = 0;
  const cloud = {
    pairStarted: async () => {
      const session = `cloud.${String(++n).padStart(12, "0")}`;
      agents.set(session, { session, connected_at: null });
      return { agent: { session } as never, pairing: `plannotator-pairing-2.fake${n}` };
    },
    startedFor: () => {},
    remove: (session: string) => agents.delete(session),
    agent: (session: string) => (agents.get(session) ?? null) as never,
    list: () => [...agents.values()] as never,
  };
  const store = { project: (id: string) => (id === "prj_harbor" ? ({ id, name: "harbor", root } as never) : null), thread: () => null };
  const starts = createInboxOwnStarts({ dataDir, store, cloudAgents: cloud, entries: () => [entry], timeoutMs });
  const send = async (message: string) => {
    const target = starts.target({ launch: { agent: "claude-code", project_id: "prj_harbor", start_in: `own:${entry.name}` } })!;
    const paired = await starts.prepare(target);
    starts.begin({ thread_id: "msg_thread", message, agent: target.agent, entry: target.entry, session: paired.agent.session, pairing: paired.pairing, project_id: "prj_harbor" });
    return paired.agent.session;
  };
  return { starts, agents, send, root, link: () => starts.runOf("msg_thread")?.own?.link };
}

describe("config.json inboxStarts", () => {
  test("a bad entry is left out with a log line, a repeat by name is dropped, and the rest are read", () => {
    const logs: string[] = [];
    const read = readInboxStarts(
      [{ name: "boxd", start: ["~/bin/boxd-start", "--fast"], stop: "~/bin/boxd-stop" }, { name: "BOXD", start: ["/x"] }, { name: "", start: ["/x"] }, { name: "e2b", start: [] }, { name: "fly", start: ["/x"], stop: 3 }, "nope", { name: "x".repeat(41), start: ["/x"] }],
      (line) => logs.push(line),
      "/home/charlie",
    );
    expect(read).toEqual([{ name: "boxd", start: ["/home/charlie/bin/boxd-start", "--fast"], stop: ["/home/charlie/bin/boxd-stop"] }]);
    expect(logs).toHaveLength(6);
    expect(logs[0]).toContain('inboxStarts[1]: "BOXD" is already listed; left out.');
  });

  test("not a list, too many entries, or too many arguments never throws", () => {
    const logs: string[] = [];
    expect(readInboxStarts({ name: "boxd" }, (line) => logs.push(line))).toEqual([]);
    expect(readInboxStarts(undefined, (line) => logs.push(line))).toEqual([]);
    const many = Array.from({ length: 10 }, (_, i) => ({ name: `m${i}`, start: ["/x"] }));
    expect(readInboxStarts(many, (line) => logs.push(line)).map((e) => e.name)).toEqual(["m0", "m1", "m2", "m3", "m4", "m5", "m6", "m7"]);
    expect(readInboxStarts([{ name: "long", start: Array(33).fill("a") }], (line) => logs.push(line))).toEqual([]);
    expect(logs.filter((line) => line.includes("left out") || line.includes("ignored"))).toHaveLength(4);
  });
});

describe("a start", () => {
  test("runs the command with its variables, the message whole and nothing in it run, and none of the Inbox's own PLANNOTATOR_* names", async () => {
    const dir = temp();
    const out = join(dir, "out");
    const pwned = join(dir, "pwned");
    const was = process.env.PLANNOTATOR_LEAK;
    process.env.PLANNOTATOR_LEAK = "secret";
    try {
      const w = world({ name: "boxd", start: [script(dir, "start"), out], stop: null });
      const message = `Fix it "now" and 'then' $(touch ${pwned}) \`touch ${pwned}\`; echo hi\nsecond line\n`;
      const session = await w.send(message);
      await until(() => w.link() === "waiting");
      const got = (name: string) => readFileSync(join(out, name), "utf8");
      expect(got("PLANNOTATOR_START_MESSAGE")).toBe(message);
      expect(got("stdin")).toBe(message);
      expect(got("PLANNOTATOR_START_THREAD")).toBe("msg_thread");
      expect(got("PLANNOTATOR_START_PROJECT")).toBe(w.root);
      expect(got("PLANNOTATOR_START_NAME")).toBe("boxd");
      expect(got("PLANNOTATOR_START_AGENT")).toBe("claude-code");
      expect(got("PLANNOTATOR_PAIRING")).toBe("plannotator-pairing-2.fake1");
      expect(got("PLANNOTATOR_LEAK")).toBe("unset");
      expect(existsSync(pwned)).toBe(false);
      // The agent called in: the line says so.
      w.agents.get(session)!.connected_at = new Date().toISOString();
      expect(w.link()).toBe("connected");
    } finally {
      if (was === undefined) delete process.env.PLANNOTATOR_LEAK;
      else process.env.PLANNOTATOR_LEAK = was;
    }
  });

  test("a command that fails says its last stderr line, and its pairing ends", async () => {
    const dir = temp();
    const w = world({ name: "boxd", start: [script(dir, "start", 3, "'creating machine'  'quota exceeded for team harbor'"), join(dir, "out")], stop: null });
    const session = await w.send("hi");
    await until(() => w.link() === "failed");
    const run = w.starts.runOf("msg_thread")!;
    expect(run.cause).toBe("quota exceeded for team harbor");
    expect(inboxOwnRunWords("boxd", "failed", run.cause, false)).toBe("Did not start on boxd: quota exceeded for team harbor");
    expect(w.agents.has(session)).toBe(false);
  });

  test("a program that is not there fails at once, and one that never exits fails at its time-out", async () => {
    const dir = temp();
    const missing = world({ name: "gone", start: [join(dir, "no-such-program")], stop: null });
    await missing.send("hi");
    await until(() => missing.link() === "failed");
    const slow = join(dir, "slow");
    writeFileSync(slow, "#!/bin/sh\nexec sleep 30\n");
    chmodSync(slow, 0o755);
    const w = world({ name: "slow", start: [slow], stop: null }, 200);
    await w.send("hi");
    await until(() => w.link() === "failed");
    expect(w.starts.runOf("msg_thread")!.cause).toBe("Its start command did not finish in 1 min.");
  });

  test("Stop runs the stop command with the same variables (no pairing) and ends the pairing", async () => {
    const dir = temp();
    const stopOut = join(dir, "stop-out");
    const w = world({ name: "boxd", start: [script(dir, "start"), join(dir, "out")], stop: [script(dir, "stop"), stopOut] });
    const session = await w.send("hi");
    await until(() => w.link() === "waiting");
    // The line says Stopped at once; the stop command runs after the answer.
    const run = w.starts.stop(w.starts.runOf("msg_thread")!.launch_id);
    expect(run?.own?.link).toBe("stopped");
    await w.starts.settled();
    expect(readFileSync(join(stopOut, "PLANNOTATOR_START_THREAD"), "utf8")).toBe("msg_thread");
    expect(readFileSync(join(stopOut, "PLANNOTATOR_PAIRING"), "utf8")).toBe("unset");
    expect(w.agents.has(session)).toBe(false);
    expect(w.starts.openFor("msg_thread")).toBe(false);
  });

  test("with no stop command, Stop ends the pairing and the line says the machine may still run; archive ends a start too", async () => {
    const dir = temp();
    const w = world({ name: "boxd", start: [script(dir, "start"), join(dir, "out")], stop: null });
    const session = await w.send("hi");
    await until(() => w.link() === "waiting");
    w.starts.threadEnded("msg_thread");
    expect(w.link()).toBe("stopped");
    expect(w.agents.has(session)).toBe(false);
    expect(inboxOwnRunWords("boxd", "stopped", null, false)).toBe("Stopped. boxd has no stop command, so its machine may keep running.");
  });

  test("an entry no longer in config.json, a Send with no project or an unknown agent, is refused before anything is made", () => {
    const w = world({ name: "boxd", start: ["/x"], stop: null });
    const launch = (extra: Record<string, unknown>) => ({ launch: { agent: "claude-code", project_id: "prj_harbor", start_in: "own:boxd", ...extra } });
    expect(() => w.starts.target(launch({ start_in: "own:e2b" }))).toThrow("e2b isn't set up any more. Nothing was sent.");
    expect(() => w.starts.target(launch({ project_id: undefined, scratch: true }))).toThrow("boxd starts in a project.");
    expect(() => w.starts.target(launch({ agent: "rm -rf" }))).toThrow("Pick an agent");
    expect(() => w.starts.target(launch({ agent: "toString" }))).toThrow("Pick an agent");
    expect(w.starts.target(launch({ start_in: "rex" }))).toBeNull();
  });
});

describe("its pairing", () => {
  test("is new for every start, kept out of Settings → Cloud agents, and revoked when it ends", async () => {
    const revoked: string[] = [];
    let n = 0;
    const devices = {
      mint: (name: string) => ({ device: { id: `dev_${++n}`, name } as never, token: `tok_${n}`, secret: `s_${n}` }),
      relay: async () => null,
      revoke: (id: string) => void revoked.push(id),
    };
    const cloud = createInboxCloudAgents({ store: {} as never, dataDir: temp(), devices: () => devices });
    const first = await cloud.pairStarted("boxd");
    const second = await cloud.pairStarted("boxd");
    expect(first.pairing).not.toBe(second.pairing);
    expect(first.agent.device_id).not.toBe(second.agent.device_id);
    expect(cloud.listed()).toEqual([]);
    cloud.remove(first.agent.session);
    expect(revoked).toEqual([first.agent.device_id!]);
  });

  test("reaches its one thread only", () => {
    const store = { message: (id: string) => (id.startsWith("mine") ? ({ thread_id: "thr_mine" } as never) : id.startsWith("other") ? ({ thread_id: "thr_other" } as never) : null) };
    expect(startedScope(store, "thr_mine", "read_thread", {})).toEqual({ thread_id: "thr_mine" });
    expect(startedScope(store, "thr_mine", "send_message", { reply_to: "mine_1", body: "Done." })).toEqual({ reply_to: "mine_1", body: "Done." });
    expect(() => startedScope(store, "thr_mine", "read_thread", { thread_id: "thr_other" })).toThrow("started for one thread, thr_mine");
    expect(() => startedScope(store, "thr_mine", "send_message", { reply_to: "other_1", body: "x" })).toThrow("started for one thread");
    // The refusal a send with no reply_to gets says how to answer.
    expect(() => startedScope(store, "thr_mine", "send_message", { body: "a new thread" })).toThrow("Answer with send_message and reply_to");
    expect(() => startedScope(store, "thr_mine", "search", { query: "x" })).toThrow("started for one thread");
    expect(() => startedScope(store, "thr_mine", "fetch_file", { message_id: "other_1", file: "a.png" })).toThrow("started for one thread");
  });
});
