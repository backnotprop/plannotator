import { useEffect, useRef, useState, type ReactNode } from 'react';
import { INBOX_INITIATIVE_NAME_MAX, type InboxInitiative } from '@plannotator/core/inbox-types';
import { inboxApi } from '../api';
import { INITIATIVE_SAVE_FAILED, initiativeRefusal, restoreInitiatives, type InitiativesRestored } from './initiativeUndo';
import { Icon } from '../icons';
import { Tip } from '../components/Tip';
import type { InboxToastModel } from '../components/Toast';
import { Modal } from '../components/Updates';
import type { TagChanged, TagsAcross } from '../tagsAcross';
import { initiativeDeletedToast } from './model';

/**
 * Tags (the filter's New tag… and Edit tags…): every
 * live one as a name to edit in place (Enter or leaving the field renames it)
 * with Delete, one click and no question (the owner, 2026-11-04: "delete
 * initiatives very simply without friction"): the toast's Undo brings it and
 * its cards back; a field to add one. Every change is its own write; the Board
 * reads the cards again. With `across` the list is the sidebar's, one tag per name
 * across the linked machines, and a rename, delete or Undo reaches each machine
 * that holds it as the sidebar's does (tagsAcross.ts); a new tag is this Inbox's.
 *
 * The Undo is the window's toast, which shows over this dialog too and stays
 * when it closes.
 */
export function InitiativesDialog({
  initiatives,
  start,
  phone,
  onClose,
  onChanged,
  onToast,
  fallbackFocus,
  across = null,
}: {
  initiatives: readonly InboxInitiative[];
  across?: TagsAcross | null;
  start: 'new' | 'edit';
  phone: boolean;
  onClose: () => void;
  /** An initiative was made, renamed or deleted: read the cards again. `made` names a new one. */
  onChanged: (made?: InboxInitiative) => void;
  onToast?: (toast: Omit<InboxToastModel, 'id'> | null) => void;
  /** Where focus goes on close when what opened it is gone (the menu item): the filter button. */
  fallbackFocus?: () => HTMLElement | null;
}) {
  const [adding, setAdding] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Deleted while the toast is up: their rows are gone at once, before the Board reads the cards again, and Undo brings them all back.
  const [deleted, setDeleted] = useState<readonly InboxInitiative[]>([]);
  const deletedNow = useRef(deleted);
  const open = useRef(true);
  // Where focus goes once the next render is drawn: a row's Delete, or the name field.
  const [focusTo, setFocusTo] = useState<{ kind: 'row'; id: string } | { kind: 'new' } | null>(null);
  const newField = useRef<HTMLInputElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!focusTo) return;
    const at = focusTo.kind === 'new' ? newField.current : inner.current?.querySelector<HTMLElement>(`[data-initiative-row="${focusTo.id}"] [data-initiative-delete]`);
    // An undone row comes back with the Board's next read: focus waits for it.
    if (!at) return;
    at.focus();
    setFocusTo(null);
  }, [focusTo, initiatives]);
  useEffect(() => {
    open.current = true;
    return () => void (open.current = false);
  }, []);
  const setGone = (next: readonly InboxInitiative[]) => {
    deletedNow.current = next;
    setDeleted(next);
  };
  /** One toast for all deleted while it is up, so its Undo brings them all back. */
  const offer = (gone: readonly InboxInitiative[], why?: string) => {
    setGone(gone);
    onToast?.({
      ...(why ? { icon: 'warn' as const, lead: why, wrap: true } : { icon: 'check' as const, ...initiativeDeletedToast(gone) }),
      about: 'deleted tags',
      onUndo: () => undo(gone),
      onGone: () => deletedNow.current === gone && setGone([]),
    });
  };
  const visible = initiatives.filter((i) => !deleted.some((gone) => gone.id === i.id));
  const remove = async (i: InboxInitiative) => {
    const gone = await run(async () => {
      if (!across) return (await inboxApi.changeInitiative(i.id, { op: 'delete' })).initiative;
      const { refused } = await across.change(i, { op: 'delete' });
      if (refused) throw refused;
      return i;
    });
    if (!gone) return;
    // Focus moves to the next row's Delete (the one before when it was the last), else the name field.
    const at = visible.findIndex((other) => other.id === i.id);
    const next = visible[at + 1] ?? visible[at - 1];
    setFocusTo(next ? { kind: 'row', id: next.id } : { kind: 'new' });
    offer([...deletedNow.current, i]);
    onChanged();
  };
  const undo = async (back: readonly InboxInitiative[]) => {
    setBusy(true);
    setError(null);
    const { restored, left, line, refused }: InitiativesRestored & Partial<TagChanged> = await (across ? across.restore(back) : restoreInitiatives(back));
    setBusy(false);
    const why = line ?? (refused ? (initiativeRefusal(refused) ?? INITIATIVE_SAVE_FAILED) : null);
    setError(why);
    // What came back shows on the next read; a refusal's read shows who took the name.
    onChanged();
    // Deleted meanwhile, or not brought back by a failed save: the Undo is offered again for those.
    const still = [...left, ...deletedNow.current.filter((i) => !back.some((b) => b.id === i.id))];
    if (still.length > 0) return offer(still, open.current ? undefined : (why ?? undefined));
    setGone([]);
    if (!open.current) return void (why && onToast?.({ icon: 'warn', lead: why, wrap: true }));
    // Undo's button is gone: focus never drops to the page.
    const last = restored.at(-1);
    setFocusTo(last ? { kind: 'row', id: last.id } : { kind: 'new' });
  };
  // The dialog first focuses its primary button: New tag… lands in the name field instead.
  useEffect(() => {
    if (start !== 'new') return;
    const frame = requestAnimationFrame(() => newField.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [start]);
  const run = async (work: () => Promise<InboxInitiative>): Promise<InboxInitiative | null> => {
    setBusy(true);
    setError(null);
    try {
      return await work();
    } catch (cause) {
      setError(initiativeRefusal(cause) ?? INITIATIVE_SAVE_FAILED);
      return null;
    } finally {
      setBusy(false);
    }
  };
  const add = async () => {
    const name = adding.replace(/\s+/g, ' ').trim();
    if (!name) {
      newField.current?.focus();
      return;
    }
    const made = await run(async () => (await inboxApi.createInitiative(name)).initiative);
    if (!made) return;
    setAdding('');
    onChanged(made);
    newField.current?.focus();
  };
  let body: ReactNode = null;
  if (visible.length > 0) {
    body = (
      <ul className="ib-inid-list" aria-label="Tags">
        {visible.map((i) => (
          <InitiativeRow
            key={i.id}
            initiative={i}
            busy={busy}
            onRename={async (name) => {
              let held: string | null = null;
              const renamed = await run(async () => {
                if (!across) return (await inboxApi.changeInitiative(i.id, { op: 'rename', name })).initiative;
                const taken = across.renameTaken(i, name);
                if (taken) throw taken;
                const done = await across.change(i, { op: 'rename', name });
                if (done.refused) throw done.refused;
                held = done.held?.message ?? null;
                return { ...i, name };
              });
              if (held) setError(held);
              if (renamed) onChanged();
              return renamed !== null;
            }}
            onDelete={() => void remove(i)}
          />
        ))}
      </ul>
    );
  }
  return (
    <Modal label="Tags" testId="initiatives" onClose={onClose} ownKeys fallbackFocus={fallbackFocus} className={`ib-inid${phone ? ' ib-inid-phone' : ''}`}>
      <div className="ib-dlg-in" ref={inner}>
        <div className="ib-dlg-head">
          <h2>Tags</h2>
          <button type="button" className="ib-ncd-x" aria-label="Close" onClick={onClose}>
            <Icon name="x" size={16} />
          </button>
        </div>
        {body}
        <form
          className="ib-inid-add"
          onSubmit={(event) => {
            event.preventDefault();
            void add();
          }}
        >
          <span className="ib-bflt-ico" aria-hidden="true">
            <Icon name="plus" size={14} />
          </span>
          <input
            ref={newField}
            type="text"
            className="ib-inid-in"
            placeholder="New tag"
            aria-label="New tag"
            maxLength={INBOX_INITIATIVE_NAME_MAX}
            value={adding}
            onChange={(event) => setAdding(event.target.value)}
            data-initiative-new-name=""
          />
          <button type="submit" className="ib-btn ib-sm" disabled={busy || !adding.trim()} data-initiative-add="">
            Add
          </button>
        </form>
        {error && (
          <p className="ib-error ib-inid-err" role="alert" data-initiative-error="">
            {error}
          </p>
        )}
        <div className="ib-acts-row">
          <button type="button" className="ib-btn ib-pri" onClick={onClose} data-initiatives-done="">
            Done
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** One initiative in the dialog: its name, edited in place, and Delete. */
function InitiativeRow({ initiative, busy, onRename, onDelete }: { initiative: InboxInitiative; busy: boolean; onRename: (name: string) => Promise<boolean>; onDelete: () => void }) {
  const [draft, setDraft] = useState(initiative.name);
  useEffect(() => setDraft(initiative.name), [initiative.name]);
  const commit = async () => {
    const name = draft.replace(/\s+/g, ' ').trim();
    if (!name || name === initiative.name) {
      setDraft(initiative.name);
      return;
    }
    if (!(await onRename(name))) setDraft(initiative.name);
  };
  return (
    <li className="ib-inid-row" data-initiative-row={initiative.id}>
      <span className="ib-bflt-ico" aria-hidden="true">
        <Icon name="hash" size={14} />
      </span>
      <input
        type="text"
        className="ib-inid-in"
        aria-label={`Name of ${initiative.name}`}
        maxLength={INBOX_INITIATIVE_NAME_MAX}
        value={draft}
        dir="auto"
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => void commit()}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            void commit();
          }
        }}
        data-initiative-name=""
      />
      <Tip content="Delete">
        <button
          type="button"
          className="ib-iconbtn ib-inid-del"
          aria-label={`Delete ${initiative.name}`}
          disabled={busy}
          // The second click of a double click would land on the row that moved up under the pointer.
          onClick={(event) => {
            if (event.detail <= 1) onDelete();
          }}
          data-initiative-delete=""
        >
          <Icon name="trash" size={15} />
        </button>
      </Tip>
    </li>
  );
}
