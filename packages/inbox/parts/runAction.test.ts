import { expect, test } from 'bun:test';
import { chatAction, runAction } from './runAction';

const action = (label: string) => runAction({ n: 1, at: 0, label });
test('describes the operation after a directory change or environment prefix', () => {
  expect(action('Ran cd /private/tmp/tip; grep -n "last" tests/e2e')).toBe('Searching the tests');
  expect(action('Ran cd "/work/my app" && bun run build:review')).toBe('Building the project');
  expect(action('Ran CI=1 bun test packages/inbox')).toBe('Running the tests');
  expect(action('Ran cat packages/inbox/inbox.css')).toBe('Reading inbox.css');
  expect(action('Edited Tip.tsx')).toBe('Editing Tip.tsx');
});
test('unknown tools, shell, titles and output stay out of the headline', () => {
  expect(action('Used Bash')).toBe('Running a command');
  expect(action('Used x_unfamiliar')).toBe('Using a tool');
  for (const label of ['Ran echo private', 'Read foo && echo private', 'custom private', 'Searched for “private”']) {
    expect(runAction({ label, n: 1, at: 1, detail: 'private' })).not.toContain('private');
  }
});

test('in a coordinator’s chat a step reads as the agent describes it; without a description, as the kind of work, never the command', () => {
  expect(chatAction({ label: 'Ran bun x odd --flag', description: 'Check the odd case' })).toBe('Check the odd case');
  expect(chatAction({ label: 'Ran odd-binary --token=abc' })).toBe('Running a command');
  expect(chatAction({ label: 'Ran git commit -m private' })).toBe('Saving the changes');
});

test('a coordinator’s Inbox commands read as what they do, never their words', () => {
  expect(chatAction({ label: 'Ran plannotator inbox coordinator list --state stuck' })).toBe('Checking the workers');
  expect(chatAction({ label: 'Ran plannotator inbox coordinator start --agent codex --name "Ledger" --body "secret"' })).toBe('Starting a worker');
  expect(chatAction({ label: `Ran printf 'secret' | plannotator inbox coordinator ask mac --from msg_01F` })).toBe('Updating an ask');
  expect(chatAction({ label: 'Ran ~/.local/bin/plannotator inbox coordinator --of "Release desk" wake' })).toBe('Waking a coordinator');
  expect(chatAction({ label: `Ran plannotator inbox call read_thread '{"thread_id":"msg_01F"}'` })).toBe('Reading a thread');
  expect(chatAction({ label: 'Ran plannotator inbox coordinator frobnicate' })).toBe('Using the Inbox');
  expect(chatAction({ label: `Ran /bin/zsh -lc 'plannotator inbox coordinator tell msg_01DOCS "Rerun"'` })).toBe('Telling a worker');
  expect(chatAction({ label: 'Ran plannotator inbox coordinator tell msg_01Q "x"', description: 'Ask the reviewer' })).toBe('Ask the reviewer');
});
