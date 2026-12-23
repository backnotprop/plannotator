/**
 * Launch on native Windows: PATH by any spelling and `;`, the `//c/` Read rule, Claude's trust key forms, PowerShell
 * commands, typed Windows folders, Hidden/System folders, and a `.cmd` CLI through cmd.exe with a tree kill.
 *
 * The pure checks run everywhere, and also prove macOS and Linux get exactly what they got before. The checks marked
 * Windows run real PowerShell, cmd.exe and file attributes in the `pi-extension-ai-runtime-windows` job of
 * `windows.yml`; they start only stub programs (cmd scripts and node), in temp folders: never an agent CLI or an Inbox.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { envPathOf, foldEnvPath, joinPathFolders, pathFoldersOf, withEnvPath } from "./env-path";
import { createAgentEnvironmentFor, windowsShimOf } from "./inbox-agents";
import { claudeAttachCommand, claudeReadRule, claudeTrustCommand } from "./inbox-launch-claude";
import { launchPermissionHooks } from "./inbox-launch-claude-permission";
import { launchPlainEnv, launchSpawnEnv } from "./inbox-launch-env";
import { openCodeAttachCommand, openCodeWatchCommand } from "./inbox-launch-opencode";
import { piAttachCommand } from "./inbox-launch-pi";
import { launchCliArgv } from "./inbox-launch-windows-cli";
import { spawnVaultRun, systemSecretVault } from "./inbox-secret-vault";
import { listHomeFolders, resolveHomeFolder } from "./inbox-home-folders";
import {
  claudeRulePathOf,
  claudeWindowsTrustKey,
  claudeWindowsTrustKeys,
  FILE_ATTRIBUTE_HIDDEN,
  FILE_ATTRIBUTE_SYSTEM,
  hiddenByAttributes,
  powerShellCommandLine,
  powerShellInFolder,
  powerShellLiteral,
  powerShellOnceEnded,
  windowsAttributesOf,
  windowsFolderHidden,
  windowsFolderRefusal,
  windowsOutsideHomeRefusal,
  windowsTypedUnderHome,
} from "./inbox-launch-windows";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const WINDOWS = process.platform === "win32";
const scratch: string[] = [];
const tempDir = (name: string) => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), `plannotator-win-${name}-`)));
  scratch.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

describe("PATH in an environment copy", () => {
  test("Windows: Path and PATH are one variable, the last copy wins, and folders join with ;", () => {
    // `{ ...process.env, PATH: x }` on Windows: the copy holds Path (old) and PATH (new); the new one is meant.
    const copy = { Path: "C:\\old", HOME: "x", PATH: "C:\\new" };
    expect(envPathOf(copy, "win32")).toBe("C:\\new");
    expect(foldEnvPath(copy, "win32")).toEqual({ HOME: "x", PATH: "C:\\new" });
    expect(withEnvPath({ Path: "C:\\old", path: "C:\\older" }, "C:\\set", "win32")).toEqual({ PATH: "C:\\set" });
    expect(pathFoldersOf("C:\\Windows;C:\\Users\\me\\.local\\bin;;", "win32")).toEqual(["C:\\Windows", "C:\\Users\\me\\.local\\bin"]);
    expect(joinPathFolders(["C:\\Bin", "c:\\bin\\", "D:\\x"], "win32")).toBe("C:\\Bin;D:\\x");
  });

  test("macOS and Linux: only PATH is PATH, and folders join with : exactly as before", () => {
    const copy = { Path: "/not-path", PATH: "/usr/bin:/bin" };
    expect(envPathOf(copy, "darwin")).toBe("/usr/bin:/bin");
    expect(foldEnvPath(copy, "linux")).toBe(copy);
    expect(joinPathFolders(["/a", "/A", "/a"], "darwin")).toBe("/a:/A");
  });

  test("the launch's plain env: Windows' Path read, the install folders after it, one PATH key", () => {
    const own = { Path: "C:\\Windows\\System32;C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps", PLANNOTATOR_PORT: "1" };
    const env = launchPlainEnv(own, ["C:\\Users\\me\\.local\\bin", "C:\\Users\\me\\.claude\\local"], "win32");
    expect(Object.keys(env).filter((name) => name.toUpperCase() === "PATH")).toEqual(["PATH"]);
    expect(env.PATH).toBe("C:\\Windows\\System32;C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps;C:\\Users\\me\\.local\\bin;C:\\Users\\me\\.claude\\local");
    expect(env.PLANNOTATOR_PORT).toBeUndefined();
    expect(launchSpawnEnv({ Path: "C:\\a", CLAUDECODE: "1" }, "win32")).toEqual({ PATH: "C:\\a" });
  });

  test("the launch's plain env on macOS and Linux is unchanged", () => {
    expect(launchPlainEnv({ PATH: "/usr/bin:/bin", HOME: "/Users/me" }, ["/Users/me/.local/bin", "/usr/bin"], "darwin")).toEqual({
      PATH: "/usr/bin:/bin:/Users/me/.local/bin",
      HOME: "/Users/me",
    });
    expect(launchPlainEnv({}, [], "linux")).toEqual({ PATH: "" });
  });

  test("an agent environment finds a CLI through Windows' Path", () => {
    const e = createAgentEnvironmentFor({ platform: "win32", homeDir: "C:\\Users\\me", env: { Path: "C:\\nowhere" } });
    // Bun.which gets the folder from Path; it finds nothing there, and never falls back to this process's PATH.
    expect(e.which("plannotator-no-such-cli")).toBeNull();
  });
});

describe("Claude Code's paths on Windows", () => {
  test("the Read rule names the drive as Claude matches it: //c/…", () => {
    expect(claudeReadRule("C:\\Users\\me\\.plannotator\\inbox\\uploads", "win32")).toBe("Read(//c/Users/me/.plannotator/inbox/uploads/**)");
    expect(claudeReadRule("d:/data/uploads\\", "win32")).toBe("Read(//d/data/uploads/**)");
    expect(claudeRulePathOf("E:\\")).toBe("/e");
    // macOS and Linux: as before.
    expect(claudeReadRule("/Users/me/.plannotator/inbox/uploads", "darwin")).toBe("Read(//Users/me/.plannotator/inbox/uploads/**)");
  });

  test("trust: read under any form Claude has written, write the forward-slash one", () => {
    expect(claudeWindowsTrustKeys("C:\\Users\\me\\repo")).toEqual(["C:/Users/me/repo", "c:/Users/me/repo", "C:\\Users\\me\\repo"]);
    expect(claudeWindowsTrustKeys("c:/Users/me/repo")).toEqual(["C:/Users/me/repo", "c:/Users/me/repo", "c:\\Users\\me\\repo"]);
    expect(claudeWindowsTrustKey("C:\\Users\\me\\repo")).toBe("C:/Users/me/repo");
  });
});

describe("commands a person copies on Windows run in PowerShell", () => {
  test("attach and trust: Set-Location, then the command only when the folder was entered", () => {
    expect(claudeAttachCommand("C:\\Users\\me\\it's here", "4f1c9a2e", "win32")).toBe("Set-Location -LiteralPath 'C:\\Users\\me\\it''s here'; if ($?) { claude attach 4f1c9a2e }");
    // PowerShell also ends a single-quoted string at ‘ ’ ‚ ‛: each is doubled.
    expect(claudeTrustCommand("C:\\Users\\me\\Bob’s", "win32")).toBe("Set-Location -LiteralPath 'C:\\Users\\me\\Bob’’s'; if ($?) { claude }");
    // macOS and Linux: as before.
    expect(claudeAttachCommand("/Users/me/it's here", "4f1c9a2e", "darwin")).toBe("cd '/Users/me/it'\\''s here' && claude attach 4f1c9a2e");
    expect(claudeTrustCommand("/Users/me/x", "linux")).toBe("cd '/Users/me/x' && claude");
  });

  test("the permission hook names PowerShell and passes the exit code on; macOS and Linux keep the sh form", () => {
    const self = ["C:\\Users\\Jo Smith\\AppData\\Local\\plannotator\\plannotator.exe"];
    const hook = launchPermissionHooks(self, "win32").PermissionRequest[0]!.hooks[0]!;
    expect(hook).toEqual({
      type: "command",
      shell: "powershell",
      command: "& 'C:\\Users\\Jo Smith\\AppData\\Local\\plannotator\\plannotator.exe' inbox permission-hook; exit $LASTEXITCODE",
      timeout: 345_600,
    });
    expect(launchPermissionHooks(["/Users/Jo Smith/.local/bin/plannotator"], "darwin").PermissionRequest[0]!.hooks[0]).toEqual({
      type: "command",
      command: "'/Users/Jo Smith/.local/bin/plannotator' inbox permission-hook",
      timeout: 345_600,
    });
  });
});

describe("typed folders on Windows", () => {
  const home = "C:\\Users\\Me";
  test("backslashes, / and either drive or folder case all read as the same place under home", () => {
    for (const typed of ["C:\\Users\\Me\\code\\app", "c:/users/me/code/app", "C:/Users/ME\\code\\app\\", "~\\code\\app", "~/code/app"]) {
      expect(windowsTypedUnderHome(typed, home)).toBe("~/code/app");
    }
    expect(windowsTypedUnderHome("C:\\Users\\Me", home)).toBe("~");
  });

  test("another drive or another account is not under home (the any-folder rule judges those)", () => {
    for (const typed of ["D:\\code", "C:\\Users\\Other\\code", "C:\\Users", "\\\\server\\share", "code"]) expect(windowsTypedUnderHome(typed, home)).toBeNull();
  });

  test("system and hidden folders are refused; a drive root and an ordinary folder on another drive are not", () => {
    const env = { systemRoot: "C:\\WINDOWS", programFiles: ["C:\\Program Files", "C:\\Program Files (x86)"], programData: "C:\\ProgramData", home };
    const hidden = new Set(["c:\\users\\me\\appdata", "d:\\vault"]);
    const attributes = (path: string) => (hidden.has(path.toLowerCase()) ? FILE_ATTRIBUTE_HIDDEN : 0x10);
    for (const real of ["C:\\Windows\\System32", "c:\\program files\\Git", "C:\\ProgramData\\x", "D:\\$Recycle.Bin", "E:\\System Volume Information", "C:\\Users", "C:\\Users\\Public", "C:\\Users\\Other\\code"]) {
      expect(windowsFolderRefusal(real, env, attributes)).toBe("system");
    }
    for (const real of ["C:\\Users\\Me\\AppData\\Roaming", "D:\\vault\\notes", "D:\\work\\.git"]) expect(windowsFolderRefusal(real, env, attributes)).toBe("hidden");
    for (const real of ["D:\\", "D:\\footage", "C:\\Users\\Me\\code"]) expect(windowsFolderRefusal(real, env, attributes)).toBeNull();
    // Attributes that can't be read (an access-denied junction) hide a folder; no way to read them hides nothing.
    expect(windowsFolderRefusal("D:\\locked", env, () => null)).toBe("hidden");
    expect(windowsFolderRefusal("D:\\footage", env, () => undefined)).toBeNull();
  });

  test("a typed path outside home is judged by its path alone: system, hidden, else home-only; no drive path is none", () => {
    const env = { systemRoot: "C:\\WINDOWS", programFiles: ["C:\\Program Files"], programData: "C:\\ProgramData", home };
    for (const typed of ["C:\\Windows", "c:/windows/system32", "C:\\Program Files\\Git", "C:\\Users\\Other"]) expect(windowsOutsideHomeRefusal(typed, env)).toBe("system");
    expect(windowsOutsideHomeRefusal("D:\\work\\.git", env)).toBe("hidden");
    for (const typed of ["D:\\x", "d:/footage", "E:\\", " D:\\x "]) expect(windowsOutsideHomeRefusal(typed, env)).toBe("home_only");
    for (const typed of ["code", "\\\\server\\share", "/usr/bin"]) expect(windowsOutsideHomeRefusal(typed, env)).toBeNull();
  });

  test("Hidden and System attributes hide; plain folders, and no attribute reader, do not", () => {
    expect(hiddenByAttributes(FILE_ATTRIBUTE_HIDDEN | 0x10)).toBe(true);
    expect(hiddenByAttributes(FILE_ATTRIBUTE_SYSTEM | 0x10)).toBe(true);
    expect(hiddenByAttributes(0x10)).toBe(false);
    expect(hiddenByAttributes(null)).toBe(true);
    expect(hiddenByAttributes(undefined)).toBe(false);
  });
});

describe("a Windows .cmd CLI starts through cmd.exe", () => {
  const exists = (path: string) => path === "C:\\npm\\claude.cmd";
  test("claude.cmd: the agent jobs' cmd.exe line; an .exe and every other platform: the argv as it is", () => {
    const shim = windowsShimOf(["C:\\npm\\claude.cmd", "--bg", "--name", "Fix the build"], "win32", () => null, exists);
    expect(shim).not.toBeNull();
    expect("argv" in shim! && shim.argv.slice(1)).toEqual(["/d", "/s", "/c", '""C:\\npm\\claude.cmd" "--bg" "--name" "Fix the build""']);
    expect(windowsShimOf(["C:\\bin\\claude.exe", "--bg"], "win32", () => null, (path) => path === "C:\\bin\\claude.exe")).toBeNull();
    expect(windowsShimOf(["/usr/local/bin/claude", "--bg"], "darwin", () => null)).toBeNull();
  });

  test("an argument cmd.exe would misread is refused, never passed", () => {
    const shim = windowsShimOf(["C:\\npm\\claude.cmd", "--name", "100% done"], "win32", () => null, exists);
    expect(shim && "refused" in shim ? shim.refused : null).toContain("Windows command script");
  });
});

describe.skipIf(!WINDOWS)("on Windows, for real", () => {
  test("a key is saved and read back when the Inbox was started from PowerShell 7", async () => {
    const dir = tempDir("vault");
    const security = join(dir, "ps7", "Microsoft.PowerShell.Security");
    mkdirSync(security, { recursive: true });
    writeFileSync(join(security, "Microsoft.PowerShell.Security.psd1"), "@{ ModuleVersion = '7.0.0.0'; PowerShellVersion = '7.0'; CompatiblePSEditions = @('Core'); CmdletsToExport = @('ConvertTo-SecureString', 'ConvertFrom-SecureString') }");
    const before = process.env.PSModulePath;
    process.env.PSModulePath = `${join(dir, "ps7")};${before ?? ""}`;
    try {
      const vault = systemSecretVault({ platform: "win32", dir: join(dir, "secrets"), run: spawnVaultRun, env: process.env, which: () => null });
      await vault.set("prj_1:API_KEY", 'k_"100%" é');
      expect(await vault.get("prj_1:API_KEY")).toBe('k_"100%" é');
    } finally {
      if (before === undefined) delete process.env.PSModulePath;
      else process.env.PSModulePath = before;
    }
  }, 120_000);

  test("an npm CLI gets a message cmd.exe can't carry, as long as a wake may be, whole", async () => {
    const dir = tempDir("npm cli");
    const bin = join(dir, "node_modules", "codex", "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "codex.js"), "process.stdout.write(JSON.stringify(process.argv.slice(2)));");
    writeFileSync(join(dir, "codex.cmd"), [
      "@ECHO off", "GOTO start", ":find_dp0", "SET dp0=%~dp0", "EXIT /b", ":start", "SETLOCAL", "CALL :find_dp0", "",
      'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ") ELSE (", '  SET "_prog=node"', "  SET PATHEXT=%PATHEXT:;.JS;=;%", ")", "",
      'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\codex\\bin\\codex.js" %*', "",
    ].join("\r\n"));
    const environment = createAgentEnvironmentFor({ platform: "win32", homeDir: dir, env: { ...process.env } });
    const said = `He said "100% done!" ^&| it's\nC:\\x\\ é ${'"word" '.repeat(3_300)}`;
    const args = ["queue", "--thread=1", `--message=${said}`];
    const run = await environment.run([join(dir, "codex.cmd"), ...args], { timeoutMs: 60_000 });
    expect(run.stderr).toBe("");
    expect(JSON.parse(run.stdout)).toEqual(args);
  }, 120_000);

  const powershell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const ps = (line: string, cwd?: string) =>
    spawnSync(powershell, ["-NoProfile", "-NonInteractive", "-Command", line], { encoding: "utf8", timeout: 60_000, windowsHide: true, ...(cwd ? { cwd } : {}) });

  test("the attach command enters a folder named with quotes, and runs nothing when it can't", () => {
    const dir = join(tempDir("ps"), "it's Bob’s");
    mkdirSync(dir);
    // A file made where the command ran (Windows PowerShell's stdout would turn ’ into ' in the runner's code page).
    ps(powerShellInFolder(dir, "$null = New-Item -ItemType File -Name entered"));
    expect(existsSync(join(dir, "entered"))).toBe(true);
    const missing = ps(powerShellInFolder(join(dir, "nope"), "$null = New-Item -ItemType File -Name ran"), dir);
    expect(existsSync(join(dir, "ran"))).toBe(false);
    expect(missing.stderr).toContain("nope");
  }, 120_000);

  test("Open in Terminal waits for the Inbox's process to end before the session opens, and marks that its window came up", async () => {
    const dir = join(tempDir("once-ended"), "it's here");
    mkdirSync(dir);
    const held = Bun.spawn(["powershell.exe", "-NoProfile", "-Command", "Start-Sleep -Seconds 4"], { stdout: "ignore", stderr: "ignore", windowsHide: true });
    const line = powerShellOnceEnded(held.pid, `Set-Content -LiteralPath ${powerShellLiteral(join(dir, "ran"))} -Value 1`, join(dir, "opened"));
    const window = Bun.spawn(["powershell.exe", "-NoProfile", "-Command", line], { stdout: "ignore", stderr: "ignore", windowsHide: true });
    while (!existsSync(join(dir, "opened")) && window.exitCode === null) await Bun.sleep(50);
    expect(existsSync(join(dir, "opened"))).toBe(true);
    expect(existsSync(join(dir, "ran"))).toBe(false);
    expect(await window.exited).toBe(0);
    expect(held.exitCode).toBe(0);
    expect(existsSync(join(dir, "ran"))).toBe(true);
  }, 60_000);

  test("copying a Pi attach command does not change the parent shell's Inbox environment", () => {
    const dir = join(tempDir("pi-attach"), "it's here");
    mkdirSync(dir);
    const attach = piAttachCommand(dir, "5e18452a-2396-4f3e-ba15-c0c58cec3e55", dir, undefined, "win32");
    const run = ps(`$env:PLANNOTATOR_INBOX_TOOL = '0'; Remove-Item Env:PLANNOTATOR_DATA_DIR -ErrorAction SilentlyContinue; function pi { [Console]::WriteLine($env:PLANNOTATOR_INBOX_TOOL); [Console]::WriteLine($env:PLANNOTATOR_DATA_DIR); throw 'failed inside pi' }; try { ${attach} } catch {}; [Console]::WriteLine($env:PLANNOTATOR_INBOX_TOOL); [Console]::WriteLine((Test-Path Env:PLANNOTATOR_DATA_DIR))`);
    expect(run.status).toBe(0);
    expect(run.stdout.trim().split(/\r?\n/)).toEqual(["1", dir, "0", "False"]);
  });

  test("OpenCode's copied commands give it the session and the password, count as a watcher while it runs, and leave the shell as it was", () => {
    const dir = join(tempDir("opencode-attach"), "it's here");
    mkdirSync(dir);
    const secret = join(dir, "server.env");
    writeFileSync(secret, "pass'word");
    const watch = openCodeWatchCommand("opencode2.cmd", dir, "ses_1", "http://127.0.0.1:4096", secret, join(dir, "list.watch.ses_1"), "win32");
    const attach = openCodeAttachCommand("opencode2.cmd", dir, "ses_1", dir, "win32");
    writeFileSync(join(dir, "opencode2.cmd"), `@echo off\r\necho [%OPENCODE_PASSWORD%][%PLANNOTATOR_INBOX_LAUNCHED_SESSION%][%*]\r\ndir /b "%~dp0list.watch.*" 2>nul\r\n`);
    const run = ps(`$env:Path = ${powerShellLiteral(dir)} + ';' + $env:Path; ${watch}; ${attach}; [Console]::WriteLine("[$env:OPENCODE_PASSWORD][$env:PLANNOTATOR_INBOX_LAUNCHED_SESSION]"); [Console]::WriteLine((Get-ChildItem ${powerShellLiteral(dir)} -Filter 'list.watch.*').Count)`);
    const lines = run.stdout.trim().split(/\r?\n/);
    expect(lines[0]).toBe("[pass'word][][--server http://127.0.0.1:4096 --session ses_1]");
    expect(lines[1]).toMatch(/^list\.watch\.ses_1\.\d+$/);
    expect(lines.slice(2)).toEqual(["[][ses_1][--standalone --session ses_1]", "[][]", "0"]);
  }, 60_000);

  test("a launch reads the .cmd files npm, pnpm, yarn and Pi's installer write, down to the program and its script", () => {
    const dir = tempDir("cli-shims");
    const put = (path: string, text = "") => {
      const file = join(dir, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
      return file;
    };
    const node = put("runtimes\\node.exe");
    const bun = put("npm\\node_modules\\bun\\bin\\bun.exe");
    const codex = put("npm\\node_modules\\@openai\\codex\\bin\\codex.js");
    const omp = put("npm\\node_modules\\@oh-my-pi\\pi-coding-agent\\dist\\cli.js");
    const opencode = put("npm\\node_modules\\@opencode\\cli\\bin\\opencode.exe");
    const pnpmCodex = put("pnpm\\global\\v11\\ab\\node_modules\\@openai\\codex\\bin\\codex.js");
    const piLauncher = put("pi\\pi-launcher.js");
    const npm = (program: string, script: string) =>
      `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\nIF EXIST "%dp0%\\${program}.exe" (\r\n  SET "_prog=%dp0%\\${program}.exe"\r\n) ELSE (\r\n  SET "_prog=${program}"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\n\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${script}" %*\r\n`;
    const npmExe = (file: string) => `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n"%dp0%\\${file}"   %*\r\n`;
    const npmCodex = put("npm\\codex.cmd", npm("node", "node_modules\\@openai\\codex\\bin\\codex.js"));
    const npmBun = put("npm\\bun.cmd", npmExe("node_modules\\bun\\bin\\bun.exe"));
    const which = (name: string) => ({ node, bun: npmBun })[name] ?? null;
    const argv = (file: string) => launchCliArgv([file, "a \"b\" %c"], "win32", which);
    const last = "a \"b\" %c";
    expect(argv(npmCodex)).toEqual([node, codex, last]);
    expect(argv(put("npm\\omp.cmd", npm("bun", "node_modules\\@oh-my-pi\\pi-coding-agent\\dist\\cli.js")))).toEqual([bun, omp, last]);
    expect(argv(put("npm\\opencode2.cmd", npmExe("node_modules\\@opencode\\cli\\bin\\opencode.exe")))).toEqual([opencode, last]);
    const target = "..\\global\\v11\\ab\\node_modules\\@openai\\codex\\bin\\codex.js";
    expect(argv(put("pnpm\\bin\\codex.cmd", `@SETLOCAL\r\n@IF EXIST "%~dp0\\node.exe" (\r\n  "%~dp0\\node.exe"  "%~dp0\\${target}" %*\r\n) ELSE (\r\n  @SET PATHEXT=%PATHEXT:;.JS;=;%\r\n  node  "%~dp0\\${target}" %*\r\n)\r\n`))).toEqual([node, pnpmCodex, last]);
    expect(argv(put("yarn\\codex.cmd", `@"%~dp0\\..\\npm\\codex.cmd"   %*\r\n`))).toEqual([node, codex, last]);
    expect(argv(put("pi\\pi.cmd", '@echo off\r\nSET "node=node"\r\n"%node%" "%~dp0pi-launcher.js" %*\r\n'))).toEqual([node, piLauncher, last]);
    expect(() => argv(put("other\\python-tool.cmd", npm("python", "..\\npm\\node_modules\\@openai\\codex\\bin\\codex.js")))).toThrow(/can't tell which program/);
    expect(() => launchCliArgv([npmCodex], "win32", () => null)).toThrow(/Node\.js is not on the Inbox's PATH/);
  });

  test("the permission hook line passes every argument whole and the program's exit code on", () => {
    const node = Bun.which("node");
    if (!node) return;
    const dir = tempDir("hook");
    const script = join(dir, "echo args.js");
    writeFileSync(script, "require('fs').writeFileSync(process.argv[2], JSON.stringify(process.argv.slice(3))); process.exit(3)");
    const out = join(dir, "out.json");
    const args = ["inbox", "it's", "a b", "$env:PATH", "‘quoted’"];
    const run = ps(powerShellCommandLine([node, script, out, ...args]));
    expect(run.status).toBe(3);
    expect(JSON.parse(readFileSync(out, "utf8"))).toEqual(args);
  }, 120_000);

  test("Hidden and System folders under home are hidden; an attrib +h folder is not listed or opened", () => {
    const home = tempDir("home");
    for (const dir of ["code", "secret", "plain"]) mkdirSync(join(home, dir));
    expect(spawnSync("attrib", ["+h", join(home, "secret")]).status).toBe(0);
    expect(windowsAttributesOf(join(home, "plain"))).toBeNumber();
    expect(windowsFolderHidden(join(home, "secret"))).toBe(true);
    expect(windowsFolderHidden(join(home, "plain"))).toBe(false);
    expect(windowsFolderHidden(join(home, "missing"))).toBe(true);
    const listed = listHomeFolders(home, "~");
    expect("folders" in listed ? listed.folders : null).toEqual(["code", "plain"]);
    expect(resolveHomeFolder(home, "~\\secret")).toEqual({ ok: false, refused: "hidden" });
    // Typed with backslashes, another drive-letter case, another folder case: the same folder.
    const typed = `${home.slice(0, 1).toLowerCase()}${home.slice(1).toUpperCase()}\\code`;
    expect(resolveHomeFolder(home, typed)).toMatchObject({ ok: true, exists: true, shown: "~/code" });
    // Outside home: another drive is home-only for now, the Windows folder is a system one (never "isn't a full path").
    expect(resolveHomeFolder(home, "D:\\elsewhere")).toEqual({ ok: false, refused: "home_only" });
    expect(resolveHomeFolder(home, process.env.SystemRoot ?? "C:\\Windows")).toEqual({ ok: false, refused: "system" });
  });

  test("a junction in home that leads to the Windows folder is never listed or opened", () => {
    const home = tempDir("junction");
    mkdirSync(join(home, "code"));
    // A junction needs no admin rights; it lands outside home, where Windows' own folder rules judge it.
    const junction = join(home, "win");
    symlinkSync(process.env.SystemRoot ?? "C:\\Windows", junction, "junction");
    try {
      const listed = listHomeFolders(home, "~");
      expect("folders" in listed ? listed.folders : null).toEqual(["code"]);
      expect(resolveHomeFolder(home, "~/win")).toEqual({ ok: false, refused: "system" });
      expect(resolveHomeFolder(home, "~/win/System32")).toEqual({ ok: false, refused: "system" });
    } finally {
      // The junction alone (rmdir removes the link, never what it leads to), before the scratch folder's removal.
      rmdirSync(junction);
    }
  });

  test("a .cmd CLI found through Path runs through cmd.exe with its arguments whole", async () => {
    const bin = tempDir("cmd");
    writeFileSync(join(bin, "fake-agent.cmd"), "@echo off\r\necho [%~1] [%~2]\r\n");
    const e = createAgentEnvironmentFor({ platform: "win32", homeDir: bin, env: withEnvPath({ ...process.env } as Record<string, string>, `${bin};${process.env.SystemRoot}\\System32`, "win32") });
    const found = e.which("fake-agent");
    expect(found?.toLowerCase()).toBe(join(bin, "fake-agent.cmd").toLowerCase());
    const result = await e.run([found!, "--name", "Fix the build"], { timeoutMs: 30_000 });
    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe("[--name] [Fix the build]");
  }, 60_000);

  test("a .cmd CLI that runs past its limit is ended with its whole tree, not cmd.exe alone", async () => {
    const node = Bun.which("node");
    if (!node) return;
    const bin = tempDir("tree");
    const pidFile = join(bin, "pid");
    writeFileSync(join(bin, "child.js"), `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setTimeout(() => {}, 60000)`);
    writeFileSync(join(bin, "slow-agent.cmd"), `@echo off\r\n"${node}" "${join(bin, "child.js")}"\r\n`);
    const e = createAgentEnvironmentFor({ platform: "win32", homeDir: bin, env: withEnvPath({ ...process.env } as Record<string, string>, `${bin};${process.env.SystemRoot}\\System32`, "win32") });
    const started = e.run([join(bin, "slow-agent.cmd")], { timeoutMs: 4_000 });
    const result = await started;
    expect(result.timedOut).toBe(true);
    const pid = Number(readFileSync(pidFile, "utf8"));
    await Bun.sleep(500);
    let alive = true;
    try {
      process.kill(pid, 0);
    } catch {
      alive = false;
    }
    if (alive) process.kill(pid);
    expect(alive).toBe(false);
  }, 60_000);
});
