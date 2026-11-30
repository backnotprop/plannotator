/**
 * The Herdr choice in Settings → Agents' "Start new agents in" (herdrStartIn.tsx). What this catches: Herdr offered
 * on a computer without it (and not chosen), or hidden while it is the choice (so it can't be turned back); a row that
 * says both "isn't on this computer" and "isn't open"; the too-old line lost; a state line shown while Herdr isn't chosen.
 */
import { describe, expect, test } from 'bun:test';
import { INBOX_HERDR_MISSING_SETTINGS, INBOX_HERDR_NOT_HERE_SETTINGS, INBOX_HERDR_TOO_OLD } from '@plannotator/core/inbox-launch-choice';
import { herdrStartIn } from './herdrStartIn';
import type { InboxLaunchSettings } from '../api';

const label = (id: string) => id;
const base = { enabled: true, full_permissions: false, herdr_agents: ['claude-code', 'pi', 'opencode'] } as unknown as InboxLaunchSettings;
const of = (extra: Record<string, unknown>) => herdrStartIn({ ...base, ...extra } as InboxLaunchSettings, label);
const texts = (extra: Record<string, unknown>) => of(extra).herdrStates.map((state) => state.text);

describe('the Herdr choice', () => {
  test('offered while Herdr is on this computer or chosen; never otherwise', () => {
    expect(of({ herdr_here: true }).offersHerdr).toBe(true);
    expect(of({ herdr_here: false }).offersHerdr).toBe(false);
    expect(of({ herdr_here: false, start_in: 'herdr' }).offersHerdr).toBe(true);
    expect(of({ herdr_here: true, herdr_agents: [] }).offersHerdr).toBe(false);
  });

  test('chosen: one state line each, missing alone when not installed', () => {
    expect(texts({ start_in: 'herdr', herdr_here: true, herdr_open: true })).toEqual([]);
    expect(texts({ start_in: 'herdr', herdr_here: true, herdr_open: false })).toEqual([INBOX_HERDR_NOT_HERE_SETTINGS]);
    expect(texts({ start_in: 'herdr', herdr_here: false, herdr_open: false })).toEqual([INBOX_HERDR_MISSING_SETTINGS]);
    expect(texts({ start_in: 'herdr', herdr_here: true, herdr_open: true, herdr_old: true })).toEqual([INBOX_HERDR_TOO_OLD]);
    expect(texts({ start_in: 'rex', herdr_here: false, herdr_open: false })).toEqual([]);
  });
});
