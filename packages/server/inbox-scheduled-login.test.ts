/**
 * Removing the start-at-login item older versions wrote (inbox-scheduled-login.ts `removeInboxLoginItem`), on a temp
 * home and a stand-in command runner (never this computer's LaunchAgents, launchd or systemctl). What regresses: an
 * Inbox start or an uninstall leaving our old login item in place, so the Inbox still starts at login after Routines
 * stopped adding one; removing a file that is not ours (another Label or Description, a plist plutil cannot read); a
 * start removing the item of another data dir that still exists; or unloading or stopping anything (that would end the
 * Inbox the login started). The real /usr/bin/plutil reads a written plist on macOS only, and only on temp files.
 */
import { afterEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { execLoginCommand, INBOX_LOGIN_ITEM_ENV, inboxLoginItemEnv, inboxLoginItemPath, inboxLoginPlist, removeInboxLoginItem, type LoginRunner } from "./inbox-scheduled-login";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

type Answer = { code: number; stdout?: string };

/**
 * A temp home with this Inbox's data dir in it, and a runner that records every command and answers plutil's two reads
 * as `answers` says (by default: our Label, no environment). It answers code 0 to anything else, systemctl included.
 */
function world() {
  const home = mkdtempSync(join(tmpdir(), "plannotator-login-remove-"));
  roots.push(home);
  const dataDir = join(home, "Plannotator Data");
  mkdirSync(dataDir, { recursive: true });
  const answers: { label: Answer | Error; env: Answer } = { label: { code: 0, stdout: "ai.plannotator.inbox\n" }, env: { code: 0, stdout: "{}" } };
  const ran: string[] = [];
  const run: LoginRunner = async (argv) => {
    ran.push(argv.join(" "));
    const answer = argv[0] === "/usr/bin/plutil" ? (argv[2] === "Label" ? answers.label : argv[2] === "EnvironmentVariables" ? answers.env : { code: 1 }) : { code: 0 };
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { home, dataDir, answers, ran, run };
}

/** Writes `text` where an older version put its login item on `platform`, checked to be inside the temp home. */
function place(home: string, platform: "darwin" | "linux", text: string): string {
  const file = inboxLoginItemPath(platform, home)!;
  expect(file.startsWith(home + sep)).toBe(true);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}

/** plutil's answer for an EnvironmentVariables dictionary naming `dir` (and a person's own PATH). */
const envNaming = (dir: string): Answer => ({ code: 0, stdout: JSON.stringify({ PLANNOTATOR_DATA_DIR: dir, PATH: "/opt/homebrew/bin:/usr/bin" }) });
/** The macOS file's content: read here only through the runner's plutil answers. */
const PLIST = "bplist00 read by plutil only";

test("macOS: our plist naming this data dir is removed by a start, only the file (nothing unloaded); the next start finds none", async () => {
  const w = world();
  w.answers.env = envNaming(w.dataDir);
  const file = place(w.home, "darwin", PLIST);
  expect(file).toBe(join(w.home, "Library", "LaunchAgents", "ai.plannotator.inbox.plist"));
  expect(await removeInboxLoginItem({ platform: "darwin", home: w.home, run: w.run, dataDir: w.dataDir })).toBe("removed");
  expect(existsSync(file)).toBe(false);
  // Only plutil reads: a launchctl unload or bootout would end the Inbox the login started.
  expect(w.ran.filter((command) => !command.startsWith("/usr/bin/plutil "))).toEqual([]);
  expect(await removeInboxLoginItem({ platform: "darwin", home: w.home, run: w.run, dataDir: w.dataDir })).toBe("none");
});

test("macOS: our plist naming no data dir, or one that no longer exists, is removed by a start", async () => {
  const cases: [string, Answer][] = [
    ["no PLANNOTATOR_DATA_DIR", { code: 0, stdout: JSON.stringify({ PATH: "/usr/bin" }) }],
    ["no EnvironmentVariables (plutil fails on the key)", { code: 1 }],
    ["a data dir that was moved away", envNaming("/nonexistent/plannotator-moved-away")],
  ];
  for (const [why, env] of cases) {
    const w = world();
    w.answers.env = env;
    const file = place(w.home, "darwin", PLIST);
    expect(await removeInboxLoginItem({ platform: "darwin", home: w.home, run: w.run, dataDir: w.dataDir }), why).toBe("removed");
    expect(existsSync(file), why).toBe(false);
  }
});

test("macOS: a file that is not ours (another Label, or plutil cannot read it) is left untouched", async () => {
  const cases: [string, Answer | Error][] = [
    ["another Label", { code: 0, stdout: "com.example.harbor\n" }],
    ["plutil fails", { code: 1 }],
    ["plutil cannot be run", new Error("spawn /usr/bin/plutil ENOENT")],
  ];
  for (const [why, label] of cases) {
    const w = world();
    w.answers.label = label;
    w.answers.env = envNaming(w.dataDir);
    const file = place(w.home, "darwin", PLIST);
    for (const dataDir of [w.dataDir, undefined]) {
      expect(await removeInboxLoginItem({ platform: "darwin", home: w.home, run: w.run, dataDir }), why).toBe("left");
    }
    expect(readFileSync(file, "utf8"), why).toBe(PLIST);
  }
});

test("macOS: one naming another data dir that exists is left by a start (that data dir's Inbox removes it) and removed by uninstall", async () => {
  const w = world();
  const other = join(w.home, "Other Data");
  mkdirSync(other, { recursive: true });
  w.answers.env = envNaming(other);
  const file = place(w.home, "darwin", PLIST);
  expect(await removeInboxLoginItem({ platform: "darwin", home: w.home, run: w.run, dataDir: w.dataDir })).toBe("left");
  expect(readFileSync(file, "utf8")).toBe(PLIST);
  expect(await removeInboxLoginItem({ platform: "darwin", home: w.home, run: w.run, dataDir: undefined })).toBe("removed");
  expect(existsSync(file)).toBe(false);
});

/** A systemd user unit as older versions wrote it: the data dir quoted, `%` doubled. */
const unit = (description: string, dataDir: string) =>
  [
    "[Unit]",
    `Description=${description}`,
    "",
    "[Service]",
    'ExecStart="/usr/local/bin/plannotator" "inbox" "--no-open"',
    `Environment="PLANNOTATOR_DATA_DIR=${dataDir.replace(/%/g, "%%")}"`,
    'Environment="PLANNOTATOR_INBOX_LOGIN_ITEM=1"',
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n");

test("Linux: our unit naming this data dir is disabled through systemctl --user, then removed; the next start finds none", async () => {
  const w = world();
  const dataDir = w.dataDir;
  const file = place(w.home, "linux", unit("Plannotator Inbox", dataDir));
  expect(file).toBe(join(w.home, ".config", "systemd", "user", "plannotator-inbox.service"));
  expect(await removeInboxLoginItem({ platform: "linux", home: w.home, run: w.run, dataDir })).toBe("removed");
  expect(existsSync(file)).toBe(false);
  // Disabled only: a stop would end the Inbox the login started.
  expect(w.ran).toEqual(["systemctl --user disable plannotator-inbox.service"]);
  expect(await removeInboxLoginItem({ platform: "linux", home: w.home, run: w.run, dataDir })).toBe("none");
});

test("Linux: a unit with another Description, or naming another data dir that exists, is left and systemctl is never run", async () => {
  const w = world();
  // `%` in the path: the unit doubles it, so it must be read back single to find that this data dir still exists.
  const other = join(w.home, "Other 100%");
  mkdirSync(other, { recursive: true });
  for (const text of [unit("Harbor sync", w.dataDir), unit("Plannotator Inbox", other)]) {
    const file = place(w.home, "linux", text);
    expect(await removeInboxLoginItem({ platform: "linux", home: w.home, run: w.run, dataDir: w.dataDir })).toBe("left");
    expect(readFileSync(file, "utf8")).toBe(text);
  }
  expect(w.ran).toEqual([]);
});

test("Windows: none, and nothing is run", async () => {
  const w = world();
  expect(inboxLoginItemPath("win32", w.home)).toBeNull();
  expect(await removeInboxLoginItem({ platform: "win32", home: w.home, run: w.run, dataDir: w.dataDir })).toBe("none");
  expect(w.ran).toEqual([]);
});

/** The real /usr/bin/plutil, and only for files under this test's temp home (macOS only: other runners have none). */
const onMac = test.skipIf(process.platform !== "darwin");

onMac("macOS, real plutil: the plist an older version wrote is left while it names another existing data dir, and removed once it names this one", async () => {
  const w = world();
  const realPlutil: LoginRunner = async (argv) => (argv[0] === "/usr/bin/plutil" && argv.at(-1)!.startsWith(w.home + sep) ? execLoginCommand(argv) : { code: 1 });
  const other = join(w.home, "Other Data");
  mkdirSync(other, { recursive: true });
  const written = (dataDir: string) => inboxLoginPlist({ argv: ["/opt/plannotator & co/plannotator"], dataDir, log: join(dataDir, "inbox", "inbox.log") }, { PATH: "/opt/homebrew/bin:/usr/bin" });
  const file = place(w.home, "darwin", written(other));
  expect(await removeInboxLoginItem({ platform: "darwin", home: w.home, run: realPlutil, dataDir: w.dataDir })).toBe("left");
  expect(existsSync(file)).toBe(true);
  writeFileSync(file, written(w.dataDir));
  expect(await removeInboxLoginItem({ platform: "darwin", home: w.home, run: realPlutil, dataDir: w.dataDir })).toBe("removed");
  expect(existsSync(file)).toBe(false);
});

/*
 * The launchd job file (inbox-launchd.ts) is still written by `inboxLoginPlist` from the entries `inboxLoginItemEnv`
 * reads. What regresses: a person's own entries (PATH, a proxy) lost on a rewrite, a value that breaks the XML so
 * launchd cannot load the file at all, a stale data dir or marker winning over the generated ones, or launchd's
 * background priority and 10 s throttle coming back (#4257).
 */

/** A file under a fresh temp home for plutil to be asked about. */
function someFile(text = "bplist00 read by plutil only") {
  const w = world();
  const file = join(w.home, "job.plist");
  writeFileSync(file, text);
  return { w, file };
}

test("inboxLoginItemEnv: no file gives none without running plutil", async () => {
  const w = world();
  expect(await inboxLoginItemEnv(join(w.home, "missing.plist"), w.run)).toEqual({});
  expect(w.ran).toEqual([]);
});

test("inboxLoginItemEnv: plutil failing, printing nothing, or printing anything but a JSON object gives none", async () => {
  const runs: [string, LoginRunner][] = [
    ["exits non-zero with output", async () => ({ code: 3, stdout: '{"PATH":"/opt/homebrew/bin"}' })],
    ["no output", async () => ({ code: 0 })],
    ["not JSON", async () => ({ code: 0, stdout: "Could not extract value" })],
    ["a JSON string", async () => ({ code: 0, stdout: '"PATH"' })],
    ["a JSON array", async () => ({ code: 0, stdout: '["/opt/homebrew/bin"]' })],
    ["JSON null", async () => ({ code: 0, stdout: "null" })],
    ["rejects", async () => Promise.reject(new Error("spawn /usr/bin/plutil ENOENT"))],
    ["throws", () => {
      throw new Error("spawn /usr/bin/plutil ENOENT");
    }],
  ];
  for (const [why, run] of runs) {
    const { file } = someFile();
    expect(await inboxLoginItemEnv(file, run), why).toEqual({});
  }
});

test("inboxLoginItemEnv: only string values are kept, and an entry XML cannot carry is dropped (the rest stay)", async () => {
  const { file } = someFile();
  const stdout = JSON.stringify({
    PATH: "/opt/homebrew/bin:/usr/bin",
    MULTI: "one\ntwo\r\nthree\tfour",
    COUNT: 3,
    DEBUG: true,
    LIST: ["x"],
    NESTED: { A: "b" },
    NOTHING: null,
    CONTROL: "bell\u0007here",
    "BAD\u0001KEY": "x",
    LONE: "\ud800",
  });
  expect(await inboxLoginItemEnv(file, async () => ({ code: 0, stdout }))).toEqual({ PATH: "/opt/homebrew/bin:/usr/bin", MULTI: "one\ntwo\r\nthree\tfour" });
});

test("inboxLoginPlist: values escaped; a person's entries kept but the data dir and the marker are the generated ones; Interactive, throttle 1, run at load", () => {
  const plist = inboxLoginPlist(
    { argv: ["/opt/plannotator & co/plannotator"], dataDir: "/srv/a&b <data>", log: "/srv/log" },
    { AMP: `a&b <c> "d"`, MULTI: "one\r\ntwo", PATH: "/opt/homebrew/bin", PLANNOTATOR_DATA_DIR: "/old/data", [INBOX_LOGIN_ITEM_ENV]: "0" },
  );
  expect(plist).toContain("<string>/opt/plannotator &amp; co/plannotator</string>\n    <string>inbox</string>\n    <string>--no-open</string>");
  expect(plist).toContain("<key>AMP</key><string>a&amp;b &lt;c&gt; &quot;d&quot;</string>");
  // A literal \r would come back from an XML reader as \n.
  expect(plist).toContain("<key>MULTI</key><string>one&#13;\ntwo</string>");
  expect(plist).toContain("<key>PATH</key><string>/opt/homebrew/bin</string>");
  expect(plist).toContain("<key>PLANNOTATOR_DATA_DIR</key><string>/srv/a&amp;b &lt;data&gt;</string>");
  expect(plist).not.toContain("/old/data");
  expect(plist).toContain(`<key>${INBOX_LOGIN_ITEM_ENV}</key><string>1</string>`);
  expect(plist).toContain("<key>ProcessType</key><string>Interactive</string>");
  expect(plist).not.toMatch(/Background|LowPriority|<key>Nice<\/key>/);
  expect(plist).toContain("<key>ThrottleInterval</key><integer>1</integer>");
  expect(plist).toContain("<key>RunAtLoad</key><true/>");
});

onMac("macOS, real plutil: binary and CDATA plists are read exactly, and a written file with escaped values loads and reads back the same", async () => {
  const w = world();
  const realPlutil: LoginRunner = async (argv) => (argv[0] === "/usr/bin/plutil" && argv.at(-1)!.startsWith(w.home + sep) ? execLoginCommand(argv) : { code: 1 });
  const handEdited = (entries: string) =>
    `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<dict>\n  <key>Label</key><string>ai.plannotator.inbox</string>\n  <key>EnvironmentVariables</key>\n  <dict>\n${entries}\n  </dict>\n</dict>\n</plist>\n`;

  const binary = join(w.home, "binary.plist");
  writeFileSync(binary, handEdited("    <key>PATH</key><string>/opt/homebrew/bin:/usr/bin</string>\n    <key>NO_PROXY</key><string>localhost,ledger.invalid</string>"));
  execFileSync("/usr/bin/plutil", ["-convert", "binary1", binary]);
  expect(readFileSync(binary).subarray(0, 6).toString()).toBe("bplist");
  expect(await inboxLoginItemEnv(binary, realPlutil)).toEqual({ PATH: "/opt/homebrew/bin:/usr/bin", NO_PROXY: "localhost,ledger.invalid" });

  const cdata = join(w.home, "cdata.plist");
  writeFileSync(cdata, handEdited("    <!-- so gh is found -->\n    <key>PATH</key><string><![CDATA[/opt/homebrew/bin:/a&b]]></string>"));
  expect(await inboxLoginItemEnv(cdata, realPlutil)).toEqual({ PATH: "/opt/homebrew/bin:/a&b" });

  const values = { AMP: `a&b <c> "d" 'e'`, LANG: "fr_FR.UTF-8 é ✓ 日本", MULTI: "line one\nline two\r\nline three\ttab", "KEY<&>": "EXAMPLE_VALUE" };
  const written = join(w.home, "written.plist");
  writeFileSync(written, inboxLoginPlist({ argv: ["plannotator"], dataDir: w.dataDir, log: join(w.dataDir, "inbox.log") }, values));
  execFileSync("/usr/bin/plutil", ["-lint", written]);
  expect(await inboxLoginItemEnv(written, realPlutil)).toEqual({ ...values, PLANNOTATOR_DATA_DIR: w.dataDir, [INBOX_LOGIN_ITEM_ENV]: "1" });
});
