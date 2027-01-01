/**
 * The times an AGENT reads stay en-US when the person's locale is not (inbox-format.ts: person helpers follow the
 * locale, `agent…` helpers do not). What regresses: a reply quote's lead, a file's "in your 8:47 PM message", the
 * feedback heading, the viewing line or a nudge picking up the person's locale ("20:22", which the store refuses for
 * the viewing line and which reads differently to every agent).
 *
 * The runtime's default locale cannot be set per test (Bun ignores LANG), so a child process makes Intl's default
 * French before it loads anything, then calls the real code: the store's quote lead (server side), the window's
 * quote, file label, feedback heading and viewing line. A person helper is called too, to prove the default is French.
 */
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..', '..');
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const CHILD = `
const Real = Intl.DateTimeFormat;
function French(locales, options) { return new Real(locales ?? 'fr-FR', options); }
French.prototype = Real.prototype;
French.supportedLocalesOf = Real.supportedLocalesOf.bind(Real);
Intl.DateTimeFormat = French;
const root = process.env.ROOT;
const fmt = await import(root + '/packages/core/inbox-format.ts');
const { InboxStore } = await import(root + '/packages/shared/inbox/store.ts');
const { quoteToSend } = await import(root + '/packages/inbox/replyQuote.ts');
const { exportFileLabel, messageFeedbackLabel } = await import(root + '/packages/inbox/attachments.ts');
const { replyViewingOf } = await import(root + '/packages/inbox/replyViewing.ts');
const store = InboxStore.open(process.env.DATA);
const project = store.ensureProject({ name: 'harbor', root: '/work/harbor' });
const author = { kind: 'agent', host: 'claude-code', session: 'ses_a', name: 'Claude Code' };
const first = store.sendMessage({ project_id: project.id, author, body: 'The harbor map is ready.', idempotency_key: 'm1' }).message;
const later = store.sendMessage({ project_id: project.id, author, body: 'Want a PR?', idempotency_key: 'm2', reply_to: first.id }).message;
// No time from the window: the store words the quoted message's time itself.
const lead = store.sendReply(later.id, { words: 'Again, please.', idempotency_key: 's1', quote: { of: first.id } }).reply.body.split('\\n')[0];
const evening = new Date(2026, 9, 10, 20, 22).toISOString();
const now = new Date(2026, 11, 3, 18, 0);
const messages = [{ ...first, created_at: evening }];
const out = {
  person: fmt.whenTime(evening, now),
  lead,
  quote: quoteToSend({ of: first.id }, messages, now)?.time ?? null,
  file: exportFileLabel({ path: '/work/harbor/map.png', name: 'map.png', ref: 'map.png', sent_at: evening, message_id: 'msg_x' }, '/work/harbor'),
  feedback: messageFeedbackLabel({ message_id: 'msg_x', message: { at: evening } }),
  viewing: replyViewingOf({ id: 'att_1', message_id: first.id, kind: 'image', changed_since_sent: false, unavailable: false }, { version: 'current' }, messages).time ?? null,
  nudge: fmt.agentClockTime(new Date(2026, 9, 10, 20, 5).getTime()),
};
store.close?.();
process.stdout.write(JSON.stringify(out));
`;

test('in a French runtime, every time an agent reads is en-US, and the person reads French', () => {
  const data = mkdtempSync(join(tmpdir(), 'plannotator-agent-times-'));
  roots.push(data);
  const child = Bun.spawnSync([process.execPath, '-e', CHILD], { cwd: ROOT, env: { ...process.env, ROOT, DATA: data }, stdout: 'pipe', stderr: 'pipe' });
  const stdout = child.stdout.toString();
  if (child.exitCode !== 0) throw new Error(`child failed: ${child.stderr.toString()}`);
  const out = JSON.parse(stdout) as Record<string, string | null>;
  const plain = (s: string | null) => (s ?? '').replace(/[  ]/g, ' ');
  // The default really is French: the person's helper says it the French way.
  expect(plain(out.person)).toContain('20:22');
  expect(plain(out.person)).not.toMatch(/PM/);
  // Everything an agent reads: en-US. Some of these read the clock: in another year they say theirs.
  const day = (s: string | null) => plain(s).replace('Oct 10, 2026,', 'Oct 10,');
  expect(out.lead).toMatch(/^Replying to your message from \d{1,2}:\d{2} [AP]M \(msg_[^)]+\):$/);
  expect(day(out.quote)).toBe('Oct 10, 8:22 PM');
  expect(day(out.file)).toBe('map.png (image in your Oct 10, 8:22 PM message)');
  expect(day(out.feedback)).toBe('Feedback on your message from Oct 10, 8:22 PM (msg_x)');
  expect(day(out.viewing)).toBe('Oct 10, 8:22 PM');
  expect(plain(out.nudge)).toBe('8:05 PM');
});
