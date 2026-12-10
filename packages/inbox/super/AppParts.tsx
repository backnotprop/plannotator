/**
 * A Composio app in the super thread dialogs: its connection line (connected, or Connect: Composio's sign-in in a new
 * tab). Its mark is `SuperMark` with the app's slug (rowLook.tsx: the source's own mark, else AppLogo.tsx).
 */
import { useEffect, useState } from 'react';
import { Icon } from '../icons';
import { connectComposioApp, readComposioApps } from './composioApps';
import { superErrorWords } from './superInput';
import { SUPER_WORDS as W } from './words';

const isHttps = (url: unknown): url is string => {
  if (typeof url !== 'string') return false;
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
};

/**
 * Whether the app is connected, as Composio says now (the app search by its name, read once per dialog and past the
 * server's cache, `fresh=1`: a disconnect hours ago is not "Connected"): null while it reads, or when the answer does
 * not name the app, so the line says nothing rather than something untrue.
 */
export function useAppConnected(app: { slug: string; name: string } | null): boolean | null {
  const [read, setRead] = useState<{ slug: string; connected: boolean | null } | null>(null);
  const slug = app?.slug ?? null;
  const name = app?.name ?? '';
  useEffect(() => {
    if (!slug) return;
    let live = true;
    readComposioApps(9, name, true).then(
      (apps) => live && setRead({ slug, connected: apps.find((a) => a.slug === slug)?.connected ?? null }),
      () => live && setRead({ slug, connected: null }),
    );
    return () => {
      live = false;
    };
  }, [slug, name]);
  return read && read.slug === slug ? read.connected : null;
}

export function AppLine({ app, connected }: { app: { slug: string; name: string }; connected: boolean | null }) {
  const [said, setSaid] = useState<string | null>(null);
  if (connected === null) return <p className="sp-conn" />;
  const connect = async () => {
    try {
      const { url } = await connectComposioApp(app.slug);
      // Only Composio's hosted sign-in, over https: any other answer opens nothing.
      if (!isHttps(url)) return;
      window.open(url, '_blank', 'noopener');
      setSaid(W.appConnectOpened(app.name));
    } catch (error) {
      setSaid(superErrorWords(error));
    }
  };
  return (
    <p className="sp-conn" data-super-app-line={connected ? 'connected' : 'not-connected'}>
      {connected ? <Icon name="check" size={14} /> : null}
      <span>{said ?? (connected ? W.appConnected(app.name) : W.appNotConnected(app.name))}</span>
      {!connected && !said && (
        <button type="button" className="ib-btn sp-act" onClick={() => void connect()} data-super-app-connect="">
          {W.appConnect}
        </button>
      )}
    </p>
  );
}
