import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { withContract } from '../../../../scripts/sync-mod-contract'

// The mod cannot import packages/shared, so inbox-contract.ts is a copy of the
// Inbox connection contract. The failure this guards: the two drift, and the
// mod builds a plannotator_inbox tool, polls a route or words a wake that the
// Inbox server and the other connections no longer share.
describe('Inbox connection contract copy', () => {
  test('the contract section is byte for byte the shared one', () => {
    const contract = (path: string) => {
      const text = readFileSync(path, 'utf8')
      const start = text.indexOf('// --- CONTRACT')
      expect(start).toBeGreaterThan(-1)
      return text.slice(start)
    }
    const shared = contract(join(import.meta.dir, '..', '..', '..', '..', 'packages', 'shared', 'inbox', 'connection.ts'))
    const mine = contract(join(import.meta.dir, 'inbox-contract.ts'))
    expect(mine, 'inbox-contract.ts is stale: run `bun scripts/regen.ts`').toBe(shared)
  })

  test('the generator writes the shared section under the copy\'s own header', () => {
    const copy = '/** the copy */\n// --- CONTRACT ---\nexport const A = 1\n'
    const shared = 'import x from "y"\n// --- CONTRACT ---\nexport const A = 2\nexport const B = 3\n'
    expect(withContract(copy, shared)).toBe('/** the copy */\n// --- CONTRACT ---\nexport const A = 2\nexport const B = 3\n')
  })
})
