import { afterEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { HtmlViewerProps } from './HtmlViewer';
import { NO_NETWORK_CSP_META, SELF_CONTAINED_CSP } from './srcdoc';
import { LINK_GUARD_FUNCTION } from './linkGuard';

const hasDom = typeof document !== 'undefined';
const viewer = hasDom ? await import('./HtmlViewer') : null;
const roots: Array<ReturnType<typeof createRoot>> = [];
const rawHtml = '<!doctype html><html><head><title>Policy</title></head><body><p>Target</p></body></html>';

afterEach(async () => {
  if (!hasDom) return;
  await act(async () => { for (const root of roots.splice(0)) root.unmount(); });
  document.body.replaceChildren();
});

function mount() {
  if (!viewer) throw new Error('DOM test environment is not registered');
  const { HtmlViewer } = viewer;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  roots.push(root);
  return {
    host,
    async render(props: Partial<HtmlViewerProps> = {}) {
      await act(async () => root.render(<HtmlViewer rawHtml={rawHtml} annotations={[]}
        onAddAnnotation={() => {}} onSelectAnnotation={() => {}} selectedAnnotationId={null}
        mode="selection" inputMethod="pinpoint" {...props} />));
      return host.querySelector('iframe')!;
    },
  };
}

describe.if(hasDom)('HtmlViewer resourcePolicy', () => {
  const conflicts: Partial<HtmlViewerProps>[] = [
    { src: '' }, { liveSession: { origin: 'http://localhost', token: 'test' } },
    { liveSandbox: '' }, { bridgeScriptUrl: '' }, { frameUrl: async () => null },
    { hostNavigates: true }, { sandbox: 'allow-scripts allow-same-origin' }, { sandbox: '' },
    // Exactly two values pass: anything added to them, reordered or loosely typed is refused, never trimmed to fit.
    { sandbox: 'allow-scripts allow-forms allow-same-origin' }, { sandbox: 'allow-same-origin' },
    { sandbox: 'allow-scripts allow-popups' }, { sandbox: 'allow-scripts allow-top-navigation' },
    { sandbox: 'allow-scripts allow-modals' }, { sandbox: 'allow-forms allow-scripts' }, { sandbox: ' allow-scripts' },
    { sandbox: null as unknown as string },
  ];
  for (const conflict of conflicts) {
    test(`rejects ${Object.keys(conflict)[0]}=${String(Object.values(conflict)[0])} without mounting an iframe`, async () => {
      const mounted = mount();
      await expect(mounted.render({ resourcePolicy: 'self-contained', ...conflict }))
        .rejects.toThrow(Object.keys(conflict)[0]);
      expect(mounted.host.querySelector('iframe')).toBeNull();
    });
  }
  test('forces the restricted sandbox and puts the host CSP before author markup', async () => {
    const { render } = mount();
    const frame = await render({ resourcePolicy: 'self-contained' });
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
    expect(frame.srcdoc.startsWith(`<!doctype html><meta http-equiv="Content-Security-Policy" content="${SELF_CONTAINED_CSP}"><script>`)).toBe(true);
    expect((await render({ resourcePolicy: 'self-contained', sandbox: 'allow-scripts', hostNavigates: false })))
      .toBe(frame);
  });
  test('a host whose pages send forms (hosted Spaces) gets the forms sandbox it asks for, never same-origin', async () => {
    const { render } = mount();
    const frame = await render({ resourcePolicy: 'self-contained', sandbox: 'allow-scripts allow-forms' });
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-forms');
    expect(frame.srcdoc).toContain("form-action 'none'");
  });
  test('policy changes replace the frame in both directions, while unchanged policies keep it', async () => {
    const { render } = mount();
    const original = await render();
    const originalDocument = original.srcdoc;
    expect(await render()).toBe(original);
    expect(original.srcdoc).toBe(originalDocument);
    const restricted = await render({ resourcePolicy: 'self-contained' });
    expect(restricted).not.toBe(original);
    expect(restricted.getAttribute('sandbox')).toBe('allow-scripts');
    const restored = await render();
    expect(restored).not.toBe(restricted);
    expect(restored.srcdoc).not.toContain('Content-Security-Policy');
    expect(restored.getAttribute('sandbox')).toBe('allow-scripts allow-modals');
  });
  test('without the option the frame is the default one: no host policy, link guard first, every prop accepted', async () => {
    const { render } = mount();
    const frame = await render();
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-modals');
    // The link guard still sits right after the doctype, where the policy would go.
    expect(frame.srcdoc.startsWith(`<!doctype html><script>${LINK_GUARD_FUNCTION}('`)).toBe(true);
    expect(frame.srcdoc).not.toContain('Content-Security-Policy');
    expect(frame.srcdoc).not.toContain('__plannotatorLiveConfig", { value: null');
    // Props the policy rejects are a host's ordinary choices without it.
    const custom = await render({ sandbox: 'allow-scripts allow-same-origin', hostNavigates: true });
    expect(custom.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin allow-popups');
    expect(custom.srcdoc).not.toContain('Content-Security-Policy');
  });
  test('the server marker still restricts connections when the host policy is off', async () => {
    const { render } = mount();
    const marked = rawHtml.replace('<head>', '<head><meta name="plannotator-network" content="none">');
    const restricted = await render({ rawHtml: marked, resourcePolicy: 'self-contained' });
    expect(restricted.srcdoc).toContain(SELF_CONTAINED_CSP);
    expect(restricted.srcdoc).not.toContain(NO_NETWORK_CSP_META);
    const frame = await render({ rawHtml: marked });
    expect(frame.srcdoc.startsWith(`<!doctype html>${NO_NETWORK_CSP_META}`)).toBe(true);
    expect(frame.srcdoc).not.toContain(SELF_CONTAINED_CSP);
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-modals');
  });
});
