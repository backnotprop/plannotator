import React from 'react';
import ReactDOM from 'react-dom/client';
import { IN_DESKTOP, InboxApp, readSettingsAtLoad } from '@plannotator/inbox';
import { onCaughtRenderError, RegionBoundary } from '@plannotator/ui/components/RegionBoundary';
import './index.css';

readSettingsAtLoad();
// Plannotator Desktop's window: its top strip and heading (inbox.css "Desktop"); "mac": the traffic lights over the page.
if (IN_DESKTOP) document.documentElement.setAttribute('data-desktop', /Mac/.test(navigator.platform) ? 'mac' : '');

const rootElement = document.getElementById('root');
if (!rootElement) throw new Error('Could not find root element to mount to');

ReactDOM.createRoot(rootElement, { onCaughtError: onCaughtRenderError }).render(
  <React.StrictMode>
    {/* The last resort: a draw that throws past every region's own boundary never leaves the page blank. */}
    <RegionBoundary name="Inbox" page>
      <InboxApp />
    </RegionBoundary>
  </React.StrictMode>,
);
