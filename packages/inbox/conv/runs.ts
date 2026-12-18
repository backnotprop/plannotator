/** The conversation thread view (proposal): one word on <html data-thread="conv"> turns it on. */
export const convOn = (): boolean => typeof document !== 'undefined' && document.documentElement.dataset.thread === 'conv';

export interface RunMessage {
  id: string;
  created_at: string;
  author: { kind: string; host?: string; session?: string };
}

/** Messages this far apart are no longer one burst. */
export const RUN_GAP_MS = 10 * 60 * 1000;

const sender = (m: RunMessage) => (m.author.kind === 'agent' ? `agent/${m.author.host ?? ''}/${m.author.session ?? ''}` : m.author.kind);
const day = (iso: string) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
};

/** A message starts a run unless the one drawn just before it is the same sender, on the same day, within the gap. */
export function startsRun(before: RunMessage | null, message: RunMessage): boolean {
  if (!before) return true;
  if (sender(before) !== sender(message)) return true;
  if (day(before.created_at) !== day(message.created_at)) return true;
  return Math.abs(Date.parse(message.created_at) - Date.parse(before.created_at)) > RUN_GAP_MS;
}

/** Walks the feed in order. `between` says something else was drawn since the last message (a fold, a divider, a note). */
export function runWalk() {
  let last: RunMessage | null = null;
  return (message: RunMessage, previousInFeed: RunMessage | undefined, between: boolean): 'start' | 'more' => {
    const start = between || last !== (previousInFeed ?? null) || startsRun(last, message);
    last = message;
    return start ? 'start' : 'more';
  };
}

const FENCE_RE = /^(```|~~~)/;
const DIRECTIVE_RE = /^:::/;
const HEADING_RE = /^#{1,4}\s+(.+?)\s*#*$/;
const TABLE_RE = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/;

/** The body's prose lines: no code fences, no `:::` blocks (a question or an action item is drawn as its own card). */
function prose(body: string): string[] {
  const out: string[] = [];
  let fence = false;
  let directive = false;
  for (const line of body.split('\n')) {
    const t = line.trim();
    if (FENCE_RE.test(t)) { fence = !fence; continue; }
    if (fence) continue;
    if (DIRECTIVE_RE.test(t)) { directive = t !== ':::' ? true : false; continue; }
    if (directive) continue;
    out.push(line);
  }
  return out;
}

const plain = (text: string) =>
  text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~]/g, '')
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '')
    .replace(/^>\s?/, '')
    .trim();

export const REPORT_CHARS = 900;
export const REPORT_LINES = 12;
export const REPORT_HEADED_CHARS = 280;

/**
 * A report or a short update, from what the message is: its headings, tables and length. Two headings, a table, a
 * heading over a few lines of text, or a long text make a report. Never from a mark an agent sets.
 */
export function messageKind(body: string): 'update' | 'report' {
  const lines = prose(body).filter((l) => l.trim() !== '');
  const headings = lines.filter((l) => HEADING_RE.test(l.trim())).length;
  const chars = lines.reduce((n, l) => n + l.trim().length, 0);
  if (headings >= 2) return 'report';
  if (lines.some((l) => TABLE_RE.test(l))) return 'report';
  if (headings === 1 && chars >= REPORT_HEADED_CHARS) return 'report';
  return chars >= REPORT_CHARS || lines.length >= REPORT_LINES ? 'report' : 'update';
}

export interface ReportOutline {
  title: string;
  opening: string;
  sections: string[];
}

/** What a report shows closed: its first heading (else its first line), its opening words, its other headings. */
export function reportOutline(body: string): ReportOutline {
  const lines = prose(body).map((l) => l.trim());
  const headingAt = lines.findIndex((l) => HEADING_RE.test(l));
  const firstText = lines.findIndex((l) => l !== '');
  const titleAt = headingAt >= 0 && headingAt <= firstText + 2 ? headingAt : firstText;
  const title = titleAt < 0 ? '' : plain(lines[titleAt]!.replace(HEADING_RE, '$1'));
  const opening: string[] = [];
  const sections: string[] = [];
  let inOpening = true;
  for (let i = titleAt + 1; i < lines.length; i++) {
    const line = lines[i]!;
    const heading = line.match(HEADING_RE);
    if (heading) {
      inOpening = false;
      sections.push(plain(heading[1]!));
      continue;
    }
    if (!inOpening) continue;
    if (line === '') { if (opening.length > 0) inOpening = false; continue; }
    if (TABLE_RE.test(line) || line.startsWith('|')) { inOpening = false; continue; }
    opening.push(plain(line));
  }
  return { title, opening: opening.join(' ').slice(0, 320), sections };
}

/** `body` without the `:::question` blocks at these lines (1-based, closing line included), newest first safe. */
export function withoutBlocks(body: string, blocks: readonly { startLine: number; endLine: number }[]): string {
  if (blocks.length === 0) return body;
  const lines = body.split('\n');
  for (const b of [...blocks].sort((a, z) => z.startLine - a.startLine)) lines.splice(b.startLine - 1, b.endLine - b.startLine + 1);
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** "1 h 40", "25 min", "3 d": how long the oldest thing has waited. */
export function waitedWords(sinceIso: string, now: number): string {
  const minutes = Math.max(0, Math.round((now - Date.parse(sinceIso)) / 60000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${String(minutes % 60).padStart(2, '0')}` : ''}`;
  return `${Math.floor(minutes / (60 * 24))} d`;
}
