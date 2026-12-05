/**
 * The expand arrows' whole files in the Inbox (a PR page and a thread's guided
 * review): `GET /api/inbox/pulls/file` and `GET /api/inbox/messages/:id/guide/file`,
 * through a running Inbox's real doors with a scripted gh / glab and real git in
 * a temp folder. No real CLI or forge.
 *
 * What regresses:
 *  - anything run (gh, glab, git) while Code review is off, for an unknown PR,
 *    another site or a bad path;
 *  - a file read at the wrong commits (the base branch's tip instead of where
 *    the head left it; another head than the patch on screen), or the forge
 *    asked again for what a clone or the cache already has;
 *  - a binary or too large file, or a missing side, opening the viewer's gaps;
 *  - a passing failure (a rate limit) remembered as "no such file";
 *  - a guide's file read from anything other than the blobs its patch names:
 *    a working tree that moved on, a path the patch does not change.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { buildGuideSnapshot } from "@plannotator/core/guide-format";
import { startInboxServer, type InboxServer } from "./inbox";
import { createInboxPulls, gitBlobId, INBOX_PULL_FILE_MAX_BYTES, INBOX_PULL_NOW_JQ, type PullFileGitReader } from "./inbox-pulls";
import { changedFileOf } from "./inbox-pull-diff-files";
import { patchBlobIds } from "@plannotator/core/diff-files";
import type { RefRunner } from "./ref-cards";

const roots: string[] = [];
const servers: InboxServer[] = [];
const clients: Client[] = [];
const savedDataDir = process.env.PLANNOTATOR_DATA_DIR;

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  if (savedDataDir === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
  else process.env.PLANNOTATOR_DATA_DIR = savedDataDir;
});

const blobId = (text: string) => gitBlobId(Buffer.from(text, "utf8")).slice(0, 10);
/** What a patch's `index` line names for these two texts. */
const idsOf = (oldText: string, newText: string) => ({ oldId: blobId(oldText), newId: blobId(newText) });
const IDS = idsOf("old\n", "new\n");
const KEY = "github.com/northwind/billing-svc#412";
const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);
const REPO = { host: "github.com", repo: "northwind/billing-svc", project_id: "prj_1" };
/** The diff's read of the PR as it is now: its head and its description, one JSON line (inbox-pulls.ts `pullNow`). */
const PULL_NOW_JQ = INBOX_PULL_NOW_JQ;

const ghPull = (fields: Record<string, unknown> = {}) => ({
  number: 412,
  title: "PR 412",
  url: "https://github.com/northwind/billing-svc/pull/412",
  state: "OPEN",
  isDraft: false,
  updatedAt: "2026-11-03T10:00:00Z",
  mergedAt: null,
  baseRefName: "main",
  headRefName: "retry/schedule",
  headRefOid: HEAD,
  additions: 1,
  deletions: 1,
  changedFiles: 1,
  reviewDecision: "REVIEW_REQUIRED",
  repository: { nameWithOwner: "northwind/billing-svc" },
  headRepository: { nameWithOwner: "northwind/billing-svc" },
  author: { login: "dana" },
  reviewRequests: { nodes: [] },
  latestReviews: { nodes: [] },
  commits: { nodes: [] },
  ...fields,
});

interface Scripted {
  run: RefRunner;
  /** Every `gh api` / `glab api` endpoint read, in order. */
  reads: string[];
  /** Whole-file answers, by the endpoint's path and ref. */
  files: Map<string, string>;
  /** Answer each read with this instead (a rate limit, an outage). */
  failWith: { stderr: string } | null;
  /** The PR the list answers. */
  pull: Record<string, unknown>;
  /** The commit a compare says the head left its base at. */
  mergeBase: string;
  /** The PR's diff, as the forge answers it. */
  patch: string;
  /** The commit the PR's head is at, as the forge answers it. */
  headNow: string;
}

function scripted(pull: Record<string, unknown> = ghPull()): Scripted {
  const f: Scripted = {
    reads: [],
    files: new Map(),
    failWith: null,
    pull,
    mergeBase: BASE,
    patch: "the patch\n",
    headNow: HEAD,
    run: async (cli, args) => {
      if (args[0] === "auth") {
        return cli === "gh"
          ? { stdout: JSON.stringify({ hosts: { "github.com": [{ login: "dana", active: true, state: "success", tokenSource: "keyring" }] } }), stderr: "", exitCode: 0 }
          : { stdout: "", stderr: "not logged in", exitCode: 1 };
      }
      if (args.includes("graphql")) {
        return { stdout: JSON.stringify({ data: { viewer: { login: "dana" }, requested: { nodes: [] }, authored: { nodes: [f.pull] }, merged: { nodes: [] } } }), stderr: "", exitCode: 0 };
      }
      // `gh api --hostname <host> <endpoint>`; the image previews' byte reads name github.com's endpoint first (`gh api <endpoint>`).
      const endpoint = args[1] === "--hostname" ? args[3]! : (args.find((a) => /^(repos|projects)\//.test(a)) ?? args[3]!);
      f.reads.push(endpoint);
      if (f.failWith) return { stdout: "", stderr: f.failWith.stderr, exitCode: 1 };
      if (args.includes(".merge_base_commit.sha")) return { stdout: `${f.mergeBase}\n`, stderr: "", exitCode: 0 };
      if (args.includes(".head.sha")) return { stdout: `${f.headNow}\n`, stderr: "", exitCode: 0 };
      if (args.includes(PULL_NOW_JQ)) return { stdout: `${JSON.stringify({ sha: f.headNow, body: "" })}\n`, stderr: "", exitCode: 0 };
      if (endpoint.endsWith("/pulls/412")) return { stdout: f.patch, stderr: "", exitCode: 0 };
      const file = f.files.get(endpoint);
      return file !== undefined ? { stdout: file, stderr: "", exitCode: 0 } : { stdout: "", stderr: "gh: Not Found (HTTP 404)", exitCode: 1 };
    },
  };
  return f;
}

const fileAt = (path: string, sha: string) => `repos/northwind/billing-svc/contents/${path}?ref=${sha}`;

describe("a PR's file", () => {
  async function listed(f: Scripted, gitRead: PullFileGitReader = async () => null, now?: () => number) {
    const pulls = createInboxPulls({ run: f.run, gitRead, ...(now ? { now } : {}) });
    await pulls.list([REPO]);
    return pulls;
  }

  test("reads the head and where the head left its base (never the branch's tip), once", async () => {
    const f = scripted();
    f.files.set(fileAt("src/a.ts", HEAD), "new\n");
    f.files.set(fileAt("src/a.ts", BASE), "old\n");
    const pulls = await listed(f);
    expect(await pulls.fileContents(KEY, "layer", "src/a.ts", [], IDS)).toEqual({ oldContent: "old\n", newContent: "new\n" });
    expect(f.reads).toEqual([fileAt("src/a.ts", HEAD), `repos/northwind/billing-svc/compare/main...${HEAD}?per_page=1`, fileAt("src/a.ts", BASE)]);
    // The same file again, and the page reopened: nothing more is asked of the forge.
    const asked = f.reads.length;
    expect(await pulls.fileContents(KEY, "layer", "src/a.ts", [], IDS)).toEqual({ oldContent: "old\n", newContent: "new\n" });
    expect(f.reads.length).toBe(asked);
  });

  test("a closed request asks the forge nothing, and the next one reads as usual", async () => {
    const f = scripted();
    f.files.set(fileAt("src/a.ts", HEAD), "new\n");
    f.files.set(fileAt("src/a.ts", BASE), "old\n");
    const pulls = await listed(f);
    const closed = new AbortController();
    closed.abort();
    expect(await pulls.fileContents(KEY, "layer", "src/a.ts", [], IDS, undefined, undefined, closed.signal).catch(() => "refused")).not.toEqual({ oldContent: "old\n", newContent: "new\n" });
    expect(f.reads).toEqual([]);
    expect(await pulls.fileContents(KEY, "layer", "src/a.ts", [], IDS)).toEqual({ oldContent: "old\n", newContent: "new\n" });
  });

  test("a request that closes while another waits on the same file: the one still open gets the text", async () => {
    const f = scripted();
    f.files.set(fileAt("src/a.ts", HEAD), "new\n");
    f.files.set(fileAt("src/a.ts", BASE), "old\n");
    const pulls = await listed(f);
    const first = new AbortController();
    const closed = pulls.fileContents(KEY, "layer", "src/a.ts", [], IDS, undefined, undefined, first.signal).catch(() => "refused");
    const open = pulls.fileContents(KEY, "layer", "src/a.ts", [], IDS, undefined, undefined, new AbortController().signal);
    first.abort();
    expect(await open).toEqual({ oldContent: "old\n", newContent: "new\n" });
    await closed;
  });

  test("the whole stack: the list's head, and where it left the stack's base", async () => {
    const f = scripted();
    f.files.set(fileAt("src/a.ts", HEAD), "new\n");
    f.files.set(fileAt("src/a.ts", BASE), "old\n");
    const pulls = await listed(f);
    expect(await pulls.fileContents(KEY, "stack", "src/a.ts", [], IDS)).toEqual({ oldContent: "old\n", newContent: "new\n" });
    expect(f.reads).toContain(`repos/northwind/billing-svc/compare/main...${HEAD}?per_page=1`);
  });

  test("a local clone with the commits answers, and the forge is not asked for the file", async () => {
    const f = scripted();
    const read: string[] = [];
    const pulls = await listed(f, async (root, sha, path) => {
      read.push(`${root} ${sha} ${path}`);
      return root === "/clone-b" ? `${sha.slice(0, 1)} text\n` : null;
    });
    expect(await pulls.fileContents(KEY, "layer", "src/a.ts", ["/clone-a", "/clone-b"], idsOf("b text\n", "a text\n"))).toEqual({ oldContent: "b text\n", newContent: "a text\n" });
    expect(read).toContain(`/clone-a ${HEAD} src/a.ts`);
    expect(read).toContain(`/clone-b ${BASE} src/a.ts`);
    expect(f.reads.filter((r) => r.includes("/contents/"))).toEqual([]);
  });

  test("the commit of the patch on screen, when the list is behind it", async () => {
    const f = scripted(ghPull({ headRefOid: "c".repeat(40) }));
    f.files.set(fileAt("src/a.ts", HEAD), "the patch's\n");
    f.files.set(fileAt("src/a.ts", "c".repeat(40)), "the list's\n");
    f.files.set(fileAt("src/a.ts", BASE), "old\n");
    const pulls = await listed(f);
    await pulls.diff(KEY, "layer");
    expect(pulls.readHead(KEY)).toBe(HEAD);
    expect((await pulls.fileContents(KEY, "layer", "src/a.ts", [], idsOf("old\n", "the patch's\n"))).newContent).toBe("the patch's\n");
  });

  test("a text that is not the patch's own file opens nothing, even at the same length", async () => {
    const f = scripted();
    f.files.set(fileAt("src/a.ts", HEAD), "NEW\n");
    f.files.set(fileAt("src/a.ts", BASE), "old\n");
    const pulls = await listed(f);
    expect(await pulls.fileContents(KEY, "layer", "src/a.ts", [], IDS)).toEqual({ oldContent: null, newContent: null });
    f.files.set(fileAt("src/b.ts", HEAD), "new\n");
    f.files.set(fileAt("src/b.ts", BASE), "OLD\n");
    expect(await pulls.fileContents(KEY, "layer", "src/b.ts", [], IDS)).toEqual({ oldContent: null, newContent: null });
  });

  test("a merged PR whose merge base is its head has both sides alike: nothing opens", async () => {
    const f = scripted();
    f.mergeBase = HEAD;
    f.files.set(fileAt("src/a.ts", HEAD), "new\n");
    const pulls = await listed(f);
    expect(await pulls.fileContents(KEY, "layer", "src/a.ts", [], IDS)).toEqual({ oldContent: null, newContent: null });
  });

  test("a whole stack with the list behind a push: the list's head is not the patch's file", async () => {
    const f = scripted(ghPull({ headRefOid: "c".repeat(40) }));
    f.files.set(fileAt("src/a.ts", "c".repeat(40)), "an older head\n");
    f.files.set(fileAt("src/a.ts", BASE), "old\n");
    const pulls = await listed(f);
    expect(await pulls.fileContents(KEY, "stack", "src/a.ts", [], IDS)).toEqual({ oldContent: null, newContent: null });
  });

  test("a retarget keeps the head and asks where the diff runs from again", async () => {
    const f = scripted();
    f.files.set(fileAt("src/a.ts", HEAD), "new\n");
    f.files.set(fileAt("src/a.ts", BASE), "old\n");
    f.files.set(fileAt("src/a.ts", "d".repeat(40)), "older\n");
    let clock = 1_000_000;
    const pulls = await listed(f, async () => null, () => clock);
    expect((await pulls.fileContents(KEY, "layer", "src/a.ts", [], IDS)).oldContent).toBe("old\n");
    f.pull = ghPull({ baseRefName: "release" });
    f.mergeBase = "d".repeat(40);
    clock += 60 * 60_000;
    // The read that brings the retarget lands before the files are read (`wait`).
    await pulls.list([REPO], { refresh: true, wait: true });
    expect(await pulls.fileContents(KEY, "layer", "src/a.ts", [], idsOf("older\n", "new\n"))).toEqual({ oldContent: "older\n", newContent: "new\n" });
    expect(f.reads).toContain(`repos/northwind/billing-svc/compare/release...${HEAD}?per_page=1`);
  });

  // The client stops asking when an answer has no head_sha; this is what a read still on its way gets.
  test("a head that moved during the diff's read is not remembered: files read at the list's head, then at the next head that held", async () => {
    const f = scripted();
    let heads = 0;
    // Before and after the first read: two different heads. Before and after the next: the same one.
    const sequence = ["c", "e", "d", "d", "f", "g"];
    const run: RefRunner = (cli, args) =>
      args.includes(PULL_NOW_JQ)
        ? Promise.resolve({ stdout: `${JSON.stringify({ sha: sequence[heads++]!.repeat(40), body: "" })}\n`, stderr: "", exitCode: 0 })
        : f.run(cli, args);
    let clock = 1_000_000;
    const pulls = createInboxPulls({ run, gitRead: async () => null, now: () => clock });
    await pulls.list([REPO]);
    expect((await pulls.diff(KEY, "layer")).head_sha).toBeNull();
    f.reads.length = 0;
    await pulls.fileContents(KEY, "layer", "src/a.ts", [], IDS);
    expect(f.reads.some((read) => read.endsWith(`ref=${"a".repeat(40)}`))).toBe(true);
    clock += 3_600_000;
    expect((await pulls.diff(KEY, "layer")).head_sha).toBe("d".repeat(40));
    f.reads.length = 0;
    await pulls.fileContents(KEY, "layer", "src/a.ts", [], IDS);
    expect(f.reads.some((read) => read.endsWith(`ref=${"d".repeat(40)}`))).toBe(true);
    // A later read that moved keeps that head: posting relies on it too.
    clock += 3_600_000;
    expect((await pulls.diff(KEY, "layer")).head_sha).toBeNull();
    expect(pulls.readHead(KEY)).toBe("d".repeat(40));
  });

  test("nothing to check a text against: no arrows, and nothing runs", async () => {
    const f = scripted();
    const pulls = await listed(f);
    expect(await pulls.fileContents(KEY, "stack", "src/a.ts", ["/clone"], null)).toEqual({ oldContent: null, newContent: null });
    expect(f.reads).toEqual([]);
  });

  test("the cache of texts stays within its bound: the oldest is read again", async () => {
    const f = scripted();
    // Each under the 5 MB a file may be; fourteen of them pass the 64 MB kept.
    const paths = Array.from({ length: 14 }, (_, i) => `f${i}.ts`);
    for (const path of paths) f.files.set(fileAt(path, HEAD), `${path}${"x".repeat(4_900_000)}`);
    const pulls = await listed(f);
    for (const path of paths) await pulls.fileContents(KEY, "layer", path, [], IDS);
    const asked = () => f.reads.filter((read) => read === fileAt("f0.ts", HEAD)).length;
    expect(asked()).toBe(1);
    await pulls.fileContents(KEY, "layer", "f0.ts", [], IDS);
    expect(asked()).toBe(2);
    // The newest stayed.
    await pulls.fileContents(KEY, "layer", "f13.ts", [], IDS);
    expect(f.reads.filter((read) => read === fileAt("f13.ts", HEAD)).length).toBe(1);
  });

  test("a fork's layer reads from the base repository, where its commits are reachable by id", async () => {
    const f = scripted(ghPull({ headRepository: { nameWithOwner: "dana/billing-svc" } }));
    f.files.set(fileAt("src/a.ts", HEAD), "new\n");
    f.files.set(fileAt("src/a.ts", BASE), "old\n");
    const pulls = await listed(f);
    expect(await pulls.fileContents(KEY, "layer", "src/a.ts", [], IDS)).toEqual({ oldContent: "old\n", newContent: "new\n" });
    // Text that is not the patch's still opens nothing.
    f.files.set(fileAt("src/b.ts", HEAD), "something else\n");
    f.files.set(fileAt("src/b.ts", BASE), "old\n");
    expect(await pulls.fileContents(KEY, "layer", "src/b.ts", [], IDS)).toEqual({ oldContent: null, newContent: null });
  });

  test("a renamed file's old side is read at its old path", async () => {
    const f = scripted();
    f.files.set(fileAt("src/new-name.ts", HEAD), "new\n");
    f.files.set(fileAt("src/old-name.ts", BASE), "old\n");
    const pulls = await listed(f);
    expect(await pulls.fileContents(KEY, "layer", "src/new-name.ts", [], IDS, "src/old-name.ts")).toEqual({ oldContent: "old\n", newContent: "new\n" });
  });

  test("a rename's old path that leaves the repository: nothing is read, whatever it names", async () => {
    const f = scripted();
    f.files.set(fileAt("after.ts", HEAD), "new\n");
    const pulls = await listed(f);
    f.reads.length = 0;
    for (const oldPath of ["../../../../user", "/etc/passwd", "src/../../x", "..\\..\\user"]) {
      expect(await pulls.fileContents(KEY, "layer", "after.ts", [], IDS, oldPath)).toEqual({ oldContent: null, newContent: null });
    }
    expect(f.reads).toEqual([]);
  });

  describe("an answer of nothing is not kept: the next click opens the file", () => {
    const opens = { oldContent: "old\n", newContent: "new\n" };
    const nothing = { oldContent: null, newContent: null };

    test("the head's text: a 404", async () => {
      const f = scripted();
      f.files.set(fileAt("src/a.ts", BASE), "old\n");
      const pulls = await listed(f);
      expect(await pulls.fileContents(KEY, "layer", "src/a.ts", [], IDS)).toEqual(nothing);
      f.files.set(fileAt("src/a.ts", HEAD), "new\n");
      expect(await pulls.fileContents(KEY, "layer", "src/a.ts", [], IDS)).toEqual(opens);
    });

    test("the head's text: an empty answer with exit 0", async () => {
      const f = scripted();
      f.files.set(fileAt("src/a.ts", HEAD), "");
      f.files.set(fileAt("src/a.ts", BASE), "old\n");
      const pulls = await listed(f);
      expect(await pulls.fileContents(KEY, "layer", "src/a.ts", [], IDS)).toEqual(nothing);
      f.files.set(fileAt("src/a.ts", HEAD), "new\n");
      expect(await pulls.fileContents(KEY, "layer", "src/a.ts", [], IDS)).toEqual(opens);
    });

    test("the old side's text: a 404, then an empty answer", async () => {
      const f = scripted();
      f.files.set(fileAt("src/a.ts", HEAD), "new\n");
      const pulls = await listed(f);
      expect(await pulls.fileContents(KEY, "layer", "src/a.ts", [], IDS)).toEqual(nothing);
      f.files.set(fileAt("src/a.ts", BASE), "");
      expect(await pulls.fileContents(KEY, "layer", "src/a.ts", [], IDS)).toEqual(nothing);
      f.files.set(fileAt("src/a.ts", BASE), "old\n");
      expect(await pulls.fileContents(KEY, "layer", "src/a.ts", [], IDS)).toEqual(opens);
    });

    test("where the head left its base: an empty answer with exit 0", async () => {
      const f = scripted();
      f.files.set(fileAt("src/a.ts", HEAD), "new\n");
      f.files.set(fileAt("src/a.ts", BASE), "old\n");
      f.mergeBase = "";
      const pulls = await listed(f);
      expect(await pulls.fileContents(KEY, "layer", "src/a.ts", [], IDS)).toEqual(nothing);
      f.mergeBase = BASE;
      expect(await pulls.fileContents(KEY, "layer", "src/a.ts", [], IDS)).toEqual(opens);
    });

    test("where the head left its base: a 404", async () => {
      const f = scripted();
      f.files.set(fileAt("src/a.ts", BASE), "old\n");
      // The clone has the head, so the compare is the first thing the forge is asked.
      const pulls = await listed(f, async (_root, sha) => (sha === HEAD ? "new\n" : null));
      f.failWith = { stderr: "gh: Not Found (HTTP 404)" };
      expect(await pulls.fileContents(KEY, "layer", "src/a.ts", ["/clone"], IDS)).toEqual(nothing);
      f.failWith = null;
      expect(await pulls.fileContents(KEY, "layer", "src/a.ts", ["/clone"], IDS)).toEqual(opens);
    });

    test("a text that came back is still kept", async () => {
      const f = scripted();
      f.files.set(fileAt("src/a.ts", BASE), "old\n");
      const pulls = await listed(f, async (_root, sha) => (sha === HEAD ? "new\n" : null));
      expect(await pulls.fileContents(KEY, "layer", "src/a.ts", ["/clone"], IDS)).toEqual(opens);
      f.reads.length = 0;
      expect(await pulls.fileContents(KEY, "layer", "src/a.ts", ["/clone"], IDS)).toEqual(opens);
      expect(f.reads).toEqual([]);
    });
  });

  test("an unknown PR: nothing runs", async () => {
    const f = scripted();
    const pulls = await listed(f);
    await expect(pulls.fileContents("github.com/elsewhere/thing#9", "layer", "src/a.ts", [], IDS)).rejects.toMatchObject({ code: "pull_unknown" });
    expect(f.reads).toEqual([]);
  });

  test("no arrows when a side is gone (added, deleted, renamed), binary, or past the cap", async () => {
    const f = scripted();
    f.files.set(fileAt("added.ts", HEAD), "new\n");
    f.files.set(fileAt("deleted.ts", BASE), "old\n");
    f.files.set(fileAt("logo.png", HEAD), "PNG\u0000data");
    f.files.set(fileAt("logo.png", BASE), "PNG\u0000older");
    f.files.set(fileAt("huge.ts", HEAD), "x".repeat(INBOX_PULL_FILE_MAX_BYTES + 1));
    f.files.set(fileAt("huge.ts", BASE), "old\n");
    const pulls = await listed(f);
    for (const path of ["added.ts", "deleted.ts", "logo.png", "huge.ts"]) {
      expect(await pulls.fileContents(KEY, "layer", path, [], IDS)).toEqual({ oldContent: null, newContent: null });
    }
  });

  test("a local clone's answer that the file is too large or binary stands: the forge is not asked", async () => {
    const f = scripted();
    const pulls = await listed(f, async () => "none");
    expect(await pulls.fileContents(KEY, "layer", "huge.ts", ["/clone"], IDS)).toEqual({ oldContent: null, newContent: null });
    expect(f.reads).toEqual([]);
  });

  test("a rate limit holds the host and is not remembered as no such file", async () => {
    const f = scripted();
    f.files.set(fileAt("src/a.ts", HEAD), "new\n");
    f.files.set(fileAt("src/a.ts", BASE), "old\n");
    let clock = 1_000_000;
    const pulls = await listed(f, async () => null, () => clock);
    f.failWith = { stderr: "gh: API rate limit exceeded (HTTP 403)" };
    const failed = { oldContent: null, newContent: null, failed: true };
    expect(await pulls.fileContents(KEY, "layer", "src/a.ts", [], IDS)).toEqual(failed);
    const asked = f.reads.length;
    expect(asked).toBeGreaterThan(0);
    // Held: asks nothing, for any file.
    expect(await pulls.fileContents(KEY, "layer", "src/b.ts", [], IDS)).toEqual(failed);
    expect(f.reads.length).toBe(asked);
    // Over: the same file reads.
    f.failWith = null;
    clock += 60 * 60_000;
    expect(await pulls.fileContents(KEY, "layer", "src/a.ts", [], IDS)).toEqual({ oldContent: "old\n", newContent: "new\n" });
  });

  test("the arrows' rate limit does not refuse the next layer's diff", async () => {
    const f = scripted();
    const pulls = await listed(f);
    f.failWith = { stderr: "gh: API rate limit exceeded (HTTP 403)" };
    await pulls.fileContents(KEY, "layer", "src/a.ts", [], IDS);
    f.failWith = null;
    expect((await pulls.diff(KEY, "layer")).patch).toBe("the patch\n");
  });

  test("GitLab: the merge request's own base commit, the raw file route", async () => {
    const mr = {
      iid: "61", title: "MR 61", webUrl: "https://gitlab.com/northwind/data/ledger/-/merge_requests/61", state: "opened", draft: false, updatedAt: "2026-11-03T10:00:00Z", mergedAt: null,
      sourceBranch: "b61", targetBranch: "main", diffHeadSha: HEAD, approved: false, detailedMergeStatus: "NOT_APPROVED", diffStatsSummary: { additions: 3, deletions: 1, fileCount: 2 },
      headPipeline: null, project: { fullPath: "northwind/data/ledger" }, sourceProject: { fullPath: "northwind/data/ledger" }, author: { username: "jun" }, approvedBy: { nodes: [] }, reviewers: { nodes: [] },
    };
    const reads: string[] = [];
    const run: RefRunner = async (cli, args) => {
      if (args[0] === "auth") return cli === "glab" ? { stdout: "gitlab.com\n  ✓ Logged in to gitlab.com as dana (keyring)\n", stderr: "", exitCode: 0 } : { stdout: "", stderr: "not logged in", exitCode: 1 };
      if (args.includes("graphql")) return { stdout: JSON.stringify({ data: { currentUser: { username: "dana", requested: { nodes: [] }, authored: { nodes: [mr] }, merged: { nodes: [] } } } }), stderr: "", exitCode: 0 };
      const endpoint = args[3]!;
      reads.push(`${cli} ${endpoint}`);
      if (endpoint === "projects/northwind%2Fdata%2Fledger/merge_requests/61") return { stdout: JSON.stringify({ diff_refs: { base_sha: BASE, head_sha: HEAD } }), stderr: "", exitCode: 0 };
      if (endpoint === `projects/northwind%2Fdata%2Fledger/repository/merge_base?refs%5B%5D=main&refs%5B%5D=${HEAD}`) return { stdout: JSON.stringify({ id: BASE }), stderr: "", exitCode: 0 };
      if (endpoint === `projects/northwind%2Fdata%2Fledger/repository/files/src%2Fa.ts/raw?ref=${HEAD}`) return { stdout: "new\n", stderr: "", exitCode: 0 };
      if (endpoint === `projects/northwind%2Fdata%2Fledger/repository/files/src%2Fa.ts/raw?ref=${BASE}`) return { stdout: "old\n", stderr: "", exitCode: 0 };
      return { stdout: "", stderr: "404 Not Found", exitCode: 1 };
    };
    const pulls = createInboxPulls({ run, gitRead: async () => null });
    await pulls.list([{ host: "gitlab.com", repo: "northwind/data/ledger", project_id: "prj_1" }]);
    expect(await pulls.fileContents("gitlab.com/northwind/data/ledger#61:pull", "layer", "src/a.ts", [], IDS)).toEqual({ oldContent: "old\n", newContent: "new\n" });
    expect(reads.every((r) => r.startsWith("glab "))).toBe(true);
    // The whole stack has no merge request's refs to read: the project's merge base. (The texts are cached by now.)
    expect(await pulls.fileContents("gitlab.com/northwind/data/ledger#61:pull", "stack", "src/a.ts", [], IDS)).toEqual({ oldContent: "old\n", newContent: "new\n" });
    expect(reads).toContain(`glab projects/northwind%2Fdata%2Fledger/repository/merge_base?refs%5B%5D=main&refs%5B%5D=${HEAD}`);
  });

  test("GitLab's whole stack, whose patch names no blobs: texts that fit the patch on screen open, others do not", async () => {
    const mr = {
      iid: "7", title: "MR 7", webUrl: "https://gitlab.com/northwind/ledger/-/merge_requests/7", state: "opened", draft: false, updatedAt: "2026-11-03T10:00:00Z", mergedAt: null,
      sourceBranch: "b7", targetBranch: "main", diffHeadSha: HEAD, approved: false, detailedMergeStatus: "NOT_APPROVED", diffStatsSummary: { additions: 1, deletions: 1, fileCount: 1 },
      headPipeline: null, project: { fullPath: "northwind/ledger" }, sourceProject: { fullPath: "northwind/ledger" }, author: { username: "jun" }, approvedBy: { nodes: [] }, reviewers: { nodes: [] },
    };
    const before = "one\ntwo\nthree\nfour\nfive\nsix\nseven\n";
    const after = "one\ntwo\nthree\nFOUR\nfive\nsix\nseven\n";
    const compare = { diffs: [{ old_path: "src/a.ts", new_path: "src/a.ts", diff: "@@ -3,3 +3,3 @@\n three\n-four\n+FOUR\n five\n", new_file: false, renamed_file: false, deleted_file: false }] };
    const files = new Map([
      [HEAD, after],
      [BASE, before],
    ]);
    const run: RefRunner = async (cli, args) => {
      if (args[0] === "auth") return cli === "glab" ? { stdout: "gitlab.com\n  ✓ Logged in to gitlab.com as dana (keyring)\n", stderr: "", exitCode: 0 } : { stdout: "", stderr: "not logged in", exitCode: 1 };
      if (args.includes("graphql")) return { stdout: JSON.stringify({ data: { currentUser: { username: "dana", requested: { nodes: [] }, authored: { nodes: [mr] }, merged: { nodes: [] } } } }), stderr: "", exitCode: 0 };
      const endpoint = args[3]!;
      if (endpoint === "projects/northwind%2Fledger/merge_requests/7") return { stdout: JSON.stringify({ sha: HEAD }), stderr: "", exitCode: 0 };
      if (endpoint.startsWith("projects/northwind%2Fledger/repository/compare?")) return { stdout: JSON.stringify(compare), stderr: "", exitCode: 0 };
      if (endpoint === `projects/northwind%2Fledger/repository/merge_base?refs%5B%5D=main&refs%5B%5D=${HEAD}`) return { stdout: JSON.stringify({ id: BASE }), stderr: "", exitCode: 0 };
      const text = /^projects\/northwind%2Fledger\/repository\/files\/src%2Fa\.ts\/raw\?ref=([0-9a-f]+)$/.exec(endpoint);
      if (text && files.has(text[1]!)) return { stdout: files.get(text[1]!)!, stderr: "", exitCode: 0 };
      return { stdout: "", stderr: "404 Not Found", exitCode: 1 };
    };
    const key = "gitlab.com/northwind/ledger#7:pull";
    const pulls = createInboxPulls({ run, gitRead: async () => null });
    await pulls.list([{ host: "gitlab.com", repo: "northwind/ledger", project_id: "prj_1" }]);
    const answer = await pulls.diff(key, "stack");
    const patch = changedFileOf(answer, "src/a.ts")!.patch;
    expect(patchBlobIds(patch)).toBeNull();
    expect(await pulls.fileContents(key, "stack", "src/a.ts", [], { patch })).toEqual({ oldContent: before, newContent: after });
    expect(await pulls.fileContents(key, "stack", "src/a.ts", [], { patch: patch.replace("+FOUR", "+4") })).toEqual({ oldContent: null, newContent: null });
  });
});

const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };

async function world(options: { codeReview?: boolean; configCodeReview?: boolean; repoOf?: (root: string) => { host: string; display: string } }) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-file-contents-")));
  roots.push(root);
  const project = join(root, "billing-svc");
  mkdirSync(project, { recursive: true });
  const git = (...args: string[]) => {
    const done = Bun.spawnSync(["git", ...args], { cwd: project, env: GIT_ENV });
    if (done.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${done.stderr.toString()}`);
    return done.stdout.toString();
  };
  git("init", "-q");
  const dataDir = join(root, "data");
  mkdirSync(dataDir, { recursive: true });
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  if (options.configCodeReview !== undefined) writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxCodeReview: options.configCodeReview }));
  const forge = scripted();
  const server = await startInboxServer({
    dataDir,
    phones: false,
    ...(options.codeReview !== undefined ? { codeReview: options.codeReview } : {}),
    refRunner: forge.run,
    readProjectRepo: async (root: string) => options.repoOf?.(root) ?? { host: "github.com", display: "northwind/billing-svc" },
  } as Parameters<typeof startInboxServer>[0]);
  servers.push(server);
  const base = `http://127.0.0.1:${server.port}`;
  const client = new Client({ name: "inbox-file-contents-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
  clients.push(client);
  const sendGuide = async (patch: string, files: string[], extra: Record<string, unknown> = {}) => {
    const result = (await client.callTool({
      name: "submit_guide",
      arguments: {
        project_path: project,
        patch,
        guide: { title: "T", intent: "I", sections: [{ title: "S", overview: "O", diffs: files.map((file) => ({ file, summary: "s" })) }] },
        agent_session: "ses_review",
        agent_name: "Pi",
        agent_host: "pi",
        ...extra,
      },
    })) as { isError?: boolean; content: { text: string }[]; structuredContent: { message_id: string } };
    if (result.isError) throw new Error(result.content[0]!.text);
    return result.structuredContent.message_id;
  };
  const askGuide = (id: string, path: string, headers: Record<string, string> = {}) =>
    fetch(`${base}/api/inbox/messages/${id}/guide/file?path=${encodeURIComponent(path)}`, { headers });
  return { project, base, forge, git, sendGuide, askGuide };
}

const NO_CONTENTS = { oldContent: null, newContent: null };
const contentsOf = async (response: Response) => {
  const { oldContent, newContent } = (await response.json()) as { oldContent: string | null; newContent: string | null };
  return { oldContent, newContent };
};

describe("the PR route", () => {
  const ask = (base: string, path: string, headers: Record<string, string> = {}, key = KEY) =>
    fetch(`${base}/api/inbox/pulls/file?key=${encodeURIComponent(key)}&scope=layer&path=${encodeURIComponent(path)}&old=${IDS.oldId}&new=${IDS.newId}`, { headers });

  test("Code review off: 409, and nothing runs", async () => {
    const w = await world({ codeReview: false });
    const response = await ask(w.base, "src/a.ts");
    expect(response.status).toBe(409);
    expect(((await response.json()) as { code: string }).code).toBe("code_review_off");
    expect(w.forge.reads).toEqual([]);
  });

  test("another site, a bad path, an unknown PR, a POST: refused, and nothing is read", async () => {
    const w = await world({ codeReview: true });
    expect((await fetch(`${w.base}/api/inbox/pulls`)).status).toBe(200);
    expect((await ask(w.base, "src/a.ts", { Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
    for (const bad of ["../secret", "/etc/passwd", "src/../../secret", "", "a\nb"]) expect((await ask(w.base, bad)).status).toBe(422);
    expect((await ask(w.base, "src/a.ts", {}, "github.com/elsewhere/thing#9")).status).toBe(404);
    expect((await fetch(`${w.base}/api/inbox/pulls/file?key=${encodeURIComponent(KEY)}&path=a.ts`, { method: "POST" })).status).toBe(405);
    expect(w.forge.reads).toEqual([]);
  });

  test("reads through the route, from the project's clone when it has the commits", async () => {
    const w = await world({ codeReview: true });
    writeFileSync(join(w.project, "a.ts"), "old\n");
    w.git("add", ".");
    w.git("commit", "-qm", "one");
    const baseSha = w.git("rev-parse", "HEAD").trim();
    writeFileSync(join(w.project, "a.ts"), "new\n");
    w.git("commit", "-qam", "two");
    const headSha = w.git("rev-parse", "HEAD").trim();
    // The Inbox learns of the project from an agent's message, and of the PR from the list.
    await w.sendGuide(w.git("diff", `${baseSha}..${headSha}`), ["a.ts"]);
    w.forge.pull = ghPull({ headRefOid: headSha });
    w.forge.mergeBase = baseSha;
    w.forge.patch = w.git("diff", `${baseSha}..${headSha}`);
    w.forge.headNow = headSha;
    expect((await fetch(`${w.base}/api/inbox/pulls?refresh=1`)).status).toBe(200);
    w.forge.reads.length = 0;
    const response = await ask(w.base, "a.ts");
    expect(response.status).toBe(200);
    expect(await contentsOf(response)).toEqual({ oldContent: "old\n", newContent: "new\n" });
    expect(w.forge.reads.filter((r) => r.includes("/contents/"))).toEqual([]);
  });

  test("a renamed and edited file through the route: the old side comes from its old path", async () => {
    const w = await world({ codeReview: true });
    writeFileSync(join(w.project, "before.ts"), "a\nb\nc\nd\ne\nf\ng\nh\n");
    w.git("add", ".");
    w.git("commit", "-qm", "one");
    const baseSha = w.git("rev-parse", "HEAD").trim();
    w.git("mv", "before.ts", "after.ts");
    writeFileSync(join(w.project, "after.ts"), "a\nb\nc\nd\ne\nf\ng\nH\n");
    w.git("add", ".");
    w.git("commit", "-qm", "two");
    const headSha = w.git("rev-parse", "HEAD").trim();
    const patch = w.git("diff", "-M", `${baseSha}..${headSha}`);
    await w.sendGuide(patch, ["after.ts"]);
    w.forge.pull = ghPull({ headRefOid: headSha });
    w.forge.mergeBase = baseSha;
    w.forge.patch = patch;
    w.forge.headNow = headSha;
    expect((await fetch(`${w.base}/api/inbox/pulls?refresh=1`)).status).toBe(200);
    const [, oldId, newId] = /^index ([0-9a-f]+)\.\.([0-9a-f]+)/m.exec(patch)!;
    const response = await fetch(`${w.base}/api/inbox/pulls/file?key=${encodeURIComponent(KEY)}&scope=layer&path=after.ts&old=${oldId}&new=${newId}`);
    expect(await contentsOf(response)).toEqual({ oldContent: "a\nb\nc\nd\ne\nf\ng\nh\n", newContent: "a\nb\nc\nd\ne\nf\ng\nH\n" });
  });

  test("a file the diff does not change is not read, whatever blob id comes with it", async () => {
    const w = await world({ codeReview: true });
    w.forge.patch = `diff --git a/a.ts b/a.ts\nindex ${IDS.oldId}..${IDS.newId} 100644\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-old\n+new\n`;
    w.forge.files.set(fileAt(".env", HEAD), "new\n");
    w.forge.files.set(fileAt(".env", BASE), "old\n");
    w.forge.files.set(fileAt("a.ts", HEAD), "new\n");
    w.forge.files.set(fileAt("a.ts", BASE), "old\n");
    // The Inbox learns of the project from an agent's message, and of the PR from the list.
    await w.sendGuide(w.forge.patch, ["a.ts"]);
    expect((await fetch(`${w.base}/api/inbox/pulls?refresh=1`)).status).toBe(200);
    expect(await contentsOf(await ask(w.base, ".env"))).toEqual(NO_CONTENTS);
    expect(w.forge.reads.filter((r) => r.includes(".env"))).toEqual([]);
    expect(await contentsOf(await ask(w.base, "a.ts"))).toEqual({ oldContent: "old\n", newContent: "new\n" });
  });
});

describe("a guide's file", () => {
  async function changed(w: Awaited<ReturnType<typeof world>>, before = "one\ntwo\nthree\n", after = "one\n2\nthree\n") {
    writeFileSync(join(w.project, "a.ts"), before);
    w.git("add", ".");
    w.git("commit", "-qm", "one");
    writeFileSync(join(w.project, "a.ts"), after);
    return w.git("diff");
  }

  test("Code review off: the arrows still read the project's own blobs, and no forge is asked", async () => {
    const w = await world({ codeReview: false });
    const id = await w.sendGuide(await changed(w), ["a.ts"]);
    const response = await w.askGuide(id, "a.ts");
    expect(response.status).toBe(200);
    expect(await contentsOf(response)).toEqual({ oldContent: "one\ntwo\nthree\n", newContent: "one\n2\nthree\n" });
    expect(w.forge.reads).toEqual([]);
  });

  const PR_SOURCE = { kind: "pr", pr: { url: "https://github.com/northwind/billing-svc/pull/412", number: 412, title: "PR 412", platform: "github" } } as const;
  const patchOf = (path: string) => `diff --git a/${path} b/${path}\nindex ${IDS.oldId}..${IDS.newId} 100644\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+new\n`;
  /** A guide of a PR whose blobs this clone does not have. */
  const prGuide = (w: Awaited<ReturnType<typeof world>>, path: string, project?: string, rawPatch = patchOf(path)) =>
    w.sendGuide("", [], {
      ...(project ? { project_path: project } : {}),
      patch: undefined,
      guide: undefined,
      snapshot: buildGuideSnapshot({
        guide: { title: "T", intent: "I", sections: [{ title: "S", overview: "O", diffs: [{ file: path, summary: "s" }] }] },
        review: { rawPatch, gitRef: "main...head", source: PR_SOURCE },
        reviewed: [],
      } as unknown as Parameters<typeof buildGuideSnapshot>[0]),
    });

  test("a guide of a PR with the blobs missing here: only Code review asks the forge, and only the patch's own file opens", async () => {
    const on = await world({ codeReview: true });
    on.forge.files.set(fileAt("a.ts", HEAD), "new\n");
    on.forge.files.set(fileAt("a.ts", BASE), "old\n");
    // The Inbox learns of the project from the guide, and of the PR from the list.
    const id = await prGuide(on, "a.ts");
    expect((await fetch(`${on.base}/api/inbox/pulls?refresh=1`)).status).toBe(200);
    expect(await contentsOf(await on.askGuide(id, "a.ts"))).toEqual({ oldContent: "old\n", newContent: "new\n" });
    on.forge.files.set(fileAt("b.ts", HEAD), "NEW\n");
    on.forge.files.set(fileAt("b.ts", BASE), "old\n");
    expect(await contentsOf(await on.askGuide(await prGuide(on, "b.ts"), "b.ts"))).toEqual(NO_CONTENTS);

    const off = await world({ codeReview: false });
    off.forge.files.set(fileAt("a.ts", HEAD), "new\n");
    off.forge.files.set(fileAt("a.ts", BASE), "old\n");
    const response = await off.askGuide(await prGuide(off, "a.ts"), "a.ts");
    expect(response.status).toBe(200);
    expect(await contentsOf(response)).toEqual(NO_CONTENTS);
    expect(off.forge.reads).toEqual([]);
  });

  test("Code review turned off with the PR still listed: no forge read, and nothing served", async () => {
    const w = await world({ configCodeReview: true });
    w.forge.files.set(fileAt("a.ts", HEAD), "new\n");
    w.forge.files.set(fileAt("a.ts", BASE), "old\n");
    const id = await prGuide(w, "a.ts");
    expect((await fetch(`${w.base}/api/inbox/pulls?refresh=1`)).status).toBe(200);
    const turned = await fetch(`${w.base}/api/inbox/settings`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code_review: { on: false } }) });
    expect(turned.status).toBe(200);
    w.forge.reads.length = 0;
    const response = await w.askGuide(id, "a.ts");
    expect(response.status).toBe(200);
    expect(await contentsOf(response)).toEqual(NO_CONTENTS);
    expect(w.forge.reads).toEqual([]);
  });

  test("a guide of a PR that renamed and edited a file reads the old side at its old path", async () => {
    const w = await world({ codeReview: true });
    w.forge.files.set(fileAt("after.ts", HEAD), "new\n");
    w.forge.files.set(fileAt("before.ts", BASE), "old\n");
    const patch = `diff --git a/before.ts b/after.ts\nsimilarity index 90%\nrename from before.ts\nrename to after.ts\nindex ${IDS.oldId}..${IDS.newId} 100644\n--- a/before.ts\n+++ b/after.ts\n@@ -1 +1 @@\n-old\n+new\n`;
    const id = await prGuide(w, "after.ts", undefined, patch);
    expect((await fetch(`${w.base}/api/inbox/pulls?refresh=1`)).status).toBe(200);
    expect(await contentsOf(await w.askGuide(id, "after.ts"))).toEqual({ oldContent: "old\n", newContent: "new\n" });
  });

  test("a guide whose patch renames from outside the repository sends no forge read there", async () => {
    const w = await world({ codeReview: true });
    w.forge.files.set(fileAt("after.ts", HEAD), "new\n");
    const patch = `diff --git a/before.ts b/after.ts\nsimilarity index 90%\nrename from ../../../../user\nrename to after.ts\nindex ${IDS.oldId}..${IDS.newId} 100644\n--- a/../../../../user\n+++ b/after.ts\n@@ -1 +1 @@\n-old\n+new\n`;
    const id = await prGuide(w, "after.ts", undefined, patch);
    expect((await fetch(`${w.base}/api/inbox/pulls?refresh=1`)).status).toBe(200);
    w.forge.reads.length = 0;
    expect(await contentsOf(await w.askGuide(id, "after.ts"))).toEqual({ oldContent: null, newContent: null });
    expect(w.forge.reads.filter((endpoint) => endpoint.includes(".."))).toEqual([]);
  });

  test("a guide in another project naming this PR reads nothing of it", async () => {
    const w = await world({ codeReview: true, repoOf: (root) => ({ host: "github.com", display: root.endsWith("billing-svc") ? "northwind/billing-svc" : "someone/third" }) });
    w.forge.files.set(fileAt("a.ts", HEAD), "new\n");
    w.forge.files.set(fileAt("a.ts", BASE), "old\n");
    // The PR's own project is known to the Inbox, from a guide there.
    const own = await prGuide(w, "a.ts");
    const third = join(w.project, "..", "third");
    mkdirSync(third, { recursive: true });
    Bun.spawnSync(["git", "init", "-q"], { cwd: third, env: GIT_ENV });
    const cross = await prGuide(w, "a.ts", third);
    expect((await fetch(`${w.base}/api/inbox/pulls?refresh=1`)).status).toBe(200);
    expect(await contentsOf(await w.askGuide(own, "a.ts"))).toEqual({ oldContent: "old\n", newContent: "new\n" });
    w.forge.reads.length = 0;
    expect(await contentsOf(await w.askGuide(cross, "a.ts"))).toEqual(NO_CONTENTS);
    expect(w.forge.reads).toEqual([]);
  });

  test("another site, a bad path, no such message: refused", async () => {
    const w = await world({ codeReview: true });
    const id = await w.sendGuide(await changed(w), ["a.ts"]);
    expect((await w.askGuide(id, "a.ts", { Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
    expect((await w.askGuide(id, "../secret")).status).toBe(422);
    expect((await w.askGuide("msg_nothing", "a.ts")).status).toBe(404);
  });

  test("uncommitted edits: the old side from git, the new from the tree while it is the file the patch names", async () => {
    const w = await world({ codeReview: true });
    const id = await w.sendGuide(await changed(w), ["a.ts"]);
    expect(await contentsOf(await w.askGuide(id, "a.ts"))).toEqual({ oldContent: "one\ntwo\nthree\n", newContent: "one\n2\nthree\n" });
    // The tree moved on since the diff: the guide keeps the diff as sent, with no arrows rather than the wrong lines.
    writeFileSync(join(w.project, "a.ts"), "one\n2\nthree\nand a fourth\n");
    expect(await contentsOf(await w.askGuide(id, "a.ts"))).toEqual(NO_CONTENTS);
  });

  test("committed since: both sides still read by the patch's own blobs", async () => {
    const w = await world({ codeReview: true });
    const patch = await changed(w);
    w.git("add", ".");
    const id = await w.sendGuide(patch, ["a.ts"]);
    w.git("commit", "-qm", "two");
    writeFileSync(join(w.project, "a.ts"), "something else entirely\n");
    expect(await contentsOf(await w.askGuide(id, "a.ts"))).toEqual({ oldContent: "one\ntwo\nthree\n", newContent: "one\n2\nthree\n" });
  });

  test("a file the patch does not change is never read; an added or deleted one has no arrows; a renamed one opens", async () => {
    const w = await world({ codeReview: true });
    writeFileSync(join(w.project, "secret.env"), "TOKEN=1\n");
    writeFileSync(join(w.project, "gone.ts"), "gone\n");
    writeFileSync(join(w.project, "moved.ts"), "a\nb\nc\nd\ne\nf\ng\nh\n");
    const patch = await changed(w);
    w.git("rm", "-q", "gone.ts");
    w.git("mv", "moved.ts", "renamed.ts");
    writeFileSync(join(w.project, "renamed.ts"), "a\nb\nc\nd\ne\nf\ng\nH\n");
    writeFileSync(join(w.project, "added.ts"), "new\n");
    w.git("add", ".");
    const staged = w.git("diff", "--cached", "-M");
    const id = await w.sendGuide(staged, ["a.ts", "gone.ts", "renamed.ts", "added.ts"]);
    expect(patch).toContain("a.ts");
    for (const path of ["secret.env", "gone.ts", "added.ts"]) {
      expect(await contentsOf(await w.askGuide(id, path))).toEqual(NO_CONTENTS);
    }
    expect(await contentsOf(await w.askGuide(id, "renamed.ts"))).toEqual({ oldContent: "a\nb\nc\nd\ne\nf\ng\nh\n", newContent: "a\nb\nc\nd\ne\nf\ng\nH\n" });
    expect((await contentsOf(await w.askGuide(id, "a.ts"))).newContent).toBe("one\n2\nthree\n");
  });

  test("a comment on an opened line keeps what posts it in a review's main comment", async () => {
    const w = await world({ codeReview: true });
    const id = await w.sendGuide(await changed(w), ["a.ts"]);
    const annotation = { id: "ann-1", type: "comment", scope: "line", filePath: "a.ts", lineStart: 2, lineEnd: 2, side: "new", text: "Why?", outsideDiff: true, anchorText: "2", createdAt: 1 };
    const saved = await fetch(`${w.base}/api/inbox/messages/${id}/guide/annotations`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ annotation }) });
    expect(saved.status).toBe(200);
    expect(((await saved.json()) as { annotation: { annotation: Record<string, unknown> } }).annotation.annotation).toMatchObject({ outsideDiff: true, anchorText: "2" });
  });

  test("a comment on a line in no hunk: refused without the mark, kept with it, and the file must still be in the patch", async () => {
    const w = await world({ codeReview: true });
    const before = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`);
    const after = before.map((line, i) => (i === 30 ? "changed" : line));
    const id = await w.sendGuide(await changed(w, `${before.join("\n")}\n`, `${after.join("\n")}\n`), ["a.ts"]);
    const save = (annotation: Record<string, unknown>) =>
      fetch(`${w.base}/api/inbox/messages/${id}/guide/annotations`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ annotation }) });
    // Line 5 is far above the hunk: only an arrow shows it.
    const opened = { type: "comment", scope: "line", filePath: "a.ts", lineStart: 5, lineEnd: 5, side: "new", text: "Why?" };
    expect((await save({ ...opened, id: "ann-closed" })).status).toBe(422);
    const kept = await save({ ...opened, id: "ann-opened", outsideDiff: true, anchorText: "line 5" });
    expect(kept.status).toBe(200);
    expect(((await kept.json()) as { annotation: { annotation: Record<string, unknown> } }).annotation.annotation).toMatchObject({ lineStart: 5, outsideDiff: true });
    expect((await save({ ...opened, id: "ann-elsewhere", filePath: "b.ts", outsideDiff: true })).status).toBe(422);
  });

  test("a binary file past the patch's own check has no arrows", async () => {
    const w = await world({ codeReview: true });
    writeFileSync(join(w.project, "a.ts"), "text\u0000one\n");
    w.git("add", ".");
    w.git("commit", "-qm", "one");
    writeFileSync(join(w.project, "a.ts"), "text\u0000two\n");
    // A text-looking patch of a file git treats as binary, as an agent could send with --text.
    const id = await w.sendGuide(w.git("diff", "--text"), ["a.ts"]);
    expect(await contentsOf(await w.askGuide(id, "a.ts"))).toEqual(NO_CONTENTS);
  });
});

/**
 * The image previews' routes (review parity B2: `/api/inbox/pulls/review-image` and
 * `/api/inbox/messages/:id/guide/review-image`) through the running Inbox's doors: the guards inbox.ts puts around the
 * shared handler (inbox-review-image.test.ts proves the handler's own answers).
 */
describe("the image previews' routes", () => {
  const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  const png = (tag: string) => Buffer.concat([PNG, Buffer.from(tag, "latin1")]);
  const imageOf = async (response: Response) => Buffer.from(await response.arrayBuffer());

  /** A PR that changes img/a.png, its two commits in the project's clone. */
  async function pictured(w: Awaited<ReturnType<typeof world>>) {
    mkdirSync(join(w.project, "img"), { recursive: true });
    writeFileSync(join(w.project, "img/a.png"), png("before"));
    w.git("add", ".");
    w.git("commit", "-qm", "one");
    const baseSha = w.git("rev-parse", "HEAD").trim();
    writeFileSync(join(w.project, "img/a.png"), png("after"));
    w.git("commit", "-qam", "two");
    const headSha = w.git("rev-parse", "HEAD").trim();
    const patch = w.git("diff", `${baseSha}..${headSha}`);
    // The Inbox learns of the project from an agent's message, and of the PR from the list.
    await w.sendGuide(patch, ["img/a.png"]);
    w.forge.pull = ghPull({ headRefOid: headSha });
    w.forge.mergeBase = baseSha;
    w.forge.patch = patch;
    w.forge.headNow = headSha;
    expect((await fetch(`${w.base}/api/inbox/pulls?refresh=1`)).status).toBe(200);
    w.forge.reads.length = 0;
    return headSha;
  }
  const askPull = (base: string, side: "old" | "new", snapshot: string, headers: Record<string, string> = {}) =>
    fetch(`${base}/api/inbox/pulls/review-image?key=${encodeURIComponent(KEY)}&scope=layer&path=img/a.png&side=${side}&snapshot=${snapshot}`, { headers });
  const askGuideImage = (base: string, id: string, path: string, side: "old" | "new", headers: Record<string, string> = {}) =>
    fetch(`${base}/api/inbox/messages/${id}/guide/review-image?path=${encodeURIComponent(path)}&side=${side}&snapshot=${id}`, { headers });

  test("a PR's image: each side from the project's clone at the head on screen", async () => {
    const w = await world({ codeReview: true });
    const head = await pictured(w);
    const before = await askPull(w.base, "old", head);
    expect(before.status).toBe(200);
    expect(before.headers.get("content-type")).toBe("image/png");
    expect((await imageOf(before)).equals(png("before"))).toBe(true);
    expect((await imageOf(await askPull(w.base, "new", head))).equals(png("after"))).toBe(true);
    expect(w.forge.reads.filter((r) => r.includes("/contents/"))).toEqual([]);
  });

  test("a PR's image with Code review off: 409 code_review_off, and nothing runs", async () => {
    const w = await world({ codeReview: false });
    const response = await askPull(w.base, "new", HEAD);
    expect(response.status).toBe(409);
    expect(((await response.json()) as { code: string }).code).toBe("code_review_off");
    expect(w.forge.reads).toEqual([]);
  });

  test("a PR's image asked by another site: 403, and nothing is read", async () => {
    const w = await world({ codeReview: true });
    const head = await pictured(w);
    expect((await askPull(w.base, "new", head, { "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
    expect((await askPull(w.base, "new", head, { Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
    expect(w.forge.reads).toEqual([]);
  });

  test("a guide's image: the blobs its patch names, through the route", async () => {
    const w = await world({ codeReview: false });
    mkdirSync(join(w.project, "img"), { recursive: true });
    writeFileSync(join(w.project, "img/a.png"), png("before"));
    w.git("add", ".");
    w.git("commit", "-qm", "one");
    writeFileSync(join(w.project, "img/a.png"), png("after"));
    const id = await w.sendGuide(w.git("diff"), ["img/a.png"]);
    const before = await askGuideImage(w.base, id, "img/a.png", "old");
    expect(before.status).toBe(200);
    expect((await imageOf(before)).equals(png("before"))).toBe(true);
    expect((await imageOf(await askGuideImage(w.base, id, "img/a.png", "new"))).equals(png("after"))).toBe(true);
    expect((await askGuideImage(w.base, id, "img/a.png", "new", { "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
    expect(w.forge.reads).toEqual([]);
  });

  test("a guide in another project naming this PR: the forge is never asked for its image", async () => {
    const w = await world({ codeReview: true, repoOf: (root) => ({ host: "github.com", display: root.endsWith("billing-svc") ? "northwind/billing-svc" : "someone/third" }) });
    const bytes = png("forge");
    w.forge.files.set(`repos/northwind/billing-svc/contents/${encodeURIComponent("img/b.png")}?ref=${HEAD}`, JSON.stringify({ type: "file", sha: "c".repeat(40), size: bytes.length, encoding: "base64", content: bytes.toString("base64") }));
    const imagePatch = `diff --git a/img/b.png b/img/b.png\nindex ${gitBlobId(png("old")).slice(0, 10)}..${gitBlobId(png("forge")).slice(0, 10)} 100644\nBinary files a/img/b.png and b/img/b.png differ\n`;
    const pr = (project?: string) =>
      w.sendGuide("", [], {
        ...(project ? { project_path: project } : {}),
        patch: undefined,
        guide: undefined,
        snapshot: buildGuideSnapshot({
          guide: { title: "T", intent: "I", sections: [{ title: "S", overview: "O", diffs: [{ file: "img/b.png", summary: "s" }] }] },
          review: { rawPatch: imagePatch, gitRef: "main...head", source: { kind: "pr", pr: { url: "https://github.com/northwind/billing-svc/pull/412", number: 412, title: "PR 412", platform: "github" } } },
          reviewed: [],
        } as unknown as Parameters<typeof buildGuideSnapshot>[0]),
      });
    // The PR's own project is known to the Inbox, from a guide there.
    const own = await pr();
    const third = join(w.project, "..", "third");
    mkdirSync(third, { recursive: true });
    Bun.spawnSync(["git", "init", "-q"], { cwd: third, env: GIT_ENV });
    const cross = await pr(third);
    expect((await fetch(`${w.base}/api/inbox/pulls?refresh=1`)).status).toBe(200);
    // The PR's own project's guide reads the PR's side from the forge ...
    const near = await askGuideImage(w.base, own, "img/b.png", "new");
    expect(near.status).toBe(200);
    expect((await imageOf(near)).equals(bytes)).toBe(true);
    // ... and one in another project naming the same PR reads nothing of it.
    w.forge.reads.length = 0;
    const response = await askGuideImage(w.base, cross, "img/b.png", "new");
    expect(response.status).toBe(404);
    expect(w.forge.reads).toEqual([]);
  });
});

/**
 * The rendered Markdown pictures' routes (review parity B3: `/api/inbox/pulls/review-markdown-image` and
 * `/api/inbox/messages/:id/guide/review-markdown-image`) through the running Inbox's doors: the guards inbox.ts puts
 * around the shared handler (inbox-review-markdown-image.test.ts proves the handler's own answers).
 */
describe("the rendered Markdown pictures' routes", () => {
  const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  const png = (tag: string) => Buffer.concat([PNG, Buffer.from(tag, "latin1")]);
  const imageOf = async (response: Response) => Buffer.from(await response.arrayBuffer());

  /** A PR whose README.md comes to show img/logo.png (unchanged), its two commits in the project's clone. */
  async function documented(w: Awaited<ReturnType<typeof world>>) {
    mkdirSync(join(w.project, "img"), { recursive: true });
    writeFileSync(join(w.project, "img/logo.png"), png("logo"));
    writeFileSync(join(w.project, "README.md"), "# Ledger\n");
    w.git("add", ".");
    w.git("commit", "-qm", "one");
    const baseSha = w.git("rev-parse", "HEAD").trim();
    writeFileSync(join(w.project, "README.md"), "# Ledger\n\n![logo](img/logo.png)\n");
    w.git("commit", "-qam", "two");
    const headSha = w.git("rev-parse", "HEAD").trim();
    const patch = w.git("diff", `${baseSha}..${headSha}`);
    await w.sendGuide(patch, ["README.md"]);
    w.forge.pull = ghPull({ headRefOid: headSha });
    w.forge.mergeBase = baseSha;
    w.forge.patch = patch;
    w.forge.headNow = headSha;
    expect((await fetch(`${w.base}/api/inbox/pulls?refresh=1`)).status).toBe(200);
    w.forge.reads.length = 0;
    return headSha;
  }
  const askPull = (base: string, snapshot: string, headers: Record<string, string> = {}) =>
    fetch(`${base}/api/inbox/pulls/review-markdown-image?key=${encodeURIComponent(KEY)}&scope=layer&doc=README.md&side=new&src=img%2Flogo.png&snapshot=${snapshot}`, { headers });
  const askGuide = (base: string, id: string, src: string, headers: Record<string, string> = {}) =>
    fetch(`${base}/api/inbox/messages/${id}/guide/review-markdown-image?doc=README.md&side=new&src=${encodeURIComponent(src)}&snapshot=${id}`, { headers });

  test("a PR's README picture: read from the project's clone at the head on screen", async () => {
    const w = await world({ codeReview: true });
    const head = await documented(w);
    const response = await askPull(w.base, head);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect((await imageOf(response)).equals(png("logo"))).toBe(true);
    expect(w.forge.reads.filter((r) => r.includes("/contents/"))).toEqual([]);
  });

  test("a PR's README picture with Code review off: 409 code_review_off, and nothing runs", async () => {
    const w = await world({ codeReview: false });
    const response = await askPull(w.base, HEAD);
    expect(response.status).toBe(409);
    expect(((await response.json()) as { code: string }).code).toBe("code_review_off");
    expect(w.forge.reads).toEqual([]);
  });

  test("a PR's README picture asked by another site: 403, and nothing is read", async () => {
    const w = await world({ codeReview: true });
    const head = await documented(w);
    expect((await askPull(w.base, head, { "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
    expect(w.forge.reads).toEqual([]);
  });

  test("a guide's README picture: through the route, never from another site", async () => {
    const w = await world({ codeReview: false });
    mkdirSync(join(w.project, "img"), { recursive: true });
    writeFileSync(join(w.project, "img/logo.png"), png("logo"));
    writeFileSync(join(w.project, "README.md"), "# Ledger\n");
    w.git("add", ".");
    w.git("commit", "-qm", "one");
    writeFileSync(join(w.project, "README.md"), "# Ledger\n\n![logo](img/logo.png)\n");
    const id = await w.sendGuide(w.git("diff"), ["README.md"]);
    const response = await askGuide(w.base, id, "img/logo.png");
    expect(response.status).toBe(200);
    expect((await imageOf(response)).equals(png("logo"))).toBe(true);
    expect((await askGuide(w.base, id, "img/logo.png", { "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
    expect((await askGuide(w.base, id, "../outside.png")).status).toBe(403);
    expect(w.forge.reads).toEqual([]);
  });

  test("a guide in another project naming this PR: the forge is never asked for its README's picture", async () => {
    const w = await world({ codeReview: true, repoOf: (root) => ({ host: "github.com", display: root.endsWith("billing-svc") ? "northwind/billing-svc" : "someone/third" }) });
    const readme = Buffer.from("![b](img/b.png)\n");
    const picture = png("forge");
    const served = (path: string, bytes: Buffer) =>
      w.forge.files.set(`repos/northwind/billing-svc/contents/${encodeURIComponent(path)}?ref=${HEAD}`, JSON.stringify({ type: "file", sha: "c".repeat(40), size: bytes.length, encoding: "base64", content: bytes.toString("base64") }));
    served("README.md", readme);
    served("img/b.png", picture);
    const id10 = (bytes: Buffer) => gitBlobId(bytes).slice(0, 10);
    const rawPatch =
      `diff --git a/README.md b/README.md\nindex ${id10(Buffer.from("old\n"))}..${id10(readme)} 100644\n--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-old\n+![b](img/b.png)\n` +
      `diff --git a/img/b.png b/img/b.png\nindex ${id10(png("old"))}..${id10(picture)} 100644\nBinary files a/img/b.png and b/img/b.png differ\n`;
    const pr = (project?: string) =>
      w.sendGuide("", [], {
        ...(project ? { project_path: project } : {}),
        patch: undefined,
        guide: undefined,
        snapshot: buildGuideSnapshot({
          guide: { title: "T", intent: "I", sections: [{ title: "S", overview: "O", diffs: [{ file: "README.md", summary: "s" }] }] },
          review: { rawPatch, gitRef: "main...head", source: { kind: "pr", pr: { url: "https://github.com/northwind/billing-svc/pull/412", number: 412, title: "PR 412", platform: "github" } } },
          reviewed: [],
        } as unknown as Parameters<typeof buildGuideSnapshot>[0]),
      });
    const own = await pr();
    const third = join(w.project, "..", "third");
    mkdirSync(third, { recursive: true });
    Bun.spawnSync(["git", "init", "-q"], { cwd: third, env: GIT_ENV });
    const cross = await pr(third);
    expect((await fetch(`${w.base}/api/inbox/pulls?refresh=1`)).status).toBe(200);
    // The PR's own project's guide reads the document and its picture from the forge ...
    const near = await askGuide(w.base, own, "img/b.png");
    expect(near.status).toBe(200);
    expect((await imageOf(near)).equals(picture)).toBe(true);
    // ... and one in another project naming the same PR reads nothing of it.
    w.forge.reads.length = 0;
    expect((await askGuide(w.base, cross, "img/b.png")).status).not.toBe(200);
    expect(w.forge.reads).toEqual([]);
  });
});


/**
 * The package changes card's routes (review parity B5: `/api/inbox/pulls/package-changes` and
 * `/api/inbox/messages/:id/guide/package-changes`) through the running Inbox's doors: the guards inbox.ts puts around
 * the shared service (inbox-package-changes.test.ts proves the rows and the reads).
 */
describe("the package changes card's routes", () => {
  const manifest = (dependencies: Record<string, string>) => `${JSON.stringify({ name: "billing-svc", version: "1.0.0", dependencies }, null, 2)}\n`;
  type Cards = { cards: { path: string; changes: { name: string; kind: string }[]; lookup: { names: string[] } }[]; lookup: { total: number } };
  const rowsOf = (body: Cards) => body.cards.flatMap((card) => card.changes.map((change) => `${card.path} ${change.name} ${change.kind}`)).sort();

  /** A PR that bumps a dependency in package.json, its two commits in the project's clone. */
  async function bumped(w: Awaited<ReturnType<typeof world>>) {
    writeFileSync(join(w.project, "package.json"), manifest({ "left-pad": "^1.1.0" }));
    w.git("add", ".");
    w.git("commit", "-qm", "one");
    const baseSha = w.git("rev-parse", "HEAD").trim();
    writeFileSync(join(w.project, "package.json"), manifest({ "left-pad": "^1.3.0", "tiny-queue": "^0.2.1" }));
    w.git("commit", "-qam", "two");
    const headSha = w.git("rev-parse", "HEAD").trim();
    const patch = w.git("diff", `${baseSha}..${headSha}`);
    await w.sendGuide(patch, ["package.json"]);
    w.forge.pull = ghPull({ headRefOid: headSha });
    w.forge.mergeBase = baseSha;
    w.forge.patch = patch;
    w.forge.headNow = headSha;
    expect((await fetch(`${w.base}/api/inbox/pulls?refresh=1`)).status).toBe(200);
    w.forge.reads.length = 0;
    return headSha;
  }
  const askPull = (base: string, snapshot: string, headers: Record<string, string> = {}) =>
    fetch(`${base}/api/inbox/pulls/package-changes?key=${encodeURIComponent(KEY)}&scope=layer&snapshot=${snapshot}`, { headers });
  const askGuide = (base: string, id: string, headers: Record<string, string> = {}) => fetch(`${base}/api/inbox/messages/${id}/guide/package-changes?snapshot=${id}`, { headers });

  test("a PR's card: the rows of the diff at the head on screen, read from the project's clone; no name offered to npm", async () => {
    const w = await world({ codeReview: true });
    const head = await bumped(w);
    const response = await askPull(w.base, head);
    expect(response.status).toBe(200);
    const body = (await response.json()) as Cards;
    expect(rowsOf(body)).toEqual(["package.json left-pad upgraded", "package.json tiny-queue added"]);
    expect(body.lookup.total).toBe(0);
    expect(w.forge.reads.filter((r) => r.includes("/contents/"))).toEqual([]);
  });

  test("a PR's card with Code review off: 409 code_review_off, and nothing runs", async () => {
    const w = await world({ codeReview: false });
    const response = await askPull(w.base, HEAD);
    expect(response.status).toBe(409);
    expect(((await response.json()) as { code: string }).code).toBe("code_review_off");
    expect(w.forge.reads).toEqual([]);
  });

  test("a PR's card asked by another site: 403, and nothing is read", async () => {
    const w = await world({ codeReview: true });
    const head = await bumped(w);
    expect((await askPull(w.base, head, { "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
    expect((await askPull(w.base, head, { Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
    expect(w.forge.reads).toEqual([]);
  });

  test("a guide's card: the blobs its patch names, through the route; another site's ask refused", async () => {
    const w = await world({ codeReview: false });
    writeFileSync(join(w.project, "package.json"), manifest({ "left-pad": "^1.1.0" }));
    w.git("add", ".");
    w.git("commit", "-qm", "one");
    writeFileSync(join(w.project, "package.json"), manifest({ "left-pad": "^2.0.0" }));
    const id = await w.sendGuide(w.git("diff"), ["package.json"]);
    const response = await askGuide(w.base, id);
    expect(response.status).toBe(200);
    expect(rowsOf((await response.json()) as Cards)).toEqual(["package.json left-pad upgraded"]);
    expect((await askGuide(w.base, id, { "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
    expect(w.forge.reads).toEqual([]);
  });

  test("a guide in another project naming this PR: the forge is never asked for its files", async () => {
    const w = await world({ codeReview: true, repoOf: (root) => ({ host: "github.com", display: root.endsWith("billing-svc") ? "northwind/billing-svc" : "someone/third" }) });
    const text = manifest({ "tiny-queue": "^0.2.1" });
    const bytes = Buffer.from(text);
    w.forge.files.set(`repos/northwind/billing-svc/contents/${encodeURIComponent("tools/package.json")}?ref=${HEAD}`, JSON.stringify({ type: "file", sha: "c".repeat(40), size: bytes.length, encoding: "base64", content: bytes.toString("base64") }));
    const added = `diff --git a/tools/package.json b/tools/package.json\nnew file mode 100644\nindex 0000000000..${gitBlobId(bytes).slice(0, 10)}\n--- /dev/null\n+++ b/tools/package.json\n@@ -0,0 +1,${text.split("\n").length - 1} @@\n${text.split("\n").slice(0, -1).map((line) => `+${line}`).join("\n")}\n`;
    const pr = (project?: string) =>
      w.sendGuide("", [], {
        ...(project ? { project_path: project } : {}),
        patch: undefined,
        guide: undefined,
        snapshot: buildGuideSnapshot({
          guide: { title: "T", intent: "I", sections: [{ title: "S", overview: "O", diffs: [{ file: "tools/package.json", summary: "s" }] }] },
          review: { rawPatch: added, gitRef: "main...head", source: { kind: "pr", pr: { url: "https://github.com/northwind/billing-svc/pull/412", number: 412, title: "PR 412", platform: "github" } } },
          reviewed: [],
        } as unknown as Parameters<typeof buildGuideSnapshot>[0]),
      });
    const own = await pr();
    const third = join(w.project, "..", "third");
    mkdirSync(third, { recursive: true });
    Bun.spawnSync(["git", "init", "-q"], { cwd: third, env: GIT_ENV });
    const cross = await pr(third);
    expect((await fetch(`${w.base}/api/inbox/pulls?refresh=1`)).status).toBe(200);
    // The PR's own project's guide reads the PR's side from the forge ...
    const near = await askGuide(w.base, own);
    expect(near.status).toBe(200);
    expect(rowsOf((await near.json()) as Cards)).toEqual(["tools/package.json tiny-queue added"]);
    // ... and one in another project naming the same PR reads nothing of it.
    w.forge.reads.length = 0;
    const far = await askGuide(w.base, cross);
    expect(far.status).toBe(200);
    expect(rowsOf((await far.json()) as Cards)).toEqual([]);
    expect(w.forge.reads).toEqual([]);
  });
});
