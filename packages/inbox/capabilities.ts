/**
 * A capability switch saved here or in another window (`event: capabilities`, approval "inbox-thread-steps"): the
 * settings this window holds take each switch the frame names, and only those. The Board too (review of #2598,
 * finding 4: the owner's rule that settings sync everywhere), so a Board turned on in one window shows its sidebar
 * row in every other one (the phone, another tab) without a reload. Thread panes too
 * (`split_view`, Settings → General → Appearance): every window, the one that saved it included, turns them on or off.
 * Decision mode too (`decision_mode`, named while it is off and by the save that changed it): every window's Decide
 * row comes or goes at once; the frame carries only `on`, so what the settings read said of the environment stays.
 */
import type { Dispatch, SetStateAction } from 'react';
import { INBOX_CAPABILITY_EXPERIMENTAL_KEYS } from '@plannotator/core/inbox-types';
import { reloadSkillCatalog } from '@plannotator/ui/utils/skillCatalog';
import type { InboxEventHandlers, InboxExperimentalSettings, SettingsModel } from './api';

/** The switches of Settings → Capabilities → Experimental that a row turns (`POST /api/inbox/settings` `{ experimental: { <name> } }`). */
export type ExperimentalSwitch = 'grid' | 'swarm' | 'thread_pane' | 'coordinator' | 'assistant' | 'super' | 'accounts';

// Follow the same release boundary as the shared switch. While Several accounts is experimental,
// only its existing Settings row can opt in. A forced setting is never a working switch.
export function canOfferClaudeUsage(setting?: InboxExperimentalSettings['accounts']) {
  return setting?.env === null && !setting.on && !INBOX_CAPABILITY_EXPERIMENTAL_KEYS.includes('accounts');
}

export type InboxCapabilities = Parameters<NonNullable<InboxEventHandlers['onCapabilities']>>[0];

type CapabilitySettings = Pick<SettingsModel, 'board' | 'decision_mode' | 'steps' | 'float_drafts' | 'mark_read_warning' | 'code_review' | 'full_inbox' | 'system' | 'chapter_diagrams' | 'scheduled_threads' | 'experimental' | 'canvas'>;

/**
 * A frame's `experimental` (Decision mode, Grid, Swarm and Work and decisions), which it carries only when one of them was the change: saved
 * in another window, or a linked computer's flip taken here (one set of capabilities, inbox-capability-set.ts in the
 * server). Read by name; anything else is none.
 */
export function experimentalOfFrame(value: unknown): InboxExperimentalSettings | undefined {
  const v = value && typeof value === 'object' ? (value as { decision_mode?: unknown; grid?: unknown; swarm?: unknown; thread_pane?: unknown; coordinator?: unknown; assistant?: unknown; super?: unknown; accounts?: unknown }) : null;
  const one = (s: unknown) => {
    const x = s && typeof s === 'object' ? (s as { on?: unknown; env?: unknown }) : null;
    return x && typeof x.on === 'boolean' ? { on: x.on, env: typeof x.env === 'boolean' ? x.env : null } : null;
  };
  const decisionMode = one(v?.decision_mode);
  if (!decisionMode) return undefined;
  const grid = one(v?.grid);
  const swarm = one(v?.swarm);
  const threadPane = one(v?.thread_pane);
  // The `coordinator` switch: carried on or off; an older Inbox carried it only while on, so a frame without it is off here.
  const coordinator = one(v?.coordinator);
  // The Inbox assistant's switch (assistant/AssistantSwitchRow.tsx): absent, it is off here.
  const assistant = one(v?.assistant);
  // Super threads' switch (super/SuperSwitchRow.tsx): without it here, a save's own frame would turn them off again.
  const superThreads = one(v?.super);
  const accounts = one(v?.accounts);
  return { decision_mode: decisionMode, ...(grid ? { grid } : {}), ...(swarm ? { swarm } : {}), ...(threadPane ? { thread_pane: threadPane } : {}), ...(coordinator ? { coordinator } : {}), ...(assistant ? { assistant } : {}), ...(superThreads ? { super: superThreads } : {}), ...(accounts ? { accounts } : {}) };
}

/** True when the frame names any switch (an empty one: the window reads the settings again instead). */
export function namesCapability(capabilities: InboxCapabilities): boolean {
  return Boolean(capabilities.board || capabilities.decision_mode || capabilities.steps || capabilities.float_drafts || capabilities.mark_read_warning || capabilities.straight_in || capabilities.split_view || capabilities.thread_ticks || capabilities.code_review || capabilities.full_inbox || capabilities.system || capabilities.chapter_diagrams || capabilities.scheduled_threads || capabilities.experimental || capabilities.canvas);
}

export function withCapabilities<S extends CapabilitySettings>(current: S, capabilities: InboxCapabilities): S {
  const { board, decision_mode: decisionMode, steps, float_drafts: floatDrafts, mark_read_warning: markReadWarning, straight_in: straightIn, split_view: splitView, thread_ticks: threadTicks, code_review: codeReview, full_inbox: fullInbox, system, chapter_diagrams: chapterDiagrams, scheduled_threads: scheduled, experimental, canvas } = capabilities;
  return { ...current, ...(board ? { board } : {}), ...(decisionMode ? { decision_mode: { ...current.decision_mode, ...decisionMode } } : {}), ...(steps ? { steps } : {}),...(floatDrafts ? { float_drafts: floatDrafts } : {}), ...(markReadWarning ? { mark_read_warning: markReadWarning } : {}), ...(straightIn ? { straight_in: straightIn } : {}),...(splitView ? { split_view: splitView } : {}), ...(threadTicks ? { thread_ticks: threadTicks } : {}), ...(codeReview ? { code_review: codeReview } : {}), ...(fullInbox ? { full_inbox: fullInbox } : {}), ...(system ? { system } : {}), ...(chapterDiagrams ? { chapter_diagrams: chapterDiagrams } : {}), ...(scheduled ? { scheduled_threads: { ...current.scheduled_threads, on: scheduled.on } } : {}), ...(experimental ? { experimental } : {}), ...(canvas ? { canvas } : {}) };
}

export function capabilityListener(setSettings: Dispatch<SetStateAction<SettingsModel | null>>, refresh: () => Promise<unknown>) {
  return (capabilities: InboxCapabilities) => {
    if (capabilities.code_review || capabilities.scheduled_threads) reloadSkillCatalog();
    if (namesCapability(capabilities)) setSettings((current) => current ? withCapabilities(current, capabilities) : current);
    else void refresh();
  };
}
