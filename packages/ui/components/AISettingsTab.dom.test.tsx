import { afterEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const hasDom = typeof document !== 'undefined';
const tabModule = hasDom ? await import('./AISettingsTab') : null;

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

describe.if(hasDom)('AISettingsTab deferred model discovery', () => {
  test('starts discovery only when a user clicks a provider, never on open', async () => {
    const { AISettingsTab } = tabModule!;
    const activated: Array<{ id: string; options?: { picked?: boolean } }> = [];
    const selected: Array<string | null> = [];
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);

    await act(async () =>
      root!.render(
        <AISettingsTab
          providers={[
            { id: 'codex-sdk', name: 'codex-sdk', capabilities: { streaming: true } },
            { id: 'antigravity-sdk', name: 'antigravity-sdk', capabilities: { streaming: true } },
          ]}
          selectedProviderId="codex-sdk"
          onProviderChange={(id) => selected.push(id)}
          onActivateProvider={(id, options) => activated.push({ id, options })}
        />,
      ),
    );

    // Opening Settings -> AI must not spawn Codex/Claude/Antigravity CLI discovery.
    expect(activated).toEqual([]);

    const buttons = Array.from(host.querySelectorAll<HTMLButtonElement>('button'));
    const agyButton = buttons.find((b) => b.textContent?.includes('Antigravity'));
    expect(agyButton).toBeTruthy();

    await act(async () => {
      agyButton!.click();
    });

    expect(selected).toEqual(['antigravity-sdk']);
    expect(activated).toEqual([{ id: 'antigravity-sdk', options: { picked: true } }]);
  });
});
