/**
 * Rename… in "Who gets this reply" (`RecipientRename`), for a computer's list and a phone's sheet alike: which row's ⋯
 * menu is open, which row shows the host's field, and focus back to that row's ⋯ when the field closes with Enter or
 * Escape (the sidebar agent row's rule). The list closing takes the menu and the field with it.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { RecipientRename, RecipientRow } from '../types';

export interface RowRename {
  /** The row whose name is the field now, or null. */
  renaming: string | null;
  /** The row whose ⋯ menu is open, or null. */
  menuFor: string | null;
  /** The menu or the field is open: Escape is theirs, not the list's. */
  holdsEscape: boolean;
  onMenu: (session: string, open: boolean) => void;
  start: (session: string) => void;
  /** One step back where the list's own Escape cannot reach them (a phone's sheet): the menu closes, else the field (focus to its ⋯). */
  cancel: () => void;
  field: (row: RecipientRow, name: string) => ReactNode;
}

/** A row gets the ⋯: the host renames (`rename`), it is an agent's row (never a start row), and the host offers it. */
export function renameOffers(rename: RecipientRename | undefined, row: RecipientRow): boolean {
  return !!rename && !row.start && (rename.offers?.(row) ?? true);
}

export function useRowRename(rename: RecipientRename | undefined, open: boolean, doc: () => Document | null): RowRename {
  const [renaming, setRenaming] = useState<string | null>(null);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const back = useRef<string | null>(null);
  useEffect(() => {
    if (open) return;
    setRenaming(null);
    setMenuFor(null);
  }, [open]);
  useEffect(() => {
    const session = back.current;
    if (renaming !== null || session === null) return;
    back.current = null;
    const more = [...(doc()?.querySelectorAll<HTMLElement>('[data-recipient-list] [data-recipient-more]') ?? [])].find((el) => el.dataset.recipientMore === session);
    more?.focus({ preventScroll: true });
  }, [renaming, doc]);
  return {
    renaming: rename ? renaming : null,
    menuFor: rename ? menuFor : null,
    holdsEscape: !!rename && (renaming !== null || menuFor !== null),
    onMenu: (session, next) => setMenuFor((now) => (next ? session : now === session ? null : now)),
    start: (session) => {
      setMenuFor(null);
      setRenaming(session);
    },
    cancel: () => {
      if (menuFor !== null) return setMenuFor(null);
      back.current = renaming;
      setRenaming(null);
    },
    field: (row, name) =>
      rename?.field({
        row,
        name,
        done: (refocus) => {
          back.current = refocus ? row.session : null;
          setRenaming(null);
        },
      }) ?? null,
  };
}
