/**
 * `CodeFilePopout` line wrapping (#6138): follows `displayOptions.codeOverflow`
 * (`configStore.get('codeOverflow')`) by default, provides a header toggle to
 * switch wrapping in place, and still honors an explicit `overflow` prop.
 */
import { afterAll, afterEach, describe, expect, mock, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { configStore } from '../config';

const hasDom = typeof document !== 'undefined';

let lastOverflow: string | undefined;
interface StubProps {
  options?: { overflow?: string };
  file: { contents: string };
}
const realPierreDiffsReact = { ...(await import('@pierre/diffs/react')) };
mock.module('@pierre/diffs/react', () => ({
  ...realPierreDiffsReact,
  File: function MockFile(props: StubProps) {
    lastOverflow = props.options?.overflow;
    return <div data-mock-overflow={props.options?.overflow ?? ''} />;
  },
}));

const popoutModule = hasDom ? await import('./CodeFilePopout') : null;

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  lastOverflow = undefined;
  configStore.set('codeOverflow', 'scroll');
  if (hasDom) document.body.replaceChildren();
});

afterAll(() => {
  mock.module('@pierre/diffs/react', () => realPierreDiffsReact);
});

async function mount(node: React.ReactElement) {
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(node);
  });
}

describe.if(hasDom)('CodeFilePopout line wrapping', () => {
  test('defaults to scroll and toggles to wrap via the header button or configStore', async () => {
    const CodeFilePopout = popoutModule!.CodeFilePopout;
    configStore.set('codeOverflow', 'scroll');
    await mount(
      <CodeFilePopout
        open
        onClose={() => {}}
        filepath="data.yaml"
        contents={'description: "' + 'long '.repeat(80) + '"\n'}
      />,
    );
    expect(lastOverflow).toBe('scroll');

    const wrapBtn = document.querySelector<HTMLButtonElement>('button[title="Wrap long lines"]');
    expect(wrapBtn).not.toBeNull();
    expect(wrapBtn!.getAttribute('aria-pressed')).toBe('false');

    await act(async () => wrapBtn!.click());
    expect(configStore.get('codeOverflow')).toBe('wrap');
    expect(lastOverflow).toBe('wrap');
    expect(document.querySelector<HTMLButtonElement>('button[title="Disable line wrap"]')?.getAttribute('aria-pressed')).toBe('true');
  });

  test('explicit overflow prop overrides configStore and omits the header toggle', async () => {
    const CodeFilePopout = popoutModule!.CodeFilePopout;
    configStore.set('codeOverflow', 'scroll');
    await mount(
      <CodeFilePopout
        open
        onClose={() => {}}
        filepath="data.yaml"
        contents="key: value\n"
        overflow="wrap"
      />,
    );
    expect(lastOverflow).toBe('wrap');
    expect(document.querySelector('button[title="Wrap long lines"], button[title="Disable line wrap"]')).toBeNull();
  });
});
