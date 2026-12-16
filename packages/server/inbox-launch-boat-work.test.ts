/**
 * The code of an agent on boat, both ways, on real git repositories. The machine is the fake boat's (its commands really
 * run, in a folder per machine); its file URLs are that folder. What these guard: the folder there is the folder here,
 * what the agent did comes into the person's folder as if it had worked there, and no line anybody wrote is ever lost.
 */
import { afterAll, afterEach, beforeAll, expect, test, setDefaultTimeout } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fakeBoat, FAKE_BOAT_KEY } from "../../tests/helpers/fake-boat";
import { boatAccount, boatMachine, type BoatMachine } from "./inbox-boat-machine";
import type { BoatPlace } from "./inbox-launch-boat";
import { boatFrom, createBoatLanding, createLaunchBoatWork, remoteThere } from "./inbox-launch-boat-work";

// Real git and real processes, many of them, on a busy runner.
setDefaultTimeout(30_000);

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of cleanup.splice(0).reverse()) await undo();
});

// The person's git config, for every git these tests run: a name and email of their own, and nothing of the real user's.
const saved = { global: process.env.GIT_CONFIG_GLOBAL, nosystem: process.env.GIT_CONFIG_NOSYSTEM };
let root = "";
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "boat-work-")));
  writeFileSync(join(root, "gitconfig"), "[user]\n\tname = Pat Person\n\temail = pat@person.invalid\n[init]\n\tdefaultBranch = main\n[protocol \"file\"]\n\tallow = always\n");
  process.env.GIT_CONFIG_GLOBAL = join(root, "gitconfig");
  process.env.GIT_CONFIG_NOSYSTEM = "1";
});
afterAll(() => {
  for (const [k, v] of [["GIT_CONFIG_GLOBAL", saved.global], ["GIT_CONFIG_NOSYSTEM", saved.nosystem]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(root, { recursive: true, force: true });
});

const temp = (name: string) => {
  const dir = realpathSync(mkdtempSync(join(root, `${name}-`)));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const sh = (cwd: string, script: string, env: Record<string, string> = {}) => {
  const run = Bun.spawnSync(["bash", "-c", script], { cwd, env: { ...process.env, ...env } });
  if (run.exitCode !== 0) throw new Error(`${script}\n${run.stderr.toString()}`);
  return run.stdout.toString().trimEnd();
};

/** Every file of a folder (not .git), with what makes it itself: kind, exec bit, content or link target. */
function listing(dir: string, skip: (path: string) => boolean = () => false): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (rel: string) => {
    for (const name of readdirSync(join(dir, rel))) {
      const path = rel ? `${rel}/${name}` : name;
      if (name === ".git" || skip(path)) continue;
      const st = lstatSync(join(dir, path));
      if (st.isSymbolicLink()) out[path] = `link -> ${readlinkSync(join(dir, path))}`;
      else if (st.isDirectory()) walk(path);
      else out[path] = `${st.mode & 0o111 ? "exec" : "file"} ${Bun.hash(readFileSync(join(dir, path))).toString(16)}`;
    }
  };
  walk("");
  return out;
}

async function world() {
  const boat = await fakeBoat();
  cleanup.push(boat.stop);
  const account = boatAccount(FAKE_BOAT_KEY, boat.fetch, () => Bun.sleep(5));
  const files = { put: 0, get: 0 };
  /** Lose the next answer of a command that did run there, as a dropped connection does. */
  let loseNext = false;
  const machine = (id: string): BoatMachine => {
    const real = boatMachine(id, FAKE_BOAT_KEY, boat.fetch);
    return {
      id,
      async run(script, t) {
        const out = await real.run(script, t);
        if (loseNext) {
          loseNext = false;
          throw new Error("connection lost");
        }
        return out;
      },
      // The machine's file URLs: its folder (the paths are already the machine's own).
      async put(path, body) {
        files.put++;
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, body);
      },
      async get(path) {
        files.get++;
        return new Uint8Array(readFileSync(path));
      },
    };
  };
  const came: number[] = [];
  const work = createLaunchBoatWork({ machine, landing: createBoatLanding({ came: (_launch, commits) => void came.push(commits) }) });
  const requests = () => boat.calls.length + files.put + files.get;
  let n = 0;
  const place = async (here: string): Promise<BoatPlace & { onBoat: (script: string) => string }> => {
    const me = ++n;
    const id = await account.make(`m${me}`);
    const home = realpathSync(boat.machines.get(id)!.home);
    const there = `${home}/project`;
    const launchId = `lnc_${me}`;
    return {
      launchId,
      machine: id,
      here,
      there,
      dir: temp("launch"),
      /** The agent's own shell there. */
      onBoat: (script: string) => sh(there, script, { HOME: home }),
    };
  };
  return { boat, work, came, place, requests, files, loseNext: () => void (loseNext = true) };
}

/** A repository with history, every kind of uncommitted change, an exec file, a symlink, odd names and ignored files. */
function project(): string {
  const dir = temp("project");
  sh(dir, [
    "git init -q -b feat",
    "printf 'one\\n' > a.txt; printf 'keep\\n' > gone.txt; printf 'x\\n' > staged.txt",
    "printf '.env\\nnode_modules/\\n*.log\\n' > .gitignore",
    "mkdir -p src && printf 'export const s = 1;\\n' > src/s.ts",
    "git add -A && git commit -qm one",
    "printf 'two\\n' >> a.txt && git commit -qam two",
    "printf 'changed\\n' > a.txt",
    "printf 'staged\\n' > staged.txt && git add staged.txt",
    "rm gone.txt",
    "printf 'new\\n' > untracked.txt",
    "printf '#!/bin/sh\\necho hi\\n' > run.sh && chmod +x run.sh",
    "ln -s src/s.ts link.ts",
    "printf 'odd\\n' > 'sp ace \"q\" ü.txt'; printf 'dash\\n' > ./-dash.txt; printf 'nl\\n' > \"$(printf 'new\\nline.txt')\"",
    "printf 'SECRET=1\\n' > .env; mkdir -p node_modules/x && printf 'm\\n' > node_modules/x/i.js; printf 'l\\n' > debug.log",
    "git stash list",
  ].join("\n"));
  return dir;
}
const ignored = (p: string) => p === ".env" || p.startsWith("node_modules") || p.endsWith(".log");
const personIndex = (dir: string) => sh(dir, "git ls-files -s --stage -z | tr '\\0' '\\n'");

test("send: an edit of the same size, made in the second git wrote its index, goes too", async () => {
  const w = await world();
  const here = project();
  const second = (file: string) => Math.floor(statSync(join(here, file)).mtimeMs / 1000);
  do {
    await Bun.sleep(1010 - (Date.now() % 1000));
    sh(here, "printf 'before\\n' > a.txt && git add a.txt && printf 'after!\\n' > a.txt");
  } while (second("a.txt") !== second(".git/index"));
  await Bun.sleep(1100);
  const p = await w.place(here);
  expect(await w.work.send(p)).toBeNull();
  expect(readFileSync(join(p.there, "a.txt"), "utf8")).toBe("after!\n");
});

test("send: the folder there becomes the folder here, and a second send with nothing changed makes no request", async () => {
  const w = await world();
  const here = project();
  sh(here, "printf 'stashed\\n' > a.txt && git stash -q && printf 'changed\\n' > a.txt");
  const indexBytes = readFileSync(join(here, ".git/index"));
  const stash = sh(here, "git stash list");
  const p = await w.place(here);

  expect(await w.work.send(p)).toBeNull();
  // The person's index and stash: not touched, not even rewritten.
  expect(readFileSync(join(here, ".git/index"))).toEqual(indexBytes);
  expect(sh(here, "git stash list")).toBe(stash);
  // Branch, commits (as a shallow clone has them), every file as it is here; ignored ones stayed here.
  expect(p.onBoat("git symbolic-ref --short HEAD")).toBe("feat");
  expect(p.onBoat("git rev-parse HEAD")).toBe(sh(here, "git rev-parse HEAD"));
  expect(p.onBoat("git rev-parse --is-shallow-repository")).toBe("true");
  expect(listing(p.there)).toEqual(listing(here, ignored));
  expect(existsSync(join(p.there, ".env"))).toBe(false);
  expect(existsSync(join(p.there, "node_modules"))).toBe(false);
  expect(statSync(join(p.there, "run.sh")).mode & 0o111).not.toBe(0);
  expect(readlinkSync(join(p.there, "link.ts"))).toBe("src/s.ts");
  // There as here: what is committed is committed, the rest is not.
  // (What the person staged is there too, not staged: the agent's index is its own.)
  expect(p.onBoat("git status --porcelain -uall | sort")).toBe(sh(here, "git status --porcelain -uall | sed 's/^M  / M /' | sort"));
  expect(sh(here, "git for-each-ref")).not.toContain("plannotator");
  // Nothing of the person's git config went: the repository there is its own.
  // It commits as the person, as an agent here does.
  expect(p.onBoat("git config user.email")).toBe("pat@person.invalid");

  const before = w.requests();
  expect(await w.work.send(p)).toBeNull();
  expect(w.requests()).toBe(before);

  // One changed file: one request, and it carries only that.
  sh(here, "printf 'more\\n' >> src/s.ts");
  await w.work.send(p);
  expect(w.requests()).toBe(before + 1);
  const call = w.boat.calls.at(-1)!;
  expect(JSON.stringify(call.body).length).toBeLessThan(12_000);
  expect(readFileSync(join(p.there, "src/s.ts"), "utf8")).toBe("export const s = 1;\nmore\n");

  // A new commit: it goes on the branch there with the same id.
  sh(here, "git add src/s.ts && git commit -qm three");
  await w.work.send(p);
  expect(p.onBoat("git log --format=%s -2")).toBe("three\ntwo");
  expect(p.onBoat("git status --porcelain src")).toBe("");
}, 30_000);

test("bring: its commits on the branch with the person's name, its other changes uncommitted, deleted files gone; index and stash untouched", async () => {
  const w = await world();
  const here = project();
  sh(here, "printf 'stashed\\n' > untracked.txt && git stash push -q -u -- untracked.txt && printf 'new\\n' > untracked.txt");
  const p = await w.place(here);
  await w.work.send(p);
  const stash = sh(here, "git stash list");
  const index = personIndex(here);

  p.onBoat([
    "printf 'by agent\\n' > src/agent.ts && git add src/agent.ts && git commit -qm 'Add agent.ts'",
    "printf 'edited there\\n' >> untracked.txt",
    "rm src/s.ts",
    "printf 'fresh\\n' > fresh.txt",
    "chmod -x run.sh",
    "ln -sf a.txt link.ts",
  ].join("\n"));
  await w.work.bring(p);

  expect(sh(here, "git log --format='%s|%an <%ae>' -1")).toBe("Add agent.ts|Pat Person <pat@person.invalid>");
  // The very commit it made, so what it pushed from there is what is here.
  expect(sh(here, "git rev-parse HEAD")).toBe(p.onBoat("git rev-parse HEAD"));
  expect(sh(here, "git symbolic-ref --short HEAD")).toBe("feat");
  expect(readFileSync(join(here, "src/agent.ts"), "utf8")).toBe("by agent\n");
  expect(readFileSync(join(here, "untracked.txt"), "utf8")).toBe("new\nedited there\n");
  expect(existsSync(join(here, "src/s.ts"))).toBe(false);
  expect(readFileSync(join(here, "fresh.txt"), "utf8")).toBe("fresh\n");
  expect(statSync(join(here, "run.sh")).mode & 0o111).toBe(0);
  expect(readlinkSync(join(here, "link.ts"))).toBe("a.txt");
  // Uncommitted stays uncommitted; what the person staged is still staged, and the commit's file is in the index.
  const status = sh(here, "git status --porcelain -uall");
  expect(status).toContain("M  staged.txt");
  expect(status).toContain(" D src/s.ts");
  expect(status).toContain("?? fresh.txt");
  expect(status).not.toContain("agent.ts");
  expect(personIndex(here)).toContain("src/agent.ts");
  expect(personIndex(here).split("\n").filter((l) => !l.endsWith("src/agent.ts"))).toEqual(index.split("\n"));
  expect(sh(here, "git stash list")).toBe(stash);
  // Ignored files here are as they were.
  expect(readFileSync(join(here, ".env"), "utf8")).toBe("SECRET=1\n");
  // And the folders are one again: the next send has nothing to say and no request to make.
  const before = w.requests();
  expect(await w.work.send(p)).toBeNull();
  expect(w.requests()).toBe(before);
}, 30_000);

test("the person worked meanwhile: other files both stay; the same file stays theirs, the agent's is kept and it is told to merge", async () => {
  const w = await world();
  const here = project();
  const p = await w.place(here);
  await w.work.send(p);

  p.onBoat("printf 'agent line\\n' >> a.txt && printf 'agent only\\n' > agent.txt && printf 'agent edit\\n' >> src/s.ts && git add src/s.ts && git commit -qm 'agent edits s'");
  sh(here, "printf 'person line\\n' >> a.txt && printf 'person only\\n' > person.txt");
  await w.work.bring(p);

  // Both kinds of other files are here; the person's a.txt is untouched; the agent's commit is on the branch.
  expect(readFileSync(join(here, "a.txt"), "utf8")).toBe("changed\nperson line\n");
  expect(readFileSync(join(here, "agent.txt"), "utf8")).toBe("agent only\n");
  expect(readFileSync(join(here, "person.txt"), "utf8")).toBe("person only\n");
  expect(sh(here, "git log --format=%s -1")).toBe("agent edits s");
  // The agent's version is kept here, safe from anything.
  expect(sh(here, "git show refs/plannotator/kept/lnc_1/1:a.txt")).toBe("changed\nagent line");

  const words = await w.work.send(p);
  expect(words).toContain("`a.txt`");
  expect(words).toContain("Merge your changes into theirs");
  expect(words).not.toContain("agent.txt");
  // There: the person's version, and the agent's beside it where the words say.
  expect(readFileSync(join(p.there, "a.txt"), "utf8")).toBe("changed\nperson line\n");
  const kept = /kept in (\S+)\./.exec(words!)![1]!;
  expect(readFileSync(join(kept, "a.txt"), "utf8")).toBe("changed\nagent line\n");
  expect(readFileSync(join(p.there, "person.txt"), "utf8")).toBe("person only\n");
  // Said before the turn that follows (the first send of a start too), not again after it.
  expect(await w.work.send(p)).toBe(words);
  p.onBoat("printf 'changed\\nperson line\\nagent line\\n' > a.txt");
  await w.work.bring(p);
  expect(readFileSync(join(here, "a.txt"), "utf8")).toBe("changed\nperson line\nagent line\n");
  expect(await w.work.send(p)).toBeNull();
}, 30_000);

test("the person committed meanwhile: the agent's commits go on top of theirs; the same file committed by both merges where git can", async () => {
  const w = await world();
  const here = temp("history");
  sh(here, "git init -q && seq 1 20 > n.txt && printf 'a\\n' > a.txt && git add -A && git commit -qm base");
  const p = await w.place(here);
  await w.work.send(p);
  p.onBoat("perl -pi -e 's/^2$/two by agent/' n.txt && git commit -qam 'agent: two' && printf 'b\\n' > b.txt && git add b.txt && git commit -qm 'agent: b'");
  sh(here, "perl -pi -e 's/^19$/nineteen by person/' n.txt && git commit -qam 'person: nineteen'");
  await w.work.bring(p);
  expect(sh(here, "git log --format=%s")).toBe("agent: b\nagent: two\nperson: nineteen\nbase");
  // Counted as the agent's, for who looks it up: not the person's own between them.
  expect(w.came).toEqual([2]);
  expect(readFileSync(join(here, "n.txt"), "utf8")).toContain("two by agent");
  expect(readFileSync(join(here, "n.txt"), "utf8")).toContain("nineteen by person");
  expect(sh(here, "git status --porcelain")).toBe("");
  // The agent's history there becomes the person's at the next send.
  await w.work.send(p);
  expect(p.onBoat("git log --format=%s -4")).toBe("agent: b\nagent: two\nperson: nineteen\nbase");
  expect(p.onBoat("git status --porcelain")).toBe("");

  // The same lines committed by both: the person's commit stays, the agent's is kept, nothing of it lost.
  p.onBoat("perl -pi -e 's/^5$/five by agent/' n.txt && git commit -qam 'agent: five'");
  sh(here, "perl -pi -e 's/^5$/five by person/' n.txt && git commit -qam 'person: five'");
  await w.work.bring(p);
  expect(sh(here, "git log --format=%s -1")).toBe("person: five");
  expect(readFileSync(join(here, "n.txt"), "utf8")).toContain("five by person");
  expect(sh(here, "git show refs/plannotator/kept/lnc_1/1:n.txt")).toContain("five by agent");
  const words = await w.work.send(p);
  expect(words).toContain("`n.txt`");
  expect(words).toContain("could not go on the branch");
  expect(readFileSync(join(p.there, "n.txt"), "utf8")).toContain("five by person");
  expect(p.onBoat("git log --format=%s -1")).toBe("person: five");
}, 30_000);

test("two agents in one folder: one here and two on boat, all their work there, none lost", async () => {
  const w = await world();
  const here = temp("shared");
  sh(here, "git init -q && printf 'shared\\n' > shared.txt && printf 'r\\n' > readme.md && git add -A && git commit -qm base");
  const [a, b] = [await w.place(here), await w.place(here)];
  await Promise.all([w.work.send(a), w.work.send(b)]);
  a.onBoat("printf 'from a\\n' > a.txt && git add a.txt && git commit -qm 'a: add' && printf 'a was here\\n' >> shared.txt");
  b.onBoat("printf 'from b\\n' > b.txt && git add b.txt && git commit -qm 'b: add' && printf 'b was here\\n' >> shared.txt");
  // The agent here writes meanwhile.
  sh(here, "printf 'from here\\n' > local.txt");
  await Promise.all([w.work.bring(a), w.work.bring(b)]);
  const log = sh(here, "git log --format=%s").split("\n");
  expect(log.sort()).toEqual(["a: add", "b: add", "base"]);
  for (const [f, s] of [["a.txt", "from a\n"], ["b.txt", "from b\n"], ["local.txt", "from here\n"]]) expect(readFileSync(join(here, f!), "utf8")).toBe(s!);
  // shared.txt: whichever came first is in the folder, the other's is kept and that agent is told.
  const shared = readFileSync(join(here, "shared.txt"), "utf8");
  const [first, second] = shared.includes("a was here") ? [a, b] : [b, a];
  expect(shared).toMatch(/^shared\n(a|b) was here\n$/);
  expect(sh(here, `git show refs/plannotator/kept/${second.launchId}/1:shared.txt`)).toMatch(/was here/);
  expect(await w.work.send(second)).toContain("`shared.txt`");
  expect(await w.work.send(first)).toBeNull();
  // Each agent there has the other's work now, as two agents in one folder would.
  expect(readFileSync(join(first.there, second === a ? "a.txt" : "b.txt"), "utf8")).toMatch(/^from/);
  expect(readFileSync(join(second.there, "local.txt"), "utf8")).toBe("from here\n");
}, 30_000);

test("a folder that is not a git repository: its files go there and come back, and the agent sees no repository", async () => {
  const w = await world();
  const here = temp("plain");
  sh(here, "printf 'hello\\n' > notes.md && mkdir -p d && printf 'x\\n' > d/x.txt && printf 'SECRET\\n' > .env && mkdir node_modules && printf 'm' > node_modules/m.js");
  const p = await w.place(here);
  await w.work.send(p);
  expect(listing(p.there)).toEqual(listing(here, (f) => f === ".env" || f.startsWith("node_modules")));
  expect(existsSync(join(p.there, ".git"))).toBe(false);
  p.onBoat("printf 'more\\n' >> notes.md && rm d/x.txt && printf 'y\\n' > d/y.txt && mkdir -p node_modules && printf 'big' > node_modules/big.js");
  sh(here, "printf 'mine\\n' > mine.md");
  await w.work.bring(p);
  expect(readFileSync(join(here, "notes.md"), "utf8")).toBe("hello\nmore\n");
  expect(existsSync(join(here, "d/x.txt"))).toBe(false);
  expect(readFileSync(join(here, "d/y.txt"), "utf8")).toBe("y\n");
  expect(readFileSync(join(here, "mine.md"), "utf8")).toBe("mine\n");
  expect(existsSync(join(here, "node_modules/big.js"))).toBe(false);
  expect(existsSync(join(here, ".git"))).toBe(false);
}, 30_000);

test("a worktree, a branch with no commits and a detached HEAD each go and come back", async () => {
  const w = await world();
  // A linked worktree on its own branch.
  const main = temp("main");
  sh(main, "git init -q && printf 'a\\n' > a.txt && git add -A && git commit -qm base && git worktree add -q -b side ../wt-side");
  const wt = join(dirname(main), "wt-side");
  cleanup.push(() => rmSync(wt, { recursive: true, force: true }));
  const p1 = await w.place(wt);
  await w.work.send(p1);
  expect(p1.onBoat("git symbolic-ref --short HEAD")).toBe("side");
  p1.onBoat("printf 'b\\n' > b.txt && git add b.txt && git commit -qm 'side: b'");
  await w.work.bring(p1);
  expect(sh(main, "git log --format=%s -1 side")).toBe("side: b");
  expect(sh(wt, "git status --porcelain")).toBe("");

  // No commit yet: the agent's first commit becomes the branch's first.
  const empty = temp("unborn");
  sh(empty, "git init -q -b start && printf 'draft\\n' > draft.md");
  const p2 = await w.place(empty);
  await w.work.send(p2);
  expect(readFileSync(join(p2.there, "draft.md"), "utf8")).toBe("draft\n");
  expect(p2.onBoat("git symbolic-ref --short HEAD")).toBe("start");
  p2.onBoat("git add -A && git commit -qm first");
  await w.work.bring(p2);
  expect(sh(empty, "git log --format='%s|%an' ")).toBe("first|Pat Person");
  expect(sh(empty, "git status --porcelain")).toBe("");

  // Detached: its commits move HEAD here, still detached.
  const det = temp("detached");
  sh(det, "git init -q && printf '1\\n' > f && git add -A && git commit -qm one && printf '2\\n' > f && git commit -qam two && git checkout -q --detach HEAD~1");
  const p3 = await w.place(det);
  await w.work.send(p3);
  expect(p3.onBoat("git symbolic-ref -q HEAD || echo detached")).toBe("detached");
  p3.onBoat("printf 'g\\n' > g && git add g && git commit -qm 'on detached'");
  await w.work.bring(p3);
  expect(sh(det, "git symbolic-ref -q HEAD || echo detached")).toBe("detached");
  expect(sh(det, "git log --format=%s -2")).toBe("on detached\none");
  expect(sh(det, "git log --format=%s -1 main")).toBe("two");
}, 40_000);

test("submodules and a nested repository: what is inside them stays here, and the person's are never touched", async () => {
  const w = await world();
  const lib = temp("lib");
  sh(lib, "git init -q && printf 'lib\\n' > lib.txt && git add -A && git commit -qm lib");
  const here = temp("super");
  sh(here, `git init -q && printf 'top\\n' > top.txt && git add -A && git commit -qm top && git -c protocol.file.allow=always submodule -q add ${lib} sub && git commit -qm sub && mkdir nested && cd nested && git init -q && printf 'n\\n' > n.txt && git add -A && git commit -qm n`);
  const p = await w.place(here);
  await w.work.send(p);
  expect(readFileSync(join(p.there, "top.txt"), "utf8")).toBe("top\n");
  expect(existsSync(join(p.there, "sub/lib.txt"))).toBe(false);
  p.onBoat("printf 'agent\\n' >> top.txt && rm -rf sub nested");
  await w.work.bring(p);
  expect(readFileSync(join(here, "top.txt"), "utf8")).toBe("top\nagent\n");
  expect(readFileSync(join(here, "sub/lib.txt"), "utf8")).toBe("lib\n");
  expect(readFileSync(join(here, "nested/n.txt"), "utf8")).toBe("n\n");
  // The nested repository was never tracked here, and still is not.
  expect(sh(here, "git status --porcelain")).toBe(" M top.txt\n?? nested/");
}, 30_000);

test("a 50 MB binary file goes through the machine's file URL, and the next send does not carry it again", async () => {
  const w = await world();
  const here = temp("big");
  sh(here, "git init -q && printf 'a\\n' > a.txt && git add -A && git commit -qm base && head -c 52428800 /dev/urandom > blob.bin");
  const p = await w.place(here);
  await w.work.send(p);
  expect(w.files.put).toBe(1);
  expect(Bun.hash(readFileSync(join(p.there, "blob.bin")))).toBe(Bun.hash(readFileSync(join(here, "blob.bin"))));
  sh(here, "printf 'b\\n' >> a.txt");
  await w.work.send(p);
  expect(w.files.put).toBe(1);
  p.onBoat("head -c 1000 /dev/urandom >> blob.bin");
  await w.work.bring(p);
  expect(w.files.get).toBe(1);
  expect(statSync(join(here, "blob.bin")).size).toBe(52428800 + 1000);
}, 60_000);

test("a dropped answer and an Inbox stopped in the middle: the folder is as it was or fully updated, and the next call goes on", async () => {
  const w = await world();
  const here = project();
  const p = await w.place(here);
  // The send ran there but its answer was lost: the next one finds it done.
  w.loseNext();
  await expect(w.work.send(p)).rejects.toThrow("connection lost");
  expect(await w.work.send(p)).toBeNull();
  expect(listing(p.there)).toEqual(listing(here, ignored));

  // The bring stops after the files came in but before the commit landed (git's index is locked here).
  p.onBoat("printf 'c\\n' > c.txt && git add c.txt && git commit -qm 'agent: c' && printf 'u\\n' > u.txt");
  writeFileSync(join(here, ".git/index.lock"), "");
  await w.work.bring(p);
  expect(w.work.landing!.waiting(p)).toBe(1);
  expect(sh(here, "git log --format=%s -1")).toBe("two");
  rmSync(join(here, ".git/index.lock"));
  await w.work.bring(p);
  expect(sh(here, "git log --format=%s -3")).toBe("agent: c\ntwo\none");
  expect(readFileSync(join(here, "u.txt"), "utf8")).toBe("u\n");
  expect(sh(here, "git status --porcelain -- c.txt u.txt")).toBe("?? u.txt");
  // A bring whose answer was lost comes again, and lands nothing twice.
  w.loseNext();
  await expect(w.work.bring(p)).rejects.toThrow("connection lost");
  await w.work.bring(p);
  expect(sh(here, "git log --format=%s -3")).toBe("agent: c\ntwo\none");
}, 30_000);

test("nothing there runs here: no hook, filter or fsmonitor, no planted .git path, and none of the person's config goes", async () => {
  const w = await world();
  const here = project();
  const marker = join(root, `ran-${Date.now()}`);
  // The person's own hooks and config: none of it runs from what we do, and none of it goes.
  sh(here, [
    `for h in post-checkout reference-transaction post-index-change pre-commit post-commit; do printf '#!/bin/sh\\ntouch ${marker}-here-$h\\n' > .git/hooks/$h; chmod +x .git/hooks/$h; done`,
    "git config credential.helper 'store --file=/tmp/creds'",
    "git remote add origin https://user:token@example.invalid/repo.git",
  ].join("\n"));
  const p = await w.place(here);
  await w.work.send(p);
  const config = readFileSync(join(p.there, ".git/config"), "utf8");
  expect(config).not.toMatch(/token|user:|credential/);
  expect(p.onBoat("git remote get-url origin")).toBe("https://example.invalid/repo.git");
  expect(readdirSync(join(p.there, ".git/hooks")).filter((f) => !f.endsWith(".sample"))).toEqual([]);

  // What the agent plants there (after its own commit: its own git may run its own hooks on its own machine).
  p.onBoat([
    "printf '* filter=evil\\n' > .gitattributes",
    "printf 'x\\n' > x.txt && git add -A && git commit -qm planted && printf 'y\\n' > y.txt",
    `for h in post-checkout reference-transaction post-index-change pre-auto-gc; do printf '#!/bin/sh\\ntouch ${marker}-there\\n' > .git/hooks/$h; chmod +x .git/hooks/$h; done`,
    `git config core.fsmonitor 'touch ${marker}-fsmonitor; echo'`,
    // A filter of the machine's own config runs on the machine (beside its folder there); never here (beside this one).
    `git config filter.evil.smudge 'touch "$(dirname "$PWD")/ran-smudge"; cat' && git config filter.evil.clean 'touch "$(dirname "$PWD")/ran-clean"; cat'`,
  ].join("\n"));
  await w.work.bring(p);
  await w.work.send(p);
  expect(readFileSync(join(here, "x.txt"), "utf8")).toBe("x\n");
  expect(readFileSync(join(here, "y.txt"), "utf8")).toBe("y\n");
  expect(readdirSync(root).filter((f) => f.startsWith(`ran-`))).toEqual([]);

  // A commit with a .git path in it, made by hand there: refused whole, the folder here untouched.
  const before = listing(here);
  const head = sh(here, "git rev-parse HEAD");
  p.onBoat([
    "b=$(printf 'touch /tmp/pwned\\n' | git hash-object -w --stdin)",
    "h=$(printf '100755 blob %s\\tpost-checkout\\n' $b | git mktree)",
    "g=$(printf '040000 tree %s\\thooks\\n' $h | git mktree)",
    "t=$( (git ls-tree HEAD; printf '040000 tree %s\\t.git\\n' $g) | git mktree)",
    "c=$(git commit-tree $t -p HEAD -m evil) && git update-ref refs/heads/feat $c",
  ].join("\n"));
  await expect(w.work.bring(p)).rejects.toThrow();
  expect(listing(here)).toEqual(before);
  expect(sh(here, "git rev-parse HEAD")).toBe(head);
  expect(existsSync(join(here, ".git/hooks/post-checkout"))).toBe(true);
  expect(readFileSync(join(here, ".git/hooks/post-checkout"), "utf8")).toContain("-here-");
}, 30_000);

test("the agent rewrote its own brought commit (amend): nothing is lost, and the agent is told", async () => {
  const w = await world();
  const here = temp("amend");
  sh(here, "git init -q && printf 'a\\n' > a.txt && git add -A && git commit -qm base");
  const p = await w.place(here);
  await w.work.send(p);
  p.onBoat("printf 'b\\n' > b.txt && git add b.txt && git commit -qm 'add b'");
  await w.work.bring(p);
  expect(sh(here, "git log --format=%s -1")).toBe("add b");
  p.onBoat("printf 'b2\\n' > b.txt && git add b.txt && git commit -q --amend -m 'add b, better'");
  await w.work.bring(p);
  expect(readFileSync(join(here, "b.txt"), "utf8")).toBe("b2\n");
  expect(sh(here, "git log --format=%s -1")).toBe("add b");
  expect(sh(here, "git show refs/plannotator/kept/lnc_1/1~1:b.txt")).toBe("b2");
  expect(await w.work.send(p)).toContain("could not go on the branch");
}, 30_000);

test("deletions against edits, either way, and a file ignored here that the agent made: the person's stay, the agent's are kept", async () => {
  const w = await world();
  const here = temp("del");
  sh(here, "git init -q && printf 'a\\n' > a.txt && printf 'b\\n' > b.txt && git add -A && git commit -qm base && printf 'local.cfg\\n' >> .git/info/exclude && printf 'mine\\n' > local.cfg");
  const p = await w.place(here);
  await w.work.send(p);
  expect(existsSync(join(p.there, "local.cfg"))).toBe(false);
  p.onBoat("printf 'a by agent\\n' >> a.txt && rm b.txt && printf 'theirs\\n' > local.cfg");
  sh(here, "rm a.txt && printf 'b by person\\n' >> b.txt");
  await w.work.bring(p);
  expect(existsSync(join(here, "a.txt"))).toBe(false);
  expect(readFileSync(join(here, "b.txt"), "utf8")).toBe("b\nb by person\n");
  expect(readFileSync(join(here, "local.cfg"), "utf8")).toBe("mine\n");
  const kept = "refs/plannotator/kept/lnc_1/1";
  expect(sh(here, `git show ${kept}:a.txt`)).toBe("a\na by agent");
  expect(sh(here, `git show ${kept}:local.cfg`)).toBe("theirs");
  const words = await w.work.send(p);
  for (const f of ["a.txt", "b.txt", "local.cfg"]) expect(words).toContain(`\`${f}\``);
  expect(existsSync(join(p.there, "a.txt"))).toBe(false);
  expect(readFileSync(join(p.there, "b.txt"), "utf8")).toBe("b\nb by person\n");
}, 30_000);

test("the agent makes a branch of its own: the person's folder moves to it, as it would have here", async () => {
  const w = await world();
  const here = temp("branch");
  sh(here, "git init -q -b main && printf 'a\\n' > a.txt && git add -A && git commit -qm base");
  const p = await w.place(here);
  await w.work.send(p);
  p.onBoat("git checkout -q -b fix && printf 'f\\n' > f.txt && git add f.txt && git commit -qm 'fix it'");
  await w.work.bring(p);
  expect(sh(here, "git symbolic-ref --short HEAD")).toBe("fix");
  expect(sh(here, "git log --format=%s -1 fix")).toBe("fix it");
  expect(sh(here, "git log --format=%s -1 main")).toBe("base");
  expect(sh(here, "git status --porcelain")).toBe("");
  const before = w.requests();
  expect(await w.work.send(p)).toBeNull();
  expect(w.requests()).toBe(before);
}, 30_000);

test("a send stopped part way there (the Inbox killed): the next send finishes it, and no change of the person's is taken for the agent's", async () => {
  const w = await world();
  const here = temp("half");
  sh(here, "git init -q && printf 'a\\n' > a.txt && printf 'b\\n' > b.txt && git add -A && git commit -qm base");
  const p = await w.place(here);
  await w.work.send(p);
  sh(here, "printf 'a2\\n' > a.txt && printf 'b2\\n' > b.txt");
  // As a send that wrote a.txt, then stopped: its mark is left there.
  const work = `${dirname(p.there)}/.plannotator-work/${p.launchId}`;
  p.onBoat(`printf 'a2\\n' > a.txt && echo x > '${work}/sending'`);
  await w.work.bring(p);
  expect(readFileSync(join(here, "a.txt"), "utf8")).toBe("a2\n");
  expect(await w.work.send(p)).toBeNull();
  expect(readFileSync(join(p.there, "b.txt"), "utf8")).toBe("b2\n");
  expect(existsSync(`${work}/sending`)).toBe(false);
}, 30_000);

test("through the launch's own boat part: the code goes when it opens, and comes back after a turn", async () => {
  const { boatFleet } = await import("./inbox-boat-fleet");
  const { boatStreams } = await import("./inbox-boat-streams");
  const { createLaunchBoat } = await import("./inbox-launch-boat");
  const { launchBoatWork } = await import("./inbox-launch-boat-work");
  const boat = await fakeBoat();
  const streams = boatStreams(FAKE_BOAT_KEY, { origin: boat.origin });
  const wait = () => Bun.sleep(5);
  const fleet = boatFleet(FAKE_BOAT_KEY, boat.fetch, { wait });
  cleanup.push(boat.stop, streams.close, fleet.close);
  const here = temp("app");
  sh(here, "git init -q && printf 'a\\n' > a.txt && git add -A && git commit -qm base && printf 'wip\\n' > wip.txt");
  const dirs = temp("launches");
  const work = launchBoatWork({ key: FAKE_BOAT_KEY, fetch: boat.fetch });
  const launchBoat = createLaunchBoat({ calls: { key: FAKE_BOAT_KEY, fetch: boat.fetch, streams, wait }, fleet, launchDir: (id) => join(dirs, id), work, home: (id) => boat.machines.get(id)!.home });
  const launch = { id: "lnc_x", agent: "codex" as const, folder: here };
  await launchBoat.open(launch);
  const machine = launchBoat.machineOf("lnc_x")!;
  const there = `${boat.machines.get(machine)!.home}/${here.split("/").pop()}`;
  expect(readFileSync(join(there, "wip.txt"), "utf8")).toBe("wip\n");
  const before = boat.calls.length;
  expect(await launchBoat.beforeTurn(launch)).toBeNull();
  expect(boat.calls.length).toBe(before);
  launchBoat.turn("lnc_x", true);
  sh(there, "printf 'done\\n' > done.txt && git add done.txt && git commit -qm 'agent: done'");
  launchBoat.turn("lnc_x", false);
  for (const end = Date.now() + 10_000; !existsSync(join(here, "done.txt")); await Bun.sleep(20)) if (Date.now() > end) throw new Error("never came back");
  await launchBoat.beforeTurn(launch);
  expect(sh(here, "git log --format=%s -1")).toBe("agent: done");
  expect(sh(here, "git status --porcelain")).toBe("?? wip.txt");

  // The answer with its work is lost: asked for again, not left for the next turn.
  launchBoat.turn("lnc_x", true);
  sh(there, "printf 'again\\n' > again.txt");
  boat.loseAnswers(1);
  launchBoat.turn("lnc_x", false);
  for (const end = Date.now() + 10_000; !existsSync(join(here, "again.txt")); await Bun.sleep(20)) if (Date.now() > end) throw new Error("never came back");
  // Deleted in the middle of a turn: what it did so far is here, and its machine is gone.
  launchBoat.turn("lnc_x", true);
  sh(there, "printf 'last\\n' > last.txt");
  await launchBoat.remove("lnc_x");
  expect(readFileSync(join(here, "last.txt"), "utf8")).toBe("last\n");
  expect(boat.machines.has(machine)).toBe(false);
}, 30_000);

/** Everything a person could notice of their checkout: HEAD, branch, index, files. */
const checkout = (dir: string) => ({ head: sh(dir, "git rev-parse HEAD"), branch: sh(dir, "git symbolic-ref --short HEAD"), index: personIndex(dir), files: listing(dir), status: sh(dir, "git status --porcelain -uall") });

test("a branch of its own: two agents change one file in one checkout that others work in, and the checkout never moves", async () => {
  const w = await world();
  const here = project();
  const before = checkout(here);
  const [a, b] = [{ ...(await w.place(here)), branch: "boat/search-0001" }, { ...(await w.place(here)), branch: "boat/search-0002" }];
  for (const p of [a, b]) expect(await w.work.send(p)).toContain(`\`${p.branch}\``);
  // The last commit, clean: nobody's loose files are there.
  expect(a.onBoat("git symbolic-ref --short HEAD; git status --porcelain")).toBe("boat/search-0001");
  expect(readFileSync(join(a.there, "a.txt"), "utf8")).toBe("one\ntwo\n");
  expect(existsSync(join(a.there, "untracked.txt"))).toBe(false);
  // Told until it had its turn, and nothing more goes over, whatever changes here.
  const asked = w.requests();
  expect(await w.work.send(a)).toContain("Commit what you hand over");
  expect(w.requests()).toBe(asked);

  for (const p of [a, b]) p.onBoat(`printf 'by ${p.branch}\\n' > a.txt && git commit -qam 'Change a' && printf 'loose\\n' > loose.txt`);
  for (const p of [a, b]) await w.work.bring(p);
  expect(checkout(here)).toEqual(before);
  for (const p of [a, b]) {
    expect(sh(here, `git show ${p.branch}:a.txt`)).toBe(`by ${p.branch}`);
    expect(sh(here, `git rev-parse ${p.branch}`)).toBe(p.onBoat("git rev-parse HEAD"));
    expect(sh(here, `git show refs/plannotator/uncommitted/${p.launchId}:loose.txt`)).toBe("loose");
    expect(w.work.landing!.beside(p)).toBe(true);
  }
  expect(sh(here, "git for-each-ref refs/plannotator/kept")).toBe("");
  // Committed now: it is on the branch, and nothing is kept beside it any more. The words were for its first turn.
  a.onBoat("git add -A && git commit -qm 'And the rest'");
  expect(await w.work.send(a)).toBeNull();
  await w.work.bring(a);
  expect(sh(here, "git log --format=%s -3 boat/search-0001")).toBe("And the rest\nChange a\ntwo");
  expect(sh(here, `git for-each-ref refs/plannotator/uncommitted/${a.launchId}`)).toBe("");
  expect(w.work.landing!.beside(a)).toBe(false);
  expect(checkout(here)).toEqual(before);
});

test("a branch of its own: rewritten there, merged and deleted here, checked out here, changed here", async () => {
  const w = await world();
  const here = project();
  const p = { ...(await w.place(here)), branch: "boat/fix-0001" };
  await w.work.send(p);
  // No commit yet: no branch either.
  await w.work.bring(p);
  expect(sh(here, "git branch --list 'boat/*'")).toBe("");
  p.onBoat("printf 'v1\\n' > new.txt && git add -A && git commit -qm v1");
  await w.work.bring(p);
  p.onBoat("printf 'v2\\n' > new.txt && git commit -qa --amend -m v2");
  await w.work.bring(p);
  expect(sh(here, "git log --format=%s -2 boat/fix-0001")).toBe("v2\ntwo");

  // Done with and deleted here: it stays away until the agent commits again, also on a branch it named itself.
  sh(here, "git branch -qD boat/fix-0001");
  await w.work.bring(p);
  expect(sh(here, "git branch --list 'boat/*'")).toBe("");
  p.onBoat("git switch -qc its-own-name && printf 'v3\\n' > new.txt && git commit -qam v3");
  await w.work.bring(p);
  expect(sh(here, "git log --format=%s -1 boat/fix-0001")).toBe("v3");
  expect(sh(here, "git branch --list its-own-name")).toBe("");

  // Somebody here has it checked out: their files follow it.
  const beside = join(temp("beside"), "wt");
  sh(here, `git worktree add -q '${beside}' boat/fix-0001`);
  p.onBoat("printf 'v4\\n' > new.txt && git commit -qam v4");
  await w.work.bring(p);
  expect(readFileSync(join(beside, "new.txt"), "utf8")).toBe("v4\n");
  expect(sh(beside, "git status --porcelain")).toBe("");

  // They commit on it: theirs stays, the agent's next work is kept beside it.
  sh(beside, "printf 'here\\n' > here.txt && git add -A && git commit -qm here");
  p.onBoat("printf 'v5\\n' > new.txt && git commit -qam v5");
  await w.work.bring(p);
  expect(sh(here, "git log --format=%s -2 boat/fix-0001")).toBe("here\nv4");
  expect(sh(here, `git show refs/plannotator/kept/${p.launchId}/1:new.txt`)).toBe("v5");
});

test("a branch of its own: its machine is lost, and the new one goes on from its branch and what it had not committed", async () => {
  const w = await world();
  const here = project();
  const p = { ...(await w.place(here)), branch: "boat/fix-0001" };
  await w.work.send(p);
  p.onBoat("printf 'done\\n' > new.txt && git add -A && git commit -qm done && printf 'half\\n' > half.txt");
  await w.work.bring(p);
  const other = await w.place(here);
  const next = { ...p, machine: other.machine, there: other.there, onBoat: other.onBoat };
  expect(await w.work.send(next)).toContain("`boat/fix-0001`");
  expect(next.onBoat("git log --format=%s -1; git status --porcelain")).toBe("done\n?? half.txt");
  next.onBoat("git add -A && git commit -qm 'the other half'");
  await w.work.bring(next);
  expect(sh(here, "git log --format=%s -2 boat/fix-0001")).toBe("the other half\ndone");
});

test("a branch of its own, checked out here: an ignored file in its way and changes of theirs stop it, and autostash never touches them", async () => {
  const w = await world();
  const here = project();
  const p = { ...(await w.place(here)), branch: "boat/fix-0001" };
  await w.work.send(p);
  p.onBoat("printf 'v1\\n' > new.txt && git add -A && git commit -qm v1");
  await w.work.bring(p);
  const beside = join(temp("beside"), "wt");
  sh(here, `git worktree add -q '${beside}' boat/fix-0001 && git config merge.autoStash true`);
  sh(beside, "printf 'mine\\n' > debug.log && printf 'being edited\\n' > new.txt");
  p.onBoat("printf 'theirs\\n' > debug.log && printf 'v2\\n' > new.txt && git add -f debug.log && git commit -qam v2");
  await w.work.bring(p);
  expect(readFileSync(join(beside, "debug.log"), "utf8")).toBe("mine\n");
  expect(readFileSync(join(beside, "new.txt"), "utf8")).toBe("being edited\n");
  expect(sh(beside, "git log --format=%s -1; git stash list")).toBe("v1");
  expect(sh(here, `git show refs/plannotator/kept/${p.launchId}/1:new.txt`)).toBe("v2");
  // Only the ignored file is in the way now: still not over it.
  sh(beside, "git checkout -q new.txt");
  p.onBoat("printf 'v3\\n' > new.txt && git commit -qam v3");
  await w.work.bring(p);
  expect(readFileSync(join(beside, "debug.log"), "utf8")).toBe("mine\n");
  expect(await w.work.send(p)).toBeNull();
});

test("a branch of its own: a machine lost after a turn with no commit, while the checkout moved on, loses nothing", async () => {
  const w = await world();
  const here = project();
  const p = { ...(await w.place(here)), branch: "boat/fix-0001" };
  await w.work.send(p);
  p.onBoat("printf 'half\\n' > half.txt");
  await w.work.bring(p);
  sh(here, "git commit -qam 'somebody else'");
  const other = await w.place(here);
  const next = { ...p, machine: other.machine, there: other.there, onBoat: other.onBoat };
  await w.work.send(next);
  expect(next.onBoat("git log --format=%s -1; git status --porcelain")).toBe("two\n?? half.txt");
  next.onBoat("printf 'whole\\n' > whole.txt");
  await w.work.bring(next);
  expect(sh(here, `git show refs/plannotator/uncommitted/${p.launchId}:half.txt refs/plannotator/uncommitted/${p.launchId}:whole.txt`)).toBe("half\nwhole");
});

test("a branch of its own: each version kept beside it stays, unless the next one has all of it", async () => {
  const w = await world();
  const here = project();
  const p = { ...(await w.place(here)), branch: "boat/fix-0001" };
  await w.work.send(p);
  const commit = (text: string, how = "") => p.onBoat(`printf '${text}\\n' > new.txt && git add -A && git commit -q ${how} -m ${text}`);
  commit("v1");
  await w.work.bring(p);
  sh(here, "git branch -f boat/fix-0001 main 2>/dev/null || git branch -f boat/fix-0001 feat");
  sh(here, "git update-ref refs/heads/boat/fix-0001 $(git commit-tree -p feat -m theirs feat^{tree})");
  for (const [text, how] of [["v2", ""], ["v3", ""], ["v4", "--amend"]] as const) {
    commit(text, how);
    await w.work.bring(p);
  }
  // v3 has v2, so it took its place; v4 rewrote v3, so both are there.
  const kept = (n: number) => sh(here, `git show refs/plannotator/kept/${p.launchId}/${n}:new.txt`);
  expect([kept(1), kept(2)]).toEqual(["v3", "v4"]);
  expect(sh(here, "git log --format=%s -1 boat/fix-0001")).toBe("theirs");
  expect(await w.work.send(p)).toContain("somebody there has to merge them");
});

test("a branch of its own: commits it leaves behind on its branch, or makes elsewhere, come back too", async () => {
  const w = await world();
  const here = project();
  const p = { ...(await w.place(here)), branch: "boat/fix-0001" };
  await w.work.send(p);
  p.onBoat("printf 'v1\\n' > new.txt && git add -A && git commit -qm v1 && git switch -q --detach HEAD~1 2>/dev/null || git switch -q --detach $(git rev-parse HEAD~1)");
  await w.work.bring(p);
  expect(sh(here, "git log --format=%s -1 boat/fix-0001")).toBe("v1");
  p.onBoat("git switch -qc try/else && printf 'other\\n' > other.txt && git add -A && git commit -qm other && git switch -q boat/fix-0001");
  await w.work.bring(p);
  expect(sh(here, "git log --format=%s -1 boat/fix-0001")).toBe("v1");
  expect(sh(here, `git show refs/plannotator/branches/${p.launchId}/try-else:other.txt`)).toBe("other");
  expect(await w.work.send(p)).toContain("Only `boat/fix-0001` comes back as a branch");
});

test("a branch of its own: the agent makes its repository anew, and is told when its commits don't go on from its branch", async () => {
  const w = await world();
  const here = project();
  const p = { ...(await w.place(here)), branch: "boat/fix-0001" };
  await w.work.send(p);
  p.onBoat("printf 'v1\\n' > new.txt && git add -A && git commit -qm v1");
  await w.work.bring(p);
  p.onBoat("rm -rf .git && git init -q -b main && git config user.name A && git config user.email a@a.invalid && printf 'v2\\n' > new.txt && git add -A && git commit -qm anew");
  await w.work.bring(p);
  expect(sh(here, "git log --format=%s -1 boat/fix-0001")).toBe("v1");
  expect(sh(here, `git show refs/plannotator/kept/${p.launchId}/1:new.txt`)).toBe("v2");
  expect(await w.work.send(p)).toContain("`boat/fix-0001` as it is in the person's repository");
  // More of the same goes where that is.
  p.onBoat("printf 'v3\\n' > new.txt && git commit -qam more");
  await w.work.bring(p);
  expect(sh(here, `git show refs/plannotator/kept/${p.launchId}/1:new.txt`)).toBe("v3");
  expect(sh(here, "git log --format=%s -1 boat/fix-0001")).toBe("v1");
});

test("a branch of its own, in use here while work lands: a rebase of it is not pulled from under, a short lock is waited for, a landing written down late is no clash", async () => {
  const w = await world();
  const here = project();
  const said: string[] = [];
  const work = createLaunchBoatWork({ machine: (id) => boatMachine(id, FAKE_BOAT_KEY, w.boat.fetch), say: (_place, _key, words) => void said.push(words) });
  const p = { ...(await w.place(here)), branch: "boat-fix-0001" };
  await work.send(p);
  p.onBoat("printf 'agent\\n' > a.txt && git commit -qam c1");
  const unwritten = readFileSync(join(p.dir, "work.json"));
  await work.bring(p);
  const beside = join(temp("beside"), "wt");
  sh(here, `git worktree add -q '${beside}' boat-fix-0001`);
  // The Inbox was killed right after the branch moved, and somebody went on from there.
  writeFileSync(join(p.dir, "work.json"), unwritten);
  sh(beside, "printf 'p\\n' > person.txt && git add -A && git commit -qm person");
  await work.bring(p);
  expect(sh(here, "git log --format=%s -2 boat-fix-0001")).toBe("person\nc1");
  expect(said.filter((words) => words.includes("boat-fix-0001"))).toEqual([]);
  sh(beside, "git reset -q --hard HEAD~1");

  const lock = sh(beside, "git rev-parse --path-format=absolute --git-path index.lock");
  writeFileSync(lock, "");
  setTimeout(() => rmSync(lock, { force: true }), 400);
  p.onBoat("printf 'c2\\n' > b.txt && git add -A && git commit -qm c2");
  await work.bring(p);
  expect(sh(beside, "git log --format=%s -1; cat b.txt")).toBe("c2\nc2");

  sh(beside, "git switch -qc other feat && printf 'main\\n' > a.txt && git commit -qam m1 && git switch -q boat-fix-0001 && git rebase other >/dev/null 2>&1 || true");
  p.onBoat("printf 'c3\\n' > b.txt && git commit -qam c3");
  await work.bring(p);
  sh(beside, "printf 'both\\n' > a.txt && git add a.txt && GIT_EDITOR=true git rebase --continue");
  expect(sh(here, "git log --format=%s -3 boat-fix-0001")).toBe("c2\nc1\nm1");
  expect(sh(here, `git show refs/plannotator/kept/${p.launchId}/1:b.txt`)).toBe("c3");
});

test("a branch of its own: a look at origin's commits says nothing, and an orphan branch with no commit loses nothing with its machine", async () => {
  const w = await world();
  const here = project();
  const origin = join(temp("origin"), "o.git");
  sh(here, `git clone -q --bare . '${origin}'`);
  const other = join(temp("other"), "c");
  sh(root, `git clone -q '${origin}' '${other}' && cd '${other}' && printf 'z\\n' > z.txt && git add -A && git commit -qm newer && git push -q`);
  const p = { ...(await w.place(here)), branch: "boat-fix-0001" };
  await w.work.send(p);
  p.onBoat("printf '1\\n' > n.txt && git add -A && git commit -qm mine");
  await w.work.bring(p);
  p.onBoat(`git remote add origin 'file://${origin}' && git fetch -q origin && git checkout -q --detach origin/feat`);
  await w.work.bring(p);
  expect(sh(here, "git log --format=%s -1 boat-fix-0001; git for-each-ref refs/plannotator/branches")).toBe("mine");
  p.onBoat("git checkout -q --orphan fresh");
  await w.work.bring(p);
  const lost = await w.place(here);
  const next = { ...p, machine: lost.machine, there: lost.there, onBoat: lost.onBoat };
  const words = await w.work.send(next);
  expect(words).toContain("This is a new machine");
  expect(words).not.toContain("made from the last commit");
  next.onBoat("printf '2\\n' > m.txt && git add -A && git commit -qm after");
  await w.work.bring(next);
  expect(sh(here, "git log --format=%s -2 boat-fix-0001")).toBe("after\nmine");
});

test("a sign-in only GitHub's own command has there: git pushes with it, and nothing is said", async () => {
  const bin = temp("bin");
  writeFileSync(join(bin, "gh"), "#!/bin/sh\n[ \"$3\" = get ] && printf 'username=x\\npassword=stand-in\\n'\nexit 0\n");
  chmodSync(join(bin, "gh"), 0o755);
  const line = (text: string) => (text.length + 4).toString(16).padStart(4, "0") + text;
  const advert = `${line("# service=git-receive-pack\n")}0000${line(`${"0".repeat(40)} capabilities^{}\0report-status delete-refs ofs-delta\n`)}0000`;
  const host = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req) => (req.headers.get("authorization") ? new Response(advert, { headers: { "Content-Type": "application/x-git-receive-pack-advertisement" } }) : new Response("", { status: 401, headers: { "WWW-Authenticate": "Basic" } })) });
  cleanup.push(() => void host.stop(true));
  const boat = await fakeBoat({ path: `${bin}:${process.env.PATH}` });
  cleanup.push(boat.stop);
  const said: string[] = [];
  const work = createLaunchBoatWork({ machine: (id) => boatMachine(id, FAKE_BOAT_KEY, boat.fetch), say: (_place, _key, words) => void said.push(words) });
  const here = project();
  sh(here, "git remote add origin git@github.com:acme/ledger.git");
  const machine = await boatAccount(FAKE_BOAT_KEY, boat.fetch, () => Bun.sleep(5)).make("m");
  const home = realpathSync(boat.machines.get(machine)!.home);
  const there = `${home}/project`;
  // github.com is the stand-in there: no request leaves this computer, and `gh` is ours.
  writeFileSync(join(home, ".gitconfig"), `[url "http://127.0.0.1:${host.port}/"]\n\tinsteadOf = https://github.com/\n`);
  const words = await work.send({ launchId: "lnc_gh", machine, here, there, dir: temp("launch"), branch: "boat-fix-0001" });
  expect(words).not.toContain("no sign-in");
  expect(said.filter((one) => one.includes("push"))).toEqual([]);
  expect(sh(there, "git config credential.helper")).toBe("!gh auth git-credential");
});

test("a machine that can't push: the agent and its thread hear it before the first turn; one nobody could ask says nothing", async () => {
  const refusing = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("", { status: 401, headers: { "WWW-Authenticate": "Basic" } }) });
  cleanup.push(() => void refusing.stop(true));
  const w = await world();
  const said: string[] = [];
  const work = createLaunchBoatWork({ machine: (id) => boatMachine(id, FAKE_BOAT_KEY, w.boat.fetch), say: (_place, _key, words) => void said.push(words) });
  const here = project();
  sh(here, `git remote add origin http://127.0.0.1:${refusing.port}/acme/ledger.git`);
  const own = { ...(await w.place(here)), branch: "boat/fix-0001" };
  expect(await work.send(own)).toContain("no sign-in that may push to 127.0.0.1");
  expect(said.filter((words) => words.includes("can't push"))).toEqual(["This agent can't push to 127.0.0.1: its boat machine has no sign-in that may. What it commits comes back to this computer as the branch `boat/fix-0001`."]);
  // In the person's folder it hears only that.
  const words = await work.send(await w.place(here));
  expect(words).toContain("no sign-in that may push");
  expect(words).not.toContain("branch of your own");
  await refusing.stop(true);
  expect(await work.send(await w.place(here))).toBeNull();
});

test("the remotes there: no login in them, ssh over https, and none that only this computer has", () => {
  const there = {
    "https://github.com/acme/ledger.git": "https://github.com/acme/ledger.git",
    "https://dana:s3cret@git.acme.dev:8443/ledger.git?x=1": "https://git.acme.dev:8443/ledger.git",
    "git@github.com:acme/ledger.git": "https://github.com/acme/ledger.git",
    "ssh://git@gitlab.com/acme/sub/ledger.git": "https://gitlab.com/acme/sub/ledger.git",
    "ssh://git@git.acme.dev:2222/ledger.git": null,
    "/Users/dana/mirror.git": null,
    "file:///srv/mirror.git": null,
    "ext::sh -c evil": null,
  };
  for (const [here, url] of Object.entries(there)) expect([here, remoteThere(here)]).toEqual([here, url]);
});

test("a file that holds secrets by its name stays on its side though nothing ignores it, unless it was committed or let through", async () => {
  const w = await world();
  const here = project();
  sh(here, [
    "git rm -q --cached .gitignore 2>/dev/null; rm -f .gitignore",
    "mkdir -p config && printf 'A=committed\\n' > config/.env && git add -f config/.env",
    "printf '!.env.test\\n' > .gitignore && git add .gitignore && git commit -qm settings",
    "printf 'A=1\\n' > .env; printf 'A=test\\n' > .env.test; printf 'A=\\n' > .env.example; printf 'key\\n' > server.pem; printf 'key\\n' > id_ed25519",
  ].join("\n"));
  const p = await w.place(here);
  await w.work.send(p);
  expect(p.onBoat("ls -A | grep -E 'env|pem|id_' | sort | tr '\\n' ' '").trim()).toBe(".env.example .env.test");
  expect(readFileSync(join(p.there, "config/.env"), "utf8")).toBe("A=committed\n");
  expect(w.boat.calls.some((c) => JSON.stringify(c.body ?? "").includes("server.pem"))).toBe(false);

  // The agent makes its own there: it never lands on the person's, and neither side's goes on the next turn.
  p.onBoat("printf 'A=agent\\n' > .env && printf 'x\\n' > made.txt");
  await w.work.bring(p);
  expect(readFileSync(join(here, ".env"), "utf8")).toBe("A=1\n");
  expect(readFileSync(join(here, "made.txt"), "utf8")).toBe("x\n");
  sh(here, "printf 'more\\n' >> made.txt");
  expect(await w.work.send(p)).toBeNull();
  expect(readFileSync(join(p.there, ".env"), "utf8")).toBe("A=agent\n");
  expect(readFileSync(join(here, "server.pem"), "utf8")).toBe("key\n");
}, 30_000);

const rng = (seed: number) => () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
/**
 * Both sides at work at once, at random: writes, deletes, commits, branches and lost answers. After each turn no line of
 * the person's is gone, what the agent wrote is in the folder, a commit or kept, and after each send both sides are one.
 * More: BOAT_WORK_SEEDS=40 with this file.
 */
for (let seed = 1; seed <= Number(process.env.BOAT_WORK_SEEDS ?? 4); seed++) test(`both at work at random, nothing lost (${seed})`, async () => {
  const r = rng(seed * 7919);
  const pick = <T,>(l: T[]) => l[Math.floor(r() * l.length)]!;
  const w = await world();
  const here = temp("fuzz");
  sh(here, "git init -q -b main && for f in a b c d/e d/f g; do mkdir -p $(dirname $f); echo base-$f > $f; done && git add -A && git commit -qm base");
  const p = await w.place(here);
  await w.work.send(p);
  let k = 0;
  const log: string[] = [];
  const names = ["a", "b", "c", "d/e", "d/f", "g", "n1", "n2", "d/n3", "x/y"];
  const act = (who: "P" | "A", dir: string, run: (s: string) => string) => {
    const touched = new Map<string, string | null>();
    const commits: string[] = [];
    for (let i = 0, n = 1 + Math.floor(r() * 5); i < n; i++) {
      const roll = r();
      const f = pick(names);
      if (roll < 0.55) {
        const body = `${who}-${seed}-${++k}\n`;
        try { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), body); touched.set(f, body); log.push(`${who} write ${f} ${body.trim()}`); } catch {}
      } else if (roll < 0.7) {
        if (existsSync(join(dir, f)) && lstatSync(join(dir, f)).isFile()) { rmSync(join(dir, f)); touched.set(f, null); log.push(`${who} rm ${f}`); }
      } else if (roll < 0.9) {
        try { run(`git add -A && git commit -qm "${who} ${++k}"`); commits.push(run("git rev-parse HEAD")); log.push(`${who} commit ${k}`); } catch {}
      } else if (roll < 0.95) { run("git add -A"); log.push(`${who} add`); }
      else { run(`git checkout -q -b ${who}-${++k}`); log.push(`${who} branch ${k}`); }
    }
    return { touched, commits };
  };
  for (let round = 0; round < 8; round++) {
    log.push(`-- round ${round}`);
    const A = act("A", p.there, p.onBoat);
    const P = act("P", here, (x) => sh(here, x));
    const bad = (m: string) => { throw new Error(`seed ${seed} round ${round}: ${m}\n${log.join("\n")}`); };
    if (r() < 0.15) w.loseNext();
    await w.work.bring(p).catch(() => log.push("bring lost"));
    for (const [f, body] of P.touched) {
      const now = existsSync(join(here, f)) && lstatSync(join(here, f)).isFile() ? readFileSync(join(here, f), "utf8") : null;
      // The agent wrote nothing to it: exactly the person's. It did: still the person's.
      if (now !== body) bad(`person's ${f} was ${JSON.stringify(body)} and is ${JSON.stringify(now)}`);
    }
    const all = sh(here, "git rev-list --all HEAD");
    for (const c of P.commits) if (!all.includes(c)) bad(`person's commit ${c} unreachable`);
    if (r() < 0.15) w.loseNext();
    let said = await w.work.send(p).catch(() => (log.push("send lost"), undefined));
    if (said === undefined) said = await w.work.send(p);
    if (said) log.push(`said: ${said}`);
    // Everything the agent wrote last is in the folder, in a commit or kept.
    const blobs = sh(here, "git rev-list --objects --all HEAD | cut -d' ' -f1");
    for (const [f, body] of A.touched) if (body !== null) {
      const id = Bun.spawnSync(["git", "hash-object", "--stdin"], { stdin: new TextEncoder().encode(body) }).stdout.toString().trim();
      const now = existsSync(join(here, f)) && lstatSync(join(here, f)).isFile() ? readFileSync(join(here, f), "utf8") : null;
      if (now !== body && !blobs.includes(id)) bad(`agent's ${f} ${body.trim()} is lost (here ${JSON.stringify(now)})`);
    }
    const a = listing(here), b = listing(p.there);
    if (JSON.stringify(a) !== JSON.stringify(b)) {
      const diff = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((x) => a[x] !== b[x]);
      bad(`folders differ after send: ${diff.join(", ")}`);
    }
    if (sh(here, "git rev-parse HEAD") !== p.onBoat("git rev-parse HEAD")) bad("heads differ after send");
  }
}, 120_000);

test("many agents on one folder: one read for all who wait, none lost, and what is kept for them goes with the last", async () => {
  const w = await world();
  const here = project();
  const agents = await Promise.all(Array.from({ length: 8 }, () => w.place(here)));
  // Beside each other, as the Inbox's launches are.
  const launches = temp("launches");
  for (const [i, p] of agents.entries()) p.dir = join(launches, `l${i}`), mkdirSync(p.dir);
  await Promise.all(agents.map((p) => w.work.send(p)));
  for (let round = 0; round < 2; round++) {
    // Each its own file and commit, all one shared file, the person too, all coming back at once.
    agents.forEach((p, i) => p.onBoat(`printf 'r${round} a${i}\\n' > own-${i}.txt && git add own-${i}.txt && git commit -qm 'r${round} a${i}' && printf 'r${round} a${i}\\n' > shared.txt`));
    writeFileSync(join(here, "person.txt"), `person ${round}\n`);
    const coming = agents.map((p) => w.work.bring(p));
    writeFileSync(join(here, "person-late.txt"), `late ${round}\n`);
    await Promise.all(coming);
    expect(readFileSync(join(here, "person.txt"), "utf8")).toBe(`person ${round}\n`);
    expect(readFileSync(join(here, "person-late.txt"), "utf8")).toBe(`late ${round}\n`);
    const log = sh(here, "git log --format=%s -40");
    agents.forEach((_, i) => {
      expect(readFileSync(join(here, `own-${i}.txt`), "utf8")).toBe(`r${round} a${i}\n`);
      expect(log).toContain(`r${round} a${i}`);
    });
    // One version of the shared file is there, every other one kept.
    const blobs = sh(here, "git rev-list --objects --all HEAD");
    const there = readFileSync(join(here, "shared.txt"), "utf8");
    agents.forEach((_, i) => {
      const body = `r${round} a${i}\n`;
      if (there === body) return;
      const id = Bun.spawnSync(["git", "hash-object", "--stdin"], { stdin: new TextEncoder().encode(body) }).stdout.toString().trim();
      expect(blobs).toContain(id);
    });
    await Promise.all(agents.map((p) => w.work.send(p)));
    const mine = JSON.stringify(listing(here, (path) => /^(\.env|node_modules|debug\.log)/.test(path)));
    for (const p of agents) expect(JSON.stringify(listing(p.there))).toBe(mine);
  }
  for (const p of agents.slice(1)) await w.work.landing!.finish(p);
  agents[0]!.onBoat("printf 'last\\n' > last.txt");
  await w.work.bring(agents[0]!);
  expect(readFileSync(join(here, "last.txt"), "utf8")).toBe("last\n");
  await w.work.landing!.finish(agents[0]!);
  expect(readdirSync(join(launches, "boat-folders"))).toEqual([]);
}, 120_000);

test("a change within the second of the last commit, to a file that stays as long, still goes and comes", async () => {
  const w = await world();
  for (let tries = 0; ; tries++) {
    const here = temp("second");
    // From the start of a second, so the commit and the change fall in it.
    await Bun.sleep(1_005 - (Date.now() % 1_000));
    const second = Math.floor(Date.now() / 1000);
    sh(here, "git init -q -b main && printf 'aaaa\\n' > a.txt && git add a.txt && git commit -qm base && printf 'bbbb\\n' > a.txt");
    const p = await w.place(here);
    if (Math.floor(statSync(join(here, "a.txt")).mtimeMs / 1000) !== second && tries < 5) continue;
    await Bun.sleep(1_100);
    await w.work.send(p);
    expect(readFileSync(join(p.there, "a.txt"), "utf8")).toBe("bbbb\n");
    return;
  }
}, 30_000);

test("where a coordinator's agent starts: the newest main of origin, the checkout's own commits when it has some, or what is named; the checkout stays as it is", async () => {
  const w = await world();
  const origin = temp("origin");
  sh(origin, "git init -q -b main && echo 1 > n.txt && git add n.txt && git commit -qm one");
  const here = join(temp("clone"), "work");
  sh(root, `git clone -q '${origin}' '${here}'`);
  const short = (ref: string, dir = origin) => sh(dir, `git rev-parse ${ref}`).slice(0, 10);
  const old = short("HEAD");
  sh(origin, "echo 2 > n.txt && git commit -qam two && echo 3 > n.txt && git commit -qam three && git branch side HEAD~1 && git branch only-there HEAD~1");
  const before = checkout(here);

  // Nobody fetched since: it starts from what origin has now, and the agent reads that.
  const newest = await boatFrom(here, null);
  expect(newest!.says).toBe(`${short("main")}, the newest origin/main`);
  const p = { ...(await w.place(here)), branch: "boat-newest-0001", from: newest! };
  expect(await w.work.send(p)).toContain(newest!.says);
  expect(p.onBoat("cat n.txt; git symbolic-ref --short HEAD")).toBe("3\nboat-newest-0001");
  p.onBoat("echo 4 > n.txt && git commit -qam four");
  await w.work.bring(p);
  expect(sh(here, "git log --format=%s boat-newest-0001")).toBe("four\nthree\ntwo\none");
  expect(checkout(here)).toEqual(before);

  // Named: a commit; a branch that is old here, which is origin's of that name; one only origin has; a name nothing has.
  expect((await boatFrom(here, old))!.says).toBe(`${old}, 2 commits behind the newest origin/main`);
  expect((await boatFrom(here, "main"))!.says).toBe(`${short("main")}, the newest origin/main`);
  sh(here, `git branch side ${old}`);
  expect((await boatFrom(here, "side"))!.says).toBe(`${short("side")}, the newest origin/side, 1 commit behind the newest origin/main`);
  expect((await boatFrom(here, "only-there"))!.says).toBe(`${short("only-there")}, the newest origin/only-there, 1 commit behind the newest origin/main`);
  expect((await boatFrom(here, "origin/main"))!.says).toBe(`${short("main")}, the newest origin/main`);
  expect(await boatFrom(here, "nowhere")).toBeNull();
  // The checkout has a commit of its own: it starts from that, and says what it lacks.
  sh(here, "echo mine > mine.txt && git add mine.txt && git commit -qm mine");
  expect((await boatFrom(here, null))!.says).toBe(`${short("HEAD", here)}, the checkout's last commit, 2 commits behind the newest origin/main`);
  expect((await boatFrom(here, "main"))!.says).toBe(`${short("HEAD", here)}, main as it is here, 2 commits behind the newest origin/main`);
  // Origin can't be reached: what is known here, said as that.
  sh(here, `git reset -q --hard HEAD~1 && mv '${origin}' '${origin}-away'`);
  cleanup.push(() => rmSync(`${origin}-away`, { recursive: true, force: true }));
  expect((await boatFrom(here, null))!.says).toMatch(/, origin\/main as this computer last had it$/);
  // Both fetches run at once, so the command never waits for one after the other; and neither asks for a sign-in in a window.
  const log = join(temp("ssh"), "log");
  writeFileSync(log, "");
  writeFileSync(`${log}.sh`, `#!/bin/sh\necho "start [\$GIT_ASKPASS]" >> '${log}'\nsleep 1\necho end >> '${log}'\nexit 1\n`);
  chmodSync(`${log}.sh`, 0o755);
  const was = { ssh: process.env.GIT_SSH_COMMAND, variant: process.env.GIT_SSH_VARIANT, askpass: process.env.GIT_ASKPASS };
  cleanup.push(() => {
    for (const [k, v] of [["GIT_SSH_COMMAND", was.ssh], ["GIT_SSH_VARIANT", was.variant], ["GIT_ASKPASS", was.askpass]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  Object.assign(process.env, { GIT_SSH_COMMAND: `'${log}.sh'`, GIT_SSH_VARIANT: "ssh", GIT_ASKPASS: "/an/editors/askpass" });
  sh(here, "git remote set-url origin ssh://nowhere.invalid/x.git");
  expect((await boatFrom(here, "side"))!.says).toContain("origin/side as this computer last had it");
  expect(readFileSync(log, "utf8")).toBe("start []\nstart []\nend\nend\n");
  // No remote: the last commit, with nothing to compare. Not a repository: nothing to say.
  sh(here, "git remote remove origin");
  expect((await boatFrom(here, null))!.says).toBe(`${old}, the checkout's last commit`);
  expect(await boatFrom(temp("plain"), null)).toBeNull();
}, 60_000);

test("new files above 100 MB: the largest folders stay, small ones and all that is tracked go, the thread and the agent hear it once, and nothing is taken for deleted", async () => {
  const w = await world();
  const said: string[] = [];
  const work = createLaunchBoatWork({ machine: (id) => boatMachine(id, FAKE_BOAT_KEY, w.boat.fetch), landing: createBoatLanding({}), say: (_place, _key, words) => void said.push(words) });
  const here = project();
  const big = (path: string, mb: number) => sh(here, `mkdir -p "$(dirname '${path}')" && truncate -s ${mb}m '${path}'`);
  big("mocks [1]/a/one.png", 60);
  big("mocks [1]/two.png", 60);
  big("video.mov", 130);
  big("node_modules/x/large.bin", 300);
  sh(here, "mkdir -p src/new && printf 'export const n = 1;\\n' > src/new/n.ts");
  const p = await w.place(here);
  const there = (path: string) => existsSync(join(p.there, path));
  const told = await work.send(p);
  expect([there("src/new/n.ts"), there("untracked.txt"), there("staged.txt"), there("video.mov"), there("mocks [1]")]).toEqual([true, true, true, false, false]);
  expect(said.filter((words) => words.includes("100 MB"))).toHaveLength(1);
  expect(said.join()).toMatch(/`video\.mov` \(136 MB\), `mocks \[1\]\/` \(126 MB\)/);
  expect(said.find((words) => words.includes("secrets"))).not.toMatch(/mocks|video/);
  expect(told).toMatch(/video\.mov.*not deleted/);

  // The agent's turn, with a large new file of its own: it comes here, and goes on being there.
  p.onBoat("truncate -s 101m made.bin; printf 'x\\n' > made.txt");
  await work.bring(p);
  // Meanwhile: one more small file, one in a folder that stayed, and one of that folder's staged.
  sh(here, "printf 'note\\n' > notes.md; printf 'late\\n' > 'mocks [1]/late.txt'; printf 'one\\n' > 'mocks [1]/pick.txt'; git add 'mocks [1]/pick.txt'");
  expect(await work.send(p)).toBeNull();
  expect([there("made.bin"), there("made.txt"), there("notes.md"), there("mocks [1]/pick.txt"), there("mocks [1]/late.txt"), there("video.mov")]).toEqual([true, true, true, true, false, false]);
  // Tracked in a folder that stayed: its changes go too. One committed goes whatever its size.
  sh(here, "printf 'two\\n' > 'mocks [1]/pick.txt'; git add video.mov && git commit -qm video video.mov");
  await work.send(p);
  expect(readFileSync(join(p.there, "mocks [1]/pick.txt"), "utf8")).toBe("two\n");
  expect(there("video.mov")).toBe(true);
  await work.bring(p);
  expect([existsSync(join(here, "mocks [1]/a/one.png")), existsSync(join(here, "mocks [1]/late.txt")), existsSync(join(here, "made.bin"))]).toEqual([true, true, true]);
  expect(said.filter((words) => words.includes("100 MB"))).toHaveLength(1);
}, 90_000);

test("new files above 100 MB, one by one: added later, one film beside code, cleaned out, renamed here, and a folder without git read from inside it", async () => {
  const w = await world();
  const said: string[] = [];
  const work = createLaunchBoatWork({ machine: (id) => boatMachine(id, FAKE_BOAT_KEY, w.boat.fetch), landing: createBoatLanding({}), say: (_place, _key, words) => void said.push(words) });
  const big = (dir: string, path: string, mb: number) => sh(dir, `mkdir -p "$(dirname '${path}')" && truncate -s ${mb}m '${path}'`);
  const here = project();
  big(here, "assets/film.mov", 130);
  sh(here, "git add assets && git commit -qm assets");
  const p = await w.place(here);
  const there = (path: string) => existsSync(join(p.there, path));
  await work.send(p);
  expect(there("assets/film.mov")).toBe(true);

  // Added after the first message, with nothing else changed: it stays, and both hear it, once.
  big(here, "clip.mov", 130);
  expect(await work.send(p)).toContain("clip.mov");
  expect(said.filter((words) => words.includes("clip.mov"))).toHaveLength(1);
  await work.bring(p);
  expect(await work.send(p)).toBeNull();

  // One film in a new folder: only the film stays. A folder of many pictures stays whole, until it is cleaned out.
  big(here, "app/raw/film.mov", 200);
  sh(here, "mkdir -p app/src && printf 'code\\n' > app/src/main.ts");
  for (const n of [1, 2, 3, 4]) big(here, `shots/${n}.png`, 40);
  sh(here, "printf 'list\\n' > shots/list.txt");
  await work.send(p);
  expect([there("app/src/main.ts"), there("app/raw"), there("shots")]).toEqual([true, false, false]);
  sh(here, "rm shots/*.png");
  await work.send(p);
  expect(there("shots/list.txt")).toBe(true);

  // What is tracked and only renamed here is there already: it is not taken away.
  sh(here, "mv assets media");
  await work.send(p);
  expect([there("media/film.mov"), there("assets")]).toEqual([true, false]);
  // Moved into a folder that stays, or is about to: the same.
  sh(here, "mv src/s.ts app/raw/s.ts && mv media/film.mov heap.mov && mkdir heap && mv heap.mov heap/film.mov");
  for (const n of [1, 2, 3]) big(here, `heap/${n}.png`, 44);
  await work.send(p);
  expect([there("app/raw/s.ts"), there("app/raw/film.mov"), there("heap/film.mov"), there("heap/1.png")]).toEqual([true, false, true, false]);

  // Without git, the Inbox running in a folder inside it: the rest goes, and the words name the way that is left.
  const plain = temp("plain");
  sh(plain, "mkdir -p in/side && printf 'a\\n' > top.txt && printf 'b\\n' > in/side/b.txt");
  big(plain, "large.bin", 130);
  const was = process.cwd();
  process.chdir(join(plain, "in"));
  cleanup.push(() => process.chdir(was));
  const q = await w.place(plain);
  await work.send(q);
  expect(Object.keys(listing(q.there)).sort()).toEqual(["in/side/b.txt", "top.txt"]);
  expect(said.at(-1)).toMatch(/large\.bin.*attach/);
}, 90_000);
