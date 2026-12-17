/**
 * New super thread's way to more apps while Composio gives none (no key saved, or the saved one not working): one
 * source card, "More apps", that opens a labelled password field with Save and Cancel in its place. Save goes to the
 * Inbox's secret store (`POST /api/inbox/super/sources/composio/key`); the key is never shown again. Saved, the dialog
 * reads the apps again. With a key saved, `problem` (the server's words) shows under the card, and Remove sits by Save.
 */
import { useId, useState } from 'react';
import { Icon } from '../icons';
import { saveComposioKey } from './composioApps';
import { useSuperDialogMachine } from './dialogState';
import { superComputerName } from './superWhere';
import { superErrorWords } from './superInput';
import { SUPER_WORDS as W } from './words';

type KeyRowProps = { problem: string | null; saved: () => void; removed: () => void; open?: boolean; cancelled?: () => void };

export function ComposioKeyRow(props: KeyRowProps) {
  // A key never crosses computers: another computer's is added at that computer (superWhere.ts).
  const machine = useSuperDialogMachine();
  if (machine) return <p className="sp-note" data-super-key-far="">{W.composioKeyThere(superComputerName(machine))}</p>;
  return <KeyRow {...props} />;
}

/** `open`: the field from the start (Focused on's search); `cancelled`: Cancel goes there in place of the card. */
function KeyRow({ problem, saved, removed, open: startOpen = false, cancelled }: KeyRowProps) {
  const [open, setOpen] = useState(startOpen);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const words = error ?? problem;
  const note = words && (
    <p className="sp-note" role={error ? 'alert' : undefined} data-super-key-note="">
      {words}
    </p>
  );
  if (!open) {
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
        {note}
      </>
    );
  }
  const run = async (next: string | null) => {
    setBusy(true);
    setError(null);
    try {
      const answer = (await saveComposioKey(next)) as { composio?: { state?: string } } | null;
      if (next === null) (setOpen(false), removed());
      else if (answer?.composio?.state === 'key_rejected') setError(W.composioKeyRefused);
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
      <input id={id} className="sp-find-in" type="password" value={key} autoFocus autoComplete="new-password" data-1p-ignore="" spellCheck={false} onChange={(e) => setKey(e.target.value)} data-super-key-input="" />
      <button type="submit" className="ib-btn ib-pri" disabled={!key.trim() || busy} data-super-key-save="">
        {W.composioKeySave}
      </button>
      <button type="button" className="ib-btn" onClick={() => (cancelled ? cancelled() : (setOpen(false), setKey(''), setError(null)))} data-super-key-cancel="">
        {W.composioKeyCancel}
      </button>
      {problem && (
        <button type="button" className="ib-btn" disabled={busy} onClick={() => void run(null)} data-super-key-remove="">
          {W.composioKeyRemove}
        </button>
      )}
      {note}
    </form>
  );
}
