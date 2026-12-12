/**
 * Client-side scope matching for Composio Super Threads (`filters.scope_values`: calendars, views,
 * channels, projects, teams, accounts).
 *
 * A payload can name its scope in several places and several forms at once (a Linear team id AND its
 * key; a Jira project id AND its key AND its name). The scope option a person picked may be any one of
 * those forms, so every value the payload offers is a candidate, and an event matches when ANY
 * candidate equals a selected value (both sides trimmed, `#` dropped, lowercased).
 */
import type { InboxSuperComposioTrigger } from "@plannotator/core/inbox-types";
import type { ComposioRawTriggerLog } from "./inbox-super-composio";

export const SCOPE_CONFIG_KEY_RE = /(?:calendar|view|channel|project|team|account|org|organization|workspace|board|queue|repo)/i;

function asObj(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** Every non-empty string or finite number among `values`, stringified (numeric ids such as Zendesk `view_id: 101`). */
function allIds(...values: unknown[]): string[] {
  const out: string[] = [];
  for (const v of values) {
    if (typeof v === "string" && v.trim()) out.push(v.trim());
    else if (typeof v === "number" && Number.isFinite(v)) out.push(String(v));
  }
  return out;
}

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

/** Each id, key, name and slug of an object found at a known location (e.g. `issue.team`). */
function objIds(o: Record<string, unknown>): string[] {
  return allIds(o.id, o.key, o.name, o.slug);
}

function calendarCandidates(p: Record<string, unknown>, obj: Record<string, unknown>): string[] {
  return allIds(p.calendar_id, p.calendarId, obj.calendar_id, p.calendar_name, p.calendarName, obj.calendar_name);
}

function viewCandidates(p: Record<string, unknown>, obj: Record<string, unknown>, ticket: Record<string, unknown>): string[] {
  return allIds(p.view_id, p.viewId, obj.view_id, ticket.view_id, p.view_name, p.viewName, obj.view_name, ticket.view_name);
}

function channelCandidates(p: Record<string, unknown>): string[] {
  return [...allIds(p.channel, p.channel_id, p.channel_name), ...objIds(asObj(p.channel))];
}

function projectCandidates(p: Record<string, unknown>, issue: Record<string, unknown>): string[] {
  const fields = asObj(issue.fields ?? p.fields);
  return [
    ...allIds(p.project_key, p.project_id, p.projectKey, p.projectId, p.project_name),
    ...objIds(asObj(fields.project)),
    ...objIds(asObj(p.project)),
  ];
}

function teamCandidates(p: Record<string, unknown>, issue: Record<string, unknown>): string[] {
  const data = asObj(p.data);
  const identifier = allIds(issue.identifier, data.identifier, p.identifier)[0] ?? "";
  return [
    ...allIds(p.team_id, p.team_key, p.teamId, p.teamKey, p.team_name, issue.teamId, data.teamId),
    ...objIds(asObj(issue.team)),
    ...objIds(asObj(data.team)),
    ...objIds(asObj(p.team)),
    // The Linear normalizer reads the team key from an "ENG-123" identifier when no team object is sent.
    ...(identifier.includes("-") ? [identifier.split("-")[0]] : []),
  ];
}

function accountCandidates(p: Record<string, unknown>, obj: Record<string, unknown>): string[] {
  return allIds(p.account_id, p.account, obj.account_id, obj.account);
}

export function scopeCandidatesForToolkit(toolkit: string, log: ComposioRawTriggerLog): string[] {
  const p = log.payload;
  const obj = asObj(p.object);
  const ticket = asObj(p.ticket);
  const issue = asObj(p.issue);

  let raw: string[];
  switch (toolkit.trim().toLowerCase()) {
    case "googlecalendar":
      raw = calendarCandidates(p, obj);
      break;
    case "zendesk":
      raw = viewCandidates(p, obj, ticket);
      break;
    case "slack":
      raw = channelCandidates(p);
      break;
    case "jira":
      raw = projectCandidates(p, issue);
      break;
    case "linear":
      raw = teamCandidates(p, issue);
      break;
    case "stripe":
      raw = accountCandidates(p, obj);
      break;
    default:
      raw = [
        ...calendarCandidates(p, obj),
        ...viewCandidates(p, obj, ticket),
        ...channelCandidates(p),
        ...projectCandidates(p, issue),
        ...teamCandidates(p, issue),
        ...accountCandidates(p, obj),
        ...allIds(p.organization_id, p.organization_name, ticket.organization_id),
        ...objIds(asObj(p.organization)),
        ...allIds(p.workspace_id, p.workspace_name),
        ...objIds(asObj(p.workspace)),
        ...allIds(p.board_id, p.queue_id, p.repository, p.repo),
      ];
      break;
  }
  return [...new Set(raw.map((c) => c.trim().replace(/^#/, "").toLowerCase()).filter(Boolean))];
}

/**
 * - Skips client-side filtering when `trigger.config` already scopes the trigger server-side at Composio.
 * - Keeps an event whose payload carries no scope field at all for this toolkit, so apps whose payloads
 *   omit e.g. `view_id` never silently drop every event.
 * - Otherwise keeps the event when ANY payload candidate (or the connected account id) is a selected value.
 */
export function matchesScopeValues(log: ComposioRawTriggerLog, trigger: InboxSuperComposioTrigger): boolean {
  const scopeValues = trigger.filters?.scope_values;
  if (!scopeValues || scopeValues.length === 0) return true;
  if (triggerConfigHasScope(trigger.config)) return true;
  const allowed = new Set(scopeValues.map((v) => v.trim().replace(/^#/, "").toLowerCase()).filter(Boolean));
  if (allowed.size === 0) return true;

  const payloadCandidates = scopeCandidatesForToolkit(trigger.toolkit, log);
  if (payloadCandidates.length === 0) return true;

  const allCandidates = log.connected_account_id
    ? [...payloadCandidates, log.connected_account_id.trim().toLowerCase()]
    : payloadCandidates;
  return allCandidates.some((c) => allowed.has(c));
}
