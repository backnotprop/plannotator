import { join } from "node:path";
import { childEnv } from "@plannotator/shared/child-env";

const powerShell = () => join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");

async function ask(query: string, timeoutMs: number): Promise<string | null> {
  try {
    const proc = Bun.spawn([powerShell(), "-NoProfile", "-NonInteractive", "-Command", `$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); ${query}`], {
      env: childEnv(), stdin: "ignore", stdout: "pipe", stderr: "ignore", windowsHide: true, timeout: timeoutMs,
    });
    const [text, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    return code === 0 ? text : null;
  } catch {
    return null;
  }
}

const SCRIPT_PROGRAMS: readonly (readonly [RegExp, string])[] = [
  [/[\\/]@anthropic-ai[\\/]claude-code[\\/]/i, "claude"],
  [/[\\/]pi-coding-agent[\\/]/i, "pi"],
];

export function windowsCommandAsPs(command: string): string {
  const line = command.replace(/\s+/g, " ").trim();
  const words = /^(?:"([^"]*)"|(\S+))\s*(.*)$/.exec(line);
  if (!words) return line;
  const program = (words[1] ?? words[2] ?? "").split(/[\\/]/).pop()!.replace(/\.exe$/i, "");
  const rest = words[3] ?? "";
  const plain = (text: string) => text.replace(/"([^"\s]*)"/g, "$1");
  if (!/^(?:node|bun)$/i.test(program)) return `${program} ${plain(rest)}`.trim();
  const script = /^((?:-\S+ )*)(?:"([^"]*)"|(\S+))\s*(.*)$/.exec(rest);
  if (!script) return `${program} ${plain(rest)}`.trim();
  const path = script[2] ?? script[3] ?? "";
  const known = SCRIPT_PROGRAMS.find(([where]) => where.test(path))?.[1];
  return known ? `${known} ${plain(script[4] ?? "")}`.trim() : `${program} ${script[1]}${path.split(/[\\/]/).pop()} ${plain(script[4] ?? "")}`.trim();
}

export async function windowsProcessListing(timeoutMs = 15_000): Promise<string | null> {
  const text = await ask("ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CommandLine | ForEach-Object { , @($_.ProcessId, $_.ParentProcessId, $(if ($_.CommandLine) { $_.CommandLine } else { $_.Name })) })", timeoutMs);
  if (text === null) return null;
  try {
    const rows = JSON.parse(text) as unknown;
    if (!Array.isArray(rows) || rows.length === 0) return null;
    return rows.flatMap((row) => (Array.isArray(row) && typeof row[0] === "number" && typeof row[1] === "number" && typeof row[2] === "string" ? [`${row[0]} ${row[1]} ${windowsCommandAsPs(row[2])}`] : [])).join("\n");
  } catch {
    return null;
  }
}

export async function windowsProcessStartedAt(pid: number): Promise<number | null> {
  const text = await ask(`([DateTimeOffset](Get-Process -Id ${Math.trunc(pid)}).StartTime).ToUnixTimeMilliseconds()`, 15_000);
  const at = text === null ? Number.NaN : Number(text.trim());
  return Number.isFinite(at) && at > 0 ? at : null;
}
