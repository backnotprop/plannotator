/**
 * Settings → Rows' control model (rowsControls.ts) against the stored look (core `INBOX_ROWS_OPTIONS`,
 * `inboxRowsRead`; listLook.ts): the proof that the page of approval "inbox-rows-settings-page" breaks no saved look.
 * What this catches: a stored look the controls cannot show, or that a click-by-click rebuild from the controls
 * writes back differently (a migration by accident); an option no control can turn on or off; a look saved before
 * Pull requests existed reading as hidden; Minimal, Balanced or Detailed writing anything but the lists they wrote
 * before this page; a control that reaches into another control's options.
 */
import { describe, expect, test } from 'bun:test';
import { INBOX_ROWS_DEFAULT, INBOX_ROWS_OPTIONS, inboxRowsList, inboxRowsRead } from '@plannotator/core/inbox-types';
import { LIST_LOOK_OFF, lookFromRows, rowsFromLook, type ListLook } from './listLook';
import { ROWS_CONTROLS, ROWS_MAIN_CONTROLS, ROWS_MORE_CONTROLS, ROWS_PRESETS, lookFromControlValues, lookWithChoice, rowsChangeWords, rowsControlValues, rowsPreset } from './rowsControls';

/**
 * Every distinct stored look, once each: the option names added one at a time, and a set core's own rules change is
 * left there with everything built on it (the count below proves none is missed). Trying all 2^24 subsets instead
 * finds the same looks and took two minutes of the lane. `agentDoing` (the last name) has no rival, so it alternates
 * from look to look instead of doubling them.
 */
const CROSSED = INBOX_ROWS_OPTIONS.filter((name) => name !== 'agentDoing');
function* everyStoredLook(from = 0, names: string[] = []): Generator<string[]> {
  if (from === CROSSED.length) {
    yield names;
    return;
  }
  yield* everyStoredLook(from + 1, names);
  const added = [...names, CROSSED[from]!];
  const kept = inboxRowsRead(added)!;
  if (kept.length === added.length && kept.every((name, i) => name === added[i])) yield* everyStoredLook(from + 1, added);
}

describe('Settings → Rows control model', () => {
  test('every stored look reads into the controls and writes back the identical list', () => {
    // 24 options crossed; the rival rules leave 2,322,432 distinct looks (Agent icons is three ways: 774,144 × 1.5, and
    // Computer names on projects, with no rival, doubles that). A new option or rule changes this on purpose.
    let looks = 0;
    let bad: { stored: string[]; back: string[] } | null = null;
    for (const look of everyStoredLook()) {
      looks++;
      const stored = looks % 2 ? look : [...look, 'agentDoing'];
      const back = rowsFromLook(lookFromControlValues(rowsControlValues(lookFromRows(stored))));
      if (back.length !== stored.length || back.some((name, i) => name !== stored[i])) {
        bad = { stored, back };
        break;
      }
    }
    expect(bad).toBeNull();
    expect(looks).toBe(2_322_432);
  }, 300_000);

  test('every option can be turned on and turned off by one choice, and every choice of every control can be picked', () => {
    const starts: ListLook[] = [LIST_LOOK_OFF, ...INBOX_ROWS_OPTIONS.map((name) => lookFromRows([name, 'marksThreads', 'marksProjects'])), lookFromRows(['marksProjects', 'markDot']), lookFromRows(['unreadDot'])];
    const clicks = starts.flatMap((start) => ROWS_CONTROLS.flatMap((control) => (control.kind === 'switch' ? [true, false] : control.choices.map((choice) => choice.id)).map((value) => ({ control, value, start, end: lookWithChoice(start, control, value) }))));
    for (const name of INBOX_ROWS_OPTIONS) {
      const owned = clicks.filter((click) => click.control.keys.includes(name));
      expect([name, owned.some((click) => !click.start[name] && click.end[name]), owned.some((click) => click.start[name] && !click.end[name])]).toEqual([name, true, true]);
    }
    for (const click of clicks) expect([click.control.id, click.control.get(click.end)]).toEqual([click.control.id, click.value]);
  });

  test('each option belongs to exactly one control: 9 first, 10 under More choices', () => {
    expect([ROWS_MAIN_CONTROLS.length, ROWS_MORE_CONTROLS.length]).toEqual([9, 10]);
    expect(ROWS_CONTROLS.flatMap((control) => control.keys).sort()).toEqual([...INBOX_ROWS_OPTIONS].sort());
  });

  test('a look saved before Pull requests existed shows them; hidePulls saves and reads back, with no rival', () => {
    const pulls = ROWS_CONTROLS.find((control) => control.id === 'pulls')!;
    for (const stored of [[], ['smallNames'], ['compact', 'smallNames', 'statusMark'], INBOX_ROWS_OPTIONS.filter((name) => name !== 'hidePulls')]) expect(pulls.get(lookFromRows(stored))).toBe(true);
    expect(inboxRowsList(['smallNames', 'hidePulls'])).toEqual(['smallNames', 'hidePulls']);
    expect(rowsFromLook(lookWithChoice(lookFromRows(['compact', 'smallNames']), pulls, false))).toEqual(['compact', 'smallNames', 'hidePulls']);
    expect(rowsFromLook(lookWithChoice(lookFromRows(['compact', 'smallNames', 'hidePulls']), pulls, true))).toEqual(['compact', 'smallNames']);
  });

  test('Computer names on projects is on for every look saved before it and for the defaults; off saves hideMachineNames and reads back', () => {
    const names = ROWS_MORE_CONTROLS.find((control) => control.id === 'computerNames')!;
    expect([names.kind, names.label]).toEqual(['switch', 'Computer names on projects']);
    for (const stored of [[], [...INBOX_ROWS_DEFAULT], ['compact', 'smallNames', 'hidePulls'], INBOX_ROWS_OPTIONS.filter((name) => name !== 'hideMachineNames')]) expect(names.get(lookFromRows(stored))).toBe(true);
    // Kept by the server's save and by a read (a reload, another window), not dropped as a name this build lacks.
    expect(inboxRowsList(['smallNames', 'hideMachineNames'])).toEqual(['smallNames', 'hideMachineNames']);
    expect(inboxRowsRead(['smallNames', 'hideMachineNames'])).toEqual(['smallNames', 'hideMachineNames']);
    const off = lookWithChoice(lookFromRows(['compact', 'smallNames']), names, false);
    expect([rowsFromLook(off), names.get(lookFromRows(rowsFromLook(off)))]).toEqual([['compact', 'smallNames', 'hideMachineNames'], false]);
    expect(rowsFromLook(lookWithChoice(off, names, true))).toEqual(['compact', 'smallNames']);
  });

  test('the presets write exactly these lists: three as before this page, Dense new, none with Pull requests hidden', () => {
    expect(Object.fromEntries(ROWS_PRESETS.map((preset) => [preset.id, rowsFromLook(preset.look)]))).toEqual({
      balanced: [...INBOX_ROWS_DEFAULT],
      dense: ['compact', 'smallNames', 'relativeTime', 'dividers', 'statusMark'],
      minimal: ['smallNames', 'hidePreview', 'titleFirst'],
      detailed: ['roomy', 'previewTwo', 'marksThreads', 'marksProjects', 'repoLogo'],
    });
    // Each is already settled, so a click saves it as written; and a look one option away matches none.
    for (const preset of ROWS_PRESETS) expect(inboxRowsList(rowsFromLook(preset.look))).toEqual(rowsFromLook(preset.look));
    expect(rowsPreset(lookFromRows(['smallNames', 'hidePulls']))).toBeNull();
  });

  test('the change line names each control that moved, with its new value', () => {
    const dense = ROWS_PRESETS.find((preset) => preset.id === 'dense')!.look;
    expect(rowsChangeWords(lookFromRows(['smallNames']), dense)).toEqual(['Spacing → Compact', 'Time → 10m ago', 'When a thread needs you → One mark', 'Lines between rows → on']);
    expect(rowsChangeWords(dense, dense)).toEqual([]);
  });
});
