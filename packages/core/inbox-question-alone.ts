/**
 * A question drawn alone (Decide, a coordinator's passed-up card, Only questions) still shows what its message shows
 * around it. The coordinator, for the person, 2026-12-16: "a passed-up card brings what belongs to it: the pictures,
 * films and pages of the message it stands in, unless they're already in the card".
 *
 * Agents often put the pictures above the block and write "like these pictures" inside it. Drawn alone, the block
 * lost them. Here each picture, film and page of the message outside every question block becomes one more `Shows:`
 * line at the end of the asked block, the "Look at" list every card already draws. The prompt keeps its line, so the
 * question's key and number stay the stored ones.
 *
 * Pure; never throws.
 */
import { inboxInlineMediaKind } from "./inbox-inline-media";
import { findDirectiveBlocks, findQuestionBlocks } from "./question-block";

/** A picture or film as written: `![alt](src)`, `src` bare or in `<…>`. */
const PICTURE_RE = /!\[([^\]\n]*)\]\((<[^>\n]+>|[^)\s]+)(?:\s+"[^"\n]*")?\)/g;
/** A link as written, not a picture. */
const LINK_RE = /(?<!!)\[([^\]\n]+)\]\((<[^>\n]+>|[^)\s]+)(?:\s+"[^"\n]*")?\)/g;
/** A page the person opens: an HTML mock or a PDF. */
const PAGE_RE = /\.(html?|pdf)$/i;
const PICTURE_FILE_RE = /\.(png|jpe?g|gif|webp|avif|svg)$/i;
/** A `Shows:` line draws a picture and plays a film written as a picture; a sound or a page opens from a link. */
const kindOf = (src: string): QuestionAroundItem["kind"] => (inboxInlineMediaKind(src) === "audio" || PAGE_RE.test(src) ? "link" : "image");
/** An address that is not a file of this message. */
const ELSEWHERE_RE = /^(?:[a-z][a-z0-9+.-]*:|#)/i;
const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})/;
const DIRECTIVE_OPEN_RE = /^\s*:::[a-z]/i;
const DIRECTIVE_CLOSE_RE = /^\s*:::\s*$/;

export interface QuestionAroundItem {
  kind: "image" | "link";
  label: string;
  /** The target exactly as written. */
  src: string;
}

const bare = (src: string) => (src.startsWith("<") && src.endsWith(">") ? src.slice(1, -1) : src);
const path = (src: string) => bare(src).replace(/[?#].*$/s, "");

/** The lines of `markdown` outside every `:::` block and code fence, in order. */
function looseLines(markdown: string): string[] {
  const out: string[] = [];
  let fence: string | null = null;
  let depth = 0;
  for (const line of markdown.replace(/\r\n?/g, "\n").split("\n")) {
    const mark = line.match(FENCE_RE)?.[1];
    if (fence) {
      if (mark && mark[0] === fence[0] && mark.length >= fence.length) fence = null;
      continue;
    }
    if (mark) {
      fence = mark;
      continue;
    }
    if (DIRECTIVE_OPEN_RE.test(line)) {
      depth++;
      continue;
    }
    if (depth > 0) {
      if (DIRECTIVE_CLOSE_RE.test(line)) depth--;
      continue;
    }
    out.push(line);
  }
  return out;
}

/**
 * The pictures, films and pages of a message outside its question blocks that the question `key` does not already
 * name, in the order they stand. [] when there is no such question.
 */
export function questionAround(markdown: string, key: string): QuestionAroundItem[] {
  if (typeof markdown !== "string" || !markdown.includes(":::question")) return [];
  const block = findQuestionBlocks(markdown, { frontmatter: false }).find((b) => b.key === key);
  if (!block) return [];
  const named = new Set<string>();
  for (const m of block.text.matchAll(PICTURE_RE)) named.add(path(m[2]!));
  for (const m of block.text.matchAll(LINK_RE)) named.add(path(m[2]!));
  const out: QuestionAroundItem[] = [];
  for (const line of looseLines(markdown)) {
    const found: { at: number; item: QuestionAroundItem }[] = [];
    for (const m of line.matchAll(PICTURE_RE)) {
      if (ELSEWHERE_RE.test(bare(m[2]!)) && !/^https?:/i.test(bare(m[2]!))) continue;
      found.push({ at: m.index!, item: { kind: kindOf(path(m[2]!)), label: m[1]!.trim(), src: m[2]! } });
    }
    for (const m of line.matchAll(LINK_RE)) {
      const target = bare(m[2]!);
      if (ELSEWHERE_RE.test(target)) continue;
      const file = path(m[2]!);
      if (!inboxInlineMediaKind(file) && !PAGE_RE.test(file) && !PICTURE_FILE_RE.test(file)) continue;
      found.push({ at: m.index!, item: { kind: kindOf(file), label: m[1]!.trim(), src: m[2]! } });
    }
    for (const { item } of found.sort((a, b) => a.at - b.at)) {
      const at = path(item.src);
      if (named.has(at)) continue;
      named.add(at);
      out.push(item);
    }
  }
  return out;
}

/** A fence the message draws as a picture of something. */
const DRAWN_FENCE_RE = /^ {0,3}(`{3,}|~{3,})[ \t]*(?:mermaid|dot|graphviz|svg|html|plannotator-diagram)\b[^\n]*\n[\s\S]*?^ {0,3}\1[ \t]*$/gm;

/** `text` with its pictures and drawn diagrams taken out: they are about the question they stand before. */
const words = (text: string) => text.replace(DRAWN_FENCE_RE, "").replace(PICTURE_RE, "").replace(/\n[ \t]*(\n[ \t]*)+\n/g, "\n\n").trim();

/**
 * What the message says about the question `key`, as written: the text before its first block, and, for a later
 * question, that opening's words (its pictures and diagrams stay with the first question) and the text between the
 * block before it and its own. "" when there is none or no such question.
 */
export function questionProse(markdown: string, key: string): string {
  if (typeof markdown !== "string" || !markdown.includes(":::question")) return "";
  const own = findQuestionBlocks(markdown, { frontmatter: false }).find((b) => b.key === key);
  if (!own) return "";
  // Cards only: a callout (`:::note`) is part of what the message says, not a card before this one.
  const blocks = findDirectiveBlocks(markdown, { frontmatter: false }).filter((b) => b.directiveKind.startsWith("question") || b.directiveKind === "action");
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const between = (from: number, to: number) => lines.slice(from, to).join("\n").trim();
  const before = blocks.filter((b) => b.endLine < own.startLine);
  const opening = between(0, blocks[0]!.startLine - 1);
  if (!before.length) return opening;
  return [words(opening), between(before.at(-1)!.endLine, own.startLine - 1)].filter(Boolean).join("\n\n");
}

/**
 * `markdown` with the question `key`'s block carrying `questionAround`'s items as `Shows:` lines before its closing
 * `:::`. Unchanged when there is nothing to bring or no such question. `drawn` is text already shown above the card:
 * what it names is not listed a second time.
 */
export function withQuestionAround(markdown: string, key: string, drawn = ""): string {
  const shown = new Set([...drawn.matchAll(PICTURE_RE), ...drawn.matchAll(LINK_RE)].map((m) => path(m[2]!)));
  const items = questionAround(markdown, key).filter((item) => !shown.has(path(item.src)));
  if (items.length === 0) return markdown;
  const block = findQuestionBlocks(markdown, { frontmatter: false }).find((b) => b.key === key)!;
  const lines = markdown.split("\n");
  const blockLines = block.text.split("\n");
  // The prompt's indent: a `Shows:` line is read only at the block's own indent.
  const prompt = blockLines.slice(1).find((l) => l.trim() !== "") ?? "";
  const indent = prompt.match(/^\s*/)?.[0] ?? "";
  const closed = block.endLine > block.startLine && DIRECTIVE_CLOSE_RE.test(lines[block.endLine - 1] ?? "");
  const at = closed ? block.endLine - 1 : block.endLine;
  const shows = items.map((item) => `${indent}Shows: ${item.kind === "image" ? "!" : ""}[${item.label || (item.kind === "link" ? path(item.src).split("/").pop() : "")}](${item.src})`);
  return [...lines.slice(0, at), ...shows, ...lines.slice(at)].join("\n");
}
