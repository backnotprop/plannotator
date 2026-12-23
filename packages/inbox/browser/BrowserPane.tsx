/**
 * Plannotator Desktop's browser beside a thread (the owner, 2026-12-16, after Codex's: "a simple button to begin
 * annotating… an annotation toolbar on top of the site where you could hide the annotations"). The page is an Electron
 * webview (Desktop's browser-preload.ts); Annotate puts Plannotator's live-site marking into it (HtmlViewer `webview`).
 * Each note is saved at once as the thread's comment on that site, with a picture of what it points at, and rides the
 * thread's next Send under "Feedback on web pages"; Send in the toolbar is that Send.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { LiveSiteViewer } from '@plannotator/ui/components/html-viewer';
import { GUEST_BRIDGE_ORIGIN } from '@plannotator/ui/components/html-viewer/guestFrame';
import type { Annotation } from '@plannotator/ui/types';
import type { InboxAnnotationRecord } from '@plannotator/core/inbox-types';
import { InboxApiError } from '../api';
import { annotationOf } from '../attachments';
import { Icon } from '../icons';
import { openBrowserSite, saveBrowserNote, uploadPicture } from './browserApi';
import { addressOf, cropOf, lastAddress, keepAddress } from './browserModel';

interface Guest extends HTMLElement {
  canGoBack(): boolean;
  canGoForward(): boolean;
  goBack(): void;
  goForward(): void;
  reload(): void;
  stop(): void;
  isLoading(): boolean;
  loadURL(url: string): Promise<void>;
  getURL(): string;
  capturePage(rect?: { x: number; y: number; width: number; height: number }): Promise<{ toDataURL(): string; isEmpty(): boolean }>;
}

const token = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');

async function picture(guest: Guest, rect: { x: number; y: number; width: number; height: number } | undefined, name: string) {
  const image = await guest.capturePage(rect);
  if (image.isEmpty()) return null;
  const bytes = Uint8Array.from(atob(image.toDataURL().split(',')[1]!), (c) => c.charCodeAt(0));
  return uploadPicture(new Blob([bytes], { type: 'image/png' }), name);
}

export function BrowserPane(props: {
  threadId: string;
  records: readonly InboxAnnotationRecord[];
  onSaved: (record: InboxAnnotationRecord) => void;
  onRemove: (id: string) => Promise<unknown>;
  onSend: () => void;
  onClose: () => void;
}) {
  const { threadId, onSaved } = props;
  const [src] = useState(() => lastAddress(threadId));
  const [address, setAddress] = useState(src ?? '');
  const [opened, setOpened] = useState(src);
  const [edges, setEdges] = useState({ back: false, forward: false, loading: false });
  const [site, setSite] = useState<{ id: string; url: string } | null>(null);
  const [armed, setArmed] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [liveToken] = useState(token);
  const host = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const guest = () => host.current?.querySelector('webview') as Guest | null;

  // The site follows the page's origin: a link to another site is another site's comments.
  const siteFor = useRef<string | null>(null);
  const follow = useCallback(
    (url: string) => {
      setAddress(url);
      keepAddress(threadId, url);
      const g = guest();
      if (g) setEdges({ back: g.canGoBack(), forward: g.canGoForward(), loading: g.isLoading() });
      const origin = URL.canParse(url) ? new URL(url).origin : null;
      if (!origin || origin === siteFor.current) return;
      siteFor.current = origin;
      setSite(null);
      openBrowserSite(threadId, url)
        .then((answer) => siteFor.current === origin && setSite(answer.site))
        .catch((cause) => setError(cause instanceof InboxApiError ? cause.message : 'This page cannot take comments.'));
    },
    [threadId],
  );

  useEffect(() => {
    const g = guest();
    if (!g) return;
    const onNavigate = (event: Event) => {
      const { url, isMainFrame } = event as Event & { url: string; isMainFrame?: boolean };
      if (isMainFrame !== false) follow(url);
    };
    const onLoading = () => setEdges({ back: g.canGoBack(), forward: g.canGoForward(), loading: g.isLoading() });
    g.addEventListener('did-navigate', onNavigate);
    g.addEventListener('did-navigate-in-page', onNavigate);
    g.addEventListener('did-start-loading', onLoading);
    g.addEventListener('did-stop-loading', onLoading);
    return () => {
      g.removeEventListener('did-navigate', onNavigate);
      g.removeEventListener('did-navigate-in-page', onNavigate);
      g.removeEventListener('did-start-loading', onLoading);
      g.removeEventListener('did-stop-loading', onLoading);
    };
  }, [opened, follow]);

  useEffect(() => {
    if (!opened) field.current?.focus();
  }, [opened]);

  const go = (event: FormEvent) => {
    event.preventDefault();
    const url = addressOf(address);
    if (!url) return;
    setError(null);
    const g = guest();
    if (g) void g.loadURL(url).catch(() => {});
    else setOpened(url);
    field.current?.blur();
  };

  const notes = useMemo(
    () =>
      site
        ? props.records
            .filter((r) => r.live?.site_id === site.id)
            .map((r) => ({ ...annotationOf(r), ...(r.live?.page_url ? { pageUrl: r.live.page_url } : {}) }) as Annotation)
        : [],
    [props.records, site],
  );

  // The pane owns the marks: a note sent, removed or hidden leaves the page.
  const markerStates = useMemo(() => (selected ? { [selected]: 'selected' as const } : {}), [selected]);

  const save = async (annotation: Annotation, images?: { path: string; name: string }[]) => {
    if (!site) return;
    try {
      const answer = await saveBrowserNote(threadId, site, { ...annotation, ...(images ? { images } : {}) });
      onSaved(answer.annotation);
    } catch (cause) {
      setError(cause instanceof InboxApiError ? cause.message : 'The note was not saved.');
    }
  };

  const add = async (annotation: Annotation) => {
    const g = guest();
    const shot = g ? await picture(g, cropOf(annotation.elementContext?.rect), `note-${notes.length + 1}.png`).catch(() => null) : null;
    await save(annotation, shot ? [shot] : undefined);
  };

  const screenshot = async () => {
    const g = guest();
    const shot = g ? await picture(g, undefined, `page-${notes.length + 1}.png`).catch(() => null) : null;
    if (!shot) return setError('The picture was not taken.');
    const page = URL.canParse(g!.getURL()) ? new URL(g!.getURL()) : null;
    await save({ id: `shot-${Date.now().toString(36)}`, blockId: '', startOffset: 0, endOffset: 0, type: 'GLOBAL_COMMENT', text: '', originalText: '', createdA: Date.now(), ...(page ? { pageUrl: page.pathname + page.search } : {}) } as unknown as Annotation, [shot]);
  };

  const clear = async () => {
    for (const note of notes) await props.onRemove(note.id).catch(() => {});
  };

  return (
    <aside className="ib-view ib-bpane" aria-label="Browser" data-browser-pane="">
      <form className="ib-bp-head" onSubmit={go}>
        <button type="button" className="ib-iconbtn" aria-label="Back" disabled={!edges.back} onClick={() => guest()?.goBack()}>
          <Icon name="chevL" />
        </button>
        <button type="button" className="ib-iconbtn" aria-label="Forward" disabled={!edges.forward} onClick={() => guest()?.goForward()}>
          <Icon name="chevR" />
        </button>
        <button type="button" className="ib-iconbtn" aria-label={edges.loading ? 'Stop' : 'Reload'} disabled={!opened} onClick={() => (edges.loading ? guest()?.stop() : guest()?.reload())}>
          <Icon name={edges.loading ? 'x' : 'refresh'} />
        </button>
        <input
          ref={field}
          className="ib-bp-addr"
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          onFocus={(e) => e.target.select()}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          aria-label="Address"
          placeholder="Address"
          data-browser-address=""
        />
        <button type="button" className={`ib-bp-annotate${armed ? ' ib-on' : ''}`} aria-pressed={armed} disabled={!site} onClick={() => setArmed((on) => !on)} data-browser-annotate="">
          <Icon name="comment" />
          Annotate
        </button>
        <button type="button" className="ib-iconbtn" aria-label="Close browser" onClick={props.onClose} data-browser-close="">
          <Icon name="x" />
        </button>
      </form>
      <div ref={host} className="ib-bp-page">
        {opened && (
          <LiveSiteViewer
            appUrl={opened}
            proxyOrigin={GUEST_BRIDGE_ORIGIN}
            token={liveToken}
            webview
            title="Browser"
            annotations={hidden ? [] : notes}
            onAddAnnotation={(a) => void add(a)}
            onSelectAnnotation={setSelected}
            selectedAnnotationId={selected}
            markerStates={markerStates}
            mode="selection"
            annotateModeActive={armed}
            onAnnotateModeExit={() => setArmed(false)}
            onAnnotateModeToggle={() => setArmed((on) => !on)}
            allowCommentImages={false}
            hideControls
          />
        )}
        {error && (
          <p className="ib-bp-error" role="alert">
            {error}
          </p>
        )}
        {armed && (
          <div className="ib-bp-bar" role="toolbar" aria-label="Annotation" data-browser-bar="">
            <span className="ib-bp-count" data-browser-count="">Annotating · {notes.length}</span>
            <button type="button" className="ib-iconbtn" aria-label="Add a picture of the page" onClick={() => void screenshot()}>
              <Icon name="photo" />
            </button>
            <button type="button" className="ib-iconbtn" aria-label={hidden ? 'Show notes' : 'Hide notes'} aria-pressed={hidden} onClick={() => setHidden((h) => !h)}>
              <Icon name={hidden ? 'eye' : 'eyeOff'} />
            </button>
            <button type="button" className="ib-iconbtn" aria-label="Remove all notes" disabled={notes.length === 0} onClick={() => void clear()}>
              <Icon name="trash" />
            </button>
            <button type="button" className="ib-bp-send" disabled={notes.length === 0} onClick={props.onSend} data-browser-send="">
              Send
            </button>
            <button type="button" className="ib-iconbtn" aria-label="Stop annotating" onClick={() => setArmed(false)}>
              <Icon name="x" />
            </button>
          </div>
        )}
      </div>
    </aside>
  );
}
