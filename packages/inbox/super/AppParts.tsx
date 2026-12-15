/**
 * A Composio app in the super thread dialogs: its connection line (connected, or Connect: Composio's sign-in in a new
 * tab). Its mark is `SuperMark` with the app's slug (rowLook.tsx: the source's own mark, else AppLogo.tsx).
 */
import { useEffect, useState } from 'react';
import type { InboxComposioToolkit } from '@plannotator/core/inbox-types';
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

/** Connected, its connection expired (connecting again fixes it), not connected, or not known. */
type Connection = boolean | 'expired' | null;
export const connectionOf = (app: InboxComposioToolkit | undefined): Connection => (!app ? null : app.connected ? true : app.connection_state === 'expired' ? 'expired' : false);

/**
 * Whether the app is connected, as Composio says now (the app search by its name, read once per dialog and past the
 * server's cache, `fresh=1`: a disconnect hours ago is not "Connected"): null while it reads, or when the answer does
 * not name the app, so the line says nothing rather than something untrue.
 */
export function useAppConnected(app: { slug: string; name: string } | null): Connection {
  const [read, setRead] = useState<{ slug: string; connected: Connection } | null>(null);
  const slug = app?.slug ?? null;
  const name = app?.name ?? '';
  useEffect(() => {
    if (!slug) return;
    let live = true;
    readComposioApps(9, name, true).then(
      (apps) => live && setRead({ slug, connected: connectionOf(apps.find((a) => a.slug === slug)) }),
      () => live && setRead({ slug, connected: null }),
    );
    return () => {
      live = false;
    };
  }, [slug, name]);
  return read && read.slug === slug ? read.connected : null;
}

export function AppLine({ app, connected }: { app: { slug: string; name: string }; connected: Connection }) {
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
    <p className="sp-conn" data-super-app-line={connected === true ? 'connected' : connected === 'expired' ? 'expired' : 'not-connected'}>
      {connected === true ? <Icon name="check" size={14} /> : null}
      <span>{said ?? (connected === true ? W.appConnected(app.name) : connected === 'expired' ? W.appExpired(app.name) : W.appNotConnected(app.name))}</span>
      {connected !== true && !said && (
        <button type="button" className="ib-btn sp-act" onClick={() => void connect()} data-super-app-connect="">
          {W.appConnect}
        </button>
      )}
    </p>
  );
}
