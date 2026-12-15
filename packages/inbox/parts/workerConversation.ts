import type { InboxSubagentView } from '@plannotator/core/inbox-subagents';
import type { InboxMessageWire, InboxThread } from '@plannotator/core/inbox-types';

/** A worker has no private transcript here. Only shared messages, including answers made in the parent conversation. */
export function workerConversation(parent: InboxThread, one: InboxSubagentView) {
  const sent = new Set(parent.messages.filter(m => m.author.kind === 'agent' &&
    m.author.session === one.session && m.author.subagent?.id === one.id).map(m => m.id));
  // A plain reply may happen to point at the last message from a worker. Only a quote, a
  // directed reply or answers all belonging to this worker actually go there (store.subagentOf).
  const answers = new Map<string, boolean>();
  for (const message of parent.messages) {
    for (const question of [...(message.questions ?? []), ...(message.actions ?? [])]) {
      const reply = question.sent_reply_id;
      if (reply) answers.set(reply, sent.has(message.id) && answers.get(reply) !== false);
    }
  }
  const messages = parent.messages.filter(m => {
    if (m.author.kind === 'agent') return sent.has(m.id);
    if (m.for_subagent) return m.for_subagent.id === one.id && (!m.to?.session || m.to.session === one.session);
    return answers.get(m.id) ?? (!!m.quote && sent.has(m.quote.of));
  }).map(m => m.author.kind === 'agent' ? { ...m, author: { ...m.author, subagent: undefined, name: one.name } } : m);

  // Send needs a real message id even before the worker first speaks. This routing anchor is never drawn,
  // and cannot carry any parent questions, files, launch or annotations into the worker's composer.
  let anchor: string | undefined;
  if (!sent.size) {
    const source = parent.messages.find(m => m.author.kind === 'agent' && m.author.session === one.session) ?? parent.messages[0]!;
    anchor = source.id;
    const route: InboxMessageWire = {
      id: source.id, thread_id: parent.thread_id, project_id: source.project_id, created_at: source.created_at,
      author: { kind: 'agent', session: one.session, host: 'claude-code', name: one.name },
      body: '', resolved_at: null, idempotency_key: null, reply_to: null, subject: null, attachments: [],
    };
    messages.unshift(route);
  }
  const thread: InboxThread = { thread_id: parent.thread_id, project: parent.project, subject: one.name,
    thread_name: one.name, resolved_at: null, messages };
  return { thread, anchor };
}

/** The Stop route follows every generation, even through an already-finished child. */
export function workerDescendants(key: string, all: readonly InboxSubagentView[]) {
  const children = new Map<string, InboxSubagentView[]>();
  for (const row of all) {
    if (!row.parent) continue;
    const group = children.get(row.parent) ?? [];
    group.push(row);
    children.set(row.parent, group);
  }
  const seen = new Set([key]);
  const rows: InboxSubagentView[] = [];
  for (const parent of seen) {
    for (const sub of children.get(parent) ?? []) {
      if (seen.has(sub.key)) continue;
      seen.add(sub.key);
      rows.push(sub);
    }
  }
  return rows;
}
