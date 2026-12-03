/**
 * Where "Approve in Claude Code's dialog" is offered from the classic
 * PermissionRequest hook: a session where giving no decision makes Claude
 * Code show its own plan dialog to a person watching the terminal.
 *
 * Not offered for:
 * - an Agent SDK app, `claude -p` (`sdk*`) or T3 Code (`t3-code`): no dialog,
 *   the run's own permissions decide (`isAgentSdkEntrypoint`);
 * - the Claude desktop app's Code tab and the panel hosts (VS Code's chat
 *   panel, Orca): whether their own plan prompt follows was never checked;
 * - a session the Plannotator Inbox launched in the background (`claude --bg`,
 *   `PLANNOTATOR_LAUNCH` from its settings file): nobody may be watching it,
 *   so the call would wait on a dialog no one sees.
 *
 * The Claude Code mod decides the same for its own review in `register.ts`
 * (`planHostDialog`): there only a `terminal` session that the Inbox did not
 * launch opts in.
 */

import { isAgentSdkEntrypoint } from "@plannotator/shared/t3-hook-command";

const NO_DIALOG_ENTRYPOINTS: ReadonlySet<string> = new Set(["claude-desktop", "claude-desktop-3p", "claude-vscode", "orca"]);

export function claudeCodeDialogHere(env: Readonly<Record<string, string | undefined>>): boolean {
  const entrypoint = env.CLAUDE_CODE_ENTRYPOINT;
  if (isAgentSdkEntrypoint(entrypoint)) return false;
  if (entrypoint && NO_DIALOG_ENTRYPOINTS.has(entrypoint)) return false;
  return !env.PLANNOTATOR_LAUNCH;
}
