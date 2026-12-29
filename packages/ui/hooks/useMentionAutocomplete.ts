import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type React from 'react';
import {
  applyMentionPick,
  mentionMatches,
  mentionToken,
  mentionTrigger,
  survivingMentions,
  type MentionPerson,
  type MentionSource,
  type MentionTrigger,
} from '../utils/mentions';
import { mentionAnchorOf, type MentionAnchor } from '../components/MentionPicker';
import { replaceUndoably } from '../utils/undoableEdit';
import { isImeCompositionKey } from '../utils/commentSubmitKey';

export interface MentionMenuState {
  items: readonly MentionPerson[];
  /** Shown as one non-selectable row when `items` is empty. */
  emptyNotice: string | null;
  heading: string | null;
  /** Explicitly activated row, or null — the menu opens with NOTHING active. */
  activeIndex: number | null;
  /** Measured textarea rect the portaled picker is placed from. */
  anchor: MentionAnchor | null;
  query: string;
}

export interface UseMentionAutocompleteResult {
  /** Open menu state, or null. Render MentionPicker from this. */
  menu: MentionMenuState | null;
  /** Call in the textarea's onKeyDown; true means the event was consumed. */
  onKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement>) => boolean;
  /** Call from the textarea's onSelect and onChange (every caret move + input). */
  onSelect: () => void;
  /**
   * Call from the textarea's onChange with the input's `inputType`, in place of `onSelect` there. It reads the caret
   * as `onSelect` does; with `quietOnDelete` it also keeps the list from opening on a deletion.
   */
  onEdit: (inputType?: string) => void;
  /** Insert the given menu item at the active trigger. */
  select: (index: number) => void;
  /** The ids whose readable token still survives in the text. */
  mentionIds: readonly string[];
  /**
   * The same survivors as people, for a caller that needs their labels — the
   * composer paints each surviving token as a chip. Frozen-empty with no
   * source, the same treatment `mentionIds` gets.
   */
  mentions: readonly MentionPerson[];
}

/**
 * `@` mention autocomplete for a comment textarea, driven entirely by a
 * host-supplied `MentionSource`. With no source every path here is inert:
 * no listener is registered, no menu state is ever open, `mentionIds` stays
 * the same frozen empty array, and the composer renders and behaves exactly
 * as it did before the prop existed.
 *
 * NO-PRESELECTION INVARIANT (shared with `useSkillReferenceAutocomplete`):
 * the menu opens with no row active, and while no row is active Enter and
 * Tab behave exactly as if the menu were not open — a body that ends
 * "ping @" plus Enter is still a newline. A row becomes active only through
 * explicit keyboard navigation (ArrowDown from none lands on the FIRST row,
 * ArrowUp from none on the LAST) or a pointer click, which inserts directly.
 *
 * DELIBERATE DIFFERENCE from the `/` and `$` skill trigger: the arrows engage
 * this menu even on a BARE trigger (`@` with no query typed). `$` and `/` are
 * ordinary prose characters, so their menu must yield the arrows back to
 * caret navigation; `@` at a word boundary is an unambiguous tag gesture, and
 * typing `@` then ArrowDown is how the host's own reply box already behaves.
 * Escape closes the menu whenever it is visible, for the same reason.
 */
const NO_IDS: readonly string[] = Object.freeze([]);
const NO_PEOPLE: readonly MentionPerson[] = Object.freeze([]);
const ONE_TEXT = {};

export function useMentionAutocomplete(options: {
  text: string;
  setText: (text: string) => void;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  source?: MentionSource;
  /**
   * The list opens when the person types, never because they deleted (opt-in; the Inbox's composers): holding
   * Backspace back into an `@name` already in the words keeps it shut. A list for the name being typed stays with it
   * through a Backspace, as before. Needs `onEdit` from the onChange. Absent: as before.
   */
  quietOnDelete?: boolean;
  /** The words are out of the field while they are sent, and may come back: the tags wait with them, unreported. */
  wordsAway?: boolean;
  /**
   * Which text the field shows, for one that swaps between two (the reply on its way and the next one): each has its
   * own tags again when it is back, and words moved from one to the other keep theirs.
   */
  textKey?: object;
  /** Once a letter is typed the first row is active (opt-in; a box whose Enter sends), so Enter tags it. A bare `@` has none. */
  firstActive?: boolean;
}): UseMentionAutocompleteResult {
  const { text, setText, textareaRef, source, quietOnDelete = false, wordsAway = false, textKey = ONE_TEXT, firstActive = false } = options;
  const enabled = !!source;
  const [caret, setCaret] = useState<number | null>(null);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [tagged, setTagged] = useState<readonly MentionPerson[]>(NO_PEOPLE);
  const kept = useRef(new WeakMap<object, readonly MentionPerson[]>());
  const [shownKey, setShownKey] = useState(textKey);
  if (shownKey !== textKey) {
    setShownKey(textKey);
    const back = [...(kept.current.get(textKey) ?? []), ...(kept.current.get(shownKey) ?? [])];
    setTagged(back.filter((person, at) => back.findIndex((p) => p.id === person.id) === at));
  }
  const [anchor, setAnchor] = useState<MentionAnchor | null>(null);
  // Escape dismisses the menu for the trigger it was open on; the same trigger
  // does not reopen until the caret leaves it.
  const [dismissedStart, setDismissedStart] = useState<number | null>(null);
  // With `quietOnDelete`: the trigger a deletion brought the caret to, shut until the person types at it, and the
  // one they last typed at (its list goes with them through a typo's Backspace, even when the typo had shut it).
  const [quietStart, setQuietStart] = useState<number | null>(null);
  const typedStart = useRef<number | null>(null);

  const trigger: MentionTrigger | null = useMemo(() => {
    if (!enabled || caret === null) return null;
    const found = mentionTrigger(text, caret, source?.names ?? false);
    if (!found || !source?.match) return found;
    const typed = text.slice(found.from, caret);
    const past = (person: MentionPerson) => {
      const token = mentionToken(person);
      return typed.startsWith(token) && /^[^\p{L}\p{N}_-]/u.test(typed.slice(token.length));
    };
    return /^@\s/u.test(typed) || tagged.some(past) ? null : found;
  }, [enabled, text, caret, source?.names, source?.match, tagged]);

  // A token the author deleted stops being a tag, so the body and the
  // reported ids never disagree about who was named.
  const restoreKey = source?.restoreIds?.join('\n') ?? '';
  useEffect(() => {
    if (!restoreKey) return;
    const ids = new Set(restoreKey.split('\n'));
    const back = (source?.people ?? []).filter((person) => ids.has(person.id));
    if (back.length > 0) setTagged((prev) => [...prev, ...back.filter((person) => !prev.some((p) => p.id === person.id))]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restoreKey, source?.people]);
  const standing = useMemo(() => (wordsAway ? tagged : survivingMentions(text, tagged)), [text, tagged, wordsAway]);
  useEffect(() => {
    if (standing.length !== tagged.length) setTagged(standing);
    // An emptied text may be one just moved or taken by a Send: what it held is kept for the swap.
    if (text && !wordsAway) kept.current.set(textKey, standing);
  }, [standing, tagged, text, textKey, wordsAway]);
  // Still picked, so "@Claude Code 2nd" tags again once it is typed out, but not tagged while the words say another.
  const fullNames = source?.fullNames;
  const survivors = useMemo(() => (wordsAway || !fullNames ? standing : survivingMentions(text, standing, fullNames)), [text, standing, fullNames, wordsAway]);

  const taggedIds = useMemo(() => new Set(survivors.map((p) => p.id)), [survivors]);
  const mentionIds = useMemo(
    () => (enabled ? survivors.map((p) => p.id) : NO_IDS),
    [enabled, survivors],
  );
  const mentions = enabled ? survivors : NO_PEOPLE;

  const onMentionsChange = source?.onMentionsChange;
  const mentionsKey = mentionIds.join('\u0000');
  const lastReported = useRef<string | null>(null);
  useEffect(() => {
    if (!onMentionsChange) return;
    if (lastReported.current === mentionsKey) return;
    lastReported.current = mentionsKey;
    onMentionsChange(mentionIds);
    // mentionIds is keyed by mentionsKey; re-running on identity alone would
    // report the same ids on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mentionsKey, onMentionsChange]);

  const items = useMemo(() => {
    if (!source || !trigger) return [];
    if (source.match) return source.match(trigger.query, taggedIds);
    const found = mentionMatches(source.people, trigger, taggedIds, source.kinds, source.matchDetail ?? true, source.names ?? false);
    const extra = source.offer?.(trigger.query, found);
    return extra ? [...found, extra] : found;
  }, [source, trigger, taggedIds]);

  const emptyNotice = source?.emptyNotice ?? null;
  const heading = source?.heading ?? null;
  const open =
    trigger !== null
    && trigger.from !== dismissedStart
    && trigger.from !== quietStart
    && (items.length > 0 || !!emptyNotice);

  // A new trigger start clears the dismissal memory.
  const triggerStart = trigger?.from ?? null;
  const lastTriggerStart = useRef<number | null>(null);
  useEffect(() => {
    if (triggerStart !== lastTriggerStart.current) {
      lastTriggerStart.current = triggerStart;
      setDismissedStart(null);
      setQuietStart((quiet) => (quiet === triggerStart ? quiet : null));
    }
  }, [triggerStart]);

  // Any trigger change — a new one, or more typing re-filtering the same one —
  // disarms the active row, so an activation always refers to the exact list
  // the user was looking at.
  const triggerQuery = trigger?.query ?? null;
  useEffect(() => {
    setActiveIndex(null);
  }, [triggerStart, triggerQuery]);

  // Measure the composer while the menu is open (and follow scroll/resize).
  useEffect(() => {
    if (!open) {
      setAnchor(null);
      return;
    }
    const measure = () => setAnchor(mentionAnchorOf(textareaRef.current));
    measure();
    window.addEventListener('scroll', measure, true);
    window.addEventListener('resize', measure);
    return () => {
      window.removeEventListener('scroll', measure, true);
      window.removeEventListener('resize', measure);
    };
  }, [open, textareaRef, triggerStart, triggerQuery]);

  const boundedActive =
    activeIndex !== null && activeIndex >= 0 && activeIndex < items.length
      ? activeIndex
      : firstActive && trigger && trigger.query.length > 0 && items.length > 0 ? 0 : null;

  const readCaret = useCallback(() => {
    if (!enabled) return;
    const el = textareaRef.current;
    setCaret(el ? el.selectionStart : null);
  }, [enabled, textareaRef]);

  const onEdit = useCallback(
    (inputType?: string) => {
      readCaret();
      if (!enabled || !quietOnDelete) return;
      const el = textareaRef.current;
      const next = el ? (mentionTrigger(el.value, el.selectionStart, source?.names ?? false)?.from ?? null) : null;
      if (!inputType?.startsWith('delete')) {
        typedStart.current = next;
        setQuietStart(null);
        return;
      }
      // The name being typed, or the list already open for it: it stays. Any other trigger a deletion reaches: shut.
      const typing = next !== null && (next === typedStart.current || (open && next === trigger?.from));
      if (!typing) typedStart.current = null;
      setQuietStart(typing ? null : next);
    },
    [enabled, open, quietOnDelete, readCaret, textareaRef, trigger, source?.names],
  );

  const select = useCallback(
    (index: number) => {
      const el = textareaRef.current;
      if (!source || !trigger) return;
      const person = items[index];
      if (!person) return;
      if (person.canOpen === false && source.onPickBlocked) {
        // Nothing is inserted: the host owns the no-access affordance.
        source.onPickBlocked(person);
        setActiveIndex(null);
        setDismissedStart(trigger.from);
        return;
      }
      // A picked name is no longer the one being typed: a Backspace after the pick reaches it as a deletion.
      typedStart.current = null;
      const result = applyMentionPick(text, trigger, person);
      // The browser's own edit, one ⌘Z step of its own (utils/undoableEdit.ts); else written as before.
      if (!el || !replaceUndoably(el, trigger.from, trigger.to, result.text.slice(trigger.from, result.caret))) setText(result.text);
      setCaret(result.caret);
      setTagged((prev) => (prev.some((p) => p.id === person.id) ? prev : [...prev, person]));
      setActiveIndex(null);
      // Close deterministically: the DOM caret only moves in the timer below,
      // and React's select plugin can re-read the STALE caret before then,
      // transiently reopening the menu on the just-replaced query.
      setDismissedStart(trigger.from);
      setTimeout(() => {
        // Words typed since the pick (a fast typist, a busy page): the caret is already where they go.
        if (!el || !el.isConnected || el.value !== result.text) return;
        el.focus();
        el.setSelectionRange(result.caret, result.caret);
      }, 0);
    },
    [items, setText, source, text, textareaRef, trigger],
  );

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>): boolean => {
      if (!open || !trigger) return false;
      // Never consume keys mid-composition: for Pinyin, Telex and friends the
      // composition buffer is ASCII, so Enter can mean "commit this candidate".
      if (isImeCompositionKey(e)) return false;
      if (e.metaKey || e.ctrlKey || e.altKey) return false;
      switch (e.key) {
        case 'ArrowDown':
        case 'ArrowUp':
          if (items.length === 0) return false; // the empty-notice row is not navigable
          e.preventDefault();
          setActiveIndex(nextMentionRow(items, boundedActive, e.key === 'ArrowDown'));
          return true;
        case 'ArrowLeft':
        case 'ArrowRight': {
          // The caret's own keys, unless the line of inline people is the active row.
          if (e.shiftKey || boundedActive === null || !items[boundedActive]?.inline) return false;
          e.preventDefault();
          const next = boundedActive + (e.key === 'ArrowRight' ? 1 : -1);
          if (items[next]?.inline) setActiveIndex(next);
          return true;
        }
        case 'Enter':
        case 'Tab':
          // NO row active means these keys were NOT aimed at the menu: Enter
          // stays a newline, Tab still leaves the field.
          if (boundedActive === null) return false;
          e.preventDefault();
          select(boundedActive);
          return true;
        case 'Escape':
          e.preventDefault();
          e.stopPropagation();
          setActiveIndex(null);
          setDismissedStart(trigger.from);
          return true;
        default:
          return false;
      }
    },
    [boundedActive, items, open, select, trigger],
  );

  return {
    menu: open && trigger
      ? { items, emptyNotice, heading, activeIndex: boundedActive, anchor, query: trigger.query }
      : null,
    onKeyDown,
    onSelect: readCaret,
    onEdit,
    select,
    mentionIds,
    mentions,
  };
}

/** Up or Down from `active`: the inline people at the end are one row, entered at its first. */
export function nextMentionRow(items: readonly Pick<MentionPerson, 'inline'>[], active: number | null, down: boolean): number {
  const line = items.findIndex((person) => person.inline);
  const rows = line === -1 ? items.length : line + 1;
  const at = active === null ? null : Math.min(active, rows - 1);
  if (at === null) return down ? 0 : rows - 1;
  return (at + (down ? 1 : -1) + rows) % rows;
}
