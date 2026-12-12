/**
 * Bitbucket Cloud in the Inbox's pull request lists (issue 4540), against the fake Bitbucket API: never the real one,
 * never a real token, and no CLI is asked about bitbucket.org.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFakeBitbucket, type FakeBitbucket } from "../../tests/test-fixtures/bitbucket/fake-bitbucket";
import { inboxPullStacks, inboxReviewRows } from "@plannotator/core/inbox-types";
import type { PRRuntime } from "@plannotator/shared/pr-types";
import { createInboxPulls } from "./inbox-pulls";
import type { RefRunner } from "./ref-cards";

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
  expect(out.hosts).toEqual([{ cli: "bitbucket", host: "bitbucket.org", login: "Charlie Dunn" }]);
  const byNumber = new Map(out.pulls.map((p) => [`${p.repo}#${p.number}`, p]));
  // Asked of the person, not yet answered.
  expect(byNumber.get("acme/harbor#12")).toMatchObject({ key: "bitbucket.org/acme/harbor#12:pull", platform: "bitbucket", url: "https://bitbucket.org/acme/harbor/pull-requests/12", author: "Bob Tully", mine: false, requested: true, review: "review_required", reviewers: ["Charlie Dunn"], state: "open", head: "webhook-retry", base: "main" });
  // Theirs, approved by a teammate.
  expect(byNumber.get("acme/harbor#9")).toMatchObject({ mine: true, requested: false, review: "approved", approved_by: "Bob Tully", reviewers: [] });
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
  ]);
  // A list again within the list's clock asks nothing more.
  await pulls.list(ACME);
  expect(api.requests).toHaveLength(3);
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
