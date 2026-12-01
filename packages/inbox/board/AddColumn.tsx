import { useEffect, useRef, useState } from 'react';
import { Icon } from '../icons';
import { Tip } from '../components/Tip';
import { INBOX_LANE_NAME_MAX } from './boardColumns';

/**
 * "Add column", at the right of the lanes once the person has set the columns up (GitHub Projects' "+"): one press opens a name field, Enter adds the column,
 * Escape or leaving an empty field puts the button back. The column is added before the first Done one, with the
 * built-in column's rules of the one before it; Edit columns changes that.
 */
export function AddColumn({ taken, onAdd }: { taken: (name: string) => boolean; onAdd: (name: string) => Promise<string | null> }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (open) field.current?.focus();
  }, [open]);
  const close = () => {
    setOpen(false);
    setName('');
    setError(null);
    requestAnimationFrame(() => button.current?.focus());
  };
  const submit = async () => {
    const clean = name.replace(/\s+/g, ' ').trim();
    if (!clean) return close();
    if (taken(clean)) return setError(`There is already a column named ${clean}.`);
    setBusy(true);
    const refused = await onAdd(clean);
    setBusy(false);
    if (refused) return setError(refused);
    close();
  };
  if (!open) {
    return (
      <section className="ib-lane ib-lane-add" aria-label="Add a column">
        <Tip content="Add column">
          <button ref={button} type="button" className="ib-lane-addb" aria-label="Add column" onClick={() => setOpen(true)} data-lane-add="">
            <Icon name="plus" size={16} />
          </button>
        </Tip>
      </section>
    );
  }
  return (
    <section className="ib-lane ib-lane-add" data-open="" aria-label="Add a column">
      <form
        className="ib-lane-addf"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <input
          ref={field}
          type="text"
          className="ib-inid-in"
          placeholder="Column name"
          aria-label="Column name"
          maxLength={INBOX_LANE_NAME_MAX}
          value={name}
          dir="auto"
          disabled={busy}
          onChange={(event) => {
            setName(event.target.value);
            setError(null);
          }}
          onBlur={(event) => {
            // Leaving an empty field (to anywhere but the form's own buttons) puts the button back.
            if (!name.trim() && !event.currentTarget.form?.contains(event.relatedTarget as Node | null)) close();
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              close();
            }
          }}
          data-lane-add-name=""
        />
        <div className="ib-lane-addrow">
          <button type="submit" className="ib-btn ib-sm ib-pri" disabled={busy || !name.trim()} data-lane-add-save="">
            Add
          </button>
          <button type="button" className="ib-btn ib-sm" onClick={close}>
            Cancel
          </button>
        </div>
        {error && (
          <p className="ib-error ib-inid-err" role="alert" data-lane-error="">
            {error}
          </p>
        )}
      </form>
    </section>
  );
}
