/**
 * Tests only: the line of one-time dialogs as it was before 2026-12-08, with the Board's and Routines' offers shown
 * (`BOARD_ROUTINES_OFFERS_SHOWN` is false since then: the owner, "Stop showing the intros; people turn them on in
 * Settings"), and with Bro mode's offer shown (`BRO_OFFER_SHOWN` is false since then too: the writing style replaced
 * Bro mode). The line's own rules (order, gap, patience, retirement, tenure) are still those of every other dialog,
 * and the tests that guard them use these offers as their examples, so they read this table. Each function is the
 * one in reveals.ts with `AS_BEFORE` as its default table.
 */
import * as line from "./reveals";
import type { RevealEntry, RevealId, RevealState } from "./reveals";

export const AS_BEFORE: readonly RevealEntry[] = line.revealsWithShown({ board: true, routines: true, bro: true });

export const revealNext = (state: RevealState, now: Date, table: readonly RevealEntry[] = AS_BEFORE) => line.revealNext(state, now, table);
export const revealMayClaim = (id: RevealId, state: RevealState, now: Date, table: readonly RevealEntry[] = AS_BEFORE) => line.revealMayClaim(id, state, now, table);
export const revealAhead = (state: RevealState, now: Date, table: readonly RevealEntry[] = AS_BEFORE) => line.revealAhead(state, now, table);
export const revealAsideNow = (state: RevealState, now: Date, table: readonly RevealEntry[] = AS_BEFORE) => line.revealAsideNow(state, now, table);
export const revealAgainAt = (state: RevealState, now: Date, table: readonly RevealEntry[] = AS_BEFORE) => line.revealAgainAt(state, now, table);
export const revealWaitStarts = (state: RevealState, now: Date, table: readonly RevealEntry[] = AS_BEFORE) => line.revealWaitStarts(state, now, table);
export const revealNotNowAllowed = (id: unknown, table: readonly RevealEntry[] = AS_BEFORE): id is RevealId => line.revealNotNowAllowed(id, table);
