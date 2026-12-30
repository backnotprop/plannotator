/**
 * Option lines (approval "inbox-question-tradeoffs"): `Pros:`, `Cons:` and
 * `Prototype:` indented under a `- [ ]` choice, and a question's own
 * `Prototype:` line, read only when a host asks (`optionLines`, the Inbox).
 * Plan review, annotate and every older reader keep each line as text, so the
 * key, labels and answers never change.
 */
import { describe, expect, test } from 'bun:test';
import { parseQuestionBlock } from './question-block';
import { parseInboxQuestionBlocks, prototypeTargets } from './inbox-questions';

const BODY = [
  'Which checkout ships?',
  '- [ ] A · Classic — today\'s layout',
  '    Pros: known; no retraining',
  '    Cons: Pay sits below the fold',
  '    Prototype: http://localhost:4000/checkout?v=a',
  '- [ ] B · Total first — the amount and Pay at the top',
  '    **Pros:** the amount due is seen first',
  '    Trade-off: accounting checks a new layout; a long invoice runs to two pages',
  '    Try: [Total first](proto/b.html)',
  '    Pros: a second Pros line is description',
  '- [ ] C · Statement',
  'Why: B tested better with the pilot.',
  'Recommended: B · Total first',
].join('\n');

describe('option lines', () => {
  test('read into the choice, items split on ";", first of each wins; the label, key and recommendation are the default parse\'s', () => {
    const plain = parseQuestionBlock('question', BODY)!;
    const read = parseQuestionBlock('question', BODY, { optionLines: true })!;
    expect(read.key).toBe(plain.key);
    expect(read.choices.map((c) => c.label)).toEqual(plain.choices.map((c) => c.label));
    expect(read.choices.map((c) => c.recommended)).toEqual([false, true, false]);
    const [a, b, c] = read.choices;
    expect(a).toMatchObject({ description: "today's layout", pros: ['known', 'no retraining'], cons: ['Pay sits below the fold'], prototype: { target: 'http://localhost:4000/checkout?v=a' } });
    expect(b).toMatchObject({
      description: 'the amount and Pay at the top Pros: a second Pros line is description',
      pros: ['the amount due is seen first'],
      cons: ['accounting checks a new layout', 'a long invoice runs to two pages'],
      prototype: { target: 'proto/b.html', label: 'Total first' },
    });
    expect(c!.pros).toBeUndefined();
    expect(c!.prototype).toBeUndefined();
    expect(read.why).toBe('B tested better with the pilot.');
  });

  test('off (plan review, annotate): every line stays in the description, word for word', () => {
    const plain = parseQuestionBlock('question', BODY)!;
    expect(plain.choices[0]!.description).toBe("today's layout Pros: known; no retraining Cons: Pay sits below the fold Prototype: http://localhost:4000/checkout?v=a");
    expect(plain.choices.some((c) => c.pros || c.cons || c.prototype)).toBe(false);
    expect(plain.prototype).toBeUndefined();
  });

  test("a question's own Prototype: line is its shared page, never context; off, it stays context", () => {
    const body = ['Which invoice?', '- [ ] A · Classic', '- [ ] B · Total first', 'Prototype: proto/invoice.html', 'Recommended: B · Total first'].join('\n');
    const read = parseQuestionBlock('question', body, { optionLines: true })!;
    expect(read.prototype).toEqual({ target: 'proto/invoice.html' });
    expect(read.context).toBe('');
    expect(parseQuestionBlock('question', body)!.context).toBe('Prototype: proto/invoice.html');
  });

  test('prose is never a prototype: a value with spaces, an empty list, a line inside a code fence', () => {
    const body = ['Which?', '- [ ] A', '    Try: run it twice before you pick', '    Pros:', '- [ ] B', '    ```', '    Prototype: proto/b.html', '    ```'].join('\n');
    const read = parseQuestionBlock('question', body, { optionLines: true })!;
    expect(read.choices[0]!.prototype).toBeUndefined();
    expect(read.choices[0]!.pros).toBeUndefined();
    expect(read.choices[0]!.description).toBe('Try: run it twice before you pick Pros:');
    expect(read.choices[1]!.prototype).toBeUndefined();
  });

  test('the Inbox keeps them on the record, and lists each prototype with the question and option that name it', () => {
    const markdown = `:::question\n${BODY}\n:::\n\n:::question\nWhich invoice?\n- [ ] Lean\n- [ ] Full\nPrototype: <proto/invoice.html>\n:::`;
    const [first, second] = parseInboxQuestionBlocks(markdown);
    expect(first!.parsed.choices[0]).toMatchObject({ pros: ['known', 'no retraining'], prototype: { target: 'http://localhost:4000/checkout?v=a' } });
    expect(second!.parsed.prototype).toEqual({ target: 'proto/invoice.html' });
    expect(prototypeTargets(markdown)).toEqual([
      { target: 'http://localhost:4000/checkout?v=a', prompt: 'Which checkout ships?', label: 'A · Classic', kind: 'app' },
      { target: 'proto/b.html', prompt: 'Which checkout ships?', label: 'B · Total first', kind: 'file' },
      { target: 'proto/invoice.html', prompt: 'Which invoice?', label: null, kind: 'file' },
    ]);
  });
});

describe("For: the question this one stands for (a coordinator's, the Inbox)", () => {
  const ID = "msg_01M9XGYDVC9ZJ7GA77SBKQNV4Z/q-9a1cbb02";
  const read = (body: string) => parseQuestionBlock("question", body, { optionLines: true })!;

  test("the question's id and each choice's label are read, and neither shows as words on the card", () => {
    const q = read(`Which way?\n\nFor: \`${ID}\`\n\n- [ ] Always up\n  For: Half up\n  Pros: simple\n- [ ] Even`);
    expect(q).toMatchObject({ prompt: "Which way?", standsFor: ID, choices: [{ label: "Always up", standsFor: "Half up", pros: ["simple"] }, { label: "Even" }] });
    expect(q.choices[1]!.standsFor).toBeUndefined();
    expect(JSON.stringify({ ...q, standsFor: undefined, choices: q.choices.map((c) => ({ ...c, standsFor: undefined })) })).not.toContain("For:");
  });

  test("a For: line above the prompt keeps the key the Inbox stores, so the card's answer finds its question", () => {
    // The Inbox stores the key `findQuestionBlocks` reads (no option lines: the For: line is the prompt there);
    // the window's card reads option lines. Both must name the same question, or every pick, skip and Send of it
    // is refused ("No question q-… on message …", the owner's coordinator chat, 2026-12-17).
    const body = `For: ${ID}\nMerge the question cards like this?\n- [ ] Yes, like this\n- [ ] Not yet`;
    const card = read(body);
    expect(card.prompt).toBe("Merge the question cards like this?");
    expect(card.key).toBe(parseQuestionBlock("question", body)!.key);
    expect(parseInboxQuestionBlocks(`:::question\n${body}\n:::`)[0]).toMatchObject({ key: card.key, prompt: card.prompt });
    // Below the prompt the line never was the prompt: the key is the prompt's, as before.
    const below = `Merge the question cards like this?\nFor: ${ID}\n- [ ] Yes, like this\n- [ ] Not yet`;
    expect(read(below).key).toBe(parseQuestionBlock("question", below)!.key);
  });

  test("a mistyped id is still read, so the host can refuse it", () => {
    expect(read("Which way?\n\nFor: msg_01M9/q-zz\n\n- [ ] Up\n- [ ] Even").standsFor).toBe("msg_01M9/q-zz");
  });

  test("ordinary words stay words: For: in prose, in a code fence, under a choice of a question with no such line, or on another surface", () => {
    const q = read("Which way?\n\nFor: everyone on the team\n\n- [ ] Up\n  For: people in a hurry\n- [ ] Even");
    expect(q.standsFor).toBeUndefined();
    expect(q.choices[0]).toMatchObject({ label: "Up" });
    expect(JSON.stringify(q)).toContain("people in a hurry");
    expect(read(`Which way?\n\n\`\`\`\nFor: ${ID}\n\`\`\`\n\n- [ ] Up\n- [ ] Even`).standsFor).toBeUndefined();
    expect(parseQuestionBlock("question", `Which way?\n\nFor: ${ID}\n\n- [ ] Up\n- [ ] Even`)!.standsFor).toBeUndefined();
  });
});
