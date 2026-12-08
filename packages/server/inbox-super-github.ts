/**
 * Super Threads GitHub Notifications poller (Step 1: local-first, zero app setup).
 *
 * Uses `gh auth token` (or `GITHUB_TOKEN` / saved token) and polls `GET /notifications`
 * with `If-Modified-Since` so HTTP 304 responses spend 0 rate-limit points.
 * All network and token calls are injectable so tests never run `gh` or hit GitHub.
 */
import { spawnSync } from "node:child_process";
import type { InboxSuperGitHubTrigger, InboxSuperIncomingEvent } from "@plannotator/core/inbox-super-types";
import { childEnv } from "@plannotator/shared/child-env";

export interface GitHubNotificationApiItem {
  id: string;
  unread: boolean;
  reason: string;
  updated_at: string;
  subject: {
    title: string;
    url: string | null;
    latest_comment_url?: string | null;
    type: string;
  };
  repository: {
    full_name: string;
    html_url?: string;
  };
}

export interface GitHubTokenResult {
  token: string;
  via: "keychain" | "env" | "gh";
}

export type GitHubTokenResolver = () => Promise<GitHubTokenResult | null>;
export type GitHubFetch = (url: string, init: RequestInit) => Promise<Response>;

export interface GitHubPollResult {
  notModified: boolean;
  events: InboxSuperIncomingEvent[];
  lastModified?: string;
  pollIntervalSeconds: number;
  error?: string;
}

const MIN_POLL_SECONDS = 60;
const MAX_POLL_SECONDS = 300;
const FETCH_TIMEOUT_MS = 15_000;

const REASON_LABELS: Record<string, string> = {
  mention: "Mentioned you",
  team_mention: "Mentioned your team",
  review_requested: "Review requested",
  assign: "Assigned to you",
  author: "Activity on your thread",
  comment: "New comment",
  ci_activity: "CI activity",
  state_change: "State changed",
  subscribed: "Subscribed activity",
  security_alert: "Security alert",
};

/** Default local GitHub token resolution: env `GITHUB_TOKEN` -> `gh auth token`. */
export function defaultGitHubTokenResolver(options: {
  readVaultToken?: () => Promise<string | null>;
  env?: NodeJS.ProcessEnv;
} = {}): GitHubTokenResolver {
  return async () => {
    if (options.readVaultToken) {
      const saved = await options.readVaultToken().catch(() => null);
      if (saved && saved.trim()) return { token: saved.trim(), via: "keychain" };
    }
    const env = options.env ?? process.env;
    const fromEnv = env.GITHUB_TOKEN || env.GH_TOKEN;
    if (fromEnv && fromEnv.trim()) return { token: fromEnv.trim(), via: "env" };
    try {
      const res = spawnSync("gh", ["auth", "token"], {
        env: childEnv(env),
        encoding: "utf8",
        timeout: 4_000,
      });
      if (res.status === 0 && typeof res.stdout === "string" && res.stdout.trim()) {
        return { token: res.stdout.trim(), via: "gh" };
      }
    } catch {
      // `gh` not installed or unavailable.
    }
    return null;
  };
}

/** Convert a GitHub REST subject URL into a human web URL and stable `external_key`. */
export function githubSubjectTarget(item: GitHubNotificationApiItem): { externalKey: string; webUrl: string } {
  const repo = item.repository.full_name;
  const repoUrl = item.repository.html_url || `https://github.com/${repo}`;
  const raw = item.subject.url ?? "";
  const prMatch = raw.match(/\/repos\/([^/]+\/[^/]+)\/pulls\/(\d+)$/);
  if (prMatch) {
    return {
      externalKey: `gh:${prMatch[1]!.toLowerCase()}#${prMatch[2]!}`,
      webUrl: `https://github.com/${prMatch[1]!}/pull/${prMatch[2]!}`,
    };
  }
  const issueMatch = raw.match(/\/repos\/([^/]+\/[^/]+)\/issues\/(\d+)$/);
  if (issueMatch) {
    return {
      externalKey: `gh:${issueMatch[1]!.toLowerCase()}#${issueMatch[2]!}`,
      webUrl: `https://github.com/${issueMatch[1]!}/issues/${issueMatch[2]!}`,
    };
  }
  const commitMatch = raw.match(/\/repos\/([^/]+\/[^/]+)\/commits\/([0-9a-f]+)$/i);
  if (commitMatch) {
    return {
      externalKey: `gh:${commitMatch[1]!.toLowerCase()}@${commitMatch[2]!.slice(0, 12)}`,
      webUrl: `https://github.com/${commitMatch[1]!}/commit/${commitMatch[2]!}`,
    };
  }
  return {
    externalKey: `gh:${repo.toLowerCase()}:n:${item.id}`,
    webUrl: `${repoUrl}/notifications`,
  };
}

/** Normalize one GitHub notification into a clean `InboxSuperIncomingEvent`. */
export function normalizeGitHubNotification(item: GitHubNotificationApiItem): InboxSuperIncomingEvent {
  const { externalKey, webUrl } = githubSubjectTarget(item);
  const repo = item.repository.full_name;
  const why = REASON_LABELS[item.reason] ?? item.reason.replace(/_/g, " ");
  const kind = item.subject.type ? item.subject.type.replace(/([a-z])([A-Z])/g, "$1 $2") : "Notification";
  const bodyLines = [
    `**${why}** in \`${repo}\` (${kind})`,
    "",
    `[${item.subject.title}](${webUrl})`,
  ];
  return {
    source: "github",
    external_key: externalKey,
    version: item.updated_at,
    title: `${repo}: ${item.subject.title}`,
    body: bodyLines.join("\n"),
    url: webUrl,
    occurred_at: item.updated_at,
    repo,
    reason: item.reason,
  };
}

export function clampPollSeconds(requested?: number, headerValue?: string | null): number {
  const fromHeader = headerValue ? Number.parseInt(headerValue, 10) : NaN;
  const base = Number.isFinite(requested) && (requested as number) > 0 ? Math.floor(requested as number) : MIN_POLL_SECONDS;
  const floor = Number.isFinite(fromHeader) && fromHeader > 0 ? Math.max(MIN_POLL_SECONDS, fromHeader) : MIN_POLL_SECONDS;
  return Math.min(MAX_POLL_SECONDS, Math.max(base, floor));
}

export async function pollGitHubNotifications(params: {
  trigger: InboxSuperGitHubTrigger;
  token: string;
  lastModified?: string;
  fetchImpl?: GitHubFetch;
  apiBase?: string;
}): Promise<GitHubPollResult> {
  const fetchImpl = params.fetchImpl ?? globalThis.fetch;
  const apiBase = (params.apiBase ?? "https://api.github.com").replace(/\/+$/, "");
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${params.token}`,
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "plannotator-inbox",
  };
  if (params.lastModified) headers["If-Modified-Since"] = params.lastModified;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetchImpl(`${apiBase}/notifications?all=false&participating=false&per_page=50`, {
      method: "GET",
      headers,
      signal: controller.signal,
    });
  } catch (error) {
    return {
      notModified: false,
      events: [],
      pollIntervalSeconds: clampPollSeconds(params.trigger.poll_seconds),
      error: `GitHub request failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  } finally {
    clearTimeout(timeout);
  }

  const pollIntervalSeconds = clampPollSeconds(params.trigger.poll_seconds, res.headers.get("X-Poll-Interval"));
  const lastModified = res.headers.get("Last-Modified") ?? params.lastModified;

  if (res.status === 304) {
    return { notModified: true, events: [], lastModified, pollIntervalSeconds };
  }
  if (!res.ok) {
    return {
      notModified: false,
      events: [],
      lastModified: params.lastModified,
      pollIntervalSeconds: res.status === 403 || res.status === 429 ? Math.max(pollIntervalSeconds, 180) : pollIntervalSeconds,
      error: res.status === 401 ? "GitHub sign-in expired or token was rejected (401)." : `GitHub returned HTTP ${res.status}.`,
    };
  }

  let items: unknown;
  try {
    items = await res.json();
  } catch {
    return { notModified: false, events: [], lastModified, pollIntervalSeconds, error: "GitHub returned unreadable JSON." };
  }
  if (!Array.isArray(items)) {
    return { notModified: false, events: [], lastModified, pollIntervalSeconds, error: "GitHub returned an unexpected notifications shape." };
  }

  const repoAllow =
    params.trigger.repos && params.trigger.repos.length > 0
      ? new Set(params.trigger.repos.map((r) => r.trim().toLowerCase()).filter(Boolean))
      : null;
  const reasonAllow =
    params.trigger.reasons && params.trigger.reasons.length > 0
      ? new Set(params.trigger.reasons.map((r) => r.trim().toLowerCase()).filter(Boolean))
      : null;

  const events: InboxSuperIncomingEvent[] = [];
  for (const raw of items as GitHubNotificationApiItem[]) {
    if (!raw || typeof raw !== "object" || typeof raw.id !== "string" || !raw.repository?.full_name || !raw.subject?.title) continue;
    if (repoAllow && !repoAllow.has(raw.repository.full_name.toLowerCase())) continue;
    if (reasonAllow && !reasonAllow.has((raw.reason ?? "").toLowerCase())) continue;
    events.push(normalizeGitHubNotification(raw));
  }
  // Oldest first so chronological order is preserved when ingested.
  events.sort((a, b) => a.occurred_at.localeCompare(b.occurred_at));
  return { notModified: false, events, lastModified, pollIntervalSeconds };
}
