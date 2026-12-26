/**
 * Plannotator uninstall lifecycle.
 *
 * The uninstaller removes only product-owned paths and recognizable managed
 * entries from shared host configuration. The default mode keeps local review
 * data. Purge removes the known Plannotator data inventory while preserving
 * unknown top-level entries rather than guessing that custom files are ours.
 */
import { childPath } from "@plannotator/shared/child-env";
import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  normalize,
  parse,
  relative,
  resolve,
} from "node:path";
import { getPlannotatorDataDir } from "@plannotator/shared/data-dir";
import { T3_SETTINGS_BACKUP_SUFFIX } from "@plannotator/shared/t3-hook-command";
import { isManagedHook, remainingHookReferences, type ManagedHookSpec } from "./uninstall-hooks";
import { remainingInboxReferences } from "./uninstall-inbox-references";
import {
  pluginReferences, enabledPluginReferences, piPackageReferences, directoryReferences, vscodeReferences,
  type HostReferences, type Unreadable,
} from "./uninstall-host-references";
import { describeFsError } from "./agent-files";
import { runningT3Workers, stopT3Workers } from "@plannotator/shared/t3-workers";
import { inboxStatus, readInboxRegistry, stopInbox } from "@plannotator/shared/inbox/registry";
import { takeDownInboxTailnet } from "./inbox-devices";
import { hasTailnetDoorRecord, readTailnetDoorRecord } from "./inbox-tailnet-door";
import { takeDownInboxTailscale } from "./inbox-tailscale";
import { inboxLoginItemPath, removeInboxLoginItem } from "./inbox-scheduled-login";
import { removeStartAtLogin, startAtLoginFiles } from "./inbox-start-at-login";
import { OMP_EXTENSION_PACKAGE, agentHomeAllowed, forgetInboxAgents, ompExtension, planInboxAgentRemoval, type AgentEnvironment } from "./inbox-agents";
import { antigravityHooksPath, antigravityHooksPresent, setAntigravityHooks } from "./inbox-antigravity-hooks";
import { qwenTrustRemoval, type QwenRevokeResult } from "./inbox-qwen-trust";
import { hermesPluginInstalled } from "./inbox-hermes";
import { HERMES_PLUGIN_REMOVE } from "@plannotator/core/inbox-hermes";
import { planInboxNoteRemoval } from "./inbox-agent-notes";
import { CLAUDE_RUN_COMPANION_ID, forgetRunCompanion } from "./claude-run-companion";
import { INBOX_AGENT_LABELS, type InboxAgentId } from "@plannotator/core/inbox-types";
import {
  applyEdits,
  createScanner,
  findNodeAtLocation,
  parse as parseJsonc,
  parseTree,
  type ParseError,
} from "jsonc-parser";

const CORE_SKILLS = [
  "plannotator-review",
  "plannotator-annotate",
  "plannotator-last",
] as const;

// The knowledge-layer CLI reference skill (apps/skills/core/plannotator).
// Installed to the same two scopes as CORE_SKILLS, but kept out of that list:
// it never had a legacy slash command or a Codex-home era, so it must not
// join LEGACY_COMMAND_NAMES (a user's own ~/.claude/commands/plannotator.md
// would be collateral) or STALE_CODEX_SKILLS.
const KNOWLEDGE_SKILLS = [
  "plannotator",
] as const;

// /plannotator-inbox (apps/skills/{claude,core}/plannotator-inbox): installed
// to the Claude and shared-agent scopes, ~/.kiro/skills and $VIBE_HOME/skills,
// plus an OpenCode command stub and a Gemini command. Kept out of
// CORE_SKILLS for the same reason as the knowledge skill: it never had a
// legacy ~/.claude/commands file or a Codex-home era.
const INBOX_SKILL = "plannotator-inbox";

const EXTRA_SKILLS = [
  "plannotator-compound",
  "plannotator-setup-goal",
  "plannotator-visual-explainer",
] as const;

const LEGACY_COMMAND_NAMES = [
  ...CORE_SKILLS,
  "plannotator-archive",
] as const;

const KIRO_SKILLS = [
  "plannotator-review",
  "plannotator-annotate",
  INBOX_SKILL,
  // The knowledge skill installs into ~/.kiro/skills like the action skills.
  // Safe to name here: this list only ever removes ~/.kiro/skills/<name>
  // directories, never a command file a user may own.
  "plannotator",
  "plannotator-setup-goal",
  "plannotator-visual-explainer",
  "plannotator-archive",
] as const;

// Installed by scripts/install.sh to $VIBE_HOME/skills (same names as the
// core skills plus the knowledge skill; the dirs are installer-created, so
// removing them by name cannot touch a user's own skill).
const VIBE_SKILLS = [
  "plannotator-review",
  "plannotator-annotate",
  "plannotator-last",
  INBOX_SKILL,
  "plannotator",
] as const;

// Installed by the install scripts to $QWEN_HOME/skills (default ~/.qwen/skills)
// from apps/qwen-code/skills. Removed by name, like the Vibe skills: only the
// installer creates these folders there.
const QWEN_SKILLS = [
  "plannotator-review",
  "plannotator-annotate",
  "plannotator-last",
] as const;

const STALE_CODEX_SKILLS = [
  ...CORE_SKILLS,
  "plannotator-compound",
  "plannotator-setup-goal",
  "plannotator-archive",
] as const;

const STALE_SHARED_SKILLS = [
  "plannotator-archive",
] as const;

const PURGE_OWNED_TOP_LEVEL = [
  "plans",
  "history",
  "feedback",
  "inbox",
  "t3-code",
  "zcode-last",
  "drafts",
  "review-progress",
  "active",
  "hooks",
  "compound",
  "sessions",
  "guides",
  "failed-comments",
  "semantic-diff",
  "migrations",
  "config.json",
  "state.json",
  "install-prefs",
  "review-skills.json",
  "vscode-ipc.json",
  "codex-review-debug.log",
  "codex-review-schema.json",
  "tour-schema.json",
  "guide-schema.json",
  "update-state.json",
  "update-result.json",
  "update.lock",
  "update.log",
  "update.log.1",
  "update-notes",
  "install-flags.json",
  "ping.json",
  "ping.lock",
] as const;

/**
 * Best-effort WM_SETTINGCHANGE broadcast that runs AFTER the registry write.
 *
 * `[Environment]::SetEnvironmentVariable(..., 'User')` performs this broadcast
 * itself, synchronously, per top-level window and without SMTO_ABORTIFHUNG, so
 * one orphaned or hung GUI process can stall it past the uninstaller's 15 s
 * command timeout and turn a completed PATH edit into a killed PowerShell and
 * exit 124. Here the broadcast is decoupled from the edit: SMTO_ABORTIFHUNG
 * (0x2) skips windows Windows already considers hung, the per-window timeout
 * is short, the whole thing is wrapped in try/catch, and the script exits 0
 * explicitly so nothing about the broadcast can reach the exit code.
 *
 * The DllImport attribute needs double quotes, which the `-Command` one-liners
 * avoid on purpose (the script travels as a single argv element on Windows),
 * so they are assembled from `[char]34` at runtime.
 */
const WINDOWS_PATH_BROADCAST_STATEMENTS = [
  "$q=[char]34",
  "$sig='[DllImport('+$q+'user32.dll'+$q+',CharSet=CharSet.Unicode)] public static extern IntPtr SendMessageTimeout(IntPtr hWnd,uint msg,UIntPtr wParam,string lParam,uint flags,uint timeout,out UIntPtr result);'",
  "try{Add-Type -Namespace Plannotator -Name PathBroadcast -MemberDefinition $sig; $r=[UIntPtr]::Zero; [void][Plannotator.PathBroadcast]::SendMessageTimeout([IntPtr]0xffff,0x1A,[UIntPtr]::Zero,'Environment',0x2,1000,[ref]$r)}catch{}",
  "exit 0",
] as const;

/**
 * Removes exactly one entry from the HKCU user PATH through the registry API.
 *
 * The value is read unexpanded (`DoNotExpandEnvironmentNames`) and written back
 * with its original kind (REG_EXPAND_SZ on most systems), so `%VARS%` in other
 * entries survive byte for byte. Exit 3 means "not present or unchanged"; on
 * success the ORIGINAL value is echoed as one JSON string on stdout so the
 * caller can roll back. The echo is written before the broadcast, so stdout
 * carrying that JSON proves the registry write completed.
 *
 * @internal Exported only so the PowerShell syntax can be regression-tested.
 */
export const WINDOWS_PATH_SCRIPT = [
  "$ErrorActionPreference='Stop'",
  "$k=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment',$true)",
  "if($null -eq $k){exit 3}",
  "$p=$k.GetValue('Path',$null,[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)",
  "if($null -eq $p){exit 3}",
  "$p=[string]$p",
  "$kind=$k.GetValueKind('Path')",
  "$t=$env:PLANNOTATOR_UNINSTALL_PATH.Trim().TrimEnd('\\')",
  "$kept=@($p -split ';' | Where-Object { $_.Trim().TrimEnd('\\') -ine $t })",
  "$n=$kept -join ';'",
  "if($n -eq $p){exit 3}",
  "$k.SetValue('Path',$n,$kind)",
  "$k.Close()",
  "Write-Output (ConvertTo-Json -Compress -InputObject $p)",
  ...WINDOWS_PATH_BROADCAST_STATEMENTS,
].join("; ");

/**
 * Line the restore script prints right after its registry write and before the
 * broadcast, so the caller can tell a completed restore from one that never
 * reached the write even when the process was killed or died afterwards.
 */
const WINDOWS_PATH_RESTORED_SENTINEL = "PLANNOTATOR_PATH_RESTORED";

/**
 * Writes the echoed original PATH back with the kind the value currently has
 * (the kind the removal preserved), falling back to REG_EXPAND_SZ when the
 * value is gone entirely. Same decoupled broadcast as the removal.
 *
 * @internal Exported only so the PowerShell syntax can be regression-tested.
 */
export const WINDOWS_PATH_RESTORE_SCRIPT = [
  "$ErrorActionPreference='Stop'",
  "$original=$env:PLANNOTATOR_UNINSTALL_ORIGINAL_PATH",
  "$k=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment',$true)",
  "if($null -eq $k){$k=[Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')}",
  "$kind=[Microsoft.Win32.RegistryValueKind]::ExpandString",
  "try{$kind=$k.GetValueKind('Path')}catch{}",
  "$k.SetValue('Path',$original,$kind)",
  "$k.Close()",
  `Write-Output '${WINDOWS_PATH_RESTORED_SENTINEL}'`,
  ...WINDOWS_PATH_BROADCAST_STATEMENTS,
].join("; ");

/** @internal Exported only so the Windows worker syntax can be regression-tested. */
export const WINDOWS_SELF_DELETE_SCRIPT = [
  "$target=$env:PLANNOTATOR_UNINSTALL_TARGET",
  "for($i=0;$i -lt 40;$i++){",
  "  Start-Sleep -Milliseconds 250",
  "  Remove-Item -LiteralPath $target -Force -ErrorAction SilentlyContinue",
  "  if(-not (Test-Path -LiteralPath $target)){break}",
  "}",
  "$parent=$env:PLANNOTATOR_UNINSTALL_PARENT",
  "if($parent){Remove-Item -LiteralPath $parent -Force -ErrorAction SilentlyContinue}",
].join("\n");

const WINDOWS_SELF_DELETE_BOOTSTRAP_SCRIPT = [
  "$ErrorActionPreference='Stop'",
  "$self=(Get-Process -Id $PID).Path",
  "Start-Process -FilePath $self -ArgumentList @('-NoProfile','-NonInteractive','-EncodedCommand',$env:PLANNOTATOR_UNINSTALL_DELETE_SCRIPT) -WindowStyle Hidden",
].join("; ");

type JsonRecord = Record<string, unknown>;

/** Result returned by a host CLI command invoked during uninstall. */
export interface UninstallCommandResult {
  readonly exitCode: number;
  readonly timedOut: boolean;
  readonly stdout?: string;
}

/**
 * Platform and process capabilities used by the uninstall application service.
 *
 * Tests provide this boundary explicitly so no test can discover or mutate the
 * developer's real home directory, PATH, plugins, or agent installations.
 */
export interface UninstallEnvironment {
  readonly platform: NodeJS.Platform;
  readonly homeDir: string;
  readonly tempDir: string;
  readonly dataDir: string;
  readonly execPath: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly which: (command: string) => string | null;
  readonly runCommand: (
    command: string,
    args: readonly string[],
    env?: Readonly<Record<string, string>>,
    cwd?: string,
  ) => Promise<UninstallCommandResult>;
  readonly scheduleWindowsSelfDelete: (
    target: string,
    parent: string | null,
  ) => Promise<boolean>;
}

/** Requested uninstall behavior after CLI confirmation has completed. */
export interface UninstallRequest {
  readonly purge: boolean;
  readonly dryRun: boolean;
}

/** Caller-visible record of completed, planned, preserved, and failed work. */
export interface UninstallResult {
  readonly ok: boolean;
  readonly dataDir: string;
  readonly removed: readonly string[];
  readonly planned: readonly string[];
  readonly preserved: readonly string[];
  readonly warnings: readonly string[];
  readonly errors: readonly string[];
}

type MutableUninstallResult = {
  dataDir: string;
  removed: string[];
  planned: string[];
  preserved: string[];
  warnings: string[];
  errors: string[];
  /** Files already named in an error (unreadable, or not rewritten), so each is said once. */
  reported: Set<string>;
};

type HookCleanupSpec = ManagedHookSpec;

type HookCleanupPolicy = {
  readonly allowRelocatedBinary: boolean;
  readonly removeFileWhenEmpty: boolean;
  /** The host the file belongs to, as the person knows it. */
  readonly owner: string;
};

type HostCleanupRecovery = {
  readonly manualCleanup: string;
};

type PathIdentity = {
  readonly device: bigint;
  readonly inode: bigint;
};

type PathIdentityResult =
  | { readonly kind: "found"; readonly identity: PathIdentity }
  | { readonly kind: "missing" }
  | { readonly kind: "error" };

type PathRelation = "same" | "different" | "unknown";

/**
 * Build the real process boundary used by `plannotator uninstall`.
 *
 * No filesystem mutation occurs until `runPlannotatorUninstall` is called.
 */
export function createDefaultUninstallEnvironment(): UninstallEnvironment {
  const homeDir = homedir();
  const env = process.env;

  return {
    platform: process.platform,
    homeDir,
    tempDir: tmpdir(),
    dataDir: getPlannotatorDataDir(),
    execPath: process.execPath,
    env,
    which: (command) => Bun.which(command, { PATH: childPath() }),
    runCommand: defaultRunCommand,
    scheduleWindowsSelfDelete: defaultScheduleWindowsSelfDelete,
  };
}

/**
 * Explain the irreversible purge boundary in user-facing language.
 */
export function formatPurgeWarning(dataDir: string): string {
  return [
    `Purge will permanently delete Plannotator data in ${dataDir}.`,
    "This data is local-only. It is not stored on a Plannotator server and cannot be recovered after purge.",
  ].join("\n");
}

/**
 * Remove Plannotator's conventional installation and recognizable host
 * integrations. Expected filesystem and host-CLI failures are collected in
 * the returned value so one stale integration cannot prevent other cleanup.
 */
export async function runPlannotatorUninstall(
  request: UninstallRequest,
  environment = createDefaultUninstallEnvironment(),
): Promise<UninstallResult> {
  const state: MutableUninstallResult = {
    dataDir: resolve(environment.dataDir),
    removed: [],
    planned: [],
    preserved: [],
    warnings: [],
    errors: [],
    reported: new Set(),
  };

  const initialDataDirIdentity = readPathIdentity(state.dataDir);
  const dataDirSafetyIssue =
    getDataDirSafetyIssue(
      state.dataDir,
      resolve(environment.homeDir),
      resolve(environment.tempDir),
      environment.platform,
    ) ?? inspectDataDir(state.dataDir);

  if (request.purge && dataDirSafetyIssue) {
    const { reported: _reported, ...result } = state;
    return {
      ...result,
      ok: false,
      errors: [
        `Refusing to purge ${state.dataDir}: ${dataDirSafetyIssue}.`,
      ],
    };
  }

  // A running Inbox writes into inbox/ until it exits: purge stops it first,
  // over its own token-guarded stop route (registry pid as the fallback).
  let inboxBlocksPurge = false;
  let othersInbox = false;
  if (request.purge && !dataDirSafetyIssue) {
    if (request.dryRun) {
      const status = await inboxStatus(state.dataDir);
      if (status.state === "running") {
        state.planned.push(`Stop the running Plannotator Inbox (pid ${status.entry.pid})`);
      }
    } else {
      const stopped = await stopInbox(state.dataDir);
      if (stopped.state === "stopped") {
        state.removed.push(`Stopped the running Plannotator Inbox (pid ${stopped.pid})`);
      } else if (stopped.state === "not_running" && stopped.stale?.reason === "not_ours") {
        // A copied data dir: its record names another data dir's Inbox, which refused the stop and
        // runs on. Both tailnet mappings the record names are that Inbox's, so they stay up too.
        othersInbox = true;
        state.warnings.push(`This data dir's record named the Plannotator Inbox of another data dir (pid ${stopped.stale.pid}); it was left running.`);
      } else if (stopped.state === "still_running") {
        inboxBlocksPurge = true;
        state.errors.push(
          `The Plannotator Inbox (pid ${stopped.pid}) is still running; quit it and run uninstall --purge again.`,
        );
      }
    }
    // "Reach from my tailnet": the door mapping a crashed Inbox left behind, by its record (a clean stop already took its own down),
    // or by inbox.json's `tailnet` when an older build left it (then only a mapping to exactly its door_port is taken down).
    const record = inboxBlocksPurge || othersInbox ? null : readTailnetDoorRecord(state.dataDir);
    const legacy = inboxBlocksPurge || othersInbox || hasTailnetDoorRecord(state.dataDir) ? undefined : readInboxRegistry(state.dataDir)?.tailnet;
    const door = record?.published ? record : legacy?.door_port ? { https_port: legacy.https_port } : null;
    if (door) {
      if (request.dryRun) {
        state.planned.push(`Take down the Plannotator Inbox's tailnet address (tailscale serve --https=${door.https_port})`);
      } else {
        const tailnet = takeDownInboxTailnet(state.dataDir);
        if (tailnet === "removed") state.removed.push(`Took down the Plannotator Inbox's tailnet address (tailscale serve --https=${door.https_port})`);
        // Tailscale not running ("later"): an uninstall cannot wait for it, so it says as for a failure.
        if (tailnet === "failed" || tailnet === "later") state.warnings.push(`Could not check or remove the Inbox's tailnet address; run: tailscale serve --https=${door.https_port} off`);
      }
    }
    // "Over your tailnet": the window's mapping a crashed Inbox left behind (a clean stop, including the stop above, takes its own down).
    const kept = inboxBlocksPurge || othersInbox ? undefined : readInboxRegistry(state.dataDir)?.tailscale;
    if (kept?.https_port && kept.proxy_port) {
      if (request.dryRun) {
        state.planned.push(`Take down the Plannotator Inbox's tailnet address (tailscale serve --https=${kept.https_port})`);
      } else {
        const result = takeDownInboxTailscale(state.dataDir);
        if (result === "removed") state.removed.push(`Took down the Plannotator Inbox's tailnet address (tailscale serve --https=${kept.https_port})`);
        if (result === "failed") state.warnings.push(`Could not check or remove the Inbox's tailnet address; run: tailscale serve --https=${kept.https_port} off`);
      }
    }
  }

  // The opt-in T3 Code connection's workers run from the binary being removed
  // and write into t3-code/: stop them (reviews stay open). Nothing to do for
  // anyone who never connected T3.
  if (request.dryRun) {
    for (const worker of await runningT3Workers(state.dataDir)) {
      state.planned.push(`Stop the T3 Code companion for thread ${worker.thread} (pid ${worker.pid})`);
    }
  } else {
    for (const worker of await stopT3Workers(state.dataDir)) {
      if (worker.state === "stopped") state.removed.push(`Stopped the T3 Code companion for thread ${worker.entry.thread} (pid ${worker.entry.pid})`);
      if (worker.state === "still_running") state.warnings.push(`The T3 Code companion for thread ${worker.entry.thread} (pid ${worker.entry.pid}) did not stop; quit it before deleting ${join(state.dataDir, "t3-code")}.`);
    }
  }

  // The start at login an older version added with Routines (inbox-scheduled-login.ts), whichever data dir it names:
  // with the binary gone it would fail at every login.
  const loginPath = inboxLoginItemPath(environment.platform, environment.homeDir);
  if (loginPath && existsSync(loginPath)) {
    if (request.dryRun) state.planned.push(`Remove the Inbox's start at login (${loginPath})`);
    else {
      const run = async ([command, ...args]: string[]) => {
        const result = await environment.runCommand(command!, args);
        return { code: result.exitCode, stdout: result.stdout };
      };
      if ((await removeInboxLoginItem({ platform: environment.platform, home: environment.homeDir, run })) === "removed") state.removed.push(`Removed the Inbox's start at login (${loginPath})`);
    }
  }

  // Settings → General → Start at login (inbox-start-at-login.ts), whichever data dir it names.
  if (request.dryRun) {
    const [item] = startAtLoginFiles(environment.platform, environment.homeDir);
    if (item && existsSync(item)) state.planned.push(`Remove the Inbox's start at login (${item})`);
  } else {
    const [item] = removeStartAtLogin(environment.platform, environment.homeDir);
    if (item) state.removed.push(`Removed the Inbox's start at login (${item})`);
  }

  const paths = resolveOwnedPaths(environment);

  await removeHostPlugins(request, environment, paths, state);
  removeHostConfigEntries(request, environment, paths, state);
  // Plain uninstall too: with the binary gone, an agent's plannotator-inbox
  // entry would fail to start at every launch.
  await removeInboxAgentConnections(request, environment, paths.binaryPaths, state);
  removeInstalledFiles(request, environment, paths, state);
  if (dataDirSafetyIssue) {
    state.warnings.push(
      `Preserved managed runtime paths under ${state.dataDir}: ${dataDirSafetyIssue}.`,
    );
  } else {
    const destructiveBoundaryIssue = getDataDirDestructiveBoundaryIssue(
      state.dataDir,
      resolve(environment.homeDir),
      resolve(environment.tempDir),
      environment.platform,
      initialDataDirIdentity,
    );
    if (destructiveBoundaryIssue) {
      state.errors.push(
        `Refusing to remove managed paths under ${state.dataDir}: ${destructiveBoundaryIssue}.`,
      );
    } else {
      // Keep this block synchronous: no host command or other awaited work may
      // reopen a path-swap window after the destructive-boundary revalidation.
      removeInstallerData(request, state);
      if (request.purge && !inboxBlocksPurge) purgeLocalData(request, state);
    }
  }

  // A dry run checked each file as it planned it; a real run checks what the cleanup left.
  // It only reads, and runs even after another error, so one run names every blocker.
  if (!request.dryRun) {
    for (const [owner, filePath, allowRelocatedBinary] of [
      ["Claude Code", join(paths.claudeDir, "settings.json"), false],
      ["Codex", join(paths.codexDir, "hooks.json"), true],
      ["Gemini CLI", join(environment.homeDir, ".gemini", "settings.json"), false],
      ["Mistral Vibe", join(paths.vibeDir, "hooks.toml"), false],
    ] as const) {
      const config = filePath.endsWith(".toml")
        ? readVibeHooks(filePath, request, state)
        : readJsonRecord(
          owner, filePath, "remaining host hooks",
          { manualCleanup: `Make ${filePath} a readable, writable strict JSON object and remove only hooks that invoke Plannotator; preserve unrelated settings.` },
          request, state,
        );
      reportRemainingHookReferences(owner, config, filePath, paths.binaryPaths, environment.platform, allowRelocatedBinary, request, state);
    }
  }

  if (state.errors.length === 0) {
    await removeBinaries(request, environment, paths, state);
  }
  if (state.errors.length > 0) {
    const hasSpecificRetryWarning = state.warnings.some((warning) =>
      warning.startsWith("The Plannotator CLI remains at "),
    );
    if (!hasSpecificRetryWarning) {
      state.warnings.push(
        "Preserved the Plannotator CLI and its Windows PATH entry so you can resolve the errors and retry uninstall.",
      );
    }
  }

  const { reported: _reported, ...result } = state;
  return {
    ...result,
    ok: state.errors.length === 0,
  };
}

/**
 * Format an uninstall result for terminal output without exposing host command
 * stdout/stderr or unrelated configuration contents.
 */
export function formatUninstallResult(result: UninstallResult): string {
  const lines: string[] = [];

  if (result.removed.length > 0) {
    lines.push("Removed:");
    for (const item of result.removed) lines.push(`  - ${item}`);
  }
  if (result.planned.length > 0) {
    lines.push("Would remove:");
    for (const item of result.planned) lines.push(`  - ${item}`);
  }
  if (result.preserved.length > 0) {
    lines.push("Preserved:");
    for (const item of result.preserved) lines.push(`  - ${item}`);
  }
  if (result.warnings.length > 0) {
    lines.push("Warnings:");
    for (const item of result.warnings) lines.push(`  - ${item}`);
  }
  if (result.errors.length > 0) {
    lines.push("Errors:");
    for (const item of result.errors) lines.push(`  - ${item}`);
  }

  return lines.join("\n");
}

/** The agents' boundary (inbox-agents.ts) over uninstall's own. */
function agentEnvironmentOf(environment: UninstallEnvironment): AgentEnvironment {
  return {
    platform: environment.platform,
    homeDir: environment.homeDir,
    env: environment.env,
    which: (command) => environment.which(command),
    run: async (argv) => {
      const result = await environment.runCommand(argv[0]!, argv.slice(1));
      return { exitCode: result.exitCode, timedOut: result.timedOut, stdout: result.stdout ?? "", stderr: "" };
    },
  };
}

/**
 * The `plannotator-inbox` MCP entries `plannotator inbox` added to the
 * agents on this computer (inbox-agents.ts): only the recorded ones that still
 * run Plannotator. An entry the person changed to run something else is theirs
 * and is named; so is one that runs this binary but has no record (agents.json
 * lost), which the person may have added by hand, and any other entry that
 * still runs Plannotator. A failure is a warning, never a reason to keep the
 * CLI. Only an agent's config that cannot be read keeps it: it is not known
 * what that file runs.
 */
async function removeInboxAgentConnections(
  request: UninstallRequest,
  environment: UninstallEnvironment,
  binaryPaths: readonly string[],
  state: MutableUninstallResult,
): Promise<void> {
  const agents = agentEnvironmentOf(environment);
  // With no record (agents.json lost), an entry that runs exactly this binary is named, never removed.
  const plan = planInboxAgentRemoval(state.dataDir, agents, [environment.execPath, "inbox", "mcp"]);
  // The notes (inbox-agent-notes.ts): only the marked section, as the person left it.
  const notes = planInboxNoteRemoval(state.dataDir, agents, INBOX_AGENT_LABELS);
  // Plannotator's trusted-sender token in Qwen Code (inbox-qwen-trust.ts): revoked in Qwen, whoever added the MCP entry.
  const trust = agentHomeAllowed(agents) ? qwenTrustRemoval(state.dataDir, agents) : null;
  // Antigravity's hooks (inbox-antigravity-hooks.ts): Plannotator's key alone, whatever the records say.
  const agyHooks = agentHomeAllowed(agents) && antigravityHooksPresent(agents.homeDir) ? `Antigravity hooks plannotator-inbox (${antigravityHooksPath(agents.homeDir)}, that entry only)` : null;
  for (const skipped of [...plan.skipped, ...notes.skipped]) state.warnings.push(`Skipped: ${skipped}.`);
  if (agentHomeAllowed(agents) && hermesPluginInstalled(agents)) {
    state.warnings.push(`Skipped: Hermes Agent's Plannotator plugin and its permission to start turns, which Hermes keeps; run \`${HERMES_PLUGIN_REMOVE}\` to remove both.`);
  }
  // Every other entry that still runs Plannotator, whoever added it: named, so the person can remove it.
  const reportOthers = () => {
    const handled = new Set([...plan.items.filter((item) => !item.stray).map((item) => item.agent), ...plan.named]);
    const scan = remainingInboxReferences(agents, binaryPaths, handled);
    state.warnings.push(...scan.warnings);
    for (const unreadable of scan.unreadable) reportUnreadableConfig(unreadable.owner, unreadable, request, state);
  };
  if (request.dryRun) {
    for (const item of plan.items) state.planned.push(item.describe);
    for (const note of notes.items) state.planned.push(note.describe);
    if (agyHooks) state.planned.push(agyHooks);
    if (trust?.runnable) state.planned.push(trust.describe);
    else if (trust) state.warnings.push(`Skipped: ${trust.describe}: qwen is not on PATH; run \`${trust.manual}\`.`);
    reportOthers();
    return;
  }
  if (trust) {
    // Never stops the uninstall: the entries and the binary go whatever happens to the grant.
    const result = await trust.apply().catch((error: unknown): QwenRevokeResult => ({ kind: "failed", reason: error instanceof Error ? error.message : String(error), manual: trust.manual, held: true }));
    if (result.kind === "revoked") state.removed.push(trust.describe);
    else if (result.kind === "forgotten") state.warnings.push(`Plannotator forgot ${trust.describe}, but qwen is not on PATH, so the grant may still be in Qwen Code; run \`${result.manual}\`.`);
    else state.warnings.push(`Could not remove ${trust.describe}: ${result.reason}.${result.held ? " Run" : " Plannotator no longer uses it; run"} \`${result.manual}\` to remove it.`);
  }
  if (agyHooks) {
    const problem = setAntigravityHooks(false, { homeDir: agents.homeDir, self: [], dataDir: state.dataDir, platform: agents.platform });
    if (problem) state.warnings.push(`Could not remove ${agyHooks}: ${problem}.`);
    else state.removed.push(agyHooks);
  }
  for (const note of notes.items) {
    const result = note.apply();
    if (result.ok) state.removed.push(note.describe);
    else state.warnings.push(`Could not remove the note in ${note.path}: ${result.reason}.`);
  }
  const removed: InboxAgentId[] = [];
  const kept = new Set<InboxAgentId>();
  for (const item of plan.items) {
    const problem = await item.apply();
    if (problem) {
      state.warnings.push(`Could not remove ${item.describe}: ${problem}.`);
      kept.add(item.agent);
      continue;
    }
    state.removed.push(item.describe);
    removed.push(item.agent);
  }
  reportOthers();
  // A plain uninstall keeps the data: forget these records so a reinstall connects them again. An agent with an
  // entry left (one of two a move left could not go) keeps its whole record, so the next uninstall tries again.
  if (!request.purge) forgetInboxAgents(state.dataDir, removed.filter((id) => !kept.has(id)));
}

function formatUninstallRetryCommand(request: UninstallRequest): string {
  return request.purge
    ? "plannotator uninstall --purge"
    : "plannotator uninstall";
}

function reportHostCleanupFailure(
  summary: string,
  problem: string,
  recovery: HostCleanupRecovery,
  request: UninstallRequest,
  state: MutableUninstallResult,
): void {
  state.errors.push(
    `${summary}: ${problem}. Manual cleanup: ${recovery.manualCleanup} Then rerun \`${formatUninstallRetryCommand(request)}\`.`,
  );
}

/**
 * A config uninstall must read to finish, but cannot: it keeps the CLI, since
 * the file may run Plannotator. Said once per file, with what to do.
 */
function reportUnreadableConfig(
  owner: string,
  { file, reason }: Unreadable,
  request: UninstallRequest,
  state: MutableUninstallResult,
): void {
  if (state.reported.has(file)) return;
  state.reported.add(file);
  state.errors.push(
    `Could not read ${owner}'s ${file}: ${reason}. Plannotator did not change it. To continue, fix that (or put back a working copy of the file), then run \`${formatUninstallRetryCommand(request)}\` again.`,
  );
}

/** Hooks that still run Plannotator but are not ones uninstall removes itself: one error per file, naming each. */
function reportRemainingHookReferences(
  owner: string,
  config: unknown,
  filePath: string,
  binaryPaths: readonly string[],
  platform: NodeJS.Platform,
  allowRelocatedBinary: boolean,
  request: UninstallRequest,
  state: MutableUninstallResult,
  projectedRemovals: readonly ManagedHookSpec[] = [],
  removedVibeIndices: ReadonlySet<number> = new Set(),
): void {
  const fields = remainingHookReferences(config, binaryPaths, platform, allowRelocatedBinary, projectedRemovals, removedVibeIndices);
  if (fields.length === 0) return;
  state.errors.push(
    `${owner}'s ${filePath} still runs Plannotator at ${fields.join(", ")}. Plannotator removes only the hooks it installs exactly as it wrote them, so it did not change ${fields.length === 1 ? "this one" : "these"}. To continue, remove only ${fields.length === 1 ? "that hook" : "those hooks"} (keep the rest of the file), then run \`${formatUninstallRetryCommand(request)}\` again.`,
  );
}

/** Vibe's hooks.toml, parsed; null when missing or unreadable (said). */
function readVibeHooks(filePath: string, request: UninstallRequest, state: MutableUninstallResult): unknown {
  if (state.reported.has(filePath)) return null;
  let content: string;
  try {
    content = readFileSync(filePath, "utf8");
  } catch (error) {
    if (!isMissingPathError(error)) reportUnreadableConfig("Mistral Vibe", { file: filePath, reason: describeFsError(error) }, request, state);
    return null;
  }
  return parseVibeHooks(filePath, content, request, state);
}

function parseVibeHooks(filePath: string, content: string, request: UninstallRequest, state: MutableUninstallResult): unknown {
  try {
    return Bun.TOML.parse(content);
  } catch (error) {
    const detail = formatError(error).replace(/^TOML Parse error:\s*/, "");
    reportUnreadableConfig("Mistral Vibe", { file: filePath, reason: `it is not valid TOML (${detail})` }, request, state);
    return null;
  }
}

function resolveOwnedPaths(environment: UninstallEnvironment) {
  const { homeDir, env } = environment;
  const claudeDir = env.CLAUDE_CONFIG_DIR || join(homeDir, ".claude");
  const codexDir = env.CODEX_HOME || join(homeDir, ".codex");
  const factoryDir = env.FACTORY_CONFIG_DIR || join(homeDir, ".factory");
  const copilotDir = env.COPILOT_HOME || join(homeDir, ".copilot");
  const vibeDir = env.VIBE_HOME || join(homeDir, ".vibe");
  const qwenDir = resolveQwenDir(env.QWEN_HOME, homeDir);
  const zcodeDir = resolveZcodeDir(env.ZCODE_HOME, homeDir);
  const xdgConfigDir = env.XDG_CONFIG_HOME || join(homeDir, ".config");
  const xdgCacheDir = env.XDG_CACHE_HOME || join(homeDir, ".cache");
  const configDirs = uniquePaths([
    xdgConfigDir,
    join(homeDir, ".config"),
  ]);
  const localAppData = env.LOCALAPPDATA || join(homeDir, "AppData", "Local");
  const unixInstallDir = join(homeDir, ".local", "bin");
  const windowsInstallDir = join(localAppData, "plannotator");

  const binaryPaths = uniquePaths([
    join(unixInstallDir, "plannotator"),
    join(unixInstallDir, "plannotator.exe"),
    join(windowsInstallDir, "plannotator"),
    join(windowsInstallDir, "plannotator.exe"),
  ]);

  return {
    claudeDir,
    codexDir,
    factoryDir,
    copilotDir,
    vibeDir,
    qwenDir,
    zcodeDir,
    configDirs,
    xdgCacheDir,
    windowsInstallDir,
    binaryPaths,
  };
}

async function removeHostPlugins(
  request: UninstallRequest,
  environment: UninstallEnvironment,
  paths: ReturnType<typeof resolveOwnedPaths>,
  state: MutableUninstallResult,
): Promise<void> {
  const pluginId = "plannotator@plannotator";
  const actions: ReadonlyArray<{
    label: string;
    /** The host, as the person knows it. */
    owner: string;
    command: string;
    args: readonly string[];
    references: () => HostReferences;
    /** Its failure is a warning with the command, never an uninstall error (an extension another agent loads). */
    optional?: boolean;
    /** Why it is left as it is (a local build the person put there), said as a warning; null: remove it. */
    leave?: () => string | null;
    /** Run from this folder (Oh My Pi's from home, as the installers do, never a project's plugin scope). */
    cwd?: string;
  }> = [
    {
      label: "Claude Code plugin plannotator@plannotator",
      owner: "Claude Code",
      command: "claude",
      args: [
        "plugin",
        "uninstall",
        "plannotator@plannotator",
        "--scope",
        "user",
        ...(request.purge ? [] : ["--keep-data"]),
        "--yes",
      ],
      references: () => pluginReferences(paths.claudeDir, pluginId),
    },
    {
      // The companion Plannotator adds by itself on Claude Code 2.1.326+ (installers, Inbox update, the daily
      // check: claude-run-companion.ts), so it goes with the main plugin. Older installs never had it: optional.
      // Only the user-scope install Plannotator makes is removed; another scope is never named.
      label: `Claude Code plugin ${CLAUDE_RUN_COMPANION_ID}`,
      owner: "Claude Code",
      command: "claude",
      args: ["plugin", "uninstall", CLAUDE_RUN_COMPANION_ID, "--scope", "user", ...(request.purge ? [] : ["--keep-data"]), "--yes"],
      optional: true,
      // An unreadable settings.json is already reported for the main plugin.
      references: () => ({ ...pluginReferences(paths.claudeDir, CLAUDE_RUN_COMPANION_ID), otherScopes: [], unreadable: [] }),
    },
    {
      // Copilot CLI keeps one install per user: nothing in another scope to leave.
      label: "GitHub Copilot CLI plugin plannotator-copilot@plannotator",
      owner: "GitHub Copilot CLI",
      command: "copilot",
      // Copilot CLI 1.0.68: `copilot plugin uninstall <name>` (`plugins remove … --plugin` is refused).
      args: ["plugin", "uninstall", "plannotator-copilot@plannotator"],
      references: () => {
        const enabled = enabledPluginReferences(join(paths.copilotDir, "settings.json"), "plannotator-copilot@plannotator");
        const installed = directoryReferences(join(paths.copilotDir, "installed-plugins", "plannotator"), "plannotator-copilot");
        return { references: [...enabled.references, ...installed.references], otherScopes: [], unreadable: [...enabled.unreadable, ...installed.unreadable] };
      },
    },
    {
      label: "Droid plugin plannotator@plannotator",
      owner: "Droid",
      command: "droid",
      args: [
        "plugin",
        "uninstall",
        "plannotator@plannotator",
        "--scope",
        "user",
      ],
      references: () => pluginReferences(paths.factoryDir, pluginId),
    },
    {
      label: "Pi extension npm:@plannotator/pi-extension",
      owner: "Pi",
      command: "pi",
      args: ["remove", "npm:@plannotator/pi-extension"],
      references: () => {
        const filePath = join(environment.env.PI_CODING_AGENT_DIR || join(environment.homeDir, ".pi", "agent"), "settings.json");
        return piPackageReferences(filePath);
      },
    },
    {
      // The installers and the Inbox add it with `omp plugin install`; OMP's own `plugin uninstall` removes it
      // (can1357/oh-my-pi packages/coding-agent/src/cli/plugin-cli.ts handleUninstall, 7f38fc6). Found when OMP's
      // plugin manifest lists it.
      label: `Oh My Pi extension ${OMP_EXTENSION_PACKAGE}`,
      owner: "Oh My Pi",
      command: "omp",
      args: ["plugin", "uninstall", OMP_EXTENSION_PACKAGE],
      optional: true,
      cwd: environment.homeDir,
      // A local build (a link `omp plugin link` made, a git spec) is the person's own: left, and said.
      leave: () => {
        const ext = ompExtension(agentEnvironmentOf(environment));
        return ext?.local ? `Left as is: Oh My Pi extension ${OMP_EXTENSION_PACKAGE} is a local build (${ext.spec}). To remove it, run \`omp plugin uninstall ${OMP_EXTENSION_PACKAGE}\`.` : null;
      },
      references: () => {
        const ext = ompExtension(agentEnvironmentOf(environment));
        return { references: ext ? [join(ext.dir, "package.json")] : [], otherScopes: [], unreadable: [] };
      },
    },
    {
      // The installers add it with `qwen extensions install`; Qwen's own
      // command removes it from its extension store.
      label: "Qwen Code extension plannotator",
      owner: "Qwen Code",
      command: "qwen",
      args: ["extensions", "uninstall", "plannotator"],
      references: () => {
        const folder = join(paths.qwenDir, "extensions", "plannotator");
        return { references: existsSync(join(folder, "qwen-extension.json")) ? [folder] : [], otherScopes: [], unreadable: [] };
      },
    },
    {
      label: "VS Code extension backnotprop.plannotator-webview",
      owner: "VS Code",
      command: "code",
      args: ["--uninstall-extension", "backnotprop.plannotator-webview"],
      references: () => vscodeReferences(join(environment.homeDir, ".vscode", "extensions")),
    },
  ];

  const retry = formatUninstallRetryCommand(request);
  for (const action of actions) {
    const left = action.leave?.() ?? null;
    if (left) {
      state.warnings.push(left);
      continue;
    }
    const scan = action.references();
    if (scan.unreadable.length > 0) {
      for (const unreadable of scan.unreadable) reportUnreadableConfig(action.owner, unreadable, request, state);
      continue;
    }
    // `--scope user` leaves a project's install: named, never waited for (every retry would stop on it).
    for (const other of scan.otherScopes) {
      const where = other.project ? ` for ${other.project}` : "";
      const how = other.project && (other.scope === "project" || other.scope === "local")
        ? `; to remove it, run \`${action.command} plugin uninstall ${pluginId} --scope ${other.scope}\` in ${other.project}`
        : "";
      state.warnings.push(`Skipped: ${action.label} installed in ${other.scope} scope${where} (${other.field}), which uninstall leaves. Its hooks need the plannotator command${how}.`);
    }
    const references = scan.references;
    if (references.length === 0) continue;
    const executable = environment.which(action.command);
    const manualCommand = [action.command, ...action.args].join(" ");
    const byHand = (entries: readonly string[]) => `remove only these Plannotator entries by hand: ${entries.join("; ")}. Keep everything else, then run \`${retry}\` again.`;
    if (!executable && action.optional) {
      state.warnings.push(`Skipped: ${action.label} (${action.command} is not on PATH). To remove it, run \`${manualCommand}\`.`);
      continue;
    }
    if (!executable) {
      state.errors.push(
        `${action.label} was detected but ${action.command} is unavailable; it was not removed. Manual cleanup: restore ${action.command} on PATH and run \`${manualCommand}\`. After it succeeds, rerun \`${retry}\`. If ${action.owner} was uninstalled for good, ${byHand(references)}`,
      );
      continue;
    }

    if (request.dryRun) {
      state.planned.push(action.label);
      continue;
    }
    const result = await environment.runCommand(executable, action.args, undefined, action.cwd);
    if (result.exitCode === 0) {
      // Only what that command removes counts: another scope's install was named above.
      const remaining = action.references();
      for (const unreadable of remaining.unreadable) reportUnreadableConfig(action.owner, unreadable, request, state);
      if (remaining.unreadable.length > 0) continue;
      if (remaining.references.length > 0 && action.optional) {
        state.warnings.push(`${action.label} is still there after \`${manualCommand}\` reported success. To remove it, run \`${manualCommand}\` again.`);
      } else if (remaining.references.length > 0) {
        state.errors.push(`${action.label} is still there after \`${manualCommand}\` reported success. To continue, ${byHand(remaining.references)}`);
      } else {
        state.removed.push(action.label);
      }
    } else if (action.optional) {
      state.warnings.push(`${action.label} was not removed (${result.timedOut ? "command timed out" : `exit ${result.exitCode}`}). To remove it, run \`${manualCommand}\`.`);
    } else {
      state.errors.push(
        `${action.label} was not removed automatically (${result.timedOut ? "command timed out" : `exit ${result.exitCode}`}). Manual cleanup: run \`${manualCommand}\` directly and resolve the host error until it succeeds. Then rerun \`${retry}\`. If ${action.command} keeps refusing because ${action.owner} no longer has it installed, ${action.command === "claude" ? `run \`claude plugin disable ${pluginId} --scope user\` to turn off its settings key, or ` : ""}${byHand(references)}`,
      );
    }
  }
}

function removeHostConfigEntries(
  request: UninstallRequest,
  environment: UninstallEnvironment,
  paths: ReturnType<typeof resolveOwnedPaths>,
  state: MutableUninstallResult,
): void {
  cleanupHooksJson(
    join(paths.claudeDir, "settings.json"),
    [
      { event: "PermissionRequest", matcher: "ExitPlanMode", suffix: "" },
      { event: "PreToolUse", matcher: "EnterPlanMode", suffix: "improve-context" },
      { event: "PreToolUse", matcher: "Bash", suffix: "t3-hook" },
    ],
    paths.binaryPaths,
    environment.platform,
    {
      allowRelocatedBinary: false,
      removeFileWhenEmpty: false,
      owner: "Claude Code",
    },
    "managed Claude Code hooks",
    `Make ${join(paths.claudeDir, "settings.json")} a readable, writable strict JSON object. Remove only Plannotator command hooks from hooks.PermissionRequest entries whose matcher is "ExitPlanMode", hooks.PreToolUse entries whose matcher is "EnterPlanMode", and Plannotator t3-hook commands in Bash entries, then save the file.`,
    request,
    state,
  );
  // The backup `t3-hook install` (install.sh --with-t3) made before its first
  // change to settings.json. The name is Plannotator's own; nothing else writes it.
  removePath(join(paths.claudeDir, `settings.json${T3_SETTINGS_BACKUP_SUFFIX}`), request, state);

  cleanupHooksJson(
    join(paths.codexDir, "hooks.json"),
    [{ event: "Stop", suffix: "" }],
    paths.binaryPaths,
    environment.platform,
    {
      allowRelocatedBinary: true,
      removeFileWhenEmpty: true,
      owner: "Codex",
    },
    "managed Codex Stop hook",
    `Make ${join(paths.codexDir, "hooks.json")} a readable, writable strict JSON object. Remove only Plannotator command hooks from hooks.Stop entries, then save the file; delete it only if no other settings remain.`,
    request,
    state,
  );
  cleanupCodexConfig(
    join(paths.codexDir, "config.toml"),
    request,
    state,
  );

  cleanupGeminiSettings(
    join(environment.homeDir, ".gemini", "settings.json"),
    paths.binaryPaths,
    environment.platform,
    request,
    state,
  );

  cleanupVibeHooks(join(paths.vibeDir, "hooks.toml"), paths.binaryPaths, environment.platform, request, state);

  cleanupZcodeConfig(
    join(paths.zcodeDir, "cli", "config.json"),
    paths.binaryPaths,
    environment.platform,
    request,
    state,
  );

  for (const configDir of paths.configDirs) {
    for (const name of ["opencode.json", "opencode.jsonc"]) {
      cleanupOpenCodeConfig(
        join(configDir, "opencode", name),
        request,
        state,
      );
    }
  }
}

function removeInstalledFiles(
  request: UninstallRequest,
  environment: UninstallEnvironment,
  paths: ReturnType<typeof resolveOwnedPaths>,
  state: MutableUninstallResult,
): void {
  // /diagram is also distributed by Effective HTML. Remove only an install we marked.
  for (const dir of [
    join(paths.claudeDir, "skills", "diagram"),
    join(environment.homeDir, ".agents", "skills", "diagram"),
    join(environment.homeDir, ".kiro", "skills", "diagram"),
    join(paths.vibeDir, "skills", "diagram"),
    ...paths.configDirs.map((config) => join(config, "opencode", "skills", "diagram")),
  ]) {
    const marker = join(dir, ".plannotator-installed");
    if (!existsSync(marker)) continue;
    try {
      if (!lstatSync(dir).isDirectory()) continue;
      const agents = join(dir, "agents");
      const ownedAgents = !existsSync(agents) || (lstatSync(agents).isDirectory() && readdirSync(agents).every((name) => name === "openai.yaml"));
      if (ownedAgents && readdirSync(dir).every((name) => name === ".plannotator-installed" || name === "SKILL.md" || name === "agents")) {
        removePath(dir, request, state);
      } else {
        removePath(marker, request, state);
        removePath(join(dir, "SKILL.md"), request, state);
        if (existsSync(agents) && lstatSync(agents).isDirectory()) {
          removePath(ownedAgents ? agents : join(agents, "openai.yaml"), request, state);
        }
      }
    } catch (error) {
      state.errors.push(`Could not inspect ${dir}: ${formatError(error)}`);
    }
  }

  for (const skill of [...CORE_SKILLS, INBOX_SKILL, ...KNOWLEDGE_SKILLS]) {
    removePath(
      join(paths.claudeDir, "skills", skill),
      request,
      state,
    );
    removePath(
      join(environment.homeDir, ".agents", "skills", skill),
      request,
      state,
    );
  }

  for (const skill of STALE_SHARED_SKILLS) {
    removePath(join(paths.claudeDir, "skills", skill), request, state);
    removePath(
      join(environment.homeDir, ".agents", "skills", skill),
      request,
      state,
    );
  }

  cleanupStaleSkillLayout(
    join(paths.claudeDir, "skills", "core"),
    [...CORE_SKILLS, ...KNOWLEDGE_SKILLS],
    request,
    state,
  );
  cleanupStaleSkillLayout(
    join(paths.claudeDir, "skills", "extra"),
    EXTRA_SKILLS,
    request,
    state,
  );

  for (const skill of STALE_CODEX_SKILLS) {
    removePath(join(paths.codexDir, "skills", skill), request, state);
  }

  for (const skill of KIRO_SKILLS) {
    removePath(
      join(environment.homeDir, ".kiro", "skills", skill),
      request,
      state,
    );
  }

  for (const skill of VIBE_SKILLS) {
    removePath(
      join(paths.vibeDir, "skills", skill),
      request,
      state,
    );
  }

  for (const skill of QWEN_SKILLS) {
    removePath(join(paths.qwenDir, "skills", skill), request, state);
  }

  // ZCode commands are recognizable by the marker zcode-install writes; a
  // same-named file the person wrote (or edited past recognition) stays. The
  // installer copies any plannotator-*.md, so this scans the folder instead of
  // naming today's commands.
  const zcodeCommandsDir = join(paths.zcodeDir, "commands");
  try {
    for (const name of readdirSync(zcodeCommandsDir)) {
      if (!/^plannotator-.*\.md$/.test(name)) continue;
      const file = join(zcodeCommandsDir, name);
      try {
        if (readFileSync(file, "utf8").includes("plannotator-managed")) {
          removePath(file, request, state);
        }
      } catch {
        // An unreadable file is left for the person to inspect.
      }
    }
  } catch {
    // A missing or unreadable folder has nothing of ours to remove.
  }

  for (const command of LEGACY_COMMAND_NAMES) {
    removePath(
      join(paths.claudeDir, "commands", `${command}.md`),
      request,
      state,
    );
    for (const configDir of paths.configDirs) {
      removePath(
        join(configDir, "opencode", "commands", `${command}.md`),
        request,
        state,
      );
    }
  }
  // The /plannotator-inbox OpenCode stub the installer writes (never a Claude command).
  for (const configDir of paths.configDirs) {
    removePath(join(configDir, "opencode", "commands", `${INBOX_SKILL}.md`), request, state);
  }

  // @plannotator/opencode's postinstall writes the knowledge skill here so
  // OpenCode's `{skill,skills}/**/SKILL.md` scan under its config dir finds it.
  // Skills only — the sibling commands/ sweep above is driven by
  // LEGACY_COMMAND_NAMES precisely so a user's own commands/plannotator.md
  // stays out of scope.
  for (const skill of KNOWLEDGE_SKILLS) {
    for (const configDir of paths.configDirs) {
      removePath(
        join(configDir, "opencode", "skills", skill),
        request,
        state,
      );
    }
  }

  for (const command of [
    "plannotator-review",
    "plannotator-annotate",
    "plannotator-last",
    INBOX_SKILL,
  ]) {
    removePath(
      join(environment.homeDir, ".gemini", "commands", `${command}.toml`),
      request,
      state,
    );
  }

  removePath(
    join(environment.homeDir, ".gemini", "policies", "plannotator.toml"),
    request,
    state,
  );

  cleanupRecognizableKiroAgent(
    join(environment.homeDir, ".kiro", "agents", "plannotator.json"),
    request,
    state,
  );
  for (const configDir of paths.configDirs) {
    cleanupRecognizableAmpPlugin(
      join(configDir, "amp", "plugins", "plannotator.ts"),
      request,
      state,
    );
  }

  for (const cachePath of [
    join(
      paths.xdgCacheDir,
      "opencode",
      "node_modules",
      "@plannotator",
      "opencode",
    ),
    join(
      paths.xdgCacheDir,
      "opencode",
      "packages",
      "@plannotator",
      "opencode",
    ),
    join(
      environment.homeDir,
      ".cache",
      "opencode",
      "node_modules",
      "@plannotator",
      "opencode",
    ),
    join(
      environment.homeDir,
      ".cache",
      "opencode",
      "packages",
      "@plannotator",
      "opencode",
    ),
  ]) {
    removePath(cachePath, request, state);
  }

  // OpenCode 2 caches npm plugins at <cache>/opencode/npm/<name>@<spec>/
  // (packages/util/src/npm.ts), i.e. npm/@plannotator/opencode@latest.
  for (const cacheRoot of uniquePaths([
    paths.xdgCacheDir,
    join(environment.homeDir, ".cache"),
  ])) {
    cleanupDirectoryEntriesWithPrefix(
      join(cacheRoot, "opencode", "npm", "@plannotator"),
      "opencode",
      request,
      state,
    );
  }

  cleanupDirectoryEntriesWithPrefix(
    join(environment.homeDir, ".bun", "install", "cache", "@plannotator"),
    "opencode",
    request,
    state,
  );
}

function removeInstallerData(
  request: UninstallRequest,
  state: MutableUninstallResult,
): void {
  // The sidecars are installed components. install-prefs and migrations are
  // retained as local state in the default mode: the migration ledger is what
  // prevents a later reinstall from mistaking separately installed extras for
  // obsolete installer copies. Purge removes those files through its inventory.
  const sidecarPaths = [
    join(state.dataDir, "vendor", "sem"),
    join(state.dataDir, "vendor", "agent-terminal"),
    join(state.dataDir, "vendor", "call-flow"),
  ];
  const hadManagedSidecar = sidecarPaths.some(pathExists);
  for (const path of sidecarPaths) {
    removePath(path, request, state);
  }
  if (hadManagedSidecar) {
    removeEmptyOwnedParent(
      join(state.dataDir, "vendor"),
      ["sem", "agent-terminal", "call-flow"],
      request,
      state,
    );
  }
  // `usage-counts/` is left over from the usage counts for experimental
  // features, removed before they counted anything (approval
  // "remove-usage-counts"); v0.28.33's hidden `plannotator telemetry` could
  // still make it. Every uninstall removes it, purge or not. config.json keys
  // that command wrote (`usageCounts`) stay with the config and are ignored.
  removePath(join(state.dataDir, "usage-counts"), request, state);
  // The daily check's memory that it saw Claude Code's companion plugin (claude-run-companion.ts): a later install
  // adds it again. Silent: a field in a marker, not a file the person put there.
  if (!request.dryRun) forgetRunCompanion(state.dataDir);
  // The installers keep the Qwen Code extension's source here (Qwen reads it
  // only to install or update); the extension itself goes with `qwen
  // extensions uninstall` above.
  removePath(join(state.dataDir, "qwen-code"), request, state);
  // The ZCode plugin source zcode-install keeps for marketplace installs and
  // updates; a plugin installed through ZCode's UI lives under ~/.zcode and is
  // removed there, not here.
  removePath(join(state.dataDir, "zcode-plugin"), request, state);
}

function purgeLocalData(
  request: UninstallRequest,
  state: MutableUninstallResult,
): void {
  if (!pathExists(state.dataDir)) return;

  for (const name of PURGE_OWNED_TOP_LEVEL) {
    removePath(join(state.dataDir, name), request, state);
  }

  let remaining: string[];
  try {
    remaining = readdirSync(state.dataDir);
  } catch (error) {
    if (existsSync(state.dataDir)) {
      state.errors.push(
        `Could not inspect ${state.dataDir} after purge: ${formatError(error)}`,
      );
    }
    return;
  }

  if (request.dryRun) {
    const recognized = new Set<string>(PURGE_OWNED_TOP_LEVEL);
    const customEntries = remaining.filter(
      (name) =>
        !recognized.has(name) &&
        !(
          name === "vendor" &&
          directoryContainsOnly(
            join(state.dataDir, "vendor"),
            ["sem", "agent-terminal", "call-flow"],
          )
        ),
    );
    if (customEntries.length === 0) {
      state.planned.push(state.dataDir);
      return;
    }
    for (const name of customEntries) {
      state.preserved.push(
        `${join(state.dataDir, name)} (unrecognized custom entry)`,
      );
    }
    return;
  }

  if (remaining.length === 0) {
    removePath(state.dataDir, request, state);
    return;
  }

  const recognized = new Set<string>(PURGE_OWNED_TOP_LEVEL);
  for (const name of remaining) {
    const remainingPath = join(state.dataDir, name);
    if (recognized.has(name)) {
      state.errors.push(
        `Known Plannotator data entry remains after purge: ${remainingPath}.`,
      );
    } else {
      state.preserved.push(
        `${remainingPath} (unrecognized custom entry)`,
      );
    }
  }
}

async function removeWindowsPathEntry(
  request: UninstallRequest,
  environment: UninstallEnvironment,
  paths: ReturnType<typeof resolveOwnedPaths>,
  state: MutableUninstallResult,
): Promise<string | null> {
  if (environment.platform !== "win32") return null;

  const label = `Windows user PATH entry ${paths.windowsInstallDir}`;
  if (request.dryRun) {
    state.planned.push(label);
    return null;
  }

  const powershell =
    environment.which("powershell.exe") ||
    environment.which("pwsh.exe");
  if (!powershell) {
    state.errors.push(
      `Could not inspect the Windows user PATH; remove ${paths.windowsInstallDir} from PATH manually if present.`,
    );
    return null;
  }

  const result = await environment.runCommand(
    powershell,
    ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_PATH_SCRIPT],
    { PLANNOTATOR_UNINSTALL_PATH: paths.windowsInstallDir },
  );
  // The script echoes the original PATH only after the registry write
  // succeeded, so a parseable echo proves the edit happened however the
  // process ended afterwards: killed by the timeout while broadcasting, or
  // taken down by a native fault inside Add-Type / SendMessageTimeout that no
  // try/catch can intercept and that exits with an NTSTATUS code.
  const echoedOriginalPath = parseEchoedWindowsPath(result.stdout);
  if (result.exitCode === 0 || echoedOriginalPath !== null) {
    state.removed.push(label);
    if (result.exitCode !== 0) {
      state.warnings.push(
        `Removed ${paths.windowsInstallDir} from the Windows user PATH, but notifying open windows of the change ${result.timedOut ? "timed out" : `failed (exit ${result.exitCode})`}; new terminals pick up the change after you sign in again.`,
      );
    }
    if (echoedOriginalPath !== null) return echoedOriginalPath;
    state.errors.push(
      `Removed ${paths.windowsInstallDir} from the Windows user PATH but could not capture the original PATH for safe rollback.`,
    );
    state.warnings.push(
      `The Plannotator CLI remains at ${environment.execPath}, but its Windows PATH entry was removed without a usable backup. Run that full path to retry, then restore PATH manually if needed.`,
    );
  } else if (result.exitCode !== 3) {
    state.errors.push(
      `Could not remove ${paths.windowsInstallDir} from the Windows user PATH (${result.timedOut ? "command timed out" : `exit ${result.exitCode}`}).`,
    );
  }
  return null;
}

function parseEchoedWindowsPath(stdout: string | undefined): string | null {
  try {
    const originalPath: unknown = JSON.parse(stdout?.trim() ?? "");
    return typeof originalPath === "string" ? originalPath : null;
  } catch {
    return null;
  }
}

async function removeBinaries(
  request: UninstallRequest,
  environment: UninstallEnvironment,
  paths: ReturnType<typeof resolveOwnedPaths>,
  state: MutableUninstallResult,
): Promise<void> {
  const existingBinaryPaths = paths.binaryPaths.filter(pathExists);
  const currentBinary = existingBinaryPaths.find((binaryPath) =>
    pathsReferToSameEntry(
      binaryPath,
      environment.execPath,
      environment.platform,
    ),
  );
  const inactiveBinaries = existingBinaryPaths.filter(
    (binaryPath) => binaryPath !== currentBinary,
  );

  for (const binaryPath of inactiveBinaries) {
    if (request.dryRun) {
      state.planned.push(binaryPath);
      continue;
    }
    removePath(binaryPath, request, state);
    if (state.errors.length > 0) return;
  }

  const originalWindowsPath = await removeWindowsPathEntry(
    request,
    environment,
    paths,
    state,
  );
  if (state.errors.length > 0 || !currentBinary) return;

  if (request.dryRun) {
    state.planned.push(currentBinary);
    return;
  }

  if (environment.platform === "win32") {
    const scheduled = await environment.scheduleWindowsSelfDelete(
      currentBinary,
      pathsReferToSameEntry(
        dirname(currentBinary),
        paths.windowsInstallDir,
        environment.platform,
      )
        ? paths.windowsInstallDir
        : null,
    );
    if (scheduled) {
      state.removed.push(`${currentBinary} (scheduled after exit)`);
    } else {
      state.errors.push(
        `Could not schedule removal of the running executable ${currentBinary}.`,
      );
      if (originalWindowsPath !== null) {
        await restoreWindowsPathEntry(
          environment,
          paths,
          originalWindowsPath,
          state,
        );
      }
    }
    return;
  }

  removePath(currentBinary, request, state);
}

async function restoreWindowsPathEntry(
  environment: UninstallEnvironment,
  paths: ReturnType<typeof resolveOwnedPaths>,
  originalPath: string,
  state: MutableUninstallResult,
): Promise<void> {
  const powershell =
    environment.which("powershell.exe") ||
    environment.which("pwsh.exe");
  if (!powershell) return;

  const result = await environment.runCommand(
    powershell,
    ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_PATH_RESTORE_SCRIPT],
    { PLANNOTATOR_UNINSTALL_ORIGINAL_PATH: originalPath },
  );
  // Same proof as the removal: the sentinel is printed only after the
  // registry write, so its presence means the restore completed even if the
  // broadcast then timed out or faulted.
  const restored = (result.stdout ?? "")
    .split(/\r?\n/)
    .some((line) => line.trim() === WINDOWS_PATH_RESTORED_SENTINEL);
  if (result.exitCode !== 0 && !restored) {
    state.errors.push(
      `Could not restore ${paths.windowsInstallDir} to the Windows user PATH after self-delete scheduling failed (${result.timedOut ? "command timed out" : `exit ${result.exitCode}`}).`,
    );
    state.warnings.push(
      `The Plannotator CLI remains at ${environment.execPath}, but its Windows PATH entry could not be restored. Run that full path to retry, then restore PATH manually if needed.`,
    );
    return;
  }
  if (result.exitCode !== 0) {
    state.warnings.push(
      `Restored ${paths.windowsInstallDir} to the Windows user PATH, but notifying open windows of the change ${result.timedOut ? "timed out" : `failed (exit ${result.exitCode})`}; new terminals pick up the change after you sign in again.`,
    );
  }

  const label = `Windows user PATH entry ${paths.windowsInstallDir}`;
  const removedIndex = state.removed.indexOf(label);
  if (removedIndex >= 0) state.removed.splice(removedIndex, 1);
  state.preserved.push(`${label} (restored for retry)`);
}

function cleanupHooksJson(
  filePath: string,
  specs: readonly HookCleanupSpec[],
  binaryPaths: readonly string[],
  platform: NodeJS.Platform,
  policy: HookCleanupPolicy,
  label: string,
  manualCleanup: string,
  request: UninstallRequest,
  state: MutableUninstallResult,
): void {
  const recovery = { manualCleanup };
  const parsed = readJsonRecord(
    policy.owner,
    filePath,
    label,
    recovery,
    request,
    state,
  );
  if (!parsed) return;
  if (request.dryRun) reportRemainingHookReferences(policy.owner, parsed, filePath, binaryPaths, platform, policy.allowRelocatedBinary, request, state, specs);

  const hooks = asRecord(parsed.hooks);
  if (!hooks) return;

  let changed = false;
  for (const spec of specs) {
    const entries = hooks[spec.event];
    if (!Array.isArray(entries)) continue;

    const nextEntries: unknown[] = [];
    let eventChanged = false;
    for (const value of entries) {
      const entry = asRecord(value);
      if (
        !entry ||
        (spec.matcher !== undefined && entry.matcher !== spec.matcher)
      ) {
        nextEntries.push(value);
        continue;
      }

      const hookEntries = entry.hooks;
      if (!Array.isArray(hookEntries)) {
        nextEntries.push(value);
        continue;
      }

      const nextHooks = hookEntries.filter(
        (hook) =>
          !isManagedHook(
            hook,
            binaryPaths,
            spec.suffix,
            platform,
            policy.allowRelocatedBinary,
          ),
      );
      if (nextHooks.length === hookEntries.length) {
        nextEntries.push(value);
        continue;
      }

      changed = true;
      eventChanged = true;
      if (nextHooks.length === 0 && hasOnlyKeys(entry, ["matcher", "hooks"])) {
        continue;
      }
      nextEntries.push({ ...entry, hooks: nextHooks });
    }

    if (!eventChanged) continue;
    if (nextEntries.length === 0) delete hooks[spec.event];
    else hooks[spec.event] = nextEntries;
  }

  if (!changed) {
    return;
  }
  if (Object.keys(hooks).length === 0) delete parsed.hooks;
  else parsed.hooks = hooks;

  if (request.dryRun) {
    state.planned.push(`${label} in ${filePath}`);
    return;
  }

  if (policy.removeFileWhenEmpty && Object.keys(parsed).length === 0) {
    removePath(filePath, request, state, recovery);
    return;
  }

  writeJson(filePath, parsed, label, recovery, request, state);
}

function cleanupCodexConfig(
  filePath: string,
  request: UninstallRequest,
  state: MutableUninstallResult,
): void {
  if (!existsSync(filePath)) return;
  const recovery = {
    manualCleanup: `Make ${filePath} readable and writable. If its only nonblank lines are [features] and hooks = true, delete the file; otherwise leave its custom content in place.`,
  };
  let content: string;
  try {
    content = readFileSync(filePath, "utf8");
  } catch (error) {
    // The Inbox check reads this file too: said once.
    reportUnreadableConfig("Codex", { file: filePath, reason: describeFsError(error) }, request, state);
    return;
  }

  const meaningfulLines = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const isInstallerTemplate =
    meaningfulLines.length === 2 &&
    meaningfulLines[0] === "[features]" &&
    /^hooks\s*=\s*true$/.test(meaningfulLines[1]);

  if (!isInstallerTemplate) return;
  removePath(filePath, request, state, recovery);
}

const VIBE_MANAGED_START = "# >>> plannotator-managed-vibe-hooks";
const VIBE_MANAGED_END = "# <<< plannotator-managed-vibe-hooks";

/**
 * Strip the installer's managed hook block from $VIBE_HOME/hooks.toml.
 *
 * The block is delimited by the plannotator-managed-vibe-hooks markers; only
 * lines between them (markers included) are ours, so everything else stays.
 * When nothing recognizable remains, the file is deleted; when a managed
 * start marker exists with no end marker, the whole tail from the marker is
 * treated as ours (the installer always writes both markers, so this is
 * corrupt-input handling) and the file is kept only if content survives.
 */
function cleanupVibeHooks(
  filePath: string,
  binaryPaths: readonly string[],
  platform: NodeJS.Platform,
  request: UninstallRequest,
  state: MutableUninstallResult,
): void {
  const recovery = {
    manualCleanup: `Make ${filePath} readable and writable. Remove the lines between and including the "${VIBE_MANAGED_START}" and "${VIBE_MANAGED_END}" markers; keep every other hook. Delete the file only if nothing remains.`,
  };
  let content: string;
  try {
    content = readFileSync(filePath, "utf8");
  } catch (error) {
    if (!isMissingPathError(error)) reportUnreadableConfig("Mistral Vibe", { file: filePath, reason: describeFsError(error) }, request, state);
    return;
  }

  const lines = content.split(/\r?\n/);
  const nextLines: string[] = [];
  let skipping = false;
  let sawStart = false;
  let hookIndex = -1;
  const removedHookIndices = new Set<number>();
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^\[\[\s*(?:hooks|"hooks"|'hooks')\s*\]\]/.test(trimmed)) {
      hookIndex++;
      if (skipping) removedHookIndices.add(hookIndex);
    }
    if (!skipping && trimmed.startsWith(VIBE_MANAGED_START)) {
      skipping = true;
      sawStart = true;
      continue;
    }
    if (skipping) {
      if (trimmed.startsWith(VIBE_MANAGED_END)) {
        skipping = false;
      }
      continue;
    }
    nextLines.push(line);
  }

  // Parsed before anything is written: a file it cannot read as TOML is left exactly as it was.
  const original = parseVibeHooks(filePath, content, request, state);
  if (state.reported.has(filePath)) return;
  if (request.dryRun) {
    reportRemainingHookReferences("Mistral Vibe", original, filePath, binaryPaths, platform, false, request, state, [], removedHookIndices);
  }
  if (!sawStart) return;

  const remaining = nextLines.filter((line) => line.trim().length > 0);
  if (remaining.length === 0) {
    removePath(filePath, request, state, recovery);
    return;
  }

  const label = "Plannotator Vibe plan-review hook";
  if (request.dryRun) {
    state.planned.push(`${label} in ${filePath}`);
    return;
  }

  const lineEnding = content.includes("\r\n") ? "\r\n" : "\n";
  try {
    writeFileSync(
      filePath,
      nextLines.join(lineEnding).replace(/\s+$/, lineEnding),
      "utf8",
    );
    state.removed.push(`${label} in ${filePath}`);
  } catch (error) {
    state.reported.add(filePath);
    reportHostCleanupFailure(
      `Could not rewrite ${filePath}`,
      formatError(error),
      recovery,
      request,
      state,
    );
  }
}

function cleanupGeminiSettings(
  filePath: string,
  binaryPaths: readonly string[],
  platform: NodeJS.Platform,
  request: UninstallRequest,
  state: MutableUninstallResult,
): void {
  const recovery = {
    manualCleanup: `Make ${filePath} a readable, writable strict JSON object. Remove only Plannotator command hooks from hooks.BeforeTool entries whose matcher is "exit_plan_mode", then save the file.`,
  };
  const parsed = readJsonRecord(
    "Gemini CLI",
    filePath,
    "managed Gemini hooks",
    recovery,
    request,
    state,
  );
  if (!parsed) return;
  if (request.dryRun) reportRemainingHookReferences("Gemini CLI", parsed, filePath, binaryPaths, platform, false, request, state,
    [{ event: "BeforeTool", matcher: "exit_plan_mode", suffix: "" }]);
  const wasInstallerTemplate = isGeminiInstallerTemplate(
    parsed,
    binaryPaths,
    platform,
  );

  const hooks = asRecord(parsed.hooks);
  const beforeTool = hooks?.BeforeTool;
  if (!hooks || !Array.isArray(beforeTool)) {
    return;
  }

  let changed = false;
  const nextEntries: unknown[] = [];
  for (const value of beforeTool) {
    const entry = asRecord(value);
    if (
      !entry ||
      entry.matcher !== "exit_plan_mode" ||
      !Array.isArray(entry.hooks)
    ) {
      nextEntries.push(value);
      continue;
    }

    const nextHooks = entry.hooks.filter(
      (hook) => !isManagedHook(hook, binaryPaths, "", platform),
    );
    if (nextHooks.length === entry.hooks.length) {
      nextEntries.push(value);
      continue;
    }

    changed = true;
    if (nextHooks.length === 0 && hasOnlyKeys(entry, ["matcher", "hooks"])) {
      continue;
    }
    nextEntries.push({ ...entry, hooks: nextHooks });
  }

  if (!changed) {
    return;
  }
  if (nextEntries.length === 0) delete hooks.BeforeTool;
  else hooks.BeforeTool = nextEntries;
  if (Object.keys(hooks).length === 0) delete parsed.hooks;
  else parsed.hooks = hooks;
  if (request.dryRun) {
    state.planned.push(`managed Gemini hook in ${filePath}`);
    return;
  }

  if (wasInstallerTemplate) {
    removePath(filePath, request, state, recovery);
    return;
  }

  writeJson(
    filePath,
    parsed,
    "managed Gemini hook",
    recovery,
    request,
    state,
  );
}

/**
 * ZCode's config.json holds hooks under `hooks.events.<Event>` (the same inner
 * matcher groups as Claude Code) and MCP servers under `mcp.servers`. Only a
 * hook or server run by the plannotator binary with the zcode origin is ours;
 * `hooks.enabled` and every unrelated key stay.
 */
function isZcodePlannotatorCommand(
  command: unknown,
  binaryPaths: readonly string[],
  platform: NodeJS.Platform,
): boolean {
  if (typeof command !== "string" || !command) return false;
  const normalized = command.replace(/\\/g, "/");
  const name = basename(normalized).toLowerCase();
  if (name === "plannotator" || name === "plannotator.exe") return true;
  return binaryPaths.some((path) => {
    const candidate = path.replace(/\\/g, "/");
    return platform === "win32"
      ? candidate.toLowerCase() === normalized.toLowerCase()
      : candidate === normalized;
  });
}

function isManagedZcodeHook(
  value: unknown,
  binaryPaths: readonly string[],
  platform: NodeJS.Platform,
): boolean {
  const hook = asRecord(value);
  if (!hook || !isZcodePlannotatorCommand(hook.command, binaryPaths, platform)) return false;
  // Exactly the args `plannotator zcode-install` writes
  // (ZCODE_MANAGED_HOOKS in apps/hook/server/zcode-install.ts): a Plannotator
  // hook the person wrote with other args is theirs and stays.
  const args = hook.args;
  if (!Array.isArray(args)) return false;
  return ZCODE_MANAGED_HOOK_ARGS.some((managed) =>
    managed.length === args.length && managed.every((argument, index) => argument === args[index]),
  );
}

const ZCODE_MANAGED_HOOK_ARGS: readonly (readonly string[])[] = [
  ["--origin", "zcode", "improve-context"],
  ["--origin", "zcode"],
  ["--origin", "zcode", "zcode-session-start"],
  ["--origin", "zcode", "zcode-stop-cache"],
];

function isManagedZcodeMcp(
  value: unknown,
  binaryPaths: readonly string[],
  platform: NodeJS.Platform,
): boolean {
  const server = asRecord(value);
  if (!server || !isZcodePlannotatorCommand(server.command, binaryPaths, platform)) return false;
  // Exactly the args `plannotator zcode-install` writes; a plannotator-inbox
  // server the person wrote with other args (`inbox mcp --t3`, say) stays.
  const args = server.args;
  return Array.isArray(args) && args.length === 2 && args[0] === "inbox" && args[1] === "mcp";
}

function cleanupZcodeConfig(
  filePath: string,
  binaryPaths: readonly string[],
  platform: NodeJS.Platform,
  request: UninstallRequest,
  state: MutableUninstallResult,
): void {
  const recovery = {
    manualCleanup: `Make ${filePath} a readable, writable strict JSON object. Remove only Plannotator entries from hooks.events (commands run by the plannotator binary with --origin zcode) and the mcp.servers.plannotator-inbox server, then save the file.`,
  };
  // An empty file (0 bytes, or whitespace) holds nothing of ours and is not
  // corrupt input: nothing to clean, and no manual-cleanup warning.
  try {
    if (readFileSync(filePath, "utf8").trim() === "") return;
  } catch {
    // Missing is fine; unreadable is reported by readJsonRecord.
  }
  const parsed = readJsonRecord(
    "ZCode",
    filePath,
    "managed ZCode hooks",
    recovery,
    request,
    state,
  );
  if (!parsed) return;

  let changed = false;
  const hooks = asRecord(parsed.hooks);
  const events = asRecord(hooks?.events);
  if (hooks && events) {
    for (const [eventName, value] of Object.entries(events)) {
      if (!Array.isArray(value)) continue;
      const kept: unknown[] = [];
      for (const group of value) {
        const record = asRecord(group);
        if (!record || !Array.isArray(record.hooks)) {
          kept.push(group);
          continue;
        }
        const remaining = record.hooks.filter((hook) => !isManagedZcodeHook(hook, binaryPaths, platform));
        if (remaining.length === record.hooks.length) {
          kept.push(group);
          continue;
        }
        changed = true;
        const extraKeys = Object.keys(record).filter((key) => key !== "matcher" && key !== "hooks");
        if (remaining.length === 0 && extraKeys.length === 0) continue;
        kept.push({ ...record, hooks: remaining });
      }
      if (kept.length === 0) delete events[eventName];
      else events[eventName] = kept;
    }
    if (changed) {
      if (Object.keys(events).length === 0) delete hooks.events;
      if (Object.keys(hooks).length === 0) delete parsed.hooks;
      else parsed.hooks = hooks;
    }
  }

  const mcp = asRecord(parsed.mcp);
  const servers = asRecord(mcp?.servers);
  if (mcp && servers && isManagedZcodeMcp(servers["plannotator-inbox"], binaryPaths, platform)) {
    delete servers["plannotator-inbox"];
    changed = true;
    if (Object.keys(servers).length === 0) delete mcp.servers;
    if (Object.keys(mcp).length === 0) delete parsed.mcp;
    else parsed.mcp = mcp;
  }

  if (!changed) return;
  if (request.dryRun) {
    state.planned.push(`managed ZCode hooks and MCP server in ${filePath}`);
    return;
  }
  writeJson(filePath, parsed, "managed ZCode hooks", recovery, request, state);
}

function cleanupOpenCodeConfig(
  filePath: string,
  request: UninstallRequest,
  state: MutableUninstallResult,
): void {
  if (!existsSync(filePath)) return;
  const recovery = {
    manualCleanup: `Make ${filePath} readable, writable, and valid JSON or JSONC. Remove every plugin array entry for @plannotator/opencode, including versioned entries and tuple entries, then save the file.`,
  };

  let content: string;
  try {
    content = readFileSync(filePath, "utf8");
  } catch (error) {
    reportUnreadableConfig("OpenCode", { file: filePath, reason: describeFsError(error) }, request, state);
    return;
  }

  const parseErrors: ParseError[] = [];
  const parsedValue: unknown = parseJsonc(content, parseErrors, {
    allowTrailingComma: true,
    disallowComments: false,
  });
  const parsed = asRecord(parsedValue);
  if (parseErrors.length > 0 || !parsed) {
    reportMalformedSharedConfig(
      filePath,
      "it is not valid JSON or JSONC",
      "@plannotator/opencode plugin entries",
      recovery,
      request,
      state,
    );
    return;
  }
  if (!Array.isArray(parsed.plugin)) return;

  const matchingIndexes = parsed.plugin
    .map((entry, index) =>
      isPlannotatorOpenCodePlugin(entry) ? index : -1,
    )
    .filter((index) => index >= 0)
    .reverse();
  if (matchingIndexes.length === 0) return;

  if (request.dryRun) {
    state.planned.push(`@plannotator/opencode entry in ${filePath}`);
    return;
  }

  let updated = content;
  for (const index of matchingIndexes) {
    updated = removeJsoncArrayEntry(updated, ["plugin"], index);
  }
  writeTextUpdate(
    filePath,
    updated,
    "@plannotator/opencode entry",
    recovery,
    request,
    state,
  );
}

function removeJsoncArrayEntry(
  content: string,
  path: (string | number)[],
  index: number,
): string {
  const tree = parseTree(content, [], {
    allowTrailingComma: true,
    disallowComments: false,
  });
  const arrayNode = tree ? findNodeAtLocation(tree, path) : undefined;
  const children = arrayNode?.type === "array" ? arrayNode.children : undefined;
  const target = children?.[index];
  if (!arrayNode || !children || !target) return content;

  const targetEnd = target.offset + target.length;
  const next = children[index + 1];
  let commaOffset = findJsoncCommaOffset(
    content,
    targetEnd,
    next?.offset ?? arrayNode.offset + arrayNode.length,
  );
  if (commaOffset === null && index > 0) {
    const previous = children[index - 1];
    if (previous) {
      commaOffset = findJsoncCommaOffset(
        content,
        previous.offset + previous.length,
        target.offset,
      );
    }
  }

  const edits = [
    { offset: target.offset, length: target.length, content: "" },
  ];
  if (commaOffset !== null) {
    edits.push({ offset: commaOffset, length: 1, content: "" });
  }
  return applyEdits(content, edits);
}

function findJsoncCommaOffset(
  content: string,
  start: number,
  end: number,
): number | null {
  const segment = content.slice(start, end);
  const scanner = createScanner(segment, false);
  while (scanner.getPosition() < segment.length) {
    scanner.scan();
    if (
      scanner.getTokenLength() === 1 &&
      segment[scanner.getTokenOffset()] === ","
    ) {
      return start + scanner.getTokenOffset();
    }
  }
  return null;
}

function cleanupRecognizableKiroAgent(
  filePath: string,
  request: UninstallRequest,
  state: MutableUninstallResult,
): void {
  const recovery = {
    manualCleanup: `Make ${filePath} a readable, writable strict JSON object without changing its intent. If it is the installer-provided Plannotator Kiro agent, delete it; otherwise keep the repaired custom agent at that path.`,
  };
  const parsed = readJsonRecord(
    "Kiro",
    filePath,
    "the Plannotator Kiro agent",
    recovery,
    request,
    state,
  );
  if (!parsed) return;

  const prompt = typeof parsed.prompt === "string" ? parsed.prompt : "";
  const description =
    typeof parsed.description === "string" ? parsed.description : "";
  const recognizable =
    parsed.name === "plannotator" &&
    description.includes("Kiro custom agent wiring for Plannotator") &&
    prompt.includes("Each skill runs a `plannotator` shell command");

  if (recognizable) {
    removePath(filePath, request, state, recovery);
  } else {
    state.preserved.push(`${filePath} (custom or unrecognized Kiro agent)`);
  }
}

function cleanupRecognizableAmpPlugin(
  filePath: string,
  request: UninstallRequest,
  state: MutableUninstallResult,
): void {
  if (!existsSync(filePath)) return;
  const recovery = {
    manualCleanup: `Make ${filePath} readable and writable. If it contains the installer-provided Plannotator Amp plugin, delete it; otherwise keep the custom plugin at that path.`,
  };
  let content: string;
  try {
    content = readFileSync(filePath, "utf8");
  } catch (error) {
    reportUnreadableConfig("Amp", { file: filePath, reason: describeFsError(error) }, request, state);
    return;
  }

  const recognizable =
    content.includes('const CATEGORY = "Plannotator"') &&
    content.includes("export default function plannotatorAmpPlugin") &&
    content.includes("PLANNOTATOR_ORIGIN");

  if (recognizable) {
    removePath(filePath, request, state, recovery);
  } else {
    state.preserved.push(`${filePath} (custom or unrecognized Amp plugin)`);
  }
}

function readJsonRecord(
  owner: string,
  filePath: string,
  integration: string,
  recovery: HostCleanupRecovery,
  request: UninstallRequest,
  state: MutableUninstallResult,
): JsonRecord | null {
  // Already said this run (a host's plugin check reads the same settings.json): once is enough.
  if (state.reported.has(filePath)) return null;
  let content: string;
  try {
    content = readFileSync(filePath, "utf8");
  } catch (error) {
    if (isMissingPathError(error)) return null;
    reportUnreadableConfig(owner, { file: filePath, reason: describeFsError(error) }, request, state);
    return null;
  }

  try {
    const parsed: unknown = JSON.parse(content);
    const record = asRecord(parsed);
    if (!record) {
      reportMalformedSharedConfig(
        filePath,
        "it is not a JSON object",
        integration,
        recovery,
        request,
        state,
      );
      return null;
    }
    return record;
  } catch {
    reportMalformedSharedConfig(
      filePath,
      "it is not strict JSON",
      integration,
      recovery,
      request,
      state,
    );
    return null;
  }
}

function reportMalformedSharedConfig(
  filePath: string,
  reason: string,
  integration: string,
  recovery: HostCleanupRecovery,
  request: UninstallRequest,
  state: MutableUninstallResult,
): void {
  state.reported.add(filePath);
  reportHostCleanupFailure(
    `Preserved ${filePath}`,
    `${reason}, so ${integration} cannot be classified safely`,
    recovery,
    request,
    state,
  );
}

function writeJson(
  filePath: string,
  value: JsonRecord,
  label: string,
  recovery: HostCleanupRecovery,
  request: UninstallRequest,
  state: MutableUninstallResult,
): void {
  try {
    const original = readFileSync(filePath, "utf8");
    const lineEnding = original.includes("\r\n") ? "\r\n" : "\n";
    const indentation = original.match(/\r?\n([\t ]+)\S/)?.[1];
    const trailingNewline = /\r?\n$/.test(original);
    const serialized = JSON.stringify(value, null, indentation)
      .replace(/\n/g, lineEnding);
    writeFileSync(
      filePath,
      `${serialized}${trailingNewline ? lineEnding : ""}`,
      "utf8",
    );
    state.removed.push(`${label} in ${filePath}`);
  } catch (error) {
    state.reported.add(filePath);
    reportHostCleanupFailure(
      `Could not update ${filePath}`,
      formatError(error),
      recovery,
      request,
      state,
    );
  }
}

function writeTextUpdate(
  filePath: string,
  content: string,
  label: string,
  recovery: HostCleanupRecovery,
  request: UninstallRequest,
  state: MutableUninstallResult,
): void {
  try {
    writeFileSync(filePath, content, "utf8");
    state.removed.push(`${label} in ${filePath}`);
  } catch (error) {
    state.reported.add(filePath);
    reportHostCleanupFailure(
      `Could not update ${filePath}`,
      formatError(error),
      recovery,
      request,
      state,
    );
  }
}

function cleanupStaleSkillLayout(
  directory: string,
  managedSkills: readonly string[],
  request: UninstallRequest,
  state: MutableUninstallResult,
): void {
  let entries: string[];
  try {
    const stat = lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      state.preserved.push(`${directory} (custom or unrecognized skill layout)`);
      return;
    }
    entries = readdirSync(directory);
  } catch (error) {
    if (isMissingPathError(error)) return;
    state.errors.push(`Could not inspect ${directory}: ${formatError(error)}`);
    return;
  }

  const managed = new Set(managedSkills);
  const managedEntries = entries.filter((entry) => managed.has(entry));
  if (managedEntries.length === 0) return;

  for (const entry of managedEntries) {
    removePath(join(directory, entry), request, state);
  }

  const customEntries = entries.filter((entry) => !managed.has(entry));
  for (const entry of customEntries) {
    state.preserved.push(
      `${join(directory, entry)} (custom or unrecognized skill layout entry)`,
    );
  }

  if (customEntries.length === 0) {
    removeEmptyOwnedParent(directory, managedSkills, request, state);
  }
}

function cleanupDirectoryEntriesWithPrefix(
  directory: string,
  prefix: string,
  request: UninstallRequest,
  state: MutableUninstallResult,
): void {
  let entries: string[];
  try {
    const stat = lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return;
    entries = readdirSync(directory);
  } catch (error) {
    if (isMissingPathError(error)) return;
    state.errors.push(`Could not inspect ${directory}: ${formatError(error)}`);
    return;
  }

  for (const entry of entries) {
    if (entry === prefix || entry.startsWith(`${prefix}@`)) {
      removePath(join(directory, entry), request, state);
    }
  }
}

function directoryContainsOnly(
  directory: string,
  allowedEntries: readonly string[],
): boolean {
  try {
    const stat = lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return false;
    const allowed = new Set(allowedEntries);
    const entries = readdirSync(directory);
    return (
      entries.length > 0 &&
      entries.every((entry) => allowed.has(entry))
    );
  } catch {
    return false;
  }
}

function removeEmptyOwnedParent(
  directory: string,
  plannedChildren: readonly string[],
  request: UninstallRequest,
  state: MutableUninstallResult,
): void {
  let entries: string[];
  try {
    const stat = lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return;
    entries = readdirSync(directory);
  } catch (error) {
    if (isMissingPathError(error)) return;
    state.errors.push(`Could not inspect ${directory}: ${formatError(error)}`);
    return;
  }

  if (request.dryRun) {
    const planned = new Set(plannedChildren);
    if (!entries.every((entry) => planned.has(entry))) return;
  } else if (entries.length > 0) {
    return;
  }
  removePath(directory, request, state);
}

function removePath(
  path: string,
  request: UninstallRequest,
  state: MutableUninstallResult,
  recovery?: HostCleanupRecovery,
): void {
  let stat: ReturnType<typeof lstatSync>;
  try {
    stat = lstatSync(path);
  } catch (error) {
    if (isMissingPathError(error)) return;
    state.reported.add(path);
    if (recovery) {
      reportHostCleanupFailure(
        `Could not inspect ${path}`,
        formatError(error),
        recovery,
        request,
        state,
      );
    } else {
      state.errors.push(`Could not inspect ${path}: ${formatError(error)}`);
    }
    return;
  }

  if (request.dryRun) {
    state.planned.push(path);
    return;
  }

  try {
    if (stat.isDirectory() && !stat.isSymbolicLink()) {
      rmSync(path, { recursive: true, force: true });
    } else {
      // Never route a symlink through recursive removal. Unlinking the directory
      // entry also gives hardlinked files the intended target-preserving behavior.
      unlinkSync(path);
    }
    state.removed.push(path);
  } catch (error) {
    state.reported.add(path);
    if (recovery) {
      reportHostCleanupFailure(
        `Could not remove ${path}`,
        formatError(error),
        recovery,
        request,
        state,
      );
    } else {
      state.errors.push(`Could not remove ${path}: ${formatError(error)}`);
    }
  }
}

function isGeminiInstallerTemplate(
  value: JsonRecord,
  binaryPaths: readonly string[],
  platform: NodeJS.Platform,
): boolean {
  const hooks = asRecord(value.hooks);
  const experimental = asRecord(value.experimental);
  if (!hooks || !experimental || experimental.plan !== true) return false;
  if (!hasOnlyKeys(value, ["hooks", "experimental"])) return false;
  if (!hasOnlyKeys(experimental, ["plan"])) return false;

  const beforeTool = hooks.BeforeTool;
  if (
    !hasOnlyKeys(hooks, ["BeforeTool"]) ||
    !Array.isArray(beforeTool) ||
    beforeTool.length !== 1
  ) {
    return false;
  }

  const entry = asRecord(beforeTool[0]);
  if (
    !entry ||
    entry.matcher !== "exit_plan_mode" ||
    !hasOnlyKeys(entry, ["matcher", "hooks"]) ||
    !Array.isArray(entry.hooks) ||
    entry.hooks.length !== 1
  ) {
    return false;
  }

  const hook = asRecord(entry.hooks[0]);
  return (
    hook !== null &&
    hasOnlyKeys(hook, ["type", "command", "timeout"]) &&
    isManagedHook(hook, binaryPaths, "", platform)
  );
}

function isPlannotatorOpenCodePlugin(value: unknown): boolean {
  const spec =
    typeof value === "string"
      ? value
      : Array.isArray(value) && typeof value[0] === "string"
        ? value[0]
        : null;
  return spec !== null && /^@plannotator\/opencode(?:@|$)/.test(spec);
}

/**
 * Qwen Code's user folder: $QWEN_HOME (the folder itself, a leading ~
 * expanded, a relative path taken from the current folder) or ~/.qwen, as in
 * Qwen's Storage.getGlobalQwenDir.
 */
function resolveQwenDir(qwenHome: string | undefined, homeDir: string): string {
  const value = qwenHome?.trim();
  if (!value) return join(homeDir, ".qwen");
  if (value === "~") return homeDir;
  if (value.startsWith("~/") || value.startsWith("~\\")) return join(homeDir, value.slice(2));
  return resolve(value);
}

function resolveZcodeDir(zcodeHome: string | undefined, homeDir: string): string {
  const value = zcodeHome?.trim();
  if (!value) return join(homeDir, ".zcode");
  if (value === "~") return homeDir;
  if (value.startsWith("~/") || value.startsWith("~\\")) return join(homeDir, value.slice(2));
  return resolve(value);
}

function asRecord(value: unknown): JsonRecord | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as JsonRecord
    : null;
}

function hasOnlyKeys(
  value: JsonRecord,
  allowed: readonly string[],
): boolean {
  const allowedSet = new Set(allowed);
  return Object.keys(value).every((key) => allowedSet.has(key));
}

function sameLexicalPath(
  left: string,
  right: string,
  platform: NodeJS.Platform,
): boolean {
  const normalizedLeft = normalize(resolve(left));
  const normalizedRight = normalize(resolve(right));
  return platform === "win32"
    ? normalizedLeft.toLowerCase() === normalizedRight.toLowerCase()
    : normalizedLeft === normalizedRight;
}

function pathsReferToSameEntry(
  left: string,
  right: string,
  platform: NodeJS.Platform,
): boolean {
  return comparePathEntries(left, right, platform) === "same";
}

function comparePathEntries(
  left: string,
  right: string,
  platform: NodeJS.Platform,
): PathRelation {
  // The lexical check is the conservative fallback for missing paths and also
  // preserves Windows path semantics in cross-platform tests. Existing aliases
  // are compared by filesystem identity so case, links, and mounts cannot hide
  // that two spellings refer to the same entry.
  if (sameLexicalPath(left, right, platform)) return "same";

  const leftIdentity = readPathIdentity(left);
  const rightIdentity = readPathIdentity(right);
  if (leftIdentity.kind === "error" || rightIdentity.kind === "error") {
    return "unknown";
  }
  if (leftIdentity.kind !== "found" || rightIdentity.kind !== "found") {
    return "different";
  }
  return sameIdentity(leftIdentity.identity, rightIdentity.identity)
    ? "same"
    : "different";
}

function readPathIdentity(path: string): PathIdentityResult {
  try {
    const stat = statSync(path, { bigint: true });
    return {
      kind: "found",
      identity: { device: stat.dev, inode: stat.ino },
    };
  } catch (error) {
    if (isMissingPathError(error)) return { kind: "missing" };
    return { kind: "error" };
  }
}

function sameIdentity(left: PathIdentity, right: PathIdentity): boolean {
  return left.device === right.device && left.inode === right.inode;
}

function uniquePaths(paths: readonly string[]): string[] {
  return [...new Set(paths.map((path) => normalize(resolve(path))))];
}

function getDataDirSafetyIssue(
  dataDir: string,
  homeDir: string,
  tempDir: string,
  platform: NodeJS.Platform,
): string | null {
  if (!isAbsolute(dataDir)) {
    return "the data directory is not absolute";
  }
  const root = parse(dataDir).root;
  const rootRelation = comparePathEntries(dataDir, root, platform);
  if (rootRelation === "same") {
    return "the data directory is a filesystem root";
  }
  if (rootRelation === "unknown") {
    return "the data directory identity relative to the filesystem root could not be verified";
  }

  const homeRelation = comparePathEntries(dataDir, homeDir, platform);
  if (homeRelation === "same") {
    return "the data directory is the home directory; choose a dedicated PLANNOTATOR_DATA_DIR";
  }
  if (homeRelation === "unknown") {
    return "the data directory identity relative to the home directory could not be verified";
  }

  const ancestorRelation = compareAncestorRelation(
    dataDir,
    homeDir,
    platform,
  );
  if (ancestorRelation === "same") {
    return `the data directory contains the home directory ${homeDir}`;
  }
  if (ancestorRelation === "unknown") {
    return "whether the data directory contains the home directory could not be verified";
  }

  const tempRelation = comparePathEntries(dataDir, tempDir, platform);
  if (tempRelation === "same") {
    return "the data directory is the shared temporary directory";
  }
  if (tempRelation === "unknown") {
    return "the data directory identity relative to the shared temporary directory could not be verified";
  }
  return null;
}

function getDataDirDestructiveBoundaryIssue(
  dataDir: string,
  homeDir: string,
  tempDir: string,
  platform: NodeJS.Platform,
  initialIdentity: PathIdentityResult,
): string | null {
  const currentSafetyIssue =
    getDataDirSafetyIssue(dataDir, homeDir, tempDir, platform) ??
    inspectDataDir(dataDir);
  if (currentSafetyIssue) {
    return `the data directory changed after initial validation (${currentSafetyIssue})`;
  }

  const currentIdentity = readPathIdentity(dataDir);
  if (
    initialIdentity.kind === "error" ||
    currentIdentity.kind === "error"
  ) {
    return "the data directory identity could not be revalidated after host cleanup";
  }
  if (initialIdentity.kind !== currentIdentity.kind) {
    return "the data directory changed after initial validation";
  }
  if (
    initialIdentity.kind === "found" &&
    currentIdentity.kind === "found" &&
    !sameIdentity(initialIdentity.identity, currentIdentity.identity)
  ) {
    return "the data directory changed after initial validation";
  }
  return null;
}

function inspectDataDir(dataDir: string): string | null {
  try {
    const stat = lstatSync(dataDir);
    if (stat.isSymbolicLink()) {
      return "the data directory is a symlink; set PLANNOTATOR_DATA_DIR to its resolved target and retry";
    }
    if (!stat.isDirectory()) {
      return "the data path is not a directory";
    }
  } catch (error) {
    if (isMissingPathError(error)) return null;
    return `the data directory could not be inspected (${formatError(error)})`;
  }
  return null;
}

function compareAncestorRelation(
  parent: string,
  child: string,
  platform: NodeJS.Platform,
): PathRelation {
  const resolvedParent = resolve(parent);
  const resolvedChild = resolve(child);
  const rel = platform === "win32"
    ? relative(resolvedParent.toLowerCase(), resolvedChild.toLowerCase())
    : relative(resolvedParent, resolvedChild);
  if (rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))) {
    return "same";
  }

  const parentIdentity = readPathIdentity(resolvedParent);
  if (parentIdentity.kind === "error") return "unknown";
  if (parentIdentity.kind === "missing") return "different";

  // A string-relative check cannot recognize a case alias, bind mount, or
  // symlinked parent. Walk the existing child's ancestors and compare their
  // device/inode pairs with the proposed purge root instead.
  let current = resolvedChild;
  while (true) {
    const currentIdentity = readPathIdentity(current);
    if (currentIdentity.kind === "error") return "unknown";
    if (
      currentIdentity.kind === "found" &&
      sameIdentity(parentIdentity.identity, currentIdentity.identity)
    ) {
      return "same";
    }

    const next = dirname(current);
    if (next === current) return "different";
    current = next;
  }
}

async function defaultRunCommand(
  command: string,
  args: readonly string[],
  env?: Readonly<Record<string, string>>,
  cwd?: string,
): Promise<UninstallCommandResult> {
  let proc: Bun.Subprocess<"ignore", "pipe", "ignore">;
  try {
    proc = Bun.spawn([command, ...args], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      env: { ...process.env, ...env },
      cwd,
      windowsHide: true,
    });
  } catch {
    return { exitCode: 1, timedOut: false };
  }

  const stdoutPromise = new Response(proc.stdout).text().catch(() => "");

  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<number>((resolveTimeout) => {
    timer = setTimeout(() => {
      timedOut = true;
      proc.kill();
      resolveTimeout(124);
    }, 15_000);
  });
  const exitCode = await Promise.race([proc.exited, timeout]);
  if (timer) clearTimeout(timer);
  return { exitCode, timedOut, stdout: await stdoutPromise };
}

async function defaultScheduleWindowsSelfDelete(
  target: string,
  parent: string | null,
): Promise<boolean> {
  const powershell = Bun.which("powershell.exe", { PATH: childPath() }) || Bun.which("pwsh.exe", { PATH: childPath() });
  if (!powershell) return false;

  try {
    const proc = Bun.spawn(
      [
        powershell,
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        WINDOWS_SELF_DELETE_BOOTSTRAP_SCRIPT,
      ],
      {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
        windowsHide: true,
        env: {
          ...process.env,
          PLANNOTATOR_UNINSTALL_TARGET: target,
          PLANNOTATOR_UNINSTALL_PARENT: parent ?? "",
          PLANNOTATOR_UNINSTALL_DELETE_SCRIPT: Buffer.from(
            WINDOWS_SELF_DELETE_SCRIPT,
            "utf16le",
          ).toString("base64"),
        },
      },
    );
    return await proc.exited === 0;
  } catch {
    return false;
  }
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function pathExists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    return !isMissingPathError(error);
  }
}

function isMissingPathError(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error.code === "ENOENT" || error.code === "ENOTDIR")
  );
}
