/**
 * The session's turns as the mod sees them (`turn.start` / `turn.step` /
 * `turn.complete`), and the one "Ask this session" question that may be
 * running as a turn of its own.
 *
 * A question is submitted with `$.prompt.submit`, which waits for the session
 * to be idle; the turn that starts with its text is the question's turn. Its
 * streamed text goes back to Plannotator as deltas and its final answer as
 * `done`. A question cancelled while still queued is confirmed at once and its
 * turn is aborted the moment it starts.
 *
 * Take-over: a prompt a PERSON put into the question's turn while it ran
 * (`prompt.submit` carrying that turn's id, from an origin in
 * TAKEOVER_ORIGINS) makes the rest of the turn theirs. Streaming stops when
 * the prompt reaches the mod's hook (`onPromptSubmitting`, before the hooks
 * beneath run), and the take-over is confirmed once it entered
 * (`onPromptEntered`); a prompt a hook beneath dropped releases the hold
 * (`onPromptDropped`). The step in flight was requested before their prompt
 * existed, so what it says is still the question's answer: it is held and
 * released when the ask settles. The ask settles at the turn's next step (the
 * engine folds a prompt typed mid-turn into the next model request, so from
 * there on the output answers THEM): as `done` when the response before it
 * ended the answer (`end_turn`, no tool call) with text shown, else as `taken_over` with the
 * note. When the turn ends first (their prompt then runs as a turn of its
 * own), it settles with the turn's answer as `done`. Either way Plannotator
 * never aborts that turn again: a Stop only closes the question, and
 * "Interrupt and ask now" refuses.
 */

export interface AskSink {
  delta(text: string): void
  tool(name: string): void
  done(answer: string): void
  error(code: AskErrorCode, message?: string): void
}

export type AskErrorCode = 'busy' | 'blocked' | 'gone' | 'aborted' | 'failed' | 'taken_over'

/**
 * Sent with `taken_over`, so a server older than that code still shows why the
 * answer stopped. Same texts as `SESSION_ASK_TAKEN_OVER_BY_PERSON_TEXT` and
 * `SESSION_ASK_TAKEN_OVER_TEXT` in packages/ai/session-bridge.ts (a hooks
 * module imports only its own files; turns.test.ts holds them equal).
 */
export const TAKEN_OVER_BY_PERSON_TEXT =
  'You typed into this session while it was answering, so the rest of the reply went to your prompt.'
export const TAKEN_OVER_TEXT =
  'Another message entered this session while it was answering, so the rest of the reply went to that message.'

/** What `prompt.submit` reported for a prompt that entered the session. */
export interface EnteredPrompt {
  text: string
  /** Its origin is this plugin. */
  fromUs: boolean
  /** The turn it was typed over or delivered into (`e.turnId`); absent when the session was idle. */
  turnId?: string
  /** `origin.kind` (`composer`, `task-notification`, `plugin`, ...). */
  originKind?: string
}

/**
 * Origins whose prompt, delivered into a running turn, takes that turn over:
 * something a person (or another person-driven session) says that the model
 * must now answer. An allowlist, so an origin the engine adds later, or one
 * that is the agent's own work, takes nothing over:
 * - `composer`: the person's Enter in the terminal. `bridge`: the person
 *   through Remote Control. `slack-ping`: the session's owner from Slack.
 *   `channel`: a message an MCP channel relays (Slack, Telegram), a person on
 *   the other end.
 * Not listed, so never a take-over: `peer` (another Claude session's message:
 * the owner's call is that losing the reviewer's answer is worse than a peer's
 * reply streaming into the panel), `task-notification` and
 * `peer-send-message` (notifications framed for the agent: a background task
 * or another session's SendMessage finishing), `scheduled-trigger`,
 * `observer`, `observer-activity`, `coordinator`, `projects-relay`,
 * `auto-continuation`, `unclassified` (the engine's idle notices and delivery
 * receipts), `sdk`, `plugin` (a plugin's prompt runs once idle and carries no
 * turn id).
 */
const TAKEOVER_ORIGINS: ReadonlySet<string> = new Set(['composer', 'bridge', 'slack-ping', 'channel'])
/**
 * `origin.kind` of a prompt another plugin submitted (`$.prompt.submit`). This
 * plugin's own prompts carry it too, but the engine never raises our hooks for
 * them, and `fromUs` drops the rest before they are recorded.
 */
const OTHER_PLUGIN_ORIGIN = 'plugin'
/** Of those, the person typing into this session: the note says "You typed". */
const PERSON_ORIGINS: ReadonlySet<string> = new Set(['composer', 'bridge'])

/** The turn a prompt would take over, or null. */
function takeoverTurn(prompt: Omit<EnteredPrompt, 'text'>): string | null {
  if (prompt.fromUs || !prompt.turnId || !prompt.originKind) return null
  return TAKEOVER_ORIGINS.has(prompt.originKind) ? prompt.turnId : null
}

/**
 * A question's `$.prompt.submit` that the engine may still hold. A pending submit
 * can't be withdrawn, so its turn is aborted when it starts unless a live question
 * owns it, by whichever tracker holds this then (the one it was asked in, or the
 * next session's after `/clear` or a resume: `PlannotatorMod.carryQueued`).
 * The submit settling bounds it, so a prompt the engine never runs can't
 * shadow the same words asked again: rejected, it never runs and is
 * forgotten at once; resolved, the engine took it, so its turn has started by
 * the end of any turn that started after that, and it is forgotten then (never
 * at the end of the turn it waited behind: the engine may resolve the submit
 * before that turn's `turn.complete` hook runs). A prompt the engine drops
 * without ever settling its submit stays armed: the same words asked again
 * would have their turn aborted (no engine is known to do this).
 */
export class QueuedPrompt {
  state: 'waiting' | 'taken' | 'failed' = 'waiting'
  /** `mainTurnStarts` when the submit resolved. */
  takenAt = 0
  constructor(readonly text: string) {}

  follow(submit: Promise<unknown>): void {
    submit.then(
      () => {
        if (this.state !== 'waiting') return
        this.state = 'taken'
        this.takenAt = mainTurnStarts
      },
      () => {
        this.state = 'failed'
      },
    )
  }
}

/**
 * Main-loop turn starts seen by any tracker in this process: orders a prompt's
 * taking against the turns (one process, so it spans the trackers of every session it moved through).
 */
let mainTurnStarts = 0

/** Prompts to drop kept at most (each is a question nobody owns any more). */
const MAX_DROPS = 16

interface ActiveAsk {
  askId: string
  text: string
  /** Its submit, while its turn has not started. */
  prompt: QueuedPrompt
  sink: AskSink
  turnId: string | null
  cancelled: boolean
  finished: boolean
  /** Someone else's prompt entered this turn: nothing more is streamed. */
  takenOver: boolean
  /** The take-over came from the person typing (note wording). */
  byPerson: boolean
  /** Prompts on their way into this turn (between our prompt.submit hook and next(e) resolving). */
  pending: number
  /** Output held while a prompt is pending or after a take-over, released when it settles. */
  held: { kind: 'text' | 'tool'; value: string }[]
  /** Text sent to Plannotator so far. */
  streamed: string
  /** How the turn's last finished model response stopped (`end_turn`: the answer was complete). */
  lastStop: string | null
}

export class TurnTracker {
  /** The main-loop turn running now, if any. */
  runningTurnId: string | null = null
  private ask: ActiveAsk | null = null
  /**
   * Questions no live ask owns whose prompts may still wait in the engine (one
   * cancelled while queued, or carried from another session): each one's turn
   * is aborted when it starts.
   */
  private drops: QueuedPrompt[] = []
  /** The running main turns' start numbers (`mainTurnStarts`), as this tracker saw them start. */
  private startedAt = new Map<string, number>()
  /**
   * Prompts that entered the session from anyone but this plugin (the user's
   * Enter, a notification, another plugin), as `prompt.submit` saw them. The
   * engine never raises our own hooks for a prompt our code submitted, so the
   * hook only ever reports these; and when it does see one of ours (origin
   * plugin `plannotator`) it is not recorded. A turn whose text IS one of these
   * prompts is that prompt's turn, never the question's, whatever it says: a
   * prompt the user typed can neither be streamed to Plannotator nor aborted
   * by a cancel.
   */
  private foreign: { text: string; originKind?: string }[] = []
  /** Turns that started as a question's and were taken over: Plannotator never aborts them. */
  private takenOverTurns = new Set<string>()
  /**
   * Main turns another plugin's prompt started (or was delivered into): that
   * plugin may be reading the turn's answer as the answer to its own message,
   * so Plannotator never puts anything into them and never aborts them.
   * Known only from `prompt.submit` (origin `plugin`, not this plugin's name);
   * a turn nothing attributes to another plugin is treated as today.
   */
  private otherPluginTurns = new Set<string>()
  /** Main turns a prompt someone else submitted started (`prompt.submit` saw it, `fromUs: false`): never an Inbox wake's. */
  private foreignTurns = new Set<string>()
  /** Main turns this mod aborts itself (a cancelled question's, a dropped prompt's): their end is not the person's stop. */
  private abortedHere = new Set<string>()

  /**
   * A prompt reached the mod's prompt.submit hook, before the hooks beneath it
   * run: when it would take the question's turn over, stop streaming now, so a
   * slow hook beneath cannot let more of the turn through.
   */
  onPromptSubmitting(prompt: Omit<EnteredPrompt, 'text'>): void {
    const ask = this.askOn(takeoverTurn(prompt))
    if (ask) ask.pending += 1
  }

  /** A prompt entered (prompt.submit resolved with it). */
  onPromptEntered(prompt: EnteredPrompt): void {
    if (prompt.fromUs) return
    const value = prompt.text.trim()
    if (value) {
      this.foreign.push({ text: value, ...(prompt.originKind ? { originKind: prompt.originKind } : {}) })
      if (this.foreign.length > 16) this.foreign.shift()
    }
    // Another plugin's prompt delivered into a running turn makes that turn partly its own.
    if (prompt.turnId && prompt.originKind === OTHER_PLUGIN_ORIGIN) this.otherPluginTurns.add(prompt.turnId)
    const ask = this.askOn(takeoverTurn(prompt))
    if (!ask) return
    if (ask.pending > 0) ask.pending -= 1
    if (ask.takenOver) return
    ask.takenOver = true
    ask.byPerson = !!prompt.originKind && PERSON_ORIGINS.has(prompt.originKind)
    this.takenOverTurns.add(ask.turnId!)
  }

  /** A prompt announced by onPromptSubmitting did not enter (a hook beneath dropped it). */
  onPromptDropped(prompt: Omit<EnteredPrompt, 'text'>): void {
    const ask = this.askOn(takeoverTurn(prompt))
    if (!ask || ask.pending === 0) return
    ask.pending -= 1
    if (!ask.takenOver && ask.pending === 0) this.releaseHeld(ask)
  }

  /** The unfinished question running as `turnId`, if any. */
  private askOn(turnId: string | null): ActiveAsk | null {
    const ask = this.ask
    return turnId && ask && !ask.finished && ask.turnId === turnId ? ask : null
  }

  private holding(ask: ActiveAsk): boolean {
    return ask.takenOver || ask.pending > 0
  }

  /** The prompt someone else submitted that this turn runs (consumed), or null. */
  private takeForeign(turnText: string): { text: string; originKind?: string } | null {
    const value = turnText.trim()
    // Another plugin's prompt reaches turn.start inside the engine's frame
    // ("The <name> plugin sent a message: ..."), while prompt.submit saw it bare.
    const unframed = value.replace(PLUGIN_FRAME, '').trim()
    const find = (text: string) => this.foreign.findLastIndex((entry) => entry.text === text)
    let index = find(value)
    if (index < 0 && unframed !== value) index = find(unframed)
    if (index < 0) return null
    return this.foreign.splice(index, 1)[0]!
  }

  /**
   * Whether another plugin's prompt started `turnId` (or entered it): its
   * answer may be that plugin's, so Send now never goes into it and an
   * interrupt never aborts it.
   */
  isOtherPluginTurn(turnId: string): boolean {
    return this.otherPluginTurns.has(turnId)
  }

  /**
   * Whether a turn started as a question's and is now someone else's (or a
   * person's prompt is on its way into it): Plannotator never aborts it.
   */
  isTakenOver(turnId: string): boolean {
    return this.takenOverTurns.has(turnId) || (this.askOn(turnId)?.pending ?? 0) > 0
  }

  /** The turn running now (main loop), or null. */
  get runningTurn(): string | null {
    return this.runningTurnId
  }

  get busy(): boolean {
    return this.runningTurnId !== null || (this.ask !== null && !this.ask.finished)
  }

  get askInFlight(): boolean {
    return this.ask !== null && !this.ask.finished
  }

  /** Register a question about to be submitted. False when one is already in flight. */
  beginAsk(askId: string, text: string, sink: AskSink): boolean {
    if (this.askInFlight) return false
    this.ask = {
      askId,
      text,
      prompt: new QueuedPrompt(text),
      sink,
      turnId: null,
      cancelled: false,
      finished: false,
      takenOver: false,
      byPerson: false,
      pending: 0,
      held: [],
      streamed: '',
      lastStop: null,
    }
    return true
  }

  /** `askId`'s `$.prompt.submit`, so its prompt is forgotten once the engine settles it. */
  followSubmit(askId: string, submit: Promise<unknown>): void {
    if (this.ask?.askId === askId) this.ask.prompt.follow(submit)
  }

  /**
   * Every question prompt that may still wait in the engine, which can't withdraw
   * it: a live question whose turn has not started, and those already
   * to be dropped (cancelled while queued, or carried here from an earlier session).
   */
  queuedPrompts(): QueuedPrompt[] {
    this.prune('failed')
    const ask = this.ask
    const live = ask && !ask.finished && ask.turnId === null && !this.drops.includes(ask.prompt) ? [ask.prompt] : []
    return [...this.drops, ...live]
  }

  /**
   * Another instance's queued prompts (`/clear` or a resume moved the process to
   * another session under them): each one's turn is aborted when it starts, as
   * a cancelled queued question's is. Those already held here are kept.
   */
  dropQueued(prompts: readonly QueuedPrompt[]): void {
    for (const prompt of prompts) this.addDrop(prompt)
  }

  private addDrop(prompt: QueuedPrompt): void {
    if (prompt.state === 'failed' || this.drops.includes(prompt)) return
    this.drops.push(prompt)
    if (this.drops.length > MAX_DROPS) this.drops.shift()
  }

  private prune(...states: QueuedPrompt['state'][]): void {
    this.drops = this.drops.filter((prompt) => !states.includes(prompt.state))
  }

  isActiveAsk(askId: string): boolean {
    return this.ask?.askId === askId && !this.ask.finished
  }

  /** A turn started. Returns the turn to abort at once (a cancelled question's). */
  onTurnStart(turnId: string, text: string): string | null {
    this.runningTurnId = turnId
    mainTurnStarts += 1
    this.startedAt.set(turnId, mainTurnStarts)
    if (this.startedAt.size > MAX_DROPS) this.startedAt.delete(this.startedAt.keys().next().value!)
    const foreign = this.takeForeign(text)
    if (foreign) {
      if (foreign.originKind === OTHER_PLUGIN_ORIGIN) this.otherPluginTurns.add(turnId)
      this.foreignTurns.add(turnId)
      if (this.foreignTurns.size > MAX_DROPS) this.foreignTurns.delete(this.foreignTurns.keys().next().value!)
      return null
    }
    this.prune('failed')
    // The engine runs prompts in order, so a dropped prompt of the same words runs before a new ask's.
    const drop = this.drops.findIndex((prompt) => sameQuestion(text, prompt.text))
    if (drop >= 0) {
      this.drops.splice(drop, 1)
      return this.abortHere(turnId)
    }
    const ask = this.ask
    if (ask && !ask.finished && ask.turnId === null && sameQuestion(text, ask.text)) {
      ask.turnId = turnId
    }
    return null
  }

  private abortHere(turnId: string): string {
    this.abortedHere.add(turnId)
    if (this.abortedHere.size > MAX_DROPS) this.abortedHere.delete(this.abortedHere.keys().next().value!)
    return turnId
  }

  /** Whether this mod aborted `turnId` itself (until the turn ends). */
  abortedByMod(turnId: string): boolean {
    return this.abortedHere.has(turnId)
  }

  /**
   * Whether `turnId` is a main turn of the mod's own that is no question's: no prompt someone else submitted started
   * it, and the mod does not abort it. An Inbox wake's turn is one (inbox-taken-wake.ts).
   */
  isOwnPlainTurn(turnId: string): boolean {
    return !this.foreignTurns.has(turnId) && !this.ownsTurn(turnId) && !this.abortedHere.has(turnId)
  }

  ownsTurn(turnId: string): boolean {
    return !!this.ask && !this.ask.finished && this.ask.turnId === turnId
  }

  onText(turnId: string, text: string): void {
    const ask = this.ask
    if (!ask || !this.ownsTurn(turnId) || !text) return
    if (this.holding(ask)) ask.held.push({ kind: 'text', value: text })
    else this.forward(ask, text)
  }

  onTool(turnId: string, name: string): void {
    const ask = this.ask
    if (!ask || !this.ownsTurn(turnId) || !name) return
    if (this.holding(ask)) ask.held.push({ kind: 'tool', value: name })
    else ask.sink.tool(name)
  }

  /**
   * A model request of `turnId` is about to go out (turn.step). After a
   * take-over it carries the other prompt, so the question settles here.
   */
  onStep(turnId: string): void {
    const ask = this.askOn(turnId)
    if (!ask) return
    const lastStop = ask.lastStop
    ask.lastStop = null
    if (!ask.takenOver) return
    ask.finished = true
    this.releaseHeld(ask)
    // The response before this request ended the answer (no tool call): the
    // engine runs on only for their prompt, and the question was answered whole.
    // A thinking-only final response streamed nothing: an empty `done` would
    // show nothing at all, so that case reads as taken over (as on Pi / OpenCode).
    if (lastStop === 'end_turn' && ask.streamed.trim()) ask.sink.done(ask.streamed)
    else ask.sink.error('taken_over', ask.byPerson ? TAKEN_OVER_BY_PERSON_TEXT : TAKEN_OVER_TEXT)
  }

  /** A model response of `turnId` finished (the turn.step `stop` chunk). */
  onStepStop(turnId: string, stopReason: string | null): void {
    const ask = this.askOn(turnId)
    if (ask) ask.lastStop = stopReason
  }

  onTurnComplete(turnId: string, answer: string, aborted: boolean): void {
    if (this.runningTurnId === turnId) this.runningTurnId = null
    this.abortedHere.delete(turnId)
    this.takenOverTurns.delete(turnId)
    this.otherPluginTurns.delete(turnId)
    this.foreignTurns.delete(turnId)
    // A prompt the engine took before this turn STARTED has had its turn start: one still held never runs.
    // A turn this tracker never saw start (it began before a /clear) proves nothing.
    const started = this.startedAt.get(turnId)
    this.startedAt.delete(turnId)
    this.prune('failed')
    if (started !== undefined) this.drops = this.drops.filter((prompt) => !(prompt.state === 'taken' && prompt.takenAt < started))
    const ask = this.ask
    if (!ask || ask.finished || ask.turnId !== turnId) return
    ask.finished = true
    if (ask.takenOver) {
      // No step ran after the other prompt entered: everything the turn said
      // answered the question (their prompt runs as a turn of its own).
      this.releaseHeld(ask)
      if (aborted || !answer.trim()) ask.sink.error('taken_over', ask.byPerson ? TAKEN_OVER_BY_PERSON_TEXT : TAKEN_OVER_TEXT)
      else ask.sink.done(answer)
      return
    }
    // A prompt still on its way never entered this turn: what was held is the answer.
    this.releaseHeld(ask)
    if (aborted || ask.cancelled) ask.sink.error('aborted')
    else if (answer.trim()) ask.sink.done(answer)
    else ask.sink.error('failed', 'Claude finished the turn without a text answer.')
  }

  private releaseHeld(ask: ActiveAsk): void {
    const held = ask.held
    ask.held = []
    for (const item of held) {
      if (item.kind === 'text') this.forward(ask, item.value)
      else ask.sink.tool(item.value)
    }
  }

  private forward(ask: ActiveAsk, text: string): void {
    ask.streamed += text
    ask.sink.delta(text)
  }

  /**
   * Cancel OUR question. Returns the turn id to abort when its turn is
   * running; a question still queued is dropped when its turn starts.
   */
  cancelAsk(askId: string): string | null {
    const ask = this.ask
    if (!ask || ask.askId !== askId || ask.finished) return null
    ask.cancelled = true
    if (ask.takenOver || ask.pending > 0 || (ask.turnId !== null && this.otherPluginTurns.has(ask.turnId))) {
      // The turn carries someone else's prompt now (or is about to), or another plugin's prompt joined it
      // (that plugin may be waiting on the turn's answer): close the question, never the turn.
      ask.finished = true
      ask.held = []
      ask.sink.error('aborted')
      return null
    }
    if (ask.turnId) return this.abortHere(ask.turnId)
    // Still queued behind another turn: confirm now, abort its turn when it starts.
    ask.finished = true
    this.addDrop(ask.prompt)
    ask.sink.error('aborted')
    return null
  }

  /** The submit failed: the question never reached the session. */
  failAsk(askId: string, message: string): void {
    const ask = this.ask
    if (!ask || ask.askId !== askId || ask.finished) return
    ask.finished = true
    ask.sink.error('failed', message)
  }
}

/** The engine's frame around a plugin's prompt at turn.start. */
const PLUGIN_FRAME = /^The [^\n]{1,200}? plugin sent a message:\s*/

/**
 * Whether a turn's text is our question. The engine may wrap a plugin's
 * prompt in a "sent a message" frame, expand pastes or trim, so the question's
 * first and last lines are what identify it.
 */
export function sameQuestion(turnText: string, askText: string): boolean {
  const turn = turnText.trim()
  const ask = askText.trim()
  if (!ask) return false
  if (turn.includes(ask)) return true
  const firstLine = ask.split('\n', 1)[0] ?? ''
  const lastLine = ask.slice(ask.lastIndexOf('\n') + 1)
  return firstLine.length > 0 && turn.includes(firstLine) && turn.includes(lastLine)
}
