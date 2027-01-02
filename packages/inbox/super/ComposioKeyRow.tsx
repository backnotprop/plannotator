/**
 * New super thread's way to more apps while Composio gives none (no key saved, or the saved one not working): one
 * source card, "More apps", that opens a labelled password field with Save and Cancel in its place. Save goes to the
 * Inbox's secret store (`POST /api/inbox/super/sources/composio/key`); the key is never shown again. Saved, the dialog
 * reads the apps again. With a key saved, `problem` (the server's words) shows under the card, and Remove sits by Save.
 * Focused on's app search (FocusApps.tsx) shows the field alone, `ComposioKeyField`, in place of the search.
 */
import { useId, useRef, useState } from 'react';
import { Icon } from '../icons';
import { saveComposioKey } from './composioApps';
import { useSuperDialogMachine } from './dialogState';
import { superComputerName } from './superWhere';
import { superErrorWords } from './superInput';
import { SUPER_WORDS as W } from './words';

export function ComposioKeyRow(props: { problem: string | null; saved: () => void; removed: () => void }) {
  // A key never crosses computers: another computer's is added at that computer (superWhere.ts).
  const machine = useSuperDialogMachine();
  if (machine) return <p className="sp-note" data-super-key-far="">{W.composioKeyThere(superComputerName(machine))}</p>;
  return <KeyRow {...props} />;
}

function KeyRow({ problem, saved, removed }: { problem: string | null; saved: () => void; removed: () => void }) {
  const [open, setOpen] = useState(false);
  if (open) return <ComposioKeyField problem={problem} saved={saved} removed={() => (setOpen(false), removed())} cancelled={() => setOpen(false)} />;
  return (
    <>
      <button type="button" className="sp-src" onClick={() => setOpen(true)} data-super-source="composio-key">
        <span className="sp-src-mk" aria-hidden="true">
          <Icon name="plus" size={20} />
        </span>
        <span className="sp-src-t">
          <b>{W.moreApps}</b>
          <span>{W.moreAppsWhat}</span>
        </span>
      </button>
      {problem && (
        <p className="sp-note" data-super-key-note="">
          {problem}
        </p>
      )}
    </>
  );
}

/** The key's field, Save and Cancel, with Remove while a saved key has a `problem`. This computer's only. */
export function ComposioKeyField({ problem, saved, removed, cancelled }: { problem: string | null; saved: () => void; removed: () => void; cancelled: () => void }) {
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const words = error ?? problem;
  const run = async (next: string | null) => {
    setBusy(true);
    setError(null);
    try {
      const answer = (await saveComposioKey(next)) as { composio?: { state?: string } } | null;
      if (next === null) {
        // Remove goes with the problem: focus stays in the form, on the field.
        input.current?.focus();
        removed();
      } else if (answer?.composio?.state === 'key_rejected') setError(W.composioKeyRefused);
      else saved();
    } catch (e) {
      setError(superErrorWords(e));
    } finally {
      setKey('');
      setBusy(false);
    }
  };
  return (
    <form
      className="sp-key"
      onSubmit={(e) => {
        e.preventDefault();
        if (key.trim() && !busy) void run(key.trim());
      }}
      data-super-key=""
    >
      <label htmlFor={id}>{W.composioKey}</label>
      <input ref={input} id={id} className="sp-find-in" type="password" value={key} autoFocus autoComplete="new-password" data-1p-ignore="" spellCheck={false} onChange={(e) => setKey(e.target.value)} data-super-key-input="" />
      <button type="submit" className="ib-btn ib-pri" disabled={!key.trim() || busy} data-super-key-save="">
        {W.composioKeySave}
      </button>
      <button type="button" className="ib-btn" onClick={cancelled} data-super-key-cancel="">
        {W.composioKeyCancel}
      </button>
      {problem && (
        <button type="button" className="ib-btn" disabled={busy} onClick={() => void run(null)} data-super-key-remove="">
          {W.composioKeyRemove}
        </button>
      )}
      {words && (
        <p className="sp-note" role={error ? 'alert' : undefined} data-super-key-note="">
          {words}
        </p>
      )}
    </form>
  );
}
