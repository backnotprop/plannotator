import { expect, test } from 'bun:test';
import { joinVoice } from './voiceJoin';

test('a pause preserves deliberate repetition, even across identical sentences', () => {
  expect(joinVoice('Again.', 'Again.', false)).toBe('Again. Again.');
  expect(joinVoice('出発。', '出発。', false)).toBe('出発。出発。');
  expect(joinVoice('', 'Only speech.', true)).toBe('Only speech.');
});

test('fast speech can start and end the repeated audio in the middle of a word', () => {
  expect(joinVoice('Send the preliminary results to the distribu-', 'linary results to the distribution list now.', true))
    .toBe('Send the preliminary results to the distribution list now.');
  expect(joinVoice('Please finish the re', 'the recording today.', true)).toBe('Please finish the recording today.');
});

test('a sentence end guessed at a forced cut gives way to the continuation', () => {
  expect(joinVoice('I said wait, wait until the next train.', 'WAIT until the next train arrives.', true))
    .toBe('I said wait, wait until the next train arrives.');
  expect(joinVoice('Look left.', 'Left, then right.', true)).toBe('Look left, then right.');
});

test('keeps a word only one clip heard and tolerates a different rendering near the cut', () => {
  expect(joinVoice('Yesterday I saw the three little birds by the sea.', 'I saw the three little blue birds by the sea before sunset.', true))
    .toBe('Yesterday I saw the three little blue birds by the sea before sunset.');
  expect(joinVoice('I saw the three little blue birds by the sea.', 'I saw the three little birds by the sea before sunset.', true))
    .toBe('I saw the three little blue birds by the sea before sunset.');
  expect(joinVoice('Tomorrow we meet at four by the old red bridge.', 'We meet at 4 by the old red bridge before sunrise.', true))
    .toBe('Tomorrow we meet at four by the old red bridge before sunrise.');
});

test('keeps the written language and spacing through an overlap', () => {
  expect(joinVoice('¿Dónde está el café de la plaza?', 'El cafe\u0301 de la plaza mayor?', true))
    .toBe('¿Dónde está el café de la plaza mayor?');
  expect(joinVoice('明日は東京駅で会いましょう。', '東京駅で会いましょう。その後は京都へ。', true))
    .toBe('明日は東京駅で会いましょう。その後は京都へ。');
});

test('a few common words away from the cut cannot swallow unrelated speech', () => {
  expect(joinVoice('I saw the moon rise.', 'The moon sets much later.', true)).toBe('I saw the moon rise. The moon sets much later.');
  const before = 'Keep the first hundred lines intact.\n'.repeat(100);
  expect(joinVoice(before + 'We crossed the river at dawn.', 'The river at dawn in April.', true))
    .toBe(before + 'We crossed the river at dawn in April.');
});
