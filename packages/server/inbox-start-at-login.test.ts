/**
 * Settings → General → Start at login (inbox-start-at-login.ts), on a temp home with no process started. What regresses:
 * the item running anything but the installed binary's quiet start; the switch saying on for an item that would start
 * nothing or another data dir's Inbox; off or uninstall leaving a file behind; or the clean-up of the item older versions
 * added taking this one; a start at login forgetting an opt-out the person set in their shell; or a secret from that
 * shell landing in a file other accounts can read; or someone who runs their own share service sharing to ours.
 */
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { inboxLoginItemPath, removeInboxLoginItem } from "./inbox-scheduled-login";
import { refreshStartAtLogin, removeStartAtLogin, setStartAtLogin, startAtLoginFiles, startsAtLogin } from "./inbox-start-at-login";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

// The item's link needs a system that has symbolic links; the switch is not offered on Windows.
const onUnix = test.skipIf(process.platform === "win32");

/** A temp home whose binary and data dir have names both formats must escape. */
function world(platform: "darwin" | "linux") {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-at-login-")));
  roots.push(home);
  const program = join(home, 'bin $HOME & "50%" <x>', "plannotator");
  const dataDir = join(home, 'Data & "50%" <x>');
  for (const dir of [dirname(program), dataDir]) mkdirSync(dir, { recursive: true });
  writeFileSync(program, "");
  return { platform, home, program, dataDir, env: { PATH: "/opt/tools/bin:/usr/bin" } as Record<string, string> };
}

for (const platform of ["darwin", "linux"] as const) {
  onUnix(`${platform}: on writes the quiet start of the installed binary, off removes every file of it`, () => {
    const o = world(platform);
    expect(startsAtLogin(o)).toBe(false);
    setStartAtLogin(o, true);
    expect(startsAtLogin(o)).toBe(true);
    const files = startAtLoginFiles(platform, o.home);
    const text = readFileSync(files[0]!, "utf8");
    if (platform === "darwin") {
      expect(text).toContain("bin $HOME &amp; \"50%\" &lt;x&gt;/plannotator</string>\n    <string>inbox</string>\n    <string>--background</string>\n  </array>");
      expect(text).toContain("<key>PATH</key><string>/opt/tools/bin:/usr/bin</string>");
    } else {
      expect(text).toContain('/bin $$HOME & \\"50%%\\" <x>/plannotator" "inbox" "--background"\n');
      expect(text).toContain('Environment="PATH=/opt/tools/bin:/usr/bin"\n');
      expect(realpathSync(files[1]!)).toBe(files[0]!);
    }
    expect(readdirSync(dirname(files[0]!)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    setStartAtLogin(o, false);
    expect(startsAtLogin(o)).toBe(false);
    expect(files.filter((file) => existsSync(file))).toEqual([]);
  });

  onUnix(`${platform}: the switch reads off once the item is deleted by hand, its binary is gone, or it is another data dir's, which off leaves`, () => {
    const o = world(platform);
    setStartAtLogin(o, true);
    const other = { ...o, dataDir: join(o.home, "Other") };
    expect(startsAtLogin(other)).toBe(false);
    setStartAtLogin(other, false);
    expect(startsAtLogin(o)).toBe(true);
    rmSync(o.program);
    expect(startsAtLogin(o)).toBe(false);
    writeFileSync(o.program, "");
    expect(startsAtLogin(o)).toBe(true);
    rmSync(startAtLoginFiles(platform, o.home).at(-1)!);
    expect(startsAtLogin(o)).toBe(false);
  });

  onUnix(`${platform}: it carries the shell's opt-outs, takes later ones, and never a secret`, () => {
    const o = world(platform);
    const text = () => readFileSync(startAtLoginFiles(platform, o.home)[0]!, "utf8");
    const has = (name: string, value: string) => text().includes(platform === "darwin" ? `<key>${name}</key><string>${value}</string>` : `Environment="${name}=${value}"\n`);
    refreshStartAtLogin({ ...o, env: { NO_ANON_PING: "1" } });
    expect(startAtLoginFiles(platform, o.home).filter((file) => existsSync(file))).toEqual([]);

    const secrets = { ANTHROPIC_API_KEY: "s3cret", HTTPS_PROXY: "http://u:s3cret@p", PLANNOTATOR_PASTE_URL: "https://u:s3cret@p", PLANNOTATOR_FORGEJO_TOKEN: "s3cret" };
    setStartAtLogin({ ...o, env: { ...o.env, ...secrets, NO_ANON_PING: "1", CODEX_HOME: "/my/codex", PLANNOTATOR_JINA: "0\nExecStart=/bin/x" } }, true);
    expect([has("NO_ANON_PING", "1"), has("CODEX_HOME", "/my/codex")]).toEqual([true, true]);
    expect(text()).not.toMatch(/s3cret|JINA|\/bin\/x/);

    const later = { ...secrets, PATH: "/an/agents/path", DO_NOT_TRACK: "1", CODEX_HOME: "/an/agents" };
    refreshStartAtLogin({ ...o, dataDir: join(o.home, "Other"), env: later });
    expect(has("DO_NOT_TRACK", "1")).toBe(false);
    refreshStartAtLogin({ ...o, env: later });
    expect([has("DO_NOT_TRACK", "1"), has("NO_ANON_PING", "1"), has("CODEX_HOME", "/my/codex"), has("PATH", "/opt/tools/bin:/usr/bin")]).toEqual([true, true, true, true]);
    expect(text()).not.toContain("s3cret");
    expect(startsAtLogin(o)).toBe(true);
  });

  onUnix(`${platform}: a person's own server is kept, or its service is off: never ours in its place`, () => {
    const o = world(platform);
    const has = (name: string, value: string) =>
      readFileSync(startAtLoginFiles(platform, o.home)[0]!, "utf8").includes(platform === "darwin" ? `<key>${name}</key><string>${value}</string>` : `Environment="${name}=${value}"\n`);
    const turnOn = (env: Record<string, string>) => setStartAtLogin({ ...o, env }, true);
    const mine = "https://share.example.com/p";

    turnOn({ PLANNOTATOR_SHARE_URL: mine, PLANNOTATOR_PASTE_URL: "http://paste.lan:8080" });
    expect([has("PLANNOTATOR_SHARE_URL", mine), has("PLANNOTATOR_PASTE_URL", "http://paste.lan:8080"), has("PLANNOTATOR_SHARE", "disabled")]).toEqual([true, true, false]);

    for (const url of ["https://me@share.example.com", "https://me:s3cret@share.example.com", `${mine}?key=s3cret`, `${mine}#s3cret`, `${mine}\ns3cret`, "share.example.com"]) {
      turnOn({ PLANNOTATOR_PASTE_URL: url, PLANNOTATOR_SHARE: "enabled" });
      expect([url, has("PLANNOTATOR_PASTE_URL", url), has("PLANNOTATOR_SHARE", "disabled")]).toEqual([url, false, true]);
      expect(readFileSync(startAtLoginFiles(platform, o.home)[0]!, "utf8")).not.toContain("s3cret");
    }

    turnOn({ PLANNOTATOR_RELAY_URL: "https://relay.example.com?k=1", PLANNOTATOR_UPDATE_API_URL: "https://u:p@mirror.example.com" });
    expect([has("PLANNOTATOR_RELAY_URL", "off"), has("PLANNOTATOR_UPDATE_CHECK", "0")]).toEqual([true, true]);
  });

  onUnix(`${platform}: a later start puts the person's own server into the item, or turns its service off`, () => {
    const o = world(platform);
    const text = () => readFileSync(startAtLoginFiles(platform, o.home)[0]!, "utf8");
    setStartAtLogin(o, true);
    refreshStartAtLogin({ ...o, env: { PLANNOTATOR_SHARE_URL: "https://share.example.com" } });
    refreshStartAtLogin({ ...o, env: {} });
    expect(text()).toContain("https://share.example.com");
    expect(text()).not.toContain("disabled");
    refreshStartAtLogin({ ...o, env: { PLANNOTATOR_SHARE_URL: "https://me:s3cret@share.example.com" } });
    expect(text()).toMatch(/PLANNOTATOR_SHARE(<\/key><string>|=)disabled/);
    expect(text()).not.toContain("s3cret");
  });

  onUnix(`${platform}: the clean-up of the item older versions added leaves this one, and uninstall removes it`, async () => {
    const o = world(platform);
    setStartAtLogin(o, true);
    const old = inboxLoginItemPath(platform, o.home)!;
    writeFileSync(old, "[Unit]\nDescription=Plannotator Inbox\n");
    // plutil's answer for the older item's Label.
    const run = async (argv: string[]) => ({ code: 0, stdout: argv.includes("Label") ? "ai.plannotator.inbox" : "{}" });
    expect(await removeInboxLoginItem({ platform, home: o.home, dataDir: o.dataDir, run })).toBe("removed");
    expect(existsSync(old)).toBe(false);
    expect(startsAtLogin(o)).toBe(true);
    expect(removeStartAtLogin(platform, o.home)).toEqual(startAtLoginFiles(platform, o.home));
    expect(startsAtLogin(o)).toBe(false);
  });
}
