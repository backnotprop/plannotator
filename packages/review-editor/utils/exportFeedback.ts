import type { CodeAnnotation, ConventionalLabel, ConventionalDecoration, CommentAnnotation, Annotation, ArtifactAnnotationMeta, MarkdownPreviewAnchor, GuideProseAnchor } from '@plannotator/ui/types';
import type { PRMetadata } from '@plannotator/shared/pr-types';
import { getMRLabel, getMRNumberLabel, getDisplayRepo } from '@plannotator/shared/pr-types';
import { exportAnnotations, parseMarkdownToBlocks } from '@plannotator/ui/utils/parser';
import { artifactAnchorLabel } from './artifactAnnotations';
import { codeFenceFor } from '@plannotator/core/markdown-structure';
import { isContextAnnotation } from '@plannotator/core/external-annotation';
import { attachedLines } from '@plannotator/ui/utils/attachedLines';
import { hasSuggestion, suggestsRemoval } from '@plannotator/ui/utils/suggestionRemoval';

/**
 * Quoted code in a fence longer than any backtick run in it (CommonMark), so
 * a ``` line in the code can never close the quote early. Unchanged (three
 * backticks) for code without such a run. The Inbox's guideCommentEntry
 * writes the same (packages/inbox/guideFeedback.test.ts keeps them equal).
 */
function fenced(code: string): string {
  const fence = codeFenceFor(code);
  return `${fence}\n${code}\n${fence}\n`;
}

/**
 * An emptied suggestion (#4797): remove the lines, quoted so the agent can
 * check them against the file. The Inbox's guideCommentEntry writes the same.
 */
export function removalBlock(ann: Pick<CodeAnnotation, 'lineStart' | 'lineEnd' | 'originalCode'>): string {
  const lines = ann.lineStart === ann.lineEnd ? `line ${ann.lineStart}` : `lines ${ann.lineStart}-${ann.lineEnd}`;
  return `\n**Suggested change:** remove ${lines}:\n${fenced(ann.originalCode ?? '')}`;
}

/**
 * Format a conventional comment prefix per the Conventional Comments spec:
 * `**label (decorations):** ` — entire label+decorations+colon wrapped in bold.
 * See https://conventionalcomments.org for examples.
 */
export function formatConventionalPrefix(
  label?: ConventionalLabel,
  decorations?: ConventionalDecoration[],
): string {
  if (!label) return '';
  const decs = decorations?.length ? ` (${decorations.join(', ')})` : '';
  return `**${label}${decs}:** `;
}

/**
 * Describes what the reviewer was looking at in local-review mode — diff mode,
 * optional base branch, optional worktree. Threaded into the feedback header so
 * the receiving agent knows which diff the annotations are anchored to. Ignored
 * in PR mode, where `prMeta` already carries equivalent context.
 */
export interface FeedbackDiffContext {
  mode: string;
  base?: string;
  worktreePath?: string | null;
  /** Subject of the active commit when mode is `commit:<sha>` — header readability only. */
  commitSubject?: string;
  /** Display id of the active commit (the short CHANGE id in a jj session). */
  commitShortId?: string;
  /** Exact server snapshot for providers whose line anchors can outlive a refresh. */
  snapshotId?: string;
}

/** The sha when a `commit:<sha>` diff (or a jj session's `jj-commit:<commit
 *  id>`) is or was the anchor, else undefined. Shared with App's
 *  annotation-stamping context and every other "is a commit detour on
 *  screen?" check, so they can never parse the mode differently. */
export function commitShaFromMode(mode: string | undefined): string | undefined {
  if (!mode) return undefined;
  // A picked range (`commits:` / `jj-commits:<oldest>..<newest>`) anchors as
  // the range itself, so its annotations never read as one commit's.
  for (const prefix of ['commit:', 'jj-commit:', 'commits:', 'jj-commits:']) {
    if (mode.startsWith(prefix)) return mode.slice(prefix.length) || undefined;
  }
  return undefined;
}

/** True for a commit anchor that is a range (`<oldest>..<newest>`). */
export function isRangeAnchor(anchor: string): boolean {
  return anchor.includes('..');
}

/** A commit anchor at display length: `abc1234`, or `abc1234..def5678`. */
export function shortCommitAnchor(anchor: string): string {
  const sep = anchor.indexOf('..');
  return sep === -1 ? anchor.slice(0, 7) : `${anchor.slice(0, sep).slice(0, 7)}..${anchor.slice(sep + 2).slice(0, 7)}`;
}

function describeDiff(ctx: FeedbackDiffContext): string {
  const { mode, base, worktreePath } = ctx;
  let label: string;
  const commitSha = commitShaFromMode(mode);
  if (commitSha && isRangeAnchor(commitSha)) {
    const sep = commitSha.indexOf('..');
    const oldest = commitSha.slice(0, sep).slice(0, 7);
    return `Commits \`${shortCommitAnchor(commitSha)}\` as one diff (from the parent of \`${oldest}\`, both ends included)${worktreePath ? ` _(worktree: ${worktreePath})_` : ''}`;
  }
  if (commitSha) {
    const subject = ctx.commitSubject ? ` — ${ctx.commitSubject}` : '';
    // jj users read change ids; git keeps its 7-char sha.
    const shown = mode.startsWith('jj-commit:') && ctx.commitShortId ? ctx.commitShortId : commitSha.slice(0, 7);
    return `Commit \`${shown}\`${subject} (diff vs its parent)${worktreePath ? ` _(worktree: ${worktreePath})_` : ''}`;
  }
  if (mode === 'gitbutler:workspace') {
    label = 'GitButler workspace (all applied changes)';
    return worktreePath ? `${label} _(worktree: ${worktreePath})_` : label;
  }
  for (const [prefix, kind] of [
    ['gitbutler:stack:', 'stack'],
    ['gitbutler:branch:', 'branch'],
  ] as const) {
    if (!mode.startsWith(prefix)) continue;
    let target = mode.slice(prefix.length);
    try { target = decodeURIComponent(target); } catch { /* keep encoded fallback */ }
    label = `GitButler ${kind} \`${target}\` (committed changes)`;
    return worktreePath ? `${label} _(worktree: ${worktreePath})_` : label;
  }
  switch (mode) {
    case "uncommitted":  label = "Uncommitted changes"; break;
    case "local-vs-remote": label = "Local vs remote branch (committed + uncommitted + untracked)"; break;
    case "staged":       label = "Staged changes"; break;
    case "unstaged":     label = "Unstaged changes"; break;
    case "last-commit":  label = "Last commit"; break;
    case "workspace-current":  label = "Workspace current changes"; break;
    case "workspace-staged":   label = "Workspace staged changes"; break;
    case "workspace-unstaged": label = "Workspace unstaged changes"; break;
    case "workspace-last":     label = "Workspace last change"; break;
    case "jj-current":   label = "Current change"; break;
    case "jj-last":      label = "Last change"; break;
    case "jj-line":      label = base ? `Line of work vs \`${base}\`` : "Line of work"; break;
    case "jj-all":       label = "Every file"; break;
    case "since-base":   label = base ? `All changes since \`${base}\` (committed + uncommitted + untracked)` : "All changes since base (committed + uncommitted + untracked)"; break;
    case "branch":       label = base ? `Branch diff vs \`${base}\`` : "Branch diff"; break;
    case "merge-base":   label = base ? `Committed changes vs \`${base}\`` : "Committed changes"; break;
    case "all":          label = "Every file"; break;
    default:             label = mode; // p4-* or anything else — show raw
  }
  return worktreePath ? `${label} _(worktree: ${worktreePath})_` : label;
}

/**
 * Build markdown feedback from code review annotations.
 *
 * In PR mode (prMeta provided), the header includes repo, PR number,
 * title, branches, and URL so the receiving agent has full context.
 *
 * In local mode, an optional diffContext adds one line describing which
 * diff the reviewer was looking at — otherwise the agent only sees file
 * paths and line numbers and has to guess which diff those anchor to.
 */
/**
 * Anchor-mismatch note: an annotation made on a commit:<sha> diff carries
 * line numbers from THAT commit's diff-vs-parent — exporting it under any
 * other diff header (or vice versa) without saying so would silently point
 * the agent at the wrong code. Empty when the anchor matches the header.
 */
function commitMismatchNote(ann: CodeAnnotation, currentCommitSha?: string): string {
  if (ann.commitSha && ann.commitSha !== currentCommitSha) {
    if (isRangeAnchor(ann.commitSha)) {
      return `_Made on commits \`${shortCommitAnchor(ann.commitSha)}\` as one diff — anchored to that diff, not the diff above._\n`;
    }
    const subject = ann.commitSubject ? ` ("${ann.commitSubject}")` : '';
    return `_Made on commit \`${ann.commitSha.slice(0, 7)}\`${subject} — anchored to that commit's diff, not the diff above._\n`;
  }
  if (!ann.commitSha && currentCommitSha) {
    const what = isRangeAnchor(currentCommitSha) ? 'commits' : 'commit';
    return `_Made on a working-tree diff, not ${what} \`${shortCommitAnchor(currentCommitSha)}\` — anchored there._\n`;
  }
  return '';
}

/**
 * Outdated label (#1590): a restored PR comment whose anchored lines no
 * longer read the same. Its line numbers refer to an earlier version of the
 * PR, so the agent must not read them against the diff above. The label text
 * is deliberately fixed (maintainer-specified wording).
 */
export const OUTDATED_ANNOTATION_LABEL = '[Outdated — the code changed after this comment]';

function outdatedNote(ann: CodeAnnotation): string {
  return ann.outdated ? `${OUTDATED_ANNOTATION_LABEL}\n` : '';
}

/** The heading suffix of a comment on lines outside the diff (a file the
 *  review does not change, or a changed file's lines outside its hunks). */
export const OUTSIDE_DIFF_ANNOTATION_LABEL = '(not in the diff)';

/** A comment outside the diff carries the code it was written on, fenced, so
 *  the agent reads it without the diff around it. */
function outsideDiffCodeBlock(ann: CodeAnnotation): string {
  if (!ann.outsideDiff) return '';
  const code = ann.anchorText ?? ann.originalCode;
  return code ? `\n**Code:**\n${fenced(code)}` : '';
}

function gitButlerMismatchNote(ann: CodeAnnotation, current?: FeedbackDiffContext): string {
  if (!ann.gitButlerDiffType) return '';
  const sameSnapshot = !ann.gitButlerSnapshotId || ann.gitButlerSnapshotId === current?.snapshotId;
  if (ann.gitButlerDiffType === current?.mode && ann.gitButlerBase === current.base && sameSnapshot) return '';
  const source = ann.gitButlerDiffLabel ?? describeDiff({
    mode: ann.gitButlerDiffType,
    base: ann.gitButlerBase,
  });
  return `_Made on ${source} — anchored to that GitButler diff, not the diff above._\n`;
}

function callFlowInlineCode(value: string): string {
  return `\`${value.replace(/`/g, '\u02cb')}\``;
}

/**
 * Serialize the complete Call Flow selection carried by one review annotation.
 * The annotation may be inline, file-scoped, or review-scoped; this context
 * keeps every Shift-clicked step in agent feedback and hosted submission.
 */
export function formatCallFlowAnnotationTargets(annotation: CodeAnnotation): string {
  if (!annotation.callFlowTargets?.length) return '';
  const rows = annotation.callFlowTargets.map((target) => {
    let source = 'inferred step';
    if (target.filePath && target.lineStart && target.lineEnd) {
      const line = target.lineStart === target.lineEnd
        ? `L${target.lineStart}`
        : `L${target.lineStart}-L${target.lineEnd}`;
      source = `${target.filePath}:${line}`;
    } else if (target.filePath) {
      source = target.filePath;
    } else if (target.rawLine) {
      source = `raw CallDiff line ${target.rawLine}`;
    }
    return `- ${callFlowInlineCode(target.entry)} → ${callFlowInlineCode(target.label)} — ${callFlowInlineCode(source)}`;
  });
  return `\n\n**Selected call-flow steps:**\n${rows.join('\n')}`;
}

const MARKDOWN_PREVIEW_CONTEXT_LABEL: Record<NonNullable<MarkdownPreviewAnchor['diffContext']>, string> = {
  added: 'in added text',
  removed: 'in removed text',
  modified: 'in changed text',
  unchanged: 'in unchanged text',
};

/** Selected prose as a Markdown quote, one `> ` per line. */
function quoteBlock(text: string): string {
  return text.trim().split('\n').map((line) => `> ${line}`).join('\n');
}

/** The words a comment on a guide's prose was made on, as a Markdown quote and a blank line; '' without one. */
export function guideProseQuote(anchor: GuideProseAnchor | undefined): string {
  return anchor ? `${quoteBlock(anchor.originalText)}\n\n` : '';
}

/**
 * The quoted text of a comment made in a Markdown file's rendered preview,
 * as a Markdown quote, plus where in the rendered diff it was when that says
 * something (removed text no longer exists in the file).
 */
export function markdownPreviewQuote(anchor: MarkdownPreviewAnchor): string {
  const quote = quoteBlock(anchor.originalText);
  const where = anchor.diffContext && anchor.diffContext !== 'unchanged'
    ? `\n_(${MARKDOWN_PREVIEW_CONTEXT_LABEL[anchor.diffContext]})_`
    : '';
  return `${quote}${where}\n`;
}

function formatFileAnnotations(fileAnnotations: CodeAnnotation[], headingLevel = '###', currentDiff?: FeedbackDiffContext): string {
  let output = '';

  const sorted = [...fileAnnotations].sort((a, b) => {
    const aScope = a.scope ?? 'line';
    const bScope = b.scope ?? 'line';
    if (aScope !== bScope) {
      return aScope === 'file' ? -1 : 1;
    }
    return a.lineStart - b.lineStart;
  });

  for (const ann of sorted) {
    const scope = ann.scope ?? 'line';
    const prefix = formatConventionalPrefix(ann.conventionalLabel, ann.decorations);

    if (scope === 'file' && ann.markdownPreview) {
      output += `${headingLevel} Comment on the rendered Markdown\n`;
      output += commitMismatchNote(ann, commitShaFromMode(currentDiff?.mode));
      output += gitButlerMismatchNote(ann, currentDiff);
      output += `${markdownPreviewQuote(ann.markdownPreview)}\n`;
      if (ann.text) output += `${prefix}${ann.text}\n`;
      else if (prefix) output += `${prefix.trimEnd()}\n`;
      output += attachedLines(ann.images);
      output += '\n';
      continue;
    }

    if (scope === 'file') {
      output += `${headingLevel} File Comment\n`;
      output += commitMismatchNote(ann, commitShaFromMode(currentDiff?.mode));
      output += gitButlerMismatchNote(ann, currentDiff);
      if (ann.text) {
        output += `${prefix}${ann.text}\n`;
      } else if (prefix) {
        output += `${prefix.trimEnd()}\n`;
      }
      if (ann.reasoning) {
        output += `\n**Reasoning:** ${ann.reasoning}\n`;
      }
      output += formatCallFlowAnnotationTargets(ann);
      output += formatSuggestionBlocks(ann);
      output += attachedLines(ann.images);
      output += '\n';
      continue;
    }

    const lineRange = ann.lineStart === ann.lineEnd
      ? `Line ${ann.lineStart}`
      : `Lines ${ann.lineStart}-${ann.lineEnd}`;
    const tokenSuffix = ann.tokenText
      ? ` — \`\`${ann.tokenText.replace(/`/g, '\\`')}\`\`${ann.charStart != null ? ` (chars ${ann.charStart}-${ann.charEnd})` : ''}`
      : '';
    output += `${headingLevel} ${lineRange} (${ann.side})${tokenSuffix}${ann.outsideDiff ? ` ${OUTSIDE_DIFF_ANNOTATION_LABEL}` : ''}\n`;
    output += outdatedNote(ann);
    output += commitMismatchNote(ann, commitShaFromMode(currentDiff?.mode));
    output += gitButlerMismatchNote(ann, currentDiff);

    if (ann.text) {
      output += `${prefix}${ann.text}\n`;
    } else if (prefix) {
      output += `${prefix.trimEnd()}\n`;
    }
    if (ann.reasoning) {
      output += `\n**Reasoning:** ${ann.reasoning}\n`;
    }
    output += formatCallFlowAnnotationTargets(ann);
    output += formatSelectedTextBlock(ann);
    output += outsideDiffCodeBlock(ann);
    // The code block already quotes the lines; a suggestion still shows what it replaces.
    output += ann.outsideDiff && !hasSuggestion(ann) ? '' : formatSuggestionBlocks(ann);
    output += attachedLines(ann.images);
    output += '\n';
  }

  return output;
}

/**
 * The highlighted-text payload for a comment created inside an edit session:
 * the exact text the reviewer had selected in the editor. When the selection
 * overlapped the reviewer's own in-progress edits, the line anchor points at
 * the pristine lines that region replaces (approximate), and the note says so
 * — otherwise the anchored lines and the highlighted text are the same code.
 */
function formatSelectedTextBlock(ann: CodeAnnotation): string {
  if (!ann.selectedText) return '';
  let output = '';
  if (ann.selectedTextFromEdits) {
    output += `_The highlighted text below includes the reviewer's in-progress edits; the line range above anchors to the current file lines that region replaces (approximate)._\n`;
  }
  output += `\n**Highlighted text:**\n${fenced(ann.selectedText)}`;
  return output;
}

/**
 * The suggestion payload for one annotation: an optional "Replaces:" block
 * (the exact current lines the suggestion swaps out — the applying agent
 * must verify these against the file before applying, and skip with a note
 * if they no longer match) followed by the "Suggested code:" block. Both
 * SuggestionModal-authored and edit-session-derived suggestions carry
 * `originalCode`, so both sources export through this one format. A
 * deletion-only suggestion (no suggestedCode; the annotation text describes
 * the removal) still emits its "Replaces:" block so the anchor stays
 * verifiable. A suggestion the reviewer emptied over its lines (#4797,
 * `suggestsRemoval`) asks to remove them and quotes them.
 */
function formatSuggestionBlocks(ann: CodeAnnotation): string {
  if (suggestsRemoval(ann)) return removalBlock(ann);
  let output = '';
  if ((ann.suggestedCode || ann.text) && ann.originalCode) {
    output += `\n**Replaces:**\n${fenced(ann.originalCode)}`;
  }
  if (ann.suggestedCode) {
    output += `\n**Suggested code:**\n${fenced(ann.suggestedCode)}`;
  }
  return output;
}

/**
 * The heading review-level comments (`scope: 'general'`, the "Global comment"
 * button, a decision's note) go under, ahead of the per-file sections. The
 * Inbox's guided-review export writes the same (GUIDE_GLOBAL_COMMENTS_HEADING,
 * kept equal by packages/inbox/guideFeedback.test.ts).
 */
export const GLOBAL_COMMENTS_HEADING = 'Global comments';

function renderGeneralComment(ann: CodeAnnotation): string {
  let output = '';
  const prefix = formatConventionalPrefix(ann.conventionalLabel, ann.decorations);
  if (ann.text) {
    output += `${prefix}${ann.text}\n`;
  } else if (prefix) {
    output += `${prefix.trimEnd()}\n`;
  }
  if (ann.reasoning) {
    output += `\n**Reasoning:** ${ann.reasoning}\n`;
  }
  output += formatCallFlowAnnotationTargets(ann);
  output += attachedLines(ann.images);
  return output + '\n';
}

function renderGeneralComments(annotations: CodeAnnotation[]): string {
  return `## ${GLOBAL_COMMENTS_HEADING}\n\n` + annotations.map(renderGeneralComment).join('');
}

/**
 * Every word the agent reads around comments on a Guided Review's prose
 * (`CodeAnnotation.guideProse`), in one place so they are easy to change.
 * `chapter` takes the chapter's number as `chapter:N` links count it (1-based
 * reading order) and its title (none: the number alone).
 */
export const GUIDE_PROSE_EXPORT_WORDS = {
  heading: "Comments on the guide's text",
  overview: 'Overview',
  chapter: (n: number, title: string) => (title.trim() ? `Chapter ${n}: ${title}` : `Chapter ${n}`),
} as const;

/** Comments on the guide's prose, grouped by chapter (the overview first, then reading order), each under its quoted words. */
function renderGuideProseComments(annotations: CodeAnnotation[]): string {
  // Keyed by the chapter's place, never its title: two chapters may share one.
  const byChapter = new Map<number, CodeAnnotation[]>();
  for (const ann of annotations) {
    const at = ann.guideProse?.chapterIndex ?? -1;
    byChapter.set(at, [...(byChapter.get(at) ?? []), ann]);
  }
  let output = `## ${GUIDE_PROSE_EXPORT_WORDS.heading}\n\n`;
  for (const at of [...byChapter.keys()].sort((a, b) => a - b)) {
    const comments = byChapter.get(at)!;
    const title = at < 0 ? GUIDE_PROSE_EXPORT_WORDS.overview : GUIDE_PROSE_EXPORT_WORDS.chapter(at + 1, comments[0]!.guideProse?.chapter ?? '');
    output += `### ${title}\n\n`;
    for (const ann of comments) {
      output += `${guideProseQuote(ann.guideProse)}${renderGeneralComment(ann)}`;
    }
  }
  return output;
}

/** Review-level comments: the plain ones under Global comments, then those on the guide's prose. */
function renderReviewLevelComments(general: CodeAnnotation[]): string {
  const plain = general.filter(a => !a.guideProse);
  const onGuide = general.filter(a => a.guideProse);
  return (plain.length > 0 ? renderGeneralComments(plain) : '') + (onGuide.length > 0 ? renderGuideProseComments(onGuide) : '');
}

function groupByFile(annotations: CodeAnnotation[]): Map<string, CodeAnnotation[]> {
  const grouped = new Map<string, CodeAnnotation[]>();
  for (const ann of annotations) {
    const existing = grouped.get(ann.filePath) || [];
    existing.push(ann);
    grouped.set(ann.filePath, existing);
  }
  return grouped;
}

function renderFileGroups(grouped: Map<string, CodeAnnotation[]>, headingLevel: string, currentDiff?: FeedbackDiffContext): string {
  const annotationHeading = headingLevel + '#';
  let output = '';
  for (const [filePath, fileAnnotations] of grouped) {
    output += `${headingLevel} ${filePath}\n\n`;
    output += formatFileAnnotations(fileAnnotations, annotationHeading, currentDiff);
  }
  return output;
}

function scopeDisplayLabel(scope: string): string {
  if (scope === 'layer') return 'Layer';
  if (scope === 'full-stack') return 'Full-stack';
  return scope;
}

function renderScopedGroups(annotations: CodeAnnotation[], headingLevel: string, currentDiff?: FeedbackDiffContext): string {
  const scopes = new Set(annotations.map(a => a.diffScope).filter(Boolean));
  if (scopes.size <= 1) return renderFileGroups(groupByFile(annotations), headingLevel, currentDiff);

  let output = '';
  for (const scope of scopes) {
    const scopeAnns = annotations.filter(a => a.diffScope === scope);
    output += `${headingLevel} ${scopeDisplayLabel(scope)}\n\n`;
    output += renderFileGroups(groupByFile(scopeAnns), headingLevel + '#', currentDiff);
  }
  const unscopedAnns = annotations.filter(a => !a.diffScope);
  if (unscopedAnns.length > 0) {
    output += renderFileGroups(groupByFile(unscopedAnns), headingLevel, currentDiff);
  }
  return output;
}

export function exportReviewFeedback(
  allAnnotations: CodeAnnotation[],
  prMeta?: PRMetadata | null,
  diffContext?: FeedbackDiffContext,
  prReviewScope?: string,
): string {
  // An outside tool's context notes are for the reviewer to read, not the
  // reviewer's feedback (#2588): never exported, whoever calls this.
  const annotations = allAnnotations.filter((a) => !isContextAnnotation(a));
  if (annotations.length === 0) {
    return '# Code Review\n\nNo feedback provided.';
  }

  // Global (review-level) comments belong to no file — render them in their own
  // section, first, and group only the rest by file.
  const general = annotations.filter(a => (a.scope ?? 'line') === 'general');
  const placed = annotations.filter(a => (a.scope ?? 'line') !== 'general');
  const generalSection = renderReviewLevelComments(general);

  const prUrls = new Set(placed.map(a => a.prUrl).filter(Boolean));
  const isMultiPR = prUrls.size > 1;
  const singlePrUrl = prUrls.size === 1 ? [...prUrls][0] : null;
  const prMismatch = singlePrUrl && prMeta && singlePrUrl !== prMeta.url;

  if (!isMultiPR && !prMismatch) {
    const scopes = new Set(annotations.map(a => a.diffScope).filter(Boolean));
    const derivedScope = scopes.size === 1 ? [...scopes][0] : undefined;
    const scopeLabel = derivedScope ?? (scopes.size === 0 ? prReviewScope : undefined);

    let output = prMeta
      ? `# ${getMRLabel(prMeta)} Review: ${getDisplayRepo(prMeta)}${getMRNumberLabel(prMeta)}\n\n` +
        `**${prMeta.title}**\n` +
        `Branch: \`${prMeta.headBranch}\` → \`${prMeta.baseBranch}\`\n` +
        `${scopeLabel ? `Review scope: ${scopeLabel}\n` : ''}` +
        `${prMeta.url}\n\n`
      : `# Code Review Feedback\n\n${diffContext ? `**Diff:** ${describeDiff(diffContext)}\n\n` : ''}`;

    output += generalSection;
    output += renderScopedGroups(placed, '##', diffContext);
    return output;
  }

  // Multi-PR: group by prUrl, then by file within each
  let output = isMultiPR ? '# Multi-PR Review\n\n' : '# Code Review\n\n';
  output += generalSection;

  const byPR = new Map<string, CodeAnnotation[]>();
  for (const ann of placed) {
    const key = ann.prUrl ?? '_none';
    const existing = byPR.get(key) || [];
    existing.push(ann);
    byPR.set(key, existing);
  }

  for (const [prUrl, prAnnotations] of byPR) {
    const sample = prAnnotations[0];
    if (prUrl === '_none') {
      output += '## Local Changes\n\n';
    } else {
      const repo = sample.prRepo ?? '';
      const num = sample.prNumber != null ? `#${sample.prNumber}` : '';
      const title = sample.prTitle ?? '';
      output += `## ${repo}${num}${title ? ` — ${title}` : ''}\n\n`;
    }

    const scopes = new Set(prAnnotations.map(a => a.diffScope).filter(Boolean));
    if (scopes.size === 1) {
      output += `Review scope: ${[...scopes][0]}\n\n`;
    }

    output += renderScopedGroups(prAnnotations, '###');
  }

  return output;
}

/**
 * The prose-annotation feedback block (PR description notes + PR comment notes),
 * joined. Shared by the agent feedback (feedbackMarkdown) and the GitHub review
 * body seed, so the two never drift. Returns '' when there are no prose notes.
 */
export function buildProseFeedback(
  descriptionAnnotations: Annotation[],
  commentAnnotations: CommentAnnotation[],
  descriptionBody: string | undefined,
): string {
  const parts: string[] = [];
  const regularDescription = descriptionAnnotations.filter((annotation) => !annotation.artifact);
  const regularComments = commentAnnotations.filter((annotation) => !annotation.artifact);
  const artifactDescription = descriptionAnnotations.filter(
    (annotation): annotation is Annotation & { artifact: ArtifactAnnotationMeta } => !!annotation.artifact,
  );
  const artifactComments = commentAnnotations.filter(
    (annotation): annotation is CommentAnnotation & { artifact: ArtifactAnnotationMeta } => !!annotation.artifact,
  );

  if (regularDescription.length > 0 && descriptionBody) {
    parts.push(exportAnnotations(
      parseMarkdownToBlocks(descriptionBody),
      regularDescription,
      [],
      'PR Description Feedback',
      'PR description',
    ));
  }
  if (regularComments.length > 0) {
    parts.push(exportCommentAnnotations(regularComments));
  }
  if (artifactDescription.length > 0 || artifactComments.length > 0) {
    parts.push(exportArtifactAnnotations(artifactDescription, artifactComments));
  }
  return parts.join('\n\n');
}

/**
 * Format feedback from PR comment annotations. Unlike code (the agent can read
 * the repo) a PR comment is invisible to the agent, so the full comment body is
 * quoted inline alongside the reviewer's note.
 */
export function exportCommentAnnotations(annotations: CommentAnnotation[]): string {
  if (annotations.length === 0) return '';
  let output = '# PR Comment Feedback\n\n';
  for (const ann of annotations) {
    output += `## Comment by @${ann.commentAuthor}\n\n`;
    if (ann.commentBody.trim()) {
      const quoted = ann.commentBody.trim().split('\n').map(line => `> ${line}`).join('\n');
      output += `${quoted}\n\n`;
    }
    output += `${ann.text}\n\n`;
  }
  return output.trimEnd() + '\n';
}

function quoteMarkdown(markdown: string): string {
  return markdown.trim().split('\n').map((line) => `> ${line}`).join('\n');
}

function safeHeading(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim() || 'Artifact';
}

function artifactFeedbackEntry(
  meta: ArtifactAnnotationMeta,
  note: string,
  source: { kind: 'description' } | { kind: 'comment'; author: string; body: string },
): string {
  let output = `## ${safeHeading(meta.artifactName)} — ${artifactAnchorLabel(meta.anchor)}\n\n`;
  output += `[Open artifact](<${meta.artifactUrl}>) · [View source](<${meta.sourceUrl}>)\n\n`;
  if (source.kind === 'comment') {
    output += `In reply to the artifact source comment by @${source.author}:\n\n`;
    if (source.body.trim()) output += `${quoteMarkdown(source.body)}\n\n`;
  } else {
    output += 'Regarding an artifact in the PR description.\n\n';
  }
  if (meta.anchor.kind === 'document' && meta.anchor.originalText) {
    output += `${quoteMarkdown(meta.anchor.originalText)}\n\n`;
  }
  output += `${note.trim()}\n`;
  return output;
}

/** Artifact notes share this block for local-agent delivery and GitHub reviews. */
export function exportArtifactAnnotations(
  descriptionAnnotations: Array<Annotation & { artifact: ArtifactAnnotationMeta }>,
  commentAnnotations: Array<CommentAnnotation & { artifact: ArtifactAnnotationMeta }>,
): string {
  if (descriptionAnnotations.length === 0 && commentAnnotations.length === 0) return '';
  let output = '# PR Artifact Feedback\n\n';
  for (const annotation of descriptionAnnotations) {
    output += `${artifactFeedbackEntry(annotation.artifact, annotation.text ?? '', { kind: 'description' })}\n`;
  }
  for (const annotation of commentAnnotations) {
    output += `${artifactFeedbackEntry(annotation.artifact, annotation.text, {
      kind: 'comment',
      author: annotation.commentAuthor,
      body: annotation.commentBody,
    })}\n`;
  }
  return output.trimEnd() + '\n';
}
