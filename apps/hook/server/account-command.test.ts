/**
 * `plannotator login`, `whoami` and `logout`, run in-process against a stand-in sign-in service
 * (tests/helpers/stand-in-sign-in.ts). The key goes to the vault's file store under a temp data dir, never the real
 * Keychain; the stand-in plays the browser, so none opens. What a person reads, and the exit codes, are what can regress.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileVault } from "@plannotator/server/inbox-secret-vault";
import { standInSignIn } from "../../../tests/helpers/stand-in-sign-in";
import { runAccountCommand } from "./account-command";
import { ACCOUNT_COMMAND_USAGE, HIDDEN_SUBCOMMANDS } from "./cli";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const run of cleanup.splice(0).reverse()) run();
});

function world(env: Record<string, string> = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-account-cli-"));
  cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const service = standInSignIn();
  cleanup.push(() => service.stop());
  const secrets = join(dataDir, "inbox", "secrets");
  const said: string[] = [];
  const run = (command: "login" | "logout" | "whoami", ...args: string[]) =>
    runAccountCommand(command, args, {
      dataDir,
      env: { PLANNOTATOR_ACCOUNT_URL: service.origin, ...env },
      out: (line) => said.push(line),
      err: (line) => said.push(`! ${line}`),
      open: service.browse,
      vault: fileVault(secrets),
      sleep: async () => {},
      computerName: () => "Studio",
    });
  /** What was said since the last read. */
  const read = () => said.splice(0).join("\n");
  return { dataDir, secrets, service, run, read };
}

test("login through the browser, then whoami and logout: the words, the exit codes, and no key anywhere but the vault", async () => {
  const w = world();
  expect(await w.run("whoami")).toBe(1);
  expect(w.read()).toBe("Not signed in. Run 'plannotator login' to sign in.");
  expect(await w.run("login")).toBe(0);
  const login = w.read();
  expect(login).toContain("Opening the sign-in page in your browser. If it doesn't open, go to:");
  expect(login).toContain(`${w.service.origin}/cli/login?redirect_uri=`);
  expect(login).toContain('Signed in as Charlie Dunn (charlie@acme.example). This computer is "Studio".');
  expect(await w.run("login")).toBe(0);
  expect(w.read()).toBe("Already signed in as Charlie Dunn (charlie@acme.example). Run 'plannotator logout' first to switch.");
  expect(await w.run("whoami")).toBe(0);
  expect(w.read()).toBe("Charlie Dunn (charlie@acme.example)\nThis computer: Studio");
  const files = (readdirSync(w.dataDir, { recursive: true }) as string[]).map((name) => join(w.dataDir, name)).filter((path) => !path.startsWith(w.secrets) && statSync(path).isFile());
  expect(files.length).toBeGreaterThan(0);
  for (const path of files) expect(readFileSync(path, "utf8")).not.toContain("pct_");
  expect(await w.run("logout")).toBe(0);
  expect(w.read()).toBe("Signed out.");
  expect(await w.run("logout")).toBe(0);
  expect(w.read()).toBe("Not signed in.");
  expect(w.service.calls.filter((c) => c.path === "/v1/sign-out")).toHaveLength(1);
});

test("login --no-browser prints the short code and the address, and waits for approval", async () => {
  const w = world();
  w.service.mode.device = ["authorization_pending", "authorization_pending", "approve"];
  expect(await w.run("login", "--no-browser")).toBe(0);
  expect(w.read()).toBe(
    [`To sign in, go to ${w.service.origin}/device on any device and enter this code:`, "", "  WDJB-MJHT", "", "Waiting for you to approve…", 'Signed in as Charlie Dunn (charlie@acme.example). This computer is "Studio".'].join("\n"),
  );
  expect(w.service.calls.some((c) => c.path === "/cli/login")).toBe(false);
});

test("over SSH, login uses the code without being asked", async () => {
  const w = world({ SSH_CONNECTION: "10.0.0.2 5000 10.0.0.3 22" });
  expect(await w.run("login")).toBe(0);
  expect(w.read()).toContain("enter this code:");
});

test("denied and expired codes say so and exit 1", async () => {
  const w = world();
  w.service.mode.device = ["access_denied"];
  expect(await w.run("login", "--no-browser")).toBe(1);
  expect(w.read()).toEndWith("! Sign-in was denied.");
  w.service.mode.device = ["expired_token"];
  expect(await w.run("login", "--no-browser")).toBe(1);
  expect(w.read()).toEndWith("! The sign-in code expired. Start again.");
});

test("logout with the service down still forgets the key, and says so", async () => {
  const w = world();
  await w.run("login");
  w.read();
  w.service.mode.down = true;
  expect(await w.run("logout")).toBe(0);
  expect(w.read()).toBe("Signed out on this computer. Couldn't reach the sign-in service to end the sign-in there.");
  expect(await fileVault(w.secrets).get("account:computer_key")).toBeNull();
  w.service.mode.down = false;
  expect(await w.run("whoami")).toBe(1);
});

test("whoami after the computer was removed elsewhere: signed out, the key forgotten; unreachable: one line", async () => {
  const w = world();
  await w.run("login");
  w.read();
  w.service.mode.down = true;
  expect(await w.run("whoami")).toBe(1);
  expect(w.read()).toBe("! Couldn't reach the sign-in service.");
  w.service.mode.down = false;
  for (const key of [...w.service.keys.keys()]) w.service.remove(key);
  expect(await w.run("whoami")).toBe(1);
  expect(w.read()).toBe("Not signed in: this computer was removed or its sign-in expired. Run 'plannotator login' to sign in again.");
  expect(await w.run("whoami")).toBe(1);
  expect(w.read()).toBe("Not signed in. Run 'plannotator login' to sign in.");
});

test("--help prints the usage from cli.ts; an unknown option exits 2; the commands stay unadvertised until approved", async () => {
  const w = world();
  expect(await w.run("login", "--help")).toBe(0);
  expect(w.read()).toBe(ACCOUNT_COMMAND_USAGE.login);
  expect(await w.run("whoami", "--json")).toBe(2);
  expect(w.read()).toBe("! Unknown option: --json\n! Run 'plannotator whoami --help' for usage.");
  for (const command of ["login", "logout", "whoami"]) expect(HIDDEN_SUBCOMMANDS.has(command)).toBe(true);
  expect(w.service.calls).toHaveLength(0);
});
