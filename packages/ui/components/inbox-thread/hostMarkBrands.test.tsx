// The Inbox draws OpenClaw and Cline with the vendors' own marks (the same
// files as the site's, inbox-launch.test.ts), never the drawn outlines.
import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { AuthorMark, HostMark } from './icons';
import { OPENCLAW_MARK_DATA_URI } from '../icons/openclawMark';
import { OH_MY_PI_MARK_DATA_URI } from '../icons/ohMyPiMark';
import { CLINE_BOT_PATHS } from '../icons/clineMark';

describe('vendor marks in the Inbox', () => {
  test('an OpenClaw agent, on this computer or in the cloud, shows the OpenClaw mascot', () => {
    for (const host of ['openclaw', 'cloud-openclaw']) {
      const html = renderToStaticMarkup(<HostMark host={host} />);
      expect(html, host).toContain(`src="${OPENCLAW_MARK_DATA_URI}"`);
      expect(html, host).not.toContain('ib-glyph');
    }
  });

  // Oh My Pi's sessions are Pi's on the wire (host `pi`); its own π, never Pi's mark (the owner, on the PR's pictures).
  test("an Oh My Pi agent shows Oh My Pi's own mark, not Pi's; a Pi agent keeps Pi's", () => {
    const pi = renderToStaticMarkup(<HostMark host="pi" />);
    const omp = [
      renderToStaticMarkup(<HostMark host="oh-my-pi" />),
      // Its messages: a `pi` author stored under "Oh My Pi".
      renderToStaticMarkup(<AuthorMark author={{ kind: 'agent', host: 'pi', session: 'omp-1', name: 'Oh My Pi' }} />),
    ];
    for (const html of omp) {
      expect(html).toContain(`src="${OH_MY_PI_MARK_DATA_URI}"`);
      expect(html).not.toBe(pi);
      expect(html).not.toContain('#F09082');
    }
    expect(pi).toContain('#F09082');
    expect(renderToStaticMarkup(<AuthorMark author={{ kind: 'agent', host: 'pi', session: 'pi-1', name: null }} />)).toBe(pi);
  });

  test('a Cline agent shows the Cline bot', () => {
    const html = renderToStaticMarkup(<HostMark host="cline" />);
    for (const d of CLINE_BOT_PATHS) expect(html).toContain(`d="${d}"`);
    expect(html).not.toContain('ib-glyph');
  });
});
