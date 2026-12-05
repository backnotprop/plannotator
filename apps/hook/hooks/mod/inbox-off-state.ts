export interface InboxOffState {
  off: boolean
  owed: string | null
  told: Set<string>
}

const KEY = Symbol.for('plannotator.mod.inboxOff')

export function inboxOffState(): InboxOffState {
  const holder = globalThis as Record<symbol, unknown>
  const known = holder[KEY] as InboxOffState | undefined
  if (known && typeof known === 'object' && known.told instanceof Set) return known
  const fresh: InboxOffState = { off: false, owed: null, told: new Set<string>() }
  holder[KEY] = fresh
  return fresh
}
