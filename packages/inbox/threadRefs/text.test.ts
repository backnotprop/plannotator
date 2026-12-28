/**
 * Which words of an agent's message become a thread's chip or card (threadRefs/text.ts): a chip in a sentence, a card
 * on a line of its own. What regresses if this fails: a thread link an agent writes stays a raw URL (or a link to a
 * heading that is not there), the thread `url` send_message returns (which `plannotator inbox --help` tells agents to
 * paste) is not drawn as the thread, a link that is not a thread's turns into a chip, or code an agent quoted is
 * rewritten.
 */
import { expect, test } from 'bun:test';
import { checkInboxAnswer, parseInboxQuestionBlocks } from '@plannotator/core/inbox-questions';
import { emptyQuestionAnswer, indexQuestionBlocks } from '@plannotator/core/question-block';
import { parseMarkdownToBlocks } from '@plannotator/ui/utils/parser';
import { messageRefOfHref, markThreadRefs, threadRefOfHref, threadTargetOf } from './text';

const ORIGIN = 'http://127.0.0.1:4810';
const A = 'msg_01K7AAAAAAAAAAAAAAAAAAAAAA';
const B = 'msg_01K7BBBBBBBBBBBBBBBBBBBBBB';

/** The marked links of a text, read back. */
const refs = (text: string) => [...markThreadRefs(text, ORIGIN).matchAll(/\]\((#thread=[^)]+)\)/g)].map((m) => threadRefOfHref(m[1]!));

test('every form an agent writes a thread link in becomes a chip in a sentence', () => {
  const forms = [
    `What I need is in ${ORIGIN}/#thread=${A}, so read it first.`,
    `What I need is in <${ORIGIN}/#thread=${A}>.`,
    `What I need is in [the berth plan](${ORIGIN}/#thread=${A}).`,
    `What I need is in [the berth plan](#thread=${A}).`,
    `What I need is in http://localhost:4810/#thread=${A}.`,
  ];
  for (const text of forms) {
    const [ref] = refs(text);
    expect(ref).toMatchObject({ id: A, kind: 'chip', from: null });
  }
  // The sentence's own marks stay outside the link.
  expect(markThreadRefs(forms[0]!, ORIGIN)).toEndWith('&threadref=chip), so read it first.');
  // The agent’s label survives even if the list name changes.
  expect(refs(forms[2]!)[0]?.said).toBe('the berth plan');
});

test('a standalone address gets a card, while a named link stays inline', () => {
  const text = [
    'The tide numbers are settled there:',
    `${ORIGIN}/#thread=${A}`,
    '',
    `[Fern routes](#thread=${B})`,
    `- ${ORIGIN}/#thread=${A}`,
    `2. <${ORIGIN}/#thread=${B}>`,
    `> ${ORIGIN}/#thread=${A}`,
    `- Fern routes: ${ORIGIN}/#thread=${B}`,
  ].join('\n');
  expect(refs(text).map((r) => r?.kind)).toEqual(['card', 'chip', 'card', 'card', 'card', 'chip']);
});

test('the thread url send_message returns, pasted as it is, is the thread: a card alone, a chip in a sentence', () => {
  // inbox-mcp.ts `threadUrl`: the Inbox's base address, then `#thread=<id>`.
  const url = `${ORIGIN}/#thread=${A}`;
  expect(refs(`Done. The result is in that thread:\n\n${url}\n`)).toEqual([{ id: A, msg: null, kind: 'card', said: null, from: null }]);
  expect(refs(`Done; the result is in ${url}.`)).toEqual([{ id: A, msg: null, kind: 'chip', said: null, from: null }]);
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
  for (const text of untouched) expect(markThreadRefs(text, ORIGIN)).toBe(text);
});

test('an Inbox address names a thread only at its root with a thread and nothing else', () => {
  expect(threadTargetOf(`${ORIGIN}/#thread=${A}`, ORIGIN)).toEqual({ id: A, msg: null, from: null });
  expect(threadTargetOf(`${ORIGIN}/?x=1#thread=${A}`, ORIGIN)).toBeNull();
  expect(threadTargetOf(`${ORIGIN}/#thread=${A}&mention`, ORIGIN)).toBeNull();
  expect(threadTargetOf(`javascript:alert(1)#thread=${A}`, ORIGIN)).toBeNull();
});

const URL_A = `${ORIGIN}/#thread=${A}`;

test('a fenced block is code at any indent, as the renderer reads it: its thread url stays as written', () => {
  const fenced = [
    // In a list item.
    ['- The command:', '  ```', `  open ${URL_A}`, '  ```'].join('\n'),
    // Indented deeper than a list item's.
    ['1. Step one', '      ```', `      ${URL_A}`, '      ```'].join('\n'),
    // With a language tag.
    ['```sh', `curl ${URL_A}`, '```'].join('\n'),
    // Never closed: code to the end, as it draws.
    ['Before.', '```', `${URL_A}`, '', `and ${URL_A} again`].join('\n'),
  ];
  for (const text of fenced) expect(markThreadRefs(text, ORIGIN)).toBe(text);
  // After a fence closes, words are words again.
  const [ref] = refs(['  ```', '  code', '  ```', `See ${URL_A} now.`].join('\n'));
  expect(ref).toMatchObject({ id: A, kind: 'chip' });
});

/** A question whose prompt, context, a choice, its `Prototype:` and the `Shows:` line all hold a thread url. */
const QUESTION = [
  'Before the question, a card:',
  '',
  URL_A,
  '',
  ':::question',
  `Merge the berth plan from ${URL_A} into harbor?`,
  `Shows: [the plan](${URL_A})`,
  '',
  `The numbers are in ${URL_A}.`,
  '',
  `- [ ] Yes, as in ${URL_A}`,
  `  Prototype: ${URL_A}`,
  '- [ ] Not yet',
  '',
  'Recommended: Not yet',
  ':::',
  '',
  ':::action',
  `Read ${URL_A} and say so`,
  ':::',
].join('\n');

test('a question or an action block is left exactly as the agent wrote it, so its prompt and choices post back as asked', () => {
  const marked = markThreadRefs(QUESTION, ORIGIN);
  const lines = marked.split('\n');
  const start = lines.indexOf(':::question');
  expect(lines.slice(start).join('\n')).toBe(QUESTION.split('\n').slice(start).join('\n'));
  // The card before it is still drawn.
  expect(threadRefOfHref(/\]\((#thread=[^)]+)\)/.exec(lines[2]!)![1]!)).toMatchObject({ id: A, kind: 'card' });
});

test('answering a question that holds a thread link is accepted: the card the window draws posts the prompt and choice the store holds', () => {
  const [record] = parseInboxQuestionBlocks(QUESTION);
  // What the window draws the card from: the blocks of the marked words (useBodyText → BlockRenderer → QuestionBlock).
  const [indexed] = indexQuestionBlocks(parseMarkdownToBlocks(markThreadRefs(QUESTION, ORIGIN), { frontmatter: false }));
  const answer = { ...emptyQuestionAnswer(indexed!), selected: [indexed!.question.choices[0]!.label] };
  expect(checkInboxAnswer(record!, answer, 'answer')).toMatchObject({ ok: true });
});

test('a table row and a link definition are left as written (a table copies its own text)', () => {
  const untouched = [
    ['| Thread | Why |', '| --- | --- |', `| ${URL_A} | the plan |`].join('\n'),
    [`See [the plan][p].`, '', `[p]: ${URL_A}`].join('\n'),
  ];
  for (const text of untouched) expect(markThreadRefs(text, ORIGIN)).toBe(text);
});

test('a link the marker cannot read whole is left as a plain link, never broken', () => {
  const untouched = [
    `Read [the plan](${URL_A} "the berth plan") first.`,
    `Read [the plan [v2]](${URL_A}) first.`,
    `Read [the plan](<${URL_A}> "v2") first.`,
  ];
  for (const text of untouched) expect(markThreadRefs(text, ORIGIN)).toBe(text);
});

test('a bold url is the thread, inside the bold', () => {
  const marked = markThreadRefs(`Start with **${URL_A}** today.`, ORIGIN);
  expect(marked).toMatch(/^Start with \*\*\[thread\]\(#thread=[^)]+\)\*\* today\.$/);
});

test("a link at an address this Inbox advertises (its tailnet's, its public one) is this Inbox's", () => {
  const tailnet = 'https://studio.tailnet-0000.ts.net';
  const text = `In ${tailnet}/#thread=${A} and https://inbox.example.test/#thread=${B}.`;
  const marked = markThreadRefs(text, ORIGIN, [tailnet, null, 'https://inbox.example.test/']);
  const found = [...marked.matchAll(/\]\((#thread=[^)]+)\)/g)].map((m) => threadRefOfHref(m[1]!));
  expect(found).toMatchObject([{ id: A, from: null }, { id: B, from: null }]);
  // Without them, each is another Inbox's.
  expect(refs(text)).toMatchObject([{ id: A, from: `${tailnet}/#thread=${A}` }, { id: B, from: `https://inbox.example.test/#thread=${B}` }]);
});

test('whole ids and hashes survive punctuation and emphasis, outside code and other links', () => {
  expect(refs(`Read (${A}), **${B}** and #thread=${A}&msg=${B}.`)).toMatchObject([
    { id: A, kind: 'id' }, { id: B, kind: 'id' }, { id: A, kind: 'hash', msg: B },
  ]);
  for (const text of [
    `path/${A} and pre_${A} or ${A}X`, `https://example.org/${A}`, `[${A}](https://example.org)`,
    `![${A}](photo.jpg)`, '`' + A + '`', ['```', A, '```'].join('\n'), `[link](${A})`,
    `msg_01K7AAAAAAAAAAAAAAAAAAAAAI`, `see ?msg=${A}`,
  ]) expect(markThreadRefs(text, ORIGIN)).toBe(text);
});

test('message-only links keep their label and punctuation and leave code and other origins alone', () => {
  const text = `See [the plan](#msg=${A}) or #msg=${B}. \`#msg=${B}\` https://elsewhere.example/#msg=${A}`;
  const marked = markThreadRefs(text, ORIGIN);
  expect([...marked.matchAll(/\]\((#msg=[^)]+)\)/g)].map(m => messageRefOfHref(m[1]!))).toEqual([
    { id: A, said: 'the plan' }, { id: B, said: null },
  ]);
  expect(marked).toEndWith(`. \`#msg=${B}\` https://elsewhere.example/#msg=${A}`);
  expect(markThreadRefs('[bad](#msg=missing)', ORIGIN)).toBe('bad');
  expect(markThreadRefs('[bad](#msg=msg_invalid)', ORIGIN)).toBe('bad');
});

test('one long line of backticks costs its length, not its square (it once took 4 s at 100,000)', () => {
  const ms = (text: string) => Math.min(...[0, 1, 2].map(() => { const at = performance.now(); markThreadRefs(text, 'http://127.0.0.1:1'); return performance.now() - at; }));
  for (const unit of ['`', '```']) {
    const small = ms(`msg_01ARZ3NDEKTSV4RRFFQ69G5FAV ${unit.repeat(10_000 / unit.length)}`);
    const large = ms(`msg_01ARZ3NDEKTSV4RRFFQ69G5FAV ${unit.repeat(100_000 / unit.length)}`);
    expect({ unit, slow: large > 50 && large > 30 * Math.max(small, 0.5) }).toEqual({ unit, slow: false });
  }
});
