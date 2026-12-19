/**
 * The Context tab beside Threads (docs/agent-guides/inbox-coordinator.md, "Context"; the owner, 2026-12-18 and -19):
 * one row to the coordinator's Instructions and setup, and the files it reads in every thread.
 */
import { useRef, useState, type DragEvent } from 'react';
import { formatBytes } from '@plannotator/core/inbox-format';
import { SpaceFileIcon } from '@plannotator/ui/components/space';
import type { InboxThread } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../../shared/inbox/coordinator-types';
import { uploadFile } from '../../api';
import { Icon } from '../../icons';
import { inboxUrl } from '../../inboxUrl';
import { fileKindOf } from '../coordinatorFiles';
import { openCoordinatorPage } from '../coordinatorPageOpen';
import { coordinatorWrites } from '../coordinatorStore';
import css from './context.css?inline';

if (typeof document !== 'undefined' && !document.getElementById('ib-context-styles')) {
  const style = document.createElement('style');
  style.id = 'ib-context-styles';
  style.textContent = css;
  document.head.appendChild(style);
}

/** The coordinator's own page holds its instructions and setup; this row opens it. */
function Setup({ coordinator }: { coordinator: InboxCoordinator }) {
  const first = coordinator.instructions?.text.trim().split('\n')[0] ?? '';
  return (
    <button type="button" className="ib-cx-setup" onClick={() => openCoordinatorPage(coordinator.thread_id, 'context')} data-cx-setup={coordinator.thread_id}>
      <span className="ib-cx-setup-w">
        <span className="ib-cx-setup-t">Instructions and setup</span>
        <span className="ib-cx-setup-d" dir="auto">{first || 'Tell me how to work, and which agents to start.'}</span>
      </span>
      <Icon name="chevR" size={14} />
    </button>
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

export function CoordinatorContext({ coordinator }: CoordinatorContextProps) {
  const machine = coordinator.machine ?? null;
  const [sending, setSending] = useState<Sending[]>([]);
  const [over, setOver] = useState(false);
  const depth = useRef(0);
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
        <Setup coordinator={coordinator} />
        <Files coordinator={coordinator} sending={sending} add={add} dismiss={(key) => patch(key, null)} />
      </div>
    </div>
  );
}
