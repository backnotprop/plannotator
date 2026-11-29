import { INBOX_OFF_AGENT_TEXT, INBOX_OFF_NOTICE, INBOX_ON_AGENT_TEXT, INBOX_ON_NOTICE } from "@plannotator/shared/inbox/connection";
import { writeInboxSessionOff } from "@plannotator/shared/inbox/session-off-file";
import { getPlannotatorDataDir } from "@plannotator/shared/data-dir";
import { inboxStatus } from "@plannotator/shared/inbox/registry";
import { inboxCallerOf } from "./inbox-call-command";

export interface InboxOffDeps {
  dataDir: string;
  env: Record<string, string | undefined>;
  running: () => Promise<{ port: number; token: string } | null>;
  fetch?: typeof fetch;
  out?: (text: string) => void;
  err?: (text: string) => void;
  now?: () => number;
}

export async function runInboxOffCommand(word: "off" | "on", argv: readonly string[], deps: InboxOffDeps): Promise<number> {
  const out = deps.out ?? ((text: string) => void process.stdout.write(text));
  const err = deps.err ?? ((text: string) => void process.stderr.write(text));
  let flag: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--session" && argv[i + 1] !== undefined) flag = argv[++i]!;
    else {
      err(`Unknown inbox ${word} option: ${argv[i]}\n`);
      return 2;
    }
  }
  const answer = inboxCallerOf(flag, deps.env);
  if (!answer.ok) {
    err(`${answer.code}: ${answer.message}\n`);
    return answer.usage ? 2 : 1;
  }
  const caller = answer.caller;
  if (caller) {
    writeInboxSessionOff(deps.dataDir, caller.host ?? "", caller.session, word === "off", deps.now?.());
    const entry = await deps.running().catch(() => null);
    if (entry) {
      await (deps.fetch ?? fetch)(`http://127.0.0.1:${entry.port}/api/inbox/control/session-off`, {
        method: "POST",
        headers: { Authorization: `Bearer ${entry.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ session: caller.session }),
        signal: AbortSignal.timeout(5_000),
      }).catch(() => null);
    }
  }
  out(word === "off" ? `${INBOX_OFF_NOTICE}\n${INBOX_OFF_AGENT_TEXT}\n` : `${INBOX_ON_NOTICE}\n${INBOX_ON_AGENT_TEXT}\n`);
  return 0;
}

export function inboxOffDeps(): InboxOffDeps {
  const dataDir = getPlannotatorDataDir();
  return {
    dataDir,
    env: process.env,
    running: async () => {
      const status = await inboxStatus(dataDir);
      return status.state === "running" ? status.entry : null;
    },
  };
}
