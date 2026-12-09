/**
 * A Composio app in the super thread dialogs: its mark (the server's cached logo; the source's own mark or the neutral
 * globe when there is none) and its connection line (connected, or Connect: Composio's sign-in in a new tab).
 */
import { useState } from 'react';
import { Icon } from '../icons';
import { composioLogoUrl, connectComposioApp } from './composioApps';
import { SuperMark } from './rowLook';
import { superErrorWords } from './superInput';
import { SUPER_WORDS as W } from './words';

export function AppMark({ slug, size = 16 }: { slug: string; size?: number }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <SuperMark source={slug} size={size} />;
  return <img className="sp-app-mk" src={composioLogoUrl(slug)} width={size} height={size} alt="" onError={() => setFailed(true)} data-super-app-mark={slug} />;
}

export function AppLine({ app, connected }: { app: { slug: string; name: string }; connected: boolean | null }) {
  const [said, setSaid] = useState<string | null>(null);
  if (connected === null) return <p className="sp-conn" />;
  const connect = async () => {
    try {
      const { url } = await connectComposioApp(app.slug);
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
