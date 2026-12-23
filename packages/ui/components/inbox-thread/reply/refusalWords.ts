/** An id the store writes in a refusal, for agents: a question or action item's key, or a record's own id. */
const ID = String.raw`(?:[qa]-[0-9a-f]{8}(?:-\d{1,3})?|[a-z]{2,6}_[0-9A-Z]{20,})`;
const NAMES_AN_ID = new RegExp(String.raw`\b${ID}`);
const NOT_FOUND = new RegExp(String.raw`^No ([a-z][a-z -]*?) \S*${ID}`);

const CLOSED: Record<string, string> = {
  question_superseded: 'no longer applies',
  question_already_sent: 'was already answered',
  question_revision_conflict: 'changed after you opened it',
  action_closed: 'no longer applies',
  action_already_sent: 'was already marked',
};

/**
 * A refusal as the person reads it: its own words, unless they name an id. Then what it is about in plain words (`asked`:
 * the question or action item's, when the window has them), else `fallback`. By the code and the words alone, which every
 * version of a linked computer sends.
 */
export function refusalWords(code: string, words: string, fallback: string, asked?: string): string {
  if (!NAMES_AN_ID.test(words)) return words;
  const gone = NOT_FOUND.exec(words);
  const closed = gone ? 'is no longer there' : code === 'action_closed' && words.includes(' is closed:') ? 'is already done' : Object.hasOwn(CLOSED, code) ? CLOSED[code] : null;
  if (!closed) return fallback;
  const what = asked ? `“${asked}”` : `That ${gone ? gone[1] : code.startsWith('action_') ? 'action item' : 'question'}`;
  return `${what} ${closed}.`;
}
