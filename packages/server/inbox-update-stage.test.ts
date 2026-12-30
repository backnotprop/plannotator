/**
 * The Inbox's half of background staging (owner's pick: "Download in the
 * background, restart when you press"): when it starts a stager, what the
 * button says once a stage is complete, and the stage applied on the next
 * start when the person never pressed. The stager and install.sh's use of a
 * stage are proved in update-prepare.test.ts; here the stager and the
 * installer are fakes, and the data dir is a temp folder.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readUpdateState, writeUpdateState } from "@plannotator/shared/update-check";
import { autoUpdatePaths, type InstallerLaunch } from "./auto-update";
import { createInboxUpdates, type InboxUpdates } from "./inbox-updates";
import { stagedRoot } from "./update-stage";

let dataDir: string;
let saved: Record<string, string | undefined>;
let launches: InstallerLaunch[];
let stagers: string[];
let restarts: number;
let diskVersion: string;
let binary: string;
const made: InboxUpdates[] = [];

beforeEach(() => {
  dataDir = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-stage-")));
  saved = { data: process.env.PLANNOTATOR_DATA_DIR, check: process.env.PLANNOTATOR_UPDATE_CHECK };
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  delete process.env.PLANNOTATOR_UPDATE_CHECK;
  launches = [];
  stagers = [];
  restarts = 0;
  diskVersion = "0.30.1";
  binary = join(dataDir, "plannotator-bin");
  writeFileSync(binary, "old");
});

afterEach(() => {
  for (const u of made.splice(0)) u.stop();
  if (saved.data === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
  else process.env.PLANNOTATOR_DATA_DIR = saved.data;
  if (saved.check === undefined) delete process.env.PLANNOTATOR_UPDATE_CHECK;
  else process.env.PLANNOTATOR_UPDATE_CHECK = saved.check;
  rmSync(dataDir, { recursive: true, force: true });
});

const knowRelease = (version: string) => writeUpdateState({ latestRelease: { tag: `v${version}`, fetchedAt: Date.now() }, releaseCheck: { attemptedAt: Date.now() } }, dataDir);

/** A complete stage, as update-stage.ts leaves one. */
function writeStage(version: string) {
  const dir = join(stagedRoot(dataDir), version);
  mkdirSync(dir, { recursive: true });
  const bin = `#!/bin/sh\necho plannotator ${version}\n`;
  writeFileSync(join(dir, "plannotator"), bin, { mode: 0o755 });
  writeFileSync(join(dir, "install.sh"), "#!/bin/bash\n");
  writeFileSync(join(dir, "expected-sha256"), "x");
  const sha256 = createHash("sha256").update(bin).digest("hex");
  writeFileSync(join(dir, "staged.json"), JSON.stringify({ version, asset: "plannotator-x", sha256, size: bin.length, stagedAt: Date.now(), scriptChecksPin: true }));
}

function make(options: { platform?: NodeJS.Platform; managed?: boolean } = {}) {
  const u = createInboxUpdates({
    dataDir,
    version: "0.30.1",
    binaryPath: binary,
    healthTickMs: 60_000,
    // No network: the release this machine knows is what the test wrote.
    fetchReleasePage: async () => ({ ok: false, error: "offline" }),
    fetchRelease: async () => ({ ok: false, error: "offline" }),
    probeVersion: async () => diskVersion,
    isManaged: () => options.managed ?? true,
    listSessions: () => [],
    platform: options.platform ?? "darwin",
    launchInstaller: (launch) => {
      launches.push(launch);
    },
    startStager: (version) => {
      stagers.push(version);
    },
    onChange: () => {},
    onRestartWanted: () => {
      restarts++;
    },
  });
  made.push(u);
  return u;
}

const settle = () => Bun.sleep(80);

describe("background staging", () => {
  test("a newer release starts one background download; never with update checks off, on Windows, or for a copy the script does not own", async () => {
    knowRelease("0.30.2");
    make().start();
    await settle();
    expect(stagers).toEqual(["0.30.2"]);

    for (const options of [{ platform: "win32" as const }, { managed: false }]) {
      stagers = [];
      make(options).start();
      await settle();
      expect(stagers).toEqual([]);
    }

    stagers = [];
    process.env.PLANNOTATOR_UPDATE_CHECK = "0";
    make().start();
    await settle();
    expect(stagers).toEqual([]);
  });

  test("a complete stage: the button says so, nothing is downloaded again; an older stage is removed once a newer release is known", async () => {
    knowRelease("0.30.2");
    const v = make();
    v.start();
    await settle();
    expect(v.current()).toMatchObject({ state: "available", version: "0.30.2" });
    expect(v.current()?.staged).toBeUndefined();
    stagers = [];
    writeStage("0.30.2");
    v.nudge();
    await settle();
    expect(v.current()).toMatchObject({ state: "available", version: "0.30.2", staged: true });
    expect(stagers).toEqual([]);
    expect(launches).toEqual([]);
    knowRelease("0.30.3");
    v.refresh();
    expect(v.current()).toMatchObject({ state: "available", version: "0.30.3" });
    expect(v.current()?.staged).toBeUndefined();
    v.nudge();
    await settle();
    expect(existsSync(join(stagedRoot(dataDir), "0.30.2"))).toBe(false);
    expect(stagers).toEqual(["0.30.3"]);
    writeStage("0.30.3");
    v.refresh();
    expect(v.current()).toMatchObject({ state: "available", version: "0.30.3", staged: true });
  });

  test("never pressed: the next start installs the stage and restarts onto it once install.sh is done", async () => {
    knowRelease("0.30.2");
    writeStage("0.30.2");
    const u = make();
    u.start();
    await settle();
    expect(launches.map((l) => l.version)).toEqual(["v0.30.2"]);
    // Not the person's: a failure would stay out of the sidebar.
    expect(readUpdateState(dataDir).pending).toMatchObject({ version: "0.30.2" });
    expect(readUpdateState(dataDir).pending?.by).toBeUndefined();
    expect(u.current()?.state).toBe("updating");
    // The binary is swapped while install.sh still runs: no restart yet.
    diskVersion = "0.30.2";
    writeFileSync(binary, "new");
    u.nudge();
    await settle();
    expect(restarts).toBe(0);
    unlinkSync(autoUpdatePaths(dataDir).lock);
    u.nudge();
    await settle();
    expect(restarts).toBe(1);
  });

  test("a stage applied on start that did not install leaves this binary, offers the release again, and does not restart", async () => {
    knowRelease("0.30.2");
    writeStage("0.30.2");
    const u = make();
    u.start();
    await settle();
    expect(launches).toHaveLength(1);
    writeFileSync(autoUpdatePaths(dataDir).result, JSON.stringify({ version: "v0.30.2", exitCode: 1 }));
    unlinkSync(autoUpdatePaths(dataDir).lock);
    u.nudge();
    await settle();
    expect(restarts).toBe(0);
    expect(u.current()).toMatchObject({ state: "available", version: "0.30.2" });
  });

  test("snoozed or already installing: a start applies nothing", async () => {
    knowRelease("0.30.2");
    writeStage("0.30.2");
    writeUpdateState({ ...readUpdateState(dataDir), snooze: { version: "0.30.2", until: Date.now() + 60_000 } }, dataDir);
    make().start();
    await settle();
    expect(launches).toEqual([]);
  });
});
