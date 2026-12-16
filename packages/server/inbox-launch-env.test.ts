import { describe, expect, test } from "bun:test";
import { NO_BROWSER } from "../../tests/helpers/no-browser";
import { CLAUDE_SKIP_PERMISSIONS_ENV, createLoginEnv, LAUNCH_SHELL_SWITCHES, launchPlainEnv, launchSettingsEnv, launchShellSwitches, launchSpawnEnv, launchStartOf, parseMarkedEnv, shellSkipsPermissions } from "./inbox-launch-env";
import { piSpawnEnv } from "./inbox-launch-pi";

const login = {
  PATH: "/usr/bin:/bin",
  HOME: "/Users/me",
  SHELL: "/bin/zsh",
  CLAUDE_CODE_USE_BEDROCK: "1",
  CLAUDE_CONFIG_DIR: "/Users/me/.claude-work",
  CLAUDECODE: "1",
  CLAUDE_CODE_ENTRYPOINT: "cli",
  CLAUDE_CODE_SESSION_ID: "abc",
  CLAUDE_PROJECT_DIR: "/somewhere",
  PLANNOTATOR_SESSION_TAG: "tag",
  PLANNOTATOR_DATA_DIR: "/tmp/inbox-data",
  PLANNOTATOR_ASK_AI_CHILD: "1",
  PLANNOTATOR_PORT: "19432",
  PLANNOTATOR_BROWSER: NO_BROWSER,
  CODEX_THREAD_ID: "t1",
};

describe("launchSpawnEnv", () => {
  test("drops every PLANNOTATOR_* name and the session markers, keeps the person's env", () => {
    const env = launchSpawnEnv(login);
    expect(Object.keys(env).filter((name) => name.startsWith("PLANNOTATOR_"))).toEqual([]);
    for (const name of ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SESSION_ID", "CLAUDE_PROJECT_DIR", "CODEX_THREAD_ID"]) expect(env[name]).toBeUndefined();
    expect(env).toMatchObject({ PATH: "/usr/bin:/bin", HOME: "/Users/me", CLAUDE_CODE_USE_BEDROCK: "1" });
  });

  test("drops the markers a Mistral Vibe shell gives what it runs (an Inbox started from one), keeps the person's Vibe settings", () => {
    const env = launchSpawnEnv({ ...login, VIBE_SESSION: "1", VIBE_CLI: "rust", VIBE_HOME: "/Users/me/.vibe" });
    expect(env.VIBE_SESSION).toBeUndefined();
    expect(env.VIBE_CLI).toBeUndefined();
    expect(env.VIBE_HOME).toBe("/Users/me/.vibe");
  });

  test("the skip-permissions export never rides the --bg env (it would reach the shared supervisor)", () => {
    const shell = { ...login, [CLAUDE_SKIP_PERMISSIONS_ENV]: "1" };
    expect(launchSpawnEnv(shell)[CLAUDE_SKIP_PERMISSIONS_ENV]).toBeUndefined();
  });

  test("an Inbox started from a Rex pane never hands that pane to a background agent (it would wear the person's place and marks)", () => {
    const pane = { REX_SESSION: "session:11111111-2222-4333-8444-555555555555", REX_BLOCK: "block:11111111-2222-4333-8444-666666666666", REX_SERVER: "/tmp/rex.sock", REX_BIN_DIR: "/Applications/Rex.app/Contents/Resources/bin" };
    const fromRex = launchSpawnEnv({ ...login, ...pane, REX_RUNTIME_DIR: "/srv/rex", TERM_PROGRAM: "rex", TERM_PROGRAM_VERSION: "1.0" });
    for (const name of ["REX_SESSION", "REX_BLOCK", "REX_SERVER", "REX_BIN_DIR", "TERM_PROGRAM", "TERM_PROGRAM_VERSION"]) expect(fromRex[name]).toBeUndefined();
    // The person's own setting for where their Rex server is stays.
    expect(fromRex).toMatchObject({ PATH: "/usr/bin:/bin", HOME: "/Users/me", REX_RUNTIME_DIR: "/srv/rex" });
    // Nor another terminal, a Herdr pane or a Conductor workspace: a coordinator would be told it runs there, and `close` would look for it there.
    const others = launchSpawnEnv({ ...login, TERM_PROGRAM: "Apple_Terminal", HERDR_ENV: "1", HERDR_PANE_ID: "w1:p1", CONDUCTOR_WORKSPACE_ID: "w-1" });
    for (const name of ["TERM_PROGRAM", "HERDR_ENV", "HERDR_PANE_ID", "CONDUCTOR_WORKSPACE_ID"]) expect(others[name]).toBeUndefined();
  });
});

describe("the person's Plannotator switches (LAUNCH_SHELL_SWITCHES)", () => {
  // What the login shell exported: the listed switches, and names a launch must never carry.
  const shell = {
    ...login,
    PLANNOTATOR_PLAN_REVIEW: "0",
    PLANNOTATOR_SHARE: "disabled",
    PLANNOTATOR_AI: "disabled",
    PLANNOTATOR_JINA: "0",
    PLANNOTATOR_ANNOTATE_HISTORY: "0",
    PLANNOTATOR_FEEDBACK_HISTORY: "false",
    PLANNOTATOR_GUIDE_HISTORY: "0",
    PLANNOTATOR_SESSION_PROJECT: "/elsewhere",
    PLANNOTATOR_SESSION_ID: "s",
    PLANNOTATOR_TEST_SANDBOX: "1",
    PLANNOTATOR_TEST_LAUNCH_PATH: "/fakes",
    PLANNOTATOR_INBOX_CONNECT: "0",
    PLANNOTATOR_INBOX_TOOL: "0",
    PLANNOTATOR_CLAUDE_MOD: "0",
    PLANNOTATOR_REMOTE: "1",
    PLANNOTATOR_SHARE_URL: "https://share.example.com",
  };
  const switches = (env: Record<string, string>) => Object.fromEntries(Object.entries(env).filter(([name]) => name.startsWith("PLANNOTATOR_") && !["PLANNOTATOR_LAUNCH", "PLANNOTATOR_LAUNCH_KEY", "PLANNOTATOR_LAUNCH_SKIP_RM_PROMPTS", "PLANNOTATOR_INBOX_TOOL", "PLANNOTATOR_DATA_DIR"].includes(name)));
  const listed = Object.fromEntries(LAUNCH_SHELL_SWITCHES.map((name) => [name, shell[name]]));

  test("Claude Code: the listed switches reach the session through its settings file, as the shell set them; nothing else does", () => {
    expect(switches(launchSettingsEnv(shell, { launchId: "lch_1", key: "k", dataDir: null, fullPermissions: false, bypassAvailable: false }))).toEqual(listed);
  });

  test("Pi: the listed switches reach its process; the Inbox tool stays on and the data dir is the Inbox's", () => {
    const env = piSpawnEnv(shell, "/tmp/inbox-data-of-this-inbox");
    expect(switches(env)).toEqual(listed);
    expect(env.PLANNOTATOR_INBOX_TOOL).toBe("1");
    expect(env.PLANNOTATOR_DATA_DIR).toBe("/tmp/inbox-data-of-this-inbox");
  });

  test("only from a login shell read: the Inbox's own env (an agent's or a test's) carries none of them in", async () => {
    const own = { SHELL: "/bin/zsh", HOME: "/Users/me", PATH: "/own", PLANNOTATOR_PLAN_REVIEW: "0", PLANNOTATOR_SHARE: "disabled" };
    const seeds: Record<string, string | undefined>[] = [];
    const read = createLoginEnv({ run: async (_argv, options) => (seeds.push({ ...options.env }), { exitCode: 1, stdout: "" }), env: () => own });
    const fallback = await read();
    expect(switches(seeds[0] as Record<string, string>)).toEqual({});
    expect(switches(launchSettingsEnv(fallback, { launchId: "lch_1", key: "k", dataDir: null, fullPermissions: false, bypassAvailable: false }))).toEqual({});
    expect(switches(piSpawnEnv(fallback, null))).toEqual({});
  });

  test("never the spawn of claude itself (it may start the person's shared supervisor), and only the names the shell set", () => {
    expect(switches(launchSpawnEnv(shell))).toEqual({});
    expect(launchShellSwitches({ PATH: "/bin", PLANNOTATOR_PLAN_REVIEW: "0" })).toEqual({ PLANNOTATOR_PLAN_REVIEW: "0" });
  });
});

describe("launchPlainEnv", () => {
  test("the Inbox's own env for status, stop and respawn: no PLANNOTATOR_* or session marker, the person's CLAUDE_CONFIG_DIR kept, the extra dirs after its PATH", () => {
    const env = launchPlainEnv({ ...login, [CLAUDE_SKIP_PERMISSIONS_ENV]: "1" }, ["/Users/me/.local/bin", "/bin"]);
    expect(Object.keys(env).filter((name) => name.startsWith("PLANNOTATOR_"))).toEqual([]);
    for (const name of ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SESSION_ID", "CLAUDE_PROJECT_DIR", CLAUDE_SKIP_PERMISSIONS_ENV]) expect(env[name]).toBeUndefined();
    // The same config dir for availability, status, stop, respawn and rm as the start uses.
    expect(env.CLAUDE_CONFIG_DIR).toBe("/Users/me/.claude-work");
    expect(env.CLAUDE_CODE_USE_BEDROCK).toBe("1");
    expect(env.PATH).toBe("/usr/bin:/bin:/Users/me/.local/bin");
    expect(env.HOME).toBe("/Users/me");
  });
});

describe("launchSettingsEnv", () => {
  test("copies the shell's own CLAUDE_* values but never a session's, and adds the launch's markers", () => {
    const env = launchSettingsEnv(login, { launchId: "lch_1", key: "k", dataDir: null, fullPermissions: false, bypassAvailable: false });
    expect(env).toEqual({ CLAUDE_CODE_USE_BEDROCK: "1", CLAUDE_CONFIG_DIR: "/Users/me/.claude-work", PATH: "/usr/bin:/bin", PLANNOTATOR_LAUNCH: "lch_1", PLANNOTATOR_LAUNCH_KEY: "k", PLANNOTATOR_LAUNCH_SKIP_RM_PROMPTS: "0" });
  });

  // Claude Code drops its own variable from a settings file and from background sessions, so the launch says it in its own name.
  test("the person's skip-rm-prompts export reaches the session as this launch's id; off is said out loud, so nothing else can turn it on", () => {
    const input = { launchId: "lch_1", key: "k", dataDir: null, fullPermissions: true, bypassAvailable: true };
    for (const value of ["1", "true", "yes", "on"]) expect(launchSettingsEnv({ ...login, [CLAUDE_SKIP_PERMISSIONS_ENV]: value }, input).PLANNOTATOR_LAUNCH_SKIP_RM_PROMPTS).toBe("lch_1");
    for (const value of ["0", "", "false"]) expect(launchSettingsEnv({ ...login, [CLAUDE_SKIP_PERMISSIONS_ENV]: value }, input).PLANNOTATOR_LAUNCH_SKIP_RM_PROMPTS).toBe("0");
    expect(launchSettingsEnv({ ...login, PLANNOTATOR_LAUNCH_SKIP_RM_PROMPTS: "lch_1" }, input).PLANNOTATOR_LAUNCH_SKIP_RM_PROMPTS).toBe("0");
  });

  test("the login PATH reaches the session whoever started its supervisor; the rest of the shell's env never lands in the file", () => {
    const env = launchSettingsEnv({ PATH: "/opt/login/bin:/usr/bin", GH_TOKEN: "secret", HOME: "/Users/me" }, { launchId: "lch_1", key: "k", dataDir: null, fullPermissions: false, bypassAvailable: false });
    expect(env.PATH).toBe("/opt/login/bin:/usr/bin");
    expect(env.GH_TOKEN).toBeUndefined();
    expect(env.HOME).toBeUndefined();
  });

  test("the hook's leave to switch to Full permissions only with the person's consent and not already full; never Claude's export", () => {
    const allowed = launchSettingsEnv(login, { launchId: "lch_1", key: "k", dataDir: "/data/inbox", fullPermissions: false, bypassAvailable: true });
    expect(allowed.PLANNOTATOR_DATA_DIR).toBe("/data/inbox");
    expect(allowed.PLANNOTATOR_LAUNCH_FULL_PERMISSIONS).toBe("1");
    expect(allowed[CLAUDE_SKIP_PERMISSIONS_ENV]).toBeUndefined();
    const full = launchSettingsEnv(login, { launchId: "lch_1", key: "k", dataDir: null, fullPermissions: true, bypassAvailable: true });
    // Bypass is the start's --permission-mode; the export is inert beside a PermissionRequest hook anyway.
    expect(full[CLAUDE_SKIP_PERMISSIONS_ENV]).toBeUndefined();
    // Already full: nothing to switch to.
    expect(full.PLANNOTATOR_LAUNCH_FULL_PERMISSIONS).toBeUndefined();
  });

  test("how a launch starts: the switch, then the person's defaultMode, then the shell's export, then auto; full only with their consent", () => {
    const off = { consent: false, disabled: false };
    const on = { consent: true, disabled: false };
    const cases: [string, Parameters<typeof launchStartOf>[0], { full: boolean; ownMode: boolean; bypass: boolean }][] = [
      // The shell's export set or unset, crossed with the switch unset, on and off (consent recorded).
      ["unset, no export", { setting: null, defaultMode: null, shellSkips: false, ...on }, { full: false, ownMode: false, bypass: true }],
      ["unset, export", { setting: null, defaultMode: null, shellSkips: true, ...on }, { full: true, ownMode: false, bypass: true }],
      ["on, no export", { setting: true, defaultMode: null, shellSkips: false, ...on }, { full: true, ownMode: false, bypass: true }],
      ["on, export", { setting: true, defaultMode: null, shellSkips: true, ...on }, { full: true, ownMode: false, bypass: true }],
      ["off, no export", { setting: false, defaultMode: null, shellSkips: false, ...on }, { full: false, ownMode: false, bypass: true }],
      ["off, export", { setting: false, defaultMode: null, shellSkips: true, ...on }, { full: false, ownMode: false, bypass: true }],
      // The person's own defaultMode comes before the export, and is never forced to auto.
      ["unset, acceptEdits", { setting: null, defaultMode: "acceptEdits", shellSkips: true, ...on }, { full: false, ownMode: true, bypass: true }],
      ["unset, defaultMode bypass", { setting: null, defaultMode: "bypassPermissions", shellSkips: false, ...on }, { full: true, ownMode: false, bypass: true }],
      // The switch off never widens a person's own mode to auto (Full tried, then turned off again).
      ["off, acceptEdits", { setting: false, defaultMode: "acceptEdits", shellSkips: false, ...on }, { full: false, ownMode: true, bypass: true }],
      ["off, default", { setting: false, defaultMode: "default", shellSkips: false, ...on }, { full: false, ownMode: true, bypass: true }],
      ["on, acceptEdits, no consent", { setting: true, defaultMode: "acceptEdits", shellSkips: false, ...off }, { full: false, ownMode: true, bypass: false }],
      // No consent (or bypass disabled by policy): never full, and nothing to switch to.
      ["on, no consent", { setting: true, defaultMode: null, shellSkips: false, ...off }, { full: false, ownMode: false, bypass: false }],
      ["unset, export, no consent", { setting: null, defaultMode: null, shellSkips: true, ...off }, { full: false, ownMode: false, bypass: false }],
      ["on, disabled", { setting: true, defaultMode: null, shellSkips: false, consent: true, disabled: true }, { full: false, ownMode: false, bypass: false }],
    ];
    for (const [name, input, expected] of cases) {
      const { full, ownMode, bypass } = launchStartOf(input);
      expect([name, { full, ownMode, bypass }]).toEqual([name, expected]);
    }
    expect(["1", "true", "yes", "on", "0", "", "false"].map((v) => shellSkipsPermissions({ [CLAUDE_SKIP_PERMISSIONS_ENV]: v }))).toEqual([true, true, true, true, false, false, false]);
  });

  test("bypass mode comes from the launch record alone: the shell's own skip-permissions export is never copied while it is off", () => {
    const shell = { ...login, [CLAUDE_SKIP_PERMISSIONS_ENV]: "1" };
    expect(launchSettingsEnv(shell, { launchId: "lch_1", key: "k", dataDir: null, fullPermissions: false, bypassAvailable: true })[CLAUDE_SKIP_PERMISSIONS_ENV]).toBeUndefined();
  });
});

test("parseMarkedEnv reads only what is between the markers, values with = and newlines whole", () => {
  const mark = "__PLANNOTATOR_LAUNCH_ENV__";
  const stdout = `motd noise\n${mark}A=1\0B=x=y\0C=line1\nline2\0${mark}trailing`;
  expect(parseMarkedEnv(stdout)).toEqual({ A: "1", B: "x=y", C: "line1\nline2" });
  expect(parseMarkedEnv("no markers")).toBeNull();
});

describe("createLoginEnv", () => {
  test("the shell starts from the Inbox's env through the filter, is read on every call, logs names only, and falls back to the plain env", async () => {
    const lines: string[] = [];
    const seeds: Record<string, string | undefined>[] = [];
    const mark = "__PLANNOTATOR_LAUNCH_ENV__";
    const own = { SHELL: "/bin/zsh", HOME: "/Users/me", PATH: "/own", PLANNOTATOR_PORT: "1", CLAUDE_CODE_SESSION_ID: "x", SECRET_OF_THE_INBOX: "y" };
    const read = createLoginEnv({
      run: async (_argv, options) => {
        seeds.push({ ...options.env });
        return seeds.length === 1 ? { exitCode: 0, stdout: `${mark}CLAUDE_SECRET_THING=s3cret-value\0PATH=/bin\0${mark}` } : { exitCode: 1, stdout: "" };
      },
      env: () => own,
      log: (line) => lines.push(line),
    });
    expect(await read()).toEqual({ CLAUDE_SECRET_THING: "s3cret-value", PATH: "/bin" });
    expect(seeds[0]).toEqual({ SHELL: "/bin/zsh", HOME: "/Users/me", PATH: "/own", SECRET_OF_THE_INBOX: "y" });
    expect(await read()).toEqual({ SHELL: "/bin/zsh", HOME: "/Users/me", PATH: "/own", SECRET_OF_THE_INBOX: "y" });
    expect(seeds).toHaveLength(2);
    expect(lines.join("\n")).toContain("CLAUDE_SECRET_THING");
    expect(lines.join("\n")).not.toContain("s3cret-value");
  });

  test("an Inbox started without SHELL still reads the person's own login shell, never plain sh (which would skip their zshrc)", async () => {
    const shells: string[] = [];
    const read = createLoginEnv({
      run: async (argv) => (shells.push(argv[0]!), { exitCode: 1, stdout: "" }),
      env: () => ({ HOME: "/Users/me", PATH: "/own" }),
      accountShell: () => "/bin/zsh",
    });
    await read();
    expect(shells).toEqual(["/bin/zsh"]);
  });

  test("what launchd and the session give (SSH_AUTH_SOCK, a launchctl proxy, LC_*) reaches the shell and the --bg env", async () => {
    const mark = "__PLANNOTATOR_LAUNCH_ENV__";
    const own = { SHELL: "/bin/zsh", HOME: "/Users/me", PATH: "/own", SSH_AUTH_SOCK: "/private/tmp/launchd-1/Listeners", HTTPS_PROXY: "http://proxy:3128", LC_ALL: "en_US.UTF-8" };
    const read = createLoginEnv({
      // A login shell inherits what it was started with and adds its rc's exports.
      run: async (_argv, options) => ({
        exitCode: 0,
        stdout: `${mark}${Object.entries({ ...options.env, CLAUDE_CONFIG_DIR: "/Users/me/.claude-work" })
          .map(([name, value]) => `${name}=${value}`)
          .join("\0")}${mark}`,
      }),
      env: () => own,
    });
    const bg = launchSpawnEnv(await read());
    expect(bg).toMatchObject({ SSH_AUTH_SOCK: own.SSH_AUTH_SOCK, HTTPS_PROXY: own.HTTPS_PROXY, LC_ALL: own.LC_ALL, CLAUDE_CONFIG_DIR: "/Users/me/.claude-work" });
  });

  test("an Inbox started inside a Claude session: that session's names reach neither the shell, the settings file nor the --bg env", async () => {
    const sessionNames = {
      CLAUDE_CODE_SESSION_ID: "parent-session",
      CLAUDE_CODE_MESSAGING_SOCKET: "/tmp/parent.sock",
      CLAUDE_CODE_MESSAGING_TOKEN: "parent-token",
      CLAUDE_PID: "4242",
      CLAUDE_CODE_CHILD_SESSION: "1",
      CLAUDE_CODE_SESSION_ATTENDED: "1",
      CLAUDE_CODE_ENTRYPOINT: "cli",
      CLAUDE_CODE_EXECPATH: "/opt/claude/bin/claude",
      CLAUDECODE: "1",
    };
    const parent = { SHELL: "/bin/zsh", HOME: "/Users/me", PATH: "/own", CLAUDE_CONFIG_DIR: "/Users/me/.claude-work", ...sessionNames };
    const mark = "__PLANNOTATOR_LAUNCH_ENV__";
    const seeds: Record<string, string | undefined>[] = [];
    // Worst case: the shell hands them back anyway (as if inherited), next to the person's own value.
    const echoed = Object.entries({ ...sessionNames, CLAUDE_CONFIG_DIR: "/Users/me/.claude-work", PATH: "/bin" })
      .map(([name, value]) => `${name}=${value}`)
      .join("\0");
    let fail = false;
    const read = createLoginEnv({
      run: async (_argv, options) => {
        seeds.push({ ...options.env });
        return fail ? { exitCode: 1, stdout: "" } : { exitCode: 0, stdout: `${mark}${echoed}${mark}` };
      },
      env: () => parent,
    });
    const names = Object.keys(sessionNames);
    const none = (env: Record<string, string | undefined>) => expect(Object.keys(env).filter((name) => names.includes(name))).toEqual([]);

    const shell = await read();
    none(seeds[0]!);
    const settings = launchSettingsEnv(shell, { launchId: "lch_1", key: "k", dataDir: null, fullPermissions: false });
    none(settings);
    expect(settings.CLAUDE_CONFIG_DIR).toBe("/Users/me/.claude-work");
    none(launchSpawnEnv(shell));
    // The shell could not be read: the Inbox's own env stands in, still without them.
    fail = true;
    const fallback = await read();
    none(fallback);
    none(launchSpawnEnv(fallback));
    none(launchSettingsEnv(fallback, { launchId: "lch_1", key: "k", dataDir: null, fullPermissions: false }));
    // Every other call (status, stop, respawn) runs with the plain env: none there either.
    none(launchPlainEnv(parent, []));
  });
});
