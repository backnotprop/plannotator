/**
 * The rules editor's Save (agentRules.ts `rulesWithLanded`). What regresses: a Save with the editor open a while
 * overwriting a rule an agent added meanwhile ("Don't ask again"), or bringing back a line the person took out.
 */
import { expect, test } from 'bun:test';
import { rulesWithLanded } from './agentRules';

const AGENT = "Deploy harbor's staging copy yourself once its tests are green.";

test("a line an agent added while the editor was open is kept after the person's text", () => {
  expect(rulesWithLanded('Keep replies to Bob Tully short.\nBe brief.', 'Keep replies to Bob Tully short.', `Keep replies to Bob Tully short.\n${AGENT}`)).toBe(
    `Keep replies to Bob Tully short.\nBe brief.\n${AGENT}`,
  );
  // Removing every rule keeps only what landed meanwhile.
  expect(rulesWithLanded(null, 'Keep replies to Bob Tully short.', `Keep replies to Bob Tully short.\n${AGENT}`)).toBe(AGENT);
});

test('a line the person took out stays out, and nothing landed leaves the text as typed', () => {
  expect(rulesWithLanded('Be brief.', 'Keep replies to Bob Tully short.\nBe brief.', 'Keep replies to Bob Tully short.\nBe brief.')).toBe('Be brief.');
  expect(rulesWithLanded(null, 'Be brief.', 'Be brief.')).toBeNull();
});
