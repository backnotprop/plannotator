/**
 * The Context tab beside Threads (docs/agent-guides/inbox-coordinator.md, "Context"; the owner, 2026-12-18): the
 * coordinator's instructions, the first card's choices, and files it reads in every thread. Every part writes the
 * coordinator's own fields, the same ones the first card and Instructions and setup write.
 */
import { useRef, useState, type DragEvent } from 'react';
import { formatBytes } from '@plannotator/core/inbox-format';
import { QUESTION_FIELD } from '@plannotator/ui/components/blocks/QuestionBlock';
import { SpaceFileIcon } from '@plannotator/ui/components/space';
import { COORDINATOR_CAPS } from '../../../shared/inbox/coordinator-fields';
import type { InboxThread } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../../shared/inbox/coordinator-types';
import { uploadFile } from '../../api';
import { Icon } from '../../icons';
import { inboxUrl } from '../../inboxUrl';
import { useCoordinatorComputers } from '../coordinatorComputers';
import { fileKindOf } from '../coordinatorFiles';
import { coordinatorWrites } from '../coordinatorStore';
import { CloudChoices, FullPermissions, WorkerPicker } from '../CoordinatorWelcome';
import { welcomeOf, type WelcomeValue } from '../welcomeValue';
import css from './context.css?inline';

if (typeof document !== 'undefined' && !document.getElementById('ib-context-styles')) {
  const style = document.createElement('style');
  style.id = 'ib-context-styles';
  style.textContent = css;
  document.head.appendChild(style);
}

/** Unsaved instructions by coordinator, in this window: they outlive a tab or chat switch. */
const drafts = new Map<string, string>();

function Instructions({ coordinator }: { coordinator: InboxCoordinator }) {
  const saved = coordinator.instructions?.text ?? '';
  const [draft, setDraftState] = useState<string | null>(() => drafts.get(coordinator.id) ?? null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const setDraft = (next: string | null) => {
    if (next === null) drafts.delete(coordinator.id);
    else drafts.set(coordinator.id, next);
    setDraftState(next);
  };
  const text = draft ?? saved;
  const changed = draft !== null && draft.trim() !== saved.trim();
  const save = () => {
    setSaving(true);
    setError(null);
    coordinatorWrites
      .instructions(coordinator.id, text.trim() ? text : null)
      .then(() => setDraft(null))
      .catch(() => setError('Not saved. Try again.'))
      .finally(() => setSaving(false));
  };
  return (
    <div className="ib-wc-instructions" data-cx-instructions="">
      <label className="ib-wc-label" htmlFor={`ib-cx-instr-${coordinator.id}`}>Instructions</label>
      <textarea
        id={`ib-cx-instr-${coordinator.id}`}
        className={`${QUESTION_FIELD} ib-wc-field ib-cx-field`}
        rows={3}
        dir="auto"
        maxLength={COORDINATOR_CAPS.instructions}
        placeholder={'Merge small fixes without asking.\nUse German in chat.'}
        value={text}
        onChange={(event) => setDraft(event.currentTarget.value)}
      />
      {changed && (
        <span className="ib-cx-bar">
          <button type="button" className="ib-co-btn ib-co-primary" disabled={saving} onClick={save} data-cx-save="">Save</button>
          <button type="button" className="ib-co-btn ib-co-quiet" disabled={saving} onClick={() => setDraft(null)}>Cancel</button>
          {error && <span className="ib-wc-error" role="alert">{error}</span>}
        </span>
      )}
    </div>
  );
}

interface Sending {
  key: number;
  name: string;
  done: number;
  failed?: string;
}

function Files({ coordinator, sending, add, dismiss }: { coordinator: InboxCoordinator; sending: Sending[]; add: (files: File[]) => void; dismiss: (key: number) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const machine = coordinator.machine ?? null;
  const remove = (id: string) => {
    setError(null);
    void coordinatorWrites.files(coordinator.id, { remove: [id] }).catch(() => setError('Not removed. Try again.'));
  };
  return (
    <div className="ib-wc-roster" role="group" aria-labelledby={`ib-cx-files-${coordinator.id}`} data-cx-files="">
      <span className="ib-wc-label" id={`ib-cx-files-${coordinator.id}`}>Files</span>
      {(coordinator.files ?? []).map((file) => (
        <div className="ib-cx-file" key={file.id} data-cx-file={file.id}>
          <a className="ib-cx-open" href={inboxUrl(`/coordinators/${coordinator.id}/files/${file.id}`, undefined, machine)} target="_blank" rel="noopener">
            <SpaceFileIcon path={file.name} kind={fileKindOf(file.name)} size={16} />
            <span className="ib-wc-name" dir="auto">{file.name}</span>
            <span className="ib-cx-size">{formatBytes(file.size)}</span>
          </a>
          <button type="button" className="ib-cx-x" aria-label={`Remove ${file.name}`} title="Remove" onClick={() => remove(file.id)}>
            <Icon name="x" size={14} />
          </button>
        </div>
      ))}
      {sending.map((one) => (
        <div className="ib-cx-file" key={one.key} data-cx-sending="">
          <span className="ib-cx-open">
            <SpaceFileIcon path={one.name} kind={fileKindOf(one.name)} size={16} />
            <span className="ib-wc-name" dir="auto">{one.name}</span>
            <span className={one.failed ? 'ib-wc-error' : 'ib-cx-size'} role={one.failed ? 'alert' : undefined}>{one.failed ?? `${Math.round(one.done * 100)}%`}</span>
          </span>
          {one.failed && (
            <button type="button" className="ib-cx-x" aria-label={`Dismiss ${one.name}`} title="Dismiss" onClick={() => dismiss(one.key)}>
              <Icon name="x" size={14} />
            </button>
          )}
        </div>
      ))}
      <span className="ib-cx-add">
        <button type="button" className="ib-wc-link" onClick={() => input.current?.click()} data-cx-add="">
          <Icon name="clip" size={14} /> Add files
        </button>
        <input ref={input} type="file" multiple hidden onChange={(event) => {
          const picked = [...(event.currentTarget.files ?? [])];
          event.currentTarget.value = '';
          if (picked.length) add(picked);
        }} />
      </span>
      <p className="ib-wc-hint">I read these in every thread, whatever its project.</p>
      {error && <p role="alert" className="ib-wc-error">{error}</p>}
    </div>
  );
}

let next = 0;

export interface CoordinatorContextProps {
  coordinator: InboxCoordinator;
  thread: InboxThread;
  visible: boolean;
  phone: boolean;
}

export function CoordinatorContext({ coordinator, visible }: CoordinatorContextProps) {
  const machine = coordinator.machine ?? null;
  const computers = useCoordinatorComputers(visible, machine);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState<Sending[]>([]);
  const [over, setOver] = useState(false);
  const depth = useRef(0);
  const value = welcomeOf(coordinator);
  const onChange = (choice: WelcomeValue) => {
    setError(null);
    void coordinatorWrites.welcome(coordinator.id, value, choice, false).catch((e) => setError(e instanceof Error ? e.message : 'Not saved. Try again.'));
  };
  const patch = (key: number, change: Partial<Sending> | null) =>
    setSending((all) => (change ? all.map((one) => (one.key === key ? { ...one, ...change } : one)) : all.filter((one) => one.key !== key)));

  // One drop is one write, so the coordinator hears of it once.
  const add = (files: File[]) => {
    const batch = files.map((file) => ({ file, key: ++next }));
    setSending((all) => [...all, ...batch.map(({ file, key }) => ({ key, name: file.name, done: 0 }))]);
    void Promise.all(batch.map(async ({ file, key }) => {
      try {
        const upload = await uploadFile(file, { machine, onProgress: (loaded, total) => patch(key, { done: total ? loaded / total : 0 }) });
        return { key, id: upload.upload_id };
      } catch (e) {
        patch(key, { failed: e instanceof Error ? e.message : 'Not added.' });
        return null;
      }
    })).then(async (done) => {
      const ok = done.filter((one): one is { key: number; id: string } => !!one);
      if (!ok.length) return;
      try {
        await coordinatorWrites.files(coordinator.id, { add: ok.map((one) => one.id) });
        for (const one of ok) patch(one.key, null);
      } catch {
        for (const one of ok) patch(one.key, { failed: 'Not added.' });
      }
    });
  };

  const dragging = (event: DragEvent) => [...event.dataTransfer.types].includes('Files');
  return (
    <div
      className="ib-co-scroll ib-cx"
      data-co-context=""
      data-cx-over={over || undefined}
      onDragEnter={(event) => {
        if (!dragging(event)) return;
        event.preventDefault();
        depth.current += 1;
        setOver(true);
      }}
      onDragOver={(event) => {
        if (!dragging(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
      }}
      onDragLeave={() => {
        depth.current = Math.max(0, depth.current - 1);
        if (!depth.current) setOver(false);
      }}
      onDrop={(event) => {
        if (!dragging(event)) return;
        event.preventDefault();
        depth.current = 0;
        setOver(false);
        const files = [...event.dataTransfer.files];
        if (files.length) add(files);
      }}
    >
      <div className="ib-wc ib-cx-in">
        <Instructions key={coordinator.id} coordinator={coordinator} />
        <WorkerPicker machine={machine} computers={computers} value={value} onChange={onChange} />
        <CloudChoices machine={machine} value={value} onChange={onChange} />
        <FullPermissions always computers={computers} machine={machine} />
        {error && <p role="alert" className="ib-wc-error">{error}</p>}
        <Files coordinator={coordinator} sending={sending} add={add} dismiss={(key) => patch(key, null)} />
      </div>
    </div>
  );
}
