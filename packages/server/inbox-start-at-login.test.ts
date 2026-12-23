/**
 * Settings → General → Start at login (inbox-start-at-login.ts), on a temp home with no process started. What regresses:
 * the item running anything but the installed binary's quiet start; the switch saying on for an item that would start
 * nothing or another data dir's Inbox; off or uninstall leaving a file behind; or the clean-up of the item older versions
 * added taking this one.
 */
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { inboxLoginItemPath, removeInboxLoginItem } from "./inbox-scheduled-login";
import { removeStartAtLogin, setStartAtLogin, startAtLoginFiles, startsAtLogin } from "./inbox-start-at-login";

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
  return { platform, home, program, dataDir, path: "/opt/tools/bin:/usr/bin" };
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
