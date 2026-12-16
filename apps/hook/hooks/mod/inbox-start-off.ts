import { inboxStartsOff } from './inbox-contract'
import { inboxOffState } from './inbox-off-state'

interface StartOff {
  read: boolean
  silent: boolean
}

const KEY = Symbol.for('plannotator.mod.inboxStartOff')

function startOff(): StartOff {
  const holder = globalThis as Record<symbol, unknown>
  const known = holder[KEY] as StartOff | undefined
  if (known && typeof known === 'object' && typeof known.read === 'boolean') return known
  const fresh: StartOff = { read: false, silent: false }
  holder[KEY] = fresh
  return fresh
}

export function readInboxStartOff(value: unknown): void {
  const state = startOff()
  if (state.read) return
  state.read = true
  if (!inboxStartsOff(value)) return
  state.silent = true
  inboxOffState().off = true
}

export function inboxSilent(): boolean {
  return startOff().silent && inboxOffState().off
}

export function endInboxSilence(): void {
  startOff().silent = false
}
