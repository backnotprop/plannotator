/**
 * New message's held start (owner's decision 2026-11-30, approval "new-message-holds-old-claude-code"): Claude Code
 * that is too old for Plannotator's plugin would start a session that never answers, as its mod never loads. The
 * launch block says so in a `too_old` entry of `not_ready` with `held` (inbox-launch-claude.ts `available`). New
 * message alone offers that agent in To anyway, so the person who picks it reads why Start is held; every other
 * reader of the block (reviews, pull requests, routines) still sees it as not startable.
 */
import { useMemo } from 'react';
import type { InboxComposeLaunch, InboxLaunchHeld } from '@plannotator/core/inbox-types';
import type { MachineLaunchRead } from './model';

type HeldAgent = InboxComposeLaunch['agents'][number] & { held?: InboxLaunchHeld };

/** The block with each held agent among its agents (after the startable ones), carrying `held`; the same block when none is. */
export function withHeldStarts(block: InboxComposeLaunch | undefined): InboxComposeLaunch | undefined {
  const held = block?.not_ready?.filter((n) => n.held && !block.agents.some((a) => a.agent === n.agent)) ?? [];
  if (!block || held.length === 0) return block;
  const agents: HeldAgent[] = [...block.agents, ...held.map((n) => ({ agent: n.agent, name: n.name, held: n.held }))];
  return { ...block, agents };
}

/** Why Start is held for `agent` in that block (`withHeldStarts`), or null: it starts. */
export function heldStartOf(block: InboxComposeLaunch | undefined, agent: string): InboxLaunchHeld | null {
  return (block?.agents.find((a) => a.agent === agent) as HeldAgent | undefined)?.held ?? null;
}

/** This computer's sessions read with its held agents offered (`withHeldStarts`). */
export function useHeldStarts<M extends { launch?: InboxComposeLaunch }>(model: M | null): M | null {
  return useMemo(() => {
    const launch = withHeldStarts(model?.launch);
    return model && launch !== model.launch ? { ...model, launch } : model;
  }, [model]);
}

/** Each linked machine's last read with its held agents offered, so a start there is held the same way. */
export function useHeldReads<T extends { reads: ReadonlyMap<string, MachineLaunchRead> }>(there: T): T {
  const reads = useMemo(() => {
    let changed = false;
    const out = new Map<string, MachineLaunchRead>();
    for (const [id, read] of there.reads) {
      const launch = withHeldStarts(read.launch);
      changed ||= launch !== read.launch;
      out.set(id, launch === read.launch ? read : { ...read, launch });
    }
    return changed ? out : there.reads;
  }, [there.reads]);
  return reads === there.reads ? there : { ...there, reads };
}
