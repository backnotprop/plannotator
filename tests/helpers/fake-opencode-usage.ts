/**
 * A fake `opencode2` for OpenCode's usage read (packages/server/inbox-opencode-usage.ts): it prints `answer` for the one
 * call that read makes and exits 1 for anything else (its model lists). The real OpenCode is never run. Node-safe. POSIX only.
 */
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const single = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

/** One budget as OpenCode 2's `/api/experimental/usage/limits` gives it; made-up figures. */
export const openCodeBudget = (over: Record<string, unknown> = {}) => ({ id: 'bud_1', limit: 50, spent: 32, scope: 'combined', per: 'set', coverage: 'all', models: [], vendors: [], picked: false, shared: true, resetsAt: Date.parse('2099-11-05T12:00:00Z'), ...over });

const meter = (percent: number) => ({ percent, limited: false, resetsAt: Date.parse('2099-11-05T12:00:00Z') });

export function writeFakeOpenCode(bin: string, answer: { signedOut?: boolean; go?: [number, number, number]; budgets?: unknown[] }): string {
  mkdirSync(bin, { recursive: true });
  const [rolling, weekly, monthly] = answer.go ?? [0, 0, 0];
  const data = answer.signedOut ? null : { workspace: { id: 'wrk_made_up', name: 'Made-up workspace', usageURL: 'https://opencode.ai/made-up' }, ...(answer.go ? { go: { rolling: meter(rolling), weekly: meter(weekly), monthly: meter(monthly) } } : {}), budgets: answer.budgets ?? [] };
  const file = join(bin, 'opencode2');
  writeFileSync(file, `#!/bin/sh\n[ "$*" = "api --standalone GET /api/experimental/usage/limits" ] || exit 1\nprintf '%s\\n' ${single(JSON.stringify({ location: { directory: '/' }, data }))}\n`);
  chmodSync(file, 0o755);
  return bin;
}
