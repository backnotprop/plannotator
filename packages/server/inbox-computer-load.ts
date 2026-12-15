/**
 * How busy this computer is now, for `plannotator inbox coordinator usage`: memory and processor, read when asked,
 * never polled. On a Mac the memory figure is the system's own (`os.freemem` there counts only untouched pages, so a
 * Mac at rest reads as full); on Linux `MemAvailable`, for the same reason. What can't be read is null, never 0.
 */
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { cpus, freemem, loadavg, totalmem } from "node:os";
import type { ComputerLoad } from "@plannotator/shared/inbox/coordinator-usage";

const SYSCTL_MS = 2_000;

/** `sysctl -n kern.memorystatus_level kern.memorystatus_vm_pressure_level`: percent free, then 1 normal, 2 high, 4 critical. */
export function macMemoryOf(stdout: string): Pick<ComputerLoad, "memory_free_percent" | "memory_pressure"> {
  const [level, pressure] = stdout.trim().split("\n").map((line) => (/^\d+$/.test(line.trim()) ? Number(line) : null));
  return {
    memory_free_percent: level != null && level <= 100 ? level : null,
    memory_pressure: pressure === 1 ? "normal" : pressure === 2 ? "high" : pressure === 4 ? "critical" : null,
  };
}

export function linuxMemoryFreeOf(meminfo: string): number | null {
  const kb = (name: string) => Number(new RegExp(`^${name}:\\s+(\\d+) kB`, "m").exec(meminfo)?.[1] ?? Number.NaN);
  const percent = Math.round((kb("MemAvailable") / kb("MemTotal")) * 100);
  return Number.isFinite(percent) ? percent : null;
}

export async function readComputerLoad(): Promise<ComputerLoad> {
  const cores = cpus().length;
  // Windows has no load average: Node answers 0 there.
  const processor = process.platform === "win32" || cores === 0 ? null : { load: Math.round(loadavg()[0]! * 10) / 10, cores };
  if (process.platform === "darwin") {
    const stdout = await new Promise<string>((resolve) =>
      execFile("/usr/sbin/sysctl", ["-n", "kern.memorystatus_level", "kern.memorystatus_vm_pressure_level"], { timeout: SYSCTL_MS, windowsHide: true }, (error, out) => resolve(error ? "" : String(out))),
    );
    return { ...macMemoryOf(stdout), processor };
  }
  if (process.platform === "linux") return { memory_free_percent: linuxMemoryFreeOf(await readFile("/proc/meminfo", "utf8").catch(() => "")), memory_pressure: null, processor };
  return { memory_free_percent: Math.round((freemem() / totalmem()) * 100), memory_pressure: null, processor };
}
