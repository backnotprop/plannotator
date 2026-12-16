import { expect, test } from 'bun:test';
import { SUBJECT_FLOOR } from '../headFit';
import { ICON, phoneFaceFits } from './phoneFace';

// Read from the bar fitted with the face, before the paint: it stays only with the way back whole and the title at
// its floor, plus the room of each button that may still come.
test("a phone's bar keeps the title's face only with the way back whole and the title's floor besides what may come", () => {
  expect(phoneFaceFits({ fit: 'tight count questions', title: SUBJECT_FLOOR, ahead: 0 })).toBe(true);
  expect(phoneFaceFits({ fit: 'tight count questions back', title: 200, ahead: 0 })).toBe(false);
  expect(phoneFaceFits({ fit: '', title: SUBJECT_FLOOR - 4, ahead: 0 })).toBe(false);
  expect(phoneFaceFits({ fit: '', title: SUBJECT_FLOOR + ICON, ahead: ICON })).toBe(true);
  expect(phoneFaceFits({ fit: '', title: SUBJECT_FLOOR + ICON - 4, ahead: ICON })).toBe(false);
});
