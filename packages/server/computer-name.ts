import { spawnSync } from "node:child_process";
import { hostname } from "node:os";
import { childEnv } from "@plannotator/shared/child-env";

/**
 * The computer's name as a phone, a linked machine and the sign-in service show it: PLANNOTATOR_MACHINE_NAME when
 * set (a headless box whose host name says nothing, two Inboxes on one computer in a test), else macOS's
 * ComputerName, else the host name's first label.
 */
export function computerName(): string {
  // Control characters stripped: the name is echoed by another machine's CLI and must never carry a terminal escape.
  const named = process.env.PLANNOTATOR_MACHINE_NAME?.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim();
  if (named) return named.slice(0, 64);
  if (process.platform === "darwin") {
    try {
      // windows-hide-guard: macOS only (scutil).
      const out = spawnSync("scutil", ["--get", "ComputerName"], { encoding: "utf8", timeout: 2000, env: childEnv() });
      const name = out.status === 0 ? out.stdout.trim() : "";
      if (name) return name;
    } catch {
      // Fall through.
    }
  }
  return hostname().split(".")[0] || "Computer";
}
