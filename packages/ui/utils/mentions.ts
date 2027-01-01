/**
 * The `@` grammar for a PLAIN TEXTAREA comment composer, and the one place it
 * is spelled in this package.
 *
 * These are the host's own rules, ported as pure functions so the package can
 * own the typing behavior while the host owns the people: the trigger regex,
 * the word-boundary guard that keeps `a@b.com` from opening a menu, the
 * readable `@Label` insertion, and the surviving-token rule that keeps the
 * body and the reported mention ids from ever disagreeing about who was named.
 *
 * Nothing here touches the DOM, fetches, or persists. A composer with no
 * `mentionSource` never calls any of it.
 */
import type { ReactNode } from 'react';

/** One pickable identity, supplied by the host. */
export interface MentionPerson {
  /** Opaque host id (a user id, a credential id). Reported back verbatim. */
  readonly id: string;
  readonly kind: 'user' | 'agent';
  readonly label: string;
  /** Right-aligned hint shown after the label (an email, "Agent"), or null. */
  readonly detail: string | null;
  /**
   * Optional avatar drawn before the label (0.43.2): an image when `url` is
   * given, else `initials` on a tinted disc (`tint` is any CSS color; absent
   * means the muted surface). Absent → no avatar column, the 0.43.1 row.
   */
  readonly avatar?: { readonly url?: string; readonly initials?: string; readonly tint?: string };
  readonly mark?: ReactNode;
  /** Drawn on one line with the inline people beside it, the last of the list: Up and Down take the line as one row, Left and Right move along it. */
  readonly inline?: true;
  /**
   * Whether this person can open the document. Host data: rows render
   * identically either way, and a `false` row is only special when the host
   * supplied `onPickBlocked` (see `MentionSource`).
   */
  readonly canOpen: boolean;
  /**
   * Optional group heading: consecutive people with the same
   * `group` are drawn under one heading, as a `role="group"` labelled by it
   * (the Inbox groups agents by kind). Absent on every person → the flat
   * list, exactly as before.
   */
  readonly group?: string;
  /**
   * Other names a query finds this person by (a name the host's person gave
   * it). The menu leads the row with the first (`mentionName`), so a row found
   * by it shows what was typed, as the Inbox's reply box does; the token stays
   * `label`.
   */
  readonly alsoKnownAs?: readonly string[];
}

/** The name the menu draws on a person's row: its first other name, else its label. Never the token (`mentionToken`). */
export function mentionName(person: MentionPerson): string {
  return person.alsoKnownAs?.[0] ?? person.label;
}

/** The opt-in `@` mention source for `CommentPopover`'s composer. */
export interface MentionSource {
  /** The people this composer may offer. An empty list shows `emptyNotice`. */
  readonly people: readonly MentionPerson[];
  /**
   * The honest-empty row's text when there is no one to offer, or null/absent
   * to keep the menu closed instead.
   */
  readonly emptyNotice?: string | null;
  /** Optional heading drawn above the list ("People in this workspace"). Absent → no heading row. */
  readonly heading?: string | null;
  /**
   * Optional class appended to each `@Label` chip the composer paints in its
   * text (0.44.0), for a host that wants its own chip look.
   *
   * THE METRIC RULE IS THE HOST'S TO KEEP: the chip is painted by an overlay
   * mirrored behind a transparent-text textarea, so it may change COLOR,
   * BACKGROUND, BORDER-RADIUS, BOX-SHADOW and TEXT-DECORATION only. Anything
   * that moves a glyph — padding, margin, border width, font-weight,
   * letter-spacing, font-size — drifts the painted text off the textarea's
   * own layout and takes the caret with it. Fake a pill's breathing room
   * with `box-shadow: 0 0 0 Npx <background>`, which paints without
   * occupying space.
   */
  readonly tokenClassName?: string;
  /** Fires on every text change with the ids whose token still survives in the body. */
  readonly onMentionsChange?: (ids: readonly string[]) => void;
  /** Ids the words tag that came back with them (a kept draft): tagged again while their token stands in the body. */
  readonly restoreIds?: readonly string[];
  /** Names that are someone's here: a picked name the words go on to make a longer one of these ("@Claude Code", then " 2") names nobody picked. */
  readonly fullNames?: ReadonlySet<string>;
  /**
   * Which kinds of people this composer offers. Absent → users only,
   * as before (an agent is not taggable in a host's comments by default). A
   * host whose agents can be tagged (the Inbox) passes `['agent']` or both.
   */
  readonly kinds?: readonly MentionPerson['kind'][];
  /**
   * Whether a query also matches the `detail` line. Absent → true, as
   * before. A host whose detail is incidental (the Inbox's "billing-api ·
   * idle") passes false, so `@p` finds Pi, not every row with a "p" in it.
   */
  readonly matchDetail?: boolean;
  /**
   * Optional line drawn under the composer field, from the people
   * the draft still tags: a host's "Goes to …" and heads-up. Absent → nothing
   * is drawn, as before.
   */
  readonly renderNotice?: (tagged: readonly MentionPerson[]) => ReactNode;
  /**
   * A `canOpen: false` person was picked. When supplied, NOTHING is inserted
   * and the host shows its own no-access affordance. When absent, such a
   * person inserts like any other.
   */
  readonly onPickBlocked?: (person: MentionPerson) => void;
  /**
   * Match by name: the query may hold one space ("@Dana Ru") and ends at a second, and a user is found from the start
   * of any word of their name. Absent → today's trigger and matching.
   */
  readonly names?: boolean;
  /**
   * The host's own search: what `query` offers, in its order, less the ids tagged already. With it a query starts right
   * after the `@` ("@ noon" is words), and a tag already in the words is never searched again. Absent → the rules above.
   */
  readonly match?: (query: string, tagged: ReadonlySet<string>) => readonly MentionPerson[];
  /** One extra row after the matches, for what was typed, or null for none. Absent → no extra row. */
  readonly offer?: (query: string, found: readonly MentionPerson[]) => MentionPerson | null;
}

/**
 * THE trigger: `@` plus a word-ish query, anchored at the caret. The
 * word-boundary check that makes `a@b.com` safe is the caller's (below),
 * because a textarea walks the string.
 */
export const MENTION_QUERY_RE = /@[\p{L}\p{M}\p{N}_ .-]*$/u;

/** A host's `names` trigger: at most two words, so a name with a space can be typed ("@Dana Ru"); a second space ends it. */
const NAME_QUERY_RE = /@[\p{L}\p{M}\p{N}_.-]{0,40}(?: [\p{L}\p{M}\p{N}_.-]{0,40})?$/u;

/**
 * Sanitize a display label for the inserted token: byte shapes that would
 * break a `[@…](…)` link grammar are replaced and whitespace collapsed, so a
 * host that later rewrites the body into links reads back what it wrote.
 */
export function sanitizeMentionLabel(label: string): string {
  return label
    .replace(/[[\]|\n\r]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

export interface MentionTrigger {
  /** What was typed after the `@`, trimmed and lowercased for matching. */
  readonly query: string;
  /** Offset of the `@` itself, so a pick can swallow it. */
  readonly from: number;
  /** Offset just past the typed query (the caret). */
  readonly to: number;
}

/**
 * The trigger under the caret, or null. The word-boundary check is the whole
 * email guard: the character before the `@` must be a line start or
 * whitespace, so typing `a@b.com` never opens the picker.
 */
export function mentionTrigger(text: string, caret: number, names = false): MentionTrigger | null {
  const before = text.slice(0, caret);
  const match = (names ? NAME_QUERY_RE : MENTION_QUERY_RE).exec(before);
  if (match === null) return null;
  const from = match.index;
  if (from > 0) {
    const prior = before.charAt(from - 1);
    if (!/\s/u.test(prior)) return null;
  }
  // `from`/`to` are offsets into the text as typed; only the query is normalized.
  return { query: foldMentionText(match[0].slice(1).trim()), from, to: caret };
}

/**
 * Text as a query compares it: lowercased and in NFC, so a name typed with a
 * decomposed accent ("Rene" + U+0301) finds the stored "René", and back.
 */
function foldMentionText(text: string): string {
  return text.toLowerCase().normalize('NFC');
}

/**
 * The people this trigger offers: users only by default (an agent is not
 * taggable in a comment unless the host says so with `kinds`), never one
 * already tagged in this draft, de-duplicated by id, and filtered on label or
 * detail once a query character exists.
 */
export function mentionMatches(
  people: readonly MentionPerson[],
  trigger: MentionTrigger,
  alreadyTagged: ReadonlySet<string>,
  kinds: readonly MentionPerson['kind'][] = ['user'],
  matchDetail = true,
  names = false,
): readonly MentionPerson[] {
  const seen = new Set<string>();
  // A trigger built by hand (not by `mentionTrigger`) compares the same way.
  const query = foldMentionText(trigger.query);
  return people.filter((person) => {
    if (!kinds.includes(person.kind)) return false;
    if (alreadyTagged.has(person.id) || seen.has(person.id)) return false;
    seen.add(person.id);
    if (query === '') return true;
    // With `names`, a user is found from the start of any word of their name ("ruiz", "dana r").
    const finds = names && person.kind === 'user' ? (name: string) => startsAWord(foldMentionText(name), query) : (name: string) => foldMentionText(name).includes(query);
    return finds(person.label) || (person.alsoKnownAs ?? []).some(finds) || (matchDetail && finds(person.detail ?? ''));
  });
}

function startsAWord(name: string, query: string): boolean {
  const words = name.replace(/\s+/gu, ' ').trim();
  return words.startsWith(query) || words.includes(` ${query}`);
}

/** The readable token this person's name becomes in the body. */
export function mentionToken(person: MentionPerson): string {
  return `@${sanitizeMentionLabel(person.label)}`;
}

/**
 * Picking: the typed `@query` is replaced by the readable token plus one
 * space, and the caret lands after it.
 */
export function applyMentionPick(
  text: string,
  trigger: MentionTrigger,
  person: MentionPerson,
): { readonly text: string; readonly caret: number } {
  const insert = `${mentionToken(person)} `;
  return {
    text: text.slice(0, trigger.from) + insert + text.slice(trigger.to),
    caret: trigger.from + insert.length,
  };
}

/** Whether the words at `at` go on from `token` to all of a longer name of `fullNames`. */
export function saysLongerName(text: string, at: number, token: string, fullNames: ReadonlySet<string> | undefined): boolean {
  for (const name of fullNames ?? []) {
    const other = `@${sanitizeMentionLabel(name)}`;
    if (other.length > token.length && other.startsWith(token) && text.startsWith(other, at) && !/^[\p{L}\p{N}_-]/u.test(text.slice(at + other.length))) return true;
  }
  return false;
}

/**
 * The people a draft still tags. A token the author deleted from the text
 * stops being a tag: the body and the reported ids never disagree about who
 * was named, which is what makes the readable `@Name` honest.
 */
export function survivingMentions(
  text: string,
  tagged: readonly MentionPerson[],
  fullNames?: ReadonlySet<string>,
): readonly MentionPerson[] {
  const tokens = tagged.map(mentionToken);
  // An occurrence that is the start of a longer tagged token belongs to that
  // token ("@Fix" in "@Fix login" when "Fix login" is tagged too). Anything
  // else still counts as before, whatever follows it ("@Ann2", "@Annさん").
  const standsAt = (token: string, at: number) =>
    !tokens.some((other) => other.length > token.length && other.startsWith(token) && text.startsWith(other, at)) && !saysLongerName(text, at, token, fullNames);
  return tagged.filter((_, index) => {
    const token = tokens[index]!;
    for (let at = text.indexOf(token); at !== -1; at = text.indexOf(token, at + 1)) {
      if (standsAt(token, at)) return true;
    }
    return false;
  });
}
