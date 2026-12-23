/**
 * How busy this computer is now, for `plannotator inbox coordinator usage` and `inbox machines`: memory, disk and processor, read when asked,
 * never polled. On a Mac the memory figure is the system's own (`os.freemem` there counts only untouched pages, so a
 * Mac at rest reads as full); on Linux `MemAvailable`, for the same reason. What can't be read is null, never 0.
 */
import { execFile } from "node:child_process";
import { readFile, statfs } from "node:fs/promises";
import { cpus, freemem, homedir, loadavg, totalmem } from "node:os";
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

/** `sysctl -n` of `names` by its full path (a PATH without /usr/sbin finds no `sysctl`); "" when it can't be read. */
export function macSysctl(names: string[]): Promise<string> {
  return new Promise((resolve) => execFile("/usr/sbin/sysctl", ["-n", ...names], { timeout: SYSCTL_MS, windowsHide: true }, (error, out) => resolve(error ? "" : String(out))));
}

const gigabytes = (megabytes: number) => Math.round((megabytes / 1024) * 10) / 10;
const kb = (meminfo: string, name: string) => Number(new RegExp(`^${name}:\\s+(\\d+) kB`, "m").exec(meminfo)?.[1] ?? Number.NaN);

export function linuxMemoryFreeOf(meminfo: string): number | null {
  const percent = Math.round((kb(meminfo, "MemAvailable") / kb(meminfo, "MemTotal")) * 100);
  return Number.isFinite(percent) ? percent : null;
}

/** `vm.swapusage`'s used megabytes, as gigabytes: "total = 20480.00M  used = 19709.44M  free = …". */
export function macSwapOf(line: string | undefined): number | null {
  const used = /used = ([\d.]+)M/.exec(line ?? "")?.[1];
  return used === undefined ? null : gigabytes(Number(used));
}

export function linuxSwapOf(meminfo: string): number | null {
  const used = (kb(meminfo, "SwapTotal") - kb(meminfo, "SwapFree")) / 1024;
  return Number.isFinite(used) ? gigabytes(used) : null;
}

/** The disk `folder` is on, in gigabytes as the system's own settings count them. `bavail`: what this user may fill. */
export async function diskOf(folder: string): Promise<{ free_gb: number; total_gb: number } | null> {
  const read = await statfs(folder).catch(() => null);
  if (!read || !(read.blocks > 0)) return null;
  const gb = (blocks: number) => (blocks * read.bsize) / 1e9;
  const free = gb(read.bavail);
  return { free_gb: free < 10 ? Math.round(free * 10) / 10 : Math.round(free), total_gb: Math.round(gb(read.blocks)) };
}

export async function readComputerLoad(): Promise<ComputerLoad> {
  const [load, disk] = await Promise.all([readLoad(), diskOf(homedir())]);
  return { ...load, disk };
}

async function readLoad(): Promise<ComputerLoad> {
  const cores = cpus().length;
  // Windows has no load average: Node answers 0 there.
  const processor = process.platform === "win32" || cores === 0 ? null : { load: Math.round(loadavg()[0]! * 10) / 10, cores };
  if (process.platform === "darwin") {
    const stdout = await macSysctl(["kern.memorystatus_level", "kern.memorystatus_vm_pressure_level", "vm.swapusage"]);
    return { ...macMemoryOf(stdout), swap_used_gb: macSwapOf(stdout.split("\n")[2]), processor };
  }
  if (process.platform === "linux") {
    const meminfo = await readFile("/proc/meminfo", "utf8").catch(() => "");
    return { memory_free_percent: linuxMemoryFreeOf(meminfo), memory_pressure: null, swap_used_gb: linuxSwapOf(meminfo), processor };
  }
  return { memory_free_percent: Math.round((freemem() / totalmem()) * 100), memory_pressure: null, swap_used_gb: null, processor };
}
