/** An id the store writes in a refusal, for agents: a question or action item's key, or a record's own id. */
const ID = String.raw`(?:[qa]-[0-9a-f]{8}(?:-\d{1,3})?|[a-z]{2,6}_[0-9A-Z]{20,})`;
const NAMES_AN_ID = new RegExp(String.raw`\b${ID}`);
const NOT_FOUND = new RegExp(String.raw`^No ([a-z][a-z -]*?) \S*${ID}`);

/** What the person reads for a refusal whose own words name an id, by its code. `{it}`: the question or action item. */
const PLAIN: Record<string, string> = {
  question_superseded: '{it} no longer applies.',
  question_already_sent: '{it} was already answered.',
  question_revision_conflict: '{it} changed after you opened it.',
  action_closed: '{it} no longer applies.',
  action_already_sent: '{it} was already sent to the agent.',
  ask_damaged: 'This chat was damaged, so it was set aside. Your question was not saved. Ask again to start a new chat.',
  artifact_removed: 'That artifact was removed for good.',
  card_moved: 'That card was given to an agent on another computer. Nothing was changed.',
  name_taken: 'Another project has that name by now. Nothing changed.',
  already_combining: 'One of these threads is already being combined.',
  combine_not_found: 'That Combine is no longer there.',
  not_a_swarm: 'That thread is not a swarm.',
  swarm_off: 'The swarm in that thread is turned off.',
};

/**
 * A refusal as the person reads it: its own words, unless they name an id. Then its plain words (`asked`: the question
 * or action item's own, when the window has them), else `fallback`. By the code and the words alone, which every
 * version of a linked computer sends.
 */
export function refusalWords(code: string, words: string, fallback: string, asked?: string): string {
  if (!NAMES_AN_ID.test(words)) return words;
  const gone = NOT_FOUND.exec(words);
  const plain = gone ? '{it} is no longer there.' : code === 'action_closed' && words.includes(' is closed:') ? '{it} is already done.' : Object.hasOwn(PLAIN, code) ? PLAIN[code]! : fallback;
  const it = asked ? `“${asked}”` : `That ${gone ? gone[1] : code.startsWith('action_') ? 'action item' : 'question'}`;
  return plain.replace('{it}', () => it);
}
