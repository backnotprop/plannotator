// The Inbox draws OpenClaw and Cline with the vendors' own marks (the same
// files as the site's, inbox-launch.test.ts), never the drawn outlines.
import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { AuthorMark, HostMark, TabGlyph } from './icons';
import { OPENCLAW_MARK_DATA_URI } from '../icons/openclawMark';
import { OH_MY_PI_MARK_DATA_URI } from '../icons/ohMyPiMark';
import { CLINE_BOT_PATHS } from '../icons/clineMark';

describe('vendor marks in the Inbox', () => {
  // Codex, Devin, DeepSeek Harness, Grok Build, Kiro and Droid draw their makers' marks, the same in a row and in the connect picker.
  test('Codex, Devin, DeepSeek Harness, Grok Build, Kiro and Droid show their makers\' marks, never a drawn letter', () => {
    for (const [host, pick, mark] of [['codex', 'codex', 'codex'], ['cloud-devin', 'windsurf', 'devin'], ['dsh', 'dsh', 'dsh'], ['grok', 'grok', 'grok'], ['kiro', 'kiro', 'kiro'], ['droid', null, 'droid']] as const) {
      const row = renderToStaticMarkup(<HostMark host={host} />);
      expect(row, host).toContain(`data-mark="${mark}"`);
      expect(row, host).not.toContain('ib-glyph');
      if (pick) expect(renderToStaticMarkup(<TabGlyph harness={pick} />), pick).toContain(`data-mark="${mark}"`);
    }
  });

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

  // The owner pasted ChatGPT's own Dot icon (a line-drawn blob with a face) in place of the plain black dot first drawn:
  // a line mark in the theme's colour like the other drawn marks, never a filled shape that reads as a black blot.
  test("a ChatGPT dot shows the Dot's face as a line mark, not a filled dot", () => {
    const html = renderToStaticMarkup(<HostMark host="cloud-dot" />);
    expect(html).toContain('data-mark="cloud-dot"');
    expect(html).not.toContain('<circle');
    expect(html).not.toMatch(/fill="(?!none)/);
    expect(html).toContain('stroke="currentColor"');
    expect(html).not.toBe(renderToStaticMarkup(<HostMark host="cloud" />));
  });

  test('a Cline agent shows the Cline bot', () => {
    const html = renderToStaticMarkup(<HostMark host="cline" />);
    for (const d of CLINE_BOT_PATHS) expect(html).toContain(`d="${d}"`);
    expect(html).not.toContain('ib-glyph');
  });
});
