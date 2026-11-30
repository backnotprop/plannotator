// The Inbox draws OpenClaw, Cline and GitHub Copilot with the vendors' own marks
// (the same files as the site's, inbox-launch.test.ts), never the drawn outlines
// or the Copilot mascot head GitHub retired.
import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { HostMark } from './icons';
import { CopilotIcon } from '../icons/AgentIcons';
import { OPENCLAW_MARK_DATA_URI } from '../icons/openclawMark';
import { CLINE_BOT_PATHS } from '../icons/clineMark';
import { GITHUB_INVERTOCAT_PATH } from '../icons/githubMark';

describe('vendor marks in the Inbox', () => {
  test('an OpenClaw agent, on this computer or in the cloud, shows the OpenClaw mascot', () => {
    for (const host of ['openclaw', 'cloud-openclaw']) {
      const html = renderToStaticMarkup(<HostMark host={host} />);
      expect(html, host).toContain(`src="${OPENCLAW_MARK_DATA_URI}"`);
      expect(html, host).not.toContain('ib-glyph');
    }
  });

  test('a Cline agent shows the Cline bot', () => {
    const html = renderToStaticMarkup(<HostMark host="cline" />);
    for (const d of CLINE_BOT_PATHS) expect(html).toContain(`d="${d}"`);
    expect(html).not.toContain('ib-glyph');
  });

  test('Copilot is GitHub\'s Invertocat', () => {
    expect(renderToStaticMarkup(<CopilotIcon />)).toContain(`d="${GITHUB_INVERTOCAT_PATH}"`);
  });
});
