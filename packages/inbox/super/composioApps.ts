/**
 * The Composio apps a super thread can watch (main's back end, packages/server/inbox-super-composio.ts): the app list,
 * one app's triggers (what "Listen for" offers), its logo (same-origin, disk-cached by the server) and its Connect
 * link. Read only while the dialog shows; never on a list refresh.
 */
import type { InboxComposioToolkit, InboxComposioTriggerType } from '@plannotator/core/inbox-types';
import { get, post } from '../api';
import { inboxUrl } from '../inboxUrl';

const enc = encodeURIComponent;

/** The apps, connected first (`q`: "Any app"'s search, by name; `fresh`: past the server's cache, as Composio says now). */
export const readComposioApps = async (limit = 6, q = '', fresh = false): Promise<InboxComposioToolkit[]> => {
  const query = new URLSearchParams({ limit: String(limit), ...(q.trim() ? { q: q.trim() } : {}), ...(fresh ? { fresh: '1' } : {}) });
  const answer = await get<{ toolkits?: InboxComposioToolkit[] }>(inboxUrl(`/super/sources/composio/toolkits?${query}`));
  return Array.isArray(answer.toolkits) ? answer.toolkits : [];
};

export const readComposioTriggers = async (slug: string): Promise<InboxComposioTriggerType[]> => {
  const answer = await get<{ triggers?: InboxComposioTriggerType[] }>(inboxUrl(`/super/sources/composio/toolkits/${enc(slug)}/triggers`));
  return Array.isArray(answer.triggers) ? answer.triggers : [];
};

export const composioLogoUrl = (slug: string): string => inboxUrl(`/super/sources/composio/toolkits/${enc(slug)}/logo`);

/** Composio's hosted sign-in for the app, opened in a new tab. */
export const connectComposioApp = (slug: string) => post<{ url: string }>(inboxUrl(`/super/sources/composio/connect/${enc(slug)}`), {});
