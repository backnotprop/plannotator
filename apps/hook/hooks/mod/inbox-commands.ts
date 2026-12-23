/**
 * A slash command the person sends through the Plannotator Inbox runs in the
 * session as if typed in the terminal: skills with `disable-model-invocation:
 * true` start too, with `$ARGUMENTS`, their `allowed-tools`, hooks and
 * `context: fork`. The Inbox reads the command from the person's words
 * (`InboxReplyCommand.slash`); only this session knows whether it has one of
 * that name. `InboxLink` (inbox.ts) calls `InboxSlashCommands` as it delivers
 * and as turns start and end.
 */

import type { Host } from './host'
import { inboxWakeCommand, type InboxReplyCommand, type InboxSlash } from './inbox-contract'

/** Command sources an Inbox message may run: skills, plugin commands, the person's own commands. Never built-ins or MCP prompts. */
const ALLOWED_SOURCES: readonly string[] = ['plugin', 'user']

/** Claude Code's own commands that it ships as plugins (`/diff` is `cc-plugin-diff`'s) are built-ins too. */
const isBuiltin = (command: ListedCommand): boolean => command.source === 'builtin' || (command.plugin ?? '').startsWith('cc-plugin-')

/** A command as `$.command.list()` lists it. */
export interface ListedCommand {
  name: string
  source: string
  /** The plugin it comes from, on a `plugin` command. */
  plugin?: string
}

/**
 * The person's slash commands from the Inbox, for one session (`InboxLink`): which waiting messages start one
 * (`forDelivery`), the ones whose note turn went in (`hold`), matched to their turn as it starts (`turnStarted`, by
 * the `(msg_…)` the wake's header carries), and run when that turn ends (`turnEnded`).
 */
export class InboxSlashCommands {
  /** By message id. More than one when a hand-over got stuck and the next went in. */
  private readonly runs = new Map<string, { slash: InboxSlash; marker: string; turnId: string | null }>()

  /** `ended`: what became of message `id`'s command, for its thread. */
  constructor(
    private readonly host: Pick<Host, 'listCommands' | 'runCommand' | 'toast' | 'debug'>,
    private readonly ended: (id: string, slash: { name: string; ran: boolean }) => void,
  ) {}

  /**
   * The command a waiting message runs in this session, or null, for one delivery: `$.command.list` is read once, and
   * not at all in a session that cannot run commands.
   */
  async forDelivery(): Promise<(command: InboxReplyCommand) => InboxSlash | null> {
    if (!this.host.runCommand || !this.host.listCommands) return () => null
    const listed = await this.host.listCommands().catch(() => [])
    return ({ slash }) => (slash && isRunnable(slash.name, listed) ? slash : null)
  }

  /** The note turn of message `id` is going in: `slash` runs when that turn ends. */
  hold(id: string, slash: InboxSlash): void {
    this.runs.set(id, { slash, marker: `(${id})`, turnId: null })
  }

  /** No turn went in for `id` (a dropped or failed hand-over): nothing runs after it. */
  forget(id: string): void {
    this.runs.delete(id)
  }

  /** A main-loop turn started: a held command whose message it carries runs when it ends. */
  turnStarted(turnId: string, text: string): void {
    for (const run of this.runs.values()) if (run.turnId === null && text.includes(run.marker)) run.turnId = turnId
  }

  /** The session ends or its plugins reload: a command whose turn is still going never runs here, and its thread says so. */
  stop(): void {
    for (const [id, run] of [...this.runs]) {
      if (run.turnId === null) continue
      this.runs.delete(id)
      this.ended(id, { name: run.slash.name, ran: false })
    }
  }

  /** A main-loop turn ended: the command it announced runs, no longer held (`aborted`: a toast instead). */
  turnEnded(turnId: string, aborted: boolean): void {
    const entry = [...this.runs].find(([, held]) => held.turnId === turnId)
    if (!entry) return
    this.runs.delete(entry[0])
    this.run(entry[0], entry[1].slash, aborted)
  }

  /**
   * Run the command its turn announced, as if typed (the engine queues it for idle). Not awaited: this runs inside
   * `turn.complete`, and the command's own turn must not wait on that hook. A stopped turn or a refused command: a toast.
   */
  private run(id: string, slash: InboxSlash, aborted: boolean): void {
    if (aborted) {
      this.ended(id, { name: slash.name, ran: false })
      this.host.toast(`Plannotator Inbox: /${slash.name} did not run, because its turn was stopped. Send it again from the Inbox, or type it.`)
      return
    }
    if (!this.host.runCommand) return
    this.host.debug(`inbox: running /${slash.name}`)
    // Resolves as the command starts, not when its turn ends.
    void this.host.runCommand(slash.name, slash.args).then(
      () => this.ended(id, { name: slash.name, ran: true }),
      (error) => {
        this.ended(id, { name: slash.name, ran: false })
        this.host.toast(`Plannotator Inbox: /${slash.name} could not start (${error instanceof Error ? error.message : String(error)}).`)
      },
    )
  }
}

/**
 * Whether `name` is an allowed command of the session, by its exact name: a short name never runs a plugin's `x:name`,
 * and a built-in's name (a bundled skill's too: `/ship`, `/loop`) never runs, whoever else has it.
 */
function isRunnable(name: string, listed: readonly ListedCommand[]): boolean {
  const named = listed.filter((command) => command.name === name)
  return !named.some(isBuiltin) && named.some((command) => ALLOWED_SOURCES.includes(command.source))
}

/** `//name` at the head of the words, after the message they quote. */
const ESCAPED_RE = /^((?:>[^\n]*\n)*\n?)\/(?=\/[A-Za-z0-9][A-Za-z0-9_.:-]*(?:\s|$))/

/** `//name …`, the person's way to write `/name …` to the agent as words where commands run: one slash of it goes. */
export function withoutEscape(command: InboxReplyCommand): InboxReplyCommand {
  const wake = inboxWakeCommand(command)
  return ESCAPED_RE.test(wake.body) ? { ...wake, body: wake.body.replace(ESCAPED_RE, '$1') } : command
}

/** The command's wake: a one-line note in place of the person's words, then whatever else came with them. */
export function commandStartsWake(command: InboxReplyCommand, slash: InboxSlash): InboxReplyCommand {
  return { ...command, body: [commandStartsNote(slash.name), slash.body].filter(Boolean).join('\n\n') }
}

/** The note the wake turn carries in place of the person's command (clean-room tested: one line, no tool calls). */
function commandStartsNote(command: string): string {
  return `[Plannotator Inbox: the person's /${command} runs as a slash command right after this turn, as if they typed it. Reply with one line saying it starts; no tool calls, no Inbox message now.]`
}
