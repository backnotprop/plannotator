/**
 * Where "Approve in Claude Code's dialog" is offered from the classic
 * PermissionRequest hook: a session where giving no decision makes Claude
 * Code show its own plan dialog to a person watching the terminal.
 *
 * An allowlist, so it fails closed: only Claude Code's own terminal CLI
 * (`CLAUDE_CODE_ENTRYPOINT=cli`) that the Plannotator Inbox did not launch in
 * the background (`claude --bg`, `PLANNOTATOR_LAUNCH` from its settings file:
 * nobody may be watching it). Everything else is "no dialog here": an Agent
 * SDK app, `claude -p` (`sdk*`), T3 Code, the desktop app's Code tab, Cowork
 * (`local-agent`), the panel hosts (VS Code, Orca), and an unknown or missing
 * entrypoint. There the call would wait on a dialog no one sees.
 *
 * The Claude Code mod decides the same for its own review in `register.ts`
 * (`planHostDialog`); and when an approval made there still reaches the
 * classic hook in a session where this is false, the hook allows it.
 */

export function claudeCodeDialogHere(env: Readonly<Record<string, string | undefined>>): boolean {
  return env.CLAUDE_CODE_ENTRYPOINT === "cli" && !env.PLANNOTATOR_LAUNCH;
}
