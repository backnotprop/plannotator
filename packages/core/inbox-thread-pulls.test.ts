/**
 * A thread's PRs, the pure part (approval "inbox-pr-binding", 2026-11-08).
 * The failures these guard: a bare `#123` (no repository) that gets coupled
 * to some guessed repo instead of refused with how to write it; a GitLab MR
 * read as a GitHub PR (or the other way); one bad ref in a list that still
 * lets the good ones through; a stack shown out of order or mixed with
 * related PRs; and a row's mark that shows a merged PR while one is still
 * open.
 */
import { describe, expect, test } from "bun:test";
import { parseForgePullRef } from "./forge-ref-card";
import { gitlabHostsSnapshot, learnGitlabHosts } from "./forge-refs";
import {
  inboxThreadPullGroups,
  inboxThreadPullHeadline,
  inboxThreadPullRefError,
  inboxThreadPullsSummary,
  inboxThreadPullText,
  inboxThreadPullWire,
  ownGithubRowOffGithub,
  parseInboxThreadPullRef,
  parseInboxThreadPullRefs,
  type InboxThreadPull,
  type InboxThreadPullState,
} from "./inbox-thread-pulls";

describe("refs", () => {
  test("owner/repo#n, group/sub/project!n and both forges' URLs read; the key tells GitHub from GitLab", () => {
    const gh = parseInboxThreadPullRef("northwind/billing-svc#412");
    expect("key" in gh && gh.key).toBe("github.com/northwind/billing-svc#412");
    expect("url" in gh && gh.url).toBe("https://github.com/northwind/billing-svc/pull/412");
    const gl = parseInboxThreadPullRef("acme/platform/api!61");
    expect("key" in gl && gl.key).toBe("gitlab.com/acme/platform/api#61:pull");
    expect("url" in gl && gl.url).toBe("https://gitlab.com/acme/platform/api/-/merge_requests/61");
    const ghUrl = parseInboxThreadPullRef("https://github.com/Northwind/Billing-Svc/pull/412/files");
    expect("key" in ghUrl && ghUrl.key).toBe("github.com/northwind/billing-svc#412");
    const glUrl = parseInboxThreadPullRef("https://gitlab.com/acme/platform/api/-/merge_requests/61");
    expect("key" in glUrl && glUrl.key).toBe("gitlab.com/acme/platform/api#61:pull");
  });

  test("a short group/project!n is on the project's own GitLab host; a URL keeps its host, and owner/repo#n stays on github.com", () => {
    const keyOf = (text: string, host?: string | null) => {
      const parsed = parseInboxThreadPullRef(text, host);
      return "key" in parsed ? [parsed.key, parsed.url] : parsed.error;
    };
    // Only GitLab writes `!45`: any project host but GitHub's or Bitbucket's is where it is, whatever it is called.
    // Never gitlab.com for a self-managed project: that would send its private path to a public site.
    for (const host of ["gitlab.acme.dev", "GitLab.Acme.Dev:2222", "code.gitlab.acme.dev", "gitlab-master.example.com", "code.gitlab-prod.example.org", "code.corp.example", "git.acme.internal", "gitlab.com-evil.example", "gitlab.com.evil.example"]) {
      const at = host.toLowerCase().replace(/:\d+$/, "");
      expect(keyOf("acme/platform/api!61", host)).toEqual([`${at}/acme/platform/api#61:pull`, `https://${at}/acme/platform/api/-/merge_requests/61`]);
    }
    // No usable remote host (none, an SSH alias), gitlab.com and its aliases, a GitHub or Bitbucket project: gitlab.com.
    for (const host of [undefined, null, "", "work-gl", "gitlab.com", "altssh.gitlab.com", "github.com", "github.acme.dev", "bitbucket.org"]) {
      expect(keyOf("acme/platform/api!61", host)).toEqual(["gitlab.com/acme/platform/api#61:pull", "https://gitlab.com/acme/platform/api/-/merge_requests/61"]);
    }
    expect(keyOf("https://gitlab.com/acme/platform/api/-/merge_requests/61", "gitlab.acme.dev")).toEqual(["gitlab.com/acme/platform/api#61:pull", "https://gitlab.com/acme/platform/api/-/merge_requests/61"]);
    expect(keyOf("https://gitlab.other.dev/a/b/-/merge_requests/2", "gitlab.acme.dev")).toEqual(["gitlab.other.dev/a/b#2:pull", "https://gitlab.other.dev/a/b/-/merge_requests/2"]);
    expect(keyOf("northwind/billing-svc#412", "gitlab.acme.dev")).toEqual(["github.com/northwind/billing-svc#412", "https://github.com/northwind/billing-svc/pull/412"]);
    const list = parseInboxThreadPullRefs(["acme/api!3", "https://gitlab.acme.dev/acme/api/-/merge_requests/3"], "add", "gitlab.acme.dev");
    expect("refs" in list && list.refs.map((ref) => ref.key)).toEqual(["gitlab.acme.dev/acme/api#3:pull"]);
    // Written back as its URL: the short form would read as gitlab.com in a thread of another project.
    expect(inboxThreadPullText({ pull: "gitlab.acme.dev/acme/api#3:pull", url: "https://gitlab.acme.dev/acme/api/-/merge_requests/3" })).toBe("https://gitlab.acme.dev/acme/api/-/merge_requests/3");
  });

  test("a self-managed GitLab at any address: its MR URL reads by shape, its short ref by the project's host", () => {
    const keyOf = (text: string, host?: string | null) => {
      const parsed = parseInboxThreadPullRef(text, host);
      return "key" in parsed ? [parsed.key, parsed.url] : parsed.error;
    };
    const before = [...gitlabHostsSnapshot()];
    try {
      const url = "https://git.acme.com/acme/platform/api/-/merge_requests/61";
      expect(parseForgePullRef(url)).toEqual({ platform: "gitlab", host: "git.acme.com", owner: "acme/platform", repo: "api", number: 61, kind: "pull" });
      expect(keyOf(url)).toEqual(["git.acme.com/acme/platform/api#61:pull", url]);
      expect(keyOf("https://git.acme.com:8443/acme/api/-/merge_requests/2")).toEqual(["git.acme.com:8443/acme/api#2:pull", "https://git.acme.com:8443/acme/api/-/merge_requests/2"]);
      expect(inboxThreadPullText({ pull: "git.acme.com:8443/acme/api#2:pull", url: "https://moved.example/x" })).toBe("https://git.acme.com:8443/acme/api/-/merge_requests/2");
      expect(keyOf("acme/platform/api!61", "git.acme.com")).toEqual(["git.acme.com/acme/platform/api#61:pull", url]);
      learnGitlabHosts(["git.acme.com"]);
      expect(parseForgePullRef("acme/platform/api!61", "git.acme.com")).toMatchObject({ platform: "gitlab", host: "git.acme.com" });
      expect(keyOf("acme/platform/api!61", "git.acme.com")).toEqual(["git.acme.com/acme/platform/api#61:pull", url]);
      expect(keyOf("acme/platform/api!61", "source.acme.io")).toEqual(["source.acme.io/acme/platform/api#61:pull", "https://source.acme.io/acme/platform/api/-/merge_requests/61"]);
      // A GitLab known with its port (gitlabHosts, glab): a remote host has none, so the short ref takes the known one's.
      learnGitlabHosts(["git.acme.com:8443"]);
      expect(keyOf("acme/api!2", "git.acme.com")).toEqual(["git.acme.com:8443/acme/api#2:pull", "https://git.acme.com:8443/acme/api/-/merge_requests/2"]);
      learnGitlabHosts(["git.acme.com:8443", "git.acme.com:9443"]);
      expect(keyOf("acme/api!2", "git.acme.com")).toEqual(["git.acme.com/acme/api#2:pull", "https://git.acme.com/acme/api/-/merge_requests/2"]);
      expect(keyOf("northwind/billing-svc#412", "git.acme.com")).toEqual(["github.com/northwind/billing-svc#412", "https://github.com/northwind/billing-svc/pull/412"]);
      expect(keyOf("https://github.com/northwind/billing-svc/pull/412", "git.acme.com")).toEqual(["github.com/northwind/billing-svc#412", "https://github.com/northwind/billing-svc/pull/412"]);
      expect(keyOf("https://gitlab.com/acme/platform/api/-/merge_requests/61", "git.acme.com")).toEqual(["gitlab.com/acme/platform/api#61:pull", "https://gitlab.com/acme/platform/api/-/merge_requests/61"]);
      expect(keyOf("acme/platform/api!61")).toEqual(["gitlab.com/acme/platform/api#61:pull", "https://gitlab.com/acme/platform/api/-/merge_requests/61"]);
      expect(keyOf("https://git.acme.com/acme/api/-/issues/3", "git.acme.com")).toEqual(inboxThreadPullRefError("https://git.acme.com/acme/api/-/issues/3"));
    } finally {
      learnGitlabHosts(before);
    }
  });

  test("a short owner/repo#n is never github.com's in a project on a host that is no known forge; a GitHub Enterprise project's is on its host (#4700)", () => {
    const keyOf = (text: string, host?: string | null) => {
      const parsed = parseInboxThreadPullRef(text, host);
      return "key" in parsed ? [parsed.key, parsed.url] : parsed.error;
    };
    const onGithub = ["github.com/alice/private-repo#123", "https://github.com/alice/private-repo/pull/123"];
    // Self-hosted Forgejo or Gitea, or a dotless SSH alias: refused like any ref the Inbox cannot read, so github.com is never asked about it.
    for (const host of ["forgejo.example.com", "Forgejo.Example.com:2222", "git.acme.internal", "gitea.corp.example", "forgejo-host", "gitea", "work-gh"]) {
      expect(parseForgePullRef("alice/private-repo#123", host)).toBeNull();
      expect(keyOf("alice/private-repo#123", host)).toEqual(inboxThreadPullRefError("alice/private-repo#123"));
      // A full github.com URL is still github.com's.
      expect(keyOf("https://github.com/alice/private-repo/pull/123", host)).toEqual(onGithub);
    }
    // GitHub Enterprise: the project's own host.
    expect(keyOf("alice/private-repo#123", "github.acme.dev")).toEqual(["github.acme.dev/alice/private-repo#123", "https://github.acme.dev/alice/private-repo/pull/123"]);
    expect(parseForgePullRef("alice/private-repo#123", "github.acme.dev")).toMatchObject({ platform: "github", host: "github.acme.dev" });
    // github.com and its SSH aliases, GitLab (whose `#` is an issue), Bitbucket, no remote host: github.com, as before.
    for (const host of [undefined, null, "", "github.com", "github.com-work", "ssh.github.com", "gitlab.com", "gitlab.acme.dev", "bitbucket.org"]) {
      expect(keyOf("alice/private-repo#123", host)).toEqual(onGithub);
    }
    // The GitLab short form is unchanged in a Forgejo project.
    expect(keyOf("acme/api!3", "forgejo.example.com")).toEqual(["forgejo.example.com/acme/api#3:pull", "https://forgejo.example.com/acme/api/-/merge_requests/3"]);
    // An opaque host the Inbox knows as a GitLab (glab, `gitlabHosts`, with or without a port) is a GitLab.
    const before = [...gitlabHostsSnapshot()];
    try {
      learnGitlabHosts(["code.acme.dev:8443"]);
      expect(keyOf("alice/private-repo#123", "code.acme.dev")).toEqual(onGithub);
    } finally {
      learnGitlabHosts(before);
    }
  });

  test("on GitLab or Bitbucket a short owner/repo#n naming the project's own path is refused; another repository's stays github.com's (#4700)", () => {
    const keyOf = (text: string, host: string, path: string) => {
      const parsed = parseInboxThreadPullRef(text, { host, path });
      return "key" in parsed ? [parsed.key, parsed.url] : parsed.error;
    };
    const upstream = ["github.com/northwind/billing-svc#412", "https://github.com/northwind/billing-svc/pull/412"];
    for (const host of ["gitlab.acme.dev", "gitlab.com", "bitbucket.org"]) {
      // The project's own path, any case: its PR is not github.com's, and asking there would send its private name.
      expect(keyOf("alice/private-repo#123", host, "alice/private-repo")).toEqual(inboxThreadPullRefError("alice/private-repo#123"));
      expect(keyOf("Alice/Private-Repo#123", host, "alice/private-repo")).toEqual(inboxThreadPullRefError("Alice/Private-Repo#123"));
      // An upstream GitHub PR another repository holds is cited by its short form, as before.
      expect(keyOf("northwind/billing-svc#412", host, "alice/private-repo")).toEqual(upstream);
      // Its URL is always what it says.
      expect(keyOf("https://github.com/alice/private-repo/pull/123", host, "alice/private-repo")).toEqual(["github.com/alice/private-repo#123", "https://github.com/alice/private-repo/pull/123"]);
    }
    // A nested GitLab group: the whole path is compared, so a short ref naming its last two parts is another repository.
    expect(keyOf("platform/api#7", "gitlab.acme.dev", "acme/platform/api")).toEqual(["github.com/platform/api#7", "https://github.com/platform/api/pull/7"]);
    expect(keyOf("acme/platform#7", "gitlab.acme.dev", "acme/platform/api")).toEqual(["github.com/acme/platform#7", "https://github.com/acme/platform/pull/7"]);
    // A GitHub project's own path is on its own host, github.com or GitHub Enterprise, as before.
    expect(keyOf("alice/private-repo#123", "github.com", "alice/private-repo")).toEqual(["github.com/alice/private-repo#123", "https://github.com/alice/private-repo/pull/123"]);
    expect(keyOf("alice/private-repo#123", "github.acme.dev", "alice/private-repo")).toEqual(["github.acme.dev/alice/private-repo#123", "https://github.acme.dev/alice/private-repo/pull/123"]);
    // A stored github.com row: the project's own path on another forge (or a dotless SSH alias) is never read there; any other row is.
    const row = (url: string) => ({ project_id: "p1", url });
    for (const host of ["forgejo.example.com", "forgejo-host", "gitlab.acme.dev", "bitbucket.org"]) {
      const remote = () => ({ host, path: "alice/private-repo" });
      expect(ownGithubRowOffGithub(row("https://github.com/Alice/Private-Repo/pull/123"), remote)).toBe(true);
      expect(ownGithubRowOffGithub(row("https://github.com/northwind/billing-svc/pull/412"), remote)).toBe(false);
    }
    expect(ownGithubRowOffGithub(row("https://github.com/platform/api/pull/7"), () => ({ host: "gitlab.acme.dev", path: "acme/platform/api" }))).toBe(false);
    expect(ownGithubRowOffGithub(row("https://github.com/alice/private-repo/pull/123"), () => ({ host: "github.com", path: "alice/private-repo" }))).toBe(false);
    expect(ownGithubRowOffGithub(row("https://github.com/alice/private-repo/pull/123"), () => null)).toBe(false);
    expect(ownGithubRowOffGithub(row("https://github.com/alice/private-repo/pull/123"), undefined)).toBe(false);
  });

  test("a bare #123, an issue URL or a repo alone is refused with how to write a full ref", () => {
    for (const text of ["#123", "123", "billing-svc#412", "https://github.com/northwind/billing-svc/issues/9", "northwind/billing-svc"]) {
      const parsed = parseInboxThreadPullRef(text);
      expect(parsed).toEqual({ error: inboxThreadPullRefError(text) });
    }
    expect(inboxThreadPullRefError("#123")).toBe("'#123' is not a full PR ref. Write owner/repo#123, group/project!45 or the PR's URL; nothing was changed.");
  });

  test("a list reads each PR once, and one bad ref refuses the whole list, naming its place", () => {
    const ok = parseInboxThreadPullRefs(["o/r#1", "https://github.com/o/r/pull/1", "o/r#2"], "add");
    expect("refs" in ok && ok.refs.map((ref) => ref.key)).toEqual(["github.com/o/r#1", "github.com/o/r#2"]);
    expect(parseInboxThreadPullRefs(["o/r#1", "#2"], "add")).toEqual({ error: inboxThreadPullRefError("#2"), field: "add[1]" });
    expect(parseInboxThreadPullRefs("o/r#1", "pulls")).toMatchObject({ field: "pulls" });
  });

  test("a Bitbucket Cloud PR reads by its URL only; its key, label and link stay Bitbucket's", () => {
    const bb = parseInboxThreadPullRef("https://bitbucket.org/Acme-Team/billing-svc/pull-requests/3/diff");
    expect("key" in bb && bb.key).toBe("bitbucket.org/acme-team/billing-svc#3:pull");
    expect("url" in bb && bb.url).toBe("https://bitbucket.org/Acme-Team/billing-svc/pull-requests/3");
    const stored = pull("https://bitbucket.org/Acme-Team/billing-svc/pull-requests/3", "open");
    expect(inboxThreadPullWire(stored)).toMatchObject({ platform: "bitbucket", host: "bitbucket.org", repo: "Acme-Team/billing-svc", number: 3, label: "#3", ref: "https://bitbucket.org/Acme-Team/billing-svc/pull-requests/3" });
    // A stored key whose URL no longer reads still names Bitbucket, never GitHub.
    expect(inboxThreadPullWire({ ...stored, url: "https://bitbucket.org/moved" }).platform).toBe("bitbucket");
    // Bitbucket has no short form: `ws/repo#3` is GitHub's.
    const short = parseInboxThreadPullRef("acme-team/billing-svc#3");
    expect("key" in short && short.key).toBe("github.com/acme-team/billing-svc#3");
    for (const text of ["https://bitbucket.org/acme-team/billing-svc/issues/3", "https://bitbucket.org.evil.example/a/b/pull-requests/3", "https://bitbucket.example.com/a/b/pull-requests/3"]) {
      expect(parseInboxThreadPullRef(text)).toEqual({ error: inboxThreadPullRefError(text) });
    }
  });

  test("a stored PR is written back as an agent writes it", () => {
    expect(inboxThreadPullText({ pull: "github.com/northwind/billing-svc#412", url: "https://github.com/northwind/billing-svc/pull/412" })).toBe("northwind/billing-svc#412");
    expect(inboxThreadPullText({ pull: "gitlab.com/acme/platform/api#61:pull", url: "https://gitlab.com/acme/platform/api/-/merge_requests/61" })).toBe("acme/platform/api!61");
  });
});

let n = 0;
function pull(ref: string, state: InboxThreadPullState, base: string | null = "main", head: string | null = null): InboxThreadPull {
  const parsed = parseInboxThreadPullRef(ref);
  if (!("key" in parsed)) throw new Error(ref);
  n += 1;
  return {
    id: `msg_t:${parsed.key}`,
    project_id: "prj_a",
    thread_id: "msg_t",
    pull: parsed.key,
    url: parsed.url,
    added_by: { kind: "person" },
    added_at: new Date(Date.UTC(2026, 10, 8, 10, n)).toISOString(),
    state,
    title: null,
    base,
    head: head ?? `branch-${n}`,
    read_at: null,
  };
}

describe("stacks, related and the headline", () => {
  test("a chain in one repository is one stack, base first, whatever order it was added in; the rest are related in added order", () => {
    const top = pull("o/r#3", "draft", "worker", "writers");
    const other = pull("o/web#9", "open");
    const base = pull("o/r#1", "merged", "main", "schema");
    const middle = pull("o/r#2", "open", "schema", "worker");
    const lone = pull("o/r#5", "open", "main", "lone");
    const groups = inboxThreadPullGroups([top, other, base, middle, lone]);
    expect(groups).toEqual([
      { kind: "stack", pulls: [base.pull, middle.pull, top.pull] },
      { kind: "related", pulls: [other.pull, lone.pull] },
    ]);
  });

  test("Bitbucket PRs stack like any other, apart from a GitHub repository of the same name", () => {
    const base = pull("https://bitbucket.org/ws/app/pull-requests/1", "open", "main", "feat-a");
    const top = pull("https://bitbucket.org/ws/app/pull-requests/2", "open", "feat-a", "feat-b");
    const github = pull("ws/app#3", "open", "feat-a", "feat-c");
    expect(inboxThreadPullGroups([top, github, base])).toEqual([
      { kind: "stack", pulls: [base.pull, top.pull] },
      { kind: "related", pulls: [github.pull] },
    ]);
  });

  test("with no base or head known, every PR is related", () => {
    const a = pull("o/r#1", "unknown", null);
    const b = pull("o/r#2", "unknown", null);
    expect(inboxThreadPullGroups([a, b])).toEqual([{ kind: "related", pulls: [a.pull, b.pull] }]);
  });

  test("the mark shows the first PR still open or a draft, stacks first; with all done, the last", () => {
    const merged = pull("o/r#1", "merged", "main", "a");
    const open = pull("o/r#2", "open", "a", "b");
    const related = pull("o/x#4", "open");
    expect(inboxThreadPullsSummary([related, merged, open])).toEqual({ count: 3, headline: { key: open.pull, state: "open" } });
    const closed = pull("o/r#7", "closed");
    const done = pull("o/r#8", "merged");
    expect(inboxThreadPullHeadline([closed, done], inboxThreadPullGroups([closed, done]))?.pull).toBe(done.pull);
    expect(inboxThreadPullsSummary([])).toBeUndefined();
  });

  test("with the live reads, the summary carries every PR's start, end, checks and review (Grid reads nothing of its own)", () => {
    const merged = { ...pull("o/r#1", "merged", "main", "a"), read_at: "2026-11-24T03:40:00.000Z" };
    const open = pull("o/r#2", "open", "a", "b");
    const summary = inboxThreadPullsSummary([merged, open], (key) => (key === open.pull ? { checks: "running", review: "approved" } : undefined))!;
    expect(summary.items).toEqual([
      { key: merged.pull, state: "merged", added_at: merged.added_at, read_at: "2026-11-24T03:40:00.000Z", checks: null, review: null },
      { key: open.pull, state: "open", added_at: open.added_at, read_at: open.read_at, checks: "running", review: "approved" },
    ]);
  });
});
