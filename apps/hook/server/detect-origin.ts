import { AGENT_CONFIG, type Origin } from "@plannotator/shared/agents";
import { isAntigravityConversationId } from "@plannotator/core/inbox-types";
import { inboxHostSessionFromEnv } from "./inbox-mcp-shim";

/**
 * Detect the calling agent from environment variables set by agent runtimes.
 * Priority:
 *   PLANNOTATOR_ORIGIN (explicit override, validated against AGENT_CONFIG)
 *   > Amp plugin wrappers (PLANNOTATOR_ORIGIN=amp)
 *   > Droid command wrappers (PLANNOTATOR_ORIGIN=droid)
 *   > Codex (CODEX_THREAD_ID)
 *   > Copilot CLI (COPILOT_CLI)
 *   > OpenCode (OPENCODE)
 *   > Gemini CLI (GEMINI_CLI)
 *   > Qwen Code (QWEN_CODE_SESSION_ID, which Qwen sets for its hooks and its
 *     shell tool; QWEN_CODE=1 is set for the shell tool only). The plan hook
 *     also knows Qwen from its payload (PermissionRequest + exit_plan_mode),
 *     and the extension's hook entry sets PLANNOTATOR_ORIGIN=qwen-code.
 *     Known limit: Qwen exports QWEN_CODE_SESSION_ID to every child, so a
 *     Claude Code started from a Qwen shell reads as Qwen here (and Qwen
 *     started from a Claude shell carries CLAUDECODE, so env alone cannot
 *     tell the nearer host).
 *   > ZCode (ZCODE_SESSION_ID, ZCODE_PROJECT_DIR, ZCODE_PLUGIN_ROOT) — ZCode
 *     sets its own variables for hook processes and, as Claude Code
 *     compatibility aliases, CLAUDE_PROJECT_DIR and CLAUDE_SESSION_ID. The
 *     ZCode variables are checked so the aliases cannot make a ZCode hook look
 *     like Claude Code; the guard below keeps a Claude Code, Pi or Cursor
 *     process started from a ZCode shell detected as itself. The plugin's
 *     hooks and commands also pass `--origin zcode` (the explicit override
 *     below), so detection does not depend on environment inheritance.
 *   > Antigravity (ANTIGRAVITY_CONVERSATION_ID, which agy puts in the
 *     environment of every command its agent runs, beside ANTIGRAVITY_LS_ADDRESS
 *     and ANTIGRAVITY_CSRF_TOKEN), skipped when the caller carries another
 *     agent's own marker: a Claude Code started from such a shell keeps
 *     CLAUDECODE and stays claude-code. The other way round (agy started from
 *     a Claude Code shell) is ambiguous from env alone; the marker wins.
 *   > oh-my-pi harness (OMPCODE) — checked after the runtimes above because
 *     OMP exports OMPCODE into every shell it spawns; runtimes launched from
 *     an OMP session must still be detected as themselves.
 *   > DeepSeek Harness (DSH_SHELL) — checked last of all, and skipped when the
 *     caller carries another agent's own marker. DSH sets DSH_SHELL=1 (plus
 *     DSH_SESSION_ID, DSH_HOME) in every model shell it spawns, and every
 *     process started from that shell inherits it (DSH scrubs only DSH_* and
 *     credential-shaped names from its own children, so it keeps other
 *     agents' markers too). An agent started from a DSH shell or terminal
 *     must still be detected as itself, including the agents the chain does
 *     not name (NON_DSH_AGENT_MARKERS below: Claude Code, the Claude Code
 *     mod's session tag, Pi, Cursor), which fall back to claude-code as they
 *     do outside DSH.
 *     The other way round, an agent that DSH itself was started from, is
 *     ambiguous from env alone; the agent with its own marker wins.
 *
 *   > Mistral Vibe — detected from the pre_tool hook payload (hook_event_name
 *     "pre_tool" + tool_name "exit_plan_mode" is unambiguous vs Claude/Gemini),
 *     so the installer's hook command needs no env prefix. PLANNOTATOR_ORIGIN=
 *     mistral-vibe remains the manual override above.
 *
 * To add a new agent, also add an entry to AGENT_CONFIG in
 * packages/core/agents.ts (see header comment there).
 */
/**
 * Whether a value names an agent in AGENT_CONFIG (own property only, so
 * `toString` and other inherited names are not origins).
 */
function isKnownOrigin(value: unknown): value is Origin {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(AGENT_CONFIG, value);
}

export function detectOrigin(
  env: Record<string, string | undefined>,
  originFlag?: string,
): Origin {
  if (isKnownOrigin(originFlag)) return originFlag;
  const originOverride = env.PLANNOTATOR_ORIGIN;
  return isKnownOrigin(originOverride) ? originOverride :
    env.CODEX_THREAD_ID ? "codex" :
    env.COPILOT_CLI ? "copilot-cli" :
    env.OPENCODE ? "opencode" :
    env.GEMINI_CLI ? "gemini-cli" :
    (env.QWEN_CODE_SESSION_ID || env.QWEN_CODE === "1") ? "qwen-code" :
    (env.ZCODE_SESSION_ID || env.ZCODE_PROJECT_DIR || env.ZCODE_PLUGIN_ROOT) &&
      !hasOtherAgentMarker(env) ? "zcode" :
    isAntigravityConversationId(env.ANTIGRAVITY_CONVERSATION_ID) && !hasOtherAgentMarker(env) ? "antigravity" :
    env.OMPCODE ? "oh-my-pi" :
    env.DSH_SHELL && !hasOtherAgentMarker(env) ? "dsh" :
    "claude-code";
}

/**
 * Take `--origin <agent>` out of the CLI arguments. The flag is global: ZCode's
 * hooks and commands pass it because the app's environment is not the shell's.
 * A following token that starts with `-` is another flag, not a value, so
 * `--origin --help` keeps `--help`. Only the first argument is read: an
 * `--origin` after the subcommand belongs to that subcommand's own arguments
 * and is passed through untouched.
 */
export function takeOriginFlag(args: readonly string[]): { args: string[]; origin?: string } {
  const index = args[0] === "--origin" || args[0]?.startsWith("--origin=") ? 0 : -1;
  if (index === -1) return { args: [...args] };
  const token = args[index]!;
  const next = [...args];
  if (token.startsWith("--origin=")) {
    const value = token.slice("--origin=".length);
    next.splice(index, 1);
    return isKnownOrigin(value) ? { args: next, origin: value } : { args: next };
  }
  const value = args[index + 1];
  if (isKnownOrigin(value)) {
    next.splice(index, 2);
    return { args: next, origin: value };
  }
  // An unknown value stays where it was: `plannotator --origin review` must
  // keep `review` as the subcommand, not swallow it and run plan mode.
  next.splice(index, 1);
  return { args: next };
}

/**
 * Markers agents outside this chain's ZCode and DSH checks set for the
 * processes they start. A ZCode hook carries ZCODE_* without any of them; an
 * agent launched from a ZCode shell (which may inherit ZCODE_SESSION_ID /
 * ZCODE_PROJECT_DIR) keeps its own marker and must not be labelled zcode. An
 * inherited DSH_SHELL beside one is not the caller either; such an agent falls
 * back to claude-code, as it did before DSH was detected. The same holds for an
 * inherited ANTIGRAVITY_CONVERSATION_ID.
 *   CLAUDECODE, CLAUDE_CODE_ENTRYPOINT: Claude Code, its hooks and the Agent SDK.
 *   PI_SESSION_ID: Pi, on each bash call.
 *   CURSOR_AGENT: Cursor's agent CLI, in the shells it runs commands in
 *     (undocumented; confirmed by Cursor staff on forum.cursor.com, t/132427).
 *   PLANNOTATOR_SESSION_TAG: the Claude Code mod tags every process of its
 *     session (`claude-code:<id>`), its detached CLI included. Counted only when
 *     it is a well-formed tag, by the rule the Inbox shim uses.
 *   CODEX_THREAD_ID, COPILOT_CLI, OPENCODE, GEMINI_CLI and QWEN_CODE_SESSION_ID
 *     are checked before zcode in the chain above; OMPCODE is checked after it,
 *     so a ZCode hook started from an OMP shell still reads as zcode (the
 *     nearer host).
 */
const OTHER_AGENT_MARKERS = ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "PI_SESSION_ID", "CURSOR_AGENT"] as const;

function hasOtherAgentMarker(env: Record<string, string | undefined>): boolean {
  if (inboxHostSessionFromEnv({ PLANNOTATOR_SESSION_TAG: env.PLANNOTATOR_SESSION_TAG })) return true;
  return OTHER_AGENT_MARKERS.some((key) => !!env[key]);
}
