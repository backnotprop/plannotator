/**
 * New super thread's way to more apps while Composio has no key (none saved, or the saved one refused): one source
 * card, "More apps", that opens one password field and Save in its place. Save goes to the Inbox's secret store
 * (`POST /api/inbox/super/sources/composio/key`); the key is never shown again. Saved, the dialog reads the apps again.
 */
import { useState } from 'react';
import { Icon } from '../icons';
import { saveComposioKey } from './composioApps';
import { superErrorWords } from './superInput';
import { SUPER_WORDS as W } from './words';

export function ComposioKeyRow({ saved }: { saved: () => void }) {
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!open) {
    return (
      <button type="button" className="sp-src" onClick={() => setOpen(true)} data-super-source="composio-key">
        <span className="sp-src-mk" aria-hidden="true">
          <Icon name="plus" size={20} />
        </span>
        <span className="sp-src-t">
          <b>{W.moreApps}</b>
          <span>{W.moreAppsWhat}</span>
        </span>
      </button>
    );
  }
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const answer = (await saveComposioKey(key.trim())) as { composio?: { state?: string } } | null;
      setKey('');
      if (answer?.composio?.state === 'key_rejected') setError(W.composioKeyRefused);
      else saved();
    } catch (e) {
      setError(superErrorWords(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="sp-key"
      onSubmit={(e) => {
        e.preventDefault();
        if (key.trim() && !busy) void save();
      }}
      data-super-key=""
    >
      <input className="sp-find-in" type="password" value={key} autoFocus autoComplete="off" spellCheck={false} placeholder={W.composioKey} aria-label={W.composioKey} onChange={(e) => setKey(e.target.value)} data-super-key-input="" />
      <button type="submit" className="ib-btn ib-pri" disabled={!key.trim() || busy} data-super-key-save="">
        {W.composioKeySave}
      </button>
      {error && (
        <p className="sp-note" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
