import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listWindowsPiProcesses } from "./inbox-launch-windows-processes";
import { windowsCommandAsPs, windowsProcessListing, windowsProcessStartedAt } from "./inbox-process-windows";
import { inboxListingSessionAgents } from "./inbox-rex-resume";

const ID = "5e18452a-2396-4f3e-ba15-c0c58cec3e55";
const agentsOf = (command: string) => inboxListingSessionAgents(`4210 88 ${windowsCommandAsPs(command)}`, ID);

test("a Windows command line names its agent and its session, and a shell about to run it is a wrapper", () => {
  for (const command of [
    `"C:\\Users\\Ada Lovelace\\.local\\bin\\claude.exe" --session-id ${ID} --name "Fix it"`,
    `C:\\Users\\ada\\.local\\bin\\claude.exe --resume "${ID}"`,
    `"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\Ada L\\node_modules\\@anthropic-ai\\claude-code\\cli.js" --resume ${ID}`,
    `"C:\\Program Files\\nodejs\\node.exe" C:\\npm\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\cli.js --session-id ${ID}`,
    `opencode2.exe --standalone --session ${ID}`,
  ]) expect({ command, ...agentsOf(command) }).toEqual({ command, agents: [4210], wrapped: false });
  expect(agentsOf(`powershell.exe -NoLogo -Command "Set-Location 'C:\\a b'; if ($?) { claude --resume ${ID} }"`)).toEqual({ agents: [], wrapped: true });
  expect(agentsOf(`claude.exe --session-id 11111111-2396-4f3e-ba15-c0c58cec3e55 --name "--resume ${ID}"`)).toEqual({ agents: [], wrapped: false });
});

test.skipIf(process.platform !== "win32")("the real list has this process, and says when it started", async () => {
  const rows = await windowsProcessListing();
  expect(rows?.split("\n").some((row) => row.startsWith(`${process.pid} ${process.ppid} `))).toBe(true);
  const started = await windowsProcessStartedAt(process.pid);
  expect(started).toBeLessThanOrEqual(Date.now());
  expect(started).toBeGreaterThan(Date.now() - 3_600_000);
}, 60_000);

test.skipIf(process.platform !== "win32")("both lists are read when the Inbox was started from PowerShell 7", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ps7-"));
  for (const [name, commands] of [["CimCmdlets", "'Get-CimInstance'"], ["Microsoft.PowerShell.Utility", "'ConvertTo-Json'"]] as const) {
    mkdirSync(join(dir, name));
    writeFileSync(join(dir, name, `${name}.psd1`), `@{ ModuleVersion = '7.0.0.0'; PowerShellVersion = '7.0'; CompatiblePSEditions = @('Core'); CmdletsToExport = @(${commands}) }`);
  }
  const before = process.env.PSModulePath;
  process.env.PSModulePath = `${dir};${before ?? ""}`;
  try {
    expect(await windowsProcessListing()).toContain(`${process.pid} ${process.ppid} `);
    expect((await listWindowsPiProcesses())?.some((row) => row.pid === process.pid)).toBe(true);
  } finally {
    if (before === undefined) delete process.env.PSModulePath;
    else process.env.PSModulePath = before;
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);
