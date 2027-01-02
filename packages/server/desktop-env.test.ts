/**
 * An Inbox systemd started before the desktop was up has no display of its own: "Open in" then opens nothing, and an
 * agent has no SSH agent. A fake systemctl stands in for the user manager; the launcher records what it was given.
 */
import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { desktopEnv } from "./desktop-env";
import { revealFile } from "./open-in";

const onLinux = test.skipIf(process.platform !== "linux");
const saved = { ...process.env };
let dir = "";
afterEach(() => {
  for (const name of ["PATH", "DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "SSH_AUTH_SOCK"]) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
  if (dir) rmSync(dir, { recursive: true, force: true });
});

function bare(systemctl: string | null) {
  dir = mkdtempSync(join(tmpdir(), "plannotator-desktop-env-"));
  const stub = (name: string, body: string) => {
    writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  };
  if (systemctl) stub("systemctl", `echo asked >> '${dir}/asked'\n${systemctl}`);
  stub("xdg-open", `echo "$DISPLAY|$XAUTHORITY|$SSH_AUTH_SOCK|$SECRET" > '${dir}/opened'`);
  for (const name of ["DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "SSH_AUTH_SOCK"]) delete process.env[name];
  process.env.PATH = systemctl ? `${dir}:/usr/bin:/bin` : dir;
}
const MANAGER = "printf 'DISPLAY=:7\\nXAUTHORITY=/run/x\\nSSH_AUTH_SOCK=/run/ssh\\nSECRET=no\\n'";

onLinux("Open in gets the display the desktop handed over after the Inbox started", async () => {
  bare(MANAGER);
  expect(await revealFile(join(dir, "file"))).toEqual({ ok: true });
  expect(readFileSync(join(dir, "opened"), "utf8")).toBe(":7|/run/x|/run/ssh|\n");
});

onLinux("a display of its own is kept and nothing is asked; so is its own SSH agent", async () => {
  bare(MANAGER);
  expect(await desktopEnv({ ...process.env, WAYLAND_DISPLAY: "wayland-0" })).toEqual({});
  expect(await desktopEnv({ ...process.env }, "darwin")).toEqual({});
  expect(existsSync(join(dir, "asked"))).toBe(false);
  expect(await desktopEnv({ ...process.env, SSH_AUTH_SOCK: "/own" })).toEqual({ DISPLAY: ":7", XAUTHORITY: "/run/x" });
});

onLinux("a missing or hanging systemctl does not hold up the press", async () => {
  bare(null);
  expect(await desktopEnv()).toEqual({});
  rmSync(dir, { recursive: true, force: true });
  bare("exec sleep 30");
  const from = Date.now();
  expect(await revealFile(join(dir, "file"))).toEqual({ ok: true });
  expect(Date.now() - from).toBeLessThan(5000);
});
