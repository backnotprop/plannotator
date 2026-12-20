/**
 * A window hearing `event: capabilities` (capabilities.ts; review of #2598, finding 4: the owner's rule that settings
 * sync everywhere): the frame as the Inbox sends it, through the page's frame reader, onto the settings App holds.
 *
 * What regresses: a Board turned on in one window (Settings, or a reveal's "Turn it on") not reaching the phone or
 * another tab's sidebar until a reload; a frame changing a switch it does not name; a malformed Board value applied.
 */
import { describe, expect, test } from 'bun:test';
import { dispatchInboxFrame, INBOX_EVENT_FRAMES, type InboxEventHandlers, type SettingsModel } from './api';
import { namesCapability, withCapabilities } from './capabilities';

type Held = Pick<SettingsModel, 'serverSession' | 'board' | 'steps' | 'float_drafts' | 'code_review' | 'system'>;

/** What App's onCapabilities does with a frame: apply what it names, else read the settings again. */
function hear(data: string, settings: Held): { settings: Held; reread: boolean } {
  let next = settings;
  let reread = false;
  const handlers: InboxEventHandlers = {
    onRecord: () => {},
    onStatus: () => {},
    onCapabilities: (capabilities) => {
      if (namesCapability(capabilities)) next = withCapabilities(next, capabilities);
      else reread = true;
    },
  };
  dispatchInboxFrame({ name: 'capabilities', id: null, data }, handlers);
  return { settings: next, reread };
}

const OFF: Held = { serverSession: 's', board: { on: false }, steps: { on: true }, code_review: { on: true } };

describe('event: capabilities', () => {
  test('the Board turned on in another window: this window takes it (its sidebar row shows), every other switch as it was', () => {
    // The frame the Inbox sends when the Board is saved (inbox.ts onCapabilities): every window-followed switch.
    const { settings, reread } = hear(JSON.stringify({ board: { on: true }, steps: { on: true } }), OFF);
    expect(reread).toBe(false);
    expect(settings).toEqual({ serverSession: 's', board: { on: true }, steps: { on: true }, code_review: { on: true } });
    // And off again.
    expect(hear(JSON.stringify({ board: { on: false }, steps: { on: true } }), settings).settings.board).toEqual({ on: false });
  });

  test("Bro mode's old switch in a frame (gone since the writing style replaced it) is no switch here: nothing taken", () => {
    const { settings, reread } = hear(JSON.stringify({ bro: { on: true } }), OFF);
    expect(reread).toBe(true);
    expect(settings).toEqual(OFF);
  });

  test('floating reply drafts turned on, then off, in another window: this window follows; a frame without it leaves it', () => {
    const on = hear(JSON.stringify({ board: { on: false }, steps: { on: true }, float_drafts: { on: true } }), { ...OFF, float_drafts: { on: false } });
    expect(on.reread).toBe(false);
    expect(on.settings.float_drafts).toEqual({ on: true });
    expect(hear(JSON.stringify({ board: { on: false }, steps: { on: true }, float_drafts: { on: false } }), on.settings).settings.float_drafts).toEqual({ on: false });
    // The server leaves it out of a frame while it is off and was not the change: the window keeps what it has.
    expect(hear(JSON.stringify({ board: { on: true }, steps: { on: true } }), on.settings).settings.float_drafts).toEqual({ on: true });
  });

  test('thread panes turned on, then off, in Settings (this window or another): the window follows; a frame without them leaves them', () => {
    // The server names `split_view` only in the frame of its own change (inbox.ts onCapabilities).
    const on = hear(JSON.stringify({ board: { on: false }, steps: { on: true }, split_view: { on: true } }), { ...OFF, split_view: { on: false } } as Held);
    expect(on.reread).toBe(false);
    expect((on.settings as { split_view?: unknown }).split_view).toEqual({ on: true });
    const off = hear(JSON.stringify({ board: { on: false }, steps: { on: true }, split_view: { on: false } }), on.settings);
    expect((off.settings as { split_view?: unknown }).split_view).toEqual({ on: false });
    expect((hear(JSON.stringify({ board: { on: true }, steps: { on: true } }), on.settings).settings as { split_view?: unknown }).split_view).toEqual({ on: true });
    // A frame naming only it is applied, not a reason to read the settings again.
    expect(hear(JSON.stringify({ split_view: { on: true } }), OFF).reread).toBe(false);
  });

  test('the message rail hidden, then shown, in another window: the window follows from the frame alone; a frame without it leaves it', () => {
    const hid = hear(JSON.stringify({ thread_ticks: { on: false } }), { ...OFF, thread_ticks: { on: true } } as Held);
    expect(hid.reread).toBe(false);
    expect((hid.settings as { thread_ticks?: unknown }).thread_ticks).toEqual({ on: false });
    expect((hear(JSON.stringify({ board: { on: true }, steps: { on: true } }), hid.settings).settings as { thread_ticks?: unknown }).thread_ticks).toEqual({ on: false });
    expect((hear(JSON.stringify({ thread_ticks: { on: true } }), hid.settings).settings as { thread_ticks?: unknown }).thread_ticks).toEqual({ on: true });
  });

  test('a frame without the Board leaves it; a malformed Board value is not applied', () => {
    const on = { ...OFF, board: { on: true } };
    expect(hear(JSON.stringify({ steps: { on: false } }), on).settings).toEqual({ ...on, steps: { on: false } });
    expect(hear(JSON.stringify({ board: { on: 'yes' }, steps: { on: true } }), OFF).settings.board).toEqual({ on: false });
    // Nothing named (an empty frame): the window reads the settings again.
    expect(hear('{}', OFF).reread).toBe(true);
  });

  test('System turned on in another window: this window takes it (the Reviews System button shows)', () => {
    const { settings } = hear(JSON.stringify({ board: { on: false }, steps: { on: true }, code_review: { on: true }, system: { on: true } }), { ...OFF, system: { on: false } });
    expect(settings.system).toEqual({ on: true });
    expect(hear(JSON.stringify({ board: { on: false }, system: { on: 'yes' } }), { ...OFF, system: { on: false } }).settings.system).toEqual({ on: false });
  });

  test('decision mode turned off, then on, in another window: this window follows; a frame without it leaves it', () => {
    const off = hear(JSON.stringify({ board: { on: false }, decision_mode: { on: false }, steps: { on: true } }), { ...OFF, decision_mode: { on: true } } as Held);
    expect(off.reread).toBe(false);
    expect((off.settings as { decision_mode?: unknown }).decision_mode).toEqual({ on: false });
    expect((hear(JSON.stringify({ decision_mode: { on: true } }), off.settings).settings as { decision_mode?: unknown }).decision_mode).toEqual({ on: true });
    // The server leaves it out while it is on and was not the change: the window keeps what it has.
    expect((hear(JSON.stringify({ board: { on: true }, steps: { on: true } }), off.settings).settings as { decision_mode?: unknown }).decision_mode).toEqual({ on: false });
    // A malformed value is not applied.
    expect((hear(JSON.stringify({ board: { on: false }, decision_mode: { on: 'no' } }), off.settings).settings as { decision_mode?: unknown }).decision_mode).toEqual({ on: false });
    // The frame carries only `on`: the environment's lock the settings read gave stays (Settings keeps the switch locked).
    const locked = { ...OFF, decision_mode: { on: false, env: false } } as Held;
    expect((hear(JSON.stringify({ board: { on: false }, decision_mode: { on: false } }), locked).settings as { decision_mode?: unknown }).decision_mode).toEqual({ on: false, env: false });
  });

  test('Grid (with Decision mode in its old place) turned in another window, or taken from a linked computer: this window follows; a frame without them leaves them', () => {
    const before = { ...OFF, experimental: { decision_mode: { on: false, env: null }, grid: { on: false, env: null } } } as Held;
    // The server names `experimental` only in the frame of its own change (inbox.ts onCapabilities).
    const on = hear(JSON.stringify({ board: { on: false }, steps: { on: true }, experimental: { decision_mode: { on: false, env: null }, grid: { on: true, env: null } } }), before);
    expect(on.reread).toBe(false);
    expect((on.settings as { experimental?: unknown }).experimental).toEqual({ decision_mode: { on: false, env: null }, grid: { on: true, env: null } });
    expect((hear(JSON.stringify({ board: { on: true }, steps: { on: true } }), on.settings).settings as { experimental?: unknown }).experimental).toEqual({ decision_mode: { on: false, env: null }, grid: { on: true, env: null } });
    // A malformed one is not applied.
    expect((hear(JSON.stringify({ board: { on: false }, experimental: { grid: { on: true } } }), before).settings as { experimental?: unknown }).experimental).toEqual((before as { experimental?: unknown }).experimental);
  });

  test('Swarm turned in another window or on a linked computer: this window takes it, and a Grid turn keeps it on', () => {
    const off = { decision_mode: { on: false, env: null }, grid: { on: false, env: null }, swarm: { on: false, env: null } };
    const before = { ...OFF, experimental: off } as Held;
    const on = hear(JSON.stringify({ board: { on: false }, experimental: { ...off, swarm: { on: true, env: null } } }), before);
    expect((on.settings as { experimental?: { swarm?: unknown } }).experimental?.swarm).toEqual({ on: true, env: null });
    const grid = hear(JSON.stringify({ board: { on: false }, experimental: { ...off, grid: { on: true, env: null }, swarm: { on: true, env: null } } }), on.settings);
    expect((grid.settings as { experimental?: unknown }).experimental).toEqual({ ...off, grid: { on: true, env: null }, swarm: { on: true, env: null } });
  });

  test('Work and decisions turned in another window or on a linked computer: this window takes it on and off', () => {
    const off = { decision_mode: { on: false, env: null }, grid: { on: false, env: null }, swarm: { on: false, env: null }, thread_pane: { on: false, env: null } };
    const before = { ...OFF, experimental: off } as Held;
    const on = hear(JSON.stringify({ board: { on: false }, experimental: { ...off, thread_pane: { on: true, env: null } } }), before);
    expect((on.settings as { experimental?: { thread_pane?: unknown } }).experimental?.thread_pane).toEqual({ on: true, env: null });
    const back = hear(JSON.stringify({ board: { on: false }, experimental: off }), on.settings);
    expect((back.settings as { experimental?: { thread_pane?: unknown } }).experimental?.thread_pane).toEqual({ on: false, env: null });
  });

  test('Work and decisions default tab changed in another window: this window takes valid tabs, ignores malformed ones, and keeps it on unrelated frames', () => {
    const before = { ...OFF, thread_pane_tab: 'last' } as Held;
    const waiting = hear(JSON.stringify({ thread_pane_tab: 'waiting' }), before);
    expect(waiting.reread).toBe(false);
    expect((waiting.settings as { thread_pane_tab?: unknown }).thread_pane_tab).toBe('waiting');
    // Unrelated frame keeps the configured default tab.
    expect((hear(JSON.stringify({ board: { on: true } }), waiting.settings).settings as { thread_pane_tab?: unknown }).thread_pane_tab).toBe('waiting');
    // Malformed value is ignored.
    expect((hear(JSON.stringify({ board: { on: false }, thread_pane_tab: 'bogus' }), waiting.settings).settings as { thread_pane_tab?: unknown }).thread_pane_tab).toBe('waiting');
    expect((hear(JSON.stringify({ thread_pane_tab: 'last' }), waiting.settings).settings as { thread_pane_tab?: unknown }).thread_pane_tab).toBe('last');
  });

  test('the coordinator switch rides in the settings (on while carried, off when a frame leaves it out); only its own frame reads the record again', async () => {
    const off = { decision_mode: { on: false, env: null }, grid: { on: false, env: null }, swarm: { on: false, env: null } };
    const before = { ...OFF, experimental: off } as Held;
    const { coordinatorEvents } = await import('./coordinator/coordinatorEvents');
    let reads = 0;
    const stop = coordinatorEvents.subscribe(() => reads++);
    try {
      const on = hear(JSON.stringify({ board: { on: false }, experimental: { ...off, coordinator: { on: true, env: null } } }), before);
      expect((on.settings as { experimental?: unknown }).experimental).toEqual({ ...off, coordinator: { on: true, env: null } });
      // The settings decide whether the record is read (coordinatorStore.ts `setCoordinatorSwitch`): a switch frame reads nothing itself.
      expect(reads).toBe(0);
      const offAgain = hear(JSON.stringify({ board: { on: false }, experimental: off }), on.settings as Held);
      expect((offAgain.settings as { experimental?: { coordinator?: unknown } }).experimental?.coordinator).toBeUndefined();
      expect(INBOX_EVENT_FRAMES as readonly string[]).toContain('coordinators');
      dispatchInboxFrame({ name: 'coordinators', data: '{}', id: null }, {} as InboxEventHandlers);
      expect(reads).toBe(1);
      // A change of the person's rules is asked for too, and reads them alone.
      const { rulesEvents } = await import('./coordinator/coordinatorEvents');
      let rules = 0;
      const stopRules = rulesEvents.subscribe(() => rules++);
      expect(INBOX_EVENT_FRAMES as readonly string[]).toContain('rules');
      dispatchInboxFrame({ name: 'rules', data: '{}', id: null }, {} as InboxEventHandlers);
      stopRules();
      expect([rules, reads]).toEqual([1, 1]);
    } finally {
      stop();
    }
  });
});
