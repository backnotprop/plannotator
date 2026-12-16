/**
 * Hover cards for links to a person or an organisation: `https://github.com/<login>` and `https://<gitlab host>/<name>`
 * (a user or a group), the same card frame as an issue or PR link (ui `utils/profileLinkCards.ts`, through the ref card
 * providers seam). Browser-safe: the UI reads hrefs with it and the server checks the same shape before it runs
 * anything (packages/shared/profile-cards.ts). Only the forge's API tells a user from an organisation or a group; a
 * link that names neither (a site page the list below misses, a name nobody has) answers `not_found` and the link
 * stays plain.
 *
 * X profile links (`https://x.com/<handle>`) get a card too (`parseXProfileUrl`), drawn from the link alone with no
 * lookup (ui `utils/xProfileCards.ts`).
 */

import { classifyForgeHost } from "./forge-refs";
import { webForgeHost, type ForgeRef, type ForgeRefCardData } from "./forge-ref-card";

/**
 * A profile link, shaped like a `ForgeRef` so the hover card's controller, client cache and transport carry it
 * unchanged: `owner` is the login (a GitLab group's path), `repo` empty, `number` 0, `kind` "profile".
 */
export interface ForgeProfileRef {
  platform: "github" | "gitlab";
  host: string;
  owner: string;
  repo: "";
  number: 0;
  kind: "profile";
}

/** What a profile card shows. Text fields are untrusted (written by the account's owner). */
export interface ForgeProfileCardData {
  platform: "profile";
  forge: "github" | "gitlab";
  /** "user", or "org" (a GitHub organisation, a GitLab group). */
  kind: "user" | "org";
  login: string;
  /** The display name, or "" when the account has none. */
  name: string;
  /** The card's accessible title: the name, else the login. */
  title: string;
  /** The profile page on its forge (https). */
  url: string;
  /** A `data:` image (the server inlines it) or null: the card draws the initial. */
  avatarUrl: string | null;
  /** The bio (an organisation's or group's description), cut at `PROFILE_BIO_MAX` characters. */
  bio: string;
  company: string;
  location: string;
  /** Null when the forge does not say (an organisation, GitLab). */
  followers: number | null;
}

export const PROFILE_BIO_MAX = 280;

/** A GitHub login: 1–39 letters, digits or single hyphens, never at either end. */
export const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
/** A GitLab username or top-level group path: letters, digits, `_`, `-`, `.`, starting with a letter, digit or `_`. */
export const GITLAB_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,254}$/;

/** GitHub's own pages at one path segment: never a profile, so never asked about. */
const GITHUB_SITE_PAGES = new Set(
  (
    "about account apps blog codespaces collections contact copilot customer-stories dashboard discussions enterprise " +
    "enterprises events explore features gist github-copilot home issues join login logout marketplace mobile new " +
    "nonprofit notifications organizations orgs partners premium-support pricing pulls readme resources search security " +
    "settings signup site sitemap solutions sponsors stars team topics trending users watching"
  ).split(" "),
);

/** GitLab's own top-level routes (and words it reserves for them). */
const GITLAB_SITE_PAGES = new Set(
  (
    "- abuse_reports admin api assets dashboard explore groups help import invites jwt login oauth profile projects " +
    "public search snippets uploads users v2 sitemap unsubscribes"
  ).split(" "),
);

function url0(href: string): URL | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  return url.protocol === "https:" && !url.username && !url.password ? url : null;
}

/**
 * Read a profile link back into a ref, or null: `https://<host>/<name>` with exactly one path segment (a trailing
 * slash, a `?query` or a `#fragment` is ignored) on a GitHub host (github.com, `github.*`) or a GitLab host (gitlab.com,
 * a host with a `gitlab` label, one the window learned). The name must be one the forge allows and not one of its
 * site pages. Whether this computer reads that host is the server's to say (`forgeHostTrusted`).
 */
export function parseForgeProfileUrl(href: string): ForgeProfileRef | null {
  const url = url0(href);
  if (!url) return null;
  const name = webForgeHost(url.hostname);
  if (!name) return null;
  if (url.port && (name === "github.com" || name === "gitlab.com")) return null;
  const host = url.port ? `${name}:${url.port}` : name;
  const platform = classifyForgeHost(host);
  if (platform !== "github" && platform !== "gitlab") return null;
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length !== 1) return null;
  const login = parts[0]!;
  if (!forgeLoginOk(platform, login)) return null;
  return { platform, host, owner: login, repo: "", number: 0, kind: "profile" };
}

/** A name the forge allows for an account (a user, an organisation, a group) and not one of its own pages. */
export function forgeLoginOk(platform: "github" | "gitlab", name: string): boolean {
  if (platform === "github") return GITHUB_LOGIN.test(name) && !GITHUB_SITE_PAGES.has(name.toLowerCase());
  return GITLAB_NAME.test(name) && !/\.$|\.(git|atom)$/i.test(name) && !GITLAB_SITE_PAGES.has(name.toLowerCase());
}

/** An X handle: 1–15 letters, digits or underscores. */
export const X_HANDLE = /^[A-Za-z0-9_]{1,15}$/;

/**
 * An X profile, as its link names it (shaped like a `ForgeRef`, as a forge profile is). Its card is drawn from the
 * link alone: nothing is fetched (the owner, 2026-12-01: "A small card with the handle, X's mark and an Open button,
 * no lookup").
 */
export interface XProfileRef {
  platform: "x";
  host: "x.com";
  owner: string;
  repo: "";
  number: 0;
  kind: "profile";
}

const X_HOSTS = new Set(["x.com", "www.x.com", "mobile.x.com", "twitter.com", "www.twitter.com", "mobile.twitter.com"]);

/** X's own pages at one path segment: never a profile. */
const X_SITE_PAGES = new Set(
  "home explore search i notifications messages settings compose intent hashtag login logout signup tos privacy share jobs about download".split(" "),
);

/**
 * Read an X profile link, or null: `https://(www.|mobile.)(x|twitter).com/<handle>` with exactly one path segment (a
 * trailing slash, a `?query` or a `#fragment` is ignored). `/<handle>/status/<id>` is a post, not a profile, and X's
 * own pages (`/home`, `/search`, `/i/…`) are not one either.
 */
export function parseXProfileUrl(href: string): XProfileRef | null {
  const url = url0(href);
  if (!url || url.port || !X_HOSTS.has(url.hostname.toLowerCase())) return null;
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length !== 1) return null;
  const handle = parts[0]!;
  if (!X_HANDLE.test(handle) || X_SITE_PAGES.has(handle.toLowerCase())) return null;
  return { platform: "x", host: "x.com", owner: handle, repo: "", number: 0, kind: "profile" };
}

/** What an X profile's card shows: the handle and its page, from the link alone. */
export interface XProfileCardData {
  platform: "x";
  handle: string;
  /** `https://x.com/<handle>`. */
  url: string;
  /** The card's accessible title: `@handle`. */
  title: string;
}

/** The ref as the hover card's seam carries it (a `ForgeRef` whose `kind` is "profile" at runtime). */
export function profileAsForgeRef(ref: ForgeProfileRef): ForgeRef {
  return ref as unknown as ForgeRef;
}

/** The ref is a forge profile (whatever its static type). */
export function isProfileRef(ref: { kind: string }): ref is ForgeProfileRef {
  return ref.kind === "profile";
}

/** A profile card's data as the card result carries it (the seam's `ForgeRefCardData`). */
export function profileAsCardData(data: ForgeProfileCardData): ForgeRefCardData {
  return data as unknown as ForgeRefCardData;
}
