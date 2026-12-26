/**
 * An Inbox started at login runs with the person's shell settings. What regresses: an opt-out or an own share address in
 * their profile not in force; a line they took out of it living on through Restart; or, when the shell does not answer, a
 * ping or a share going out before their opt-outs are known.
 */
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { createLoginEnv } from "./inbox-launch-env";
import { LOGIN_START_ENV, loginStartEnv, loginStartOf, retryLoginStart } from "./inbox-login-start";

const ITEM = { HOME: "/h", PATH: "/usr/bin", PLANNOTATOR_DATA_DIR: "/data", [LOGIN_START_ENV]: "1" };
const mark = (env: Record<string, string | undefined>) => loginStartOf(env[LOGIN_START_ENV])!;

test("the shell's values are in force, and a line taken out of the profile is gone after a Restart", async () => {
  const profile = { PATH: "/opt/bin:/usr/bin", NO_ANON_PING: "1", CODEX_HOME: "/c", PLANNOTATOR_SHARE_URL: "https://share.example.com", PLANNOTATOR_DATA_DIR: "/other", PWD: "/h" };
  const first = await loginStartEnv(ITEM, mark(ITEM), async (base) => ({ ...base, ...profile }));
  expect({ ...first, [LOGIN_START_ENV]: undefined }).toEqual({ ...profile, HOME: "/h", PLANNOTATOR_DATA_DIR: "/data", PWD: undefined });
  expect(mark(first).read).toBe(true);

  const again = await loginStartEnv(first, mark(first), async (base) => ({ ...base, NO_ANON_PING: "1" }));
  expect(again.NO_ANON_PING).toBe("1");
  expect([again.CODEX_HOME, again.PLANNOTATOR_SHARE_URL]).toEqual([undefined, undefined]);
});

test("a shell that does not answer: no ping and no sharing, until a later read brings the real values", async () => {
  const env = (await loginStartEnv(ITEM, mark(ITEM), async () => null)) as NodeJS.ProcessEnv;
  expect(env).toMatchObject({ NO_ANON_PING: "1", PLANNOTATOR_SHARE: "disabled" });
  let reads = 0;
  const done = await retryLoginStart(env, mark(env), async (base) => (++reads < 3 ? null : { ...base, PLANNOTATOR_SHARE_URL: "https://share.example.com" }), async () => {});
  expect(reads).toBe(3);
  expect([env.NO_ANON_PING, env.PLANNOTATOR_SHARE, env.PLANNOTATOR_SHARE_URL]).toEqual([undefined, undefined, "https://share.example.com"]);
  expect(done).toEqual({ read: true, names: ["PLANNOTATOR_SHARE_URL"] });
});

test("a shell too slow at a Restart: the values of the last read stay, PATH too, and the next Restart reads again", async () => {
  const profile = { PATH: "/opt/bin:/usr/bin", NO_ANON_PING: "1", PLANNOTATOR_SHARE_URL: "https://share.example.com" };
  const first = await loginStartEnv(ITEM, mark(ITEM), async (base) => ({ ...base, ...profile }));
  const slow = await loginStartEnv(first, mark(first), async () => null);
  expect(slow).toEqual(first);
  const next = await loginStartEnv(slow, mark(slow), async (base) => base);
  expect([next.NO_ANON_PING, next.PLANNOTATOR_SHARE_URL]).toEqual([undefined, undefined]);
});

test("an unread shell: nothing with the person's words goes to a default service that they may have replaced", async () => {
  const words = ["PLANNOTATOR_RELAY_URL", "PLANNOTATOR_FEEDBACK_URL", "PLANNOTATOR_OPINION_URL"];
  const env = (await loginStartEnv(ITEM, mark(ITEM), async () => null)) as NodeJS.ProcessEnv;
  expect(words.map((name) => env[name])).toEqual(["off", "off", "off"]);
  const done = await retryLoginStart(env, mark(env), async (base) => ({ ...base, PLANNOTATOR_RELAY_URL: "https://relay.example.com", PLANNOTATOR_INBOX_PUBLIC_URL: "https://inbox.example.com/" }), async () => {});
  expect(words.map((name) => env[name])).toEqual(["https://relay.example.com", undefined, undefined]);
  expect(env.PLANNOTATOR_INBOX_PUBLIC_URL).toBeUndefined();
  expect(done.read).toBe(true);
});

test("an opt-out the computer itself sets outlives a shell that did not answer", async () => {
  const env = (await loginStartEnv({ ...ITEM, NO_ANON_PING: "yes" }, mark(ITEM), async () => null)) as NodeJS.ProcessEnv;
  await retryLoginStart(env, mark(env), async (base) => base, async () => {});
  expect(env.NO_ANON_PING).toBe("yes");
});

const files: [string, Record<string, string>][] = [
  ["bash", { ".bash_profile": "export NO_ANON_PING=1", ".bashrc": "export PLANNOTATOR_SHARE=disabled" }],
  ["zsh", { ".zprofile": "export NO_ANON_PING=1", ".zshrc": "export PLANNOTATOR_SHARE=disabled" }],
];
for (const [name, profile] of files) {
  const shell = Bun.which(name);
  test.skipIf(process.platform === "win32" || !shell)(`${name}: every file a terminal reads counts, .bashrc without a line for it in .bash_profile too`, async () => {
    const home = mkdtempSync(join(tmpdir(), "plannotator-login-start-"));
    try {
      for (const [file, text] of Object.entries(profile)) writeFileSync(join(home, file), `${text}\n`);
      const env = await createLoginEnv({
        run: (argv, o) => createAgentEnvironmentFor({ platform: process.platform, homeDir: home, env: o.env }).run(argv, { timeoutMs: o.timeoutMs }),
        env: () => ({ HOME: home, SHELL: shell!, PATH: "/usr/bin:/bin" }),
        bashrc: true,
      })();
      expect(env).toMatchObject({ NO_ANON_PING: "1", PLANNOTATOR_SHARE: "disabled" });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
}
