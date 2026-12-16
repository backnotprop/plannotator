/**
 * The event log of an Inbox for tests/e2e/inbox-simple-intro.spec.ts (run with bun, before the Inbox starts):
 *   bun tests/e2e/inbox-simple-intro-seed.ts <data dir> <projects dir> new|deep|huge
 * "new": ten threads over a few hours, a plan, a permission, a stopped question. "deep": 130 threads over six days in
 * three projects, long titles, pull requests on many, about four in ten never looked at, some the person wrote in.
 * "huge": the same, 3,000 threads (the dialog's cost with a big list).
 * Prints the ids the spec reads as JSON.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { InboxStore } from '../../packages/shared/inbox/store';
import { inboxPermissionQuestion } from '../../packages/core/inbox-permission';
import { parseInboxThreadPullRef, type InboxThreadPullRef } from '../../packages/core/inbox-types';

const [dataDir, src, mode] = process.argv.slice(2) as [string, string, string];
if (!dataDir || !src || (mode !== 'new' && mode !== 'deep' && mode !== 'huge')) throw new Error('usage: inbox-simple-intro-seed.ts <data dir> <projects dir> new|deep|huge');
const THREADS = mode === 'huge' ? 3000 : 130;
let at = Date.now() - (mode === 'new' ? 1 : 6) * 24 * 60 * 60 * 1000;
const step = mode === 'new' ? 9 * 60_000 : mode === 'deep' ? 15 * 60_000 : 2 * 60_000;
const store = InboxStore.open(dataDir, { now: () => new Date((at += step)) });
const projects = new Map<string, string>();
const project = (name: string) => {
  if (!projects.has(name)) {
    const root = join(src, name);
    mkdirSync(root, { recursive: true });
    projects.set(name, store.ensureProject({ name, root }).id);
  }
  return projects.get(name)!;
};
let n = 0;
const agent = (host: string) => ({ kind: 'agent' as const, host, session: `ses_${host.replace(/-/g, '')}_${++n}`, name: null });
const ask = (q: string, choices: string[], extra: string[] = []) => [':::question', q, '', ...choices.map((c) => `- [ ] ${c}`), ...extra, ':::'].join('\n');
type Kind = 'plain' | 'question' | 'stopped' | 'plan' | 'permission';
const send = (proj: string, host: string, subject: string, kind: Kind, seen = false, reply?: string, pulls: number[] = []) => {
  let body = `${subject}. Nothing needed from you.`;
  if (kind === 'question') body = `${subject}.\n\n${ask(`${subject}?`, ['Yes', 'No'])}`;
  if (kind === 'stopped') body = `I can't go on until this is decided.\n\n${ask(subject, ['Rotate now', 'Wait for Monday'], ['Stopped: the staging deploy waits on it'])}`;
  if (kind === 'plan') body = ['Here is the plan before I start.', '', ':::plan', subject, '1. Check the import window', '   The ledger import ended by 03:40 on 29 of the last 30 nights.', '2. Move the cron entry to 04:00', '3. Watch the first run', ':::'].join('\n');
  if (kind === 'permission') {
    const q = inboxPermissionQuestion({ session_id: 'cc-harbor-7', tool_name: 'Bash', tool_input: { command: 'npm publish --tag next', description: 'Publish harbor 0.29.3 to npm' }, cwd: join(src, proj), permission_suggestions: [], permission_mode: 'default' }, { agent: 'Claude Code', folder: `~/src/${proj}` });
    return store.sendMessage({ project_id: project(proj), author: { kind: 'agent', host, session: 'perm:cc-harbor-7', name: null }, permission: true, subject, body: q.body }).message.thread_id;
  }
  const sent = store.sendMessage({ project_id: project(proj), author: agent(host), subject, body });
  const thread = sent.message.thread_id;
  if (pulls.length > 0) store.changeThreadPulls({ thread_id: thread, add: pulls.map((p) => parseInboxThreadPullRef(`acme/${proj}#${p}`) as InboxThreadPullRef), by: { kind: 'person' } });
  if (seen) store.markSeen(thread);
  if (reply) store.sendReply(sent.message.id, { words: reply, idempotency_key: `k-${n}` });
  return thread;
};

const ids: Record<string, string> = {};
if (mode === 'new') {
  ids.plain = send('quill-docs', 'claude-code', 'Docs build is green again', 'plain', true);
  send('fern-api', 'codex', 'Bumped fern-api to 2.4.1', 'plain', true);
  ids.ordinary = send('quill-docs', 'claude-code', 'Which heading style for the API guide', 'question');
  send('harbor', 'claude-code', "Bob Tully's notes on the upload flow are in", 'plain', true);
  send('fern-api', 'codex', 'Cleaned up three old feature flags', 'plain');
  ids.plan = send('fern-api', 'codex', "Move fern-api's nightly export from 01:30 to 04:00, after the ledger import.", 'plan');
  send('quill-docs', 'claude-code', 'Fixed the flaky upload test Charlie Dunn reported', 'plain');
  ids.permission = send('harbor', 'claude-code', 'Publish harbor 0.29.3', 'permission');
  ids.stopped = send('harbor', 'claude-code', 'Rotate the staging TLS certificate now?', 'stopped');
  send('harbor', 'codex', 'Release notes for 0.29.3 drafted', 'plain');
} else {
  const P = ['harbor', 'fern-api', 'quill-docs'];
  const H = ['claude-code', 'codex'];
  const S = [
    'Fixed the flaky upload test Charlie Dunn reported on the resumable chunk path',
    'Answered Bob Tully on the retry budget for the nightly ledger import',
    'Bumped the lockfile and pinned the two transitive packages that broke the build',
    'Reviewed the cache settings for the asset pipeline before the CDN switch',
    'Drafted the release notes for 0.29.3 with the migration steps first',
    'Cleaned up old feature flags that have been on for everyone since October',
    'Renamed the export job and moved its schedule after the ledger import',
    'Checked the retry limits on the webhook sender against the provider docs',
    'Updated the API guide with the new pagination cursor examples',
    'Tidied the CI matrix: dropped Node 18, added the WebKit lane',
    'Split the upload module into the client, the chunker and the retry policy',
    'Wrote the migration that backfills the missing project owners',
    'Ada Novak asked whether the staging certificate can rotate before Monday',
    'Answered the lint warnings the new rule set raised in the docs site',
  ];
  for (let i = 0; i < THREADS; i++) {
    const kind: Kind = i % 11 === 3 ? 'question' : 'plain';
    const pulls = i % 3 === 0 ? [300 + i] : i % 5 === 1 ? [300 + i, 301 + i] : [];
    send(P[i % 3]!, H[i % 2]!, S[i % S.length]!, kind, i % 10 < 6, i % 9 === 0 ? 'Thanks, looks good. Ship it after the batch.' : undefined, pulls);
  }
}
console.log(JSON.stringify(ids));
