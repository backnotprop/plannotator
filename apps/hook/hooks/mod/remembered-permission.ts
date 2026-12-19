/**
 * A Bash prompt in any Claude Code session (a Terminal one included) for a command the person chose "Always allow" for
 * in that repo, on an Inbox card (packages/core/inbox-permission-scope.ts): the mod answers it with allow. The Inbox
 * decides whether the command is covered, from its own rules and its own name for the session's folder; when it is not
 * running, nothing is answered.
 *
 * Steps aside, leaving the dialog, for anything that could have wanted this prompt: an ask rule for Bash in the
 * person's settings, a PermissionRequest hook there that could run for Bash, or an enabled plugin with one (the mod
 * answers without the hooks beneath it, so such a hook would never run).
 */
import { parseInboxRegistry } from './inbox-contract'
import { hooksSelectBash, pluginsGuardRemovals, type ReadText } from './skip-rm-prompts'

export async function answerRememberedPrompt(
  event: { tool_input?: unknown; cwd?: unknown },
  read: {
    dataDir: string
    folder: () => Promise<string | null>
    settings: () => Promise<unknown>
    configDir: () => Promise<unknown>
    readText: ReadText
    fetch: (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ status: number; text: string }>
  },
): Promise<{ behavior: 'allow' } | null> {
  try {
    const command = (event.tool_input as { command?: unknown } | undefined)?.command
    if (typeof command !== 'string' || !command.trim()) return null
    const folder = typeof event.cwd === 'string' && event.cwd ? event.cwd : await read.folder()
    if (!folder) return null
    const registry = parseInboxRegistry(await read.readText(`${read.dataDir}/inbox/inbox.json`))
    if (!registry) return null
    const settings = (await read.settings()) as Record<string, any> | null
    if (!settings || typeof settings !== 'object') return null
    const ask = settings.permissions?.ask
    if (ask !== undefined && (!Array.isArray(ask) || ask.some((rule) => typeof rule !== 'string' || /^Bash\b/.test(rule)))) return null
    if (hooksSelectBash(settings.hooks ?? {})) return null
    if (await pluginsGuardRemovals(settings, await read.configDir(), read.readText)) return null
    const answer = await read.fetch(`http://127.0.0.1:${registry.port}/api/inbox/control/permission-covered`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${registry.token}` },
      body: JSON.stringify({ folder, command }),
    })
    if (answer.status !== 200) return null
    return (JSON.parse(answer.text) as { covered?: unknown } | null)?.covered === true ? { behavior: 'allow' } : null
  } catch {
    return null
  }
}
