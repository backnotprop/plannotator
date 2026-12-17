/** The candidate channel (update-channel.ts) against a fake release feed: never GitHub, never a real install or Inbox. */
import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isNewerStableVersion, isUpdatableVersion } from "@plannotator/shared/update-check";
import { runChannelCommand, type ChannelDeps } from "./update-channel";

const API = "http://127.0.0.1:9/repos/acme/plannotator/releases/latest";
const ASSET = "plannotator-darwin-arm64";
const scratch: string[] = [];
afterEach(() => scratch.splice(0));

function feed(files: Record<string, string>, releases: { tag: string; prerelease: boolean; badSum?: boolean }[]) {
  const asJson = (r: (typeof releases)[number]) => ({
    tag_name: r.tag,
    prerelease: r.prerelease,
    draft: false,
    assets: [ASSET, `${ASSET}.sha256`].map((name) => ({ name, browser_download_url: `http://127.0.0.1:9/dl/${r.tag}/${name}` })),
  });
  for (const r of releases) {
    const body = `binary ${r.tag}`;
    files[`/dl/${r.tag}/${ASSET}`] = body;
    files[`/dl/${r.tag}/${ASSET}.sha256`] = `${createHash("sha256").update(r.badSum ? "other" : body).digest("hex")}  ${ASSET}\n`;
  }
  const asked: string[] = [];
  const fetchImpl = (async (input: string | URL) => {
    const url = new URL(String(input));
    asked.push(url.pathname + url.search);
    const p = url.pathname;
    if (p.endsWith("/releases/latest")) return Response.json(asJson(releases.find((r) => !r.prerelease)!));
    if (p.endsWith("/releases")) return Response.json(releases.map(asJson));
    const tag = /\/releases\/tags\/(.+)$/.exec(p)?.[1];
    if (tag) {
      const r = releases.find((x) => x.tag === tag);
      return r ? Response.json(asJson(r)) : new Response("", { status: 404 });
    }
    return p in files ? new Response(files[p]) : new Response("", { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, asked };
}

function world(current: string) {
  const root = mkdtempSync(join(tmpdir(), "cand-channel-"));
  scratch.push(root);
  const dataDir = join(root, "data");
  mkdirSync(join(dataDir, "inbox", "projects", "harbor"), { recursive: true });
  writeFileSync(join(dataDir, "inbox", "projects", "harbor", "messages.jsonl"), '{"v":1,"seq":1}\n');
  writeFileSync(join(dataDir, "config.json"), '{"inboxTextSize":14}\n');
  const bin = join(root, "bin", "plannotator");
  mkdirSync(join(root, "bin"));
  writeFileSync(bin, `binary ${current}`);
  const lines: string[] = [];
  const restarts: string[] = [];
  let t = Date.UTC(2026, 11, 17, 12);
  const deps = (fetchImpl: typeof fetch): ChannelDeps => ({
    currentVersion: current,
    dataDir,
    out: (s) => lines.push(s),
    err: (s) => lines.push(`ERR ${s}`),
    env: { PLANNOTATOR_UPDATE_API_URL: API },
    platform: "darwin",
    arch: "arm64",
    now: () => (t += 60_000),
    execPath: bin,
    fetchImpl,
    restartInbox: async (d) => (restarts.push(d), true),
  });
  return { dataDir, bin, lines, restarts, deps };
}

describe("candidate channel", () => {
  test("--candidate takes the newest candidate, backs the data up first, swaps the binary and restarts the Inbox", async () => {
    const w = world("0.29.44");
    const f = feed({}, [{ tag: "v0.29.45-rc.2", prerelease: true }, { tag: "v0.29.45-rc.1", prerelease: true }, { tag: "v0.29.44", prerelease: false }]);
    expect(await runChannelCommand(["--candidate"], w.deps(f.fetchImpl))).toBe(0);
    expect(readFileSync(w.bin, "utf8")).toBe("binary v0.29.45-rc.2");
    const [backup] = readdirSync(join(w.dataDir, "backups"));
    expect(readFileSync(join(w.dataDir, "backups", backup!, "inbox", "projects", "harbor", "messages.jsonl"), "utf8")).toBe('{"v":1,"seq":1}\n');
    expect(w.restarts).toEqual([w.dataDir]);
    // And back: the latest release, no new backup.
    expect(await runChannelCommand(["--release"], { ...w.deps(f.fetchImpl), currentVersion: "0.29.45-rc.2" })).toBe(0);
    expect(readFileSync(w.bin, "utf8")).toBe("binary v0.29.44");
    expect(readdirSync(join(w.dataDir, "backups"))).toHaveLength(1);
  });

  test("a download that does not match its checksum leaves the binary and the data alone", async () => {
    const w = world("0.29.44");
    const f = feed({}, [{ tag: "v0.29.45-rc.1", prerelease: true, badSum: true }, { tag: "v0.29.44", prerelease: false }]);
    expect(await runChannelCommand(["--candidate", "v0.29.45-rc.1"], w.deps(f.fetchImpl))).toBe(1);
    expect(readFileSync(w.bin, "utf8")).toBe("binary 0.29.44");
    expect(existsSync(join(w.dataDir, "backups"))).toBe(false);
    expect(w.restarts).toEqual([]);
  });

  test("only the newest 3 backups are kept, and --restore puts the newest back, keeping what it replaced", async () => {
    const w = world("0.29.44");
    const f = feed({}, ["1", "2", "3", "4"].map((n) => ({ tag: `v0.29.45-rc.${n}`, prerelease: true })).concat([{ tag: "v0.29.44", prerelease: false }]));
    for (const n of ["1", "2", "3", "4"]) {
      writeFileSync(join(w.dataDir, "config.json"), `{"before":"rc.${n}"}\n`);
      expect(await runChannelCommand(["--candidate", `v0.29.45-rc.${n}`], w.deps(f.fetchImpl))).toBe(0);
    }
    expect(readdirSync(join(w.dataDir, "backups"))).toHaveLength(3);
    writeFileSync(join(w.dataDir, "config.json"), '{"broken":true}\n');
    expect(await runChannelCommand(["--restore"], w.deps(f.fetchImpl))).toBe(0);
    expect(readFileSync(join(w.dataDir, "config.json"), "utf8")).toBe('{"before":"rc.4"}\n');
    const aside = readdirSync(join(w.dataDir, "backups")).find((n) => n.startsWith("replaced-"))!;
    expect(readFileSync(join(w.dataDir, "backups", aside, "config.json"), "utf8")).toBe('{"broken":true}\n');
  });

  test("a candidate updates like a release: its own release is newer, an older one is not", () => {
    expect(isUpdatableVersion("0.29.45-rc.1")).toBe(true);
    expect(isNewerStableVersion("0.29.45", "0.29.45-rc.1")).toBe(true);
    expect(isNewerStableVersion("0.29.46", "0.29.45-rc.1")).toBe(true);
    expect(isNewerStableVersion("0.29.44", "0.29.45-rc.1")).toBe(false);
  });
});
