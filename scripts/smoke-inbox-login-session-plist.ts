/**
 * Writes a data dir's launchd job file (`<dataDir>/inbox/ai.plannotator.inbox.plist`, inbox-launchd.ts) with the
 * product's own generator (inbox-scheduled-login.ts), for scripts/smoke-inbox-login-session.sh. Usage:
 * bun scripts/smoke-inbox-login-session-plist.ts <binary> <dataDir> <out> [NAME=value ...]
 * The extra entries go into its EnvironmentVariables, as a person's own entries there do; the Inbox keeps them when it
 * writes the file again at a hand-over.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { inboxLoginPlist } from "../packages/server/inbox-scheduled-login.ts";

const [binary, dataDir, out, ...pairs] = process.argv.slice(2);
if (!binary || !dataDir || !out) {
  process.stderr.write("usage: smoke-inbox-login-session-plist.ts <binary> <dataDir> <out> [NAME=value ...]\n");
  process.exit(2);
}
const env: Record<string, string> = {};
for (const pair of pairs) {
  const at = pair.indexOf("=");
  if (at > 0) env[pair.slice(0, at)] = pair.slice(at + 1);
}
writeFileSync(out, inboxLoginPlist({ argv: [binary], dataDir, log: join(dataDir, "inbox", "inbox.log") }, env), { mode: 0o644 });
