import type { InboxRunStep } from '@plannotator/core/inbox-run-steps';

// The history owns the original words. In the live line, accept only known
// actions and simple file names. Never echo a command, query, output or title.
function file(value: string): string | null {
  const base = value.split(/[\\/]/).pop() ?? '';
  return /^[\p{L}\p{N}_.-]{1,32}$/u.test(base) && !/^\.+$/.test(base) ? base : null;
}

const coordinatorVerbs: Record<string, string> = {
  inbox: 'Checking its inbox', list: 'Checking the workers', show: 'Looking at a thread', person: 'Reading what you said',
  agent: 'Checking a worker', agents: 'Checking the agents', machines: 'Checking the computers', usage: 'Checking the computers',
  projects: 'Checking the projects', instructions: 'Reading its instructions', coordinators: 'Checking the other coordinators',
  start: 'Starting a worker', send: 'Starting a worker', tell: 'Telling a worker', restart: 'Restarting a worker',
  stop: 'Stopping a worker', wait: 'Waiting on a worker', answer: 'Answering a worker', adopt: 'Taking on a thread',
  release: 'Handing back a thread', done: 'Marking a thread done', close: 'Closing a thread', quiet: 'Quieting a thread',
  unquiet: 'Unquieting a thread', correct: 'Correcting a thread', status: 'Noting where work stands', follow: 'Following a thread',
  unfollow: 'Unfollowing a thread', ask: 'Updating an ask', asks: 'Checking the asks', steps: 'Updating the checklist',
  'pass-up': 'Passing a question to you', 'take-back': 'Taking back a question', plan: 'Working on a plan',
  pass: 'Looking over its threads', point: 'Pointing you to a thread', open: 'Opening something for you',
  review: 'Updating your Review list', summary: 'Writing a summary', write: 'Writing to a coordinator',
  remind: 'Setting a reminder', reminders: 'Checking reminders', forget: 'Dropping a reminder',
  create: 'Making a coordinator', set: 'Changing a coordinator', switch: 'Switching agents', clear: 'Clearing its context',
  wake: 'Waking a coordinator', end: 'Ending a coordinator',
};
const inboxTools: Record<string, string> = { send_message: 'Sending a message', reply_to: 'Sending a message', read_thread: 'Reading a thread' };

/** `plannotator inbox coordinator <verb>` and `plannotator inbox call <tool>`, wherever they sit in the line (after a pipe, by path). */
function inboxCommand(cmd: string): string | null {
  const m = /(?:^|[\s/|;&('"])plannotator inbox (coordinator|call)\s+(?:--of\s+(?:"[^"]*"|'[^']*'|\S+)\s+)?([a-z_-]+)/.exec(cmd);
  if (!m) return null;
  return (m[1] === 'call' ? inboxTools[m[2]!] : coordinatorVerbs[m[2]!]) ?? 'Using the Inbox';
}

function command(raw: string): string {
  const inbox = inboxCommand(raw);
  if (inbox) return inbox;
  const cmd = raw.replace(/^\s*cd\s+(?:"[^"]+"|'[^']+'|\S+?)\s*(?:&&|;)\s*/, '')
    .replace(/^(?:[\w]+=[^\s]+\s+)+/, '').split(/[;&|]/, 1)[0]!.trim();
  if (/^(?:rg|grep|ag|find|fd|git grep)\b/.test(cmd)) {
    if (/(?:^|[ /])(?:tests?|__tests__|spec|e2e)(?:[ /]|$)|\.(?:test|spec)\./i.test(cmd)) return 'Searching the tests';
    const target = file(cmd.split(/\s+/).at(-1)!);
    return target && /\.\w+$/.test(target) ? `Searching ${target}` : 'Searching the code';
  }
  if (/^(?:cat|head|tail|less|sed -n)\s/.test(cmd)) {
    const target = file(cmd.split(/\s+/).at(-1)!);
    return target && /\.\w+$/.test(target) ? `Reading ${target}` : 'Reading files';
  }
  if (/^(?:(?:bun|npm|pnpm|yarn|cargo|go|make) (?:run )?test\b|(?:bunx |npx )?(?:vitest|jest|pytest|playwright test)\b|python3? -m pytest\b)/.test(cmd)) return 'Running the tests';
  if (/^(?:bun|npm|pnpm|yarn|cargo|go|make) (?:run )?build\b/.test(cmd)) return 'Building the project';
  if (/^(?:bun|npm|pnpm|yarn) (?:install|ci)\b/.test(cmd)) return 'Installing packages';
  if (/^git (?:diff|status|show)\b/.test(cmd)) return 'Checking changes';
  if (/^git log\b/.test(cmd)) return 'Reading commit history';
  if (/^gh pr checks\b/.test(cmd)) return 'Checking the PR';
  if (/^ls\b/.test(cmd)) return 'Listing files';
  if (/^git (?:add|commit)\b/.test(cmd)) return 'Saving the changes';
  if (/^git push\b/.test(cmd)) return 'Pushing the changes';
  if (/^git (?:fetch|pull|merge|rebase|worktree|checkout|switch|clone)\b/.test(cmd)) return 'Getting the code ready';
  if (/^gh pr\b/.test(cmd)) return 'Working on a pull request';
  if (/^gh\b/.test(cmd)) return 'Looking on GitHub';
  if (/^(?:curl|wget)\b/.test(cmd)) return 'Fetching from the web';
  if (/^(?:python3?|node|bash|sh|zsh|ruby|perl|deno|bun)\b/.test(cmd)) return 'Running a script';
  return 'Running a command';
}

const actions = new Map([
  ['Thinking', 'Thinking'], ['Writing', 'Writing a reply'], ['Compacting its context', 'Summarizing context'],
  ['Started a subagent', 'Starting an agent'], ['Updated its checklist', 'Updating the checklist'],
  ['Used send_message', 'Sending a message'], ['Used read_thread', 'Reading the thread'],
  ['Used steps', 'Updating the checklist'], ['Used read', 'Reading files'], ['Used edit', 'Editing files'],
  ['Used SendMessage', 'Messaging an agent'], ['Used ToolSearch', 'Finding a tool'], ['Used Skill', 'Reading a guide'],
]);

export function runAction<T extends Pick<InboxRunStep, 'label' | 'failed'>>(step: T): string {
  const { label } = step;
  if (step.failed) return label.startsWith('Ran ') ? 'Command failed' : 'Step failed';
  if (label.startsWith('Ran ')) return command(label.slice(4));
  if (/^Used (?:bash|shell|exec|commandExecution)$/i.test(label)) return 'Running a command';
  if (label.startsWith('Searched the web')) return 'Searching the web';
  if (label.startsWith('Searched for ')) return 'Searching files';
  if (label.startsWith('Listed ')) return 'Listing files';
  const match = /^(Read|Edited|Wrote) (.+)$/.exec(label);
  if (match) {
    const verb = match[1] === 'Read' ? 'Reading' : match[1] === 'Edited' ? 'Editing' : 'Writing';
    return `${verb} ${file(match[2]!) ?? 'files'}`;
  }
  return actions.get(label) ?? (label.startsWith('Used ') ? 'Using a tool' : 'Working');
}

/** In a coordinator's chat: the agent's own description of the step, else the kind of work it is. Never the command. */
export const chatAction = (step: Pick<InboxRunStep, 'label' | 'failed' | 'description'>): string => step.description || runAction(step);
