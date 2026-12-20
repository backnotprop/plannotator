import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { InboxAgentMove } from "@plannotator/core/inbox-cloud-accounts";
import type { BoatMachine } from "./inbox-boat-machine";
import { createCloudMoves } from "./inbox-cloud-move";

const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "pn-move-test-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const who = { GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@t.invalid", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@t.invalid" };
const sh = (cwd: string, script: string) => {
  const run = Bun.spawnSync(["bash", "-c", script], { cwd, env: { ...process.env, ...who } });
  if (run.exitCode !== 0) throw new Error(run.stderr.toString());
  return run.stdout.toString().trimEnd();
};

/** A stand-in boat: each machine is a folder standing for /home/user, its commands run here. */
function standInBoat(fail?: "unpack") {
  const machines = new Map<string, string>();
  const at = (id: string, path: string) => path.replace(/^\/home\/user/, machines.get(id)!);
  let n = 0;
  return {
    machines,
    account: {
      async make() {
        const id = `bx_test${++n}`;
        machines.set(id, temp());
        return id;
      },
      async remove(id: string) {
        machines.delete(id);
      },
    },
    machine: (id: string): BoatMachine => ({
      id,
      async put(path, body) {
        mkdirSync(dirname(at(id, path)), { recursive: true });
        writeFileSync(at(id, path), body);
      },
      async get(path) {
        return new Uint8Array(readFileSync(at(id, path)));
      },
      async run(script) {
        if (fail === "unpack" && script.includes("git clone")) throw new Error("boat: no space left");
        return sh(machines.get(id)!, script.replaceAll("/home/user", machines.get(id)!));
      },
    }),
  };
}

function world(fail?: "unpack") {
  const data = temp();
  const folder = join(temp(), "app");
  mkdirSync(folder);
  sh(folder, "git init -q -b passkeys && echo one > a.txt && git add -A && git commit -qm one && echo wip > b.txt");
  const transcript = join(temp(), "s1.jsonl");
  writeFileSync(transcript, [
    { type: "session-owner", accountUuid: "acct" },
    { type: "user", uuid: "u1", parentUuid: null, cwd: folder, message: { role: "user", content: "go" } },
  ].map((l) => JSON.stringify(l)).join("\n") + "\n");
  const boat = standInBoat(fail);
  const moves: Omit<InboxAgentMove, "at" | "after">[] = [];
  let busy = true;
  const cloud = createCloudMoves({
    dataDir: data,
    computer: () => "MacBook",
    session: (s) => (s === "s1" ? { host: "claude-code", name: null, folder, busy } : null),
    sessionFile: async () => transcript,
    boat: async () => boat,
    recordMove: (_thread, move) => moves.push(move),
    changed: () => {},
    wait: async () => {
      busy = false;
    },
  });
  const settled = async (state: string) => {
    for (let i = 0; i < 300 && cloud.movedOf("s1")?.state !== state; i++) await Bun.sleep(10);
  };
  return { data, folder, transcript, boat, moves, cloud, settled };
}

test("a move waits for the turn, sends the work and a clean conversation, and Bring back returns both and deletes the machine", async () => {
  const w = world();
  expect(w.cloud.move("s1", "th1").state).toBe("moving");
  await w.settled("there");
  expect(w.moves).toEqual([{ host: "claude-code", session: "s1", name: null, to: "boat", branch: "passkeys", uncommitted: 1 }]);
  const [id, home] = [...w.boat.machines][0]!;
  const remote = join(home, ".claude/projects/-home-user-app/s1.jsonl");
  const sent = readFileSync(remote, "utf8");
  expect(sent).not.toContain("acct");
  expect(JSON.parse(sent.trim()).cwd).toBe("/home/user/app");
  expect(readFileSync(join(home, "app/b.txt"), "utf8")).toBe("wip\n");
  expect(w.cloud.away("s1")).toBe(true);

  // Work there: a commit, and a reply in the conversation.
  sh(join(home, "app"), "git add -A && git commit -qm two");
  writeFileSync(remote, readFileSync(remote, "utf8") + JSON.stringify({ type: "assistant", uuid: "r1", parentUuid: "u1", cwd: "/home/user/app", message: {} }) + "\n");

  // A restart in between: the next Inbox reads the move from its file.
  const again = createCloudMoves({ dataDir: w.data, computer: () => "MacBook", session: () => null, sessionFile: async () => w.transcript, boat: async () => w.boat, recordMove: (_t, m) => w.moves.push(m), changed: () => {} });
  expect(again.back("s1").state).toBe("back");
  for (let i = 0; i < 300 && again.movedOf("s1"); i++) await Bun.sleep(10);
  expect(w.moves[1]).toEqual({ host: "claude-code", session: "s1", name: null, to: "back", computer: "MacBook", branch: "passkeys", uncommitted: 0, commits: 1, aside: null });
  expect(sh(w.folder, "git log --format=%s -1")).toBe("two");
  expect(sh(w.folder, "git status --porcelain")).toBe("");
  const back = readFileSync(w.transcript, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  expect(back.at(-1)).toEqual({ type: "assistant", uuid: "r1", parentUuid: "u1", cwd: w.folder, message: {} });
  expect(back[0].accountUuid).toBe("acct");
  expect(w.boat.machines.has(id)).toBe(false);
});

test("a move that fails on boat deletes its machine, leaves the agent here, and says why on its row", async () => {
  const w = world("unpack");
  w.cloud.move("s1", "th1");
  for (let i = 0; i < 300 && !w.cloud.movedOf("s1")?.error; i++) await Bun.sleep(10);
  expect(w.cloud.movedOf("s1")?.error).toBe("It could not be moved: no space left");
  expect(w.cloud.away("s1")).toBe(false);
  expect(w.boat.machines.size).toBe(0);
  expect(w.moves).toEqual([]);
});

test("Cancel before it leaves: nothing is made on boat", async () => {
  const w = world();
  w.cloud.move("s1", "th1");
  w.cloud.cancel("s1");
  for (let i = 0; i < 300 && w.cloud.movedOf("s1"); i++) await Bun.sleep(10);
  expect(w.cloud.movedOf("s1")).toBeUndefined();
  expect(w.boat.machines.size).toBe(0);
  expect(w.moves).toEqual([]);
});
