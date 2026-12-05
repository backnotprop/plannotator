/**
 * Profile hover cards (core `forge-profile-card.ts`): the one read behind a person's or an organisation's link,
 * run by `createRefCards` (ref-cards.ts) with everything an issue card has: this computer's own gh / glab and its
 * login, github.com, gitlab.com and the hosts the CLI is signed in to only (`--hostname` always named), the same
 * cache, CLI slots, rate-limit pause and inlined avatars, and nothing until a person rests on the link.
 *
 * - GitHub: `repositoryOwner(login)` answers a user or an organisation in one read-only GraphQL query (null: no such
 *   account, so the link stays plain).
 * - GitLab: `user(username)` and `group(fullPath)` in one query (GitLab users and groups share the namespace); a
 *   user wins, then a group; neither: no card.
 */

import { PROFILE_BIO_MAX, type ForgeProfileCardData, type ForgeProfileRef } from "@plannotator/core/forge-profile-card";

export const GITHUB_PROFILE_QUERY = `query($login: String!) {
  repositoryOwner(login: $login) {
    __typename login url avatarUrl(size: 96)
    ... on User { name bio company location followers { totalCount } }
    ... on Organization { name description location }
  }
}`;

export const GITLAB_PROFILE_QUERY = `query($username: String!, $path: ID!) {
  user(username: $username) { username name avatarUrl webUrl bio location organization }
  group(fullPath: $path) { fullPath name description avatarUrl webUrl }
}`;

for (const q of [GITHUB_PROFILE_QUERY, GITLAB_PROFILE_QUERY]) {
  if (!/^query\b/.test(q)) throw new Error("profile cards: every query must be a query");
}

/** The CLI and its arguments for a profile's read. */
export function profileQueryArgs(ref: ForgeProfileRef): { cli: "gh" | "glab"; args: string[] } {
  // Always named, as for an issue card: never GH_HOST, GITLAB_HOST or the working folder's remote.
  const hostArgs = ["--hostname", ref.host];
  if (ref.platform === "github") {
    return { cli: "gh", args: ["api", "graphql", ...hostArgs, "-f", `query=${GITHUB_PROFILE_QUERY}`, "-f", `login=${ref.owner}`] };
  }
  return { cli: "glab", args: ["api", ...hostArgs, "graphql", "-f", `query=${GITLAB_PROFILE_QUERY}`, "-f", `username=${ref.owner}`, "-f", `path=${ref.owner}`] };
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" ? (v as Json) : {});
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

function bioOf(text: string): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > PROFILE_BIO_MAX ? `${one.slice(0, PROFILE_BIO_MAX).replace(/\s+\S*$/, "")}…` : one;
}

/** Only an https page on the forge the link named: anything else is not a profile page. */
function pageOn(host: string, value: unknown): string | null {
  const url = str(value);
  return url.startsWith(`https://${host}/`) ? url : null;
}

/**
 * Avatars only from the forge's own hosts. No third party (Gravatar included): fetching one when a person is
 * hovered would tell it who was looked at. Without one the card shows the initial.
 */
const githubAvatar = (url: string) => (/^https:\/\/avatars\.githubusercontent\.com\//.test(url) ? url : null);
const gitlabAvatar = (host: string, url: string) => {
  if (url.startsWith("/") && !url.startsWith("//")) return `https://${host}${url}`;
  return url.startsWith(`https://${host}/`) ? url : null;
};

function parsed(stdout: string): Json | null {
  try {
    return obj(JSON.parse(stdout));
  } catch {
    return null;
  }
}

/**
 * A GitHub answer as card data (its avatar still a remote URL for the reader to inline); `not_found` when no account
 * has that login; null when the answer is not one.
 */
export function parseGithubProfileAnswer(stdout: string, host = "github.com"): ForgeProfileCardData | "not_found" | null {
  const root = parsed(stdout);
  if (!root || !("data" in root)) return null;
  const data = obj(root.data);
  if (data.repositoryOwner === null) return "not_found";
  const owner = obj(data.repositoryOwner);
  const type = owner.__typename;
  const login = str(owner.login);
  const url = pageOn(host, owner.url);
  if ((type !== "User" && type !== "Organization") || !login || !url) return null;
  const name = str(owner.name);
  const followers = obj(owner.followers).totalCount;
  return {
    platform: "profile",
    forge: "github",
    kind: type === "User" ? "user" : "org",
    login,
    name,
    title: name || login,
    url,
    avatarUrl: githubAvatar(str(owner.avatarUrl)),
    bio: bioOf(str(type === "User" ? owner.bio : owner.description)),
    company: type === "User" ? str(owner.company) : "",
    location: str(owner.location),
    followers: type === "User" && typeof followers === "number" ? followers : null,
  };
}

/** A GitLab answer as card data: the user when there is one, else the group; `not_found` for neither. */
export function parseGitlabProfileAnswer(stdout: string, host: string): ForgeProfileCardData | "not_found" | null {
  const root = parsed(stdout);
  if (!root || !("data" in root)) return null;
  const data = obj(root.data);
  if (data.user === undefined && data.group === undefined) return null;
  if (data.user) {
    const user = obj(data.user);
    const login = str(user.username);
    const url = pageOn(host, user.webUrl);
    if (!login || !url) return null;
    const name = str(user.name);
    return {
      platform: "profile",
      forge: "gitlab",
      kind: "user",
      login,
      name,
      title: name || login,
      url,
      avatarUrl: gitlabAvatar(host, str(user.avatarUrl)),
      bio: bioOf(str(user.bio)),
      company: str(user.organization),
      location: str(user.location),
      followers: null,
    };
  }
  if (data.group) {
    const group = obj(data.group);
    const login = str(group.fullPath);
    const url = pageOn(host, group.webUrl);
    if (!login || !url) return null;
    const name = str(group.name);
    return {
      platform: "profile",
      forge: "gitlab",
      kind: "org",
      login,
      name,
      title: name || login,
      url,
      avatarUrl: gitlabAvatar(host, str(group.avatarUrl)),
      bio: bioOf(str(group.description)),
      company: "",
      location: "",
      followers: null,
    };
  }
  return "not_found";
}
