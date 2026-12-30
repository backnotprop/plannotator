/**
 * The person's switches on a plan's key decisions (plan/PlanDecisions.tsx), kept as a draft until a Start or Send back
 * carries them: in the thread's comment drafts, one key per plan message (`plan-switch:<message id>`), as decision
 * mode keeps an action item's reason (decisions/reasonDrafts.ts `commentDrafts`): nothing lists or sends that draft,
 * it reads back after a reload and on any window of this Inbox, and a linked computer's thread keeps it on this Inbox.
 *
 * Read once when the card shows while the plan waits (a switch made meanwhile wins); each switch writes the whole set
 * (the last click stands, as for picks). Once the plan is answered the draft is emptied: the answer holds the switches.
 */
import { useEffect, useRef, useState } from 'react';
import type { ParsedInboxPlan } from '@plannotator/core/inbox-actions';
import { commentDrafts, type ReasonStore } from '../decisions/reasonDrafts';
import { NO_SWITCHES, planChanges, planSwitchesText, readPlanSwitches, type PlanSwitches } from '@plannotator/ui/components/plan-card/planDecisionsModel';
import type { PlanDecisionSwitch, PlanSendMark } from './planShare';

/** The comment-draft key of a plan's switches. */
export const planSwitchKey = (messageId: string) => `plan-switch:${messageId}`;

let store: Pick<ReasonStore, 'read' | 'write'> = commentDrafts;

/**
 * One plan's draft writes go one after another, each with the set as it was when clicked, so the last click always
 * lands last (as decisions/reasonDrafts.ts chains a reason's writes): a quick Use this instead then Switch back never
 * leaves the switch in the draft for a reload to read back.
 */
const chains = new Map<string, Promise<void>>();
function writeInOrder(threadId: string, key: string, text: string): void {
  const next = (chains.get(key) ?? Promise.resolve()).then(() => store.write(threadId, key, text, false).catch(() => {}));
  chains.set(key, next);
  void next.then(() => {
    if (chains.get(key) === next) chains.delete(key);
  });
}

/**
 * The switches each card shows now, by plan message, as a press carries them: a press held while the recipient list
 * or the route choice it opened is up goes with the switches as they are at its Send (usePlanThread `markOf`).
 */
const shown = new Map<string, PlanDecisionSwitch[]>();

/** A press as its Send carries it: the plan card's switches as they are now (none: no `decisions`). */
export function planMarkNow(mark: PlanSendMark): PlanSendMark {
  if (!shown.has(mark.message_id)) return mark;
  const { decisions: _old, ...rest } = mark;
  const now = shown.get(mark.message_id)!;
  return now.length > 0 ? { ...rest, decisions: now } : rest;
}

/** Tests only: another store for the switches; returns the restore. */
export function setPlanSwitchStore(next: Pick<ReasonStore, 'read' | 'write'>): () => void {
  const before = store;
  store = next;
  return () => {
    store = before;
  };
}

/**
 * One plan's switches. `waiting`: the plan is open and this card can answer it (a read-only card neither reads nor
 * writes). `answered`: the plan was started or sent back; a draft this card held is emptied then.
 */
export function usePlanSwitches(threadId: string, messageId: string, plan: ParsedInboxPlan, waiting: boolean, answered: boolean): { switches: PlanSwitches; set: (key: number, to: string | null) => void } {
  const [switches, setSwitches] = useState<PlanSwitches>(NO_SWITCHES);
  const touched = useRef(false);
  const held = useRef(false);
  const has = !!plan.decisions?.length;
  useEffect(() => {
    if (!has || !waiting) return;
    let gone = false;
    store.read(threadId, planSwitchKey(messageId)).then(
      (text) => {
        if (gone || touched.current) return;
        const read = readPlanSwitches(plan, text);
        held.current = read.size > 0;
        setSwitches(read);
      },
      () => {},
    );
    return () => {
      gone = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadId, messageId, has, waiting]);
  useEffect(() => {
    if (!answered || !held.current) return;
    held.current = false;
    setSwitches(NO_SWITCHES);
    writeInOrder(threadId, planSwitchKey(messageId), '');
  }, [answered, threadId, messageId]);
  // What a press made now carries (planMarkNow), kept while the plan waits.
  useEffect(() => {
    if (!waiting) {
      shown.delete(messageId);
      return;
    }
    shown.set(messageId, planChanges(plan.decisions, switches));
  }, [waiting, messageId, plan, switches]);
  const set = (key: number, to: string | null) => {
    touched.current = true;
    const next = new Map(switches);
    if (to === null) next.delete(key);
    else next.set(key, to);
    held.current = true;
    setSwitches(next);
    writeInOrder(threadId, planSwitchKey(messageId), planSwitchesText(next));
  };
  return { switches, set };
}
