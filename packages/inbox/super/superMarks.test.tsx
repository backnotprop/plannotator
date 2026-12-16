/**
 * A super thread's mark is its source's own logo (packages/ui/components/icons/SourceMarks.tsx, through `SuperMark`).
 * What this catches: two sources drawing the same mark (a copy-paste of one logo), a known source falling back to the
 * neutral mark, an unknown source drawing some brand's logo, a per-thread icon that is a generic glyph (the old
 * "pullRequest" pick) drawing that glyph instead of the source's logo, and an ordinary agent whose host is named
 * "github" (or another source) drawing that source's logo: the shared mark must stay as it is for everyone.
 */
import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { HostMark, hostHasMark } from '@plannotator/ui/components/inbox-thread/icons';
import { SUPER_ICONS, SuperMark } from './rowLook';

const SOURCES = ['github', 'gitlab', 'sentry', 'linear', 'slack', 'gmail', 'jira'] as const;
const mark = (source: string | null, icon?: string) => renderToStaticMarkup(<SuperMark source={source} icon={icon} size={16} />);
const neutral = mark('pagerduty');

describe('source marks', () => {
  test('each known source draws its own mark, none the same as another or the neutral one', () => {
    const drawn = SOURCES.map((s) => mark(s));
    expect(new Set(drawn).size).toBe(SOURCES.length);
    for (const m of drawn) expect(m).not.toBe(neutral);
  });

  test('an unknown or missing source draws a letter tile, never a generic glyph or another brand’s logo', () => {
    for (const m of [mark('pagerduty'), mark(null), mark('webhook')]) {
      expect(m).not.toContain('<svg');
      expect(m).toContain('sp-applogo');
    }
    expect(mark('webhook')).toContain('>W<');
  });

  test('a per-thread icon picks another source’s logo, never a generic glyph', () => {
    expect(mark('github', 'sentry')).toBe(mark('sentry'));
    expect(mark('github', 'pullRequest')).toBe(mark('github'));
    expect(mark('github', 'bell')).toBe(mark('github'));
    expect([...SUPER_ICONS].sort()).toEqual([...SOURCES].sort());
  });

  // Hidden features stay hidden: an ordinary agent whose host is named like a source keeps the mark it has on main
  // (the neutral glyph). Only a super thread's own event draws the logo (SuperMessageMark, superWindow.test.tsx).
  test('an agent host named like a source ("github", "slack"…) keeps the ordinary neutral mark', () => {
    const unknownHost = renderToStaticMarkup(<HostMark host="no-such-host" />);
    for (const s of SOURCES) {
      expect(hostHasMark(s)).toBe(false);
      expect(renderToStaticMarkup(<HostMark host={s} />)).toBe(unknownHost);
      expect(renderToStaticMarkup(<HostMark host={s} big />)).toBe(renderToStaticMarkup(<HostMark host="no-such-host" big />));
    }
  });
});
