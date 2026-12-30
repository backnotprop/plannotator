/**
 * Bitbucket Cloud in the Inbox's pull request lists (issue 4540), against the fake Bitbucket API: never the real one,
 * never a real token, and no CLI is asked about bitbucket.org.
 */
import { afterEach, beforeEach, expect, test, setDefaultTimeout } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFakeBitbucket, type FakeBitbucket } from "../../tests/test-fixtures/bitbucket/fake-bitbucket";
import { inboxPullStacks, inboxReviewRows } from "@plannotator/core/inbox-types";
import { forgetBitbucketCommandTokens } from "../shared/pr-bitbucket";
import type { PRRuntime } from "@plannotator/shared/pr-types";
import { createInboxPulls } from "./inbox-pulls";
import type { RefRunner } from "./ref-cards";

// A busy machine runs the background reads late.
setDefaultTimeout(30_000);

const TOKEN = "fake-token-never-real-1234567890";
const ENV_KEYS = ["PLANNOTATOR_DATA_DIR", "PLANNOTATOR_BITBUCKET_API_URL", "PLANNOTATOR_BITBUCKET_EMAIL", "PLANNOTATOR_BITBUCKET_TOKEN"] as const;
let saved: Record<string, string | undefined>;
let dataDir: string;
let fake: FakeBitbucket | undefined;

/** gh and glab signed in nowhere: only Bitbucket's own reader can list anything. */
const cliAsked: string[] = [];
const signedOut: RefRunner = async (cli, args) => {
  cliAsked.push(`${cli} ${args.join(" ")}`);
  return { stdout: "", stderr: "not logged in", exitCode: 1 };
};
const runtime: PRRuntime = {
  async runCommand() {
    throw new Error("Bitbucket must not shell out to a CLI");
  },
};

beforeEach(() => {
  saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  dataDir = mkdtempSync(join(tmpdir(), "plannotator-bb-pulls-"));
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  delete process.env.PLANNOTATOR_BITBUCKET_EMAIL;
  delete process.env.PLANNOTATOR_BITBUCKET_TOKEN;
  cliAsked.length = 0;
  forgetBitbucketCommandTokens();
});

afterEach(() => {
  fake?.stop();
  fake = undefined;
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  rmSync(dataDir, { recursive: true, force: true });
});

function useFake(acme: boolean) {
  fake = startFakeBitbucket({ token: TOKEN, acme });
  process.env.PLANNOTATOR_BITBUCKET_API_URL = fake.apiUrl;
  process.env.PLANNOTATOR_BITBUCKET_TOKEN = TOKEN;
  return fake;
}

const ACME = [
  { host: "bitbucket.org", repo: "acme/harbor" },
  { host: "bitbucket.org", repo: "acme/fern-api" },
];

test("a bitbucket.org project's open pull requests are listed with whose move each is, one read per repository", async () => {
  const api = useFake(true);
  const pulls = createInboxPulls({ run: signedOut, bitbucketRuntime: runtime });
  const out = await pulls.list(ACME);

  expect(out.unsigned).toEqual([]);
  expect(out.hosts).toEqual([{ cli: "bitbucket", host: "bitbucket.org", login: "charlie-d" }]);
  const byNumber = new Map(out.pulls.map((p) => [`${p.repo}#${p.number}`, p]));
  // Asked of the person, not yet answered.
  expect(byNumber.get("acme/harbor#12")).toMatchObject({ key: "bitbucket.org/acme/harbor#12:pull", platform: "bitbucket", url: "https://bitbucket.org/acme/harbor/pull-requests/12", author: "bob-t", mine: false, requested: true, review: "review_required", reviewers: ["charlie-d", "Ada Novak"], state: "open", head: "webhook-retry", base: "main" });
  // Theirs, approved by a teammate.
  expect(byNumber.get("acme/harbor#9")).toMatchObject({ mine: true, requested: false, review: "approved", approved_by: "bob-t", reviewers: [] });
  expect(byNumber.get("acme/harbor#7")).toMatchObject({ mine: false, requested: false, state: "draft", review: null });
  expect(byNumber.get("acme/fern-api#3")).toMatchObject({ mine: true, review: "changes_requested" });
  // What one read can't say is not claimed: no checks, no head from a 12-character hash.
  for (const pull of out.pulls) expect([pull.checks, pull.head_sha]).toEqual([null, null]);

  // Reviews puts the one asked of the person On you.
  const rows = inboxReviewRows({ threads: [], stacks: inboxPullStacks(out.pulls), links: {} });
  expect(rows.find((row) => row.pull_keys.includes("bitbucket.org/acme/harbor#12:pull"))?.move).toBe("on_you");

  // Who the token is, then each repository's list, asking for its participants.
  const paths = api.requests.map((r) => r.path);
  expect(paths.filter((p) => p.startsWith("/2.0/user"))).toHaveLength(1);
  expect(paths.filter((p) => p.includes("/pullrequests")).sort()).toEqual([
    "/2.0/repositories/acme/fern-api/pullrequests?state=OPEN&sort=-updated_on&pagelen=50&fields=%2Bvalues.participants",
    "/2.0/repositories/acme/harbor/pullrequests?state=OPEN&sort=-updated_on&pagelen=50&fields=%2Bvalues.participants",
    // The person's own, across the workspace (one read per workspace).
    "/2.0/workspaces/acme/pullrequests/%7B00000000-0000-4000-8000-00000000c0c0%7D?state=OPEN&pagelen=50&fields=%2Bvalues.participants",
  ]);
  // A list again within the list's clock asks nothing more.
  await pulls.list(ACME);
  expect(api.requests).toHaveLength(4);
  expect(cliAsked.some((line) => line.includes("bitbucket.org"))).toBe(false);
});

test("with no Bitbucket token nothing is asked and bitbucket.org is a host the window says has no token", async () => {
  const pulls = createInboxPulls({ run: signedOut, bitbucketRuntime: { ...runtime, fetch: (async () => { throw new Error("no request without a token"); }) as unknown as typeof fetch } });
  const out = await pulls.list(ACME);
  expect(out.unsigned).toEqual(["bitbucket.org"]);
  expect(out.hosts).toEqual([]);
  expect(out.pulls).toEqual([]);
});

test("a refused token shows no pull requests, says refused (not that Bitbucket didn't answer), and is not asked again on every list", async () => {
  const api = useFake(true);
  process.env.PLANNOTATOR_BITBUCKET_TOKEN = "a-token-bitbucket-refuses";
  const pulls = createInboxPulls({ run: signedOut, bitbucketRuntime: runtime });
  const out = await pulls.list(ACME);
  expect(out.hosts).toEqual([{ cli: "bitbucket", host: "bitbucket.org", login: null, error: "refused" }]);
  expect([out.pulls, out.unsigned]).toEqual([[], []]);
  expect(api.requests.map((r) => r.auth)).toEqual(["invalid"]);
  await pulls.list(ACME);
  expect(api.requests).toHaveLength(1);
});

/** A token command (config.json in the sandboxed data dir) answered by `answer`, counted. */
function useTokenCommand(answer: () => { stdout: string; exitCode: number }) {
  delete process.env.PLANNOTATOR_BITBUCKET_TOKEN;
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ bitbucketTokenCommand: ["print-bitbucket-token"] }));
  const runs: string[] = [];
  const commandRuntime: PRRuntime = {
    async runCommand(cmd) {
      runs.push(cmd);
      return { stderr: "", ...answer() };
    },
  };
  return { runs, commandRuntime };
}

/** A clock the test moves, and a wait for the background read a list started. */
function clock() {
  let at = 1_000_000;
  return { now: () => at, pass: (ms: number) => void (at += ms) };
}
async function until(done: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 2000 && !(await done()); i++) await Bun.sleep(5);
  expect(await done()).toBe(true);
}
const listReads = (api: FakeBitbucket) => api.requests.filter((r) => r.path.startsWith("/2.0/repositories/")).length;

test("a token command runs once for many list reads, and after a refused token not again for 5 minutes", async () => {
  const api = useFake(true);
  let printed = TOKEN;
  const { runs, commandRuntime } = useTokenCommand(() => ({ stdout: printed, exitCode: 0 }));
  const time = clock();
  const pulls = createInboxPulls({ run: signedOut, bitbucketRuntime: commandRuntime, now: time.now });
  await pulls.list(ACME);
  for (let read = 2; read <= 4; read++) {
    time.pass(61_000);
    await pulls.list(ACME);
    await until(() => listReads(api) === read * 2);
  }
  expect(runs).toHaveLength(1);

  // The token goes stale: refused, and neither the command nor Bitbucket is asked again on the list's clock.
  printed = "a-token-bitbucket-refuses";
  forgetBitbucketCommandTokens();
  time.pass(61_000);
  await pulls.list(ACME);
  await until(async () => (await pulls.list(ACME)).hosts[0]?.error === "refused");
  const asked = [runs.length, api.requests.length];
  time.pass(61_000);
  await pulls.list(ACME);
  time.pass(2 * 60_000);
  await pulls.list(ACME);
  expect([runs.length, api.requests.length]).toEqual(asked);
  time.pass(2 * 60_000);
  await pulls.list(ACME);
  await until(() => runs.length === asked[0]! + 1);
});

test("after a refused token the list's clock waits, but a refresh asks again at once and lists", async () => {
  const api = useFake(true);
  let printed = "a-token-bitbucket-refuses";
  const { runs, commandRuntime } = useTokenCommand(() => ({ stdout: printed, exitCode: 0 }));
  const time = clock();
  const pulls = createInboxPulls({ run: signedOut, bitbucketRuntime: commandRuntime, now: time.now });
  expect((await pulls.list(ACME)).hosts[0]).toMatchObject({ error: "refused" });
  // The person fixes the token: the clock alone does not ask again yet.
  printed = TOKEN;
  time.pass(61_000);
  await pulls.list(ACME);
  expect([runs.length, api.requests.length]).toEqual([1, 1]);
  // Their refresh does.
  const out = await pulls.list(ACME, { refresh: true });
  expect(runs).toHaveLength(2);
  expect(out.hosts).toEqual([{ cli: "bitbucket", host: "bitbucket.org", login: "charlie-d" }]);
  expect(out.pulls.length).toBeGreaterThan(0);
});

test("a token command that fails says so (not that Bitbucket refused a token) and asks Bitbucket nothing", async () => {
  const api = useFake(true);
  const { runs, commandRuntime } = useTokenCommand(() => ({ stdout: "", exitCode: 1 }));
  const time = clock();
  const pulls = createInboxPulls({ run: signedOut, bitbucketRuntime: commandRuntime, now: time.now });
  const out = await pulls.list(ACME);
  expect(out.hosts).toEqual([{ cli: "bitbucket", host: "bitbucket.org", login: null, error: "token_command" }]);
  expect([out.pulls, out.unsigned, api.requests]).toEqual([[], [], []]);
  time.pass(4 * 60_000);
  await pulls.list(ACME);
  expect(runs).toHaveLength(1);
});

test("a 429 is not asked again before its Retry-After, and the last read stays shown", async () => {
  useFake(true);
  let limited = 0;
  const time = clock();
  const limiting: PRRuntime = {
    ...runtime,
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (limited === 0 || !String(input).includes("/pullrequests")) return fetch(input, init);
      limited++;
      return new Response("{}", { status: 429, headers: { "retry-after": "300" } });
    }) as typeof fetch,
  };
  const pulls = createInboxPulls({ run: signedOut, bitbucketRuntime: limiting, now: time.now });
  const first = await pulls.list(ACME);
  limited = 1;
  time.pass(61_000);
  await pulls.list(ACME);
  await until(async () => (await pulls.list(ACME)).hosts[0]?.error === "rate_limited");
  const out = await pulls.list(ACME);
  expect(out.hosts[0]?.last_read).toEqual(expect.any(String));
  expect(out.pulls).toEqual(first.pulls);
  const asked = limited;
  time.pass(4 * 60_000);
  await pulls.list(ACME);
  expect(limited).toBe(asked);
  time.pass(61_000);
  await pulls.list(ACME);
  await until(() => limited > asked);
});

test("a new token is asked who it is", async () => {
  useFake(true);
  const time = clock();
  const pulls = createInboxPulls({ run: signedOut, bitbucketRuntime: runtime, now: time.now });
  await pulls.list(ACME);
  const other = startFakeBitbucket({ token: "another-fake-token-1234567890", acme: true });
  try {
    process.env.PLANNOTATOR_BITBUCKET_API_URL = other.apiUrl;
    process.env.PLANNOTATOR_BITBUCKET_TOKEN = "another-fake-token-1234567890";
    time.pass(61_000);
    await pulls.list(ACME);
    await until(() => listReads(other) === 2);
    expect(other.requests.filter((r) => r.path === "/2.0/user")).toHaveLength(1);
  } finally {
    other.stop();
  }
});

test("a GitHub and a Bitbucket project together: GitHub's own sign-in notice stands, Bitbucket lists, and past one page says how many", async () => {
  useFake(true);
  // acme/harbor has more open PRs than its one page of 50 holds.
  const paged: PRRuntime = {
    ...runtime,
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await fetch(input, init);
      if (!String(input).includes("/acme/harbor/pullrequests")) return res;
      return Response.json({ ...(await res.json()), size: 120, next: "https://api.bitbucket.org/2.0/next-page" });
    }) as typeof fetch,
  };
  const pulls = createInboxPulls({ run: signedOut, bitbucketRuntime: paged });
  const out = await pulls.list([...ACME, { host: "github.com", repo: "acme-gh/site" }]);
  expect(out.unsigned).toEqual(["github.com"]);
  expect(out.hosts).toEqual([{ cli: "bitbucket", host: "bitbucket.org", login: "charlie-d", capped: { shown: 4, total: 121 } }]);
  expect(out.pulls.map((p) => p.platform)).toEqual(["bitbucket", "bitbucket", "bitbucket", "bitbucket"]);
  expect(cliAsked.some((line) => line.includes("bitbucket.org"))).toBe(false);
});

test("a Bitbucket row opens on its own diff, read through the API", async () => {
  useFake(false);
  const pulls = createInboxPulls({ run: signedOut, bitbucketRuntime: runtime });
  const out = await pulls.list([{ host: "bitbucket.org", repo: "ws/repo" }]);
  const key = out.pulls[0]!.key;
  const diff = await pulls.diff(key, "layer");
  expect(diff.patch).toBe(readFileSync(join(import.meta.dir, "../../tests/test-fixtures/bitbucket/diff.txt"), "utf-8"));
  expect(diff.head_sha).toBe("c0a227ce2c516b48f1093561a903bf89f2b4282a");
  expect(diff.head).toBe("feature/smoke");
});

test("people are named by nickname, else display name, never by account id; the person's own PRs still match by UUID", async () => {
  useFake(true);
  const pulls = createInboxPulls({ run: signedOut, bitbucketRuntime: runtime });
  const out = await pulls.list(ACME);
  expect(out.hosts[0]!.login).toBe("charlie-d");
  const twelve = out.pulls.find((p) => p.number === 12)!;
  // Bob Tully goes by his nickname; Ada Novak has none: her display name, never her account id.
  expect(twelve.author).toBe("bob-t");
  expect(twelve.reviewers).toEqual(["charlie-d", "Ada Novak"]);
  const named = out.pulls.flatMap((p) => [p.author, p.approved_by, ...p.reviewers]).filter(Boolean);
  expect(named.filter((name) => /^\d+:[0-9a-f-]{36}$|^\{/.test(name!))).toEqual([]);
  expect(out.pulls.filter((p) => p.mine).map((p) => `${p.repo}#${p.number}`).sort()).toEqual(["acme/fern-api#3", "acme/harbor#9"]);
});

test("each person's picture is the Atlassian address Bitbucket gave, served through the avatar route's allow list by login", async () => {
  useFake(true);
  const pulls = createInboxPulls({ run: signedOut, bitbucketRuntime: runtime });
  await pulls.list(ACME);
  const urls = pulls.avatarUrls("bitbucket.org");
  expect(urls["bob-t"]).toBe("https://avatar-management--avatars.us-west-2.prod.public.atl-paas.net/557058:00000000-0000-4000-8000-00000000b0b0/128");
  // Ada Novak's (no nickname) by the display name the lists show her as: the window asks the route by that name.
  expect(urls["Ada Novak"]).toBe("https://avatar-management--avatars.us-west-2.prod.public.atl-paas.net/557058:00000000-0000-4000-8000-00000000a0a0/128");
  expect(urls["Bob Tully"]).toBeUndefined();
});

test("a PR's size is unknown on the list and filled in once its diff has been read", async () => {
  useFake(false);
  const pulls = createInboxPulls({ run: signedOut, bitbucketRuntime: runtime });
  const ws = [{ host: "bitbucket.org", repo: "ws/repo" }];
  const twelve = (await pulls.list(ws)).pulls[0]!;
  expect([twelve.files, twelve.additions, twelve.deletions]).toEqual([0, 0, 0]);
  const diff = await pulls.diff(twelve.key, "layer");
  const files = (diff.patch.match(/^diff --git /gm) ?? []).length;
  expect(files).toBeGreaterThan(0);
  const again = (await pulls.list(ws)).pulls[0]!;
  expect(again.files).toBe(files);
  expect(again.additions + again.deletions).toBeGreaterThan(0);
});

test("the person's own PRs elsewhere in the workspace are on the everywhere board only, as GitHub's own searches are", async () => {
  useFake(true);
  const pulls = createInboxPulls({ run: signedOut, bitbucketRuntime: runtime });
  const scoped = await pulls.list(ACME);
  expect(scoped.pulls.some((p) => p.repo === "acme/lighthouse")).toBe(false);
  const everywhere = await pulls.list(ACME, { everywhere: true });
  const lighthouse = everywhere.pulls.filter((p) => p.repo === "acme/lighthouse");
  expect(lighthouse.map((p) => [p.key, p.mine])).toEqual([["bitbucket.org/acme/lighthouse#21:pull", true]]);
  // Listed once: the project repositories' own PRs are not repeated from the workspace read.
  expect(new Set(everywhere.pulls.map((p) => p.key)).size).toBe(everywhere.pulls.length);
});
