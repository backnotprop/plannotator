/**
 * The sidebar's layout model (approval "inbox-sidebar-customize"): what a saved layout reads as, what hides, what
 * moves, and the presets. The window's menu and panel are proved in packages/inbox/sidebarCustomize.test.tsx.
 */
import { describe, expect, test } from 'bun:test';
import {
  INBOX_SIDEBAR_DEFAULT,
  INBOX_SIDEBAR_ITEMS,
  INBOX_SIDEBAR_PRESETS,
  inboxSidebarCanStep,
  inboxSidebarCapability,
  inboxSidebarCheck,
  inboxSidebarForStore,
  inboxSidebarHideable,
  inboxSidebarMove,
  inboxSidebarPreset,
  inboxSidebarRead,
  inboxSidebarReadStored,
  inboxSidebarSetShown,
  inboxSidebarShown,
  inboxSidebarStep,
  inboxSidebarToStack,
  type InboxSidebarItem,
  type InboxSidebarLayout,
} from './inbox-sidebar';

const D = INBOX_SIDEBAR_DEFAULT;
const layout = (top: InboxSidebarItem[], bottom: InboxSidebarItem[], hidden: InboxSidebarItem[] = []): InboxSidebarLayout => ({ top, bottom, hidden });

test('the default: Search to Reviews at the top with Drafts under Inbox, Connect agent to Settings at the bottom, nothing hidden', () => {
  expect(D).toEqual(layout(['search', 'new-message', 'inbox', 'drafts', 'grid','board', 'scheduled', 'super', 'artifacts', 'reviews'], ['copy-prompt', 'usage', 'settings']));
  // Every stack item is in it once; the logo and the Settings row's buttons are not stack items.
  const stackItems = INBOX_SIDEBAR_ITEMS.filter((spec) => spec.place === 'stack').map((spec) => spec.id);
  expect([...D.top, ...D.bottom].sort()).toEqual([...stackItems].sort());
});

describe('reading a saved layout', () => {
  const cases: [string, unknown, InboxSidebarLayout | null][] = [
    ['nothing saved', undefined, null],
    ['not an object', 'search,inbox', null],
    ['a list', ['search'], null],
    ['an empty object: the default', {}, D],
    ['the default as saved', { top: [...D.top], bottom: [...D.bottom], hidden: [] }, D],
    [
      'a newer build\'s item and a typo are dropped; the rest keeps its order',
      { top: ['inbox', 'plans', 'later-item', 'search', 'new-message', 'board', 'scheduled', 'shape', 'reviews', 'artifacts', 'drafts'], bottom: ['settings', 'copy-prompt', 'usage', 'bogus'], hidden: ['later-item', 'usage'] },
      layout(['inbox', 'grid','search', 'new-message', 'board', 'scheduled', 'super', 'reviews', 'artifacts', 'drafts'], ['settings', 'copy-prompt', 'usage'], ['usage']),
    ],
    [
      'a layout saved while the sidebar had a Shape row (gone) reads without it, the rest as saved',
      { top: ['inbox', 'shape', 'search', 'new-message', 'plans', 'board', 'scheduled', 'artifacts', 'reviews', 'drafts'], bottom: [...D.bottom], hidden: ['shape', 'usage'] },
      layout(['inbox', 'grid', 'search', 'new-message', 'board', 'scheduled', 'super', 'artifacts', 'reviews', 'drafts'], [...D.bottom], ['usage']),
    ],
    [
      'an item named twice counts once, where it first appears',
      { top: ['search', 'new-message', 'inbox', 'plans', 'board', 'scheduled', 'shape', 'reviews', 'artifacts', 'drafts', 'usage'], bottom: ['copy-prompt', 'usage', 'settings'], hidden: [] },
      layout(['search', 'new-message', 'inbox', 'grid','board', 'scheduled', 'super', 'reviews', 'artifacts', 'drafts', 'usage'], ['copy-prompt', 'settings']),
    ],
    [
      'Inbox and Settings never read as hidden',
      { top: [...D.top], bottom: [...D.bottom], hidden: ['inbox', 'settings', 'logo'] },
      layout([...D.top], [...D.bottom], ['logo']),
    ],
    [
      'hidden reads in registry order, and names the logo and the Settings row\'s buttons',
      { top: [...D.top], bottom: [...D.bottom], hidden: ['theme', 'logo', 'help', 'board'] },
      layout([...D.top], [...D.bottom], ['logo', 'board', 'help', 'theme']),
    ],
    [
      'the logo and the Settings row\'s buttons in a stack are dropped (they do not move)',
      { top: ['logo', ...D.top], bottom: [...D.bottom, 'theme'], hidden: [] },
      D,
    ],
    [
      'an item the layout does not name (one an older build never saved) takes its default place, after its default neighbour',
      { top: ['reviews', 'inbox', 'search', 'new-message', 'board', 'drafts'], bottom: ['settings', 'copy-prompt', 'usage'], hidden: [] },
      layout(['reviews', 'inbox', 'grid','search', 'new-message', 'board', 'scheduled', 'super', 'artifacts', 'drafts'], ['settings', 'copy-prompt', 'usage']),
    ],
    [
      'a missing item whose default neighbours all moved to the other stack goes before the next one that stayed, else last',
      // Search's default neighbour after it (New message) is at the bottom: it goes before Inbox. Drafts sits under Inbox, its default place, so the others follow it.
      { top: ['inbox', 'drafts'], bottom: ['new-message', 'board', 'reviews', 'copy-prompt', 'usage', 'settings'], hidden: [] },
      layout(['search', 'inbox', 'drafts', 'grid','scheduled', 'super', 'artifacts'], ['new-message', 'board', 'reviews', 'copy-prompt', 'usage', 'settings']),
    ],
    [
      'non-strings in a list are skipped',
      { top: [1, null, ...D.top], bottom: [...D.bottom, { id: 'x' }], hidden: [true, 'usage'] },
      layout([...D.top], [...D.bottom], ['usage']),
    ],
  ];
  for (const [name, input, want] of cases) test(name, () => expect(inboxSidebarRead(input)).toEqual(want));
});

describe('Drafts moved under Inbox in the default (2026-12-01): saved layouts keep their order', () => {
  // The default top stack until then, with Drafts last. Every Inbox that hid Connect agent by itself saved this.
  const before: InboxSidebarItem[] = ['search', 'new-message', 'inbox', 'grid','board', 'scheduled', 'artifacts', 'reviews', 'drafts'];
  // Read back, a layout that does not name Super threads gets them right after Routines (an item added since).
  const withSuper = (top: readonly string[]) => top.flatMap((id) => (id === 'scheduled' ? ['scheduled', 'super'] : [id]));
  test('a layout saved in the old default order reads back in that order, Drafts last, and reads as Custom', () => {
    const read = inboxSidebarRead({ top: [...before], bottom: [...D.bottom], hidden: ['copy-prompt'] })!;
    expect(read).toEqual(layout(withSuper(before) as InboxSidebarItem[], [...D.bottom], ['copy-prompt']));
    expect(inboxSidebarRead({ top: [...before], bottom: [...D.bottom], hidden: [] })!.top).toEqual(withSuper(before));
    expect(inboxSidebarPreset(inboxSidebarRead({ top: [...before], bottom: [...D.bottom], hidden: [] })!)).toBeNull();
  });
  test('saved while Grid was off (left out of the store): it comes back under Inbox, Drafts stays last', () => {
    const saved = { top: before.filter((id) => id !== 'grid'), bottom: [...D.bottom], hidden: ['copy-prompt'] };
    expect(inboxSidebarRead(saved)!.top).toEqual(withSuper(before));
  });
  test('the new default saved while Grid was off reads back as the new default, Drafts under Inbox', () => {
    const saved = { top: D.top.filter((id) => id !== 'grid'), bottom: [...D.bottom], hidden: [] };
    expect(inboxSidebarRead(saved)).toEqual(D);
  });
  test('Drafts moved by the person elsewhere: a missing item still takes its default place after the item before it', () => {
    const saved = { top: ['search', 'new-message', 'inbox', 'board', 'drafts', 'scheduled', 'artifacts', 'reviews'], bottom: [...D.bottom], hidden: [] };
    expect(inboxSidebarRead(saved)!.top).toEqual(['search', 'new-message', 'inbox', 'grid','board', 'drafts', 'scheduled', 'super', 'artifacts', 'reviews']);
  });
  test('a layout from an older build that does not name Drafts: Drafts takes its default place, under Inbox', () => {
    const top = before.filter((id) => id !== 'drafts');
    expect(inboxSidebarRead({ top, bottom: [...D.bottom], hidden: [] })!.top).toEqual([...D.top]);
    // Inbox moved below Board: Drafts still follows Inbox.
    expect(inboxSidebarRead({ top: ['search', 'new-message', 'board', 'inbox', 'grid','scheduled', 'artifacts', 'reviews'], bottom: [...D.bottom], hidden: [] })!.top).toEqual(
      ['search', 'new-message', 'board', 'inbox', 'drafts', 'grid','scheduled', 'super', 'artifacts', 'reviews'],
    );
  });
  test('a layout naming only some items fills in the rest in the new default order', () => {
    expect(inboxSidebarRead({ top: ['inbox'], bottom: ['settings'], hidden: [] })).toEqual(
      layout(['search', 'new-message', 'inbox', 'drafts', 'grid','board', 'scheduled', 'super', 'artifacts', 'reviews'], ['copy-prompt', 'usage', 'settings']),
    );
  });
  test('no saved layout, and Reset (the Default preset): the new default', () => {
    expect(inboxSidebarRead({})).toEqual(D);
    expect(INBOX_SIDEBAR_PRESETS.default.layout).toEqual(D);
    expect(inboxSidebarPreset(D)).toBe('default');
  });
  describe('config.json read by the server: an unmarked layout in the old default order was never arranged', () => {
    const stored = (top: string[], extra: Record<string, unknown> = {}) => ({ top, bottom: [...D.bottom], hidden: ['copy-prompt'], ...extra });
    const moved = (top: string[]) => inboxSidebarReadStored(stored(top))!.top;
    test('the old default order (what the Connect agent switch-off stored) reads with Drafts under Inbox, and as Default', () => {
      expect(moved(before)).toEqual([...D.top]);
      expect(inboxSidebarPreset(inboxSidebarReadStored({ top: [...before], bottom: [...D.bottom], hidden: [] })!)).toBe('default');
    });
    test('counting only the items it names: Grid off (not written), Reviews absent, or the old `plans` row named, still moves', () => {
      expect(moved(before.filter((id) => id !== 'grid'))).toEqual([...D.top]);
      expect(moved(['search', 'new-message', 'inbox', 'grid', 'plans', 'board', 'scheduled', 'artifacts', 'reviews', 'drafts'])).toEqual([...D.top]);
      expect(moved(before.filter((id) => id !== 'reviews'))).toEqual([...D.top]);
    });
    test('any other order is read exactly as saved', () => {
      const swapped = ['search', 'new-message', 'inbox', 'grid','scheduled', 'board', 'artifacts', 'reviews', 'drafts'];
      expect(moved(swapped)).toEqual(withSuper(swapped));
      expect(moved([...D.top])).toEqual([...D.top]);
      // Drafts last on purpose, Search moved below Inbox.
      const arranged = ['new-message', 'inbox', 'search', 'grid','board', 'scheduled', 'artifacts', 'reviews', 'drafts'];
      expect(moved(arranged)).toEqual(withSuper(arranged));
      // Drafts in the bottom stack: the top is the old default without it, and nothing moves.
      expect(inboxSidebarReadStored({ top: before.filter((id) => id !== 'drafts'), bottom: ['drafts', ...D.bottom], hidden: [] })!.bottom[0]).toBe('drafts');
    });
    test('a marked layout (stored by this build) is read as saved: Drafts put back last stays last', () => {
      expect(inboxSidebarReadStored(stored(before, { v: 2 }))!.top).toEqual(withSuper(before));
      const back = inboxSidebarMove(inboxSidebarReadStored(stored(before))!, 'drafts', 'top', 99);
      expect(back.top).toEqual(withSuper(before));
      expect(inboxSidebarReadStored(JSON.parse(JSON.stringify(inboxSidebarForStore(back))))!.top).toEqual(withSuper(before));
    });
    test('once: the moved layout stored again is marked and reads the same; hidden and bottom are kept', () => {
      const once = inboxSidebarReadStored(stored(before))!;
      const again = inboxSidebarReadStored(JSON.parse(JSON.stringify(inboxSidebarForStore(once))))!;
      expect(again).toEqual(once);
      expect(once.hidden).toEqual(['copy-prompt']);
      expect(once.bottom).toEqual([...D.bottom]);
    });
    test('the windows\' read never moves anything (they read what the server already read)', () => {
      expect(inboxSidebarRead(stored(before))!.top).toEqual(withSuper(before));
    });
    test('an older build reading a marked layout: it reads top, bottom and hidden, and the mark is only an extra key', () => {
      const file = JSON.parse(JSON.stringify(inboxSidebarForStore(inboxSidebarSetShown(D, 'usage', false))));
      expect(Object.keys(file).sort()).toEqual(['bottom', 'hidden', 'top', 'v']);
      expect(inboxSidebarRead(file)).toEqual(inboxSidebarSetShown(D, 'usage', false));
    });
  });
  test('the order of hidden in a saved layout means nothing: an older or newer build reads the same items hidden', () => {
    const a = inboxSidebarRead({ top: [...D.top], bottom: [...D.bottom], hidden: ['board', 'drafts', 'usage'] })!;
    const b = inboxSidebarRead({ top: [...D.top], bottom: [...D.bottom], hidden: ['usage', 'drafts', 'board'] })!;
    expect(a).toEqual(b);
    expect(new Set(a.hidden)).toEqual(new Set(['board', 'drafts', 'usage']));
  });
});

describe('Help took the place of Feedback and Keyboard shortcuts (2026-11-30)', () => {
  // A layout saved before Help: Feedback a row of the bottom stack (it may have moved to the top), Keyboard shortcuts a Settings-row button.
  const before = (hidden: string[], top: string[] = [...D.top], bottom = ['copy-prompt', 'feedback', 'usage', 'settings']) => ({ top, bottom, hidden });
  test('both hidden before: Help reads as hidden', () => {
    expect(inboxSidebarRead(before(['feedback', 'shortcuts']))).toEqual(layout([...D.top], [...D.bottom], ['help']));
  });
  test('only one of them hidden, or neither: Help shows', () => {
    expect(inboxSidebarRead(before(['feedback']))!.hidden).toEqual([]);
    expect(inboxSidebarRead(before(['shortcuts', 'theme']))!.hidden).toEqual(['theme']);
    expect(inboxSidebarRead(before([]))).toEqual(D);
  });
  test('Feedback moved to the top stack is dropped; the rest keeps its order', () => {
    expect(inboxSidebarRead(before(['feedback', 'shortcuts'], ['feedback', ...D.top], ['settings', 'copy-prompt', 'usage']))).toEqual(
      layout([...D.top], ['settings', 'copy-prompt', 'usage'], ['help']),
    );
  });
  test('the old Minimal reads as the new Minimal', () => {
    const oldMinimal = before(['new-message', 'copy-prompt', 'feedback', 'usage', 'shortcuts']);
    expect(inboxSidebarPreset(inboxSidebarRead(oldMinimal)!)).toBe('minimal');
  });
  test('Help hidden is stored with Feedback and Keyboard shortcuts hidden too, for an older Inbox; it reads back the same', () => {
    const hidden = inboxSidebarSetShown(D, 'help', false);
    const stored = inboxSidebarForStore(hidden);
    expect(stored.hidden).toEqual(['help', 'feedback', 'shortcuts']);
    expect(inboxSidebarRead(JSON.parse(JSON.stringify(stored)))).toEqual(hidden);
    // Shown: neither old name is stored, so an older Inbox shows both.
    expect(inboxSidebarForStore(D).hidden).toEqual([]);
  });
  test('an older Inbox reading what this one stored: it drops `help`, which it does not know, and hides what the person hid', () => {
    // An older build's reader keeps only the names it knows: Help is not one of them.
    const olderKnows = new Set(['logo', ...D.top, ...D.bottom, 'feedback', 'shortcuts', 'theme', 'starred', 'tags', 'agents', 'projects']);
    const stored = inboxSidebarForStore(inboxSidebarSetShown(D, 'help', false));
    expect(stored.hidden.filter((name) => olderKnows.has(name))).toEqual(['feedback', 'shortcuts']);
  });
  test('the strict write check takes the old names from a page an older build drew, and reads them as above', () => {
    expect(inboxSidebarCheck(before(['feedback', 'shortcuts']))).toEqual(layout([...D.top], [...D.bottom], ['help']));
    expect(inboxSidebarCheck({ top: [...D.top], bottom: [...D.bottom], hidden: ['feedbackx'] })).toBeNull();
    // The old Spaces row (`plans`), from a page drawn before it went: taken, and read without it.
    expect(inboxSidebarCheck({ top: ['plans', ...D.top], bottom: [...D.bottom], hidden: ['plans', 'usage'] })).toEqual(layout([...D.top], [...D.bottom], ['usage']));
  });
});

describe('checking a layout sent to be saved', () => {
  const cases: [string, unknown, boolean][] = [
    ['the default', { top: [...D.top], bottom: [...D.bottom], hidden: [] }, true],
    ['every item at the top', { top: [...D.top, ...D.bottom], bottom: [], hidden: [] }, true],
    ['an unknown name', { top: [...D.top, 'later-item'], bottom: [...D.bottom], hidden: [] }, false],
    ['an unknown key', { top: [...D.top], bottom: [...D.bottom], hidden: [], extra: 1 }, false],
    ['a missing list', { top: [...D.top], bottom: [...D.bottom] }, false],
    ['a non-string', { top: [...D.top, 3], bottom: [...D.bottom], hidden: [] }, false],
    ['too long a list', { top: Array(65).fill('inbox'), bottom: [], hidden: [] }, false],
    ['not an object', null, false],
  ];
  for (const [name, input, ok] of cases) test(name, () => expect(inboxSidebarCheck(input) !== null).toBe(ok));
  test('what it keeps is read leniently: a locked item sent as hidden is shown', () => {
    expect(inboxSidebarCheck({ top: [...D.top], bottom: [...D.bottom], hidden: ['inbox', 'usage'] })).toEqual(layout([...D.top], [...D.bottom], ['usage']));
  });
});

describe('Agents: a section between the stacks that hides and never moves', () => {
  test('it is not a stack item, and the default shows it', () => {
    expect([...D.top, ...D.bottom]).not.toContain('agents');
    expect(D.hidden).toEqual([]);
  });
  test('a layout saved before Agents was an item reads as shown', () => {
    const old = { top: [...D.top], bottom: [...D.bottom], hidden: ['usage'] };
    expect(inboxSidebarRead(old)!.hidden).toEqual(['usage']);
  });
  test('it hides and shows, is saved in hidden, and passes the strict write check', () => {
    const hidden = inboxSidebarSetShown(D, 'agents', false);
    expect(hidden).toEqual(layout([...D.top], [...D.bottom], ['agents']));
    expect(inboxSidebarCheck(hidden)).toEqual(hidden);
    expect(inboxSidebarRead(JSON.parse(JSON.stringify(hidden)))).toEqual(hidden);
    expect(inboxSidebarSetShown(hidden, 'agents', true)).toEqual(D);
  });
  test('named in a stack it is dropped; a move changes nothing', () => {
    expect(inboxSidebarRead({ top: ['agents', ...D.top], bottom: [...D.bottom], hidden: [] })).toEqual(D);
    expect(inboxSidebarMove(D, 'agents', 'top', 0)).toEqual(D);
    expect(inboxSidebarToStack(D, 'agents', 'bottom')).toEqual(D);
  });
  test('no preset hides it', () => {
    for (const preset of ['default', 'all-top', 'minimal'] as const) expect(INBOX_SIDEBAR_PRESETS[preset].layout.hidden).not.toContain('agents');
  });
});

describe('Starred and Projects: sections between the stacks that hide and never move', () => {
  for (const id of ['starred', 'projects'] as const) {
    test(`${id}: shown by default and by a layout saved before it was an item; hides, saves, never moves; no preset hides it`, () => {
      expect([...D.top, ...D.bottom]).not.toContain(id);
      expect(inboxSidebarRead({ top: [...D.top], bottom: [...D.bottom], hidden: ['usage'] })!.hidden).not.toContain(id);
      const hidden = inboxSidebarSetShown(D, id, false);
      expect(hidden).toEqual(layout([...D.top], [...D.bottom], [id]));
      expect(inboxSidebarCheck(hidden)).toEqual(hidden);
      expect(inboxSidebarSetShown(hidden, id, true)).toEqual(D);
      expect(inboxSidebarRead({ top: [id, ...D.top], bottom: [...D.bottom], hidden: [] })).toEqual(D);
      expect(inboxSidebarMove(D, id, 'top', 0)).toEqual(D);
      for (const preset of ['default', 'all-top', 'minimal'] as const) expect(INBOX_SIDEBAR_PRESETS[preset].layout.hidden).not.toContain(id);
    });
  }
});

describe('showing and hiding', () => {
  const cases: [string, InboxSidebarItem, boolean, InboxSidebarItem[]][] = [
    ['Usage hides', 'usage', false, ['usage']],
    ['the logo hides', 'logo', false, ['logo']],
    ['Connect agent hides', 'copy-prompt', false, ['copy-prompt']],
    ['Help hides', 'help', false, ['help']],
    ['Settings never hides', 'settings', false, []],
    ['Inbox never hides', 'inbox', false, []],
  ];
  for (const [name, item, shown, hidden] of cases) test(name, () => expect(inboxSidebarSetShown(D, item, shown).hidden).toEqual(hidden));
  test('showing again takes it out of hidden; the order of the rest stays', () => {
    const hidden = inboxSidebarSetShown(inboxSidebarSetShown(inboxSidebarSetShown(D, 'theme', false), 'logo', false), 'board', false);
    expect(hidden.hidden).toEqual(['logo', 'board', 'theme']);
    expect(inboxSidebarSetShown(hidden, 'board', true).hidden).toEqual(['logo', 'theme']);
  });
  test('hiding never moves an item', () => {
    const hidden = inboxSidebarSetShown(D, 'board', false);
    expect(hidden.top).toEqual(D.top);
    expect(hidden.bottom).toEqual(D.bottom);
  });
});

describe('Reviews is Code review\'s row: the capability is the one truth (the owner, 2026-11-30)', () => {
  test('it is the only capability row, and Code review\'s', () => {
    expect(INBOX_SIDEBAR_ITEMS.filter((spec) => inboxSidebarCapability(spec.id) !== null).map((spec) => spec.id)).toEqual(['reviews']);
    expect(inboxSidebarCapability('reviews')).toBe('code_review');
  });
  test('hiding it leaves the layout as it is (the window turns Code review off instead), and it still offers a switch', () => {
    expect(inboxSidebarSetShown(D, 'reviews', false)).toBe(D);
    expect(inboxSidebarHideable('reviews')).toBe(true);
  });
  test('a layout saved with it hidden (before this rule) shows it, in its place, and keeps the rest hidden', () => {
    const saved = { top: ['reviews', ...D.top.filter((id) => id !== 'reviews')], bottom: [...D.bottom], hidden: ['usage', 'reviews', 'board'] };
    const read = inboxSidebarRead(saved)!;
    expect(read.hidden).toEqual(['board', 'usage']);
    expect(inboxSidebarShown(read, 'reviews')).toBe(true);
    expect(read.top[0]).toBe('reviews');
  });
  test('a page that sends it hidden is saved without it: no saved layout ever hides it', () => {
    expect(inboxSidebarCheck({ top: [...D.top], bottom: [...D.bottom], hidden: ['reviews'] })).toEqual(D);
    expect(inboxSidebarForStore(inboxSidebarCheck({ top: [...D.top], bottom: [...D.bottom], hidden: ['reviews', 'usage'] })!).hidden).toEqual(['usage']);
  });
  test('no preset hides it', () => {
    for (const { layout: preset } of Object.values(INBOX_SIDEBAR_PRESETS)) expect(preset.hidden).not.toContain('reviews');
  });
});

describe('moving', () => {
  const noBoard = (item: InboxSidebarItem) => item !== 'grid' && item !== 'board' && item !== 'scheduled' && item !== 'super';
  const cases: [string, () => InboxSidebarLayout, InboxSidebarItem[], InboxSidebarItem[]][] = [
    ['Move up', () => inboxSidebarStep(D, 'reviews', -1), ['search', 'new-message', 'inbox', 'drafts', 'grid','board', 'scheduled', 'super', 'reviews', 'artifacts'], [...D.bottom]],
    ['Move down', () => inboxSidebarStep(D, 'search', 1), ['new-message', 'search', 'inbox', 'drafts', 'grid','board', 'scheduled', 'super', 'artifacts', 'reviews'], [...D.bottom]],
    ['Move up at the top of a stack does nothing', () => inboxSidebarStep(D, 'search', -1), [...D.top], [...D.bottom]],
    ['Move down at the end of a stack does nothing (Move to bottom crosses)', () => inboxSidebarStep(D, 'settings', 1), [...D.top], [...D.bottom]],
    [
      'Move up skips an item this Inbox does not draw (Board off), which keeps its place',
      () => inboxSidebarStep(D, 'artifacts', -1, noBoard),
      ['search', 'new-message', 'inbox', 'artifacts', 'drafts', 'grid','board', 'scheduled', 'super', 'reviews'],
      [...D.bottom],
    ],
    ['Move to bottom: the start of the bottom stack', () => inboxSidebarToStack(D, 'board', 'bottom'), ['search', 'new-message', 'inbox', 'drafts', 'grid','scheduled', 'super', 'artifacts', 'reviews'], ['board', ...D.bottom]],
    ['Move to top: the end of the top stack', () => inboxSidebarToStack(D, 'settings', 'top'), [...D.top, 'settings'], ['copy-prompt', 'usage']],
    ['Move to top of an item already there does nothing', () => inboxSidebarToStack(D, 'inbox', 'top'), [...D.top], [...D.bottom]],
    ['a drag into the other stack at a place', () => inboxSidebarMove(D, 'search', 'bottom', 2), ['new-message', 'inbox', 'drafts', 'grid','board', 'scheduled', 'super', 'artifacts', 'reviews'], ['copy-prompt', 'usage', 'search', 'settings']],
    ['a drag past the end lands last', () => inboxSidebarMove(D, 'inbox', 'bottom', 99), ['search', 'new-message', 'drafts', 'grid','board', 'scheduled', 'super', 'artifacts', 'reviews'], [...D.bottom, 'inbox']],
    ['the logo never moves', () => inboxSidebarMove(D, 'logo', 'bottom', 0), [...D.top], [...D.bottom]],
    ['the Settings row\'s buttons never move', () => inboxSidebarToStack(D, 'theme', 'top'), [...D.top], [...D.bottom]],
  ];
  for (const [name, run, top, bottom] of cases) {
    test(name, () => {
      const next = run();
      expect(next.top).toEqual(top);
      expect(next.bottom).toEqual(bottom);
    });
  }
  test('an item turned off by a capability keeps its place through other moves, and is there when it comes back', () => {
    const noGrid = (item: InboxSidebarItem) => item !== 'grid';
    // Grid is off: Drafts moves down past Board (the row drawn below it), and Grid stays where it was.
    const next = inboxSidebarStep(D, 'drafts', 1, noGrid);
    expect(next.top).toEqual(['search', 'new-message', 'inbox', 'grid','board', 'drafts', 'scheduled', 'super', 'artifacts', 'reviews']);
    expect(inboxSidebarRead(next)).toEqual(next);
  });
  test('Move up / Move down say when they have nowhere to go', () => {
    expect(inboxSidebarCanStep(D, 'search', -1)).toBe(false);
    expect(inboxSidebarCanStep(D, 'search', 1)).toBe(true);
    expect(inboxSidebarCanStep(D, 'settings', 1)).toBe(false);
  });
});

describe('presets', () => {
  test('each preset reads as itself; a change reads as Custom (null)', () => {
    for (const preset of ['default', 'all-top', 'minimal'] as const) expect(inboxSidebarPreset(INBOX_SIDEBAR_PRESETS[preset].layout)).toBe(preset);
    expect(inboxSidebarPreset(inboxSidebarSetShown(D, 'help', false))).toBeNull();
  });
  test('All at top: every stack item at the top in the default order, the bottom empty', () => {
    expect(INBOX_SIDEBAR_PRESETS['all-top'].layout).toEqual(layout([...D.top, ...D.bottom], []));
  });
  test('Minimal keeps Inbox and Settings and every capability row, and hides the rest of the extras', () => {
    const minimal = INBOX_SIDEBAR_PRESETS.minimal.layout;
    expect(minimal.hidden).toEqual(['new-message', 'copy-prompt', 'usage', 'help']);
    expect(inboxSidebarRead(minimal)).toEqual(minimal);
  });
});
