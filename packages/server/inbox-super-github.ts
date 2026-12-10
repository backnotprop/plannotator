/**
 * Super Threads GitHub Notifications poller (Step 1: local-first, zero app setup).
 *
 * - Async `Bun.spawn(["gh", "auth", "token"])` (never `spawnSync` on the main thread),
 *   cached with a 5-minute TTL + single-flight deduplication + 401 invalidation.
 * - One shared `GET /notifications` fetch per tick fanned out to all enabled GitHub Super Threads.
 * - Sends `If-Modified-Since` (HTTP 304 spends 0 rate-limit points), `redirect: "manual"` (never
 *   forwards `Authorization` across redirects), follows same-origin `Link: rel="next"` up to 3 pages,
 *   and honors `X-Poll-Interval` without clamping below GitHub's floor.
 * - Escapes all untrusted GitHub text before embedding in markdown so hostile PR/issue titles
 *   cannot inject remote images or break links.
 */
import type { InboxSuperGitHubTrigger, InboxSuperIncomingEvent } from "@plannotator/core/inbox-types";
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
  via: "env" | "gh";
}

export type GitHubTokenProbe =
  | { ok: true; token: string; via: "env" | "gh" }
  | { ok: false; reason: "gh_missing" | "signed_out" };

export type GitHubTokenResolver = () => Promise<GitHubTokenResult | null>;
export type GitHubFetch = (url: string, init: RequestInit) => Promise<Response>;

export type GitHubFetchErrorCode =
  | "token_rejected"
  | "forbidden"
  | "rate_limited"
  | "redirect"
  | "network"
  | "bad_json"
  | "bad_shape"
  | "http_error";

export interface GitHubFetchResult {
  notModified: boolean;
  items: GitHubNotificationApiItem[];
  lastModified?: string;
  pollIntervalSeconds: number;
  unauthorized?: boolean;
  rateLimited?: boolean;
  retryAfterSeconds?: number;
  errorCode?: GitHubFetchErrorCode;
  error?: string;
}

const MIN_POLL_SECONDS = 60;
const MAX_REQUESTED_POLL_SECONDS = 3_600;
const FETCH_TIMEOUT_MS = 15_000;
const GH_TOKEN_TIMEOUT_MS = 4_000;
const TOKEN_CACHE_TTL_MS = 5 * 60 * 1_000;
const MAX_PAGES = 3;
const TITLE_MAX_LEN = 160;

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

/** Strip control chars/newlines, collapse whitespace, and cap length for plain titles/subjects. */
export function sanitizePlainText(input: string, maxLen = TITLE_MAX_LEN): string {
  const cleaned = input
    .replace(/[\x00-\x1f\x7f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1)}…` : cleaned;
}

/**
 * Escape untrusted text so it can never inject markdown images, links, HTML, inline math,
 * or live blocks (`:::question`, etc.), using only escapes `InlineMarkdown` unescapes cleanly.
 */
export function escapeMarkdownText(input: string, maxLen = TITLE_MAX_LEN): string {
  const plain = sanitizePlainText(input, maxLen);
  return plain
    .replace(/([\\*_`[\]~!.#>+\-|{}$&])/g, "\\$1")
    .replace(/</g, "&lt;")
    .replace(/:{3,}/g, (run) => run.split("").join("\u200b"))
    .replace(/:\/\//g, ":\u200b//");
}

/** Allow only safe `https://github.com/...` URLs in markdown link destinations. */
export function safeGitHubUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed.startsWith("https://github.com/")) return "https://github.com/notifications";
  return trimmed.replace(/[\x00-\x1f\x7f\s()<>]/g, (ch) => encodeURIComponent(ch));
}

async function runAsyncGhAuthToken(env: NodeJS.ProcessEnv): Promise<string | null> {
  let proc: ReturnType<typeof Bun.spawn> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    proc = Bun.spawn(["gh", "auth", "token"], {
      env: childEnv(env),
      stdout: "pipe",
      stderr: "ignore",
      stdin: "ignore",
      windowsHide: true,
    });
    const exited = Promise.race([
      proc.exited.then((code) => ({ timedOut: false as const, code })),
      new Promise<{ timedOut: true; code: number }>((resolve) => {
        timer = setTimeout(() => {
          try {
            proc?.kill();
          } catch {
            // Already exited.
          }
          resolve({ timedOut: true, code: -1 });
        }, GH_TOKEN_TIMEOUT_MS);
        if (typeof timer === "object" && "unref" in timer && typeof timer.unref === "function") timer.unref();
      }),
    ]);
    const result = await exited;
    if (result.timedOut || result.code !== 0) return null;
    const stdout = proc.stdout && typeof proc.stdout !== "number" ? await new Response(proc.stdout).text() : "";
    const token = stdout.trim();
    return token ? token : null;
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface CachedGitHubTokenResolver {
  resolve: GitHubTokenResolver;
  probe: () => Promise<GitHubTokenProbe>;
  invalidate: () => void;
}

/**
 * Cached, single-flight async GitHub token resolver (`GITHUB_TOKEN` -> async `gh auth token`).
 * Never blocks the event loop; concurrent callers share one resolution; distinguishes `gh_missing`
 * from `signed_out`; invalidated on 401.
 */
export function createCachedGitHubTokenResolver(options: {
  resolveRaw?: GitHubTokenResolver;
  ghInstalled?: () => boolean;
  env?: NodeJS.ProcessEnv;
  ttlMs?: number;
  now?: () => number;
} = {}): CachedGitHubTokenResolver {
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? TOKEN_CACHE_TTL_MS;
  const env = options.env ?? process.env;
  const ghInstalled = options.ghInstalled ?? (() => Boolean(Bun.which("gh", { PATH: env.PATH })));
  const probeRaw = async (): Promise<GitHubTokenProbe> => {
    if (options.resolveRaw) {
      const resolved = await options.resolveRaw();
      if (resolved) return { ok: true, token: resolved.token, via: resolved.via };
      return { ok: false, reason: ghInstalled() ? "signed_out" : "gh_missing" };
    }
    const fromEnv = env.GITHUB_TOKEN || env.GH_TOKEN;
    if (fromEnv && fromEnv.trim()) return { ok: true, token: fromEnv.trim(), via: "env" };
    if (!ghInstalled()) return { ok: false, reason: "gh_missing" };
    const ghToken = await runAsyncGhAuthToken(env);
    return ghToken ? { ok: true, token: ghToken, via: "gh" } : { ok: false, reason: "signed_out" };
  };

  let cached: { value: GitHubTokenProbe; expiresAt: number } | null = null;
  let inflight: Promise<GitHubTokenProbe> | null = null;

  const probe = async (): Promise<GitHubTokenProbe> => {
    if (cached && now() < cached.expiresAt) return cached.value;
    if (inflight) return inflight;
    inflight = probeRaw()
      .then((value) => {
        cached = { value, expiresAt: now() + (value.ok ? ttlMs : Math.min(ttlMs, 30_000)) };
        return value;
      })
      .catch(() => ({ ok: false as const, reason: ghInstalled() ? ("signed_out" as const) : ("gh_missing" as const) }))
      .finally(() => {
        inflight = null;
      });
    return inflight;
  };

  return {
    probe,
    async resolve() {
      const res = await probe();
      return res.ok ? { token: res.token, via: res.via } : null;
    },
    invalidate() {
      cached = null;
    },
  };
}

/** Convert a GitHub REST subject URL into a safe web URL and stable `external_key`. */
export function githubSubjectTarget(item: GitHubNotificationApiItem): { externalKey: string; webUrl: string } {
  const repo = sanitizePlainText(item.repository.full_name, 120);
  const raw = item.subject.url ?? "";
  const prMatch = raw.match(/\/repos\/([^/]+\/[^/]+)\/pulls\/(\d+)$/);
  if (prMatch) {
    return {
      externalKey: `gh:${prMatch[1]!.toLowerCase()}#${prMatch[2]!}`,
      webUrl: safeGitHubUrl(`https://github.com/${prMatch[1]!}/pull/${prMatch[2]!}`),
    };
  }
  const issueMatch = raw.match(/\/repos\/([^/]+\/[^/]+)\/issues\/(\d+)$/);
  if (issueMatch) {
    return {
      externalKey: `gh:${issueMatch[1]!.toLowerCase()}#${issueMatch[2]!}`,
      webUrl: safeGitHubUrl(`https://github.com/${issueMatch[1]!}/issues/${issueMatch[2]!}`),
    };
  }
  const commitMatch = raw.match(/\/repos\/([^/]+\/[^/]+)\/commits\/([0-9a-f]+)$/i);
  if (commitMatch) {
    return {
      externalKey: `gh:${commitMatch[1]!.toLowerCase()}@${commitMatch[2]!.slice(0, 12)}`,
      webUrl: safeGitHubUrl(`https://github.com/${commitMatch[1]!}/commit/${commitMatch[2]!}`),
    };
  }
  return {
    externalKey: `gh:${repo.toLowerCase()}:n:${sanitizePlainText(item.id, 64)}`,
    webUrl: safeGitHubUrl(`https://github.com/${repo}/notifications`),
  };
}

/** Normalize one GitHub notification into a sanitized `InboxSuperIncomingEvent`. */
export function normalizeGitHubNotification(item: GitHubNotificationApiItem): InboxSuperIncomingEvent {
  const { externalKey, webUrl } = githubSubjectTarget(item);
  const repoPlain = sanitizePlainText(item.repository.full_name, 120);
  const titlePlain = sanitizePlainText(item.subject.title, TITLE_MAX_LEN);
  const titleEscaped = escapeMarkdownText(item.subject.title, TITLE_MAX_LEN);
  const repoEscaped = escapeMarkdownText(repoPlain, 120);
  const why = REASON_LABELS[item.reason] ?? sanitizePlainText(item.reason.replace(/_/g, " "), 40);
  const kind = item.subject.type ? sanitizePlainText(item.subject.type.replace(/([a-z])([A-Z])/g, "$1 $2"), 40) : "Notification";
  const bodyLines = [
    `**${escapeMarkdownText(why, 40)}** in ${repoEscaped} (${escapeMarkdownText(kind, 40)})`,
    "",
    `[${titleEscaped}](${webUrl})`,
  ];
  return {
    source: "github",
    external_key: externalKey,
    version: item.updated_at,
    title: titlePlain || repoPlain,
    body: bodyLines.join("\n"),
    url: webUrl,
    occurred_at: item.updated_at,
    repo: repoPlain,
    reason: item.reason,
  };
}

/**
 * Honor GitHub's `X-Poll-Interval` strictly (never clamp below GitHub's requested floor).
 */
export function computePollSeconds(requested?: number, headerValue?: string | null): number {
  const fromHeader = headerValue ? Number.parseInt(headerValue, 10) : NaN;
  const reqClamped =
    Number.isFinite(requested) && (requested as number) > 0
      ? Math.min(MAX_REQUESTED_POLL_SECONDS, Math.max(MIN_POLL_SECONDS, Math.floor(requested as number)))
      : MIN_POLL_SECONDS;
  const headerFloor = Number.isFinite(fromHeader) && fromHeader > 0 ? Math.max(MIN_POLL_SECONDS, fromHeader) : MIN_POLL_SECONDS;
  return Math.max(reqClamped, headerFloor);
}

function nextPageUrl(linkHeader: string | null, apiBaseOrigin: string): string | null {
  if (!linkHeader) return null;
  for (const part of linkHeader.split(",")) {
    const match = part.match(/<([^>]+)>\s*;\s*rel="next"/i);
    if (!match) continue;
    try {
      const parsed = new URL(match[1]!);
      if (parsed.origin === apiBaseOrigin) return parsed.toString();
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * One shared GitHub `/notifications` fetch (supports `If-Modified-Since`, `redirect: "manual"`,
 * and same-origin `Link: rel="next"` pagination up to 3 pages). Never advances `lastModified` on error.
 */
export async function fetchGitHubNotifications(params: {
  token: string;
  lastModified?: string;
  requestedPollSeconds?: number;
  fetchImpl?: GitHubFetch;
  apiBase?: string;
  maxPages?: number;
  /** Every notification updated since this time, read or not (the new-thread dialog's "Try it"); else the unread ones. */
  since?: string;
}): Promise<GitHubFetchResult> {
  const fetchImpl = params.fetchImpl ?? globalThis.fetch;
  const apiBase = (params.apiBase ?? "https://api.github.com").replace(/\/+$/, "");
  const apiOrigin = new URL(apiBase).origin;
  const maxPages = Math.max(1, Math.min(MAX_PAGES, params.maxPages ?? MAX_PAGES));

  const collected: GitHubNotificationApiItem[] = [];
  let pageUrl: string | null = params.since
    ? `${apiBase}/notifications?all=true&participating=false&since=${encodeURIComponent(params.since)}&per_page=50`
    : `${apiBase}/notifications?all=false&participating=false&per_page=50`;
  let firstLastModified: string | undefined;
  let pollIntervalSeconds = computePollSeconds(params.requestedPollSeconds);

  for (let page = 0; page < maxPages && pageUrl; page++) {
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${params.token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "plannotator-inbox",
    };
    if (page === 0 && params.lastModified) headers["If-Modified-Since"] = params.lastModified;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    let res: Response;
    try {
      res = await fetchImpl(pageUrl, {
        method: "GET",
        headers,
        redirect: "manual",
        signal: controller.signal,
      });
    } catch (error) {
      return {
        notModified: false,
        items: [],
        lastModified: params.lastModified,
        pollIntervalSeconds,
        errorCode: "network",
        error: `GitHub request failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    } finally {
      clearTimeout(timeout);
    }

    pollIntervalSeconds = Math.max(pollIntervalSeconds, computePollSeconds(params.requestedPollSeconds, res.headers.get("X-Poll-Interval")));

    if (page === 0 && res.status === 304) {
      return {
        notModified: true,
        items: [],
        lastModified: res.headers.get("Last-Modified") ?? params.lastModified,
        pollIntervalSeconds,
      };
    }
    if (res.status >= 300 && res.status < 400) {
      return {
        notModified: false,
        items: [],
        lastModified: params.lastModified,
        pollIntervalSeconds,
        errorCode: "redirect",
        error: `GitHub returned unexpected redirect (${res.status}).`,
      };
    }
    if (!res.ok) {
      const retryAfterRaw = res.headers.get("Retry-After");
      const remainingRaw = res.headers.get("X-RateLimit-Remaining");
      const resetRaw = res.headers.get("X-RateLimit-Reset");
      // Only treat 403 as rate-limited when GitHub signals exhausted rate limit or Retry-After;
      // otherwise 403 indicates missing token scope/permissions (e.g. `notifications` scope).
      const rateLimited =
        res.status === 429 || (res.status === 403 && (remainingRaw === "0" || retryAfterRaw !== null));
      const retryAfterParsed = retryAfterRaw ? Number.parseInt(retryAfterRaw, 10) : NaN;
      const resetParsed = resetRaw ? Number.parseInt(resetRaw, 10) : NaN;
      const resetWait =
        Number.isFinite(resetParsed) && resetParsed > Math.floor(Date.now() / 1000)
          ? resetParsed - Math.floor(Date.now() / 1000)
          : NaN;
      const retryAfterSeconds = rateLimited
        ? Number.isFinite(retryAfterParsed) && retryAfterParsed > 0
          ? retryAfterParsed
          : Number.isFinite(resetWait) && resetWait > 0
            ? resetWait
            : Math.max(pollIntervalSeconds, 180)
        : undefined;
      const forbidden = res.status === 403 && !rateLimited;
      return {
        notModified: false,
        items: [],
        lastModified: params.lastModified,
        pollIntervalSeconds: retryAfterSeconds ?? pollIntervalSeconds,
        unauthorized: res.status === 401,
        rateLimited,
        retryAfterSeconds,
        errorCode:
          res.status === 401
            ? "token_rejected"
            : rateLimited
              ? "rate_limited"
              : forbidden
                ? "forbidden"
                : "http_error",
        error:
          res.status === 401
            ? "GitHub sign-in expired or token was rejected (401)."
            : rateLimited
              ? `GitHub rate limit reached (${res.status}).`
              : forbidden
                ? "GitHub token lacks permission to read notifications (403). Check the token's notifications scope or run `gh auth refresh -s notifications`."
                : `GitHub returned HTTP ${res.status}.`,
      };
    }

    let parsed: unknown;
    try {
      parsed = await res.json();
    } catch {
      return {
        notModified: false,
        items: [],
        lastModified: params.lastModified,
        pollIntervalSeconds,
        errorCode: "bad_json",
        error: "GitHub returned unreadable JSON.",
      };
    }
    if (!Array.isArray(parsed)) {
      return {
        notModified: false,
        items: [],
        lastModified: params.lastModified,
        pollIntervalSeconds,
        errorCode: "bad_shape",
        error: "GitHub returned an unexpected notifications shape.",
      };
    }
    if (page === 0) firstLastModified = res.headers.get("Last-Modified") ?? params.lastModified;
    for (const raw of parsed as GitHubNotificationApiItem[]) {
      if (raw && typeof raw === "object" && typeof raw.id === "string" && raw.repository?.full_name && raw.subject?.title) {
        collected.push(raw);
      }
    }
    pageUrl = nextPageUrl(res.headers.get("Link"), apiOrigin);
  }

  return {
    notModified: false,
    items: collected,
    lastModified: firstLastModified,
    pollIntervalSeconds,
  };
}

/** Filter and normalize shared GitHub notifications for one Super Thread's trigger config. */
export function filterGitHubEvents(items: readonly GitHubNotificationApiItem[], trigger: InboxSuperGitHubTrigger): InboxSuperIncomingEvent[] {
  const repoAllow =
    trigger.repos && trigger.repos.length > 0
      ? new Set(trigger.repos.map((r) => r.trim().toLowerCase()).filter(Boolean))
      : null;
  const reasonAllow =
    trigger.reasons && trigger.reasons.length > 0
      ? new Set(trigger.reasons.map((r) => r.trim().toLowerCase()).filter(Boolean))
      : null;

  const events: InboxSuperIncomingEvent[] = [];
  for (const raw of items) {
    if (repoAllow && !repoAllow.has(raw.repository.full_name.toLowerCase())) continue;
    if (reasonAllow && !reasonAllow.has((raw.reason ?? "").toLowerCase())) continue;
    events.push(normalizeGitHubNotification(raw));
  }
  events.sort((a, b) => a.occurred_at.localeCompare(b.occurred_at));
  return events;
}
