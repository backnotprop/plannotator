/**
 * The candidate channel (update-channel.ts) against a fake release feed and a stand-in for the Inbox's stop and
 * start: never GitHub, never a real install or Inbox. The real stop and start are proven on a sandboxed Inbox
 * (the switch proof in the PR).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isNewerStableVersion } from "@plannotator/shared/update-check";
import { runChannelCommand, type ChannelDeps } from "./update-channel";
import { CANDIDATE_BACKUPS_KEPT, listBackups } from "./update-channel-data";

const API = "http://127.0.0.1:9/repos/acme/plannotator/releases/latest";
const ASSET = "plannotator-darwin-arm64";
const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type Feed = { tag: string; prerelease: boolean; badSum?: boolean; broken?: boolean }[];
function feed(releases: Feed): typeof fetch {
  const files: Record<string, string> = {};
  const asJson = (r: Feed[number]) => ({
    tag_name: r.tag,
    prerelease: r.prerelease,
    draft: false,
    assets: [ASSET, `${ASSET}.sha256`].map((name) => ({ name, browser_download_url: `http://127.0.0.1:9/dl/${r.tag}/${name}` })),
  });
  for (const r of releases) {
    const body = `binary ${r.tag.slice(1)}${r.broken ? " broken" : ""}`;
    files[`/dl/${r.tag}/${ASSET}`] = body;
    files[`/dl/${r.tag}/${ASSET}.sha256`] = `${createHash("sha256").update(r.badSum ? "other" : body).digest("hex")}  ${ASSET}\n`;
  }
  return (async (input: string | URL) => {
    const p = new URL(String(input)).pathname;
    if (p.endsWith("/releases/latest")) return Response.json(asJson(releases.find((r) => !r.prerelease)!));
    if (p.endsWith("/releases")) return Response.json(releases.map(asJson));
    const tag = /\/releases\/tags\/(.+)$/.exec(p)?.[1];
    if (tag) {
      const r = releases.find((x) => x.tag === tag);
      return r ? Response.json(asJson(r)) : new Response("", { status: 404 });
    }
    return p in files ? new Response(files[p]) : new Response("", { status: 404 });
  }) as typeof fetch;
}

/** A data folder, the install script's binary in a scratch home, and an Inbox stand-in that runs whatever binary is on disk. */
function world(current: string, releases: Feed) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cand-channel-")));
  scratch.push(root);
  const home = join(root, "home");
  const dataDir = join(root, "data");
  mkdirSync(join(dataDir, "inbox", "projects", "harbor"), { recursive: true, mode: 0o700 });
  writeFileSync(join(dataDir, "inbox", "projects", "harbor", "messages.jsonl"), '{"v":1,"seq":1}\n');
  writeFileSync(join(dataDir, "inbox", "inbox.json"), '{"pid":1}\n');
  writeFileSync(join(dataDir, "config.json"), '{"inboxTextSize":14}\n');
  const bin = join(home, ".local", "bin", "plannotator");
  mkdirSync(join(home, ".local", "bin"), { recursive: true });
  writeFileSync(bin, `binary ${current}`);
  const inbox = { running: true, stopFails: false, starts: [] as string[] };
  const lines: string[] = [];
  let t = Date.UTC(2026, 11, 17, 12);
  const deps = (over: Partial<ChannelDeps> = {}): ChannelDeps => ({
    currentVersion: current,
    dataDir,
    out: (s) => lines.push(s),
    err: (s) => lines.push(`ERR ${s}`),
    env: { PLANNOTATOR_UPDATE_API_URL: API, HOME: home },
    platform: "darwin",
    arch: "arm64",
    now: () => (t += 60_000),
    execPath: bin,
    fetchImpl: feed(releases),
    probe: (file) => {
      const body = readFileSync(file, "utf8");
      return body.includes("broken") ? null : `plannotator ${body.replace("binary ", "")}`;
    },
    whileStopped: async (_dir, work, options = {}) => {
      if (inbox.stopFails) return { ok: false, line: "The Plannotator Inbox (pid 42) is still running after SIGTERM and SIGKILL." };
      const wasRunning = inbox.running;
      inbox.running = false;
      const value = await work(() => {});
      const none = { ok: true as const, value, wasRunning, tailscale: false, started: null, startError: null };
      if (!(options.start ?? wasRunning)) return none;
      const version = readFileSync(bin, "utf8").replace("binary ", "");
      inbox.starts.push(version);
      if (version.includes("broken")) return { ...none, startError: "The Plannotator Inbox did not start" };
      inbox.running = true;
      return { ...none, started: { version } as never };
    },
    ...over,
  });
  const data = () => readFileSync(join(dataDir, "inbox", "projects", "harbor", "messages.jsonl"), "utf8") + readFileSync(join(dataDir, "config.json"), "utf8");
  return { root, home, dataDir, bin, lines, inbox, deps, data, binary: () => readFileSync(bin, "utf8") };
}

const RELEASES: Feed = [
  { tag: "v0.29.45-rc.1", prerelease: true },
  { tag: "v0.29.45-rc.2", prerelease: true },
  { tag: "v0.29.44", prerelease: false },
  { tag: "v0.29.44-rc.1", prerelease: true },
];

describe("candidate channel", () => {
  test("release -> newest candidate -> release: backs up first, keeps the previous binary, restarts on each", async () => {
    const w = world("0.29.44", RELEASES);
    expect(await runChannelCommand(["--candidate"], w.deps())).toBe(0);
    expect(w.binary()).toBe("binary 0.29.45-rc.2");
    expect(readFileSync(`${w.bin}.previous`, "utf8")).toBe("binary 0.29.44");
    const [first] = listBackups(w.dataDir);
    expect(first!.version).toBe("0.29.44");
    expect(readFileSync(join(w.dataDir, "backups", first!.name, "inbox", "projects", "harbor", "messages.jsonl"), "utf8")).toBe('{"v":1,"seq":1}\n');
    // The run record is a fact about one run, never data.
    expect(existsSync(join(w.dataDir, "backups", first!.name, "inbox", "inbox.json"))).toBe(false);
    writeFileSync(join(w.dataDir, "config.json"), '{"written":"by the candidate"}\n');
    expect(await runChannelCommand(["--release"], { ...w.deps(), currentVersion: "0.29.45-rc.2" })).toBe(0);
    expect(w.binary()).toBe("binary 0.29.44");
    expect(w.inbox.starts).toEqual(["0.29.45-rc.2", "0.29.44"]);
    // The way back keeps the candidate's data; the release-written backup is the default restore.
    expect(readFileSync(join(w.dataDir, "config.json"), "utf8")).toBe('{"written":"by the candidate"}\n');
    expect(await runChannelCommand(["--restore"], w.deps())).toBe(0);
    expect(readFileSync(join(w.dataDir, "config.json"), "utf8")).toBe('{"inboxTextSize":14}\n');
    expect(w.lines.at(-1)).toContain(first!.name);
    const replaced = listBackups(w.dataDir).find((b) => b.replaced)!;
    expect(readFileSync(join(w.dataDir, "backups", replaced.name, "config.json"), "utf8")).toBe('{"written":"by the candidate"}\n');
    // What a restore replaced can itself be put back.
    expect(await runChannelCommand(["--restore", replaced.name], w.deps())).toBe(0);
    expect(readFileSync(join(w.dataDir, "config.json"), "utf8")).toBe('{"written":"by the candidate"}\n');
  });

  test("refusals change nothing: a release tag, an older candidate, a bad checksum, a binary that does not run, a failed stop", async () => {
    const releases: Feed = [...RELEASES, { tag: "v0.29.46-rc.1", prerelease: true, badSum: true }, { tag: "v0.29.47-rc.1", prerelease: true, broken: true }];
    const w = world("0.29.44", releases);
    const tries: [string[], Partial<ChannelDeps>][] = [
      [["--candidate", "v0.29.44"], {}],
      [["--candidate", "v0.29.44-rc.1"], {}],
      [["--candidate", "v0.29.45-rc.1"], { currentVersion: "0.29.45-rc.2" }],
      [["--candidate", "v0.29.46-rc.1"], {}],
      [["--candidate", "v0.29.47-rc.1"], {}],
    ];
    for (const [args, over] of tries) expect(await runChannelCommand(args, w.deps(over))).toBe(1);
    w.inbox.stopFails = true;
    expect(await runChannelCommand(["--candidate", "v0.29.45-rc.1"], w.deps())).toBe(1);
    expect(await runChannelCommand(["--restore", "anything"], w.deps())).toBe(1);
    expect(w.binary()).toBe("binary 0.29.44");
    expect(existsSync(`${w.bin}.previous`)).toBe(false);
    expect(listBackups(w.dataDir)).toEqual([]);
    expect(readdirSync(join(w.home, ".local", "bin"))).toEqual(["plannotator"]);
    expect(w.inbox.starts).toEqual([]);
  });

  test("restore is refused while the Inbox cannot be stopped, and the data stays", async () => {
    const w = world("0.29.44", RELEASES);
    expect(await runChannelCommand(["--candidate"], w.deps())).toBe(0);
    writeFileSync(join(w.dataDir, "config.json"), '{"live":true}\n');
    w.inbox.stopFails = true;
    expect(await runChannelCommand(["--restore"], { ...w.deps(), currentVersion: "0.29.45-rc.2" })).toBe(1);
    expect(readFileSync(join(w.dataDir, "config.json"), "utf8")).toBe('{"live":true}\n');
    expect(listBackups(w.dataDir).some((b) => b.replaced)).toBe(false);
  });

  test("a development build or a copy the install script did not install never switches", async () => {
    const w = world("0.29.44", RELEASES);
    expect(await runChannelCommand(["--candidate"], w.deps({ currentVersion: undefined }))).toBe(1);
    expect(await runChannelCommand(["--candidate"], w.deps({ currentVersion: "dev" }))).toBe(1);
    const elsewhere = join(w.root, "elsewhere");
    writeFileSync(elsewhere, "binary 0.29.44");
    expect(await runChannelCommand(["--candidate"], w.deps({ execPath: elsewhere }))).toBe(1);
    expect(await runChannelCommand(["--restore"], w.deps({ currentVersion: "dev" }))).toBe(1);
    expect(w.binary()).toBe("binary 0.29.44");
    expect(readFileSync(elsewhere, "utf8")).toBe("binary 0.29.44");
    expect(listBackups(w.dataDir)).toEqual([]);
  });

  test("a backup that fails partway leaves no backup, the binary and the data untouched, and the Inbox started again", async () => {
    const w = world("0.29.44", RELEASES);
    let copied = 0;
    const copyFile = (from: string, to: string) => {
      if (++copied === 2) throw new Error("ENOSPC: no space left on device");
      writeFileSync(to, readFileSync(from));
    };
    const before = w.data();
    expect(await runChannelCommand(["--candidate"], w.deps({ copyFile }))).toBe(1);
    expect(w.binary()).toBe("binary 0.29.44");
    expect(w.data()).toBe(before);
    expect(readdirSync(join(w.dataDir, "backups"))).toEqual([]);
    expect(w.inbox.running).toBe(true);
    expect(readdirSync(join(w.home, ".local", "bin"))).toEqual(["plannotator"]);
  });

  test("a candidate that does not start puts the old binary and data back and starts the Inbox on them", async () => {
    const w = world("0.29.44", RELEASES);
    const before = w.data();
    // It runs --version but the Inbox does not start on it.
    const probe = (file: string) => `plannotator ${readFileSync(file, "utf8").replace("binary ", "")}`;
    const whileStopped = w.deps().whileStopped!;
    let first = true;
    const flaky: ChannelDeps["whileStopped"] = async (dir, work, options) => {
      const run = await whileStopped(dir, async (keepFresh) => {
        const value = await work(keepFresh);
        if (first) writeFileSync(join(w.dataDir, "config.json"), '{"touched":"by the failed start"}\n');
        return value;
      }, options);
      if (first && run.ok) {
        first = false;
        return { ...run, started: null, startError: "The Plannotator Inbox did not start" };
      }
      return run;
    };
    expect(await runChannelCommand(["--candidate"], w.deps({ probe, whileStopped: flaky }))).toBe(1);
    expect(w.binary()).toBe("binary 0.29.44");
    expect(w.data()).toBe(before);
    expect(w.inbox.running).toBe(true);
    expect(w.lines.at(-1)).toContain("0.29.44 and its data are back");
  });

  test("a put-back whose data restore fails says the release runs on the candidate's data, and how to restore the backup", async () => {
    const w = world("0.29.44", RELEASES);
    const probe = (file: string) => `plannotator ${readFileSync(file, "utf8").replace("binary ", "")}`;
    const whileStopped = w.deps().whileStopped!;
    let first = true;
    const flaky: ChannelDeps["whileStopped"] = async (dir, work, options) => {
      if (!first) {
        // The candidate wrote a seq no reader can count with: the restore stops before it changes anything.
        writeFileSync(join(w.dataDir, "inbox", "projects", "harbor", "messages.jsonl"), '{"v":1,"seq":1}\n{"v":1,"seq":99999999999999999999}\n');
        return whileStopped(dir, work, options);
      }
      first = false;
      const run = await whileStopped(dir, work, options);
      return run.ok ? { ...run, started: null, startError: "The Plannotator Inbox did not start" } : run;
    };
    expect(await runChannelCommand(["--candidate"], w.deps({ probe, whileStopped: flaky }))).toBe(1);
    expect(w.binary()).toBe("binary 0.29.44");
    expect(w.data()).toContain("99999999999999999999");
    expect(w.inbox.starts.at(-1)).toBe("0.29.44");
    const said = w.lines.at(-1)!;
    const backup = listBackups(w.dataDir).find((b) => !b.replaced)!.name;
    expect(said).toContain("the candidate's data was kept and 0.29.44 is running on it");
    expect(said).toContain(`plannotator update --restore ${backup}`);
    expect(said).not.toContain("are back");
  });

  test("pruning keeps the newest backup a release wrote, however many candidate hops follow", async () => {
    const hops = ["1", "2", "3", "4", "5"].map((n) => ({ tag: `v0.29.45-rc.${n}`, prerelease: true }));
    const w = world("0.29.44", [...hops, { tag: "v0.29.44", prerelease: false }]);
    let current = "0.29.44";
    for (const n of ["1", "2", "3", "4", "5"]) {
      expect(await runChannelCommand(["--candidate", `v0.29.45-rc.${n}`], w.deps({ currentVersion: current }))).toBe(0);
      current = `0.29.45-rc.${n}`;
    }
    const kept = listBackups(w.dataDir);
    expect(kept.map((b) => b.version)).toEqual(["0.29.44", "0.29.45-rc.2", "0.29.45-rc.3", "0.29.45-rc.4"]);
    expect(kept).toHaveLength(CANDIDATE_BACKUPS_KEPT + 1);
  });

  test("a backup and a restore keep symlinks as symlinks (dangling ones too) and keep modes", async () => {
    const w = world("0.29.44", RELEASES);
    mkdirSync(join(w.dataDir, "inbox", "secrets"), { mode: 0o700 });
    chmodSync(join(w.dataDir, "inbox", "secrets"), 0o700);
    writeFileSync(join(w.dataDir, "inbox", "secrets", "key"), "k", { mode: 0o600 });
    chmodSync(join(w.dataDir, "inbox", "secrets", "key"), 0o600);
    mkdirSync(join(w.dataDir, "inbox", "router-workspace"));
    symlinkSync("../../shared/CLAUDE.md", join(w.dataDir, "inbox", "router-workspace", "CLAUDE.md"));
    expect(await runChannelCommand(["--candidate"], w.deps())).toBe(0);
    rmSync(join(w.dataDir, "inbox", "secrets"), { recursive: true });
    expect(await runChannelCommand(["--restore"], { ...w.deps(), currentVersion: "0.29.45-rc.2" })).toBe(0);
    for (const dir of [join(w.dataDir, "inbox"), join(w.dataDir, "backups", listBackups(w.dataDir)[0]!.name, "inbox")]) {
      expect(statSync(join(dir, "secrets")).mode & 0o777).toBe(0o700);
      expect(statSync(join(dir, "secrets", "key")).mode & 0o777).toBe(0o600);
      expect(lstatSync(join(dir, "router-workspace", "CLAUDE.md")).isSymbolicLink()).toBe(true);
      expect(readlinkSync(join(dir, "router-workspace", "CLAUDE.md"))).toBe("../../shared/CLAUDE.md");
    }
    expect(readdirSync(w.dataDir).filter((n) => n.startsWith("."))).toEqual([]);
  });

  test("a restore never rolls back agents' accounts and sessions, and never backs them up", async () => {
    const w = world("0.29.44", RELEASES);
    const agentFiles = [join("accounts", "codex", "acc-1", "auth.json"), join("sessions", "4242.json"), join("claude-code-mod", "ses-1", "state.json")];
    for (const rel of agentFiles) {
      mkdirSync(join(w.dataDir, rel, ".."), { recursive: true });
      writeFileSync(join(w.dataDir, rel), "before the switch");
    }
    expect(await runChannelCommand(["--candidate"], w.deps())).toBe(0);
    const [backup] = listBackups(w.dataDir);
    expect(readdirSync(join(w.dataDir, "backups", backup!.name)).sort()).toEqual(["config.json", "inbox"]);
    // A refresh token rotates and sessions write while on the candidate.
    for (const rel of agentFiles) writeFileSync(join(w.dataDir, rel), "rotated on the candidate");
    writeFileSync(join(w.dataDir, "config.json"), '{"written":"by the candidate"}\n');
    expect(await runChannelCommand(["--restore"], { ...w.deps(), currentVersion: "0.29.45-rc.2" })).toBe(0);
    expect(readFileSync(join(w.dataDir, "config.json"), "utf8")).toBe('{"inboxTextSize":14}\n');
    for (const rel of agentFiles) expect(readFileSync(join(w.dataDir, rel), "utf8")).toBe("rotated on the candidate");
  });

  test("backups a restore replaced are kept apart: they never push out a switch's backups", async () => {
    const w = world("0.29.44", RELEASES);
    expect(await runChannelCommand(["--candidate", "v0.29.45-rc.1"], w.deps())).toBe(0);
    expect(await runChannelCommand(["--candidate", "v0.29.45-rc.2"], w.deps({ currentVersion: "0.29.45-rc.1" }))).toBe(0);
    for (let i = 0; i < 4; i++) expect(await runChannelCommand(["--restore", listBackups(w.dataDir).find((b) => !b.replaced)!.name], w.deps({ currentVersion: "0.29.45-rc.2" }))).toBe(0);
    const kept = listBackups(w.dataDir);
    expect(kept.filter((b) => !b.replaced).map((b) => b.version)).toEqual(["0.29.44", "0.29.45-rc.1"]);
    expect(kept.filter((b) => b.replaced)).toHaveLength(CANDIDATE_BACKUPS_KEPT);
  });

  test("a candidate is older than its release: X.Y.Z and newer are offered, never an older one", () => {
    expect(isNewerStableVersion("0.29.45", "0.29.45-rc.1")).toBe(true);
    expect(isNewerStableVersion("0.29.44", "0.29.45-rc.1")).toBe(false);
  });
});
