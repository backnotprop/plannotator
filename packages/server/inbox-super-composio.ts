/**
 * Composio "Any App" client, trigger lifecycle, and event normalizers for Super Threads.
 *
 * Local-first over plain HTTPS (`https://backend.composio.dev`) using a single Composio
 * project API key stored in the Inbox's secret vault (`inbox-composio-key.ts`). Supports
 * every trigger-capable Composio app out of the box via a generic normalizer, with dedicated
 * formatting and plain-language client-side filters layered on top for Slack, Linear, Gmail, and Jira.
 *
 * Security invariants:
 * - Every request uses `redirect: "manual"` so `x-api-key` is never forwarded across redirects.
 * - Response bodies are size-capped (2 MB) and `Retry-After` is clamped to `[5, 3600]` seconds.
 * - All untrusted external text escapes markdown + live-block delimiters (`:` and `~`), and no
 *   markdown body line ever starts with untrusted text (`> ` prefix on snippets), preventing
 *   `:::question` / `:::action` / `:::run` / `:::secret` injection from external messages.
 * - External URLs are validated strictly to `https://` (dropping `javascript:`, `data:`, `http:`, etc.).
 * - Events are strictly scoped to this computer's Composio `user_id` / active `connected_account_id`s.
 */
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
  InboxComposioAccount,
  InboxComposioAccountState,
  InboxComposioConfigField,
  InboxComposioConfigFieldKind,
  InboxComposioConnectionState,
  InboxComposioConnectLink,
  InboxComposioScopeOption,
  InboxComposioToolkit,
  InboxComposioToolkitOptions,
  InboxComposioTriggerType,
  InboxSuperComposioFilters,
  InboxSuperComposioTrigger,
  InboxSuperIncomingEvent,
  InboxSuperSource,
} from "@plannotator/core/inbox-types";
import { sanitizePlainText } from "./inbox-super-github";

export type ComposioFetch = (url: string, init: RequestInit) => Promise<Response>;

export type ComposioErrorCode =
  | "key_missing"
  | "key_rejected"
  | "vault_locked"
  | "quota_exceeded"
  | "rate_limited"
  | "forbidden"
  | "redirect"
  | "network"
  | "bad_json"
  | "bad_shape"
  | "response_too_large"
  | "http_error"
  | "invalid_toolkit"
  | "not_connected"
  | "connection_expired"
  | "execute_failed"
  | "inactive"
  | "stale";

export interface ComposioRawTriggerLog {
  id: string;
  trigger_slug: string;
  toolkit_slug: string;
  connected_account_id?: string | null;
  user_id?: string | null;
  timestamp: string;
  payload: Record<string, unknown>;
}

export interface ComposioEventScope {
  userId: string;
  activeAccountIds?: ReadonlySet<string>;
}

export interface ComposioTriggerLogsResult {
  ok: boolean;
  items: ComposioRawTriggerLog[];
  nextCursor?: string;
  /** True when the safety page cap was reached with a full page and another cursor still remaining. */
  truncated?: boolean;
  pollIntervalSeconds: number;
  httpStatus?: number;
  unauthorized?: boolean;
  quotaExceeded?: boolean;
  rateLimited?: boolean;
  retryAfterSeconds?: number;
  errorCode?: ComposioErrorCode;
  error?: string;
}

export interface ComposioCallResult<T> {
  ok: boolean;
  data?: T;
  httpStatus?: number;
  unauthorized?: boolean;
  quotaExceeded?: boolean;
  rateLimited?: boolean;
  retryAfterSeconds?: number;
  errorCode?: ComposioErrorCode;
  error?: string;
}

interface TriggerInstanceBinding {
  trigger_slug: string;
  trigger_id: string;
  toolkit: string;
  connected_account_id: string;
}

export interface ComposioBacklogCursor {
  cursor: string;
  high_water_iso: string;
  /** The `from` in force when the drain began: older items are dropped and end the drain. Absent in older state files. */
  floor_ms?: number;
}

interface PersistedComposioState {
  user_id: string;
  trigger_instances: Record<string, TriggerInstanceBinding[]>;
  pending_delete_trigger_ids: string[];
  seen_log_ids: string[];
  backlog_cursor?: ComposioBacklogCursor | null;
}

export const DEFAULT_COMPOSIO_API_BASE = "https://backend.composio.dev";
export const COMPOSIO_MIN_POLL_SECONDS = 60;
export const COMPOSIO_DEFAULT_POLL_SECONDS = 600;
export const COMPOSIO_MAX_POLL_SECONDS = 3_600;
const FETCH_TIMEOUT_MS = 15_000;
const OPTIONS_FETCH_TIMEOUT_MS = 10_000;
const LOGO_FETCH_TIMEOUT_MS = 8_000;
const CATALOG_TTL_MS = 15 * 60 * 1_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_LOGO_BYTES = 64 * 1024;
const MAX_CONFIG_FIELDS = 20;
const MAX_SCOPE_OPTIONS = 100;
const MAX_LOG_PAGES = 10;
const MAX_SEEN_LOG_IDS = 1_000;
const MIN_RETRY_AFTER_SECONDS = 5;
const MAX_RETRY_AFTER_SECONDS = 3_600;
const TITLE_MAX = 160;
const SNIPPET_MAX = 400;

const LOGO_TYPES: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/webp": "webp",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/svg+xml": "svg",
};
const EXT_TO_MIME: Readonly<Record<string, string>> = {
  png: "image/png",
  webp: "image/webp",
  jpg: "image/jpeg",
  gif: "image/gif",
  svg: "image/svg+xml",
};
const UNSAFE_SVG_RE = /<script\b|<foreignobject\b|<!entity\b|javascript:|vbscript:|\bon[a-z]+\s*=/i;

export const POLISHED_COMPOSIO_TOOLKITS: ReadonlySet<string> = new Set(["slack", "linear", "gmail", "jira"]);

const KNOWN_SOURCES: ReadonlySet<string> = new Set(["github", "sentry", "linear", "jira", "gitlab", "slack", "gmail"]);

const AUTOMATED_SENDER_RE =
  /\b(no-?reply|do-?not-?reply|mailer-daemon|notifications?|automated|bounce|postmaster|updates?@|newsletter|digest@|alerts?@)/i;

const AUTOMATED_GMAIL_LABELS: ReadonlySet<string> = new Set([
  "CATEGORY_PROMOTIONS",
  "CATEGORY_UPDATES",
  "CATEGORY_FORUMS",
  "SPAM",
]);

/**
 * Escape untrusted external text so it can NEVER inject markdown images, links, HTML,
 * inline math, code fences (`~~~`, ```` ``` ````), or Plannotator live blocks (`:::question`, `:::action`, `:::run`, `:::secret`).
 *
 * Only backslash-escapes characters that `InlineMarkdown` unescapes (`\\*_`[]~!.#>+-|{}$&`),
 * leaving single `:` plain (breaking 3+ colon runs with U+200B so `TypeError:` has no stray `\:`
 * while `:::` never opens a live block), leaving `(` / `)` plain (so `\( ... \)` never triggers
 * inline math), and encoding `<` as `&lt;`.
 */
export function escapeComposioMarkdown(input: string, maxLen = TITLE_MAX): string {
  const plain = sanitizePlainText(input, maxLen);
  return plain
    .replace(/([\\*_`[\]~!.#>+\-|{}$&])/g, "\\$1")
    .replace(/</g, "&lt;")
    .replace(/:{3,}/g, (run) => run.split("").join("\u200b"))
    .replace(/:\/\//g, ":\u200b//");
}

/** Map any Composio toolkit slug to a first-class `InboxSuperSource` or `"composio"`. */
export function sourceForToolkit(toolkit: string): InboxSuperSource {
  const slug = toolkit.trim().toLowerCase();
  return KNOWN_SOURCES.has(slug) ? (slug as InboxSuperSource) : "composio";
}

/** Human-friendly display title for a toolkit slug when no explicit name was provided. */
export function displayNameForToolkit(slug: string, explicit?: string): string {
  if (explicit && explicit.trim()) return sanitizePlainText(explicit, 80);
  const clean = slug.trim().toLowerCase();
  const overrides: Record<string, string> = {
    github: "GitHub",
    gitlab: "GitLab",
    gmail: "Gmail",
    slack: "Slack",
    linear: "Linear",
    jira: "Jira",
    hubspot: "HubSpot",
    pagerduty: "PagerDuty",
    googlecalendar: "Google Calendar",
    googledrive: "Google Drive",
    googlesheets: "Google Sheets",
  };
  if (overrides[clean]) return overrides[clean]!;
  return (
    clean
      .split(/[_-]+/)
      .filter(Boolean)
      .map((part) => part[0]!.toUpperCase() + part.slice(1))
      .join(" ") || "Composio"
  );
}

/** Validate an external URL strictly to `https://` and encode markdown-breaking characters. */
export function safeExternalUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return undefined;
    if (!parsed.hostname) return undefined;
    return trimmed.replace(/[\x00-\x1f\x7f\s()<>]/g, (ch) => encodeURIComponent(ch));
  } catch {
    return undefined;
  }
}

/** Validate a Composio toolkit logo URL strictly to `https://` on Composio's own hosts (`composio.dev`, `*.composio.dev`). */
export function safeComposioLogoUrl(raw: unknown): string | undefined {
  const safe = safeExternalUrl(raw);
  if (!safe) return undefined;
  try {
    const host = new URL(safe).hostname.toLowerCase();
    if (host === "composio.dev" || host.endsWith(".composio.dev")) return safe;
    return undefined;
  } catch {
    return undefined;
  }
}

/** Validate an optional OAuth callback URL (`https://` or local loopback `http://localhost` / `127.0.0.1`). */
export function safeCallbackUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:") return parsed.toString();
    if (parsed.protocol === "http:" && (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")) {
      return parsed.toString();
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/** Clamp a Composio poll cadence to `[60, 3600]` seconds (default 300s to stay well within free plans). */
export function computeComposioPollSeconds(requested?: number): number {
  if (typeof requested !== "number" || !Number.isFinite(requested) || requested <= 0) return COMPOSIO_DEFAULT_POLL_SECONDS;
  return Math.min(COMPOSIO_MAX_POLL_SECONDS, Math.max(COMPOSIO_MIN_POLL_SECONDS, Math.floor(requested)));
}

/** Clamp an untrusted `Retry-After` header value into `[5, 3600]` seconds. */
export function clampRetryAfterSeconds(raw: string | null, fallback = 60): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(MAX_RETRY_AFTER_SECONDS, Math.max(MIN_RETRY_AFTER_SECONDS, parsed));
}

/** Turn a slug like `STRIPE_PAYMENT_SUCCEEDED` into `"Payment succeeded"`. */
function humanTriggerLabel(triggerSlug: string, toolkitSlug: string): string {
  const upperPrefix = `${toolkitSlug.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_`;
  let rest = triggerSlug.toUpperCase();
  if (rest.startsWith(upperPrefix)) rest = rest.slice(upperPrefix.length);
  rest = rest.replace(/_TRIGGER$/i, "");
  const words = rest.split(/[_-]+/).filter(Boolean);
  if (words.length === 0) return sanitizePlainText(triggerSlug, 60);
  const sentence = words.map((w) => w.toLowerCase()).join(" ");
  return sanitizePlainText(sentence[0]!.toUpperCase() + sentence.slice(1), 60);
}

const EXPIRED_ACCOUNT_STATUSES: ReadonlySet<string> = new Set(["EXPIRED", "FAILED", "INACTIVE", "REVOKED", "DISABLED"]);
const PENDING_ACCOUNT_STATUSES: ReadonlySet<string> = new Set(["INITIATED", "INITIALIZING", "PENDING"]);

/** Map a Composio connected account `status` string to normalized connection health. */
export function classifyComposioAccountStatus(rawStatus: string): InboxComposioAccountState {
  const upper = rawStatus.trim().toUpperCase();
  if (upper === "ACTIVE") return "connected";
  if (EXPIRED_ACCOUNT_STATUSES.has(upper)) return "expired";
  if (PENDING_ACCOUNT_STATUSES.has(upper)) return "pending";
  return "disconnected";
}

const SAFE_ACCOUNT_LABEL_KEYS = [
  "account_label",
  "accountLabel",
  "account_name",
  "accountName",
  "workspace_name",
  "workspaceName",
  "team_name",
  "teamName",
  "organization_name",
  "organizationName",
  "org_name",
  "orgName",
  "business_name",
  "businessName",
  "company_name",
  "companyName",
  "display_name",
  "displayName",
  "user_email",
  "userEmail",
  "email",
  "username",
  "user_name",
  "userName",
  "name",
  "subdomain",
  "domain",
] as const;

/** Extract a safe non-secret account/workspace label from a Composio connected account row (generic across all apps). */
export function extractComposioAccountLabel(row: Record<string, unknown>, _toolkit?: string): string | undefined {
  const containers = [
    row,
    asObj(row.meta),
    asObj(row.data),
    asObj(row.state),
    asObj(asObj(row.state).val),
    asObj(row.account_info),
    asObj(row.connectionParams),
    asObj(row.params),
  ];
  for (const obj of containers) {
    for (const key of SAFE_ACCOUNT_LABEL_KEYS) {
      const val = obj[key];
      if (typeof val === "string" && val.trim()) {
        return sanitizePlainText(val.trim(), 80) || undefined;
      }
    }
  }
  return undefined;
}

const SKIPPED_CONFIG_FIELD_KEYS: ReadonlySet<string> = new Set([
  "connected_account_id",
  "connectedAccountId",
  "user_id",
  "userId",
  "entity_id",
  "entityId",
  "webhook_url",
  "webhookUrl",
  "trigger_id",
  "triggerId",
]);

const CONFIG_FIELD_LABEL_OVERRIDES: Readonly<Record<string, string>> = {
  calendar_id: "Calendar",
  calendar_ids: "Calendars",
  channel_id: "Channel",
  channel_ids: "Channels",
  view_id: "View",
  project_key: "Project",
  project_id: "Project",
  team_id: "Team",
  team_key: "Team",
  account_id: "Account",
  repo: "Repository",
  repository: "Repository",
  repository_name: "Repository",
  owner: "Owner",
  board_id: "Board",
  queue_id: "Queue",
  label_ids: "Labels",
  label_id: "Label",
  folder_id: "Folder",
};

function humanConfigFieldLabel(key: string): string {
  const lower = key.trim().toLowerCase();
  if (CONFIG_FIELD_LABEL_OVERRIDES[lower]) return CONFIG_FIELD_LABEL_OVERRIDES[lower]!;
  const stripped = lower.replace(/_(?:id|key)$/i, "");
  const words = stripped.split(/[_-]+/).filter(Boolean);
  if (words.length === 0) return sanitizePlainText(key, 60);
  const sentence = words.join(" ");
  return sanitizePlainText(sentence[0]!.toUpperCase() + sentence.slice(1), 60);
}

/** Parse a Composio trigger's JSON Schema `config_schema` into UI-ready `InboxComposioConfigField[]`. */
export function parseTriggerConfigFields(configSchema: Record<string, unknown>): InboxComposioConfigField[] {
  const properties = asObj(configSchema.properties);
  const propEntries = Object.entries(properties);
  if (propEntries.length === 0) return [];
  const requiredSet = new Set(
    Array.isArray(configSchema.required)
      ? configSchema.required.filter((k): k is string => typeof k === "string")
      : [],
  );

  const fields: InboxComposioConfigField[] = [];
  for (const [rawKey, rawSchema] of propEntries) {
    if (fields.length >= MAX_CONFIG_FIELDS) break;
    const key = sanitizePlainText(rawKey, 80);
    if (!key || SKIPPED_CONFIG_FIELD_KEYS.has(key)) continue;
    const schema = asObj(rawSchema);
    const title = firstStr(schema.title);
    const label = title ? sanitizePlainText(title, 60) : humanConfigFieldLabel(key);
    const desc = firstStr(schema.description);

    let kind: InboxComposioConfigFieldKind = "string";
    let options: string[] | undefined;
    if (Array.isArray(schema.enum)) {
      const enumVals = schema.enum
        .filter((v): v is string | number => typeof v === "string" || typeof v === "number")
        .map((v) => sanitizePlainText(String(v), 80))
        .filter(Boolean)
        .slice(0, 50);
      if (enumVals.length > 0) {
        kind = "enum";
        options = [...new Set(enumVals)];
      }
    }
    if (kind !== "enum") {
      const rawType = Array.isArray(schema.type)
        ? schema.type.find((t) => typeof t === "string" && t !== "null")
        : schema.type;
      if (rawType === "boolean") kind = "boolean";
      else if (rawType === "number" || rawType === "integer") kind = "number";
      else if (rawType === "array") kind = "string_list";
      else kind = "string";
    }

    let defaultVal: string | number | boolean | string[] | undefined;
    const rawDef = schema.default;
    if (typeof rawDef === "string") defaultVal = sanitizePlainText(rawDef, 120);
    else if (typeof rawDef === "number" && Number.isFinite(rawDef)) defaultVal = rawDef;
    else if (typeof rawDef === "boolean") defaultVal = rawDef;
    else if (Array.isArray(rawDef) && rawDef.every((v) => typeof v === "string")) {
      defaultVal = rawDef.map((v) => sanitizePlainText(v, 80)).filter(Boolean).slice(0, 20);
    }

    fields.push({
      key,
      label,
      ...(desc ? { description: sanitizePlainText(desc, 180) } : {}),
      kind,
      ...(requiredSet.has(rawKey) ? { required: true } : {}),
      ...(defaultVal !== undefined ? { default: defaultVal } : {}),
      ...(options ? { options } : {}),
    });
  }
  return fields;
}

/** Merge `config_fields` across all triggers of one toolkit into a deduplicated ordered list. */
export function mergeTriggerConfigFields(triggers: readonly InboxComposioTriggerType[]): InboxComposioConfigField[] {
  const byKey = new Map<string, InboxComposioConfigField>();
  const order: string[] = [];
  for (const tr of triggers) {
    for (const field of tr.config_fields ?? []) {
      const existing = byKey.get(field.key);
      if (!existing) {
        byKey.set(field.key, { ...field, ...(field.options ? { options: [...field.options] } : {}) });
        order.push(field.key);
      } else {
        if (field.required) existing.required = true;
        if (!existing.description && field.description) existing.description = field.description;
        if (existing.default === undefined && field.default !== undefined) existing.default = field.default;
        if (field.options && field.options.length > 0) {
          existing.options = [...new Set([...(existing.options ?? []), ...field.options])].slice(0, 50);
          existing.kind = "enum";
        }
      }
    }
  }
  return order.map((k) => byKey.get(k)!).slice(0, MAX_CONFIG_FIELDS);
}

function asObj(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function firstStr(...values: unknown[]): string {
  for (const v of values) {
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return "";
}

/** Like `firstStr`, but also accepts finite numeric IDs (e.g. Zendesk `view_id: 101`) stringified cleanly. */
function firstId(...values: unknown[]): string {
  for (const v of values) {
    if (typeof v === "string" && v.trim()) return v.trim();
    if (typeof v === "number" && Number.isFinite(v)) return String(v);
  }
  return "";
}

/** Collision-free entity key segment: keeps short keys readable and adds an 8-char hash when truncating long ones. */
function stableEntityPart(raw: string, maxLen = 64): string {
  const clean = sanitizePlainText(raw.trim().toLowerCase(), 240);
  if (clean.length <= maxLen) return clean;
  const hash = createHash("sha256").update(clean).digest("hex").slice(0, 8);
  return `${clean.slice(0, Math.max(8, maxLen - 9))}_${hash}`;
}

function parseMaybeJsonObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  if (typeof value === "string" && value.trim().startsWith("{")) {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      // Ignore malformed JSON string payload.
    }
  }
  return {};
}

function normalizeTimestamp(raw: unknown, fallbackIso: string): string {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    const ms = raw > 1e12 ? raw : raw * 1000;
    const d = new Date(ms);
    if (Number.isFinite(d.getTime())) return d.toISOString();
  }
  if (typeof raw === "string" && raw.trim()) {
    const num = Number(raw.trim());
    if (Number.isFinite(num) && num > 1e9) {
      const ms = num > 1e12 ? num : num * 1000;
      const d = new Date(ms);
      if (Number.isFinite(d.getTime())) return d.toISOString();
    }
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  }
  return fallbackIso;
}

function inferToolkitFromTriggerSlug(triggerSlug: string): string {
  const part = triggerSlug.trim().split(/[_-]/)[0] ?? "";
  return part.toLowerCase().replace(/[^a-z0-9]/g, "") || "composio";
}

/**
 * Parse a Composio trigger logs response. Returns `recognized: false` when the shape is
 * unrecognized so an upstream API change surfaces an explicit error instead of silent empty success.
 */
export function parseComposioTriggerLogs(
  body: unknown,
  fallbackIso = new Date().toISOString(),
): {
  recognized: boolean;
  items: ComposioRawTriggerLog[];
  nextCursor?: string;
} {
  const root = asObj(body);
  let rawList: unknown[] | null = null;
  if (Array.isArray(body)) rawList = body;
  else if (Array.isArray(root.data)) rawList = root.data;
  else if (Array.isArray(root.items)) rawList = root.items;
  else if (Array.isArray(root.logs)) rawList = root.logs;

  if (!rawList) return { recognized: false, items: [] };

  const nextCursor = firstStr(root.next_cursor, root.nextCursor, root.cursor) || undefined;
  const items: ComposioRawTriggerLog[] = [];

  for (const entry of rawList) {
    const row = asObj(entry);
    const meta = asObj(row.metadata);
    const rawPayload = parseMaybeJsonObject(row.payload ?? row.data ?? row.event_data ?? row.response);
    const nestedData = asObj(rawPayload.data);
    const payload =
      Object.keys(nestedData).length > 0 && (rawPayload.type === "composio.trigger.message" || rawPayload.metadata)
        ? nestedData
        : rawPayload;

    const triggerSlug = firstStr(
      row.trigger_slug,
      row.triggerSlug,
      row.trigger_name,
      row.triggerName,
      meta.trigger_slug,
      meta.triggerSlug,
      asObj(rawPayload.metadata).trigger_slug,
    );
    if (!triggerSlug) continue;

    const toolkitSlug = (
      firstStr(
        row.toolkit_slug,
        row.toolkitSlug,
        row.app_name,
        row.appName,
        row.app,
        meta.toolkit_slug,
        asObj(rawPayload.metadata).toolkit_slug,
      ) || inferToolkitFromTriggerSlug(triggerSlug)
    ).toLowerCase();

    const id = firstStr(
      row.id,
      row.log_id,
      row.logId,
      row.event_id,
      meta.id,
      meta.log_id,
      asObj(rawPayload.metadata).id,
    );
    const timestamp = normalizeTimestamp(
      row.timestamp ?? row.created_at ?? row.createdAt ?? row.time ?? meta.timestamp ?? payload.timestamp ?? payload.ts,
      fallbackIso,
    );
    const resolvedId = id || `${triggerSlug}:${timestamp}:${items.length}`;

    items.push({
      id: sanitizePlainText(resolvedId, 120),
      trigger_slug: sanitizePlainText(triggerSlug, 120),
      toolkit_slug: sanitizePlainText(toolkitSlug, 64).toLowerCase(),
      connected_account_id:
        firstStr(row.connected_account_id, row.connectedAccountId, meta.connected_account_id, asObj(rawPayload.metadata).connected_account_id) ||
        null,
      user_id:
        firstStr(row.user_id, row.userId, row.entity_id, meta.user_id, asObj(rawPayload.metadata).user_id) || null,
      timestamp,
      payload,
    });
  }

  return { recognized: true, items, nextCursor };
}

// ---------------------------------------------------------------------------
// Polished normalizers & client-side filters (Slack, Linear, Gmail, Jira)
// + Generic "Any App" normalizer (foundation for every Composio toolkit)
// Every untrusted snippet line is prefixed (`> `) AND escaped (`:` and `~` too)
// so external event text can never open a `:::question`/`:::action`/`:::run`/`:::secret` block.
// ---------------------------------------------------------------------------

function quoteUntrustedSnippet(text: string): string {
  return `> ${escapeComposioMarkdown(text, SNIPPET_MAX)}`;
}

function matchesSlackFilters(log: ComposioRawTriggerLog, filters?: InboxSuperComposioFilters): boolean {
  if (!filters) return true;
  const p = log.payload;
  const text = firstStr(p.text, p.message, asObj(p.message).text);
  const channelId = firstStr(p.channel, p.channel_id, asObj(p.channel).id);
  const channelName = firstStr(p.channel_name, asObj(p.channel).name).replace(/^#/, "");
  const channelType = firstStr(p.channel_type, p.channelType).toLowerCase();
  const slugUpper = log.trigger_slug.toUpperCase();
  const isDm = channelType === "im" || channelType === "mpim" || slugUpper.includes("DIRECT_MESSAGE") || slugUpper.includes("_DM_");

  if (filters.channels && filters.channels.length > 0) {
    const allowed = new Set(filters.channels.map((c) => c.trim().replace(/^#/, "").toLowerCase()).filter(Boolean));
    const matched =
      (channelId && allowed.has(channelId.toLowerCase())) || (channelName && allowed.has(channelName.toLowerCase()));
    if (!matched) return false;
  }

  if (filters.mentions_only) {
    if (isDm || slugUpper.includes("MENTION")) return true;
    if (filters.user_id && filters.user_id.trim()) {
      const uid = filters.user_id.trim();
      return text.includes(`<@${uid}>`) || text.includes(`<!channel>`) || text.includes(`<!here>`);
    }
    return /<@[A-Z0-9]+>|<!channel>|<!here>|@(?:channel|here)\b/i.test(text);
  }
  return true;
}

function normalizeSlackEvent(log: ComposioRawTriggerLog, toolkitName: string): InboxSuperIncomingEvent {
  const p = log.payload;
  const msg = asObj(p.message);
  const text = firstStr(p.text, msg.text, p.body);
  const channelId = firstStr(p.channel, p.channel_id, asObj(p.channel).id);
  const channelName = firstStr(p.channel_name, asObj(p.channel).name).replace(/^#/, "");
  const channelType = firstStr(p.channel_type, p.channelType).toLowerCase();
  const slugUpper = log.trigger_slug.toUpperCase();
  const isDm = channelType === "im" || slugUpper.includes("DIRECT_MESSAGE") || slugUpper.includes("_DM_");
  const sender = firstStr(
    p.user_name,
    p.username,
    asObj(p.user).real_name,
    asObj(p.user).name,
    p.user,
    msg.user,
  );
  const ts = firstStr(p.ts, msg.ts, log.id);
  const threadTs = firstStr(p.thread_ts, msg.thread_ts) || ts;
  const permalink = safeExternalUrl(p.permalink ?? p.url ?? msg.permalink);

  const place = isDm ? "Direct message" : channelName ? `#${channelName}` : channelId ? `#${channelId}` : "Slack";
  const plainSnippet = sanitizePlainText(text, SNIPPET_MAX);
  const titleBase = sender
    ? isDm
      ? `DM from ${sender}${plainSnippet ? `: ${plainSnippet}` : ""}`
      : `${sender} in ${place}${plainSnippet ? `: ${plainSnippet}` : ""}`
    : `${place}${plainSnippet ? `: ${plainSnippet}` : ""}`;
  const title = sanitizePlainText(titleBase, TITLE_MAX);

  const headerParts = [`**${escapeComposioMarkdown(toolkitName, 40)}**`, escapeComposioMarkdown(place, 60)];
  if (sender) headerParts.push(escapeComposioMarkdown(sender, 60));
  const lines = [headerParts.join(" · ")];
  if (plainSnippet) {
    lines.push("", quoteUntrustedSnippet(plainSnippet));
  }
  if (permalink) {
    lines.push("", `[Open in Slack](${permalink})`);
  }

  // Group Slack DMs by the stable DM channel ID (falling back to sender only if channel ID is absent).
  const entityId = isDm ? channelId || sender : channelId || channelName;
  const entityLabel = isDm ? sender || "Direct message" : place;

  return {
    source: "slack",
    toolkit: "slack",
    toolkit_name: toolkitName,
    external_key: `composio:slack:${sanitizePlainText(channelId || "dm", 48)}:${sanitizePlainText(threadTs, 48)}`,
    version: sanitizePlainText(`${ts || log.id}:${log.timestamp}`, 80),
    title,
    body: lines.join("\n"),
    ...(sender ? { author: sanitizePlainText(sender, 80) } : {}),
    ...(permalink ? { url: permalink } : {}),
    occurred_at: log.timestamp,
    reason: log.trigger_slug.toLowerCase(),
    ...(entityId
      ? {
          entity_key: `composio:slack:${isDm ? "dm" : "channel"}:${stableEntityPart(entityId)}`,
          entity_label: sanitizePlainText(entityLabel, 80),
        }
      : {}),
  };
}

function matchesLinearFilters(log: ComposioRawTriggerLog, filters?: InboxSuperComposioFilters): boolean {
  if (!filters) return true;
  const p = log.payload;
  const issue = asObj(p.issue);
  const data = Object.keys(issue).length > 0 ? issue : p;
  const identifier = firstStr(data.identifier, p.identifier);
  const teamKey = firstStr(asObj(data.team).key, p.team_key, p.teamKey, identifier.split("-")[0]);

  if (filters.teams && filters.teams.length > 0) {
    const allowed = new Set(filters.teams.map((t) => t.trim().toUpperCase()).filter(Boolean));
    if (!teamKey || !allowed.has(teamKey.toUpperCase())) return false;
  }

  if (filters.assigned_to && filters.assigned_to.trim()) {
    const needle = filters.assigned_to.trim().toLowerCase();
    const assignee = asObj(data.assignee);
    const candidates = [
      firstStr(assignee.name),
      firstStr(assignee.displayName),
      firstStr(assignee.email),
      firstStr(assignee.id),
      firstStr(data.assignee_name, data.assignee_email, data.assigneeId, p.assignee),
    ]
      .filter(Boolean)
      .map((c) => c.toLowerCase());
    if (!candidates.some((c) => c === needle || c.includes(needle))) return false;
  }
  return true;
}

function normalizeLinearEvent(log: ComposioRawTriggerLog, toolkitName: string): InboxSuperIncomingEvent {
  const p = log.payload;
  const issue = asObj(p.issue);
  const data = Object.keys(issue).length > 0 ? issue : p;
  const identifier = firstStr(data.identifier, p.identifier);
  const issueTitle = firstStr(data.title, p.title, p.summary) || humanTriggerLabel(log.trigger_slug, "linear");
  const stateName = firstStr(asObj(data.state).name, data.state_name, p.state_name);
  const assignee = firstStr(asObj(data.assignee).displayName, asObj(data.assignee).name, data.assignee_name);
  const actor = firstStr(
    asObj(p.user).displayName,
    asObj(p.user).name,
    asObj(p.actor).name,
    asObj(data.creator).name,
    assignee,
  );
  const commentBody = firstStr(asObj(p.comment).body, p.body, data.description);
  const url = safeExternalUrl(data.url ?? p.url);
  const itemId = firstStr(identifier, data.id, p.id, log.id);

  const titlePlain = sanitizePlainText(identifier ? `${identifier}: ${issueTitle}` : issueTitle, TITLE_MAX);
  const headerParts = [`**${escapeComposioMarkdown(toolkitName, 40)}**`];
  if (identifier) headerParts.push(escapeComposioMarkdown(identifier, 32));
  if (stateName) headerParts.push(escapeComposioMarkdown(stateName, 40));
  if (actor) headerParts.push(escapeComposioMarkdown(actor, 60));

  const lines = [headerParts.join(" · "), ""];
  const escapedTitle = escapeComposioMarkdown(issueTitle, TITLE_MAX);
  lines.push(url ? `[${escapedTitle}](${url})` : `**${escapedTitle}**`);
  if (commentBody && commentBody !== issueTitle) {
    lines.push("", quoteUntrustedSnippet(commentBody));
  }

  const teamObj = asObj(data.team);
  const teamKey = firstStr(teamObj.key, p.team_key, p.teamKey, identifier.includes("-") ? identifier.split("-")[0] : "");
  const teamName = firstStr(teamObj.name, p.team_name, teamKey);

  return {
    source: "linear",
    toolkit: "linear",
    toolkit_name: toolkitName,
    external_key: `composio:linear:${sanitizePlainText(itemId, 64)}`,
    version: sanitizePlainText(`${firstStr(data.updatedAt, p.updatedAt, log.timestamp)}:${log.id}`, 96),
    title: titlePlain,
    body: lines.join("\n"),
    ...(actor ? { author: sanitizePlainText(actor, 80) } : {}),
    ...(url ? { url } : {}),
    occurred_at: log.timestamp,
    reason: log.trigger_slug.toLowerCase(),
    ...(teamKey
      ? {
          entity_key: `composio:linear:team:${sanitizePlainText(teamKey.toLowerCase(), 48)}`,
          entity_label: sanitizePlainText(teamName || teamKey, 80),
        }
      : {}),
  };
}

function matchesGmailFilters(log: ComposioRawTriggerLog, filters?: InboxSuperComposioFilters): boolean {
  if (!filters) return true;
  const p = log.payload;
  const sender = firstStr(p.sender, p.from, p.from_email, asObj(p.headers).From);
  const labels = Array.isArray(p.labelIds)
    ? p.labelIds.filter((l): l is string => typeof l === "string")
    : Array.isArray(p.labels)
      ? p.labels.filter((l): l is string => typeof l === "string")
      : [];

  if (filters.from_people_only) {
    if (sender && AUTOMATED_SENDER_RE.test(sender)) return false;
    if (labels.some((l) => AUTOMATED_GMAIL_LABELS.has(l.toUpperCase()))) return false;
  }

  if (filters.senders && filters.senders.length > 0) {
    const lowerSender = sender.toLowerCase();
    const matched = filters.senders.some((s) => {
      const needle = s.trim().toLowerCase();
      return needle.length > 0 && lowerSender.includes(needle);
    });
    if (!matched) return false;
  }
  return true;
}

function normalizeGmailEvent(log: ComposioRawTriggerLog, toolkitName: string): InboxSuperIncomingEvent {
  const p = log.payload;
  const sender = firstStr(p.sender, p.from, p.from_email, asObj(p.headers).From);
  const subject = firstStr(p.subject, asObj(p.headers).Subject) || "(No subject)";
  const snippet = firstStr(p.snippet, p.messageText, p.preview, p.body);
  const threadId = firstStr(p.threadId, p.thread_id, p.messageId, p.message_id, p.id, log.id);
  const messageId = firstStr(p.messageId, p.message_id, p.id, log.id);
  const url =
    safeExternalUrl(p.url ?? p.webLink) ??
    (threadId ? safeExternalUrl(`https://mail.google.com/mail/u/0/#inbox/${encodeURIComponent(threadId)}`) : undefined);

  const titlePlain = sanitizePlainText(sender ? `${subject} — ${sender}` : subject, TITLE_MAX);
  const lines = [
    sender
      ? `**${escapeComposioMarkdown(toolkitName, 40)}** · From ${escapeComposioMarkdown(sender, 80)}`
      : `**${escapeComposioMarkdown(toolkitName, 40)}** · New message`,
    "",
    url ? `[${escapeComposioMarkdown(subject, TITLE_MAX)}](${url})` : `**${escapeComposioMarkdown(subject, TITLE_MAX)}**`,
  ];
  if (snippet && snippet !== subject) {
    lines.push("", quoteUntrustedSnippet(snippet));
  }

  const emailMatch = sender.match(/<([^<>\s]+@[^<>\s]+)>/);
  const senderEmail = (emailMatch ? emailMatch[1] : sender.includes("@") ? sender : "").trim().toLowerCase();
  const senderDisplay = emailMatch ? sender.slice(0, emailMatch.index).replace(/^["']|["']$/g, "").trim() : "";
  const entityLabel = senderDisplay || senderEmail;

  return {
    source: "gmail",
    toolkit: "gmail",
    toolkit_name: toolkitName,
    external_key: `composio:gmail:${sanitizePlainText(threadId, 80)}`,
    version: sanitizePlainText(`${messageId}:${log.timestamp}`, 96),
    title: titlePlain,
    body: lines.join("\n"),
    ...(sender ? { author: sanitizePlainText(sender, 80) } : {}),
    ...(url ? { url } : {}),
    occurred_at: log.timestamp,
    reason: log.trigger_slug.toLowerCase(),
    ...(senderEmail
      ? {
          entity_key: `composio:gmail:sender:${stableEntityPart(senderEmail)}`,
          entity_label: sanitizePlainText(entityLabel, 80),
        }
      : {}),
  };
}

function matchesJiraFilters(log: ComposioRawTriggerLog, filters?: InboxSuperComposioFilters): boolean {
  if (!filters) return true;
  const p = log.payload;
  const issue = asObj(p.issue);
  const fields = asObj(issue.fields ?? p.fields);
  const key = firstStr(issue.key, p.key, p.issue_key);
  const projectKey = firstStr(asObj(fields.project).key, p.project_key, key.split("-")[0]);

  if (filters.teams && filters.teams.length > 0) {
    const allowed = new Set(filters.teams.map((t) => t.trim().toUpperCase()).filter(Boolean));
    if (!projectKey || !allowed.has(projectKey.toUpperCase())) return false;
  }

  if (filters.assigned_to && filters.assigned_to.trim()) {
    const needle = filters.assigned_to.trim().toLowerCase();
    const assignee = asObj(fields.assignee ?? p.assignee);
    const candidates = [
      firstStr(assignee.displayName),
      firstStr(assignee.emailAddress),
      firstStr(assignee.accountId),
      firstStr(assignee.name),
      firstStr(p.assignee_name, p.assignee_email),
    ]
      .filter(Boolean)
      .map((c) => c.toLowerCase());
    if (!candidates.some((c) => c === needle || c.includes(needle))) return false;
  }
  return true;
}

function normalizeJiraEvent(log: ComposioRawTriggerLog, toolkitName: string): InboxSuperIncomingEvent {
  const p = log.payload;
  const issue = asObj(p.issue);
  const fields = asObj(issue.fields ?? p.fields);
  const key = firstStr(issue.key, p.key, p.issue_key);
  const summary = firstStr(fields.summary, p.summary, p.title) || humanTriggerLabel(log.trigger_slug, "jira");
  const status = firstStr(asObj(fields.status).name, p.status);
  const actor = firstStr(
    asObj(p.user).displayName,
    asObj(fields.assignee).displayName,
    asObj(fields.reporter).displayName,
    p.author,
  );
  const snippet = firstStr(asObj(p.comment).body, fields.description, p.description);
  const url = safeExternalUrl(p.browseUrl ?? p.url ?? issue.url ?? p.html_url);
  const itemId = firstStr(key, issue.id, p.id, log.id);

  const titlePlain = sanitizePlainText(key ? `${key}: ${summary}` : summary, TITLE_MAX);
  const headerParts = [`**${escapeComposioMarkdown(toolkitName, 40)}**`];
  if (key) headerParts.push(escapeComposioMarkdown(key, 32));
  if (status) headerParts.push(escapeComposioMarkdown(status, 40));
  if (actor) headerParts.push(escapeComposioMarkdown(actor, 60));

  const lines = [headerParts.join(" · "), ""];
  const escapedSummary = escapeComposioMarkdown(summary, TITLE_MAX);
  lines.push(url ? `[${escapedSummary}](${url})` : `**${escapedSummary}**`);
  if (snippet && snippet !== summary) {
    lines.push("", quoteUntrustedSnippet(snippet));
  }

  const projectObj = asObj(fields.project);
  const projectKey = firstStr(projectObj.key, p.project_key, key.includes("-") ? key.split("-")[0] : "");
  const projectName = firstStr(projectObj.name, p.project_name, projectKey);

  return {
    source: "jira",
    toolkit: "jira",
    toolkit_name: toolkitName,
    external_key: `composio:jira:${sanitizePlainText(itemId, 64)}`,
    version: sanitizePlainText(`${firstStr(fields.updated, p.updated, log.timestamp)}:${log.id}`, 96),
    title: titlePlain,
    body: lines.join("\n"),
    ...(actor ? { author: sanitizePlainText(actor, 80) } : {}),
    ...(url ? { url } : {}),
    occurred_at: log.timestamp,
    reason: log.trigger_slug.toLowerCase(),
    ...(projectKey
      ? {
          entity_key: `composio:jira:project:${sanitizePlainText(projectKey.toLowerCase(), 48)}`,
          entity_label: sanitizePlainText(projectName || projectKey, 80),
        }
      : {}),
  };
}

/** Extract a stable customer/organization/contact/calendar/account entity for `grouping: "per_entity"`. */
function extractGenericEntity(log: ComposioRawTriggerLog): { entity_key: string; entity_label: string } | null {
  const p = log.payload;
  const obj = asObj(p.object);
  const dataObj = asObj(asObj(p.data).object);
  const ticket = asObj(p.ticket);
  const record = Object.keys(dataObj).length > 0 ? dataObj : Object.keys(obj).length > 0 ? obj : Object.keys(ticket).length > 0 ? ticket : p;
  const slug = sanitizePlainText(log.toolkit_slug, 48).toLowerCase();

  // 1. Customer (Stripe payments/disputes/subscriptions, billing, e-commerce, support)
  const custObj = asObj(record.customer ?? p.customer);
  const billingObj = asObj(record.billing_details ?? p.billing_details);
  const customerId = firstId(
    record.customer_id,
    typeof record.customer === "string" || typeof record.customer === "number" ? record.customer : "",
    custObj.id,
    p.customer_id,
    typeof p.customer === "string" || typeof p.customer === "number" ? p.customer : "",
  );
  const customerName = firstStr(
    record.customer_name,
    custObj.name,
    billingObj.name,
    p.customer_name,
  );
  const customerEmail = firstStr(
    record.customer_email,
    custObj.email,
    billingObj.email,
    record.receipt_email,
    p.customer_email,
  );
  if (customerId || customerEmail || customerName) {
    const keyPart = customerId || customerEmail || customerName;
    const label = customerName || customerEmail || customerId;
    return {
      entity_key: `composio:${slug}:customer:${stableEntityPart(keyPart)}`,
      entity_label: sanitizePlainText(label, 80),
    };
  }

  // 2. Organization / Company / Account (Zendesk, HubSpot, Salesforce, Intercom, CRM)
  const orgObj = asObj(record.organization ?? p.organization ?? record.company ?? p.company ?? record.account ?? p.account);
  const orgId = firstId(
    record.organization_id,
    p.organization_id,
    record.company_id,
    p.company_id,
    record.account_id,
    p.account_id,
    orgObj.id,
  );
  const orgName = firstStr(
    record.organization_name,
    p.organization_name,
    record.company_name,
    p.company_name,
    record.account_name,
    p.account_name,
    orgObj.name,
    orgObj.domain,
  );
  if (orgId || orgName) {
    const keyPart = orgId || orgName;
    return {
      entity_key: `composio:${slug}:org:${stableEntityPart(keyPart)}`,
      entity_label: sanitizePlainText(orgName || orgId, 80),
    };
  }

  // 3. Requester / Contact / Lead / Client (Zendesk, Intercom, HubSpot, Freshdesk)
  const contactObj = asObj(record.requester ?? p.requester ?? record.contact ?? p.contact ?? record.lead ?? p.lead ?? record.client ?? p.client);
  const contactId = firstId(
    record.requester_id,
    p.requester_id,
    record.contact_id,
    p.contact_id,
    contactObj.id,
  );
  const contactName = firstStr(
    record.requester_name,
    p.requester_name,
    record.contact_name,
    p.contact_name,
    contactObj.name,
    contactObj.full_name,
  );
  const contactEmail = firstStr(
    record.requester_email,
    p.requester_email,
    record.contact_email,
    p.contact_email,
    contactObj.email,
  );
  if (contactId || contactEmail || contactName) {
    const keyPart = contactId || contactEmail || contactName;
    return {
      entity_key: `composio:${slug}:contact:${stableEntityPart(keyPart)}`,
      entity_label: sanitizePlainText(contactName || contactEmail || contactId, 80),
    };
  }

  // 4. Calendar / Organizer (Google Calendar, Outlook Calendar)
  const organizerObj = asObj(record.organizer ?? p.organizer ?? record.creator ?? p.creator);
  const calendarId = firstId(record.calendar_id, record.calendarId, p.calendar_id, p.calendarId);
  const calendarName = firstStr(record.calendar_name, record.calendarName, p.calendar_name, p.calendarName);
  const organizerName = firstStr(organizerObj.displayName, organizerObj.name, organizerObj.email);
  if (calendarId || calendarName || organizerName) {
    const keyPart = firstId(calendarId, organizerObj.email, calendarName, organizerName);
    return {
      entity_key: `composio:${slug}:calendar:${stableEntityPart(keyPart)}`,
      entity_label: sanitizePlainText(calendarName || organizerName || calendarId, 80),
    };
  }

  // 5. Project / Workspace / Team / Repository fallback
  const containerObj = asObj(record.project ?? p.project ?? record.team ?? p.team ?? record.workspace ?? p.workspace ?? record.repository ?? p.repository);
  const containerId = firstId(
    record.project_key,
    record.project_id,
    p.project_key,
    p.project_id,
    record.team_id,
    p.team_id,
    record.workspace_id,
    p.workspace_id,
    containerObj.key,
    containerObj.id,
  );
  const containerName = firstStr(
    record.project_name,
    p.project_name,
    record.team_name,
    p.team_name,
    record.workspace_name,
    p.workspace_name,
    containerObj.name,
    containerObj.full_name,
  );
  if (containerId || containerName) {
    const keyPart = containerId || containerName;
    return {
      entity_key: `composio:${slug}:scope:${stableEntityPart(keyPart)}`,
      entity_label: sanitizePlainText(containerName || containerId, 80),
    };
  }

  return null;
}

const SCOPE_CONFIG_KEY_RE = /(?:calendar|view|channel|project|team|account|org|organization|workspace|board|queue|repo)/i;

function triggerConfigHasScope(config?: Record<string, unknown>): boolean {
  if (!config) return false;
  for (const [k, v] of Object.entries(config)) {
    if (!SCOPE_CONFIG_KEY_RE.test(k)) continue;
    if (typeof v === "string" && v.trim()) return true;
    if (typeof v === "number" && Number.isFinite(v)) return true;
    if (Array.isArray(v) && v.length > 0) return true;
  }
  return false;
}

function scopeCandidatesForToolkit(toolkit: string, log: ComposioRawTriggerLog): string[] {
  const p = log.payload;
  const obj = asObj(p.object);
  const ticket = asObj(p.ticket);
  const issue = asObj(p.issue);
  const fields = asObj(issue.fields ?? p.fields);

  let raw: string[];
  switch (toolkit.trim().toLowerCase()) {
    case "googlecalendar":
      raw = [
        firstId(p.calendar_id, p.calendarId, obj.calendar_id),
        firstStr(p.calendar_name, p.calendarName, obj.calendar_name),
      ];
      break;
    case "zendesk":
      raw = [
        firstId(p.view_id, p.viewId, obj.view_id, ticket.view_id),
        firstStr(p.view_name, p.viewName, obj.view_name, ticket.view_name),
      ];
      break;
    case "slack":
      raw = [
        firstId(p.channel, p.channel_id, asObj(p.channel).id),
        firstStr(p.channel_name, asObj(p.channel).name).replace(/^#/, ""),
      ];
      break;
    case "jira":
      raw = [
        firstId(p.project_key, p.project_id, asObj(fields.project).key, asObj(fields.project).id, asObj(p.project).key, asObj(p.project).id),
        firstStr(p.project_name, asObj(fields.project).name, asObj(p.project).name),
      ];
      break;
    case "linear":
      raw = [
        firstId(p.team_id, p.team_key, asObj(issue.team).id, asObj(issue.team).key, asObj(p.team).id, asObj(p.team).key),
        firstStr(p.team_name, asObj(issue.team).name, asObj(p.team).name),
      ];
      break;
    case "stripe":
      raw = [firstId(p.account_id, p.account, obj.account_id, obj.account)];
      break;
    default:
      raw = [
        firstId(p.calendar_id, p.calendarId, obj.calendar_id),
        firstStr(p.calendar_name, p.calendarName, obj.calendar_name),
        firstId(p.view_id, p.viewId, obj.view_id, ticket.view_id),
        firstStr(p.view_name, p.viewName, obj.view_name, ticket.view_name),
        firstId(p.channel, p.channel_id, asObj(p.channel).id),
        firstStr(p.channel_name, asObj(p.channel).name).replace(/^#/, ""),
        firstId(p.project_key, p.project_id, asObj(fields.project).key, asObj(fields.project).id, asObj(p.project).key, asObj(p.project).id),
        firstStr(p.project_name, asObj(fields.project).name, asObj(p.project).name),
        firstId(p.team_id, p.team_key, asObj(issue.team).id, asObj(issue.team).key, asObj(p.team).id, asObj(p.team).key),
        firstStr(p.team_name, asObj(issue.team).name, asObj(p.team).name),
        firstId(p.account_id, p.account, obj.account_id, obj.account),
        firstId(p.organization_id, asObj(p.organization).id, ticket.organization_id),
        firstStr(p.organization_name, asObj(p.organization).name),
        firstId(p.workspace_id, asObj(p.workspace).id),
        firstStr(p.workspace_name, asObj(p.workspace).name),
        firstId(p.board_id, p.queue_id),
        firstStr(p.repository, p.repo),
      ];
      break;
  }
  return raw.map((c) => c.trim().toLowerCase()).filter(Boolean);
}

/**
 * Client-side scope matching for `filters.scope_values` (calendars, views, channels, projects, teams, accounts).
 * - Handles both string and numeric IDs (e.g. Zendesk `view_id: 101`).
 * - Skips client-side filtering when `trigger.config` already scopes the trigger server-side at Composio.
 * - Lets events through when the upstream webhook payload carries no scope field for this toolkit (so apps
 *   whose payloads omit e.g. `view_id` never silently drop every event).
 */
function matchesScopeValues(log: ComposioRawTriggerLog, trigger: InboxSuperComposioTrigger): boolean {
  const scopeValues = trigger.filters?.scope_values;
  if (!scopeValues || scopeValues.length === 0) return true;
  if (triggerConfigHasScope(trigger.config)) return true;
  const allowed = new Set(scopeValues.map((v) => v.trim().replace(/^#/, "").toLowerCase()).filter(Boolean));
  if (allowed.size === 0) return true;

  const payloadCandidates = scopeCandidatesForToolkit(trigger.toolkit, log);
  if (payloadCandidates.length === 0) {
    return true;
  }

  const allCandidates = log.connected_account_id
    ? [...payloadCandidates, log.connected_account_id.trim().toLowerCase()]
    : payloadCandidates;
  return allCandidates.some((c) => allowed.has(c));
}

/** Generic "Any App" normalizer handling every Composio toolkit cleanly and safely. */
function normalizeGenericComposioEvent(log: ComposioRawTriggerLog, toolkitName: string): InboxSuperIncomingEvent {
  const p = log.payload;
  const obj = asObj(p.object);
  const triggerLabel = humanTriggerLabel(log.trigger_slug, log.toolkit_slug);
  const rawTitle =
    firstStr(
      p.title,
      p.subject,
      p.summary,
      p.name,
      p.headline,
      obj.name,
      obj.description,
      p.event_type,
      p.type,
    ) || `${toolkitName}: ${triggerLabel}`;
  const snippet = firstStr(p.description, p.body, p.text, p.snippet, p.message, obj.description);
  const actor = firstStr(
    p.author,
    p.sender,
    p.user_name,
    p.actor,
    p.from,
    p.customer_email,
    obj.customer_email,
    asObj(p.user).name,
    asObj(p.creator).name,
  );
  const url = safeExternalUrl(
    p.url ?? p.html_url ?? p.permalink ?? p.web_url ?? p.link ?? p.dashboard_url ?? obj.url,
  );
  const itemId = firstStr(p.id, p.event_id, p.identifier, p.key, p.object_id, obj.id, log.id);
  const entity = extractGenericEntity(log);

  const titlePlain = sanitizePlainText(rawTitle, TITLE_MAX);
  const headerParts = [`**${escapeComposioMarkdown(toolkitName, 40)}**`, escapeComposioMarkdown(triggerLabel, 60)];
  if (actor) headerParts.push(escapeComposioMarkdown(actor, 60));

  const lines = [headerParts.join(" · "), ""];
  const escapedTitle = escapeComposioMarkdown(titlePlain, TITLE_MAX);
  lines.push(url ? `[${escapedTitle}](${url})` : `**${escapedTitle}**`);
  if (snippet && sanitizePlainText(snippet, TITLE_MAX) !== titlePlain) {
    lines.push("", quoteUntrustedSnippet(snippet));
  }

  return {
    source: sourceForToolkit(log.toolkit_slug),
    toolkit: log.toolkit_slug,
    toolkit_name: toolkitName,
    external_key: `composio:${sanitizePlainText(log.toolkit_slug, 48)}:${sanitizePlainText(itemId, 64)}`,
    version: sanitizePlainText(`${log.id}:${log.timestamp}`, 96),
    title: titlePlain,
    body: lines.join("\n"),
    ...(actor ? { author: sanitizePlainText(actor, 80) } : {}),
    ...(url ? { url } : {}),
    occurred_at: log.timestamp,
    reason: log.trigger_slug.toLowerCase(),
    ...(entity ? entity : {}),
  };
}

/** Normalize one raw Composio trigger log item (polished for Slack/Linear/Gmail/Jira, generic for any other app). */
export function normalizeComposioEvent(log: ComposioRawTriggerLog, explicitToolkitName?: string): InboxSuperIncomingEvent {
  const toolkitName = displayNameForToolkit(log.toolkit_slug, explicitToolkitName);
  switch (log.toolkit_slug) {
    case "slack":
      return normalizeSlackEvent(log, toolkitName);
    case "linear":
      return normalizeLinearEvent(log, toolkitName);
    case "gmail":
      return normalizeGmailEvent(log, toolkitName);
    case "jira":
      return normalizeJiraEvent(log, toolkitName);
    default:
      return normalizeGenericComposioEvent(log, toolkitName);
  }
}

/** Verify a trigger log belongs to this computer's Composio `user_id` or active connected accounts. */
function matchesEventScope(log: ComposioRawTriggerLog, scope: ComposioEventScope): boolean {
  if (log.user_id && log.user_id !== scope.userId) return false;
  if (log.connected_account_id && scope.activeAccountIds && !scope.activeAccountIds.has(log.connected_account_id)) {
    return false;
  }
  const userMatches = log.user_id === scope.userId;
  const accountMatches = Boolean(log.connected_account_id && scope.activeAccountIds?.has(log.connected_account_id));
  return userMatches || accountMatches;
}

/** Filter and normalize shared Composio trigger logs for one Super Thread's `kind: "composio"` trigger. */
export function filterComposioEvents(
  logs: readonly ComposioRawTriggerLog[],
  trigger: InboxSuperComposioTrigger,
  scope?: ComposioEventScope,
): InboxSuperIncomingEvent[] {
  const targetToolkit = trigger.toolkit.trim().toLowerCase();
  const allowedSlugs = new Set(trigger.triggers.map((s) => s.trim().toLowerCase()).filter(Boolean));
  const out: InboxSuperIncomingEvent[] = [];

  for (const log of logs) {
    if (scope && !matchesEventScope(log, scope)) continue;
    if (log.toolkit_slug.toLowerCase() !== targetToolkit) continue;
    if (allowedSlugs.size > 0 && !allowedSlugs.has(log.trigger_slug.toLowerCase())) continue;

    if (targetToolkit === "slack" && !matchesSlackFilters(log, trigger.filters)) continue;
    if (targetToolkit === "linear" && !matchesLinearFilters(log, trigger.filters)) continue;
    if (targetToolkit === "gmail" && !matchesGmailFilters(log, trigger.filters)) continue;
    if (targetToolkit === "jira" && !matchesJiraFilters(log, trigger.filters)) continue;
    if (!matchesScopeValues(log, trigger)) continue;

    out.push(normalizeComposioEvent(log, trigger.toolkit_name));
  }

  out.sort((a, b) => a.occurred_at.localeCompare(b.occurred_at));
  return out;
}

// ---------------------------------------------------------------------------
// Composio HTTPS API client + local persisted state (`composio-state.json`)
// ---------------------------------------------------------------------------

function ensurePrivateDir(dir: string): void {
  if (existsSync(dir)) return;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    // Ignore on platforms without POSIX chmod.
  }
}

function writeAtomicPrivate(path: string, content: string): void {
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  writeFileSync(tmp, content, { encoding: "utf8", mode: 0o600 });
  try {
    chmodSync(tmp, 0o600);
  } catch {
    // Ignore on platforms without POSIX chmod.
  }
  renameSync(tmp, path);
}

/** Stream a response body up to `maxBytes` while honoring `signal` so a slow body never hangs polling. */
async function readResponseBytesBounded(
  res: Response,
  maxBytes = MAX_RESPONSE_BYTES,
  signal?: AbortSignal,
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; reason: "too_large" | "aborted" | "read_error" }> {
  const clHeader = res.headers.get("Content-Length");
  if (clHeader) {
    const cl = Number.parseInt(clHeader, 10);
    if (Number.isFinite(cl) && cl > maxBytes) return { ok: false, reason: "too_large" };
  }
  if (signal?.aborted) return { ok: false, reason: "aborted" };
  if (!res.body) {
    try {
      const buf = new Uint8Array(await res.arrayBuffer());
      return buf.byteLength > maxBytes ? { ok: false, reason: "too_large" } : { ok: true, bytes: buf };
    } catch {
      return { ok: false, reason: signal?.aborted ? "aborted" : "read_error" };
    }
  }
  const reader = res.body.getReader();
  const onAbort = () => {
    void reader.cancel().catch(() => {});
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      if (signal?.aborted) {
        await reader.cancel().catch(() => {});
        return { ok: false, reason: "aborted" };
      }
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false, reason: "too_large" };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, reason: signal?.aborted ? "aborted" : "read_error" };
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, bytes: merged };
}

async function readResponseTextBounded(
  res: Response,
  maxBytes = MAX_RESPONSE_BYTES,
  signal?: AbortSignal,
): Promise<{ ok: true; text: string } | { ok: false; reason: "too_large" | "aborted" | "read_error" }> {
  const bytesRes = await readResponseBytesBounded(res, maxBytes, signal);
  if (!bytesRes.ok) return bytesRes;
  return { ok: true, text: new TextDecoder("utf-8").decode(bytesRes.bytes) };
}

function writeAtomicBinaryPrivate(path: string, bytes: Uint8Array): void {
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  writeFileSync(tmp, bytes, { mode: 0o600 });
  try {
    chmodSync(tmp, 0o600);
  } catch {
    // Ignore on platforms without POSIX chmod.
  }
  renameSync(tmp, path);
}

interface ReadOnlyScopeFetcher {
  /** Strictly allowlisted read-only Composio tool slug. */
  toolSlug: string;
  label: string;
  /** Dot-paths or keys to inspect for an array of rows under the unwrapped execute payload. */
  listPaths?: readonly string[];
  /** For single-object responses (e.g. account retrieval), optional nested object key. */
  singleObjectKey?: string;
  /** Dot-paths or keys to extract the option value (string or finite number). */
  idKeys: readonly string[];
  /** Dot-paths or keys to extract the display label. */
  labelKeys: readonly string[];
  /** Dot-paths or keys to extract an optional secondary detail string. */
  detailKeys?: readonly string[];
  /** Optional prefix ensured on labels (e.g. `#` for chat channels). */
  labelPrefix?: string;
  /** Optional boolean field marking the default option. */
  defaultFlagKey?: string;
  defaultDetail?: string;
  /** Optional boolean field distinguishing Private vs Public items. */
  privateFlagKey?: string;
  /** When true on a single-object response, mark the option as default. */
  singleIsDefault?: boolean;
}

function getNestedValue(obj: Record<string, unknown>, path: string): unknown {
  if (!path.includes(".")) return obj[path];
  let cur: unknown = obj;
  for (const part of path.split(".")) {
    if (!cur || typeof cur !== "object" || Array.isArray(cur)) return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

function unwrapExecuteData(payload: unknown): Record<string, unknown> {
  const root = asObj(payload);
  const data = asObj(root.data);
  if (Object.keys(data).length > 0) {
    const inner = asObj(data.response_data ?? data.data ?? data.result);
    return Object.keys(inner).length > 0 ? inner : data;
  }
  const respData = asObj(root.response_data ?? root.result);
  return Object.keys(respData).length > 0 ? respData : root;
}

function resolveOptionRows(payload: unknown, spec: ReadOnlyScopeFetcher): unknown[] {
  if (Array.isArray(payload)) return payload;
  const obj = unwrapExecuteData(payload);
  for (const path of spec.listPaths ?? []) {
    const val = getNestedValue(obj, path);
    if (Array.isArray(val)) return val;
  }
  if (spec.singleObjectKey !== undefined) {
    const nested = spec.singleObjectKey ? asObj(getNestedValue(obj, spec.singleObjectKey)) : {};
    const target = Object.keys(nested).length > 0 ? nested : obj;
    return Object.keys(target).length > 0 ? [target] : [];
  }
  return [];
}

function cleanScopeOptions(raw: InboxComposioScopeOption[]): InboxComposioScopeOption[] {
  const seen = new Set<string>();
  const out: InboxComposioScopeOption[] = [];
  for (const item of raw) {
    if (out.length >= MAX_SCOPE_OPTIONS) break;
    const value = sanitizePlainText(item.value, 120);
    const label = sanitizePlainText(item.label, 120);
    if (!value || !label || seen.has(value)) continue;
    seen.add(value);
    const detail = item.detail ? sanitizePlainText(item.detail, 80) : "";
    out.push({
      value,
      label,
      ...(detail ? { detail } : {}),
      ...(item.is_default ? { is_default: true } : {}),
    });
  }
  return out;
}

function extractScopeOptions(payload: unknown, spec: ReadOnlyScopeFetcher): InboxComposioScopeOption[] {
  const rows = resolveOptionRows(payload, spec);
  const raw: InboxComposioScopeOption[] = [];
  for (const entry of rows) {
    const row = asObj(entry);
    const id = firstId(...spec.idKeys.map((k) => getNestedValue(row, k)));
    const rawLabel = firstStr(...spec.labelKeys.map((k) => getNestedValue(row, k)), id);
    const value = id || rawLabel;
    if (!value) continue;
    const cleanedLabel = spec.labelPrefix ? rawLabel.replace(new RegExp(`^${spec.labelPrefix}+`), "") : rawLabel;
    const label = spec.labelPrefix && cleanedLabel ? `${spec.labelPrefix}${cleanedLabel}` : cleanedLabel || value;

    const isDefault = Boolean((spec.defaultFlagKey && row[spec.defaultFlagKey] === true) || spec.singleIsDefault);
    let detail = "";
    if (isDefault && spec.defaultDetail) {
      detail = spec.defaultDetail;
    } else if (spec.privateFlagKey) {
      detail = row[spec.privateFlagKey] === true ? "Private" : "Public";
    } else if (spec.detailKeys && spec.detailKeys.length > 0) {
      const candidate = firstStr(...spec.detailKeys.map((k) => getNestedValue(row, k)));
      if (candidate && candidate !== label) detail = candidate;
    }
    raw.push({
      value,
      label,
      ...(detail ? { detail } : {}),
      ...(isDefault ? { is_default: true } : {}),
    });
  }
  return cleanScopeOptions(raw);
}

/**
 * Strictly allowlisted read-only Composio actions for populating per-app scope pickers
 * (never executes arbitrary or mutating tools). `config_key` is derived from Composio's
 * live trigger `config_schema` rather than guessed here.
 */
const READ_ONLY_SCOPE_FETCHERS: Readonly<Record<string, ReadOnlyScopeFetcher>> = {
  googlecalendar: {
    toolSlug: "GOOGLECALENDAR_LIST_CALENDARS",
    label: "Calendar",
    listPaths: ["items", "calendars", "data"],
    idKeys: ["id", "calendarId"],
    labelKeys: ["summaryOverride", "summary", "name"],
    detailKeys: ["accessRole"],
    defaultFlagKey: "primary",
    defaultDetail: "Primary",
  },
  zendesk: {
    toolSlug: "ZENDESK_LIST_VIEWS",
    label: "View",
    listPaths: ["views", "items", "data"],
    idKeys: ["id"],
    labelKeys: ["title", "name"],
    detailKeys: ["description"],
  },
  slack: {
    toolSlug: "SLACK_LIST_ALL_CHANNELS",
    label: "Channel",
    listPaths: ["channels", "items", "data"],
    idKeys: ["id", "channel_id"],
    labelKeys: ["name"],
    labelPrefix: "#",
    privateFlagKey: "is_private",
  },
  jira: {
    toolSlug: "JIRA_GET_ALL_PROJECTS",
    label: "Project",
    listPaths: ["values", "projects", "items", "data"],
    idKeys: ["key", "id"],
    labelKeys: ["name"],
    detailKeys: ["key"],
  },
  linear: {
    toolSlug: "LINEAR_LIST_LINEAR_TEAMS",
    label: "Team",
    listPaths: ["teams.nodes", "teams", "nodes", "items", "data"],
    idKeys: ["key", "id"],
    labelKeys: ["name"],
    detailKeys: ["key"],
  },
  stripe: {
    toolSlug: "STRIPE_RETRIEVE_ACCOUNT",
    label: "Account",
    singleObjectKey: "account",
    idKeys: ["id"],
    labelKeys: ["settings.dashboard.display_name", "business_profile.name", "email"],
    singleIsDefault: true,
  },
};

export function createComposioClient(options: {
  dataDir: string;
  apiKey: () => Promise<string | null> | string | null;
  fetchImpl?: ComposioFetch;
  apiBase?: string;
  now?: () => number;
}) {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const apiBase = (options.apiBase ?? DEFAULT_COMPOSIO_API_BASE).replace(/\/+$/, "");
  const now = options.now ?? Date.now;
  const stateDir = join(options.dataDir, "inbox", "super");
  const statePath = join(stateDir, "composio-state.json");
  const logosDir = join(stateDir, "logos");

  let persisted: PersistedComposioState | null = null;
  let toolkitsCache: { at: number; items: InboxComposioToolkit[] } | null = null;
  const triggersCache = new Map<string, { at: number; items: InboxComposioTriggerType[] }>();
  const optionsCache = new Map<string, { at: number; data: InboxComposioToolkitOptions }>();

  const loadState = (): PersistedComposioState => {
    if (persisted) return persisted;
    if (existsSync(statePath)) {
      try {
        const parsed = JSON.parse(readFileSync(statePath, "utf8")) as Partial<PersistedComposioState>;
        if (parsed && typeof parsed === "object" && typeof parsed.user_id === "string" && parsed.user_id.trim()) {
          persisted = {
            user_id: parsed.user_id.trim(),
            trigger_instances:
              parsed.trigger_instances && typeof parsed.trigger_instances === "object" && !Array.isArray(parsed.trigger_instances)
                ? parsed.trigger_instances
                : {},
            pending_delete_trigger_ids: Array.isArray(parsed.pending_delete_trigger_ids)
              ? [...new Set(parsed.pending_delete_trigger_ids.filter((id): id is string => typeof id === "string" && id.trim().length > 0))]
              : [],
            seen_log_ids: Array.isArray(parsed.seen_log_ids)
              ? parsed.seen_log_ids.filter((id): id is string => typeof id === "string").slice(-MAX_SEEN_LOG_IDS)
              : [],
            backlog_cursor:
              parsed.backlog_cursor &&
              typeof parsed.backlog_cursor === "object" &&
              typeof parsed.backlog_cursor.cursor === "string" &&
              parsed.backlog_cursor.cursor.trim() &&
              typeof parsed.backlog_cursor.high_water_iso === "string"
                ? {
                    cursor: parsed.backlog_cursor.cursor.trim(),
                    high_water_iso: parsed.backlog_cursor.high_water_iso,
                    ...(Number.isFinite(parsed.backlog_cursor.floor_ms) ? { floor_ms: parsed.backlog_cursor.floor_ms } : {}),
                  }
                : null,
          };
          return persisted;
        }
      } catch {
        // Recover cleanly from corrupt state file.
      }
    }
    persisted = {
      user_id: `plannotator_${randomBytes(8).toString("hex")}`,
      trigger_instances: {},
      pending_delete_trigger_ids: [],
      seen_log_ids: [],
    };
    ensurePrivateDir(stateDir);
    writeAtomicPrivate(statePath, `${JSON.stringify(persisted, null, 2)}\n`);
    return persisted;
  };

  const saveState = (): void => {
    if (!persisted) return;
    ensurePrivateDir(stateDir);
    writeAtomicPrivate(statePath, `${JSON.stringify(persisted, null, 2)}\n`);
  };

  const isTriggerIdShared = (triggerId: string, excludingSuperId?: string): boolean => {
    const st = loadState();
    for (const [sid, list] of Object.entries(st.trigger_instances)) {
      if (sid === excludingSuperId) continue;
      if (list.some((b) => b.trigger_id === triggerId)) return true;
    }
    return false;
  };

  const requestJson = async (
    method: "GET" | "POST" | "PATCH" | "DELETE",
    pathAndQuery: string,
    body?: unknown,
    timeoutMs = FETCH_TIMEOUT_MS,
  ): Promise<ComposioCallResult<unknown>> => {
    let key: string | null;
    try {
      key = await options.apiKey();
    } catch (error) {
      return {
        ok: false,
        errorCode: "vault_locked",
        error: error instanceof Error ? error.message : "Could not read Composio API key from your secret store.",
      };
    }
    if (!key) {
      return {
        ok: false,
        errorCode: "key_missing",
        error: "Add your Composio API key to connect apps.",
      };
    }

    const headers: Record<string, string> = {
      Accept: "application/json",
      "x-api-key": key,
      "User-Agent": "plannotator-inbox",
    };
    let serialized: string | undefined;
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      serialized = JSON.stringify(body);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res: Response;
    let bounded: { ok: true; text: string } | { ok: false; reason: "too_large" | "aborted" | "read_error" };
    try {
      res = await fetchImpl(`${apiBase}${pathAndQuery}`, {
        method,
        headers,
        ...(serialized !== undefined ? { body: serialized } : {}),
        redirect: "manual",
        signal: controller.signal,
      });
      if (res.status >= 300 && res.status < 400) {
        return {
          ok: false,
          errorCode: "redirect",
          error: `Composio returned unexpected redirect (${res.status}).`,
        };
      }
      bounded = await readResponseTextBounded(res, MAX_RESPONSE_BYTES, controller.signal);
    } catch (error) {
      return {
        ok: false,
        errorCode: "network",
        error: `Composio request failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    } finally {
      clearTimeout(timer);
    }

    if (!bounded.ok) {
      if (bounded.reason === "too_large") {
        return {
          ok: false,
          errorCode: "response_too_large",
          error: "Composio returned a response that was too large.",
        };
      }
      return {
        ok: false,
        errorCode: "network",
        error: bounded.reason === "aborted" ? "Composio request timed out while reading the response." : "Composio response read failed.",
      };
    }

    let parsed: unknown = null;
    if (bounded.text.trim()) {
      try {
        parsed = JSON.parse(bounded.text);
      } catch {
        if (res.ok) {
          return {
            ok: false,
            errorCode: "bad_json",
            error: "Composio returned unreadable JSON.",
          };
        }
      }
    }

    if (!res.ok) {
      const errObj = asObj(parsed);
      const errMsg = firstStr(errObj.message, errObj.error, asObj(errObj.error).message);

      if (res.status === 401) {
        return {
          ok: false,
          httpStatus: res.status,
          unauthorized: true,
          errorCode: "key_rejected",
          error: "Composio API key was rejected (401). Check or replace your key.",
        };
      }
      if (res.status === 402 || (res.status === 403 && /quota|limit|plan|billing|credits/i.test(errMsg))) {
        return {
          ok: false,
          httpStatus: res.status,
          quotaExceeded: true,
          errorCode: "quota_exceeded",
          error: "Composio usage limit reached. Check your Composio plan or billing.",
        };
      }
      if (res.status === 429) {
        const retryAfterSeconds = clampRetryAfterSeconds(res.headers.get("Retry-After"), 60);
        return {
          ok: false,
          httpStatus: res.status,
          rateLimited: true,
          retryAfterSeconds,
          errorCode: "rate_limited",
          error: `Composio rate limit reached (429). Retry in ${retryAfterSeconds}s.`,
        };
      }
      if (res.status === 403) {
        return {
          ok: false,
          httpStatus: res.status,
          errorCode: "forbidden",
          error: "Composio denied access (403). Check your project permissions.",
        };
      }
      return {
        ok: false,
        httpStatus: res.status,
        errorCode: "http_error",
        error: errMsg
          ? `Composio returned HTTP ${res.status}: ${sanitizePlainText(errMsg, 140)}`
          : `Composio returned HTTP ${res.status}.`,
      };
    }

    return { ok: true, data: parsed };
  };

  const listConnectedAccounts = async (toolkit?: string): Promise<ComposioCallResult<InboxComposioAccount[]>> => {
    const userId = loadState().user_id;
    const params = new URLSearchParams({ user_ids: userId });
    if (toolkit && toolkit.trim()) params.set("toolkit_slugs", toolkit.trim().toLowerCase());
    const res = await requestJson("GET", `/api/v3/connected_accounts?${params.toString()}`);
    if (!res.ok) return res as ComposioCallResult<InboxComposioAccount[]>;
    const root = asObj(res.data);
    const list = Array.isArray(res.data)
      ? res.data
      : Array.isArray(root.items)
        ? root.items
        : Array.isArray(root.data)
          ? root.data
          : null;
    if (!list) {
      return { ok: false, errorCode: "bad_shape", error: "Composio returned an unexpected connected accounts shape." };
    }
    const accounts: InboxComposioAccount[] = [];
    for (const entry of list) {
      const row = asObj(entry);
      const id = firstStr(row.id, row.nanoid);
      const tk = firstStr(asObj(row.toolkit).slug, row.toolkit_slug, row.appName, row.app_name).toLowerCase();
      if (!id || !tk) continue;
      const status = sanitizePlainText(firstStr(row.status) || "UNKNOWN", 32).toUpperCase();
      const connectionState = classifyComposioAccountStatus(status);
      const accountLabel = extractComposioAccountLabel(row, tk);
      accounts.push({
        id: sanitizePlainText(id, 120),
        toolkit: sanitizePlainText(tk, 64),
        status,
        connection_state: connectionState,
        ...(accountLabel ? { account_label: accountLabel } : {}),
        created_at: firstStr(row.created_at, row.createdAt) || null,
      });
    }
    return { ok: true, data: accounts };
  };

  const listToolkits = async (
    opts: {
      q?: string;
      limit?: number;
      fresh?: boolean;
      activeToolkits?: ReadonlySet<string>;
      expiredToolkits?: ReadonlySet<string>;
      accountLabels?: ReadonlyMap<string, string>;
    } = {},
  ): Promise<ComposioCallResult<InboxComposioToolkit[]>> => {
    let activeSet = opts.activeToolkits;
    let expiredSet = opts.expiredToolkits;
    let labelMap = opts.accountLabels;
    if (!activeSet) {
      const accountsRes = await listConnectedAccounts();
      if (!accountsRes.ok && (accountsRes.unauthorized || accountsRes.errorCode === "key_missing")) {
        return accountsRes as unknown as ComposioCallResult<InboxComposioToolkit[]>;
      }
      const rows = accountsRes.ok ? accountsRes.data ?? [] : [];
      const nextActive = new Set<string>();
      const nextExpired = new Set<string>();
      const nextLabels = new Map<string, string>();
      for (const acc of rows) {
        const slug = acc.toolkit.toLowerCase();
        const state = acc.connection_state ?? classifyComposioAccountStatus(acc.status);
        if (state === "connected") {
          nextActive.add(slug);
          if (acc.account_label) nextLabels.set(slug, acc.account_label);
        } else if (state === "expired") {
          nextExpired.add(slug);
          if (acc.account_label && !nextLabels.has(slug)) nextLabels.set(slug, acc.account_label);
        }
      }
      activeSet = nextActive;
      expiredSet = nextExpired;
      labelMap = nextLabels;
    }
    const resolvedExpired = expiredSet ?? new Set<string>();
    const resolvedLabels = labelMap ?? new Map<string, string>();

    let base: InboxComposioToolkit[];
    if (!opts.fresh && toolkitsCache && now() - toolkitsCache.at < CATALOG_TTL_MS) {
      base = toolkitsCache.items;
    } else {
      const res = await requestJson("GET", "/api/v3/toolkits?limit=500");
      if (!res.ok) return res as ComposioCallResult<InboxComposioToolkit[]>;
      const root = asObj(res.data);
      const list = Array.isArray(res.data)
        ? res.data
        : Array.isArray(root.items)
          ? root.items
          : Array.isArray(root.data)
            ? root.data
            : null;
      if (!list) {
        return { ok: false, errorCode: "bad_shape", error: "Composio returned an unexpected toolkits catalog shape." };
      }
      const collected: InboxComposioToolkit[] = [];
      for (const entry of list) {
        const row = asObj(entry);
        const meta = asObj(row.meta);
        const slug = firstStr(row.slug, row.key).toLowerCase();
        if (!slug) continue;
        const triggersCount =
          typeof meta.triggers_count === "number"
            ? meta.triggers_count
            : typeof row.triggers_count === "number"
              ? row.triggers_count
              : 0;
        if (triggersCount <= 0) continue;
        const logo = safeExternalUrl(meta.logo ?? row.logo);
        const desc = firstStr(meta.description, row.description);
        collected.push({
          slug: sanitizePlainText(slug, 64),
          name: displayNameForToolkit(slug, firstStr(row.name)),
          ...(desc ? { description: sanitizePlainText(desc, 160) } : {}),
          ...(logo ? { logo } : {}),
          triggers_count: triggersCount,
          connected: false,
          connection_state: "not_connected",
          polished: POLISHED_COMPOSIO_TOOLKITS.has(slug),
        });
      }
      collected.sort((a, b) => {
        if (a.polished !== b.polished) return a.polished ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
      toolkitsCache = { at: now(), items: collected };
      base = collected;
    }

    const q = (opts.q ?? "").trim().toLowerCase();
    const limit = Math.max(1, Math.min(200, opts.limit ?? 60));
    const filtered = base
      .map((tk) => {
        const connected = activeSet!.has(tk.slug);
        const connectionState: InboxComposioConnectionState = connected
          ? "connected"
          : resolvedExpired.has(tk.slug)
            ? "expired"
            : "not_connected";
        const label = resolvedLabels.get(tk.slug);
        return {
          ...tk,
          connected,
          connection_state: connectionState,
          ...(label ? { account_label: label } : {}),
        };
      })
      .filter((tk) => {
        if (!q) return true;
        return (
          tk.slug.includes(q) ||
          tk.name.toLowerCase().includes(q) ||
          (tk.description ? tk.description.toLowerCase().includes(q) : false)
        );
      })
      .slice(0, limit);

    return { ok: true, data: filtered };
  };

  const listTriggerTypes = async (toolkit: string, fresh = false): Promise<ComposioCallResult<InboxComposioTriggerType[]>> => {
    const slug = toolkit.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(slug)) {
      return { ok: false, errorCode: "invalid_toolkit", error: "Invalid toolkit slug." };
    }
    const cached = triggersCache.get(slug);
    if (!fresh && cached && now() - cached.at < CATALOG_TTL_MS) {
      return { ok: true, data: cached.items };
    }
    const res = await requestJson("GET", `/api/v3.1/triggers_types?toolkit_slugs=${encodeURIComponent(slug)}`);
    if (!res.ok) return res as ComposioCallResult<InboxComposioTriggerType[]>;
    const root = asObj(res.data);
    const list = Array.isArray(res.data)
      ? res.data
      : Array.isArray(root.items)
        ? root.items
        : Array.isArray(root.data)
          ? root.data
          : null;
    if (!list) {
      return { ok: false, errorCode: "bad_shape", error: "Composio returned an unexpected trigger types shape." };
    }
    const items: InboxComposioTriggerType[] = [];
    for (const entry of list) {
      const row = asObj(entry);
      const triggerSlug = firstStr(row.slug, row.name);
      if (!triggerSlug) continue;
      const desc = firstStr(row.description);
      const configSchema = asObj(row.config);
      const configFields = parseTriggerConfigFields(configSchema);
      items.push({
        slug: sanitizePlainText(triggerSlug, 120),
        name: sanitizePlainText(firstStr(row.name) || humanTriggerLabel(triggerSlug, slug), 120),
        ...(desc ? { description: sanitizePlainText(desc, 220) } : {}),
        toolkit: slug,
        ...(Object.keys(configSchema).length > 0 ? { config_schema: configSchema } : {}),
        ...(configFields.length > 0 ? { config_fields: configFields } : {}),
      });
    }
    triggersCache.set(slug, { at: now(), items });
    return { ok: true, data: items };
  };

  const resolveScopeConfigKey = async (slug: string): Promise<string | undefined> => {
    const triggersRes = await listTriggerTypes(slug);
    if (!triggersRes.ok || !triggersRes.data || triggersRes.data.length === 0) return undefined;
    const fields = mergeTriggerConfigFields(triggersRes.data);
    return fields.find((f) => SCOPE_CONFIG_KEY_RE.test(f.key))?.key;
  };

  /**
   * Fetch live selectable scope options (calendars, views, channels, projects, teams, Stripe account)
   * using strictly allowlisted read-only Composio actions. Cached 15 minutes per `(toolkit, accountId)`.
   * Apps without a read-only fetcher return `{ supported: false, options: [], error: null }` gracefully.
   */
  const listToolkitScopeOptions = async (
    toolkit: string,
    account: InboxComposioAccount | null,
    opts: { fresh?: boolean; expired?: boolean } = {},
  ): Promise<ComposioCallResult<InboxComposioToolkitOptions>> => {
    const slug = toolkit.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(slug)) {
      return { ok: false, errorCode: "invalid_toolkit", error: "Invalid toolkit slug." };
    }
    const fetcher = READ_ONLY_SCOPE_FETCHERS[slug];
    if (!fetcher) {
      return {
        ok: true,
        data: {
          toolkit: slug,
          label: "Scope",
          options: [],
          supported: false,
          error: null,
          error_code: null,
        },
      };
    }
    const appLabel = displayNameForToolkit(slug);
    if (!account) {
      const expired = Boolean(opts.expired);
      return {
        ok: true,
        data: {
          toolkit: slug,
          label: fetcher.label,
          options: [],
          supported: true,
          error: expired
            ? `Your ${appLabel} connection expired. Reconnect ${appLabel} to load options.`
            : `Connect ${appLabel} to load options.`,
          error_code: expired ? "connection_expired" : "not_connected",
        },
      };
    }

    const cacheKey = `${slug}:${account.id}`;
    const cached = optionsCache.get(cacheKey);
    if (!opts.fresh && cached && now() - cached.at < CATALOG_TTL_MS) {
      return { ok: true, data: cached.data };
    }

    const configKey = await resolveScopeConfigKey(slug);
    const res = await requestJson(
      "POST",
      `/api/v3/tools/execute/${encodeURIComponent(fetcher.toolSlug)}`,
      {
        connected_account_id: account.id,
        user_id: loadState().user_id,
        arguments: {},
      },
      OPTIONS_FETCH_TIMEOUT_MS,
    );
    if (!res.ok) {
      return {
        ok: true,
        data: {
          toolkit: slug,
          label: fetcher.label,
          ...(configKey ? { config_key: configKey } : {}),
          options: [],
          supported: true,
          error: res.error ?? `Could not load ${fetcher.label.toLowerCase()} options from ${appLabel}.`,
          error_code: res.errorCode ?? "http_error",
        },
      };
    }

    // Composio v3 `/tools/execute` can return HTTP 200 with `{ successful: false, error: "..." }`.
    // Surface that as an uncached `execute_failed` error instead of caching an empty success for 15 minutes.
    const execRoot = asObj(res.data);
    const execFailed =
      execRoot.successful === false ||
      execRoot.success === false ||
      (typeof execRoot.error === "string" && execRoot.error.trim().length > 0 && Object.keys(asObj(execRoot.data)).length === 0);
    if (execFailed) {
      const rawErr = firstStr(execRoot.error, execRoot.message, asObj(execRoot.data).error);
      return {
        ok: true,
        data: {
          toolkit: slug,
          label: fetcher.label,
          ...(configKey ? { config_key: configKey } : {}),
          options: [],
          supported: true,
          error: rawErr
            ? sanitizePlainText(rawErr, 200)
            : `Could not load ${fetcher.label.toLowerCase()} options from ${appLabel}.`,
          error_code: "execute_failed",
        },
      };
    }

    const extracted = extractScopeOptions(res.data, fetcher);
    // For single-object account fetchers (e.g. Stripe), fall back to the connected account's non-secret label if empty.
    const optionsList =
      extracted.length === 0 && fetcher.singleObjectKey !== undefined && account.account_label
        ? [{ value: account.id, label: account.account_label, is_default: true }]
        : extracted;

    const payload: InboxComposioToolkitOptions = {
      toolkit: slug,
      label: fetcher.label,
      ...(configKey ? { config_key: configKey } : {}),
      options: optionsList,
      supported: true,
      error: null,
      error_code: null,
    };
    optionsCache.set(cacheKey, { at: now(), data: payload });
    return { ok: true, data: payload };
  };

  const ensureManagedAuthConfig = async (slug: string): Promise<ComposioCallResult<string>> => {
    const existing = await requestJson("GET", `/api/v3.1/auth_configs?toolkit_slug=${encodeURIComponent(slug)}`);
    if (!existing.ok) return existing as ComposioCallResult<string>;
    const root = asObj(existing.data);
    const list = Array.isArray(existing.data)
      ? existing.data
      : Array.isArray(root.items)
        ? root.items
        : Array.isArray(root.data)
          ? root.data
          : [];
    for (const entry of list) {
      const row = asObj(entry);
      const id = firstStr(row.id);
      const status = firstStr(row.status).toUpperCase();
      if (id && (!status || status === "ENABLED" || status === "ACTIVE")) {
        return { ok: true, data: id };
      }
    }
    const created = await requestJson("POST", "/api/v3.1/auth_configs", {
      toolkit: { slug },
      auth_config: {
        name: `Plannotator ${displayNameForToolkit(slug)}`,
        type: "use_composio_managed_auth",
      },
    });
    if (!created.ok) return created as ComposioCallResult<string>;
    const cRoot = asObj(created.data);
    const authConfigId = firstStr(asObj(cRoot.auth_config).id, cRoot.id);
    if (!authConfigId) {
      return { ok: false, errorCode: "http_error", error: "Composio did not return an auth config id." };
    }
    return { ok: true, data: authConfigId };
  };

  const createConnectLink = async (toolkit: string, callbackUrl?: string): Promise<ComposioCallResult<InboxComposioConnectLink>> => {
    const slug = toolkit.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(slug)) {
      return { ok: false, errorCode: "invalid_toolkit", error: "Invalid toolkit slug." };
    }
    const authConfig = await ensureManagedAuthConfig(slug);
    if (!authConfig.ok || !authConfig.data) return authConfig as unknown as ComposioCallResult<InboxComposioConnectLink>;

    const safeCb = safeCallbackUrl(callbackUrl);
    const linkRes = await requestJson("POST", "/api/v3/connected_accounts/link", {
      auth_config_id: authConfig.data,
      user_id: loadState().user_id,
      ...(safeCb ? { callback_url: safeCb } : {}),
    });
    if (!linkRes.ok) return linkRes as ComposioCallResult<InboxComposioConnectLink>;
    const root = asObj(linkRes.data);
    const url = safeExternalUrl(root.redirect_url ?? root.redirectUrl ?? root.url);
    if (!url) {
      return { ok: false, errorCode: "http_error", error: "Composio returned an invalid connect link." };
    }
    return {
      ok: true,
      data: {
        url,
        connected_account_id: firstStr(root.connected_account_id, root.connectedAccountId) || null,
        expires_at: firstStr(root.expires_at, root.expiresAt) || null,
        toolkit: slug,
      },
    };
  };

  /** Retry deleting any remote trigger ids queued while offline; removes each only after Composio confirms (or 404). */
  const flushPendingTriggerDeletes = async (): Promise<void> => {
    const st = loadState();
    if (st.pending_delete_trigger_ids.length === 0) return;
    const stillPending: string[] = [];
    for (const triggerId of st.pending_delete_trigger_ids) {
      if (isTriggerIdShared(triggerId)) continue;
      const res = await requestJson("DELETE", `/api/v3.1/trigger_instances/manage/${encodeURIComponent(triggerId)}`);
      // Confirmed deleted, or already gone (404): drop from pending queue.
      const alreadyGone = !res.ok && res.errorCode === "http_error" && /\bHTTP 404\b/.test(res.error ?? "");
      if (res.ok || alreadyGone) continue;
      stillPending.push(triggerId);
    }
    st.pending_delete_trigger_ids = stillPending;
    saveState();
  };

  const queueTriggerDeletes = async (triggerIds: Iterable<string>, excludingSuperId?: string): Promise<void> => {
    const st = loadState();
    const pendingSet = new Set(st.pending_delete_trigger_ids);
    for (const triggerId of triggerIds) {
      if (isTriggerIdShared(triggerId, excludingSuperId)) continue;
      pendingSet.add(triggerId);
    }
    st.pending_delete_trigger_ids = [...pendingSet];
    saveState();
    await flushPendingTriggerDeletes();
  };

  const removeTriggerInstances = async (superThreadId: string): Promise<void> => {
    const st = loadState();
    const existing = st.trigger_instances[superThreadId];
    if (!existing || existing.length === 0) return;
    delete st.trigger_instances[superThreadId];
    await queueTriggerDeletes(
      existing.map((b) => b.trigger_id),
      superThreadId,
    );
  };

  const removeTriggerInstancesForAccount = async (accountId: string): Promise<void> => {
    const st = loadState();
    const toDelete = new Set<string>();
    let changed = false;
    for (const [sid, bindings] of Object.entries(st.trigger_instances)) {
      const keep = bindings.filter((b) => {
        if (b.connected_account_id === accountId) {
          toDelete.add(b.trigger_id);
          changed = true;
          return false;
        }
        return true;
      });
      if (keep.length === 0) delete st.trigger_instances[sid];
      else st.trigger_instances[sid] = keep;
    }
    if (changed) saveState();
    if (toDelete.size > 0) await queueTriggerDeletes(toDelete);
  };

  const disconnectAccount = async (accountId: string): Promise<ComposioCallResult<{ disconnected: true }>> => {
    const clean = accountId.trim();
    if (!/^[A-Za-z0-9_-]{2,120}$/.test(clean)) {
      return { ok: false, errorCode: "http_error", error: "Invalid connected account id." };
    }
    // Clean up remote triggers bound to this connected account before removing it.
    await removeTriggerInstancesForAccount(clean);
    const res = await requestJson("DELETE", `/api/v3/connected_accounts/${encodeURIComponent(clean)}`);
    if (!res.ok) return res as ComposioCallResult<{ disconnected: true }>;
    return { ok: true, data: { disconnected: true } };
  };

  const ensureTriggerInstances = async (
    superThreadId: string,
    trigger: InboxSuperComposioTrigger,
    connectedAccountId: string,
    force = false,
    /** "inactive": deleted or switched off; "stale": its trigger config changed. Either drops this upsert's bindings. */
    threadState?: () => "current" | "inactive" | "stale",
  ): Promise<ComposioCallResult<TriggerInstanceBinding[]>> => {
    const st = loadState();
    const existing = st.trigger_instances[superThreadId] ?? [];
    const existingBySlug = new Map(existing.map((b) => [b.trigger_slug.toLowerCase(), b]));
    const nextBindings: TriggerInstanceBinding[] = [];
    const newlyCreatedIds: string[] = [];
    const gone = (): "inactive" | "stale" | null => {
      const state = threadState?.() ?? "current";
      return state === "current" ? null : state;
    };

    /** Saves partial bindings; returns why it saved none when the thread is gone. */
    const persistBindings = async (bindings: TriggerInstanceBinding[]): Promise<"inactive" | "stale" | null> => {
      const why = gone();
      if (why) {
        // Thread was deleted, switched off or edited while upserts were in flight: queue newly created triggers for cleanup.
        if (newlyCreatedIds.length > 0) await queueTriggerDeletes(newlyCreatedIds, superThreadId);
        return why;
      }
      if (bindings.length === 0) return null;
      const current = st.trigger_instances[superThreadId] ?? [];
      const bySlug = new Map<string, TriggerInstanceBinding>();
      for (const b of current) bySlug.set(b.trigger_slug.toLowerCase(), b);
      for (const b of bindings) bySlug.set(b.trigger_slug.toLowerCase(), b);
      const merged = [...bySlug.values()];
      const activeIds = new Set(merged.map((b) => b.trigger_id));
      st.pending_delete_trigger_ids = st.pending_delete_trigger_ids.filter((id) => !activeIds.has(id));
      st.trigger_instances[superThreadId] = merged;
      saveState();
      return null;
    };

    for (const slug of trigger.triggers) {
      const prev = existingBySlug.get(slug.toLowerCase());
      if (!force && prev && prev.connected_account_id === connectedAccountId) {
        nextBindings.push(prev);
        continue;
      }
      const res = await requestJson("POST", `/api/v3.1/trigger_instances/${encodeURIComponent(slug)}/upsert`, {
        connected_account_id: connectedAccountId,
        trigger_config: trigger.config ?? {},
        user_id: st.user_id,
      });
      if (!res.ok) {
        // Save any triggers already created before failing so nothing is orphaned at Composio.
        const why = await persistBindings(nextBindings);
        if (why) return { ok: false, errorCode: why };
        return res as ComposioCallResult<TriggerInstanceBinding[]>;
      }
      const root = asObj(res.data);
      const triggerId = firstStr(root.trigger_id, root.triggerId, root.id, asObj(root.data).trigger_id);
      if (!triggerId) {
        const why = await persistBindings(nextBindings);
        if (why) return { ok: false, errorCode: why };
        return {
          ok: false,
          errorCode: "bad_shape",
          error: `Composio did not return a trigger id when subscribing to ${slug}.`,
        };
      }
      newlyCreatedIds.push(triggerId);
      nextBindings.push({
        trigger_slug: slug,
        trigger_id: triggerId,
        toolkit: trigger.toolkit.toLowerCase(),
        connected_account_id: connectedAccountId,
      });
    }

    const goneNow = gone();
    if (goneNow) {
      if (newlyCreatedIds.length > 0) await queueTriggerDeletes(newlyCreatedIds, superThreadId);
      return { ok: false, errorCode: goneNow };
    }
    const activeIds = new Set(nextBindings.map((b) => b.trigger_id));
    const replacedIds = existing
      .map((b) => b.trigger_id)
      .filter((id) => id && !activeIds.has(id));
    st.pending_delete_trigger_ids = st.pending_delete_trigger_ids.filter((id) => !activeIds.has(id));
    st.trigger_instances[superThreadId] = nextBindings;
    saveState();
    if (replacedIds.length > 0) {
      await queueTriggerDeletes(replacedIds, superThreadId);
    }
    return { ok: true, data: nextBindings };
  };

  /**
   * Fetch and cache one Composio app's logo locally so the Inbox renders it from `'self'`
   * without loosening CSP. Size-capped (64 KB), `redirect: "manual"`, strict image MIME check,
   * and rejects SVGs containing script/event handlers.
   */
  const fetchToolkitLogo = async (toolkit: string): Promise<{ bytes: Uint8Array; contentType: string } | null> => {
    const slug = toolkit.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(slug)) return null;

    // 1. Check local disk cache first (zero network, works offline).
    for (const [ext, mime] of Object.entries(EXT_TO_MIME)) {
      const cachedPath = join(logosDir, `${slug}.${ext}`);
      if (existsSync(cachedPath)) {
        try {
          const buf = readFileSync(cachedPath);
          if (buf.byteLength > 0 && buf.byteLength <= MAX_LOGO_BYTES) {
            return { bytes: new Uint8Array(buf), contentType: mime };
          }
        } catch {
          // Fall through to re-fetch if unreadable.
        }
      }
    }

    // 2. Look up logo URL from cached toolkits catalog (fetching catalog once if needed).
    let logoUrl = toolkitsCache?.items.find((tk) => tk.slug === slug)?.logo;
    if (!logoUrl && !toolkitsCache) {
      const catalog = await listToolkits({ q: slug, limit: 20, activeToolkits: new Set() });
      if (catalog.ok && catalog.data) logoUrl = catalog.data.find((tk) => tk.slug === slug)?.logo;
    }
    // Strictly restrict logo fetches to Composio's own hosts (`composio.dev`, `*.composio.dev`).
    const safeUrl = safeComposioLogoUrl(logoUrl);
    if (!safeUrl) return null;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), LOGO_FETCH_TIMEOUT_MS);
    let res: Response;
    let bounded: { ok: true; bytes: Uint8Array } | { ok: false; reason: "too_large" | "aborted" | "read_error" };
    try {
      res = await fetchImpl(safeUrl, {
        method: "GET",
        headers: { Accept: "image/png,image/webp,image/jpeg,image/gif,image/svg+xml", "User-Agent": "plannotator-inbox" },
        redirect: "manual",
        signal: controller.signal,
      });
      if (!res.ok) return null;
      bounded = await readResponseBytesBounded(res, MAX_LOGO_BYTES, controller.signal);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }

    if (!bounded.ok || bounded.bytes.byteLength === 0) return null;
    const rawMime = (res.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
    const ext = LOGO_TYPES[rawMime];
    if (!ext) return null;
    if (ext === "svg") {
      const text = new TextDecoder("utf-8").decode(bounded.bytes);
      if (UNSAFE_SVG_RE.test(text)) return null;
    }

    try {
      ensurePrivateDir(logosDir);
      writeAtomicBinaryPrivate(join(logosDir, `${slug}.${ext}`), bounded.bytes);
    } catch {
      // Serve bytes even if disk cache write failed.
    }
    return { bytes: bounded.bytes, contentType: rawMime };
  };

  /**
   * Pull trigger logs across up to `maxPages` pages (default 3), stopping immediately on a
   * short page so normal polls cost exactly 1 API call.
   * Note: `POST /api/v3/internal/trigger/logs` is the provisional desktop-pull endpoint;
   * isolated here so it can swap cleanly once Composio confirms their official pull/stream API.
   * Unrecognized response shapes return `bad_shape` (never silent empty success).
   */
  const fetchTriggerLogs = async (params: {
    fromMs?: number;
    cursor?: string;
    limit?: number;
    maxPages?: number;
    requestedPollSeconds?: number;
    /** Drop items older than this and stop paging at the first page that reaches below it. */
    floorMs?: number;
  }): Promise<ComposioTriggerLogsResult> => {
    const pollIntervalSeconds = computeComposioPollSeconds(params.requestedPollSeconds);
    const maxPages = Math.max(1, Math.min(MAX_LOG_PAGES, params.maxPages ?? MAX_LOG_PAGES));
    const pageLimit = Math.max(1, Math.min(100, params.limit ?? 100));
    const userId = loadState().user_id;

    const collected: ComposioRawTriggerLog[] = [];
    const pageSeenIds = new Set<string>();
    let cursor = params.cursor;
    let lastNextCursor: string | undefined;
    let truncated = false;

    for (let page = 0; page < maxPages; page++) {
      const body: Record<string, unknown> = {
        limit: pageLimit,
        user_id: userId,
      };
      if (cursor) body.cursor = cursor;
      if (page === 0 && typeof params.fromMs === "number" && Number.isFinite(params.fromMs) && params.fromMs > 0) {
        body.from = params.fromMs;
      }

      const res = await requestJson("POST", "/api/v3/internal/trigger/logs", body);
      if (!res.ok) {
        return {
          ok: false,
          items: [],
          pollIntervalSeconds: res.retryAfterSeconds ?? pollIntervalSeconds,
          unauthorized: res.unauthorized,
          quotaExceeded: res.quotaExceeded,
          rateLimited: res.rateLimited,
          retryAfterSeconds: res.retryAfterSeconds,
          httpStatus: res.httpStatus,
          errorCode: res.errorCode,
          error: res.error,
        };
      }

      const parsed = parseComposioTriggerLogs(res.data, new Date(now()).toISOString());
      if (!parsed.recognized) {
        return {
          ok: false,
          items: [],
          pollIntervalSeconds,
          errorCode: "bad_shape",
          error: "Composio returned an unexpected trigger logs shape.",
        };
      }

      const floor = params.floorMs;
      let belowFloor = false;
      for (const item of parsed.items) {
        if (floor !== undefined && Date.parse(item.timestamp) < floor) {
          belowFloor = true;
          continue;
        }
        if (pageSeenIds.has(item.id)) continue;
        pageSeenIds.add(item.id);
        collected.push(item);
      }

      // Stop paging on a short page, when no new cursor is returned (keeps normal polls to 1 call), or once a
      // page reaches below the floor; keep paging across full pages even if a page contained already-seen overlap items.
      if (belowFloor) {
        lastNextCursor = undefined;
        break;
      }
      if (parsed.items.length < pageLimit || !parsed.nextCursor || parsed.nextCursor === cursor) {
        lastNextCursor = parsed.nextCursor;
        break;
      }
      cursor = parsed.nextCursor;
      lastNextCursor = parsed.nextCursor;
      if (page === maxPages - 1) truncated = true;
    }

    return {
      ok: true,
      items: collected,
      nextCursor: lastNextCursor,
      ...(truncated ? { truncated: true } : {}),
      pollIntervalSeconds,
    };
  };

  return {
    userId: () => loadState().user_id,
    pendingDeleteTriggerIds: () => [...loadState().pending_delete_trigger_ids],
    seenLogIds: () => new Set(loadState().seen_log_ids),
    backlogCursor: (): ComposioBacklogCursor | null => {
      const b = loadState().backlog_cursor;
      return b ? { ...b } : null;
    },
    setBacklogCursor(backlog: ComposioBacklogCursor | null): void {
      const st = loadState();
      st.backlog_cursor = backlog
        ? {
            cursor: backlog.cursor,
            high_water_iso: backlog.high_water_iso,
            ...(Number.isFinite(backlog.floor_ms) ? { floor_ms: backlog.floor_ms } : {}),
          }
        : null;
      saveState();
    },
    markLogIdsSeen(ids: readonly string[]): void {
      if (ids.length === 0) return;
      const st = loadState();
      const set = new Set(st.seen_log_ids);
      for (const id of ids) {
        set.delete(id);
        set.add(id);
      }
      st.seen_log_ids = [...set].slice(-MAX_SEEN_LOG_IDS);
      saveState();
    },
    invalidateCaches(): void {
      toolkitsCache = null;
      triggersCache.clear();
      optionsCache.clear();
    },
    listConnectedAccounts,
    listToolkits,
    listTriggerTypes,
    listToolkitScopeOptions,
    createConnectLink,
    disconnectAccount,
    ensureTriggerInstances,
    removeTriggerInstances,
    removeTriggerInstancesForAccount,
    flushPendingTriggerDeletes,
    fetchToolkitLogo,
    fetchTriggerLogs,
  };
}

export type ComposioClient = ReturnType<typeof createComposioClient>;
