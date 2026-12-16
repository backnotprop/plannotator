/**
 * Post decisions on a merge request named short (`plannotator inbox export-decisions --pr group/project!45`). The
 * short form names no host; the thread's row is on its project's GitLab, or the person's when the project has no
 * remote (#4270). The failure this guards: the short ref read as gitlab.com, so the post answered "not on this thread"
 * for the thread's own MR. Nothing reaches a forge: each call stops at "no questions" once the MR is found.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ForgeProjectRemote } from "@plannotator/core/forge-ref-card";
import { parseInboxThreadPullRef, type InboxAuthor, type InboxThreadPullRef } from "@plannotator/core/inbox-types";
import { InboxStore } from "@plannotator/shared/inbox/store";
import type { PRRuntime } from "@plannotator/shared/pr-provider";
import { postThreadDecisions } from "./inbox-decision-post";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const AGENT: InboxAuthor = { kind: "agent", host: "claude-code", session: "ses_a", name: "Claude Code" };
const runtime = { runCommand: async () => Promise.reject(new Error("no forge in this test")) } as unknown as PRRuntime;

function world(...pulls: string[]) {
  return worldIn(undefined, ...pulls).post;
}

function worldIn(remote: ForgeProjectRemote | undefined, ...pulls: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-decision-post-short-"));
  roots.push(dir);
  const store = InboxStore.open(dir);
  const project = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  const thread = store.sendMessage({ project_id: project.id, author: AGENT, body: "Opened the MR.", subject: "Retries" }).message.id;
  store.changeThreadPulls({ thread_id: thread, add: pulls.map((pull) => parseInboxThreadPullRef(pull) as InboxThreadPullRef), by: { kind: "person" } });
  const ran: string[] = [];
  const recording = { runCommand: async (...args: unknown[]) => (ran.push(JSON.stringify(args)), Promise.reject(new Error("no forge in this test"))) } as unknown as PRRuntime;
  const signedIn = async (cli: string) => (ran.push(cli), new Set<string>());
  const projectRemoteOf = remote ? (id: string) => (id === project.id ? remote : null) : undefined;
  const post = (pull: string) =>
    postThreadDecisions(store, thread, { pull }, { runtime: recording, version: "0.0.0", signedIn, projectRemoteOf }).then((result) => (result.body as { code?: string }).code);
  return { post, ran };
}

test("a github.com row an older Inbox stored for the project's own path on another forge is never posted to; another repository's row is (#4700)", async () => {
  for (const host of ["forgejo.example.com", "gitlab.acme.dev", "bitbucket.org"]) {
    const w = worldIn({ host, path: "alice/private-repo" }, "alice/private-repo#123", "https://github.com/northwind/billing-svc/pull/412");
    expect(await w.post("alice/private-repo#123")).toBe("forge_unsupported");
    expect(await w.post("https://github.com/alice/private-repo/pull/123")).toBe("forge_unsupported");
    expect(w.ran).toEqual([]);
    // Past the check: it stops at "no questions" only because this thread has none.
    expect(await w.post("northwind/billing-svc#412")).toBe("no_decisions");
  }
  const github = worldIn({ host: "github.com", path: "alice/private-repo" }, "alice/private-repo#123");
  expect(await github.post("alice/private-repo#123")).toBe("no_decisions");
});

test("a short group/project!45 finds the thread's MR on its self-managed GitLab", async () => {
  const post = world("https://gitlab.example.com/group/project/-/merge_requests/45");
  expect(await post("group/project!45")).toBe("no_decisions");
  expect(await post("group/project!46")).toBe("pull_not_on_thread");
  expect(await post("other/project!45")).toBe("pull_not_on_thread");
});

test("a Bitbucket PR with the same path and number is not a GitLab MR, and two GitLab MRs that match make the short ref no answer", async () => {
  expect(await world("https://bitbucket.org/group/project/pull-requests/45")("group/project!45")).toBe("pull_not_on_thread");
  const two = world("https://gitlab.example.com/group/project/-/merge_requests/45", "https://gitlab.acme.dev/group/project/-/merge_requests/45");
  expect(await two("group/project!45")).toBe("pull_not_on_thread");
  expect(await two("https://gitlab.acme.dev/group/project/-/merge_requests/45")).toBe("no_decisions");
});
