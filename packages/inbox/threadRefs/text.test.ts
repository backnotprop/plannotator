/**
 * Which words of an agent's message become a thread's chip or card (threadRefs/text.ts), behind the `?threadref=` look
 * switch. What regresses if this fails: a thread link an agent writes stays a raw URL (or a link to a heading that is
 * not there), a link that is not a thread's turns into a chip, or code an agent quoted is rewritten.
 */
import { expect, test } from 'bun:test';
import { markThreadRefs, threadRefOfHref, threadTargetOf } from './text';

const ORIGIN = 'http://127.0.0.1:4810';
const A = 'msg_01K7AAAAAAAAAAAAAAAAAAAAAA';
const B = 'msg_01K7BBBBBBBBBBBBBBBBBBBBBB';

/** The marked links of a text, read back. */
const refs = (text: string, look: 'chip' | 'card' = 'card') => [...markThreadRefs(text, look, ORIGIN).matchAll(/\]\((#thread=[^)]+)\)/g)].map((m) => threadRefOfHref(m[1]!));

test('every form an agent writes a thread link in becomes a chip in a sentence', () => {
  const forms = [
    `What I need is in ${ORIGIN}/#thread=${A}, so read it first.`,
    `What I need is in <${ORIGIN}/#thread=${A}>.`,
    `What I need is in [the berth plan](${ORIGIN}/#thread=${A}).`,
    `What I need is in [the berth plan](#thread=${A}).`,
    `What I need is in #thread=${A} today.`,
    `What I need is in http://localhost:4810/#thread=${A}.`,
  ];
  for (const text of forms) {
    const [ref] = refs(text);
    expect(ref).toMatchObject({ id: A, kind: 'chip', from: null });
  }
  // The sentence's own marks stay outside the link.
  expect(markThreadRefs(forms[0]!, 'chip', ORIGIN)).toEndWith('&threadref=chip), so read it first.');
  // The agent's words are kept, to show while the thread is looked up or when it is not found.
  expect(refs(forms[2]!)[0]?.said).toBe('the berth plan');
});

test('a link alone on its line is a card under the card look, a chip under the chip look', () => {
  const text = `The tide numbers are settled there:\n${ORIGIN}/#thread=${A}\n\n[Fern routes](#thread=${B})`;
  expect(refs(text, 'card').map((r) => r?.kind)).toEqual(['card', 'card']);
  expect(refs(text, 'chip').map((r) => r?.kind)).toEqual(['chip', 'chip']);
});

test('a message link keeps the message it points at', () => {
  const [ref] = refs(`See ${ORIGIN}/#thread=${A}&msg=${B} for the numbers.`);
  expect(ref).toMatchObject({ id: A, msg: B });
});

test('another address is kept, so a thread the window cannot find is drawn as written', () => {
  const [ref] = refs(`Laptop has it: https://laptop.example.test/#thread=${A}`);
  expect(ref).toMatchObject({ id: A, from: `https://laptop.example.test/#thread=${A}` });
});

test('links that are not thread links, code and pictures are left exactly as written', () => {
  const untouched = [
    'Read [the docs](https://example.com/docs#thread) and https://example.com/a.',
    `A file in a thread: [mock](#thread=${A}&file=att_01K7AAAAAAAAAAAAAAAAAAAAAA).`,
    `A thread link off the root: ${ORIGIN}/other/#thread=${A}`,
    `Not a thread id: #thread=12345`,
    `In code: \`${ORIGIN}/#thread=${A}\` stays.`,
    `![shot](${ORIGIN}/#thread=${A})`,
    `<a href="${ORIGIN}/#thread=${A}">raw html</a>`,
    `word#thread=${A}`,
    ['```', `${ORIGIN}/#thread=${A}`, '```'].join('\n'),
  ];
  for (const text of untouched) expect(markThreadRefs(text, 'card', ORIGIN)).toBe(text);
});

test('the today look, or no switch, changes nothing', () => {
  const text = `What I need is in ${ORIGIN}/#thread=${A}.`;
  expect(markThreadRefs(text, 'today', ORIGIN)).toBe(text);
});

test('an Inbox address names a thread only at its root with a thread and nothing else', () => {
  expect(threadTargetOf(`${ORIGIN}/#thread=${A}`, ORIGIN)).toEqual({ id: A, msg: null, from: null });
  expect(threadTargetOf(`${ORIGIN}/?x=1#thread=${A}`, ORIGIN)).toBeNull();
  expect(threadTargetOf(`${ORIGIN}/#thread=${A}&mention`, ORIGIN)).toBeNull();
  expect(threadTargetOf(`javascript:alert(1)#thread=${A}`, ORIGIN)).toBeNull();
});
