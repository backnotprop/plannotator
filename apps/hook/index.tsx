// KaTeX registered before the App evaluates, so a local plan's math is typeset
// on the first commit (tests/entry-assets.test.ts). The share portal leaves
// this out and loads KaTeX on the first math in a document.
import '@plannotator/ui/utils/math-eager';
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from '@plannotator/editor';
import '@plannotator/editor/styles';
import { onCaughtRenderError, RegionBoundary } from '@plannotator/ui/components/RegionBoundary';
import { configurePlannotatorUI } from '@plannotator/ui/configure';

// The page the plan review and annotate servers serve (Bun and Pi): they have
// /api/usage-count, so the toolbar's anonymous usage counts go there. The share
// portal renders the same App and leaves this off.
configurePlannotatorUI({ usageCount: true });

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error("Could not find root element to mount to");
}

const root = ReactDOM.createRoot(rootElement, { onCaughtError: onCaughtRenderError });
root.render(
  <React.StrictMode>
    {/* The last resort: a draw that throws past every region's own boundary never leaves the page blank. */}
    <RegionBoundary name="Plan review" page>
      <App />
    </RegionBoundary>
  </React.StrictMode>
);