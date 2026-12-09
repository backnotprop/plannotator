/**
 * Skill references in what the person sends (approval "inbox-skill-references",
 * Option B as amended). The composers keep `$write-better` and `/readback` as
 * plain text, exactly as a Plannotator comment does. At Send the window adds
 * ONE "Skills referenced" block at the end of the message, in Plannotator's
 * own words and markers (`renderSkillReferencesBlock`), with "the person"
 * asking about "this reply" or "this message":
 *
 * - a model-invocable skill is named, and the agent invokes it itself;
 * - a human-only skill (`disable-model-invocation: true`) has its SKILL.md
 *   text pasted between BEGIN/END markers, with its folder named so the agent
 *   reads the reference files beside it, because a person referencing it IS
 *   the invocation the agent cannot make.
 *
 * The block covers the words and every comment on an attached file the Send
 * carries (the per-comment export is off in the Inbox: `skillReferenceExport:
 * false` in App.tsx), so a skill is listed, and its instructions pasted, once
 * per message. Only the person's own Send composes it; an agent's message is
 * never given one (MCP has no such field, and the window folds a block only
 * under the person's own messages).
 *
 * A grill-me skill (any author's) also gets the grill-me note
 * (`@plannotator/core/grill-me`), one PLANNOTATOR NOTE section at the end of
 * the block: the only place Plannotator adds it (the owner, 2026-11-08: "if
 * it's a skill ran from our UI, that's it").
 *
 * Bounds: a body is capped at 20,000 characters by the server (and marked
 * truncated with its path); a message pastes at most 40,000 characters of
 * instructions, and a human-only skill past that is named with its folder
 * instead ("read SKILL.md in …"), the export's fallback wording.
 */
import { INBOX_MESSAGE_SKILL_AUDIENCE, INBOX_REPLY_SKILL_AUDIENCE, type SkillBlockAudience } from '@plannotator/core/skill-reference-block';
import { composeInboxSkillsBlock, inboxBuiltinSkillContent, INBOX_SKILL_INSTRUCTIONS_BUDGET } from '@plannotator/core/inbox-skills-compose';
import type { InboxAnnotationRecord } from '@plannotator/core/inbox-types';
import { fetchSkillCatalog, normalizeSkillContent } from '@plannotator/ui/utils/skillCatalog';
import {
  extractSkillReferences,
  type SkillCatalogEntry,
  type SkillExportContent,
} from '@plannotator/ui/utils/skillReferences';
import { INBOX_BUILTIN_SKILL_ROOT } from '@plannotator/core/inbox-review';
import { inboxSkillFilter } from '@plannotator/ui/components/inbox-thread/reply';
import { inboxApi } from './api';
import { annotationOf } from './attachments';

export { composeInboxSkillsBlock, INBOX_MESSAGE_SKILL_AUDIENCE, INBOX_REPLY_SKILL_AUDIENCE, INBOX_SKILL_INSTRUCTIONS_BUDGET };
/** What a composer may offer and match in a thread: with the composer field, in ui (inbox-thread/field/skillFilter.ts). */
export { inboxSkillFilter };

/** Every skill the texts reference, in first-appearance order across them, once each. */
export function inboxSkillReferences(texts: readonly string[], catalog: readonly SkillCatalogEntry[]): SkillCatalogEntry[] {
  const seen = new Set<string>();
  const refs: SkillCatalogEntry[] = [];
  for (const text of texts) {
    for (const ref of extractSkillReferences(text, [...catalog])) {
      if (seen.has(ref.name)) continue;
      seen.add(ref.name);
      refs.push(ref);
    }
  }
  return refs;
}

/** What `inboxSkillsBlock` reads; the window's own routes by default, a test's stand-ins otherwise. */
export interface InboxSkillSources {
  catalog: () => Promise<SkillCatalogEntry[]>;
  content: (name: string) => Promise<SkillExportContent | undefined>;
}

/**
 * Chapter diagrams as this window last read it (App.tsx sets it from the settings, Settings → Capabilities): the review
 * skills' chapter diagram lines go only while it is on. On until the settings say otherwise.
 */
let reviewSkillsDiagrams = true;

/** The window read Chapter diagrams: the review skills pasted from now on carry their diagram lines only while on. */
export function setReviewSkillsDiagrams(on: boolean): void {
  reviewSkillsDiagrams = on;
}

/**
 * A Plannotator skill's instructions (root `plannotator`: the review skills the
 * Inbox lists while Code review is on, `/create-routine` while Routines are on, `/picture-it`, `/bro` and `/show-me` always, and `/canvas`
 * where the thread's canvas is), from the window's own text, never read from disk. Undefined for any other skill. A
 * review skill's chapter diagram lines ride `diagrams` (Chapter diagrams); `/canvas`'s text names `threadId`.
 */
export function builtinSkillContent(ref: SkillCatalogEntry, diagrams: boolean = reviewSkillsDiagrams, threadId?: string): SkillExportContent | undefined {
  return inboxBuiltinSkillContent(ref, diagrams, threadId);
}

/**
 * The block a verdict asking for changes carries (`pull-handoff-pushes`: the next round sends only what changed):
 * `/review-recheck`'s, the same block as when the person names it in a reply. Only for the session that wrote the
 * review (`toReviewer`): another one never saw it, so it gets no block and its next round covers the whole change.
 * '' for an approval.
 */
export function verdictRecheckBlock(verdict: 'approved' | 'changes_requested', toReviewer: boolean): string {
  if (verdict !== 'changes_requested' || !toReviewer) return '';
  const ref: SkillCatalogEntry = { name: 'review-recheck', root: INBOX_BUILTIN_SKILL_ROOT, humanOnly: true };
  const content = builtinSkillContent(ref);
  return content ? composeInboxSkillsBlock([ref], new Map([[ref.name, content]]), INBOX_REPLY_SKILL_AUDIENCE) : '';
}

const windowSources: InboxSkillSources = {
  catalog: fetchSkillCatalog,
  content: async (name) => {
    try {
      return normalizeSkillContent((await inboxApi.skillContent(name)).skill) ?? undefined;
    } catch {
      // Unreadable now: the skill is named with its folder instead.
      return undefined;
    }
  },
};

/** The catalog with a recipient's own skills after it. A catalog skill of the same name stays. */
export function withAgentSkills(catalog: readonly SkillCatalogEntry[], skills: readonly SkillCatalogEntry[]): SkillCatalogEntry[] {
  const own = new Set(catalog.map((entry) => entry.name));
  return [...catalog, ...skills.filter((entry) => !own.has(entry.name))];
}

/** The window's sources with a recipient's own skills added to its catalog. */
export function skillSourcesWith(skills: readonly SkillCatalogEntry[]): InboxSkillSources {
  return { ...windowSources, catalog: async () => withAgentSkills(await windowSources.catalog(), skills) };
}

/**
 * The block a Send adds for the skills its texts reference, '' for none.
 * Reads each referenced human-only skill's SKILL.md now, so the message
 * carries what the skill said when it was sent. Never throws: no catalog, or
 * a body that cannot be read, gives the name-only lines.
 */
export async function inboxSkillsBlock(
  texts: readonly string[],
  audience: SkillBlockAudience,
  sources: InboxSkillSources = windowSources,
  /** Which catalog entries count here (`inboxSkillFilter`); by default no skill that needs a reviewed thread. */
  filter: (entry: SkillCatalogEntry) => boolean = inboxSkillFilter(false),
  /** The thread the Send goes to: `/canvas`'s text names it. */
  threadId?: string,
): Promise<string> {
  const written = texts.filter((t) => t.trim() !== '');
  if (written.length === 0) return '';
  let catalog: SkillCatalogEntry[];
  try {
    catalog = (await sources.catalog()).filter(filter);
  } catch {
    return '';
  }
  const refs = inboxSkillReferences(written, catalog);
  if (refs.length === 0) return '';
  const contents = new Map<string, SkillExportContent>();
  await Promise.all(
    refs
      .filter((ref) => ref.humanOnly)
      .map(async (ref) => {
        const content = builtinSkillContent(ref, undefined, threadId) ?? (ref.root === 'plannotator' ? undefined : await sources.content(ref.name).catch(() => undefined));
        if (content) contents.set(ref.name, content);
      }),
  );
  return composeInboxSkillsBlock(refs, contents, audience);
}

/** The comments on attached files a Send carries, as the texts their skill references are read from (a guided review's diff comments take none). */
export function annotationSkillTexts(records: readonly InboxAnnotationRecord[]): string[] {
  return records.filter((record) => !record.guide).map((record) => annotationOf(record).text ?? '');
}

/** A body and the block, one blank line apart ('' parts dropped). */
export function withSkillsBlock(text: string, block: string): string {
  return [text.trim(), block].filter((part) => part !== '').join('\n\n');
}
