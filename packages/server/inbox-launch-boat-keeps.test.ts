/**
 * An agent on boat never costs the person a file, and never loses its work (inbox-launch-boat.ts, -work.ts), over the
 * fake boat with a real git on both sides. What regresses if this fails:
 *
 *  - work that comes back removes or overwrites a file here that the agent did not change itself: a machine boat lost and
 *    replaced, a repository the agent made anew;
 *  - a thread's machine is deleted before what its agent did is here; work that did not come back is not asked for again;
 *  - work that came is lost, replaced by a later turn's or put in twice; its machine goes before it is whole here, or is
 *    kept up, woken or asked for what is here already; the person is not told where it is;
 *  - a file that holds secrets by its name goes over, or stays without a word.
 */
import { afterEach, expect, test, setDefaultTimeout } from "bun:test";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeBoat, FAKE_BOAT_KEY } from "../../tests/helpers/fake-boat";
import { boatFleet } from "./inbox-boat-fleet";
import { boatMachine } from "./inbox-boat-machine";
import type { BoatCalls } from "./inbox-boat-process";
import { boatStreams } from "./inbox-boat-streams";
import { createLaunchBoat } from "./inbox-launch-boat";
import { createBoatLanding, createLaunchBoatWork, launchBoatWork } from "./inbox-launch-boat-work";

// Real git and real processes, many of them, on a busy runner.
setDefaultTimeout(30_000);

const cleanup: (() => void | Promise<void>)[] = [];
const saved = { global: process.env.GIT_CONFIG_GLOBAL, nosystem: process.env.GIT_CONFIG_NOSYSTEM };
afterEach(async () => {
  for (const undo of cleanup.splice(0).reverse()) await undo();
  for (const [k, v] of [["GIT_CONFIG_GLOBAL", saved.global], ["GIT_CONFIG_NOSYSTEM", saved.nosystem]] as const) v === undefined ? delete process.env[k] : (process.env[k] = v);
});
const sh = (cwd: string, script: string) => {
  const run = Bun.spawnSync(["bash", "-c", script], { cwd, env: { ...process.env } });
  if (run.exitCode !== 0) throw new Error(`${script}\n${run.stderr.toString()}`);
  return run.stdout.toString().trimEnd();
};
async function until(what: string, check: () => unknown, ms = 10_000) {
  for (const end = Date.now() + ms; !(await check()); await Bun.sleep(20)) if (Date.now() > end) throw new Error(`timed out: ${what}`);
}

async function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "review-boat-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "gitconfig"), "[user]\n\tname = Pat\n\temail = pat@person.invalid\n[init]\n\tdefaultBranch = main\n[gc]\n\tauto = 0\n[maintenance]\n\tauto = false\n");
  process.env.GIT_CONFIG_GLOBAL = join(root, "gitconfig");
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  const boat = await fakeBoat();
  const streams = boatStreams(FAKE_BOAT_KEY, { origin: boat.origin });
  const wait = () => Bun.sleep(5);
  /** `noWake`: no wake of a machine reaches boat; the rest does. */
  const net = { noWake: false };
  const fleet = boatFleet(FAKE_BOAT_KEY, (url, init) => (net.noWake && url.endsWith("/resume") ? Promise.reject(new Error("connection lost")) : boat.fetch(url, init)), { wait });
  cleanup.push(boat.stop, streams.close, fleet.close);
  const here = join(root, "app");
  mkdirSync(here);
  sh(here, "git init -q && printf 'a\\n' > a.txt && git add -A && git commit -qm base");
  const log: string[] = [];
  const said: string[] = [];
  const keys = new Set<string>();
  // Once per key, as the Inbox says it.
  const say = (_place: unknown, key: string, words: string) => void (!keys.has(key) && (keys.add(key), said.push(words)));
  const calls: BoatCalls = { key: FAKE_BOAT_KEY, fetch: boat.fetch, streams, wait };
  const landing = createBoatLanding({ say, wait });
  cleanup.push(() => landing.close());
  const launchBoat = createLaunchBoat({ calls, fleet, launchDir: (id) => join(root, "launch", id), work: createLaunchBoatWork({ machine: (id) => boatMachine(id, calls.key, (url, init) => calls.fetch(url, init)), say, landing }), say, home: (id) => boat.machines.get(id)!.home, log: (line) => void log.push(line) });
  const launch = { id: "lnc_r", agent: "codex" as const, folder: here };
  cleanup.push(() => launchBoat.close());
  const there = () => join(boat.machines.get(launchBoat.machineOf("lnc_r")!)!.home, "app");
  return { root, boat, net, here, there, launchBoat, landing, launch, log, said, calls };
}

/** A turn in which `script` runs in the agent's folder, and its work back. */
async function turn(t: Awaited<ReturnType<typeof world>>, script: string) {
  t.launchBoat.turn("lnc_r", true);
  sh(t.there(), script);
  t.launchBoat.turn("lnc_r", false);
  return t.launchBoat.beforeTurn(t.launch);
}
const read = (file: string) => (existsSync(file) ? readFileSync(file, "utf8") : null);
/** The person's folder with a commit, an edit not committed and an untracked file. */
const MINE = "printf 'b\\n' > b.txt && git add -A && git commit -qm two && printf 'not committed yet\\n' > a.txt && printf 'untracked\\n' > u.txt";
const mineIsThere = (t: Awaited<ReturnType<typeof world>>) => expect([read(join(t.here, "a.txt")), read(join(t.here, "b.txt")), read(join(t.here, "u.txt"))]).toEqual(["not committed yet\n", "b\n", "untracked\n"]);

for (const [what, script] of [
  ["starts a repository of its own", "git init -q && printf 'new\\n' > new.txt && git add -A && git commit -qm 'agent: new'"],
  ["only writes a file", "printf 'new\\n' > new.txt"],
] as const) {
  test(`boat lost its machine; on the new one the agent ${what}: the person's files are untouched, and its file comes back`, async () => {
    const t = await world();
    sh(t.here, MINE);
    await t.launchBoat.open(t.launch);
    t.boat.machines.delete(t.launchBoat.machineOf("lnc_r")!);
    await t.launchBoat.open(t.launch);
    // The new machine got the folder as it is here.
    expect(read(join(t.there(), "a.txt"))).toBe("not committed yet\n");
    await turn(t, script);
    mineIsThere(t);
    expect(read(join(t.here, "new.txt"))).toBe("new\n");
  }, 30_000);
}

for (const [what, script] of [
  ["makes its repository anew", "rm -rf .git && git init -q && rm -f a.txt b.txt u.txt && printf 'new\\n' > new.txt && git add -A && git commit -qm 'agent: new'"],
  ["removes its repository", "rm -rf .git a.txt b.txt u.txt && printf 'new\\n' > new.txt"],
  ["puts another clone in its place", "cd .. && rm -rf app && git init -q app && cd app && git commit -q --allow-empty -m other && printf 'new\\n' > new.txt"],
] as const) {
  test(`the agent ${what}: nothing of the person's is removed, its version is kept, the thread says so, and it gets the folder again`, async () => {
    const t = await world();
    sh(t.here, MINE);
    const before = sh(t.here, "git rev-parse HEAD && git status --short");
    await t.launchBoat.open(t.launch);
    const note = await turn(t, script);
    mineIsThere(t);
    expect(read(join(t.here, "new.txt"))).toBeNull();
    expect(sh(t.here, "git rev-parse HEAD && git status --short")).toBe(before);
    expect(sh(t.here, "git show refs/plannotator/kept/lnc_r/1:new.txt")).toBe("new");
    expect(t.said).toHaveLength(1);
    expect(t.said[0]).toContain("refs/plannotator/kept/lnc_r/1");
    // Its folder is the person's again, what it had beside it, and it is told.
    expect(read(join(t.there(), "a.txt"))).toBe("not committed yet\n");
    expect(note).toContain("was not the copy you were given");
    expect(read(join(/kept in (\S+),/.exec(note!)![1]!, "new.txt"))).toBe("new\n");
    // From here on it works as ever.
    await turn(t, "printf 'more\\n' > more.txt");
    expect(read(join(t.here, "more.txt"))).toBe("more\n");
    mineIsThere(t);
  }, 30_000);
}

test("a folder without git: its own version is kept in a folder here", async () => {
  const t = await world();
  rmSync(join(t.here, ".git"), { recursive: true });
  await t.launchBoat.open(t.launch);
  await turn(t, 'rm -rf "$(dirname "$PWD")/.plannotator-work"; rm a.txt; printf "new\\n" > new.txt');
  expect(read(join(t.here, "a.txt"))).toBe("a\n");
  expect(t.said).toHaveLength(1);
  expect(read(join(/kept in `([^`]+)`/.exec(t.said[0]!)![1]!, "new.txt"))).toBe("new\n");
}, 30_000);

test("what the agent itself does with its folder still comes: a file it deletes, an amended commit", async () => {
  const t = await world();
  sh(t.here, MINE);
  await t.launchBoat.open(t.launch);
  await turn(t, "rm u.txt && printf 'amended\\n' > b.txt && git commit -qa --amend -m 'two, better'");
  expect([existsSync(join(t.here, "u.txt")), read(join(t.here, "b.txt"))]).toEqual([false, "amended\n"]);
  // Its commits stay beside the branch, and the thread says where.
  expect(t.said).toHaveLength(1);
  expect(t.said[0]).toContain("refs/plannotator/kept/lnc_r/1");
}, 30_000);

test("a send whose answer was lost: what the person changed in it is not taken for the agent's, and nothing is said", async () => {
  const t = await world();
  await t.launchBoat.open(t.launch);
  writeFileSync(join(t.here, "mine.txt"), "mine\n");
  t.boat.loseAnswers(1);
  await t.launchBoat.beforeTurn(t.launch).catch(() => {});
  writeFileSync(join(t.here, "mine.txt"), "mine, and more\n");
  await turn(t, "printf 'its\\n' > its.txt");
  expect([read(join(t.here, "mine.txt")), read(join(t.here, "its.txt"))]).toEqual(["mine, and more\n", "its\n"]);
  expect(t.said).toEqual([]);
}, 30_000);

test("work that never came back is not deleted with its sleeping machine: it comes first", async () => {
  const t = await world();
  await t.launchBoat.open(t.launch);
  t.launchBoat.turn("lnc_r", true);
  sh(t.there(), "printf 'hours of work\\n' > work.txt && git add -A && git commit -qm 'agent: work'");
  // The laptop was closed for longer than the machine stays up: it sleeps in the middle of the turn.
  const machine = t.launchBoat.machineOf("lnc_r")!;
  t.boat.sleep(machine);
  t.launchBoat.turn("lnc_r", false);
  await until("the bring gave up", () => t.log.length > 0);
  await t.launchBoat.remove("lnc_r");
  expect(read(join(t.here, "work.txt"))).toBe("hours of work\n");
  expect(t.boat.machines.has(machine)).toBe(false);
}, 30_000);

test("while its work can't come the machine stays, and the delete says so; asked again, both go well", async () => {
  const t = await world();
  await t.launchBoat.open(t.launch);
  t.launchBoat.turn("lnc_r", true);
  sh(t.there(), "printf 'work\\n' > work.txt");
  const machine = t.launchBoat.machineOf("lnc_r")!;
  t.boat.loseAnswers(1_000);
  t.launchBoat.turn("lnc_r", false);
  await expect(t.launchBoat.remove("lnc_r")).rejects.toThrow();
  expect(t.boat.machines.has(machine)).toBe(true);
  t.boat.loseAnswers(0);
  await t.launchBoat.remove("lnc_r");
  expect(read(join(t.here, "work.txt"))).toBe("work\n");
  expect(t.boat.machines.has(machine)).toBe(false);
}, 60_000);

test("work comes back by itself once the line is back, without another message; the next Inbox asks for it too", async () => {
  const t = await world();
  await t.launchBoat.open(t.launch);
  t.launchBoat.turn("lnc_r", true);
  sh(t.there(), "printf 'done\\n' > work.txt");
  t.boat.loseAnswers(3);
  t.launchBoat.turn("lnc_r", false);
  await until("it is here", () => existsSync(join(t.here, "work.txt")));
  // An Inbox that was killed in the middle of a turn, and its machine asleep since.
  t.launchBoat.turn("lnc_r", true);
  sh(t.there(), "printf 'later\\n' > later.txt");
  t.launchBoat.close();
  t.boat.sleep(t.launchBoat.machineOf("lnc_r")!);
  const fleet = boatFleet(FAKE_BOAT_KEY, t.boat.fetch, { wait: () => Bun.sleep(5) });
  const next = createLaunchBoat({ calls: t.calls, fleet, launchDir: (id) => join(t.root, "launch", id), work: launchBoatWork(t.calls), home: (id) => t.boat.machines.get(id)!.home });
  cleanup.push(() => next.close(), fleet.close);
  next.catchUp("lnc_r");
  await until("it is here too", () => existsSync(join(t.here, "later.txt")));
}, 30_000);

test("its machine is gone with work that never came: the thread says it is lost, once", async () => {
  const t = await world();
  await t.launchBoat.open(t.launch);
  t.launchBoat.turn("lnc_r", true);
  t.boat.sleep(t.launchBoat.machineOf("lnc_r")!);
  t.boat.machines.delete(t.launchBoat.machineOf("lnc_r")!);
  t.launchBoat.turn("lnc_r", false);
  await until("it is said", () => t.said.length > 0);
  await t.launchBoat.open(t.launch);
  expect(t.said).toHaveLength(1);
  expect(t.said[0]).toContain("is gone");
}, 30_000);

test("a file that holds secrets by its name stays on its side, and the thread names it once", async () => {
  const t = await world();
  const secret = [".dev.vars", ".env", ".envrc", "prod.tfvars", "secrets.yaml", "terraform.tfstate"];
  sh(t.here, `for f in ${secret.join(" ")}; do echo made-up > $f; done; mkdir node_modules; echo x > node_modules/x.js; echo no > build.log; printf '.env\\n*.log\\nnode_modules\\n' > .gitignore; echo KEY= > .env.example; echo code > secrets.ts`);
  await t.launchBoat.open(t.launch);
  expect(secret.filter((f) => existsSync(join(t.there(), f)))).toEqual([]);
  expect([".env.example", "secrets.ts"].filter((f) => !existsSync(join(t.there(), f)))).toEqual([]);
  expect(t.said).toHaveLength(1);
  for (const f of secret) expect(t.said[0]).toContain(`\`${f}\``);
  expect(t.said[0]).not.toContain("build.log");
  expect(t.said[0]).not.toContain("node_modules");
  // One the agent makes stays there, and is named too; nothing is said again.
  await turn(t, "echo made-up > .envrc.local; printf 'new\\n' > new.txt");
  await turn(t, "printf 'newer\\n' > new.txt");
  expect([existsSync(join(t.here, ".envrc.local")), read(join(t.here, "new.txt"))]).toEqual([false, "newer\n"]);
  expect(t.said).toHaveLength(2);
  expect(t.said[1]).toContain("`.envrc.local`");
}, 30_000);

test("a secret that is staged but was never committed stays too; a committed one goes, as GitHub has it", async () => {
  const t = await world();
  sh(t.here, "echo committed > .npmrc && git add -f .npmrc && git commit -qm rc && echo made-up > .env && mkdir sub && echo made-up > sub/.envrc && git add -f .env sub/.envrc && echo more >> a.txt");
  const staged = sh(t.here, "git status --short");
  await t.launchBoat.open(t.launch);
  expect([".env", "sub/.envrc", ".npmrc"].map((f) => existsSync(join(t.there(), f)))).toEqual([false, false, true]);
  expect(t.said[0]).toContain("`.env`");
  expect(t.said[0]).toContain("`sub/.envrc`");
  await turn(t, "printf 'new\\n' > new.txt");
  // Here they stay as they were, staged.
  expect(sh(t.here, "git status --short | grep -v new.txt")).toBe(staged);
}, 30_000);

test("a file with a secret's name, or an ignored one, that the person commits between turns is no deletion of the agent's", async () => {
  const t = await world();
  await t.launchBoat.open(t.launch);
  sh(t.here, "printf 'registry=https://example.invalid\\n' > .npmrc && mkdir -p src/credentials dist && printf 'x\\n' > src/credentials/store.ts && echo dist > .gitignore && echo built > dist/app.js && git add -A && git add -f dist .npmrc src && git commit -qm 'mine'");
  await t.launchBoat.beforeTurn(t.launch);
  expect(sh(t.there(), "git status --short")).toBe("");
  await turn(t, "printf 'b\\n' >> a.txt && git commit -qam 'agent: one line'");
  expect(sh(t.here, "git ls-tree -r --name-only HEAD").split("\n")).toEqual([".gitignore", ".npmrc", "a.txt", "dist/app.js", "src/credentials/store.ts"]);
  expect(sh(t.here, "git status --short")).toBe("");
  // One the person does delete goes there too.
  sh(t.here, "git rm -q src/credentials/store.ts && git commit -qm gone");
  await t.launchBoat.beforeTurn(t.launch);
  expect(existsSync(join(t.there(), "src/credentials/store.ts"))).toBe(false);
}, 30_000);

test("what the agent commits is in the folder here as its commit says, whatever it is called", async () => {
  const t = await world();
  await t.launchBoat.open(t.launch);
  await turn(t, "mkdir -p src/credentials && printf 'x\\n' > src/credentials/store.ts && printf 'registry=x\\n' > .npmrc && git add -A && git commit -qm 'agent: credentials module'");
  expect([read(join(t.here, "src/credentials/store.ts")), read(join(t.here, ".npmrc"))]).toEqual(["x\n", "registry=x\n"]);
  expect(sh(t.here, "git status --short")).toBe("");
}, 30_000);

/** Its turn's work, with the machine asleep when it ends. */
async function owing(t: Awaited<ReturnType<typeof world>>, script = "printf 'work\\n' > work.txt") {
  await t.launchBoat.open(t.launch);
  t.launchBoat.turn("lnc_r", true);
  sh(t.there(), script);
  return t.launchBoat.machineOf("lnc_r")!;
}

test("an old history with dates and names git's strict check refuses still comes", async () => {
  const t = await world();
  const machine = await owing(t);
  sh(t.there(), `git add -A && c=$(printf 'tree %s\\nparent %s\\nauthor Old Tool 1234567890 +0000\\ncommitter Old Tool 1234567890 +0000\\n\\nimported\\n' $(git write-tree) $(git rev-parse HEAD) | git hash-object -t commit -w --stdin --literally) && git update-ref HEAD $c`);
  t.launchBoat.turn("lnc_r", false);
  await t.launchBoat.remove("lnc_r");
  expect(read(join(t.here, "work.txt"))).toBe("work\n");
  expect(sh(t.here, "git log -1 --format=%s")).toBe("imported");
  expect(t.boat.machines.has(machine)).toBe(false);
}, 30_000);

test("the folder is out of reach when the agent is deleted: its work is on this computer, its machine goes, the person is told where, and it goes in once the folder is back", async () => {
  const t = await world();
  const machine = await owing(t);
  renameSync(t.here, `${t.here}-unplugged`);
  await expect(t.launchBoat.remove("lnc_r")).rejects.toThrow("isn't there now");
  expect(t.boat.machines.has(machine)).toBe(false);
  expect(t.said.at(-1)).toContain(`keeps it in \`${join(t.root, "launch", "lnc_r", "came")}\` for 30 days`);
  // From here on nothing of boat is needed: no machine, no key.
  const calls = t.boat.calls.length;
  await expect(t.launchBoat.remove("lnc_r")).rejects.toThrow("isn't there now");
  renameSync(`${t.here}-unplugged`, t.here);
  await t.launchBoat.remove("lnc_r");
  expect(read(join(t.here, "work.txt"))).toBe("work\n");
  expect(t.said.at(-1)).toContain("now");
  expect(t.boat.calls.length).toBe(calls);
}, 60_000);

test("the folder is away over two turns, and boat loses the machine: each turn's work is here on its own, goes in in order, and the machine was neither woken nor kept up for it", async () => {
  const t = await world();
  const machine = await owing(t, "printf 'one\\n' > one.txt && git add -A && git commit -qm 'agent: one'");
  renameSync(t.here, `${t.here}-unplugged`);
  t.launchBoat.turn("lnc_r", false);
  const place = () => JSON.parse(readFileSync(join(t.root, "launch", "lnc_r", "boat.json"), "utf8"));
  await until("the first is here", () => t.landing.waiting(place()) === 1);
  expect(t.said).toHaveLength(1);
  expect(t.said[0]).toContain("is on this computer, but can't go into");
  // The agent goes on, and is told.
  expect(await t.launchBoat.beforeTurn(t.launch)).toContain("could not be brought together");
  t.launchBoat.turn("lnc_r", true);
  sh(t.there(), "printf 'two\\n' > one.txt && printf 'two\\n' > two.txt && git add -A && git commit -qm 'agent: two'");
  t.launchBoat.turn("lnc_r", false);
  await until("the second is here too", () => t.landing.waiting(place()) === 2);
  await Bun.sleep(100);
  t.boat.sleep(machine);
  const calls = t.boat.calls.length;
  await Bun.sleep(1_000);
  expect(t.boat.calls.slice(calls)).toEqual([]);
  t.boat.machines.delete(machine);
  renameSync(`${t.here}-unplugged`, t.here);
  await until("both are in", () => existsSync(join(t.here, "two.txt")) && t.landing.waiting(place()) === 0);
  expect(read(join(t.here, "one.txt"))).toBe("two\n");
  expect(sh(t.here, "git log --format=%s")).toBe("agent: two\nagent: one\nbase");
  await until("it is said", () => t.said.some((words) => words.endsWith("now.")));
  // The next message goes on with all of it, on a new machine.
  await t.launchBoat.open(t.launch);
  expect(sh(t.there(), "git log --format=%s -1 && cat one.txt")).toBe("agent: two\ntwo");
}, 60_000);

test("a pack cut short on its way is not here: it is asked for again, and its machine does not go for it", async () => {
  const t = await world();
  let cut = 2;
  const whole = t.calls.fetch;
  t.calls.fetch = async (url, init) => {
    const res = await whole(url, init);
    if (init.method !== "GET" || !url.includes("out.pack") || cut-- <= 0) return res;
    return new Response(new Uint8Array(await res.arrayBuffer()).slice(0, 300_000));
  };
  const machine = await owing(t, "head -c 600000 /dev/urandom > big.bin");
  const bytes = Bun.hash(readFileSync(join(t.there(), "big.bin")));
  t.launchBoat.turn("lnc_r", false);
  // Its file is there while it is still written: in is when nothing waits any more.
  await until("it is in", () => existsSync(join(t.here, "big.bin")) && t.landing.waiting(placeOf(t)) === 0);
  expect(cut).toBeLessThan(0);
  expect(Bun.hash(readFileSync(join(t.here, "big.bin")))).toBe(bytes);
  expect(t.boat.machines.has(machine)).toBe(true);
}, 30_000);

test("a pack that lacks what the work names is no work that is here, though it is whole in itself: the machine stays, asleep", async () => {
  const t = await world();
  const whole = t.calls.fetch;
  // A pack of nothing, with a right checksum.
  const empty = Buffer.concat([Buffer.from("PACK"), Buffer.from([0, 0, 0, 2, 0, 0, 0, 0])]);
  const none = Buffer.concat([empty, createHash("sha1").update(empty).digest()]).toString("base64");
  t.calls.fetch = async (url, init) => {
    const res = await whole(url, init);
    if (!url.endsWith("/commands") || !String(init.body).includes("out.pack")) return res;
    const body = (await res.json()) as { stdout?: string };
    return Response.json({ ...body, stdout: body.stdout?.replace(/^pack .*$/m, `pack ${none}`) });
  };
  const machine = await owing(t);
  t.launchBoat.turn("lnc_r", false);
  await until("it is said", () => t.said.some((words) => words.includes("stays on its machine")));
  await expect(t.launchBoat.remove("lnc_r")).rejects.toThrow("not whole");
  expect(t.boat.machines.has(machine)).toBe(true);
  expect(t.said.at(-1)).toContain(machine);
  // Given right, it comes.
  t.calls.fetch = whole;
  await t.boat.fetch(`https://boat.dev/api/v1/sandboxes/${machine}/resume`, { method: "POST", headers: { Authorization: `Bearer ${FAKE_BOAT_KEY}` }, body: "{}" });
  await Bun.sleep(50);
  await t.launchBoat.remove("lnc_r");
  expect(read(join(t.here, "work.txt"))).toBe("work\n");
}, 30_000);

test("an Inbox killed right after the work went in: it does not go in again over what the person did since", async () => {
  const t = await world();
  await owing(t, "printf 'agent\\n' > a.txt && printf 'n\\n' > new.txt && git add -A && git commit -qm 'agent: a'");
  const came = join(t.root, "launch", "lnc_r", "came");
  renameSync(t.here, `${t.here}-unplugged`);
  t.launchBoat.turn("lnc_r", false);
  await until("it is here", () => existsSync(came) && readdirSync(came).some((name) => name.endsWith(".json")));
  cpSync(came, join(t.root, "kept-came"), { recursive: true });
  renameSync(`${t.here}-unplugged`, t.here);
  // git takes a file away before it writes the new one: a missing one is looked for again.
  await until("it is in", () => existsSync(join(t.here, "a.txt")) && read(join(t.here, "a.txt")) === "agent\n" && !readdirSync(came).some((name) => name.endsWith(".json")));
  sh(t.here, "printf 'person\\n' > a.txt && rm new.txt && git commit -qam 'person: mine'");
  cpSync(join(t.root, "kept-came"), came, { recursive: true });
  const next = createBoatLanding({ wait: () => Bun.sleep(5) });
  cleanup.push(() => next.close());
  const place = JSON.parse(readFileSync(join(t.root, "launch", "lnc_r", "boat.json"), "utf8"));
  await next.land(place);
  expect(next.waiting(place)).toBe(0);
  expect([read(join(t.here, "a.txt")), existsSync(join(t.here, "new.txt")), sh(t.here, "git log --format=%s -1")]).toEqual(["person\n", false, "person: mine"]);
}, 30_000);

test("the agent is deleted and the person changed the same file: theirs stays, and they are told which, and where the agent's is", async () => {
  const t = await world();
  await owing(t, "printf 'agent\\n' > a.txt && printf 'n\\n' > new.txt");
  writeFileSync(join(t.here, "a.txt"), "person\n");
  await t.launchBoat.remove("lnc_r");
  expect([read(join(t.here, "a.txt")), read(join(t.here, "new.txt"))]).toEqual(["person\n", "n\n"]);
  expect(t.said.at(-1)).toContain("`a.txt`");
  expect(t.said.at(-1)).toContain("refs/plannotator/kept/lnc_r/1");
  expect(sh(t.here, "git show refs/plannotator/kept/lnc_r/1:a.txt")).toBe("agent");
}, 30_000);

test("the person's folder is a shallow clone: what the agent commits goes in, also after the person fetched the rest", async () => {
  const t = await world();
  sh(t.root, "git init -q --bare far.git && git -C app remote add far ../far.git && for n in 1 2 3; do git -C app commit -q --allow-empty -m $n; done && git -C app push -q far HEAD:main && mv app full && git clone -q --depth=1 file://$PWD/far.git app && git -C app config user.name Pat && git -C app config user.email pat@person.invalid");
  await t.launchBoat.open(t.launch);
  await turn(t, "printf 'one\\n' > one.txt && git add -A && git commit -qm 'agent: one'");
  expect(sh(t.here, "git log --format=%s")).toBe("agent: one\n3");
  sh(t.here, "git fetch -q --unshallow");
  await turn(t, "printf 'two\\n' > two.txt && git add -A && git commit -qm 'agent: two'");
  expect(sh(t.here, "git log --format=%s | head -4")).toBe("agent: two\nagent: one\n3\n2");
  expect(t.said).toEqual([]);
}, 30_000);

const placeOf = (t: Awaited<ReturnType<typeof world>>) => JSON.parse(readFileSync(join(t.root, "launch", "lnc_r", "boat.json"), "utf8"));

test("this computer can't write the work down: its machine is left to sleep after a few tries, not woken without end, and nothing is lost", async () => {
  const t = await world();
  const machine = await owing(t);
  const came = join(t.root, "launch", "lnc_r", "came");
  // As a full disk does: no parcel can be put here.
  writeFileSync(came, "in the way");
  t.launchBoat.turn("lnc_r", false);
  await until("it is said", () => t.said.some((words) => words.includes("stays on its machine")));
  await Bun.sleep(100);
  t.boat.sleep(machine);
  await Bun.sleep(300);
  expect(t.boat.machines.get(machine)!.state).toBe("archived");
  rmSync(came);
  await t.boat.fetch(`https://boat.dev/api/v1/sandboxes/${machine}/resume`, { method: "POST", headers: { Authorization: `Bearer ${FAKE_BOAT_KEY}` }, body: "{}" });
  await Bun.sleep(50);
  await t.launchBoat.remove("lnc_r");
  expect(read(join(t.here, "work.txt"))).toBe("work\n");
}, 30_000);

test("a parcel nobody could look into when it came turns out to lack something: its machine gives all of it again, and later turns go on", async () => {
  const t = await world();
  await owing(t, "printf 'one\\n' > one.txt");
  renameSync(t.here, `${t.here}-unplugged`);
  t.launchBoat.turn("lnc_r", false);
  await until("it is here", () => t.landing.waiting(placeOf(t)) === 1);
  expect(t.landing.doubtful(placeOf(t))).toBe(true);
  const empty = Buffer.concat([Buffer.from("PACK"), Buffer.from([0, 0, 0, 2, 0, 0, 0, 0])]);
  writeFileSync(join(t.root, "launch", "lnc_r", "came", "000001.pack"), Buffer.concat([empty, createHash("sha1").update(empty).digest()]));
  renameSync(`${t.here}-unplugged`, t.here);
  await turn(t, "printf 'two\\n' > two.txt");
  await until("both are in", () => read(join(t.here, "one.txt")) === "one\n" && read(join(t.here, "two.txt")) === "two\n");
  expect(t.landing.waiting(placeOf(t))).toBe(0);
}, 30_000);

test("deleted with nothing owed, while a job it left running wrote more: a dropped line does not lose that", async () => {
  const t = await world();
  const machine = await owing(t);
  t.launchBoat.turn("lnc_r", false);
  await until("it is in", () => existsSync(join(t.here, "work.txt")));
  await Bun.sleep(100);
  sh(t.there(), "printf 'job\\n' > job.txt");
  t.boat.loseAnswers(6);
  const remove = async (): Promise<void> => t.launchBoat.remove("lnc_r").catch(async () => (await Bun.sleep(20), remove()));
  await remove();
  expect(read(join(t.here, "job.txt"))).toBe("job\n");
  expect(t.boat.machines.has(machine)).toBe(false);
}, 30_000);

test("work that waited 40 days for a living agent: deleted now, it still has its 30 days", async () => {
  const t = await world();
  await owing(t);
  renameSync(t.here, `${t.here}-unplugged`);
  t.launchBoat.turn("lnc_r", false);
  await until("it is here", () => t.landing.waiting(placeOf(t)) === 1);
  const file = join(t.root, "launch", "lnc_r", "came", "000001.json");
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), at: new Date(Date.now() - 40 * 86_400_000).toISOString() }));
  await expect(t.launchBoat.remove("lnc_r")).rejects.toThrow("isn't there now");
  expect(t.landing.waiting(placeOf(t))).toBe(1);
  // And a month after the delete it goes.
  writeFileSync(join(t.root, "launch", "lnc_r", "deleted-at"), new Date(Date.now() - 31 * 86_400_000).toISOString());
  await t.launchBoat.remove("lnc_r");
}, 30_000);

test("a conflict from before boat lost the machine: the agent on the new one has what it must merge, and is told", async () => {
  const t = await world();
  await owing(t, "printf 'agent\\n' > a.txt");
  writeFileSync(join(t.here, "a.txt"), "person\n");
  t.launchBoat.turn("lnc_r", false);
  await until("it is said", () => t.said.some((words) => words.includes("`a.txt`")));
  t.boat.machines.delete(t.launchBoat.machineOf("lnc_r")!);
  await t.launchBoat.open(t.launch);
  const note = (await t.launchBoat.beforeTurn(t.launch))!;
  expect(note).toContain("`a.txt`");
  expect([read(join(t.there(), "a.txt")), read(join(/kept in (\S+)\./.exec(note)![1]!, "a.txt"))]).toEqual(["person\n", "agent\n"]);
}, 30_000);

test("told of a conflict and not done with it when boat loses the machine: on the new one the agent has its own version, not the person's", async () => {
  const t = await world();
  await owing(t, "printf 'agent\\n' > a.txt");
  writeFileSync(join(t.here, "a.txt"), "person\n");
  t.launchBoat.turn("lnc_r", false);
  await until("it is said", () => t.said.length > 0);
  expect(await t.launchBoat.beforeTurn(t.launch)).toContain("`a.txt`");
  t.launchBoat.turn("lnc_r", true);
  t.boat.machines.delete(t.launchBoat.machineOf("lnc_r")!);
  t.launchBoat.turn("lnc_r", false);
  await until("it is known", () => t.said.some((words) => words.includes("is gone")));
  await t.launchBoat.open(t.launch);
  const note = (await t.launchBoat.beforeTurn(t.launch))!;
  expect(read(join(/kept in (\S+)\./.exec(note)![1]!, "a.txt"))).toBe("agent\n");
}, 30_000);

/** Answers of the machine's commands, changed on their way. */
const between = (t: Awaited<ReturnType<typeof world>>, change: (res: Response) => Response | Promise<Response>) => {
  const whole = t.calls.fetch;
  t.calls.fetch = async (url, init) => (url.endsWith("/commands") && String(init.body).includes("out.pack") ? change(await whole(url, init)) : whole(url, init));
  return () => void (t.calls.fetch = whole);
};

test("a key boat refuses for a while, and answers cut in the middle, are no fault of the machine's: the work comes by itself after", async () => {
  for (const change of [() => Response.json({ ok: false, code: "unauthorized", message: "unauthorized" }, { status: 401 }), async (res: Response) => new Response((await res.text()).slice(0, 40))]) {
    const t = await world();
    const file = `work-${Math.random().toString(36).slice(2)}.txt`;
    await owing(t, `printf 'work\\n' > ${file}`);
    let refused = 0;
    const right = between(t, (res) => (refused++, change(res)));
    t.launchBoat.turn("lnc_r", false);
    await until("many tries", () => refused > 12);
    right();
    await until("it is in", () => read(join(t.here, file)) === "work\n");
    expect(t.said.join(" ")).not.toContain("stays on its machine");
  }
}, 60_000);

test("a deleted agent's machine that can't give the work is asked once more, awake, and then really sleeps", async () => {
  const t = await world();
  const machine = await owing(t);
  between(t, () => Response.json({ exitCode: 1, stdout: "", stderr: "no space left", timedOut: false }));
  for (let i = 0; i < 5; i++) await t.launchBoat.remove("lnc_r").catch(() => {});
  await Bun.sleep(100);
  const from = t.boat.calls.length;
  for (let i = 0; i < 5; i++) (await t.launchBoat.remove("lnc_r").catch(() => {}), await Bun.sleep(20));
  expect(t.boat.calls.slice(from).filter((c) => c.method === "PATCH" || c.path.endsWith("/resume"))).toEqual([]);
  expect(t.boat.machines.has(machine)).toBe(true);
  expect(t.said.at(-1)).toContain("asleep");
}, 30_000);

test("a download boat refuses for good is no fault of the line: its machine is not kept up for it", async () => {
  const t = await world();
  const machine = await owing(t, "head -c 600000 /dev/urandom > big.bin");
  const whole = t.calls.fetch;
  let asked = 0;
  t.calls.fetch = async (url, init) => (init.method === "GET" && url.includes("out.pack") ? (asked++, new Response(null, { status: 413 })) : whole(url, init));
  t.launchBoat.turn("lnc_r", false);
  await until("it is said", () => t.said.some((words) => words.includes("stays on its machine")));
  const tries = asked;
  await Bun.sleep(300);
  expect(asked).toBe(tries);
  expect(t.boat.machines.get(machine)!.ttlSeconds).toBe(600);
}, 30_000);

test("the folder is no repository any more: the machine is not kept for it, nor woken again, and a living agent works on and is told", async () => {
  const t = await world();
  const machine = await owing(t);
  renameSync(join(t.here, ".git"), join(t.root, "git-away"));
  t.launchBoat.turn("lnc_r", false);
  await until("it is said", () => t.said.length > 0);
  expect(t.said[0]).toContain("no git repository any more");
  t.boat.sleep(machine);
  const calls = t.boat.calls.length;
  await Bun.sleep(500);
  expect(t.boat.calls.slice(calls).filter((c) => c.path.endsWith("/resume") || c.path.endsWith("/commands"))).toEqual([]);
  await t.boat.fetch(`https://boat.dev/api/v1/sandboxes/${machine}/resume`, { method: "POST", headers: { Authorization: `Bearer ${FAKE_BOAT_KEY}` }, body: "{}" });
  await Bun.sleep(50);
  expect(await t.launchBoat.beforeTurn(t.launch)).toContain("could not be brought together");
  // Back as it was: all of it comes.
  renameSync(join(t.root, "git-away"), join(t.here, ".git"));
  await turn(t, "printf 'more\\n' > more.txt");
  expect([read(join(t.here, "work.txt")), read(join(t.here, "more.txt"))]).toEqual(["work\n", "more\n"]);
}, 60_000);

test("its machine can't give the work: after a few tries it is left to sleep, and a delete says where it is", async () => {
  const t = await world();
  const machine = await owing(t);
  // No git there any more: every try fails on the machine itself.
  sh(t.there(), "rm -rf .git && printf 'not a repository' > .git");
  t.launchBoat.turn("lnc_r", false);
  await until("it is said to stay", () => t.said.some((words) => words.includes("stays on its machine")));
  t.boat.sleep(machine, 0);
  await until("asleep", () => t.boat.machines.get(machine)!.state === "archived");
  await Bun.sleep(300);
  expect(t.boat.machines.get(machine)!.state).toBe("archived");
  // A delete asks it once more, awake; after that it is left to sleep.
  await expect(t.launchBoat.remove("lnc_r")).rejects.toThrow();
  await until("it may sleep", () => t.boat.machines.get(machine)!.ttlSeconds === 600);
  t.boat.sleep(machine, 0);
  await until("asleep", () => t.boat.machines.get(machine)!.state === "archived");
  await expect(t.launchBoat.remove("lnc_r")).rejects.toThrow();
  expect(t.boat.machines.get(machine)!.state).toBe("archived");
  expect(t.said.at(-1)).toContain(machine);
}, 60_000);

test("a start that failed lets its machine sleep", async () => {
  const t = await world();
  const seat = await t.launchBoat.open(t.launch);
  const machine = t.boat.machines.get(t.launchBoat.machineOf("lnc_r")!)!;
  expect(machine.ttlSeconds).toBe(7200);
  const child = await seat.spawn(["no-such-agent"]);
  await child.exited;
  await until("it may sleep", () => machine.ttlSeconds === 600);
}, 30_000);

test("24 agents on one folder in a storm (machines boat lost, work that comes late, agents deleted while they work): each one's work is here once, and no machine is left of a deleted one", async () => {
  const t = await world();
  const N = 24;
  const ids = Array.from({ length: N }, (_, i) => `lnc_${String(i).padStart(2, "0")}`);
  const launchOf = (id: string) => ({ id, agent: "codex" as const, folder: t.here });
  const thereOf = (id: string) => join(t.boat.machines.get(t.launchBoat.machineOf(id)!)!.home, "app");
  await Promise.all(ids.map((id) => t.launchBoat.open(launchOf(id))));
  expect(t.boat.machines.size).toBe(N);
  // A first turn each: its file, and its commit for one in three.
  const works = async (id: string, file: string, commit: boolean) => {
    t.launchBoat.turn(id, true);
    sh(thereOf(id), `printf '${id}\\n' > ${file}${commit ? ` && git add ${file} && git commit -qm '${file}'` : ""}`);
    t.launchBoat.turn(id, false);
  };
  for (const [i, id] of ids.entries()) void works(id, `first-${id}.txt`, i % 3 === 0);
  await Promise.all(ids.map((id) => t.launchBoat.beforeTurn(launchOf(id))));
  // The storm: boat loses a third's machines while idle, a third's answers get lost, a third is deleted in mid turn.
  const [lost, late, gone] = [0, 1, 2].map((k) => ids.filter((_, i) => i % 3 === k)) as [string[], string[], string[]];
  for (const id of lost) t.boat.machines.delete(t.launchBoat.machineOf(id)!);
  for (const id of late) t.launchBoat.turn(id, true), sh(thereOf(id), `printf '${id}\\n' > second-${id}.txt`);
  for (const id of gone) t.launchBoat.turn(id, true), sh(thereOf(id), `printf '${id}\\n' > second-${id}.txt`);
  t.boat.loseAnswers(12);
  const remove = async (id: string): Promise<void> => t.launchBoat.remove(id).catch(async () => (await Bun.sleep(50), remove(id)));
  await Promise.all([
    ...lost.map(async (id) => {
      for (;;) if (await t.launchBoat.open(launchOf(id)).then(() => true, () => false)) break;
      await works(id, `second-${id}.txt`, true);
    }),
    ...late.map(async (id) => t.launchBoat.turn(id, false)),
    ...gone.map(remove),
  ]);
  await until("everyone's work is here", () => ids.every((id) => existsSync(join(t.here, `first-${id}.txt`)) && existsSync(join(t.here, `second-${id}.txt`))), 60_000);
  for (const id of ids) for (const turn of ["first", "second"]) expect(readFileSync(join(t.here, `${turn}-${id}.txt`), "utf8")).toBe(`${id}\n`);
  // A file comes in a moment before its commit: all is in when nothing waits any more, and nothing is on its way.
  const place = (id: string) => JSON.parse(readFileSync(join(t.root, "launch", id, "boat.json"), "utf8"));
  await until("every commit is in", () => [...lost, ...late].every((id) => !existsSync(join(t.root, "launch", id, "boat-owed")) && t.landing.waiting(place(id)) === 0));
  // Each commit is here once, and the person's own file is as it was.
  const log = sh(t.here, "git log --format=%s").split("\n");
  expect(log.filter((line) => line.includes(".txt")).sort()).toEqual([...lost.map((id) => `first-${id}.txt`), ...lost.map((id) => `second-${id}.txt`)].sort());
  expect(readFileSync(join(t.here, "a.txt"), "utf8")).toBe("a\n");
  const kept = new Set([...lost, ...late].map((id) => t.launchBoat.machineOf(id)));
  await until("no machine is left of a deleted one", () => [...t.boat.machines.keys()].every((id) => kept.has(id)));
  expect(t.boat.machines.size).toBe(kept.size);
}, 180_000);

test("the Inbox wakes an idle agent's machine to bring its work: what still runs there is heard again", async () => {
  const t = await world();
  const seat = await t.launchBoat.open(t.launch);
  const machine = t.launchBoat.machineOf("lnc_r")!;
  // By itself, a while after it goes on: nobody asks it for anything.
  const child = await seat.spawn(["bash", "-c", "echo hello; until [ -f go ]; do sleep 0.1; done; echo by itself; sleep 60"]);
  let out = "";
  void (async () => {
    for await (const chunk of child.stdout) out += new TextDecoder().decode(chunk);
  })();
  await until("it runs", () => out.includes("hello"));
  t.launchBoat.turn("lnc_r", true);
  sh(t.there(), "printf 'new\\n' > new.txt");
  t.boat.line(false);
  t.launchBoat.turn("lnc_r", false);
  t.boat.sleep(machine, 0);
  await until("asleep", () => t.boat.machines.get(machine)!.state === "archived");
  sh(t.there(), ": > go");
  // boat ends the stream after its ten minutes, and it is seen to sleep: the stream rests. Only then is it woken.
  t.net.noWake = true;
  t.boat.line(true);
  t.boat.reconnect();
  await Bun.sleep(300);
  expect([t.boat.openStreams(), t.boat.machines.get(machine)!.state]).toEqual([0, "archived"]);
  t.net.noWake = false;
  await until("its work came", () => read(join(t.here, "new.txt")) === "new\n", 20_000);
  await until("heard", () => out.includes("by itself"), 5_000);
}, 60_000);
