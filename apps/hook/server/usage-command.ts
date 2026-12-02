/**
 * `plannotator usage --show`: yesterday's anonymous usage report, printed
 * exactly as a check would send it (packages/shared/usage-report.ts). Local
 * only: nothing is sent and nothing is written. Without an Inbox running in
 * this process, the Inbox's group is not shown (only the Inbox works it out);
 * Settings → About → Privacy → "See what's sent" shows it.
 */
import { previewUsageReport } from "@plannotator/shared/usage-report";
import { USAGE_COMMAND_USAGE } from "./cli";

export async function runUsageCommand(args: string[], deps: { version: string | undefined; env?: NodeJS.ProcessEnv; dataDir?: string; now?: number; out?: (text: string) => void }): Promise<number> {
  const out = deps.out ?? ((text: string) => process.stdout.write(text));
  if (args[0] !== "--show" || args.length !== 1) {
    out(`${USAGE_COMMAND_USAGE}\n`);
    return args[0] === "--help" || args[0] === "-h" ? 0 : 2;
  }
  const preview = await previewUsageReport({ version: deps.version, env: deps.env, dataDir: deps.dataDir, now: deps.now });
  if (preview.off) out(`# Usage totals are off (${preview.off}): this is not sent.\n`);
  out(preview.report ? `${JSON.stringify(preview.report, null, 2)}\n` : `# Nothing to send for ${preview.day}.\n`);
  return 0;
}
