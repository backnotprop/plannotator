/**
 * Pure data model for the Inbox Topic Tree view (List, Tree, Growth, and
 * Topic Timeline). Files keep the thread's native Artifacts surface; the model
 * only records which message brought which artifact.
 *
 * Derives branches, reply graph links, explicit decision replacements,
 * fail-closed growth marks, per-message artifact provenance (stable #1..#N
 * fruit numbering even when the same file or link is referenced in multiple
 * messages), and canonical chronological timeline entries directly from an
 * InboxThread payload or a synthetic fixture.
 *
 * Pure: no DOM, no fetch.
 */

import { withoutInboxActionsSection } from '@plannotator/core/inbox-actions';
import { withoutInboxReplyQuoteLead } from '@plannotator/core/inbox-reply-quote';
import { withoutInboxThreadMentions } from '@plannotator/core/inbox-thread-mention';
import {
  displayInboxSubject,
  inboxActionPersonMark,
  inboxAgentName,
  isInboxNote,
  readInboxAttachmentKind,
  type InboxAttachmentState,
  type InboxGuideRef,
  type InboxMessageWire,
  type InboxProjectRepo,
  type InboxThread,
} from '@plannotator/core/inbox-types';
import { splitInboxSkillsBlock } from '@plannotator/core/skill-reference-block';
import { artifactKey, htmlArtifactName, threadArtifacts, type Artifact, type FileArtifact, type GuideArtifact, type HtmlArtifact } from '../artifacts';
import { formatBytes } from '../format';
import { inboxUrl } from '../inboxUrl';
import { splitPullThreadDetails } from '../pulls/threadDetails';
import { withoutElementDetails } from '../replyFeedback';
import { sentActionsOf } from '../thread/sentActions';
import { linksOfBody } from '../threadLinks';

export type TopicViewMode = 'list' | 'tree' | 'growth';

/** The Topic Tree view named in `&topic-view=`; an old or unknown value (the removed `artifacts` workspace included) opens List. */
export const topicViewOf = (raw: string | null): TopicViewMode => (raw === 'tree' || raw === 'growth' ? raw : 'list');

export type TopicMessageStatus = 'open' | 'answered' | 'replaced' | 'message' | 'picked';

export type TopicOutcomeKind = 'landed' | 'abandoned' | 'paused';

export type GrowthMarkKind = 'root' | 'bud' | 'blossom' | 'leaf' | 'fruit' | 'pruned' | 'pause' | 'plain';

export type TopicArtifactCategory = 'image' | 'html' | 'document' | 'link';

export type TopicArtifactRelation = 'attached' | 'linked' | 'uploaded' | 'inline';

export type TopicTimelineKind = 'Message' | 'Question' | 'Answer' | 'Replacement' | 'Artifact';

export const TOPIC_ARTIFACT_CATEGORIES: readonly { id: 'all' | TopicArtifactCategory; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'image', label: 'Images' },
  { id: 'html', label: 'HTML' },
  { id: 'document', label: 'Documents' },
  { id: 'link', label: 'Links' },
];

export const TOPIC_RELATION_LABELS: Readonly<Record<TopicArtifactRelation, string>> = {
  attached: 'Attached',
  linked: 'Linked',
  uploaded: 'Uploaded',
  inline: 'Inline',
};

export const TOPIC_STATUS_LABELS: Readonly<Record<TopicMessageStatus, string>> = {
  open: 'Open',
  answered: 'Answered',
  replaced: 'Replaced',
  message: 'Message',
  picked: 'Picked in draft',
};

export const GROWTH_LABELS: Readonly<Record<GrowthMarkKind, string>> = {
  bud: 'Open question',
  blossom: 'Answered',
  pause: 'Paused',
  leaf: 'Replaced',
  pruned: 'Pruned · Abandoned',
  fruit: 'Artifact',
  plain: 'Message',
  root: 'Topic root',
};

export const TIMELINE_UNKNOWN_TIME = 'Time unrecorded';

const OUTCOME_PREFIXES: Readonly<Record<TopicOutcomeKind, string>> = {
  landed: 'Outcome recorded — Landed: ',
  abandoned: 'Outcome recorded — Abandoned: ',
  paused: 'Workflow recorded — Paused: ',
};

const VALID_RELATIONS = new Set<string>(['attached', 'linked', 'uploaded', 'inline']);
const TIMELINE_KIND_ORDER: readonly TopicTimelineKind[] = ['Message', 'Question', 'Answer', 'Replacement', 'Artifact'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

export interface TopicOutcomeEvidence {
  kind: TopicOutcomeKind;
  line: string;
}

export interface TopicDecisionRecord {
  key: string;
  prompt: string;
  state: 'open' | 'picked' | 'sent' | 'closed' | 'superseded' | 'answered_in_reply';
  askedAt: string | null;
  /** Verified send timestamp (from `sent_reply_id` message `created_at`). Never falls back to draft `picked_at`. */
  answeredAt: string | null;
  supersededById?: string | null;
  supersededAt?: string | null;
}

export interface TopicMessageNode {
  id: string;
  title: string;
  shortDate: string;
  at: string;
  body: string;
  status: TopicMessageStatus;
  parentId: string | null;
  author: string;
  fromPerson: boolean;
  outcomes: readonly TopicOutcomeEvidence[];
  askedAt?: string | null;
  answeredAt?: string | null;
  /** Individual decision/question records when derived from real Inbox messages. */
  decisions?: readonly TopicDecisionRecord[];
}

export interface TopicBranch {
  id: string;
  name: string;
  messageIds: readonly string[];
}

export interface TopicReplacement {
  oldId: string;
  targetId: string;
  branchName: string;
  at: string | null;
}

export interface TopicArtifactItem {
  /** Stable per-reference provenance key (`${sourceMessageId}-${index}`), distinct across duplicate references. */
  key: string;
  /** Stable chronological fruit number (#1..#N). */
  number: number;
  /** Logical artifact id (may repeat across messages when referenced more than once). */
  artifactId: string;
  sourceId: string;
  index: number;
  title: string;
  category: TopicArtifactCategory;
  typeLabel: string;
  relation: TopicArtifactRelation;
  origin: 'person' | 'agent';
  author: string;
  at: string;
  day: string;
  filename: string;
  size: string;
  dimensions?: string;
  alt?: string;
  reason: string;
  /** Preview payload: safe image URL/data URI, sandboxed HTML source, or plain text excerpt. */
  imageSrc?: string;
  htmlSource?: string;
  textExcerpt?: string;
  href?: string;
  /** Underlying Inbox artifact when backed by a real thread attachment/guide/html block. */
  inboxArtifact?: Artifact;
}

export interface TopicTimelineEntry {
  id: string;
  kind: TopicTimelineKind;
  sourceId: string;
  at: string | null;
  label: string;
  detail: string;
  artifactKey: string | null;
}

export interface TopicTreeModel {
  seed: string;
  topicId: string;
  topicTitle: string;
  subtitle: string;
  isSynthetic: boolean;
  messages: ReadonlyMap<string, TopicMessageNode>;
  messageOrder: readonly string[];
  childrenByParent: ReadonlyMap<string, readonly string[]>;
  branches: readonly TopicBranch[];
  outsideIds: readonly string[];
  replacements: ReadonlyMap<string, TopicReplacement>;
  openQuestionRows: readonly { id: string; key?: string; title: string; branchName: string }[];
  artifacts: readonly TopicArtifactItem[];
  timeline: readonly TopicTimelineEntry[];
  growthMarks: ReadonlyMap<string, GrowthMarkKind>;
  defaultSelectedId: string;
}

export const byKey = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * A real thread/message address for one message of this topic (`#thread=…&msg=…`):
 * copying it or opening it in a new tab lands on the message in its thread, while
 * an ordinary click still selects the message in place (the views preventDefault).
 */
export const topicMessageHash = (threadId: string, messageId: string): string =>
  `#thread=${encodeURIComponent(threadId)}&msg=${encodeURIComponent(messageId)}`;

export function formatUtcDateText(at: string): string {
  if (at.length < 16) return at;
  return `${at.slice(5, 10).replace('-', '/')} · ${at.slice(11, 16)} UTC`;
}

export function formatShortDayLabel(isoDate: string): string {
  const parts = isoDate.split('-').map(Number);
  const m = parts[1] || 1;
  const d = parts[2] || 1;
  return `${d} ${MONTHS[m - 1] ?? 'Jan'}`;
}

/** Validate an ISO-8601 UTC timestamp strictly before accepting it on the timeline. */
export function normalizeStrictUtcIso(value: string | null | undefined): string | null {
  if (typeof value !== 'string' || !value) return null;
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.valueOf())) return null;
  const iso = parsed.toISOString();
  return value === iso || value === iso.replace('.000Z', 'Z') ? value : null;
}

/** Fail-closed growth mark derivation matching accepted R7 provenance rules. */
export function computeGrowthMark(
  id: string,
  messages: ReadonlyMap<string, TopicMessageNode>,
  replacements: ReadonlyMap<string, TopicReplacement>,
): GrowthMarkKind {
  const record = messages.get(id);
  if (!record) return 'plain';
  if (record.parentId === null) return 'root';
  const rep = replacements.get(id);
  const validReplacement = !!rep && rep.targetId !== id && messages.has(rep.targetId);
  const evidence = new Set(
    record.outcomes
      .filter(({ kind, line }) => {
        const prefix = OUTCOME_PREFIXES[kind];
        return typeof prefix === 'string' && typeof line === 'string' && line.startsWith(prefix) && line.length > prefix.length && record.body.split('\n').includes(line);
      })
      .map(({ kind }) => kind),
  );
  if (evidence.size > 1) return 'plain';
  if (replacements.has(id) || record.status === 'replaced') {
    return validReplacement && evidence.size === 0 && record.status === 'replaced' ? 'leaf' : 'plain';
  }
  if (record.status === 'open') return evidence.size ? 'plain' : 'bud';
  if (evidence.has('landed')) return 'fruit';
  if (evidence.has('abandoned')) return 'pruned';
  if (evidence.has('paused')) return record.status === 'message' ? 'pause' : 'plain';
  return record.status === 'answered' ? 'blossom' : 'plain';
}

/** Canopy morphology maps message-level landed fruit back to plain so artifact fruits stay distinct. */
export function canopyMorphology(mark: GrowthMarkKind): GrowthMarkKind {
  return mark === 'fruit' ? 'plain' : mark;
}

function extractExplicitOutcomes(body: string): TopicOutcomeEvidence[] {
  const out: TopicOutcomeEvidence[] = [];
  for (const rawLine of body.split(/\r?\n/)) {
    for (const kind of ['landed', 'abandoned', 'paused'] as const) {
      const prefix = OUTCOME_PREFIXES[kind];
      if (rawLine.startsWith(prefix) && rawLine.length > prefix.length) {
        out.push({ kind, line: rawLine });
      }
    }
  }
  return out;
}

/**
 * Project a message's default visible body using the same boundaries as MessageBody's `useBodyText`:
 * excludes folded person skills appendices, folded PR detail blocks, reply quote lead-ins,
 * hidden agent-only thread-mention lists, HTML pin selector lines, and (only when the thread
 * has confirmed sent action records for this reply) the system-generated sent actions section.
 */
export function projectVisibleMessageBody(
  message: Pick<InboxMessageWire, 'author' | 'body' | 'quote'>,
  options: { hasSentActions?: boolean } = {},
): string {
  if (message.author.kind !== 'person') return message.body;
  const skills = splitInboxSkillsBlock(message.body);
  const afterSkills = skills ? skills.before : message.body;
  const pullDetails = splitPullThreadDetails(afterSkills);
  const afterPull = pullDetails ? pullDetails.words : afterSkills;
  const unquoted = message.quote ? withoutInboxReplyQuoteLead(afterPull) : afterPull;
  const unmentioned = withoutInboxThreadMentions(unquoted);
  const withoutActions = options.hasSentActions ? withoutInboxActionsSection(unmentioned) : unmentioned;
  return withoutElementDetails(withoutActions).trim();
}

function sentActionReplyIdsOf(messages: readonly InboxMessageWire[]): Set<string> {
  const ids = new Set<string>(sentActionsOf(messages).keys());
  // Also cover wire payloads whose action items have not yet been split out of `questions`.
  for (const m of messages) {
    for (const q of m.questions ?? []) {
      if (q.kind !== 'action') continue;
      const result = q.action_result;
      const mine = inboxActionPersonMark(result);
      if (!result || !mine || !q.sent_reply_id || q.revision === 0 || q.sent_revision !== q.revision) continue;
      ids.add(q.sent_reply_id);
    }
  }
  return ids;
}

/** Lossless injective ASCII-safe encoding of one key component (`[0-9A-Za-z]` verbatim, any other UTF-8 byte as `_xx`). */
function encodeKeyPart(raw: string): string {
  const bytes = new TextEncoder().encode(raw);
  let out = '';
  for (const b of bytes) {
    if ((b >= 0x30 && b <= 0x39) || (b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a)) {
      out += String.fromCharCode(b);
    } else {
      out += `_${b.toString(16).padStart(2, '0')}`;
    }
  }
  return out;
}

/** Lossless injective key for a `(messageId, kind, refId)` tuple (`-` never appears inside any encoded part). */
function losslessRefKey(messageId: string, kind: 'file' | 'html' | 'guide' | 'link', refId: string): string {
  return `${encodeKeyPart(messageId)}-${kind}-${encodeKeyPart(refId)}`;
}

function deriveMessageTitle(message: InboxMessageWire, isRoot: boolean, visibleBody: string): string {
  const subject = displayInboxSubject(message.subject);
  if (subject) return subject;
  if (isRoot && message.thread_name) return message.thread_name;
  const firstQuestion = message.questions?.[0]?.prompt?.trim();
  if (firstQuestion) return firstQuestion.length > 88 ? `${firstQuestion.slice(0, 87)}…` : firstQuestion;
  const firstLine = visibleBody
    .split(/\r?\n/)
    .map((line) => line.replace(/^#+\s*/, '').replace(/^\*\*|\*\*$/g, '').trim())
    .find((line) => line.length > 0 && !line.startsWith('```') && !line.startsWith(':::'));
  if (firstLine) return firstLine.length > 88 ? `${firstLine.slice(0, 87)}…` : firstLine;
  return message.author.kind === 'person' ? 'Your reply' : `${inboxAgentName(message.author)} update`;
}

function deriveMessageStatus(message: InboxMessageWire): TopicMessageStatus {
  const qs = message.questions ?? [];
  if (qs.length === 0) return 'message';
  if (qs.some((q) => q.state === 'open')) return 'open';
  if (qs.some((q) => q.state === 'superseded')) return 'replaced';
  if (qs.some((q) => q.state === 'picked')) return 'picked';
  if (qs.some((q) => q.state === 'sent' || q.state === 'answered_in_reply')) return 'answered';
  return 'message';
}

function classifyFileArtifact(artifact: FileArtifact): { category: TopicArtifactCategory; typeLabel: string } {
  const kind = readInboxAttachmentKind(artifact.attachment.kind);
  if (kind === 'image') {
    const ext = /\.([a-z0-9]+)$/i.exec(artifact.attachment.name)?.[1]?.toUpperCase();
    return { category: 'image', typeLabel: ext ? `${ext} image` : 'Image' };
  }
  if (kind === 'html') return { category: 'html', typeLabel: 'HTML page' };
  if (kind === 'markdown') return { category: 'document', typeLabel: 'Markdown' };
  if (kind === 'code') return { category: 'document', typeLabel: 'Code' };
  if (kind === 'mermaid' || kind === 'graphviz') return { category: 'document', typeLabel: 'Diagram' };
  return { category: 'document', typeLabel: kind === 'text' ? 'Text document' : 'File' };
}

function isSafeImageSrc(src: string | undefined): boolean {
  if (!src) return false;
  return src.startsWith('data:image/') || src.startsWith(inboxUrl('/')) || src.startsWith('blob:');
}

export interface TopicArtifactRefInput {
  /** Optional stable per-reference key (immune to sibling attachment removal or reordering). */
  stableKey?: string;
  artifactId: string;
  title: string;
  category: TopicArtifactCategory;
  typeLabel: string;
  relation: TopicArtifactRelation;
  origin: 'person' | 'agent';
  author: string;
  at: string;
  filename: string;
  size: string;
  dimensions?: string;
  alt?: string;
  reason?: string;
  imageSrc?: string;
  htmlSource?: string;
  textExcerpt?: string;
  href?: string;
  inboxArtifact?: Artifact;
}

export interface BuildTopicTreeInput {
  seed: string;
  topicId: string;
  topicTitle: string;
  subtitle: string;
  isSynthetic: boolean;
  nodes: readonly TopicMessageNode[];
  branches: readonly TopicBranch[];
  replacements: readonly TopicReplacement[];
  artifactRefsByMessage: ReadonlyMap<string, readonly TopicArtifactRefInput[]>;
  defaultSelectedId?: string;
}

/** Assemble a complete TopicTreeModel from normalized nodes, branches, replacements, and per-message artifact refs. */
export function assembleTopicTreeModel(input: BuildTopicTreeInput): TopicTreeModel {
  const messages = new Map<string, TopicMessageNode>();
  const messageOrder: string[] = [];
  for (const node of input.nodes) {
    messages.set(node.id, node);
    messageOrder.push(node.id);
  }

  const childrenByParent = new Map<string, string[]>(messageOrder.map((id) => [id, []]));
  for (const node of input.nodes) {
    if (node.parentId && childrenByParent.has(node.parentId)) {
      childrenByParent.get(node.parentId)!.push(node.id);
    }
  }

  const replacements = new Map<string, TopicReplacement>();
  for (const rep of input.replacements) {
    if (messages.has(rep.oldId) && messages.has(rep.targetId) && rep.oldId !== rep.targetId) {
      replacements.set(rep.oldId, { ...rep, at: normalizeStrictUtcIso(rep.at) });
    }
  }

  const growthMarks = new Map<string, GrowthMarkKind>();
  for (const id of messageOrder) {
    growthMarks.set(id, computeGrowthMark(id, messages, replacements));
  }

  const rawArtifacts: Omit<TopicArtifactItem, 'number'>[] = [];
  const usedKeys = new Map<string, number>();
  for (const [sourceId, refs] of input.artifactRefsByMessage.entries()) {
    if (!messages.has(sourceId)) continue;
    refs.forEach((ref, index) => {
      if (!VALID_RELATIONS.has(ref.relation) || !ref.at) return;
      const effectiveCategory: TopicArtifactCategory = ref.relation === 'linked' ? 'link' : ref.category;
      const baseKey = ref.stableKey || `${sourceId}-${index + 1}`;
      const seenCount = usedKeys.get(baseKey) ?? 0;
      usedKeys.set(baseKey, seenCount + 1);
      const key = seenCount === 0 ? baseKey : `${baseKey}-${seenCount + 1}`;
      rawArtifacts.push({
        key,
        artifactId: ref.artifactId,
        sourceId,
        index,
        title: ref.title,
        category: effectiveCategory,
        typeLabel: ref.typeLabel,
        relation: ref.relation,
        origin: ref.origin === 'person' ? 'person' : 'agent',
        author: ref.author || (ref.origin === 'person' ? 'You' : 'Agent'),
        at: ref.at,
        day: ref.at.slice(0, 10),
        filename: ref.filename,
        size: ref.size,
        dimensions: ref.dimensions,
        alt: ref.alt,
        reason: (ref.reason ?? '').trim(),
        imageSrc: isSafeImageSrc(ref.imageSrc) ? ref.imageSrc : undefined,
        htmlSource: ref.htmlSource,
        textExcerpt: ref.textExcerpt,
        href: ref.href,
        inboxArtifact: ref.inboxArtifact,
      });
    });
  }

  const artifacts: TopicArtifactItem[] = rawArtifacts
    .sort((a, b) => byKey(a.at, b.at) || byKey(a.artifactId, b.artifactId) || byKey(a.sourceId, b.sourceId) || byKey(a.key, b.key))
    .map((item, idx) => ({ ...item, number: idx + 1 }));

  const assignedIds = new Set<string>(input.branches.flatMap((b) => b.messageIds));
  const outsideIds = messageOrder.filter((id) => id !== input.topicId && !assignedIds.has(id));

  const openQuestionRows: { id: string; key?: string; title: string; branchName: string }[] = [];
  const seenOpen = new Set<string>();
  const addOpenForNode = (id: string, branchName: string) => {
    const node = messages.get(id);
    if (!node) return;
    if (node.decisions && node.decisions.length > 0) {
      for (const dec of node.decisions) {
        if (dec.state !== 'open') continue;
        const dedupeKey = `${id}:${dec.key}`;
        if (seenOpen.has(dedupeKey)) continue;
        seenOpen.add(dedupeKey);
        openQuestionRows.push({ id, key: dec.key, title: dec.prompt || node.title, branchName });
      }
      return;
    }
    if (node.status === 'open' && !seenOpen.has(id)) {
      seenOpen.add(id);
      openQuestionRows.push({ id, title: node.title, branchName });
    }
  };
  addOpenForNode(input.topicId, input.topicTitle);
  for (const branch of input.branches) {
    for (const id of branch.messageIds) addOpenForNode(id, branch.name);
  }
  for (const id of outsideIds) addOpenForNode(id, 'Outside branches');

  const timelineRaw: Omit<TopicTimelineEntry, 'id'>[] = [];
  const decisionReplacementPairs = new Set<string>();
  for (const id of messageOrder) {
    const node = messages.get(id)!;
    timelineRaw.push({ kind: 'Message', sourceId: id, at: normalizeStrictUtcIso(node.at) ?? node.at, label: node.title, detail: node.body.trim(), artifactKey: null });
    if (node.decisions && node.decisions.length > 0) {
      for (const dec of node.decisions) {
        const label = dec.prompt || node.title;
        timelineRaw.push({
          kind: 'Question',
          sourceId: id,
          at: normalizeStrictUtcIso(dec.askedAt),
          label,
          detail: '',
          artifactKey: null,
        });
        if (dec.state === 'sent' || dec.state === 'answered_in_reply') {
          timelineRaw.push({
            kind: 'Answer',
            sourceId: id,
            at: normalizeStrictUtcIso(dec.answeredAt),
            label,
            detail: '',
            artifactKey: null,
          });
        }
        if (dec.state === 'superseded' && dec.supersededById && dec.supersededById !== id && messages.has(dec.supersededById)) {
          decisionReplacementPairs.add(`${id}->${dec.supersededById}`);
          const nextTitle = messages.get(dec.supersededById)?.title ?? dec.supersededById;
          timelineRaw.push({
            kind: 'Replacement',
            sourceId: dec.supersededById,
            at: normalizeStrictUtcIso(dec.supersededAt),
            label: `${label} → ${nextTitle}`,
            detail: '',
            artifactKey: null,
          });
        }
      }
    } else if (node.askedAt) {
      timelineRaw.push({ kind: 'Question', sourceId: id, at: normalizeStrictUtcIso(node.askedAt) ?? node.askedAt, label: node.title, detail: '', artifactKey: null });
      if (node.answeredAt && node.status === 'answered') {
        timelineRaw.push({ kind: 'Answer', sourceId: id, at: normalizeStrictUtcIso(node.answeredAt) ?? node.answeredAt, label: node.title, detail: '', artifactKey: null });
      }
    }
  }
  for (const rep of replacements.values()) {
    if (decisionReplacementPairs.has(`${rep.oldId}->${rep.targetId}`)) continue;
    const mark = growthMarks.get(rep.oldId);
    if (mark === 'leaf' || rep.oldId === input.topicId) {
      const oldTitle = messages.get(rep.oldId)?.title ?? rep.oldId;
      const nextTitle = messages.get(rep.targetId)?.title ?? rep.targetId;
      timelineRaw.push({ kind: 'Replacement', sourceId: rep.targetId, at: rep.at, label: `${oldTitle} → ${nextTitle}`, detail: '', artifactKey: null });
    }
  }
  for (const item of artifacts) {
    const why = item.reason || 'Unrecorded';
    timelineRaw.push({
      kind: 'Artifact',
      sourceId: item.sourceId,
      at: normalizeStrictUtcIso(item.at) ?? item.at,
      label: `${item.number}. ${item.title}`,
      detail: `${item.relation} (${item.author}). Reason: ${why}`,
      artifactKey: item.key,
    });
  }

  const timeline: TopicTimelineEntry[] = timelineRaw
    .sort(
      (a, b) =>
        Number(a.at === null) - Number(b.at === null) ||
        (a.at && b.at ? Date.parse(a.at) - Date.parse(b.at) : 0) ||
        TIMELINE_KIND_ORDER.indexOf(a.kind) - TIMELINE_KIND_ORDER.indexOf(b.kind) ||
        byKey(a.sourceId, b.sourceId) ||
        byKey(a.label, b.label),
    )
    .map((entry, idx) => ({ ...entry, id: entry.artifactKey ? `timeline-artifact-${entry.artifactKey}` : `timeline-${idx}` }));

  const firstNonRoot = messageOrder.find((id) => id !== input.topicId) ?? input.topicId;
  const defaultSelectedId = input.defaultSelectedId && messages.has(input.defaultSelectedId) ? input.defaultSelectedId : firstNonRoot;

  return {
    seed: input.seed,
    topicId: input.topicId,
    topicTitle: input.topicTitle,
    subtitle: input.subtitle,
    isSynthetic: input.isSynthetic,
    messages,
    messageOrder,
    childrenByParent,
    branches: input.branches,
    outsideIds,
    replacements,
    openQuestionRows,
    artifacts,
    timeline,
    growthMarks,
    defaultSelectedId,
  };
}

export interface ThreadTopicTreeOptions {
  thread: InboxThread;
  attachments: readonly InboxAttachmentState[];
  inlineImages?: readonly InboxAttachmentState[];
  repoOf?: (messageId: string) => InboxProjectRepo | null | undefined;
  fallbackHost?: string;
  imageUrlOf?: (attachment: InboxAttachmentState) => string;
}

/** Build a live TopicTreeModel directly from a real Plannotator Inbox thread. */
export function buildTopicTreeFromThread({
  thread,
  attachments,
  inlineImages = [],
  repoOf,
  fallbackHost,
  imageUrlOf,
}: ThreadTopicTreeOptions): TopicTreeModel {
  const visible = thread.messages.filter((m) => !isInboxNote(m));
  const root = visible[0] ?? thread.messages[0];
  const topicId = root?.id ?? thread.thread_id;
  const topicTitle = displayInboxSubject(thread.subject) ?? root?.thread_name ?? 'Untitled thread';
  const subtitle = `${thread.project.name} · ${visible.length} ${visible.length === 1 ? 'message' : 'messages'}`;

  const visibleIds = new Set(visible.map((m) => m.id));
  const allMessagesById = new Map(thread.messages.map((m) => [m.id, m]));
  const sentActionReplyIds = sentActionReplyIdsOf(thread.messages);
  const visibleBodyById = new Map<string, string>();
  const nodes: TopicMessageNode[] = visible.map((m) => {
    const isRoot = m.id === topicId;
    const visibleBody = projectVisibleMessageBody(m, { hasSentActions: sentActionReplyIds.has(m.id) });
    visibleBodyById.set(m.id, visibleBody);
    const status = isRoot && (!m.questions || m.questions.length === 0) ? 'message' : deriveMessageStatus(m);
    const parentId = isRoot ? null : m.reply_to && visibleIds.has(m.reply_to) && m.reply_to !== m.id ? m.reply_to : topicId;
    const qs = m.questions ?? [];
    const decisions: TopicDecisionRecord[] = qs.map((q) => {
      const sentReply = q.sent_reply_id ? allMessagesById.get(q.sent_reply_id) : undefined;
      const targetId = q.state === 'superseded' && q.superseded_by?.message_id && visibleIds.has(q.superseded_by.message_id) && q.superseded_by.message_id !== m.id
        ? q.superseded_by.message_id
        : null;
      return {
        key: q.key,
        prompt: q.prompt?.trim() || deriveMessageTitle(m, isRoot, visibleBody),
        state: q.state,
        askedAt: m.created_at,
        answeredAt:
          q.state === 'sent' && sentReply
            ? normalizeStrictUtcIso(sentReply.created_at)
            : q.state === 'answered_in_reply'
              ? normalizeStrictUtcIso(q.answered_in_reply?.at ?? null)
              : null,
        supersededById: targetId,
        supersededAt: targetId ? normalizeStrictUtcIso(allMessagesById.get(targetId)?.created_at) : null,
      };
    });
    const fromPerson = m.author.kind === 'person';
    return {
      id: m.id,
      title: deriveMessageTitle(m, isRoot, visibleBody),
      shortDate: m.created_at ? formatShortDayLabel(m.created_at.slice(0, 10)) : '',
      at: m.created_at,
      body: visibleBody,
      status,
      parentId,
      author: fromPerson ? 'You' : inboxAgentName(m.author),
      fromPerson,
      outcomes: extractExplicitOutcomes(visibleBody),
      decisions,
    };
  });

  // Group direct children of root and their reply subtrees into branches; standalone plain notes sit outside branches when multi-branch.
  const childMap = new Map<string, string[]>(nodes.map((n) => [n.id, []]));
  for (const n of nodes) {
    if (n.parentId && childMap.has(n.parentId)) childMap.get(n.parentId)!.push(n.id);
  }
  const collectSubtree = (startId: string): string[] => {
    const out: string[] = [];
    const stack = [startId];
    const visited = new Set<string>();
    while (stack.length > 0) {
      const cur = stack.shift()!;
      if (visited.has(cur)) continue;
      visited.add(cur);
      out.push(cur);
      for (const child of childMap.get(cur) ?? []) stack.push(child);
    }
    return out;
  };

  const directChildren = childMap.get(topicId) ?? [];
  const branches: TopicBranch[] = [];
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const branchOfMessage = new Map<string, string>();

  const hasStructuredBranch = directChildren.some((id) => {
    const sub = collectSubtree(id);
    const n = nodeById.get(id);
    return sub.length > 1 || (n && n.status !== 'message');
  });

  for (const childId of directChildren) {
    const sub = collectSubtree(childId);
    const lead = nodeById.get(childId);
    if (!lead) continue;
    const isStandaloneNote = hasStructuredBranch && sub.length === 1 && lead.status === 'message' && lead.outcomes.some((o) => o.kind === 'paused');
    if (isStandaloneNote) continue;
    const branchName = lead.title;
    branches.push({ id: `branch-${branches.length}`, name: branchName, messageIds: sub });
    for (const id of sub) branchOfMessage.set(id, branchName);
  }

  // Replacements from InboxQuestion.superseded_by
  const replacements: TopicReplacement[] = [];
  for (const m of visible) {
    const superseded = (m.questions ?? []).find((q) => q.state === 'superseded' && q.superseded_by?.message_id);
    if (superseded?.superseded_by) {
      const targetId = superseded.superseded_by.message_id;
      if (visibleIds.has(targetId) && targetId !== m.id) {
        replacements.push({
          oldId: m.id,
          targetId,
          branchName: branchOfMessage.get(m.id) ?? branchOfMessage.get(targetId) ?? topicTitle,
          at: nodeById.get(targetId)?.at ?? null,
        });
      }
    }
  }

  // Per-message artifact references (files + inline images + html blocks + guides + web links).
  const artifactRefsByMessage = new Map<string, TopicArtifactRefInput[]>();
  const pushRef = (messageId: string, ref: TopicArtifactRefInput) => {
    const list = artifactRefsByMessage.get(messageId) ?? [];
    list.push(ref);
    artifactRefsByMessage.set(messageId, list);
  };

  const allArtifacts = threadArtifacts(visible, attachments, inlineImages);
  for (const art of allArtifacts) {
    const key = artifactKey(art);
    const origin: 'person' | 'agent' = art.fromPerson ? 'person' : 'agent';
    if (art.type === 'file') {
      const { category, typeLabel } = classifyFileArtifact(art);
      const relation: TopicArtifactRelation = art.fromPerson ? 'uploaded' : art.inline ? 'inline' : 'attached';
      const dims = art.attachment.width && art.attachment.height ? `${art.attachment.width} × ${art.attachment.height}` : undefined;
      pushRef(art.messageId, {
        stableKey: losslessRefKey(art.messageId, 'file', art.attachment.id),
        artifactId: art.attachment.path || key,
        title: art.attachment.name,
        category,
        typeLabel,
        relation,
        origin,
        author: art.sender,
        at: art.at,
        filename: art.attachment.name,
        size: formatBytes(art.attachment.current?.size ?? art.attachment.size),
        dimensions: dims,
        alt: art.attachment.name,
        imageSrc: category === 'image' && imageUrlOf ? imageUrlOf(art.attachment) : undefined,
        textExcerpt: `${typeLabel} · ${art.attachment.name}`,
        inboxArtifact: art,
      });
    } else if (art.type === 'html') {
      const htmlArt: HtmlArtifact = art;
      pushRef(htmlArt.messageId, {
        stableKey: losslessRefKey(htmlArt.messageId, 'html', htmlArt.key),
        artifactId: htmlArt.key,
        title: htmlArtifactName(htmlArt),
        category: 'html',
        typeLabel: 'HTML page',
        relation: 'inline',
        origin,
        author: htmlArt.sender,
        at: htmlArt.at,
        filename: `${htmlArtifactName(htmlArt).toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'html-block'}.html`,
        size: formatBytes(htmlArt.size),
        htmlSource: htmlArt.source ?? undefined,
        inboxArtifact: htmlArt,
      });
    } else {
      const guideArt: GuideArtifact = art;
      const guide: InboxGuideRef = guideArt.guide;
      pushRef(guideArt.messageId, {
        stableKey: losslessRefKey(guideArt.messageId, 'guide', key),
        artifactId: key,
        title: guide.title,
        category: 'document',
        typeLabel: guide.walkthrough ? 'Walkthrough' : 'Guided review',
        relation: 'attached',
        origin,
        author: guideArt.sender,
        at: guideArt.at,
        filename: `${guide.sections} sections · ${guide.files} files`,
        size: `+${guide.additions} / -${guide.deletions}`,
        textExcerpt: `${guide.title}\n${guide.sections} sections · ${guide.files} files`,
        inboxArtifact: guideArt,
      });
    }
  }

  for (const m of visible) {
    const repo = repoOf ? repoOf(m.id) : thread.project.repo;
    const refRepo = repo?.display ? { display: repo.display, ...(repo.host ? { host: repo.host } : {}) } : null;
    const projectedBody = visibleBodyById.get(m.id) ?? '';
    const links = linksOfBody(projectedBody, refRepo, fallbackHost);
    const seenInMsg = new Set<string>();
    for (const link of links) {
      if (seenInMsg.has(link.href)) continue;
      seenInMsg.add(link.href);
      const fromPerson = m.author.kind === 'person';
      pushRef(m.id, {
        stableKey: losslessRefKey(m.id, 'link', link.href),
        artifactId: link.href,
        title: link.words?.trim() || link.href.replace(/^https?:\/\//i, ''),
        category: 'link',
        typeLabel: 'Web link',
        relation: 'linked',
        origin: fromPerson ? 'person' : 'agent',
        author: fromPerson ? 'You' : inboxAgentName(m.author),
        at: m.created_at,
        filename: link.href,
        size: 'Link',
        href: link.href,
        textExcerpt: link.href,
      });
    }
  }

  return assembleTopicTreeModel({
    seed: thread.thread_id,
    topicId,
    topicTitle,
    subtitle,
    isSynthetic: false,
    nodes,
    branches,
    replacements,
    artifactRefsByMessage,
  });
}

/**
 * Build full canonical Markdown export for the entire topic timeline (ignoring active UI filters).
 * Export allowlist: topicTitle, and per timeline entry only { at, kind, label, trimmed visible detail }.
 */
export function exportTopicTimelineMarkdown(model: TopicTreeModel): string {
  const heading = `# ${model.topicTitle} timeline`;
  const lines = model.timeline.flatMap((row) => {
    const detail = row.detail.trim();
    return [
      `- ${row.at ?? TIMELINE_UNKNOWN_TIME} · **${row.kind}** · ${row.label}`,
      ...(detail ? [`  ${detail.replaceAll('\n', '\n  ')}`] : []),
    ];
  });
  return `${[heading, '', ...lines].join('\n')}\n`;
}
