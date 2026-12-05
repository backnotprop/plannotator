import { afterEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { SidebarContainer } from './SidebarContainer';

// happy-dom does no layout, so the tab bar's widths are stubbed: `scrollWidth`
// is what the labeled tabs need, `clientWidth` what the rail gives them.
const hasDom = typeof document !== 'undefined';

let root: Root | null = null;
let host: HTMLElement | null = null;
let restoreWidths: (() => void) | null = null;

const baseProps: React.ComponentProps<typeof SidebarContainer> = {
  activeTab: 'toc',
  onTabChange: () => {},
  onClose: () => {},
  width: 200,
  blocks: [],
  annotations: [],
  activeSection: null,
  onTocNavigate: () => {},
  versionInfo: null,
  versions: [],
  selectedBaseVersion: null,
  onSelectBaseVersion: () => {},
  isPlanDiffActive: false,
  hasPreviousVersion: false,
  onActivatePlanDiff: () => {},
  isLoadingVersions: false,
  isSelectingVersion: false,
  fetchingVersion: null,
  onFetchVersions: () => {},
  archivePlans: [],
  selectedArchiveFile: null,
  onArchiveSelect: () => {},
  isLoadingArchive: false,
  showMessagesTab: true,
  messages: [],
  showFilesTab: true,
};

function stubWidths(client: number, scroll: number) {
  const proto = HTMLElement.prototype;
  const saved = {
    client: Object.getOwnPropertyDescriptor(proto, 'clientWidth'),
    scroll: Object.getOwnPropertyDescriptor(proto, 'scrollWidth'),
  };
  Object.defineProperty(proto, 'clientWidth', { configurable: true, get: () => client });
  Object.defineProperty(proto, 'scrollWidth', { configurable: true, get: () => scroll });
  restoreWidths = () => {
    if (saved.client) Object.defineProperty(proto, 'clientWidth', saved.client);
    else delete (proto as { clientWidth?: number }).clientWidth;
    if (saved.scroll) Object.defineProperty(proto, 'scrollWidth', saved.scroll);
    else delete (proto as { scrollWidth?: number }).scrollWidth;
  };
}

async function renderRail(props: Partial<React.ComponentProps<typeof SidebarContainer>> = {}) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root?.render(<SidebarContainer {...baseProps} {...props} />));
}

function tab(label: string): HTMLButtonElement | undefined {
  return Array.from(document.querySelectorAll<HTMLButtonElement>('button'))
    .find((button) => button.textContent?.trim() === label);
}

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  restoreWidths?.();
  restoreWidths = null;
});

describe('SidebarContainer desktop tab bar', () => {
  test.skipIf(!hasDom)('shows icons only when the labeled tabs overflow a narrow rail', async () => {
    stubWidths(180, 260);
    await renderRail();

    for (const label of ['Contents', 'Messages', 'Files']) {
      const button = tab(label);
      expect(button).toBeDefined();
      expect(button?.querySelector('span.sr-only')?.textContent).toBe(label);
      // The hidden label shows in the component tooltip, never a native title.
      expect(button?.hasAttribute('title')).toBe(false);
    }
  });

  test.skipIf(!hasDom)('keeps visible labels when the tabs fit', async () => {
    stubWidths(260, 260);
    await renderRail();

    for (const label of ['Contents', 'Messages', 'Files']) {
      const button = tab(label);
      expect(button).toBeDefined();
      expect(button?.querySelector('span.sr-only')).toBeNull();
      expect(button?.hasAttribute('title')).toBe(false);
    }
  });

  test.skipIf(!hasDom)('leaves the compact navigator to scroll its tabs', async () => {
    stubWidths(180, 260);
    await renderRail({ presentation: 'overlay' });

    expect(tab('Files')?.querySelector('span.sr-only')).toBeNull();
  });
});
