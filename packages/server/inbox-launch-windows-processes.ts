import { statSync } from "node:fs";
import { join } from "node:path";
import { childEnv } from "@plannotator/shared/child-env";
import { piSessionClaimFileOf, type PiSessionClaim } from "@plannotator/shared/inbox/pi-session-claim";
import { inboxCommandBeforeName } from "./inbox-rex-resume";

interface WindowsPiProcess { pid: number; parent: number; started: number; name: string; command: string | null }

// Run only when resuming Pi. No command lines are persisted or logged. Use the system PowerShell,
// not a shell found in the project, and a fixed query (the session id is never a script argument).
const QUERY = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$rows = @(Get-CimInstance Win32_Process | ForEach-Object {
  @{ pid = $_.ProcessId; parent = $_.ParentProcessId; started = if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { 0 }; name = $_.Name; command = if ($_.Name -in 'node.exe','pi.exe','omp.exe','bun.exe','cmd.exe') { $_.CommandLine } else { $null } }
})
ConvertTo-Json -InputObject $rows -Compress
`;

export async function windowsCommandLineOf(pid: number): Promise<string | null> {
  try {
    const powershell = join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const proc = Bun.spawn([powershell, "-NoProfile", "-NonInteractive", "-Command", `(Get-CimInstance Win32_Process -Filter 'ProcessId = ${Math.trunc(pid)}').CommandLine`], {
      env: { ...process.env }, stdin: "ignore", stdout: "pipe", stderr: "ignore", windowsHide: true, timeout: 20_000,
    });
    const [text, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    return code === 0 && text.trim() ? text.trim() : null;
  } catch {
    return null;
  }
}

export async function listWindowsPiProcesses(): Promise<WindowsPiProcess[] | null> {
  try {
    const system = process.env.SystemRoot || "C:\\Windows";
    const powershell = join(system, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const proc = Bun.spawn([powershell, "-NoProfile", "-NonInteractive", "-Command", QUERY], {
      env: childEnv(), stdin: "ignore", stdout: "pipe", stderr: "ignore", windowsHide: true, timeout: 20_000,
    });
    const [text, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    const rows: unknown = code === 0 ? JSON.parse(text) : null;
    if (!Array.isArray(rows) || !rows.every((row) => row && typeof row.pid === "number" && typeof row.parent === "number" && typeof row.started === "number" && typeof row.name === "string" && (row.command === null || typeof row.command === "string"))) return null;
    return rows;
  } catch {
    return null;
  }
}

/** A failed lookup is distinct from an empty snapshot. Only the caller's own process tree is excluded. */
export function windowsPiSessionProcesses(rows: readonly WindowsPiProcess[], dataDir: string, session: string, own: Iterable<number>, claims: readonly PiSessionClaim[], sessionFlag = "--session-id"): { pid: number; rpc: boolean }[] {
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  const skip = new Set(own);
  const under = (row: WindowsPiProcess) => {
    let child: WindowsPiProcess | undefined = row;
    for (let hops = 0; child && hops < 64; hops++) {
      if (skip.has(child.pid)) return true;
      const parent: WindowsPiProcess | undefined = byPid.get(child.parent);
      if (!parent || (child.started && parent.started > child.started)) break;
      child = parent;
    }
    return false;
  };
  const found = new Map<number, boolean>();
  const target = session.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const names = new RegExp(`(?:^|[\\s"])(?:${sessionFlag})\\s+"?${target}(?=$|[\\s"])`, "i");
  for (const row of rows) {
    const command = inboxCommandBeforeName(row.command ?? "");
    if (!under(row) && names.test(command)) found.set(row.pid, /(?:^|[\s"])--mode\s+"?rpc\b/i.test(command));
  }
  for (const claim of claims) {
    if (claim.session.toLowerCase() !== session.toLowerCase() || found.has(claim.pid) || skip.has(claim.pid)) continue;
    const row = byPid.get(claim.pid);
    if (row && under(row)) continue;
    // The claims are read after the snapshot and already checked for live pids: a process that
    // just started may not be in the snapshot. Keep it until a later read can establish ownership.
    // When we know its start time, a claim from before it started is from a reused pid.
    try {
      if (!row?.started || statSync(piSessionClaimFileOf(dataDir, claim.session, claim.pid)).mtimeMs >= row.started) found.set(claim.pid, claim.rpc);
    } catch {}
  }
  return [...found].map(([pid, rpc]) => ({ pid, rpc }));
}
