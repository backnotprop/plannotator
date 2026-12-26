/**
 * The Composio apps a super thread can watch (main's back end, packages/server/inbox-super-composio.ts): the app list,
 * one app's triggers (what "Listen for" offers), its logo (same-origin, disk-cached by the server) and its Connect
 * link. Read only while the dialog shows; never on a list refresh.
 */
import type { InboxComposioToolkit, InboxComposioTriggerType } from '@plannotator/core/inbox-types';
import { get, post } from '../api';
import { inboxUrl } from '../inboxUrl';
import { superHereUrl } from './superWhere';

const enc = encodeURIComponent;

const readToolkits = async (limit: number, q: string, fresh: boolean) => {
  const query = new URLSearchParams({ limit: String(limit), ...(q.trim() ? { q: q.trim() } : {}), ...(fresh ? { fresh: '1' } : {}) });
  const answer = await get<{ toolkits?: InboxComposioToolkit[]; error?: string | null; error_code?: string | null }>(superHereUrl('/sources/composio/toolkits', String(query)));
  return { apps: Array.isArray(answer.toolkits) ? answer.toolkits : [], code: answer.error_code ?? null, error: answer.error ?? null };
};

/** The apps, connected first (`q`: "Any app"'s search, by name; `fresh`: past the server's cache, as Composio says now). */
export const readComposioApps = async (limit = 6, q = '', fresh = false): Promise<InboxComposioToolkit[]> => (await readToolkits(limit, q, fresh)).apps;

/** "Add an app"'s search: the apps, and with none from Composio, its code and words for why. */
export const searchComposioApps = (limit: number, q: string) => readToolkits(limit, q, false);

/**
 * The dialog's first read: the apps, and whether to offer the key row (Composio answered nothing). `problem`: with a
 * key saved, the server's words for what is wrong (refused, over its limit, the secret store locked, unreachable).
 */
export const readComposioStart = async (limit: number): Promise<{ apps: InboxComposioToolkit[]; needsKey: boolean; problem: string | null }> => {
  const { apps, code, error } = await readToolkits(limit, '', false);
  return { apps, needsKey: code !== null, problem: code && code !== 'key_missing' ? error : null };
};

/** Save the Composio key (the Inbox's secret store), or remove it with null. */
export const saveComposioKey = (key: string | null) => post<unknown>(inboxUrl('/super/sources/composio/key'), { key });

export const readComposioTriggers = async (slug: string): Promise<InboxComposioTriggerType[]> => {
  const answer = await get<{ triggers?: InboxComposioTriggerType[] }>(superHereUrl(`/sources/composio/toolkits/${enc(slug)}/triggers`));
  return Array.isArray(answer.triggers) ? answer.triggers : [];
};

/** From the computer the open dialog is about: another computer's apps are its own (none known here: the letter tile). */
export const composioLogoUrl = (slug: string): string => superHereUrl(`/sources/composio/toolkits/${enc(slug)}/logo`);

/** Composio's hosted sign-in for the app, opened in a new tab. */
export const connectComposioApp = (slug: string) => post<{ url: string }>(superHereUrl(`/sources/composio/connect/${enc(slug)}`), {});
