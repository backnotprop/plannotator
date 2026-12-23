import { inboxHostName, inboxWordsMessage, type InboxRuleSavedBy } from '@plannotator/core/inbox-types';
import { get, inboxApi } from './api';
import { inboxUrl, rememberLocal, rememberMachine } from './inboxUrl';
import { givenName, type AgentNames } from './agents/agentNames';
import type { InboxDecided as Decided } from '../shared/inbox/decided';
import type { InboxCoordinator } from '../shared/inbox/coordinator-types';

export interface HistoryPage {
  decided: Decided[];
  rules: InboxRuleSavedBy[];
  more: boolean;
  away: string[];
}

export type AgentDecision =
  | Decided
  | (Pick<Decided, 'id' | 'text' | 'at' | 'agent'> & {
      rule: true;
      thread?: undefined;
      message_id?: undefined;
      project?: undefined;
      machine?: undefined;
      coordinator?: undefined;
    });

export function decisionRows(page: HistoryPage): AgentDecision[] {
  // The current shared list owns a rule. Its source may be on another machine or no longer exist.
  const sources = new Map(page.decided.filter((row) => row.rule).map((row) => [row.text, row]));
  const rules = page.rules.map(({ text, session, host, at }): AgentDecision => {
    const source = sources.get(text);
    if (source && source.agent.session === session && source.at === at) return source;
    return { id: 'rule/' + text, rule: true, text, at, agent: { session, host, name: null } };
  });
  return [...page.decided.filter((row) => !row.rule), ...rules].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

export async function changeDecision(row: Decided, coordinator: InboxCoordinator | undefined, words: string, key: string) {
  let target = row.message_id;
  if (row.coordinator) {
    // The answer in the worker's thread was sent on the person's behalf. Never reply to the worker by mistake.
    if (!coordinator || coordinator.id !== row.coordinator) throw new Error('This coordinator is no longer available.');
    if (coordinator.machine) rememberMachine([coordinator.thread_id], coordinator.machine);
    const { thread } = await inboxApi.thread(coordinator.thread_id);
    const message = inboxWordsMessage(thread.messages, () => false);
    if (!message) throw new Error('This coordinator is no longer available.');
    target = message.id;
  } else if (row.machine) {
    // A linked reply carries the thread cursor. Reading it does not mark the thread read.
    await inboxApi.thread(row.thread.id);
  }
  return inboxApi.reply(target, { words, author_only: true, questions: [], idempotency_key: key });
}

export function decisionName(row: AgentDecision, names: AgentNames): string {
  const { host, session, name } = row.agent;
  return givenName(names, session) || name || inboxHostName(host ?? '') || 'Agent';
}

export async function readAgentDecisions(signal: AbortSignal, before?: string): Promise<HistoryPage> {
  const query = new URLSearchParams({ machines: '1', limit: '200' });
  if (before) query.set('before', before);
  const page = await get<HistoryPage>(inboxUrl('/decided', query.toString()), signal);
  // A deep link can open before the Inbox list, and a thread may already be archived.
  for (const row of page.decided) {
    const ids = [row.thread.id, row.message_id];
    if (row.machine) rememberMachine(ids, row.machine);
    else rememberLocal(ids);
  }
  return page;
}
