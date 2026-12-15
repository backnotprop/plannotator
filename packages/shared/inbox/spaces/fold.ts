/// <reference lib="es2023.array" />
/**
 * What the window takes from a space's contract: its state's and events' types, kinds and logos, browser-safe (no node:
 * import). The window folds nothing itself (the Inbox's read answers the folded `state`), so the contract's reducer and
 * its ES2023 array methods (`toSpliced`, `with`, `findLastIndex`: Safari 16, Chrome 110) never ship in the window; the
 * lib reference above is only for type-checking the contract's source, which `PlanState` brings into the program.
 */
export type { PlanState } from "@plannotator/contract/state";
export { spaceKinds, type SpaceKind } from "@plannotator/contract/kinds";
export type { Recorded, Event } from "@plannotator/contract/events";
export type { Actor } from "@plannotator/contract/people";
export { agentLogo } from "@plannotator/contract/logos";
