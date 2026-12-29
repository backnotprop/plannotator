import { describe, expect, test } from 'bun:test';
import { BACK_LABEL_FLOOR, headFitsFor, PHONE_HEAD_FITS, phoneHeadFits, subjectHasRoom, SUBJECT_FLOOR } from './headFit';

describe("a phone's thread header", () => {
  test('"Inbox" fits only whole: one pixel short of its words is "I…" on an iPhone', () => {
    expect(phoneHeadFits({ overflow: 0, label: { shown: 42, whole: 42 } })).toBe(true);
    expect(phoneHeadFits({ overflow: 0, label: { shown: 33, whole: 42 } })).toBe(false);
    expect(phoneHeadFits({ overflow: 0, label: { shown: 18, whole: 42 } })).toBe(false);
  });

  test("a long project name may end in … once it shows its floor, and not before", () => {
    expect(phoneHeadFits({ overflow: 0, label: { shown: BACK_LABEL_FLOOR, whole: 228 } })).toBe(true);
    expect(phoneHeadFits({ overflow: 0, label: { shown: 120, whole: 228 } })).toBe(true);
    expect(phoneHeadFits({ overflow: 0, label: { shown: BACK_LABEL_FLOOR - 4, whole: 228 } })).toBe(false);
  });

  test('a control past the edge never fits, whatever the label shows', () => {
    expect(phoneHeadFits({ overflow: 6, label: { shown: 42, whole: 42 } })).toBe(false);
    expect(phoneHeadFits({ overflow: 6, label: null })).toBe(false);
    // The chevron alone fits once nothing is past the edge.
    expect(phoneHeadFits({ overflow: 0, label: null })).toBe(true);
  });

  test("the way back's label goes last", () => {
    const first = (step: string) => PHONE_HEAD_FITS.findIndex((fit) => fit.includes(step as never));
    // The thread pane's button leaves the bar before "Inbox" does: at 320 px "‹ Inbox" stays whole.
    expect(first('pane')).toBeGreaterThan(-1);
    expect(first('pane')).toBeLessThan(first('back'));
    // The questions switch leaves after the experimental pane's button and before "Inbox": a bar with both (six
    // 44 px controls) keeps "‹ Inbox" whole and the subject its floor at 320 px.
    expect(first('questions')).toBeGreaterThan(first('pane'));
    expect(first('questions')).toBeLessThan(first('back'));
    // The way back keeps its label in every way but the last.
    expect(PHONE_HEAD_FITS.filter((fit) => fit.includes('back'))).toHaveLength(1);
    expect(PHONE_HEAD_FITS.at(-1)).toContain('back');
  });

  test('a bar with no Work and decisions button (its switch off) tries the ways it tried before the button came, so its data-fit is the same', () => {
    expect(headFitsFor(false)).toEqual([[], ['tight'], ['tight', 'back']]);
    expect(headFitsFor(true)).toEqual([[], ['tight'], ['tight', 'pane'], ['tight', 'pane', 'back']]);
  });

  test('a bar with the questions switch gives it to the ⋯ sheet before "Inbox"; with both buttons every step is tried', () => {
    expect(headFitsFor(false, true)).toEqual([[], ['tight'], ['tight', 'questions'], ['tight', 'questions', 'back']]);
    expect(headFitsFor(true, true, true)).toEqual(PHONE_HEAD_FITS);
    expect(PHONE_HEAD_FITS.at(-2)).toEqual(['context', 'tight', 'pane', 'questions']);
    // Each way is tried once: no way repeats the one before it, whichever buttons the bar has.
    for (const fits of [headFitsFor(false), headFitsFor(true), headFitsFor(false, true), headFitsFor(true, true), headFitsFor(false, false, true)]) {
      expect(new Set(fits.map((fit) => fit.join(' '))).size).toBe(fits.length);
    }
  });

  // Catches: a figure that arrives taking room from the way back or a button instead of leaving the bar itself.
  test('the context meter gives way before anything else in the bar', () => {
    const with_ = headFitsFor(true, true, true);
    expect(with_[1]).toEqual(['context']);
    expect(with_.slice(1).map((fit) => fit.slice(1))).toEqual(headFitsFor(true, true).map((fit) => [...fit]));
  });

  // The approval "inbox-thread-header": the subject is in the bar at every width with room, so a way that leaves it
  // a sliver does not fit, and the header gives way further (the subject used to vanish on a phone).
  test('a way that leaves the subject less than its floor does not fit; the bar with no subject is judged without it', () => {
    expect(phoneHeadFits({ overflow: 0, label: { shown: 42, whole: 42 }, subject: SUBJECT_FLOOR - 10 })).toBe(false);
    expect(phoneHeadFits({ overflow: 0, label: { shown: 42, whole: 42 }, subject: SUBJECT_FLOOR })).toBe(true);
    expect(phoneHeadFits({ overflow: 0, label: null, subject: 140 })).toBe(true);
    expect(phoneHeadFits({ overflow: 0, label: { shown: 42, whole: 42 }, subject: null })).toBe(true);
  });

  test('the subject is drawn only with room to read it', () => {
    expect(subjectHasRoom(8)).toBe(false);
    expect(subjectHasRoom(54)).toBe(false);
    expect(subjectHasRoom(SUBJECT_FLOOR)).toBe(true);
    expect(subjectHasRoom(200)).toBe(true);
  });
});
