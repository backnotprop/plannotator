import { expect, test } from 'bun:test';
import { phoneFaceFits } from './phoneFace';

// The face comes only with room for it beside every button the bar holds or may soon hold, at full width.
test("a phone's bar draws the title's face only when it is certain of the room", () => {
  // ‹ Inbox at its widest, the face, the title at its floor, ⋯ and Expand fit from 320 px; one more button does not.
  expect(phoneFaceFits({ width: 320, counted: 0, icons: 0 })).toBe(true);
  expect(phoneFaceFits({ width: 320, counted: 1, icons: 0 })).toBe(false);
  expect(phoneFaceFits({ width: 360, counted: 1, icons: 0 })).toBe(false);
  // A button with a count (Artifacts, Work and decisions, the questions switch, PRs) takes its widest.
  expect(phoneFaceFits({ width: 390, counted: 1, icons: 0 })).toBe(true);
  expect(phoneFaceFits({ width: 390, counted: 2, icons: 0 })).toBe(false);
  expect(phoneFaceFits({ width: 430, counted: 2, icons: 0 })).toBe(true);
  expect(phoneFaceFits({ width: 430, counted: 2, icons: 1 })).toBe(false);
});
