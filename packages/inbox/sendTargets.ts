/**
 * The replies one Send makes (pure, for the tests): the agent messages it
 * answers, and which reply each waiting annotation rides.
 */
import { parseDiagramAnchor } from '@plannotator/core/diagram-anchor';
import { planHoldsFiles } from '@plannotator/ui/components/plan-card/planModel';
import { inboxActionInDraft, inboxTookOverReply, inboxWordsMessage, type InboxAnnotationRecord, type InboxMessageWire, type InboxThread, isAgentAuthor } from '@plannotator/core/inbox-types';

/**
 * One reply of a Send: the message it answers, its picks and the questions it
 * skips, on any of that session's messages (one Send to one session is one
 * reply, approval "inbox-explicit-skip", 2026-10-21). A pick or skip on
 * another message than `message` names it with `message_id`.
 */
export interface SendTarget {
  message: InboxMessageWire;
  questions: { message_id?: string; key: string; revision: number | null }[];
  skip: { message_id?: string; key: string }[];
  /** The action items whose Done or Can't do it waits in the draft (approval "inbox-action-items-in-reply"). */
  actions: { message_id?: string; key: string }[];
}

/**
 * Where each waiting annotation goes (review of #1997): a comment on an agent
 * message's text or attached native diagram goes to the session that wrote that message. One whose
 * message the last reply already reaches (that message, or one its session
 * wrote) rides the last reply with the words, the file and the guide
 * comments; any other rides a reply to its own message, which joins the
 * targets in thread order when it is not one already (a comment never goes
 * to two replies). A note on the person's own message (approval "inbox-annotate-own-and-questions") rides
 * the last reply, with the words: it is about what they said, not an agent's message. Returns the targets and the annotations each carries,
 * keyed by the message the reply answers.
 */
export function routeSendAnnotations(
  thread: InboxThread,
  targets: readonly SendTarget[],
  records: readonly InboxAnnotationRecord[],
): { targets: SendTarget[]; carried: Map<string, InboxAnnotationRecord[]> } {
  const carried = new Map<string, InboxAnnotationRecord[]>();
  const last = targets.at(-1);
  if (!last) return { targets: [...targets], carried };
  const put = (id: string, record: InboxAnnotationRecord) => carried.set(id, [...(carried.get(id) ?? []), record]);
  const extra: SendTarget[] = [];
  for (const record of records) {
    // A comment on a plan's own file (its full plan, a mock) is about the plan: it goes to the plan's session too.
    const onPlanFile = !record.guide && record.attachment_id !== '' && thread.messages.some((m) => m.id === record.message_id && planHoldsFiles(m));
    const aboutSender = !!record.message || onPlanFile || parseDiagramAnchor(record.annotation.diagramAnchor)?.family === 'plannotator-diagram';
    const message = aboutSender ? thread.messages.find((m) => m.id === record.message_id) : undefined;
    if (!message || !isAgentAuthor(message.author) || message.id === last.message.id || sameSession(message, last.message)) {
      put(last.message.id, record);
      continue;
    }
    // A reply already going to that message's session carries it (one reply per session).
    const going = [...targets, ...extra].find((t) => t.message.id === message.id || sameSession(t.message, message));
    if (going) {
      put(going.message.id, record);
      continue;
    }
    extra.push({ message, questions: [], skip: [], actions: [] });
    put(message.id, record);
  }
  if (extra.length === 0) return { targets: [...targets], carried };
  const order = new Map(thread.messages.map((m, index) => [m.id, index]));
  const before = [...targets.slice(0, -1), ...extra].sort((a, b) => (order.get(a.message.id) ?? 0) - (order.get(b.message.id) ?? 0));
  return { targets: [...before, last], carried };
}

/** An annotation for an earlier author can leave the default words recipient with an empty reply. */
/**
 * `plan`: the plan message of a plan card's Start or Send back (plan/usePlanThread.ts). Its session gets a reply even
 * with nothing else for it (a Start with no comment), so the answer always reaches the agent that wrote the plan.
 */
export function routeReplyContents(thread: InboxThread, plain: readonly SendTarget[], records: readonly InboxAnnotationRecord[], hasWordsOrUploads: boolean, plan: InboxMessageWire | null = null) {
  const toPlan = (message: InboxMessageWire) => !!plan && (message.id === plan.id || sameSession(message, plan));
  const order = new Map(thread.messages.map((m, index) => [m.id, index]));
  // Added in thread order before the last target, which keeps the words (the reply they answer never moves).
  const ordered = (list: SendTarget[]) => list.sort((a, b) => (order.get(a.message.id) ?? 0) - (order.get(b.message.id) ?? 0));
  const withPlan = plan && !plain.some((t) => toPlan(t.message)) ? [...ordered([...plain.slice(0, -1), { message: plan, questions: [], skip: [], actions: [] }]), ...plain.slice(-1)] : plain;
  const routed = routeSendAnnotations(thread, withPlan, records);
  const targets = routed.targets.filter(({ message, questions, skip, actions }, index, all) =>
    routed.carried.has(message.id) || questions.length > 0 || skip.length > 0 || actions.length > 0 || toPlan(message) ||
    (hasWordsOrUploads && index === all.length - 1));
  return { targets, carried: routed.carried };
}

/** Two agent messages one session wrote (a message with no session matches none). */
export function sameSession(a: InboxMessageWire, b: InboxMessageWire): boolean {
  if (!isAgentAuthor(a.author) || !isAgentAuthor(b.author)) return false;
  return !!a.author.session && a.author.session === b.author.session && (a.author.host ?? '') === (b.author.host ?? '');
}

/**
 * The replies a Send makes, in thread order: ONE per agent session it answers
 * (approval "inbox-explicit-skip", 2026-10-21), carrying every pick waiting
 * on that session's messages and the questions the person chose to skip
 * (`skip`: ids `<message id>/<key>`, from "Skip them"; empty, the default,
 * skips nothing). A Send never skips on its own. Each reply answers the
 * latest of that session's messages it touches; a message with no session
 * is a reply of its own. The person's words (which ride the last reply) go
 * to the agent that wrote most recently, never to an older asker: when the
 * latest agent message's session has a reply, that reply comes last;
 * otherwise the latest agent message comes last, with nothing of its own.
 * `wordsAt`: the message the words answer instead, when the person aimed the
 * reply at another agent (the recipient pill, approval "inbox-reply-recipient":
 * that agent's latest message).
 */
export function sendTargetsOf(thread: InboxThread, skip: ReadonlySet<string> = new Set(), wordsAt?: InboxMessageWire): SendTarget[] {
  const groups = new Map<string, SendTarget>();
  for (const m of thread.messages) {
    if (!isAgentAuthor(m.author) || (!m.questions?.length && !m.actions?.length)) continue;
    const picks = (m.questions ?? []).filter((q) => q.state === 'picked');
    const skips = (m.questions ?? []).filter((q) => q.state === 'open' && skip.has(`${m.id}/${q.key}`));
    const drafted = (m.actions ?? []).filter((a) => inboxActionInDraft(a));
    if (picks.length === 0 && skips.length === 0 && drafted.length === 0) continue;
    const group = groupKey(m);
    const target = groups.get(group) ?? { message: m, questions: [], skip: [], actions: [] };
    target.questions.push(...picks.map((q) => ({ message_id: m.id, key: q.key, revision: q.answer?.unread?.includes('revision') ? null : q.revision })));
    target.skip.push(...skips.map((q) => ({ message_id: m.id, key: q.key })));
    target.actions.push(...drafted.map((a) => ({ message_id: m.id, key: a.key })));
    // The reply answers the latest message of the session it touches (thread order: the last seen).
    target.message = m;
    groups.set(group, target);
  }
  // Each answer on the reply's own message names no message (the route's default).
  let targets = [...groups.values()].map((t) => ({
    message: t.message,
    questions: t.questions.map((q) => (q.message_id === t.message.id ? { key: q.key, revision: q.revision } : q)),
    skip: t.skip.map((q) => (q.message_id === t.message.id ? { key: q.key } : q)),
    actions: t.actions.map((a) => (a.message_id === t.message.id ? { key: a.key } : a)),
  }));
  if (targets.length > 1) {
    const order = new Map(thread.messages.map((m, index) => [m.id, index]));
    targets.sort((a, b) => (order.get(a.message.id) ?? 0) - (order.get(b.message.id) ?? 0));
  }
  const latest = wordsAt ?? wordsMessage(thread);
  const words = targets.findIndex((t) => t.message.id === latest.id || sameSession(t.message, latest));
  if (words < 0) targets.push({ message: latest, questions: [], skip: [], actions: [] });
  else targets = [...targets.slice(0, words), ...targets.slice(words + 1), targets[words]!];
  return targets;
}

/**
 * The person's reply that holds the thread now because a session that ended was replaced (`took_over`, set by the
 * server), while no agent has written since: that session's latest reply, so moving it or aiming the next one follows.
 * Null otherwise: a reply aimed elsewhere while the asker is live never takes over.
 */
export function tookOverReply(thread: InboxThread): InboxMessageWire | null {
  return inboxTookOverReply(thread.messages);
}

/**
 * The message the person's words answer: the latest agent message (passing
 * over a script's post, `inboxSessionlessSend`, below), except
 * when a session took over from one that ended (`tookOverReply`: that reply,
 * addressed as it is, until an agent writes), and in a thread handed to
 * another session (approval "inbox-tag-handoff"): then the new owner's latest
 * message after the hand-off, else the hand-off reply itself (a reply to it is
 * addressed as it is, to the new owner). So the former owner writing again
 * never takes the person's words back. One rule with Grid's Nudge (core
 * inbox-words-target.ts `inboxWordsMessage`), so a nudge goes where these
 * words would.
 */
export function wordsMessage(thread: InboxThread): InboxMessageWire {
  // A permission prompt's question (launch, `perm:…`) takes only its own answer: the words go to the agent itself.
  // An agent's routine change line is a note, not its words: the person's words go past it. A script's post does
  // not steal the thread (`inboxWordsDefault`, the same rule as the asking session's).
  return inboxWordsMessage(thread.messages, answersItself)!;
}

/** A message whose questions or action items the person answered in the draft (a saved pick, a Done). */
export function answersItself(m: InboxMessageWire): boolean {
  return (m.questions ?? []).some((q) => q.state === 'picked') || (m.actions ?? []).some((a) => inboxActionInDraft(a));
}

/** The reply a message's questions ride: its session's, or its own when it has none. */
function groupKey(m: InboxMessageWire): string {
  return m.author.kind === 'agent' && m.author.session ? `s:${m.author.host ?? ''}\u0000${m.author.session}` : `m:${m.id}`;
}

/** What one reply of a Send carried, for a retry's key (`replyKeysToRenew`). */
export interface SentContents {
  /** The message it answers and what rides it besides answers (words, files, tags, comments), as a string. */
  value: string;
  /** Its picks (`a:<message id>/<key>`) and skips (`s:…`). */
  answers: string[];
}

/**
 * Each reply's `SentContents`, by its key: the message it answers, what the last reply carries besides (`lastOf`:
 * words, files, tags, where the words go, the quote; null on the others), its comments, and a plan card's answer
 * when it carries one (`planOf`), so a retry that now starts or sends back the plan is a new reply.
 */
export function sendContentsOf<P extends { key: string; target: SendTarget; own: readonly { id: string; updated_at: string }[] }>(
  parts: readonly P[],
  lastOf: (part: P) => unknown[] | null,
  planOf: (part: P) => unknown = () => undefined,
): Map<string, SentContents> {
  return new Map(
    parts.map((p) => {
      const plan = planOf(p);
      const value = [p.target.message.id, lastOf(p) ?? [], p.own.map((r) => [r.id, r.updated_at]), ...(plan === undefined ? [] : [plan])];
      return [p.key, { value: JSON.stringify(value), answers: sendTargetAnswerIds(p.target) }];
    }),
  );
}

/** A reply's picks and skips, as `SentContents.answers` lists them. */
export function sendTargetAnswerIds(target: SendTarget): string[] {
  return [
    ...target.questions.map((q) => `a:${q.message_id ?? target.message.id}/${q.key}`),
    ...target.skip.map((q) => `s:${q.message_id ?? target.message.id}/${q.key}`),
    ...target.actions.map((a) => `x:${a.message_id ?? target.message.id}/${a.key}`),
  ];
}

/**
 * The replies of a retried Send that must take a new idempotency key: one
 * whose words, files or comments changed, or that carries a pick or a skip
 * the last try did not (a replay of the old key would answer the old reply
 * and drop the new answer). A pick that went with the last try is sent now
 * and only leaves the list, which keeps the key, so a reply that went with
 * its answer lost is replayed, not written twice.
 */
export function replyKeysToRenew(before: ReadonlyMap<string, SentContents> | null, now: ReadonlyMap<string, SentContents>): string[] {
  if (!before) return [];
  const renew: string[] = [];
  for (const [id, next] of now) {
    const last = before.get(id);
    if (last && (last.value !== next.value || next.answers.some((a) => !last.answers.includes(a)))) renew.push(id);
  }
  return renew;
}

/** The targets with only the answers and action items that were in the draft at the press (`<message id>/<key>`): a Send that waited for its files leaves those made since. Null: all of them. */
export function targetsAtPress(targets: SendTarget[], pressed: readonly string[] | null): SendTarget[] {
  if (!pressed) return targets;
  return targets.map((t) => {
    const ours = (one: { message_id?: string; key: string }) => pressed.includes(`${one.message_id ?? t.message.id}/${one.key}`);
    return { ...t, questions: t.questions.filter(ours), actions: t.actions.filter(ours) };
  });
}
