/**
 * The order of the `@` list. Every typed word, in any order, must start a word of the agent's name, kind, project, computer or thread (or stand inside its name
 * or project); the best match is first, then the agents in this thread, then the last used. The agents the list can
 * start (`newAgents.ts`) come after them, or lead once "new" is typed. An agent nothing wakes shows only when
 * it matches and no agent that wakes does. Pure.
 */
import type { TagOption } from './tags';
import { isNewAgent, nameShown, newAgent, type NewAgent } from './thread/newAgents';

export interface AtRow extends TagOption {
  /** When it last worked, for the order. */
  used?: number;
  /** In this thread already. */
  here?: boolean;
  /** Its computer's name, only when it is not the thread's. */
  computer?: string;
  thread?: string;
}

const fold = (text: string | null | undefined) => (text ?? '').toLowerCase().normalize('NFC');
const wordsOf = (text: string) => text.split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);

/** The name a row shows: a token's own "(spaces)" goes when the project or computer after it says the same. */
export function shownName(row: AtRow): string {
  if (row.name) return row.name;
  const inner = row.label.startsWith(`${row.agent} (`) && row.label.endsWith(')') ? row.label.slice(row.agent.length + 2, -1) : null;
  return inner !== null && (inner === row.project || inner === row.computer) ? row.agent : row.label;
}

interface Read { row: AtRow; name: string; names: string[]; kind: string; kinds: string[]; project: string; projects: string[]; thread: string[]; computer: string[] }
const reads = new WeakMap<TagOption, Read>();
function readOf(row: AtRow): Read {
  let read = reads.get(row);
  if (!read) {
    const [name, kind, project] = [fold(shownName(row)), fold(row.agent), fold(row.project)];
    read = { row, name, names: wordsOf(name), kind, kinds: wordsOf(kind), project, projects: wordsOf(project), thread: wordsOf(fold(row.thread)), computer: wordsOf(fold(row.computer)) };
    reads.set(row, read);
  }
  return read;
}

/** How well one typed word finds a row, 0 the best, or null. `common`: most rows are of this kind, so its kind says little. */
function wordRank(read: Read, word: string, common: boolean): number | null {
  const starts = (words: string[]) => words.some((w) => w.startsWith(word));
  if (read.name.startsWith(word)) return 0;
  if (!common && read.kind.startsWith(word)) return 1;
  if (starts(read.names)) return 2;
  if (starts(read.projects) || read.project.startsWith(word)) return 3;
  if (starts(read.thread)) return 4;
  if (starts(read.computer)) return 5;
  if (starts(read.kinds)) return 6;
  if (word.length > 2 && (read.name.includes(word) || read.project.includes(word))) return 7;
  return null;
}

const byUse = (a: AtRow, b: AtRow) => Number(!a.taggable) - Number(!b.taggable) || Number(!!b.here) - Number(!!a.here) || (b.used ?? 0) - (a.used ?? 0);

/** The starts what was typed asks for: "new", then any words of a kind or a folder; or a kind's name alone. */
function startsFor(starts: readonly NewAgent[], words: readonly string[], tagged: ReadonlySet<string>): NewAgent[] {
  const seen = new Set<string>();
  const next = starts.filter((s) => s.start.folder.id === s.start.home && !tagged.has(s.id) && !seen.has(s.host!) && seen.add(s.host!));
  const asked = words[0] === 'new';
  const rest = asked ? words.slice(1) : words;
  if (rest.length === 0) return next;
  // "cod" is Codex before Claude Code.
  const leads = (s: NewAgent) => Number(!fold(s.start.agent.name).startsWith(rest[0]!));
  return [...next].sort((a, b) => leads(a) - leads(b)).flatMap((option) => {
    const { start } = option;
    const kinds = wordsOf(fold(start.agent.name));
    const place = rest.filter((word) => !kinds.some((kind) => kind.startsWith(word)));
    if (!asked && (place.length === rest.length || rest.some((word) => word.length < 2))) return [];
    if (place.length === 0) return [option];
    // In another folder: "@new spaces", "@new codex spaces".
    const found = start.folders.filter((folder) => place.every((word) => wordsOf(fold(folder.name)).some((w) => w.startsWith(word))));
    return found.flatMap((folder) => {
      for (let at = 1; ; at++) {
        const one = newAgent({ ...start, folder, at });
        if (!tagged.has(one.id) && !nameShown(one)) return [one];
      }
    });
  });
}

/** What `query` finds, best first, then every kind it can start on one line (`inline`) unless the starts lead. */
export function atList(options: readonly TagOption[], query: string, tagged: ReadonlySet<string>): TagOption[] {
  const rows = atRows(options, query, tagged);
  return rows.length === 0 || isNewAgent(rows[0]!) ? rows : rows.map((row) => (isNewAgent(row) ? { ...row, inline: true as const } : row));
}

function atRows(options: readonly TagOption[], query: string, tagged: ReadonlySet<string>): TagOption[] {
  const words = wordsOf(fold(query));
  const agents = (options as readonly AtRow[]).filter((o) => !isNewAgent(o) && !tagged.has(o.id));
  const starts = startsFor(options.filter(isNewAgent), words, tagged);
  const quiet = (o: AtRow) => !o.wakes && !o.here;
  if (words.length === 0) return query.trim() ? [] : [...agents.filter((o) => !quiet(o)).sort(byUse), ...starts];
  const kinds = new Map<string, number>();
  for (const o of agents) if (!quiet(o)) kinds.set(o.agent, (kinds.get(o.agent) ?? 0) + 1);
  const awake = [...kinds.values()].reduce((sum, n) => sum + n, 0);
  const find = (rows: readonly AtRow[]) =>
    rows
      .flatMap((row) => {
        const read = readOf(row);
        const common = (kinds.get(row.agent) ?? 0) * 2 > awake;
        let rank = read.name.startsWith(fold(query).trim()) ? -1 : 0;
        for (const word of words) {
          const one = wordRank(read, word, common);
          if (one === null) return [];
          rank += one;
        }
        return [{ row, rank }];
      })
      .sort((a, b) => Number(!a.row.taggable) - Number(!b.row.taggable) || a.rank - b.rank || byUse(a.row, b.row))
      .map(({ row }) => row);
  const found = find(agents.filter((o) => !quiet(o)));
  const foot = starts.length === 0 && found.length > 0 ? startsFor(options.filter(isNewAgent), [], tagged) : starts;
  const all = words[0] === 'new' ? [...starts, ...found] : [...found, ...foot];
  if (all.length > 0) return all;
  // "ne", on the way to "new".
  if (words.length === 1 && 'new'.startsWith(words[0]!)) return startsFor(options.filter(isNewAgent), ['new'], tagged);
  // Nothing that wakes: the agents that only read the Inbox, one row for those that read the same.
  const said = new Set<string>();
  return find(agents.filter(quiet)).filter((o) => {
    const reads = `${o.name ?? o.agent}\n${o.project ?? ''}\n${o.computer ?? ''}`;
    return !said.has(reads) && said.add(reads);
  });
}

/** A row found only by its thread's name, which the row then shows. */
export function foundByThread(option: AtRow, query: string): boolean {
  if (!option.thread) return false;
  const read = readOf(option);
  return wordsOf(fold(query)).some((word) => {
    const at = wordRank(read, word, false);
    return at === 4;
  });
}
