import React from 'react';
import ReactDOM from 'react-dom/client';
import { closedTabsTaken, IN_DESKTOP, InboxApp, readSettingsAtLoad, watchNewBuild } from '@plannotator/inbox';
import { onCaughtRenderError, RegionBoundary } from '@plannotator/ui/components/RegionBoundary';
import './index.css';

readSettingsAtLoad();
// A part that cannot arrive because the Inbox was updated under this window: save, and reload onto the new build.
watchNewBuild();
// Plannotator Desktop's window: its top strip and heading (inbox.css "Desktop"); "mac": the traffic lights over the page.
if (IN_DESKTOP) document.documentElement.setAttribute('data-desktop', /Mac/.test(navigator.platform) ? 'mac' : '');

// The service worker that shows notices on a phone and opens a tapped notice's thread (packages/server/inbox-service-worker.ts).
// The browser allows one only over HTTPS or on this computer.
// Reading `navigator.serviceWorker` throws where storage is blocked (Firefox): the Inbox runs without the worker there.
try {
  if (window.isSecureContext && 'serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' }).catch(() => {});
  }
} catch {
  // No worker: notices are the page's own.
}

const rootElement = document.getElementById('root');
if (!rootElement) throw new Error('Could not find root element to mount to');

const draw = () =>
  ReactDOM.createRoot(rootElement, { onCaughtError: onCaughtRenderError }).render(
    <React.StrictMode>
      {/* The last resort: a draw that throws past every region's own boundary never leaves the page blank. */}
      <RegionBoundary name="Inbox" page>
        <InboxApp />
      </RegionBoundary>
    </React.StrictMode>,
  );
const wait = closedTabsTaken();
if (wait) void wait.then(draw);
else draw();
