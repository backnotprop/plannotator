/**
 * Writes the Claude Code mod's contract copies: a hooks module may import only
 * its own folder, so each copy holds a shared file's CONTRACT section byte for
 * byte, under the copy's own header.
 *
 *   bun scripts/sync-mod-contract.ts [--check]
 *
 * apps/hook/hooks/mod/inbox-contract.test.ts and tool.test.ts fail until it
 * runs; `bun scripts/regen.ts` runs it with every other generator.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dir, '..');
const MARK = '// --- CONTRACT';

/** Each copy and the shared file it copies, repository paths. */
export const MOD_CONTRACT_COPIES: [copy: string, shared: string][] = [
  ['apps/hook/hooks/mod/inbox-contract.ts', 'packages/shared/inbox/connection.ts'],
  ['apps/hook/hooks/mod/tool.ts', 'packages/shared/plannotator-tool.ts'],
];

/** The copy as it should be: its own text before the mark, then the shared file's from the mark on. */
export function withContract(copy: string, shared: string): string {
  const at = copy.indexOf(MARK);
  const from = shared.indexOf(MARK);
  if (at < 0 || from < 0) throw new Error(`no "${MARK}" line in ${at < 0 ? 'the copy' : 'the shared file'}`);
  return copy.slice(0, at) + shared.slice(from);
}

if (import.meta.main) {
  const check = process.argv.includes('--check');
  const stale: string[] = [];
  for (const [copy, shared] of MOD_CONTRACT_COPIES) {
    const before = readFileSync(join(root, copy), 'utf8');
    const after = withContract(before, readFileSync(join(root, shared), 'utf8'));
    if (before === after) continue;
    stale.push(copy);
    if (!check) writeFileSync(join(root, copy), after);
  }
  if (check && stale.length) {
    console.error(`stale, run \`bun scripts/regen.ts\`:\n${stale.map((p) => `  ${p}`).join('\n')}`);
    process.exit(1);
  }
  console.log(stale.length ? `written: ${stale.join(', ')}` : 'the mod contract copies are up to date');
}
