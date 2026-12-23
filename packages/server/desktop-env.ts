import { execFile } from "node:child_process";
import { childEnv } from "@plannotator/shared/child-env";

const NAMES = ["DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "SSH_AUTH_SOCK"];
const LIMIT_MS = 1000;

/**
 * The desktop's variables this process lacks. An Inbox started at login on Linux usually starts before the desktop hands
 * them to systemd's user manager, so they are asked for at each use, never kept: a new login changes them. Empty, with
 * nothing run, off Linux or where a display is set; empty too when systemctl is missing or takes over a second.
 */
export async function desktopEnv(env: Readonly<Record<string, string | undefined>> = process.env, platform: NodeJS.Platform = process.platform): Promise<Record<string, string>> {
  if (platform !== "linux" || env.DISPLAY || env.WAYLAND_DISPLAY) return {};
  const stdout = await new Promise<string>((resolve) => {
    try {
      execFile("systemctl", ["--user", "show-environment"], { env: childEnv(env), timeout: LIMIT_MS, killSignal: "SIGKILL", windowsHide: true }, (error, out) => resolve(error ? "" : out));
    } catch {
      resolve("");
    }
  });
  const out: Record<string, string> = {};
  for (const line of stdout.split("\n")) {
    const eq = line.indexOf("=");
    const name = line.slice(0, eq);
    const value = line.slice(eq + 1);
    // systemd writes a value with special characters as $'…': none of these four has one in practice.
    if (NAMES.includes(name) && !env[name] && value && !value.startsWith("$'")) out[name] = value;
  }
  return out;
}
