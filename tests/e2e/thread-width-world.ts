/** A thread whose every part is as wide as real content gets: long agent, project and branch names, paths and addresses with no break, wide tables and code (inbox-thread-width-webkit.spec.ts). */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scratchProject } from '../../scripts/inbox-sim';
import { INBOX_BRIDGE_POLL_PATH } from '../../packages/shared/inbox/connection';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { E2E_GROUP_TIP_SEEN, inboxScratch, rememberInboxOf } from './inbox-scratch';
import { png } from './test-png';

export const AGENTS = {
  owner: 'Payments reconciliation and ledger exports',
  branch: 'fix/retry-webhook-deliveries-when-the-ledger-write-times-out',
  docs: 'Documentation pass over the onboarding guide',
  gone: 'Migrate-the-session-store-to-short-lived-tokens',
} as const;
type Who = keyof typeof AGENTS;

const PATH = 'packages/reconciliation-service/src/webhooks/retryDeliveriesWhenTheLedgerWriteTimesOut.integration.test.ts';
const URL_LONG = `https://dashboard.example.com/projects/harbor-payments/deployments/${'a1b2c3d4e5f6'.repeat(8)}?tab=logs&filter=${'webhook.delivery.failed'.repeat(4)}`;
const WORD = 'DeliveryAttemptExceededMaximumRetryCountWhileWaitingForLedgerConfirmationException';
const CODE = `const deliveries = await retryDeliveries({ queue: 'ledger-writes', attempts: 5, backoff: [2, 10, 60, 300, 1800], onExhausted: 'dead-letter', notify: ['desk', 'ops'] });`;

export const FILES = {
  md: `2026-12-15-${'reconciliation-webhook-retries-'.repeat(3)}release-notes.md`,
  ts: 'retryDeliveriesWhenTheLedgerWriteTimesOut.integration.test.ts',
  png: 'Screenshot_of_the_deliveries_dashboard_after_the_retry_queue_was_turned_on.png',
  html: 'deliveries-dashboard-with-the-new-retry-column-and-dead-letter-filter.html',
  diff: 'retry-webhook-deliveries-when-the-ledger-write-times-out.patch',
  csv: 'harbor-payments-reconciliation-export-2026-12-01-to-2026-12-15.csv',
} as const;

const TABLE = `| Delivery | State | Owner | Checks | Last change | File |\n|---|---|---|---|---|---|\n| ${WORD} | In review | ${AGENTS.owner} | 41 of 41 green | 12 minutes ago | \`${PATH}\` |\n| Docs | Merged | Codex | 9 of 9 | an hour ago | ${URL_LONG} |`;

const MESSAGES: [string, string][] = [
  ['prose', `# The fix for \`${PATH}\`\n\nIt failed with ${WORD} and the log is at ${URL_LONG}.\n\n## ${WORD}\n\nThe branch is \`${AGENTS.branch}\` in \`harbor-payments-reconciliation-service\`, see [${PATH}](${URL_LONG}).`],
  ['lists', `1. Open \`${PATH}\`\n   - Nested: \`${PATH}\`\n     - Deeper: ${WORD}\n       - Deepest: ${URL_LONG}\n2. **${WORD}**\n\n- [ ] Read \`${PATH}\`\n- [x] ${WORD}\n- [ ] ${URL_LONG}\n\n- ${`${WORD}_`.repeat(4)}\n\n> - ${`${WORD}_`.repeat(4)}`],
  ['table and code', `${TABLE}\n\n\`\`\`ts\n${CODE}\n\`\`\`\n\n- In a list:\n\n  \`\`\`bash\n  ${CODE}\n  \`\`\`\n\n\`\`\`\n${'x'.repeat(240)}\n\`\`\``],
  ['quotes and notes', `> ${URL_LONG}\n>\n> > ${WORD} in \`${PATH}\`\n\n> [!NOTE]\n> ${WORD} \`${PATH}\`\n\n> [!WARNING]\n> ${URL_LONG}\n\n:::note\n${WORD} \`${PATH}\`\n:::\n\n---\n\nTerm with a footnote ${WORD}. $$E = \\sum_{i=1}^{n} a_i x_i + b_i y_i + c_i z_i + d_i w_i + e_i v_i + f_i u_i + g_i t_i$$`],
  ['pictures', `![The deliveries dashboard after the retry queue was turned on](${FILES.png})\n\nand\n\n![${WORD}](${FILES.png})`],
  ['pull requests', `Two are open: https://github.com/harbor-payments-platform/reconciliation-service-monorepo/pull/18231 and harbor-payments-platform/reconciliation-service-monorepo#18232.\n\n- https://github.com/harbor-payments-platform/reconciliation-service-monorepo/pull/18231\n- https://github.com/harbor-payments-platform/reconciliation-service-monorepo/pull/18231/files#diff-${'0a1b2c3d'.repeat(8)}`],
  ['actions', `:::action\nSet \`WEBHOOK_LEDGER_CONFIRMATION_TIMEOUT_MILLISECONDS\` for ${WORD}\nWhere: ${URL_LONG}\nThe value is in \`${PATH}\`.\n\n\`\`\`bash\n${CODE}\n\`\`\`\n:::\n\n:::action\nApprove ${AGENTS.branch}\nStopped: ${WORD}\nHolds up: ${AGENTS.docs}, ${AGENTS.branch}\n:::`],
  ['run and secret', `:::run\nRun the reconciliation for ${WORD}\nFolder: packages/reconciliation-service/src/webhooks\n\`\`\`bash\n${CODE}\n\`\`\`\n:::\n\n:::secret\nWEBHOOK_LEDGER_CONFIRMATION_SIGNING_SECRET_FOR_HARBOR\nWhere: ${URL_LONG}\nSigns ${WORD}.\n:::`],
  ['plan', `:::plan\nRetry deliveries for ${WORD} on \`${AGENTS.branch}\`\nGoal: ${URL_LONG}\nDecision: Where ${WORD} goes\n- [x] The dead-letter queue \`${PATH}\` — kept for thirty days\n- [ ] ${WORD} — dropped\nWhy: ${URL_LONG}\n\n1. Change \`${PATH}\`\n   ${WORD}\n\n   \`\`\`ts\n   ${CODE}\n   \`\`\`\n2. ${WORD}\n   Needs you: ${URL_LONG}\n:::`],
  ['html', `<div style="width:900px;display:flex;gap:12px"><div style="width:440px;padding:12px;border:1px solid #888">Left column</div><div style="width:440px;padding:12px;border:1px solid #888">Right column</div></div>\n\n<table><tr>${'<td style="white-space:nowrap">A cell that does not wrap at all</td>'.repeat(5)}</tr></table>`],
  ['diagram', `\`\`\`mermaid\nflowchart LR\n  A[Webhook received by the edge] --> B[${WORD}] --> C[Ledger write confirmed] --> D[Delivery marked done] --> E[Receipt sent to the desk]\n\`\`\``],
  ['choices', `:::question\nWhere should ${WORD} go when \`${PATH}\` fails?\nGoal: ${WORD}\nStakes: ${URL_LONG}\nHolds up: ${AGENTS.docs}\nAssumes: ${WORD} is caught in \`${PATH}\`; ${URL_LONG}\n\n- [ ] The dead-letter queue in \`${PATH}\` — kept for thirty days on ${AGENTS.branch}\n    Pros: ${WORD}; works offline\n    Cons: ${URL_LONG}\n- [ ] ${WORD} — ${WORD}\n    Pros: none\n    Cons: storage cost\n- [ ] ${URL_LONG}\n\nRecommended: ${WORD}\nWhy: ${URL_LONG}\n\n| Scenario | The dead-letter queue | ${WORD} | A link |\n| --- | --- | --- | --- |\n| The ledger is away for an hour | Kept \`${PATH}\` | Lost — nothing says so | ${URL_LONG} |\n:::`],
  ['picture choices', `:::question\nWhich dashboard for ${WORD}?\n\n- [ ] A · The retry column beside ${WORD} ![A](${FILES.png})\n- [ ] B · \`${PATH}\` ![B](${FILES.png})\n\nRecommended: B · \`${PATH}\`\n:::\n\n:::question\nWhat should ${AGENTS.branch} be called?\n\nSuggested: ${WORD}\n:::`],
];

export interface WidthWorld { url: string; base: string; thread: string; files: Record<string, string>; project: string; post: (path: string, body: unknown) => Promise<any>; send: (who: Who, args: Record<string, unknown>) => Promise<{ message_id: string; thread_id: string }>; stop: () => Promise<void> }

export async function widthWorld(binary: string, options: { agents?: Record<Who, string>; before?: (env: Record<string, string>, project: string) => void; env?: Record<string, string> } = {}): Promise<WidthWorld> {
  const names = options.agents ?? AGENTS;
  const root = inboxScratch('plannotator-thread-width-');
  const dataDir = join(root, 'data');
  mkdirSync(join(root, 'home'), { recursive: true });
  markTourDecided(dataDir);
  const config = join(dataDir, 'config.json');
  writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(config, 'utf8')), inboxReveals: { ...E2E_GROUP_TIP_SEEN } }));
  const env: Record<string, string> = {
    PATH: '/usr/bin:/bin', HOME: join(root, 'home'), PLANNOTATOR_TEST_SANDBOX: root, PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER,
    PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_TAILSCALE: '0', PLANNOTATOR_INBOX_PHONES: '0', PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', ...options.env,
  };
  const project = scratchProject(join(root, 'src'), 'harbor-payments-reconciliation-service-with-ledger-exports');
  const other = scratchProject(join(root, 'src'), 'documentation-and-onboarding-guides-for-integrators');
  options.before?.(env, project);
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  if (started.status !== 0) throw new Error(started.stderr);
  rememberInboxOf(dataDir);
  const url = started.stdout.trim().replace(/\/$/, '');
  const { port, token } = JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number; token: string };
  const base = `http://127.0.0.1:${port}`;
  writeFileSync(join(project, FILES.md), `# ${WORD}\n\n${MESSAGES.slice(0, 4).map(([, body]) => body).join('\n\n')}\n`);
  writeFileSync(join(project, FILES.ts), `${CODE}\n`.repeat(30));
  writeFileSync(join(project, FILES.png), png(1900, 900, [70, 96, 150]));
  writeFileSync(join(project, FILES.html), `<!doctype html><meta name="viewport" content="width=device-width"><h1>${WORD}</h1><p>Words.</p>`);
  writeFileSync(join(project, FILES.diff), `diff --git a/${PATH} b/${PATH}\n--- a/${PATH}\n+++ b/${PATH}\n@@ -1,2 +1,2 @@\n const a = 1;\n-old\n+${CODE}\n`);
  writeFileSync(join(project, FILES.csv), `delivery,state,owner,url\n${`${WORD},open,${AGENTS.owner},${URL_LONG}\n`.repeat(20)}`);

  const post: WidthWorld['post'] = async (path, body) => {
    const res = await fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!res.ok) throw new Error(`${path} ${res.status} ${await res.text()}`);
    return res.json();
  };
  let rpc = 0;
  const send: WidthWorld['send'] = async (who, args) => {
    const res = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: project, agent_host: 'claude-code', agent_session: `ses-${who}`, ...args }, _meta: { 'ai.plannotator/inbox-wakes': true } } }),
    });
    const text = await res.text();
    const line = text.split('\n').find((l) => l.startsWith('data:'));
    const answer = JSON.parse(line ? line.slice(5) : text) as { error?: unknown; result?: { isError?: boolean; structuredContent: { message_id: string; thread_id: string } } };
    if (answer.error || answer.result?.isError) throw new Error(text);
    return answer.result!.structuredContent;
  };

  // Each agent's session, live and named, as the Claude Code mod keeps one.
  const live = new Set<Who>(Object.keys(AGENTS) as Who[]);
  const polls = [...live].map(async (who) => {
    while (live.has(who)) {
      await fetch(`${base}${INBOX_BRIDGE_POLL_PATH}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ session: `ses-${who}`, host: 'claude-code', waitMs: 500, project_path: who === 'docs' ? other : project, started_at: Date.now() - 3_600_000, busy: false, idle_since: Date.now() - 60_000, tags: true, label: names[who] }),
      }).then((r) => r.text()).catch(() => '');
      await new Promise((r) => setTimeout(r, 150));
    }
  });
  const until = async (what: string, check: () => Promise<boolean>) => {
    for (const end = Date.now() + 60_000; Date.now() < end; await new Promise((r) => setTimeout(r, 200))) if (await check()) return;
    throw new Error(`timed out waiting for ${what}`);
  };

  const first = await send('owner', { subject: `Retry ${WORD} in ${PATH}`, body: MESSAGES[0]![1] });
  const taggable = async () => ((await (await fetch(`${base}/api/inbox/threads/${first.thread_id}/taggable`)).json()) as { sessions: { session: string }[] }).sessions.length;
  await until('every agent to be taggable', async () => (await taggable()) >= 4);
  const said = await post(`/api/inbox/messages/${first.message_id}/reply`, {
    idempotency_key: 'width-1', words: `Good. @${AGENTS.branch} and @${AGENTS.docs}, see ${URL_LONG} and ${WORD}.`,
    tags: (['branch', 'docs', 'gone'] as const).map((who) => ({ session: `ses-${who}`, label: names[who] })),
  });
  let last = said.reply.id as string;
  const who: Who[] = ['branch', 'docs', 'owner', 'gone'];
  for (const [i, [, body]] of MESSAGES.slice(1).entries()) {
    const by = who[i % who.length]!;
    const sent = await send(by, { reply_to: last, body, ...(body.startsWith('Two are open') ? { pulls: [18231, 18232].map((n) => `https://github.com/harbor-payments-platform/reconciliation-service-monorepo/pull/${n}`) } : {}), ...(by === 'docs' ? { project_path: other } : {}), ...(i === 2 ? { attachments: Object.values(FILES).map((name) => join(project, name)), project_path: project } : body.includes(FILES.png) ? { project_path: project } : {}) });
    last = sent.message_id;
    // A reaction only lands while no question in the thread waits.
    if (i === 3) await post(`/api/inbox/messages/${last}/ack`, { ack: true, reaction: { emoji: '🎉', label: 'Shipped with the retries' } });
    if (i % 4 === 1) await post(`/api/inbox/messages/${last}/reply`, { idempotency_key: `width-r${i}`, words: `Thanks. ${WORD}`, tags: [{ session: 'ses-branch', label: AGENTS.branch }, { session: 'ses-owner', label: AGENTS.owner }] });
  }
  live.delete('gone');
  const files = ((await (await fetch(`${base}/api/inbox/threads/${first.thread_id}/attachments`)).json()) as { attachments: { id: string; name: string }[] }).attachments;
  return {
    url, base, thread: first.thread_id, project, post, send,
    files: Object.fromEntries(Object.entries(FILES).map(([key, name]) => [key, files.find((f) => f.name === name)?.id ?? ''])),
    stop: async () => { live.clear(); await Promise.all(polls); },
  };
}
