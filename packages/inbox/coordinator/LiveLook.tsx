/**
 * A look drawn live (prototype): the window of the branch's own build, over a recorded test Inbox, in a sandboxed frame,
 * beside the picture the person approved for that state. The look attaches the preview as `<name>.live.html` and each
 * approved picture with the alt text `Approved: <state>` (`Approved: Phone` for the narrow one).
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { attachmentImageUrl } from '../attachments';
import { useInboxFileSource } from '../fileSource';
import type { ReviewPicture } from './ReviewItem';
import './liveLook.css';

const SIZES = { computer: { width: 1280, height: 800 }, phone: { width: 390, height: 780 } };
const APPROVED = /^approved:\s*/i;

export const isLivePreview = (picture: ReviewPicture) => picture.file.kind === 'html' && picture.file.name.endsWith('.live.html');

function Switch<T extends string>({ label, value, options, choose }: { label: string; value: T; options: readonly (readonly [T, string])[]; choose: (value: T) => void }) {
  return <div className="ib-goal-switch" role="group" aria-label={label}>
    {options.map(([id, words]) => <button key={id} type="button" className="ib-co-btn" aria-pressed={value === id} onClick={() => choose(id)}>{words}</button>)}
  </div>;
}

export function LiveLook({ preview, pictures, tools, onRead }: { preview: ReviewPicture; pictures: ReviewPicture[]; tools: React.ReactNode; onRead: () => void }) {
  const source = useInboxFileSource();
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
  const wanted = device === 'phone' ? 'phone' : states.find((s) => s.id === state)?.label.toLowerCase();
  const approved = pictures.find((p) => APPROVED.test(p.label) && p.label.replace(APPROVED, '').toLowerCase() === wanted);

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
        {view === 'both' && <figcaption>What you approved</figcaption>}
        <div className="ib-live-room">
          {approved ? <img src={attachmentImageUrl(approved.file, 'sent')} alt={approved.label} />
            : <p role="status">Nothing was approved for this state.</p>}
        </div>
      </figure>}
    </div>
  </>;
}
