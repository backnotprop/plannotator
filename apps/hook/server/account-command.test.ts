/**
 * `plannotator login`, `whoami` and `logout`, run in-process against a stand-in sign-in service
 * (tests/helpers/stand-in-sign-in.ts). The key goes to the vault's file store under a temp data dir, never the real
 * Keychain; the stand-in plays the browser, so none opens. What a person reads, and the exit codes, are what can regress.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxDevices } from "@plannotator/shared/inbox/devices";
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
  let opened = 0;
  /** `site: false`: no PLANNOTATOR_ACCOUNT_URL, and signing in not live: off. */
  let site = true;
  const run = (command: "login" | "logout" | "whoami", ...args: string[]) =>
    runAccountCommand(command, args, {
      dataDir,
      env: { ...(site ? { PLANNOTATOR_ACCOUNT_URL: service.origin } : {}), ...env },
      live: false,
      out: (line) => said.push(line),
      err: (line) => said.push(`! ${line}`),
      open: (url) => ((opened += 1), service.browse(url)),
      vault: fileVault(secrets),
      sleep: async () => {},
      computerName: () => "Studio",
    });
  /** What was said since the last read. */
  const read = () => said.splice(0).join("\n");
  return { dataDir, secrets, service, run, read, opened: () => opened, offline: () => void (site = false) };
}

test("signing in off (not live, no test site): one plain line each, no browser, nothing on the network", async () => {
  const w = world();
  w.offline();
  expect(await w.run("login")).toBe(1);
  expect(w.read()).toBe("! Signing in isn't available yet.");
  // Not signed in is simply true; nothing says to sign in while it can't be done.
  expect(await w.run("whoami")).toBe(1);
  expect(w.read()).toBe("Not signed in.");
  expect(await w.run("logout")).toBe(0);
  expect(w.read()).toBe("Not signed in.");
  expect(await w.run("login", "--no-browser")).toBe(1);
  expect(w.opened()).toBe(0);
  expect(w.service.calls).toHaveLength(0);
});

test("signing in off, but this computer signed in before: whoami and logout keep working", async () => {
  const w = world();
  await w.run("login");
  w.read();
  w.offline();
  expect(await w.run("whoami")).toBe(0);
  expect(w.read()).toBe("Charlie Dunn (charlie@acme.example)\nThis computer: Studio");
  expect(await w.run("logout")).toBe(0);
  expect(w.read()).toBe("Signed out.");
  expect(await w.run("login")).toBe(1);
  expect(w.read()).toBe("! Signing in isn't available yet.");
});

test("logout with a phone paired in a tied mailbox says, in one line, that the phone was disconnected", async () => {
  const w = world();
  await w.run("login");
  w.read();
  InboxDevices.open(w.dataDir).add({ id: "dev_phone", name: "iPhone", platform: "ios", token: "tok_x", secret: "s", at: new Date().toISOString() });
  writeFileSync(join(w.dataDir, "inbox", "relay.json"), JSON.stringify({ v: 1, url: "http://127.0.0.1:9", mailbox_id: "mbx", secret: "x", account: { sub: "usr_charlie", sid: "sin_1" } }));
  expect(await w.run("logout")).toBe(0);
  expect(w.read()).toBe("Signed out. Phones paired with this computer were disconnected; pair them again to use them.");
  expect(JSON.parse(readFileSync(join(w.dataDir, "inbox", "relay.json"), "utf8")).account).toBeUndefined();
});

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

test("a key that cannot be read (a locked vault): whoami never says the computer was removed, and logout says the service was not reached", async () => {
  const w = world();
  await w.run("login");
  w.read();
  InboxDevices.open(w.dataDir).add({ id: "dev_phone", name: "iPhone", platform: "ios", token: "tok_x", secret: "s", at: new Date().toISOString() });
  writeFileSync(join(w.dataDir, "inbox", "relay.json"), JSON.stringify({ v: 1, url: "http://127.0.0.1:9", mailbox_id: "mbx", secret: "x", account: { sub: "usr_charlie", sid: "sin_1" } }));
  // The key is kept but cannot be read, as a locked Keychain answers.
  const locked = { ...fileVault(w.secrets), get: async () => Promise.reject(new Error("locked")), remove: async () => Promise.reject(new Error("locked")) };
  const run = (command: "whoami" | "logout") =>
    runAccountCommand(command, [], { dataDir: w.dataDir, env: { PLANNOTATOR_ACCOUNT_URL: w.service.origin! }, live: false, out: (l) => said.push(l), err: (l) => said.push(`! ${l}`), vault: locked });
  const said: string[] = [];
  const calls = w.service.calls.length;
  expect(await run("whoami")).toBe(1);
  expect(said.splice(0)).toEqual(["! Couldn't reach the sign-in service."]);
  expect(await run("logout")).toBe(0);
  expect(said.splice(0)).toEqual(["Signed out on this computer. Couldn't reach the sign-in service to end the sign-in there."]);
  // Nothing was sent without the key.
  expect(w.service.calls.length).toBe(calls);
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
