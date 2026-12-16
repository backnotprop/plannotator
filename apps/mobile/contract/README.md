# The phone contract

This folder is the reference a phone client of the Plannotator Inbox is built from: the door, the wire types, the words, the look and the flows, all taken from the window and its server. It holds data only. The guide is [`docs/agent-guides/mobile.md`](../../../docs/agent-guides/mobile.md).

`door.json`, `tokens.json`, `words.json` and `vectors/questions.json` are generated into [`packages/core/contract/`](../../../packages/core/contract/) instead, so they ship inside `@plannotator/core` for a phone client.

| File | Generated | How |
|---|---|---|
| `VERSION` | yes | `bun scripts/mobile/door.ts`, from the door's `DOOR_CONTRACT` |
| `door.json` | yes | `bun scripts/mobile/door.ts` |
| `schema/wire.schema.json` | yes | `bun scripts/mobile/schema.ts` |
| `tokens/tokens.json` | yes | `bun scripts/mobile/tokens.ts` |
| `words/words.json` | yes | `bun scripts/mobile/words.ts` |
| `flows/*.md` | no | One file per flow with numbered checks. |
| `fixtures/*.json` | no | Invented inputs for the conformance suites. |
| `vectors/*.json` | yes | `bun scripts/mobile/vectors.ts` and `bun scripts/mobile/vectors-stream.ts` |

Do not edit a generated file. Change its source in the product, or a generator in `scripts/mobile/`, then run `bun scripts/mobile/all.ts`. `bun scripts/mobile/check.ts` (the mobile-contract workflow, never a unit test) fails when a generated file is stale.
