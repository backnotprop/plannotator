/**
 * Every generated copy in the repository, rewritten in order: one command for
 * an agent resolving a merge or a check that says a copy is stale.
 *
 *   bun scripts/regen.ts
 *
 * Then commit what changed. Each step runs in its own process; one that fails
 * is named and the rest still run (exit 1).
 */
import { resolve } from 'node:path';

export const REGEN_STEPS: [what: string, script: string][] = [
  ['the bundled diagram skill (apps/skills/core/diagram/SKILL.md)', 'scripts/sync-diagram-skill.ts'],
  ['the Claude Code mod\'s contract copies (inbox-contract.ts, tool.ts)', 'scripts/sync-mod-contract.ts'],
  // Starts an in-process Inbox in a fresh temp data folder, never the person's.
  ['the Claude Code mod\'s default Inbox tool list (inbox-default-tools.ts)', 'scripts/sync-mod-inbox-tools.ts'],
  // Last: the phone contract reads the product's sources as they now are.
  ['the mobile contract (apps/mobile/contract)', 'scripts/mobile/all.ts'],
];

if (import.meta.main) {
  const root = resolve(import.meta.dir, '..');
  const failed: string[] = [];
  for (const [what, script] of REGEN_STEPS) {
    console.log(`== ${what}: bun ${script}`);
    const run = Bun.spawnSync([process.execPath, script], { cwd: root, stdout: 'inherit', stderr: 'inherit' });
    if (run.exitCode !== 0) failed.push(`bun ${script} (${what})`);
  }
  if (failed.length) {
    console.error(`failed:\n${failed.map((f) => `  ${f}`).join('\n')}`);
    process.exit(1);
  }
  console.log('every generated copy is written: commit what changed');
}
