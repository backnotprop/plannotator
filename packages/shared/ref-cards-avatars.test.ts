/**
 * Issue, pull request and merge request cards fetch a person's avatar only from the service the link names (the owner,
 * 2026-12-01: "Don't fetch it: show the person's initial in a circle"). What regresses: a GitLab or Bitbucket person
 * whose photo lives at Gravatar making the server ask Gravatar when someone rests on the link, or an avatar fetch that
 * follows a redirect to another host. No network: the CLI and the reader are stand-ins, the avatar fetcher a recorder,
 * and the redirect case runs against two loopback servers.
 */
import { afterEach, describe, expect, test } from "bun:test";
import type { ForgeRefCardData } from "@plannotator/core/forge-ref-card";
import { createRefCards, fetchAvatarDataUri, type RefRunner } from "./ref-cards";

const GRAVATAR = "https://secure.gravatar.com/avatar/5e1f0c9a7b2d4e6f8a0b1c2d3e4f5a6b?s=80&d=identicon";
const INLINED = "data:image/png;base64,AA==";

/** A CLI that answers every query with `answer` (github.com and gitlab.com need no sign-in check). */
const cli = (answer: unknown): RefRunner => async (_cli, args) =>
  args.includes("graphql") ? { stdout: JSON.stringify(answer), stderr: "", exitCode: 0 } : { stdout: "", stderr: "", exitCode: 1 };

function recorder() {
  const asked: string[] = [];
  return { asked, avatar: async (url: string) => (asked.push(url), INLINED) };
}

function gitlabIssue(author: string | null, assignee: string | null) {
  return {
    data: {
      project: {
        fullPath: "quill/ledger",
        issue: {
          iid: "41",
          title: "Mirror the release tags",
          webUrl: "https://gitlab.com/quill/ledger/-/issues/41",
          state: "opened",
          createdAt: "2026-11-30T00:00:00Z",
          updatedAt: "2026-12-01T00:00:00Z",
          closedAt: null,
          description: "",
          author: { username: "bob_tully", avatarUrl: author },
          labels: { nodes: [] },
          assignees: { nodes: assignee ? [{ username: "quill_jo", avatarUrl: assignee }] : [] },
          userNotesCount: 1,
          notes: { nodes: [{ system: false, body: "On it.", createdAt: "2026-12-01T00:00:00Z", author: { username: "quill_jo", avatarUrl: GRAVATAR } }] },
        },
      },
    },
  };
}

describe("card avatars come only from the service the link names", () => {
  test("a GitLab issue whose people have photos at Gravatar: nothing is fetched, every avatar is empty (the initial shows)", async () => {
    const { asked, avatar } = recorder();
    const cards = createRefCards({ run: cli(gitlabIssue(GRAVATAR, GRAVATAR)), avatar });
    const card = await cards.get("https://gitlab.com/quill/ledger/-/issues/41");
    if (!card?.ok) throw new Error("expected a card");
    expect(card.data.author).toEqual({ login: "bob_tully", avatarUrl: null });
    expect(card.data.assignees[0]?.avatarUrl).toBeNull();
    expect(card.data.lastComment?.author?.avatarUrl).toBeNull();
    expect(asked).toEqual([]);
  });

  test("an avatar on the GitLab host itself still loads (a relative path is read on that host)", async () => {
    const { asked, avatar } = recorder();
    const cards = createRefCards({ run: cli(gitlabIssue("/uploads/-/system/user/avatar/3/a.png", "https://gitlab.com/uploads/-/system/user/avatar/4/b.png")), avatar });
    const card = await cards.get("https://gitlab.com/quill/ledger/-/issues/41");
    if (!card?.ok) throw new Error("expected a card");
    expect(card.data.author?.avatarUrl).toBe(INLINED);
    expect(card.data.assignees[0]?.avatarUrl).toBe(INLINED);
    expect(asked.sort()).toEqual(["https://gitlab.com/uploads/-/system/user/avatar/3/a.png", "https://gitlab.com/uploads/-/system/user/avatar/4/b.png"]);
  });

  test("GitHub is unchanged: its own avatar host loads, anything else does not", async () => {
    const { asked, avatar } = recorder();
    const answer = {
      data: {
        repository: {
          nameWithOwner: "harbor-labs/harbor",
          issueOrPullRequest: {
            __typename: "Issue",
            number: 12,
            title: "Docs for the deploy",
            url: "https://github.com/harbor-labs/harbor/issues/12",
            state: "OPEN",
            stateReason: null,
            createdAt: "2026-11-30T00:00:00Z",
            updatedAt: "2026-12-01T00:00:00Z",
            closedAt: null,
            body: "",
            author: { login: "charlie-dunn", avatarUrl: "https://avatars.githubusercontent.com/u/7?s=48" },
            labels: { nodes: [] },
            assignees: { nodes: [{ login: "harbor-pete", avatarUrl: GRAVATAR }] },
            comments: { totalCount: 0, nodes: [] },
          },
        },
      },
    };
    const cards = createRefCards({ run: cli(answer), avatar });
    const card = await cards.get("https://github.com/harbor-labs/harbor/issues/12");
    if (!card?.ok) throw new Error("expected a card");
    expect(card.data.author?.avatarUrl).toBe(INLINED);
    expect(card.data.assignees[0]?.avatarUrl).toBeNull();
    expect(asked).toEqual(["https://avatars.githubusercontent.com/u/7?s=48"]);
  });

  test("a Bitbucket pull request: Atlassian's own avatar host loads, a Gravatar photo is not fetched", async () => {
    const { asked, avatar } = recorder();
    const own = "https://avatar-management--avatars.us-west-2.prod.public.atl-paas.net/0/a/128";
    const card = (author: string, assignee: string): ForgeRefCardData => ({
      platform: "bitbucket", kind: "pull", repo: "acme/billing", number: 3, url: "https://bitbucket.org/acme/billing/pull-requests/3",
      title: "Ship it", state: "open", author: { login: "Ada", avatarUrl: author }, createdAt: "2026-10-01T00:00:00Z", updatedAt: "2026-10-02T00:00:00Z",
      closedAt: null, labels: [], assignees: [{ login: "Lin", avatarUrl: assignee }], comments: 0, body: "", bodyCut: false, lastComment: null, linked: [],
      pull: { base: "main", head: "feat", additions: 1, deletions: 0, files: 1, review: null, checks: null },
    });
    const cards = createRefCards({ run: cli({}), avatar, bitbucket: async () => card(own, GRAVATAR) });
    const result = await cards.get("https://bitbucket.org/acme/billing/pull-requests/3");
    if (!result?.ok) throw new Error("expected a card");
    expect(result.data.author?.avatarUrl).toBe(INLINED);
    expect(result.data.assignees[0]?.avatarUrl).toBeNull();
    expect(asked).toEqual([own]);
  });
});

describe("the avatar fetch", () => {
  const servers: ReturnType<typeof Bun.serve>[] = [];
  afterEach(() => {
    for (const s of servers.splice(0)) s.stop(true);
  });

  test("a redirect to another host is refused: no avatar, and the other host is never asked", async () => {
    let otherHits = 0;
    const other = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => (otherHits++, new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/png" } })) });
    const first = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (req) =>
        new URL(req.url).pathname === "/direct.png"
          ? new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/png" } })
          : new Response(null, { status: 302, headers: { location: `http://127.0.0.1:${other.port}/a.png` } }),
    });
    servers.push(other, first);
    // The same server's own picture loads, so the refusal below is the redirect's.
    expect(await fetchAvatarDataUri(`http://127.0.0.1:${first.port}/direct.png`)).toBe("data:image/png;base64,AQID");
    expect(await fetchAvatarDataUri(`http://127.0.0.1:${first.port}/moved.png`)).toBeNull();
    expect(otherHits).toBe(0);
  });
});
