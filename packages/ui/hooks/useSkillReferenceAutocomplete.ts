import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type React from 'react';
import {
  filterSkillCatalog,
  findSkillReferenceTokens,
  findSkillTrigger,
  insertSkillReference,
  type SkillCatalogEntry,
  type SkillReferenceToken,
  type SkillTriggerContext,
  uniqueSkillReferences,
} from '../utils/skillReferences';
import { fetchSkillCatalog, getCachedSkillCatalog, isSkillCatalogFetchDeferred, onSkillCatalogReload } from '../utils/skillCatalog';
import { replaceUndoably } from '../utils/undoableEdit';
import { isImeCompositionKey } from '../utils/commentSubmitKey';

export interface SkillReferenceMenuState {
  items: SkillCatalogEntry[];
  /** Explicitly activated row, or null — the menu opens with NOTHING active. */
  activeIndex: number | null;
  query: string;
}

export interface UseSkillReferenceAutocompleteResult {
  /** Open menu state, or null. Render SkillReferenceMenu from this. */
  menu: SkillReferenceMenuState | null;
  /** Call FIRST in the textarea's onKeyDown; true means the event was consumed. */
  onKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement>) => boolean;
  /** Call from the textarea's onSelect (fires on every caret move + input). */
  onSelect: () => void;
  /**
   * Call from the textarea's onChange with the input's `inputType`, in place of `onSelect` there. It reads the caret
   * as `onSelect` does; with `quietOnDelete` it also keeps a list from opening on a deletion.
   */
  onEdit: (inputType?: string) => void;
  /** Insert the given menu item at the active trigger. */
  select: (index: number) => void;
  /** Human-only skills currently referenced in the text (drives the composer warning). */
  humanOnlyReferences: SkillCatalogEntry[];
  /** Positioned reference occurrences in the text (drives the composer highlight overlay). */
  referenceTokens: SkillReferenceToken[];
}

/**
 * Skill-reference autocomplete for a comment textarea. Typing `/` or `$` at
 * the start of a word opens a menu of the user's global agent skills; the
 * catalog is fetched lazily (memory-cached, never persisted). With no catalog
 * (endpoint absent, discovery failed, no skills installed) every path here is
 * inert and the textarea behaves exactly as before.
 *
 * NO-PRESELECTION INVARIANT (do not weaken — an adversarial review proved the
 * failure): the menu opens with no row active, and while no row is active
 * Enter, Tab, and every other typing key behave exactly as if the menu were
 * not open — "This costs $" + Enter is a newline, "cd /" + Tab leaves the
 * field. A row becomes active ONLY via explicit keyboard navigation
 * (ArrowDown from none lands on the FIRST row, ArrowUp from none on the
 * LAST) — and on a BARE trigger (zero query characters) even the arrows pass
 * through to the textarea and dismiss the menu, because in a multi-line
 * composer "cost: $" + ArrowUp means caret navigation, not menu navigation;
 * arrows engage the menu only once a query character was typed. Only with an
 * active row do Enter and Tab insert. Pointer hover never activates a
 * row (a menu rendered over the composer sits exactly where the mouse rests
 * while typing); a pointer CLICK inserts directly and never arms Enter.
 * Continuing to type re-filters the list and DISARMS any active row, so an
 * activation always refers to the exact list the user saw. Escape clears the
 * active row and dismisses the menu when the user has engaged with it (a row
 * is active or a query was typed); on a bare-trigger menu with no engagement
 * it passes through, so Escape still closes the composer in one press.
 * `bareEscapeDismisses` (default off) makes Escape close any open menu first,
 * for a composer where Escape costs more than a press (the Inbox's compose
 * dialog asks whether to keep a draft).
 */
export function useSkillReferenceAutocomplete(options: {
  text: string;
  setText: (text: string) => void;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  enabled: boolean;
  bareEscapeDismisses?: boolean;
  /**
   * Which catalog entries this composer offers and paints (a host's per-place
   * rule, e.g. the Inbox's `/review-recheck` only in a reviewed thread).
   * Absent: every entry, as before. Keep its identity stable across renders.
   */
  catalogFilter?: (entry: SkillCatalogEntry) => boolean;
  /**
   * A host's own commands (opt-in; the Inbox's `/side`): rows the `/` list offers that are not skills. They are
   * listed after the catalog's leading host-served rows (root `plannotator`), a skill with the same name wins, and
   * `$` never lists them. Picking one inserts nothing: the typed trigger leaves the text (`setText`) and `onCommand`
   * gets the row and the words that are left. A command typed and not picked is plain text: never painted, never a
   * reference. Absent: none, as before. Keep its identity stable across renders.
   */
  commands?: readonly SkillCatalogEntry[];
  onCommand?: (command: SkillCatalogEntry, text: string) => void;
  /**
   * More skills for the catalog (opt-in; the Inbox's recipient's own skills): listed and painted with it, after it. A
   * catalog skill of the same name stays. Optional. Keep its identity stable across renders.
   */
  extraCatalog?: readonly SkillCatalogEntry[];
  /**
   * Keep the host-served rows (root `plannotator`) together at the top of the list whatever was typed (opt-in; pairs
   * with SkillReferenceMenu's `groupHostRows`, which draws them as their own group). Within each group the filter's
   * order stands. Absent: the filter's order alone, as before.
   */
  hostRowsFirst?: boolean;
  /**
   * The list opens when the person types, never because they deleted (opt-in; the Inbox's composers): holding
   * Backspace back into a `/name` already in the words keeps it shut. A list for the name being typed (open, or shut
   * for a moment by a typo) stays with it through a Backspace, as before. Needs `onEdit` from the onChange. Absent:
   * a deletion opens the list as a caret move does, as before.
   */
  quietOnDelete?: boolean;
  /**
   * Once a query character is typed, a row is active (opt-in; a one-line field where `/` only ever means a skill, the
   * Inbox's saved-emoji name): the row named exactly what was typed, else the first. Enter and Tab take it, the arrows
   * move from it; the list's order is unchanged. Typing re-filters and picks again. A bare trigger has no active row,
   * so its Enter is the field's. `'unfinished'` (a box whose Enter sends): none once a skill's whole name is typed, which
   * is a reference already, so Enter sends it. Absent: the no-preselection invariant above, as before.
   */
  firstActive?: boolean | 'unfinished';
}): UseSkillReferenceAutocompleteResult {
  const { text, setText, textareaRef, enabled, bareEscapeDismisses = false, catalogFilter, commands, onCommand, extraCatalog, hostRowsFirst = false, quietOnDelete = false, firstActive = false } = options;
  // Seed from the memory cache only when the surface opted in — a disabled
  // composer must stay inert even after another surface warmed the catalog.
  const [fullCatalog, setCatalog] = useState<SkillCatalogEntry[]>(() =>
    enabled ? getCachedSkillCatalog() : [],
  );
  const catalog = useMemo(() => {
    const own = new Set(fullCatalog.map((skill) => skill.name));
    const joined = extraCatalog?.length ? [...fullCatalog, ...extraCatalog.filter((skill) => !own.has(skill.name))] : fullCatalog;
    return catalogFilter ? joined.filter(catalogFilter) : joined;
  }, [fullCatalog, extraCatalog, catalogFilter]);
  const [caret, setCaret] = useState<number | null>(null);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  // Escape dismisses the menu for the trigger it was open on; the same trigger
  // does not reopen until the user leaves it (new trigger start clears this).
  const [dismissedStart, setDismissedStart] = useState<number | null>(null);
  // With `quietOnDelete`: the trigger a deletion brought the caret to, shut until the person types at it, and the
  // one they last typed at (its list goes with them through a typo's Backspace, even when the typo had shut it).
  const [quietStart, setQuietStart] = useState<number | null>(null);
  const typedStart = useRef<number | null>(null);

  // A reload (the host's catalog changed at its source) reads it again here too.
  const [reloads, setReloads] = useState(0);
  useEffect(() => (enabled ? onSkillCatalogReload(() => setReloads((n) => n + 1)) : undefined), [enabled]);

  // With `deferSkillCatalogFetch` on (the Inbox), don't fetch on mount or on
  // thread-scope reloads until the text actually holds a `/` or `$` trigger.
  const needsCatalog = !isSkillCatalogFetchDeferred() || text.includes('/') || text.includes('$');

  useEffect(() => {
    if (!enabled) return;
    if (!needsCatalog) {
      setCatalog(getCachedSkillCatalog());
      return;
    }
    let cancelled = false;
    fetchSkillCatalog().then((skills) => {
      if (!cancelled) setCatalog(skills);
    });
    return () => {
      cancelled = true;
    };
  }, [enabled, needsCatalog, reloads]);

  const trigger: SkillTriggerContext | null = useMemo(() => {
    if (!enabled || (catalog.length === 0 && !commands?.length) || caret === null) return null;
    return findSkillTrigger(text, caret);
  }, [enabled, catalog, commands, text, caret]);

  // What a `/` lists: the catalog, with the host's commands after its leading host-served rows.
  const slashList = useMemo(() => {
    const offered = commands?.filter((command) => !catalog.some((skill) => skill.name === command.name)) ?? [];
    if (offered.length === 0) return catalog;
    const lead = catalog.findIndex((skill) => skill.root !== 'plannotator');
    const at = lead === -1 ? catalog.length : lead;
    return [...catalog.slice(0, at), ...offered, ...catalog.slice(at)];
  }, [catalog, commands]);

  const items = useMemo(() => {
    if (!trigger) return [];
    const before = text.slice(0, trigger.start).trim();
    const listed = trigger.trigger === '/' ? slashList.filter((row) => !row.firstWordOnly || before === '') : catalog;
    const found = filterSkillCatalog(listed, trigger.query);
    return hostRowsFirst ? [...found.filter((row) => row.root === 'plannotator'), ...found.filter((row) => row.root !== 'plannotator')] : found;
  }, [catalog, hostRowsFirst, slashList, text, trigger]);

  const open = trigger !== null && items.length > 0 && trigger.start !== dismissedStart && trigger.start !== quietStart;

  // A new trigger start clears the dismissal memory (and a deletion's quiet, unless the deletion brought it there).
  const lastTriggerStart = useRef<number | null>(null);
  useEffect(() => {
    const start = trigger?.start ?? null;
    if (start !== lastTriggerStart.current) {
      lastTriggerStart.current = start;
      setDismissedStart(null);
      setQuietStart((quiet) => (quiet === start ? quiet : null));
    }
  }, [trigger]);

  // Any trigger change — a new trigger OR more typing re-filtering the same
  // one — disarms the active row. An activation must always refer to the
  // exact list the user was looking at when they pressed the arrow key.
  const triggerStart = trigger?.start ?? null;
  const triggerQuery = trigger?.query ?? null;
  useEffect(() => {
    setActiveIndex(null);
  }, [triggerStart, triggerQuery]);

  // Never let a stale activation point past the list (catalog refreshes can
  // shrink it without a query change). Out of range reads as "nothing active".
  // `firstActive`: the row named exactly what was typed, else the first; a bare trigger (nothing typed yet) has none.
  const defaultActive = useMemo(() => {
    if (!firstActive || !trigger || trigger.query.length === 0 || items.length === 0) return null;
    const exact = items.findIndex((row) => row.name === trigger.query);
    if (firstActive === 'unfinished' && exact >= 0 && catalog.includes(items[exact]!)) return null;
    const folded = exact >= 0 ? exact : items.findIndex((row) => row.name.toLowerCase() === trigger.query.toLowerCase());
    return folded >= 0 ? folded : 0;
  }, [catalog, firstActive, items, trigger]);
  const boundedActive =
    activeIndex !== null && activeIndex >= 0 && activeIndex < items.length ? activeIndex : defaultActive;

  const readCaret = useCallback(() => {
    const el = textareaRef.current;
    setCaret(el ? el.selectionStart : null);
  }, [textareaRef]);

  const onEdit = useCallback(
    (inputType?: string) => {
      readCaret();
      if (!quietOnDelete) return;
      const el = textareaRef.current;
      const next = el ? (findSkillTrigger(el.value, el.selectionStart)?.start ?? null) : null;
      if (!inputType?.startsWith('delete')) {
        typedStart.current = next;
        setQuietStart(null);
        return;
      }
      // The name being typed, or the list already open for it: it stays. Any other trigger a deletion reaches: shut.
      const typing = next !== null && (next === typedStart.current || (open && next === trigger?.start));
      if (!typing) typedStart.current = null;
      setQuietStart(typing ? null : next);
    },
    [open, quietOnDelete, readCaret, textareaRef, trigger],
  );

  // The caret a pick owes the field, placed in the commit that writes the new text (below), before the person can
  // type again. Placed only from a timer, a key pressed in between landed where the commit had left the caret (the
  // end), and the timer then pulled the caret back over it: a quick "/b" after a click came out "b/".
  const pendingCaret = useRef<{ el: HTMLTextAreaElement; text: string; caret: number } | null>(null);
  useLayoutEffect(() => {
    const pending = pendingCaret.current;
    if (!pending || pending.el.value !== pending.text) return;
    pendingCaret.current = null;
    if (!pending.el.isConnected) return;
    pending.el.focus();
    pending.el.setSelectionRange(pending.caret, pending.caret);
  });

  const select = useCallback(
    (index: number) => {
      const el = textareaRef.current;
      if (!trigger || !el) return;
      const item = items[index];
      if (!item || item.disabled) return;
      // A picked name is no longer the one being typed: a Backspace after the pick reaches it as a deletion.
      typedStart.current = null;
      if (commands?.includes(item) && item.marks) {
        // A command that marks the reply: its name goes into the words as the first word, and the host marks the reply.
        const inserted = `/${item.name} `;
        const written = text.slice(0, trigger.start) + inserted + text.slice(el.selectionStart);
        if (!replaceUndoably(el, trigger.start, el.selectionStart, inserted)) setText(written);
        setCaret(trigger.start + inserted.length);
        setActiveIndex(null);
        setDismissedStart(trigger.start);
        onCommand?.(item, written);
        const pending = { el, text: written, caret: trigger.start + inserted.length };
        pendingCaret.current = pending;
        return;
      }
      if (commands?.includes(item)) {
        // A command: the typed trigger goes, nothing is inserted, and focus is the host's to place.
        const rest = text.slice(0, trigger.start) + text.slice(el.selectionStart);
        // As the browser's own edit, so ⌘Z stays true (utils/undoableEdit.ts); else written as before.
        if (!replaceUndoably(el, trigger.start, el.selectionStart, '')) setText(rest);
        setCaret(trigger.start);
        setActiveIndex(null);
        setDismissedStart(trigger.start);
        onCommand?.(item, rest);
        return;
      }
      const result = insertSkillReference(text, el.selectionStart, trigger, item);
      // The pick is the browser's own edit, one ⌘Z step of its own (utils/undoableEdit.ts): a write of the value
      // left Chrome's undo replaying old steps onto the new words. Else (not focused, no execCommand) as before.
      if (!replaceUndoably(el, trigger.start, el.selectionStart, result.text.slice(trigger.start, result.caret))) setText(result.text);
      setCaret(result.caret);
      setActiveIndex(null);
      // Close deterministically. The DOM caret only moves in the 0ms timer
      // below, and React's select plugin can re-read the STALE caret before
      // then (mousedown/keydown fire onSelect), which would transiently
      // re-open the menu on the just-replaced query. Dismissing the trigger
      // start makes the close ordering-safe; the dismissal clears itself as
      // soon as the trigger changes (including to null when the caret lands).
      setDismissedStart(trigger.start);
      // Restore focus + caret once React commits the new value: in that commit (the layout effect above), else
      // here, for a host that commits the text later. Never once the person has typed since (the text changed):
      // their caret is already where they are typing.
      const pending = { el, text: result.text, caret: result.caret };
      pendingCaret.current = pending;
      setTimeout(() => {
        // The commit placed it already (a later pick replaced it): leave the caret where the person has it now.
        if (pendingCaret.current !== pending) return;
        pendingCaret.current = null;
        if (!el.isConnected || el.value !== result.text) return;
        el.focus();
        el.setSelectionRange(result.caret, result.caret);
      }, 0);
    },
    [commands, items, onCommand, setText, text, textareaRef, trigger],
  );

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>): boolean => {
      if (!open) return false;
      // IME composition: for Pinyin, Telex, 2-set Korean and friends the
      // composition buffer is ASCII, so the menu can be open exactly when
      // Enter means "commit this candidate" and the arrows drive the
      // candidate list. Never consume keys mid-composition. With bare
      // triggers opening the menu, this guard is MORE load-bearing than
      // before: the menu is open during more compositions.
      if (isImeCompositionKey(e)) return false;
      if (e.metaKey || e.ctrlKey || e.altKey) return false;
      switch (e.key) {
        case 'ArrowDown':
        case 'ArrowUp':
          // BARE trigger, zero query, nothing active: the arrows were aimed
          // at the textarea (proven regression: "first line\ncost: $" +
          // ArrowUp must move the caret up, not arm the menu's last row so
          // the next Enter inserts a skill). Dismiss the menu and pass the
          // key through. Once the user has typed a query character — or
          // engaged a row via a query — the arrows navigate the menu.
          if (boundedActive === null && trigger.query.length === 0) {
            setDismissedStart(trigger.start);
            return false;
          }
          e.preventDefault();
          if (e.key === 'ArrowDown') {
            setActiveIndex(boundedActive === null ? 0 : (boundedActive + 1) % items.length);
          } else {
            setActiveIndex(
              boundedActive === null
                ? items.length - 1
                : (boundedActive - 1 + items.length) % items.length,
            );
          }
          return true;
        case 'Enter':
        case 'Tab':
          // NO row active means these keys were NOT aimed at the menu:
          // Enter stays a newline, Tab still leaves the field. This is the
          // proven regression ("This costs $" + Enter); never consume here.
          if (boundedActive === null) return false;
          e.preventDefault();
          select(boundedActive);
          return true;
        case 'Escape':
          // Only consume Escape when the user engaged with the menu (typed a
          // query or activated a row). A bare-trigger menu the user ignored
          // must not cost an extra Escape on the way to closing the composer.
          if (!bareEscapeDismisses && boundedActive === null && trigger.query.length === 0) return false;
          e.preventDefault();
          e.stopPropagation();
          setActiveIndex(null);
          setDismissedStart(trigger.start);
          return true;
        default:
          return false;
      }
    },
    [bareEscapeDismisses, boundedActive, items.length, open, select, trigger],
  );

  const referenceTokens = useMemo(
    () => (enabled ? findSkillReferenceTokens(text, catalog) : []),
    [enabled, text, catalog],
  );

  // From the tokens above: one scan of the text a change, not two.
  const humanOnlyReferences = useMemo(
    () => (enabled ? uniqueSkillReferences(referenceTokens).filter((s) => s.humanOnly) : []),
    [enabled, referenceTokens],
  );

  return {
    menu: open ? { items, activeIndex: boundedActive, query: trigger.query } : null,
    onKeyDown,
    onSelect: readCaret,
    onEdit,
    select,
    humanOnlyReferences,
    referenceTokens,
  };
}
