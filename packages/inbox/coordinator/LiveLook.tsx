/**
 * A look drawn live (prototype): the window of the branch's own build, over a recorded test Inbox, in a sandboxed frame,
 * beside the picture the person approved: the newest standing entry of this thread in the approval record. The look
 * attaches the preview as `<name>.live.html`.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { approvalProtects, type InboxApproval } from '@plannotator/core/inbox-approvals';
import { inboxUrl } from '../inboxUrl';
import { attachmentImageUrl } from '../attachments';
import { useInboxFileSource } from '../fileSource';
import type { ReviewPicture } from './ReviewItem';
import './liveLook.css';

const SIZES = { computer: { width: 1280, height: 800 }, phone: { width: 390, height: 780 } };
const HOW: Record<InboxApproval['how'], string> = { looks_good: 'You said Looks good', picked: 'You picked', told: 'You said yes', said: 'You said', sent_back: 'You sent it back' };

export const isLivePreview = (picture: ReviewPicture) => picture.file.kind === 'html' && picture.file.name.endsWith('.live.html');

function Switch<T extends string>({ label, value, options, choose }: { label: string; value: T; options: readonly (readonly [T, string])[]; choose: (value: T) => void }) {
  return <div className="ib-goal-switch" role="group" aria-label={label}>
    {options.map(([id, words]) => <button key={id} type="button" className="ib-co-btn" aria-pressed={value === id} onClick={() => choose(id)}>{words}</button>)}
  </div>;
}

export function LiveLook({ preview, thread, tools, onRead }: { preview: ReviewPicture; thread: string | undefined; tools: React.ReactNode; onRead: () => void }) {
  const source = useInboxFileSource();
  const record = useQuery({
    queryKey: ['approvals', thread], enabled: !!thread,
    queryFn: async ({ signal }) => (await (await fetch(inboxUrl('/approvals', 'machines=1'), { signal })).json()) as { entries: InboxApproval[] },
  });
  const [url, setUrl] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [states, setStates] = useState<{ id: string; label: string }[]>([]);
  const [state, setState] = useState('');
  const [device, setDevice] = useState<'computer' | 'phone'>('computer');
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [view, setView] = useState<'live' | 'approved' | 'both'>('live');
  const stage = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [scale, setScale] = useState(0);
  const read = useRef(onRead);
  read.current = onRead;

  // Prototype try link: the page builds the inner frame itself (apps/inbox/live/main.tsx).
  const made = (window as Window & { __liveFrame?: (hash: string) => string }).__liveFrame;

  useEffect(() => {
    if (made) return;
    let live = true;
    void source.view(preview.file, 'sent')
      .then(async (file) => (file.html === null ? null : (await source.pageFrameUrl?.(file.html)) ?? null))
      .then((next) => { if (!live) return; if (next) setUrl(next); else setFailed(true); })
      .catch(() => live && setFailed(true));
    return () => { live = false; };
  }, [preview.file.id, source]);

  useEffect(() => {
    const heard = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || event.data?.type !== 'live:states') return;
      // The preview is an agent's page: take only well-formed names from it.
      const said = event.data.states;
      if (!Array.isArray(said) || !said.every((s) => typeof s?.id === 'string' && typeof s?.label === 'string')) return;
      setStates(said);
      setState((now) => now || (typeof event.data.state === 'string' ? event.data.state : ''));
      read.current();
    };
    window.addEventListener('message', heard);
    return () => window.removeEventListener('message', heard);
  }, []);

  const size = SIZES[device];
  useLayoutEffect(() => {
    const node = stage.current?.querySelector<HTMLElement>('[data-live-room]');
    if (!node) return;
    const fit = () => setScale(Math.min(1, node.clientWidth / size.width, node.clientHeight / size.height));
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(node);
    return () => observer.disconnect();
  }, [size, view]);

  const hash = '#theme=' + theme + (state ? '&state=' + encodeURIComponent(state) : '');
  // Sorted newest first by the record.
  const kept = record.data?.entries.find((e) => e.thread.id === thread && approvalProtects(e.how) && !e.replaced_by && !e.out && e.pictures.some((p) => p.id));
  const picture = kept?.pictures.find((p) => p.chosen) ?? kept?.pictures.find((p) => p.id);
  const said = kept && [HOW[kept.how] + (kept.how === 'picked' && kept.words ? ' ' + kept.words : ''), new Date(kept.at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })].join(' · ');

  return <>
    <div className="ib-look-controls ib-live-controls">
      {states.length > 1 && <Switch label="State" value={state} options={states.map((s) => [s.id, s.label] as const)} choose={setState} />}
      <span className="ib-look-spacer" />
      <Switch label="Screen" value={device} options={[['computer', 'Computer'], ['phone', 'Phone']]} choose={setDevice} />
      <Switch label="Theme" value={theme} options={[['dark', 'Dark'], ['light', 'Light']]} choose={setTheme} />
      <i className="ib-live-rule" />
      <Switch label="Compare" value={view} options={[['live', 'Live'], ['approved', 'Approved'], ['both', 'Side by side']]} choose={setView} />
      {tools}
    </div>
    <div className="ib-live" ref={stage} data-view={view}>
      <figure className="ib-live-side" hidden={view === 'approved'}>
        {view === 'both' && <figcaption>Live, from the branch's build</figcaption>}
        <div className="ib-live-room" data-live-room="">
          {failed ? <p role="status">This preview could not be drawn. The pictures are still here.</p>
            : (url || made) && <div className="ib-live-fit" style={{ width: size.width * scale, height: size.height * scale }}>
              <iframe ref={frame} key={state + theme + device} title={preview.label} sandbox="allow-scripts" referrerPolicy="no-referrer"
                {...(made ? { srcDoc: made(hash) } : { src: url + hash })}
                style={{ width: size.width, height: size.height, transform: 'scale(' + scale + ')' }} />
            </div>}
        </div>
      </figure>
      {view !== 'live' && <figure className="ib-live-side">
        {said && <figcaption>{said}</figcaption>}
        <div className="ib-live-room">
          {picture?.id ? <img src={attachmentImageUrl({ id: picture.id }, 'sent')} alt={said} />
            : <p role="status">Nothing you approved is on record for this.</p>}
        </div>
      </figure>}
    </div>
  </>;
}
