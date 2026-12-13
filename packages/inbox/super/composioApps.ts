/**
 * The Composio apps a super thread can watch (main's back end, packages/server/inbox-super-composio.ts): the app list,
 * one app's triggers (what "Listen for" offers), its logo (same-origin, disk-cached by the server) and its Connect
 * link. Read only while the dialog shows; never on a list refresh.
 */
import type { InboxComposioToolkit, InboxComposioTriggerType } from '@plannotator/core/inbox-types';
import { get, post } from '../api';
import { inboxUrl } from '../inboxUrl';

const enc = encodeURIComponent;

const readToolkits = async (limit: number, q: string, fresh: boolean) => {
  const query = new URLSearchParams({ limit: String(limit), ...(q.trim() ? { q: q.trim() } : {}), ...(fresh ? { fresh: '1' } : {}) });
  const answer = await get<{ toolkits?: InboxComposioToolkit[]; error_code?: string | null }>(inboxUrl(`/super/sources/composio/toolkits?${query}`));
  return { apps: Array.isArray(answer.toolkits) ? answer.toolkits : [], code: answer.error_code ?? null };
};

/** The apps, connected first (`q`: "Any app"'s search, by name; `fresh`: past the server's cache, as Composio says now). */
export const readComposioApps = async (limit = 6, q = '', fresh = false): Promise<InboxComposioToolkit[]> => (await readToolkits(limit, q, fresh)).apps;

/** The dialog's first read: the apps, and whether Composio needs a key (none saved, or the saved one refused). */
export const readComposioStart = async (limit: number): Promise<{ apps: InboxComposioToolkit[]; needsKey: boolean }> => {
  const { apps, code } = await readToolkits(limit, '', false);
  return { apps, needsKey: code === 'key_missing' || code === 'key_rejected' };
};

/** Save the Composio key (the Inbox's secret store), or remove it with null. */
export const saveComposioKey = (key: string | null) => post<unknown>(inboxUrl('/super/sources/composio/key'), { key });

export const readComposioTriggers = async (slug: string): Promise<InboxComposioTriggerType[]> => {
  const answer = await get<{ triggers?: InboxComposioTriggerType[] }>(inboxUrl(`/super/sources/composio/toolkits/${enc(slug)}/triggers`));
  return Array.isArray(answer.triggers) ? answer.triggers : [];
};

export const composioLogoUrl = (slug: string): string => inboxUrl(`/super/sources/composio/toolkits/${enc(slug)}/logo`);

/** Composio's hosted sign-in for the app, opened in a new tab. */
export const connectComposioApp = (slug: string) => post<{ url: string }>(inboxUrl(`/super/sources/composio/connect/${enc(slug)}`), {});
