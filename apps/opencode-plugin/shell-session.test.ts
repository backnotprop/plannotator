/**
 * Which session an OpenCode shell command is named for (shell-session.ts), over the two hooks OpenCode 2 gives. What
 * regresses if one fails: a coordinator's commands refused in OpenCode, or worse, sent as another session on a shared
 * server. The real OpenCode 2 is in inbox-v2.test.ts.
 */
import { expect, test } from "bun:test";
import { registerShellSession } from "./shell-session";

type Callback = (event: Record<string, unknown>) => Promise<void> | void;

async function plugin(parents: Record<string, string> = {}) {
  const hooks = new Map<string, Callback>();
  const domain = { hook: async (name: string, callback: Callback) => void hooks.set(name, callback) };
  expect(await registerShellSession({ tool: domain, shell: domain }, async (id) => parents[id] ?? id)).toBe(true);
  return {
    call: (id: string, sessionID: string, command: string) => hooks.get("execute.before")!({ tool: "shell", id, sessionID, input: { command } }),
    end: (id: string) => hooks.get("execute.after")!({ id }),
    /** The tag the shell started for `command` gets. */
    shell: async (command: string, env: Record<string, string> = {}) => {
      await hooks.get("create.before")!({ command, cwd: "/ledger", env });
      return env.PLANNOTATOR_SESSION_TAG ?? null;
    },
  };
}
const LIST = "plannotator inbox coordinator list";

test("a command names the session that ran it, a subagent's its root, and replaces a tag OpenCode inherited", async () => {
  const p = await plugin({ ses_child: "ses_root" });
  await p.call("1", "ses_a", LIST);
  expect(await p.shell(LIST, { PLANNOTATOR_SESSION_TAG: "claude-code:outer" })).toBe("opencode:ses_a");
  await p.call("2", "ses_child", `cd /ledger && "/opt/bin/plannotator" inbox coordinator usage`);
  expect(await p.shell(`cd /ledger && "/opt/bin/plannotator" inbox coordinator usage`)).toBe("opencode:ses_root");
});

test("two sessions waiting on the same command: neither is named; once one ended, the other is", async () => {
  const p = await plugin();
  await p.call("1", "ses_a", LIST);
  await p.call("2", "ses_b", LIST);
  expect(await p.shell(LIST)).toBeNull();
  await p.end("1");
  expect(await p.shell(LIST)).toBe("opencode:ses_b");
});

test("one call names one shell: the same command run later by someone else is not it", async () => {
  const p = await plugin();
  await p.call("1", "ses_a", LIST);
  await p.shell(LIST);
  expect(await p.shell(LIST)).toBeNull();
});

test("any other command is left alone, another agent started there too", async () => {
  const p = await plugin();
  for (const [i, command] of ["pi -p 'fix it'", "plannotator review", "git status"].entries()) {
    await p.call(String(i), "ses_a", command);
    expect(await p.shell(command)).toBeNull();
  }
});

test("an OpenCode without the shell hook: nothing registered", async () => {
  expect(await registerShellSession({ tool: { hook: () => { throw new Error("registered"); } } }, async (id) => id)).toBe(false);
});
