/** Codex accounts (inbox-codex-accounts.ts) against a fake `codex` (tests/helpers/fake-codex-accounts.ts), never the real one. */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installFakeCodexAccounts } from "../../tests/helpers/fake-codex-accounts";
import { waitFor } from "../../tests/helpers/inbox-world";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { createInboxCodexAccount } from "./inbox-codex-account";
import { createCodexAccounts } from "./inbox-codex-accounts";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const MAIN = { email: "main@fake.test", userId: "user-main", plan: "pro", used: [30, 60] as [number, number] };
const SPARE = { email: "spare@fake.test", userId: "user-spare", plan: "plus", used: [5, 8] as [number, number] };

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const undo of cleanup.splice(0).reverse()) undo();
});

function setup({ signInLimitMs, before }: { signInLimitMs?: number; before?: (root: string) => void } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pn-codex-accts-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const home = join(root, "home");
  const dataDir = join(root, "data");
  mkdirSync(home);
  mkdirSync(join(dataDir, "inbox"), { recursive: true });
  before?.(dataDir);
  const fake = installFakeCodexAccounts(join(root, "fake"));
  fake.signIn(join(home, ".codex"), MAIN);
  const environment = () => createAgentEnvironmentFor({ platform: process.platform, homeDir: home, env: { HOME: home, PATH: `${fake.bin}:/usr/bin:/bin`, OPENAI_API_KEY: "stand-in" } });
  const main = createInboxCodexAccount({ environment, dataDir, extraClis: [] });
  const accounts = createCodexAccounts({ environment, main, dataDir, extraClis: [], ...(signInLimitMs ? { signInLimitMs } : {}) });
  cleanup.push(() => (accounts.stop(), main.stop()));
  const folders = () => (existsSync(join(dataDir, "accounts", "codex")) ? readdirSync(join(dataDir, "accounts", "codex")) : []);
  const ended = (id: string) => waitFor("the sign-in to end", () => accounts.status(id)?.state !== "signing_in");
  const mainLogin = () => JSON.parse(readFileSync(join(home, ".codex", "auth.json"), "utf8"));
  return { root, home, dataDir, fake, accounts, folders, ended, mainLogin };
}

const five = (row: { account: unknown } | undefined) => (row?.account as { limits?: { used_percent: number }[] }).limits?.[0]?.used_percent;

describe("Codex accounts", () => {
  test("this computer's window signs in by a link that hands back; the account is read from its own folder, then Remove signs it out and leaves Main alone", async () => {
    const t = setup();
    const started = await t.accounts.add("Spare", { here: true });
    expect(started).toMatchObject({ state: "signing_in", code: false, url: expect.stringContaining("redirect_uri=http%3A%2F%2F127.0.0.1") });
    expect(started).not.toHaveProperty("userCode");
    t.fake.approve(SPARE);
    await t.ended(started.id);
    expect(t.accounts.status(started.id)).toEqual({ state: "done" });

    const read = await t.accounts.read();
    expect(read.accounts.map((row) => [row.number, row.name, row.id, five(row)])).toEqual([
      [1, "Main", undefined, 30],
      [2, "Spare", started.id, 5],
    ]);
    expect(JSON.stringify(read)).not.toMatch(/fake\.test|user-/);
    const dir = join(t.dataDir, "accounts", "codex", started.id);
    // A key in the Inbox's environment outranks a folder's login, so only Main's Codex gets it.
    expect(t.fake.calls().filter((call) => call.home === dir).every((call) => call.keys.length === 0)).toBe(true);

    expect(await t.accounts.remove(started.id)).toEqual({ state: "removed" });
    expect(t.folders()).toEqual([]);
    expect((await t.accounts.read()).accounts).toHaveLength(1);
    expect(t.fake.calls("account/logout").map((call) => call.home)).toEqual([dir]);
    expect(t.mainLogin()).toEqual(MAIN);
  });

  test("anywhere else, and a second sign-in at once, gets a short code to type, so neither ends the other", async () => {
    const t = setup();
    const link = await t.accounts.add("One", { here: true });
    const second = await t.accounts.add("Two", { here: true });
    const phone = await t.accounts.add("Three");
    for (const one of [second, phone]) expect(one).toMatchObject({ state: "signing_in", url: "https://auth.openai.test/codex/device", userCode: "ABCD-12345" });
    expect(t.accounts.status(link.id)?.state).toBe("signing_in");
    for (const { id } of [link, second, phone]) expect(await t.accounts.remove(id)).toEqual({ state: "removed" });
    expect(t.folders()).toEqual([]);
    // With the first one gone, the link is free again.
    const again = await t.accounts.add("Four", { here: true });
    expect(again).not.toHaveProperty("userCode");
  });

  test("the same account again adds nothing, names its row, and is not signed out; another workspace of the same person is another account", async () => {
    const t = setup();
    const same = await t.accounts.add("Again", { here: true });
    t.fake.approve(MAIN);
    await t.ended(same.id);
    expect(t.accounts.status(same.id)).toEqual({ state: "duplicate", sameAs: 1 });
    expect(t.folders()).toEqual([]);
    expect(t.fake.calls("account/logout")).toEqual([]);

    const work = await t.accounts.add("Work", { here: true });
    t.fake.approve({ ...MAIN, plan: "business", workspace: "Work" });
    await t.ended(work.id);
    expect(t.accounts.status(work.id)).toEqual({ state: "done" });
  });

  test("a sign-in cancelled, refused or left too long leaves no folder and no entry", async () => {
    const t = setup({ signInLimitMs: 400 });
    const left = await t.accounts.add("Left", { here: true });
    await t.ended(left.id);
    expect(t.accounts.status(left.id)).toEqual({ state: "failed" });
    t.fake.refuse("login");
    expect((await t.accounts.add("Refused")).state).toBe("failed");
    expect(t.folders()).toEqual([]);
    expect((await t.accounts.read()).accounts).toHaveLength(1);
  });

  test("an account that cannot be signed out is kept, so Remove can be tried again", async () => {
    const t = setup();
    const { id } = await t.accounts.add("Spare", { here: true });
    t.fake.approve(SPARE);
    await t.ended(id);
    t.fake.refuse("logout");
    expect(await t.accounts.remove(id)).toEqual({ state: "failed" });
    expect((await t.accounts.read()).accounts).toHaveLength(2);
    t.fake.refuse("logout", false);
    expect(await t.accounts.remove(id)).toEqual({ state: "removed" });
    expect(await t.accounts.remove(id)).toEqual({ state: "not_found" });
  });

  test("a folder an earlier Inbox left mid sign-in is signed out and cleared; a listed one and Claude's list stay", async () => {
    const old = new Date(Date.now() - 24 * 3_600_000);
    const t = setup({
      before: (dataDir) => {
        writeFileSync(join(dataDir, "inbox", "accounts.json"), JSON.stringify({ claude: [{ id: "c", name: "C" }], codex: [{ id: "kept", name: "Kept" }] }));
        for (const [id, login] of [["kept", SPARE], ["left", { email: "left@fake.test" }]] as const) {
          const dir = join(dataDir, "accounts", "codex", id);
          mkdirSync(dir, { recursive: true });
          writeFileSync(join(dir, "auth.json"), JSON.stringify(login));
          utimesSync(dir, old, old);
        }
      },
    });
    await t.accounts.sweep();
    expect(t.folders()).toEqual(["kept"]);
    expect(t.fake.calls("account/logout").map((call) => call.home)).toEqual([join(t.dataDir, "accounts", "codex", "left")]);
    const { id } = await t.accounts.add("New", { here: true });
    t.fake.approve({ email: "new@fake.test", userId: "user-new" });
    await t.ended(id);
    const list = JSON.parse(readFileSync(join(t.dataDir, "inbox", "accounts.json"), "utf8"));
    expect(list.claude).toEqual([{ id: "c", name: "C" }]);
    expect(list.codex.map((row: { id: string }) => row.id)).toEqual(["kept", id]);
  });
});
