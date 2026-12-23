import { INBOX_OFF_AGENT_TEXT, INBOX_OFF_NOTICE, INBOX_ON_AGENT_TEXT, INBOX_ON_NOTICE } from "@plannotator/shared/inbox/connection";
import { writeInboxSessionOff } from "@plannotator/shared/inbox/session-off-file";
import { getPlannotatorDataDir } from "@plannotator/shared/data-dir";
import { inboxStatus } from "@plannotator/shared/inbox/registry";
import { inboxCallerOf } from "./inbox-call-command";

const OWN_SWITCH_HOSTS: ReadonlySet<string> = new Set(["claude-code", "pi", "opencode", "dsh"]);

export const inboxOffOwnSwitchLine = (word: "off" | "on") => `Type /plannotator-inbox ${word} in this session instead.`;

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
  const ownSwitch = () => {
    err(`${inboxOffOwnSwitchLine(word)}\n`);
    return 1;
  };
  if (caller?.host && OWN_SWITCH_HOSTS.has(caller.host)) return ownSwitch();
  if (caller) {
    const host = caller.host ?? "";
    try {
      writeInboxSessionOff(deps.dataDir, host, caller.session, word === "off", deps.now?.());
    } catch (error) {
      err(`inbox_off_not_saved: ${error instanceof Error ? error.message : String(error)}\n`);
      return 1;
    }
    const entry = await deps.running().catch(() => null);
    const said = entry
      ? ((await (deps.fetch ?? fetch)(`http://127.0.0.1:${entry.port}/api/inbox/control/session-off`, {
          method: "POST",
          headers: { Authorization: `Bearer ${entry.token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ session: caller.session }),
          signal: AbortSignal.timeout(5_000),
        })
          .then((response) => response.json())
          .catch(() => null)) as { polls?: unknown } | null)
      : null;
    if (said?.polls === true) return withdrawn(deps, host, caller.session) && ownSwitch();
  }
  out(word === "off" ? `${INBOX_OFF_NOTICE}\n${INBOX_OFF_AGENT_TEXT}\n` : `${INBOX_ON_NOTICE}\n${INBOX_ON_AGENT_TEXT}\n`);
  return 0;
}

function withdrawn(deps: InboxOffDeps, host: string, session: string): true {
  try {
    writeInboxSessionOff(deps.dataDir, host, session, false, deps.now?.());
  } catch (error) {
    (deps.err ?? ((text: string) => void process.stderr.write(text)))(`inbox_off_not_saved: ${error instanceof Error ? error.message : String(error)}\n`);
  }
  return true;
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
