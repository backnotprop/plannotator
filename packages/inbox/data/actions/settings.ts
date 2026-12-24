import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { reloadSkillCatalog } from '@plannotator/ui/utils/skillCatalog';
import { inboxApi, post, type AgentToolHost, type InboxStorageModel, type SettingsModel } from '../../api';
import { inboxUrl } from '../../inboxUrl';
import { scheduledApi } from '../../scheduled/client';
import { saveFullInbox } from './fullInbox';
import { onInboxReconnected } from '../../sessionAdopt';
import { noteDeletedHere } from '../deletedHere';
import { setCodeReviewSwitch } from '../../sidebarShow';
import type { ExperimentalSwitch } from '../../capabilities';
import { setStraightInAdopter } from './straightIn';
import { because } from '../../readCauses';

export interface SettingsHost {
  setSettings: Dispatch<SetStateAction<SettingsModel | null>>;
  setError: (error: string | null) => void;
  refresh: () => Promise<unknown>;
}

export function settingsSaver(host: SettingsHost) {
  /** `undo`: put back what the switch showed when the save fails, so it is right even if the read again fails too (offline). */
  return async <A>(
    change: (current: SettingsModel) => SettingsModel,
    save: () => Promise<A>,
    adopt: (current: SettingsModel, saved: A) => SettingsModel,
    landed?: () => void,
    undo?: (current: SettingsModel) => SettingsModel,
  ): Promise<void> => {
    host.setError(null);
    host.setSettings((current) => (current ? change(current) : current));
    try {
      const saved = await save();
      landed?.();
      host.setSettings((current) => (current ? adopt(current, saved) : current));
    } catch (cause) {
      if (undo) host.setSettings((current) => (current ? undo(current) : current));
      host.setError(cause instanceof Error ? cause.message : 'The setting was not saved.');
      void host.refresh();
    }
  };
}

export function useSettingsSaves(
  app: SettingsHost & { adoptStore: (store: InboxStorageModel) => void; readStore: () => void; refreshList: (adopt: boolean) => Promise<unknown> },
) {
  const saveSetting = settingsSaver(app);
  const { setSettings, setError: setSettingsError, refresh: refreshSettings, adoptStore, readStore, refreshList } = app;
  // Every (re)connect of the page's stream, the first one too: a switch turned while this page was not listening (it
  // reads its settings at load, before its stream opens; or the stream was away) is told only to the streams open then
  // (`event: capabilities`), and no frame replays it, so the settings are read again.
  useEffect(() => onInboxReconnected(() => void refreshSettings()), [refreshSettings]);
  adoptSplitView = (on) => setSettings((s) => (s ? ({ ...s, split_view: { on } } as SettingsModel) : s));
  setStraightInAdopter((on) => setSettings((s) => (s ? ({ ...s, straight_in: { on } } as SettingsModel) : s)));
  oldArchivedHost = { adoptStore, readStore, refreshList, setError: setSettingsError };
  const toggleTool = (host: AgentToolHost, next: boolean) =>
    saveSetting(
      (s) => ({ ...s, inbox_tool: { ...s.inbox_tool, hosts: { ...s.inbox_tool.hosts, [host]: next } } }),
      () => inboxApi.saveInboxTool({ [host]: next }),
      (s, saved) => ({ ...s, inbox_tool: saved.inbox_tool }),
    );

  const toggleCookieHost = (next: boolean) =>
    saveSetting(
      (s) => (s.cookie_host ? { ...s, cookie_host: { ...s.cookie_host, on: next } } : s),
      () => inboxApi.saveCookieHost(next),
      (s, saved) => ({ ...s, cookie_host: saved.cookie_host }),
    );

  const toggleBoard = (next: boolean) => saveSetting((s) => ({ ...s, board: { on: next } }), () => inboxApi.saveBoard(next), (s, saved) => ({ ...s, board: saved.board }));


  const toggleFloatDrafts = (next: boolean) =>
    saveSetting((s) => ({ ...s, float_drafts: { on: next } }), () => inboxApi.saveFloatDrafts(next), (s, saved) => ({ ...s, float_drafts: saved.float_drafts }));

  const toggleSlashCommands = (next: boolean) =>
    saveSetting((s) => ({ ...s, slash_commands: { on: next } }), () => post<{ slash_commands: { on: boolean } }>(inboxUrl('/settings'), { slash_commands: { on: next } }), (s, saved) => ({ ...s, slash_commands: saved.slash_commands }));

  const toggleMarkReadWarning = (next: boolean) =>
    saveSetting((s) => ({ ...s, mark_read_warning: { on: next } }), () => inboxApi.saveMarkReadWarning(next), (s, saved) => ({ ...s, mark_read_warning: saved.mark_read_warning }));

  const toggleSteps = (next: boolean) => saveSetting((s) => ({ ...s, steps: { on: next } }), () => inboxApi.saveSteps(next), (s, saved) => ({ ...s, steps: saved.steps }));

  // A failed save puts the switch back (here, in the sidebar's menu and in Customize sidebar's Reviews line).
  const toggleCodeReview = (next: boolean) =>
    saveSetting(
      (s) => ({ ...s, code_review: { on: next } }),
      () => inboxApi.saveCodeReview(next),
      (s, saved) => ({ ...s, code_review: saved.code_review }),
      reloadSkillCatalog,
      (s) => ({ ...s, code_review: { on: !next } }),
    );
  // The Reviews line (the sidebar's menu, Customize sidebar) is this same switch (sidebarShow.ts).
  setCodeReviewSwitch(toggleCodeReview);

  /** Full Inbox (reviewOnly.ts): off is the Inbox for code review only; the answer carries Code review, which stays on. */
  const toggleFullInbox = (next: boolean) =>
    saveSetting(
      (s) => ({ ...s, full_inbox: { on: next } }),
      () => saveFullInbox(next),
      (s, saved) => ({ ...s, ...(saved.full_inbox ? { full_inbox: saved.full_inbox } : {}), ...(saved.code_review ? { code_review: saved.code_review } : {}) }),
      reloadSkillCatalog,
    );

  const toggleSystem = (next: boolean) => saveSetting((s) => ({ ...s, system: { on: next } }), () => inboxApi.saveSystem(next), (s, saved) => ({ ...s, system: saved.system ?? { on: next } }));

  const toggleChapterDiagrams = (next: boolean) =>
    saveSetting((s) => ({ ...s, chapter_diagrams: { on: next } }), () => inboxApi.saveChapterDiagrams(next), (s, saved) => ({ ...s, chapter_diagrams: saved.chapter_diagrams ?? { on: next } }));


  const toggleScheduled = (next: boolean) =>
    saveSetting((s) => ({ ...s, scheduled_threads: { ...s.scheduled_threads, on: next } }), () => scheduledApi.saveSwitch(next), (s, saved) => ({ ...s, scheduled_threads: saved.scheduled_threads ?? { on: next } }), reloadSkillCatalog);

  /** Decision mode (Settings → Capabilities): on unless turned off; every window follows through `event: capabilities`. */
  const toggleDecisionMode = (next: boolean) =>
    saveSetting((s) => ({ ...s, decision_mode: { ...s.decision_mode, on: next } }), () => inboxApi.saveDecisionMode(next), (s, saved) => ({ ...s, decision_mode: { ...s.decision_mode, ...saved.decision_mode } }));

  /** One experimental switch: Grid (approval "inbox-agent-grid"), Swarm, Work and decisions or Coordinator; the others keep what they were. */
  const toggleExperimental = (next: boolean, feature: ExperimentalSwitch = 'grid') =>
    saveSetting(
      (s) => ({ ...s, experimental: { ...s.experimental, [feature]: { on: next, env: s.experimental?.[feature]?.env ?? null } } }),
      () => inboxApi.saveExperimental({ [feature]: next }),
      (s, saved) => ({ ...s, experimental: saved.experimental }),
    );

  const [tailscaleBusy, setTailscaleBusy] = useState(false);
  const toggleTailscale = async (next: boolean, replaceExposed = false) => {
    setSettingsError(null);
    setTailscaleBusy(true);
    try {
      const saved = await inboxApi.saveTailscale(next, replaceExposed);
      setSettings((current) => (current ? { ...current, tailscale: saved.tailscale } : current));
    } catch (cause) {
      setSettingsError(cause instanceof Error ? cause.message : 'The setting was not saved.');
      void refreshSettings();
    } finally {
      setTailscaleBusy(false);
    }
  };

  const deleteThread = async (threadId: string) => {
    setSettingsError(null);
    try {
      // A pane still holding it (off the page) lets it go on its next read, as before (data/deletedHere.ts).
      noteDeletedHere({ thread: threadId });
      adoptStore((await inboxApi.deleteThread(threadId)).store);
    } catch (cause) {
      setSettingsError(cause instanceof Error ? cause.message : 'The thread was not deleted.');
      readStore();
    }
    because('own-act'); await refreshList(true);
  };
  const deleteProject = async (projectId: string) => {
    setSettingsError(null);
    try {
      noteDeletedHere({ project: projectId });
      adoptStore((await inboxApi.deleteProject(projectId)).store);
    } catch (cause) {
      setSettingsError(cause instanceof Error ? cause.message : 'The project was not deleted.');
      readStore();
    }
    because('own-act'); await refreshList(true);
  };
  return { toggleTool, toggleCookieHost, toggleBoard, toggleFloatDrafts, toggleSlashCommands, toggleMarkReadWarning, toggleSteps, toggleCodeReview, toggleFullInbox, toggleSystem, toggleChapterDiagrams, toggleScheduled, toggleDecisionMode, toggleExperimental, tailscaleBusy, toggleTailscale, deleteThread, deleteProject };
}

/** App's settings take a saved thread panes switch through this (set where App runs `useSettingsSaves`). */
let adoptSplitView: ((on: boolean) => void) | null = null;

/** What "Delete old archived threads" hands its answer to, as Delete from Inbox does (set where App runs `useSettingsSaves`). */
let oldArchivedHost: {
  adoptStore: (store: InboxStorageModel) => void;
  readStore: () => void;
  refreshList: (adopt: boolean) => Promise<unknown>;
  setError: (error: string | null) => void;
} | null = null;

/**
 * Settings → Storage's "Delete old archived threads" (#4776): the archived threads whose last message is older than
 * `days`, in every project, through the server's own thread delete; only the `threadIds` the person was shown can go.
 * Then exactly what Delete from Inbox does after one thread: the sizes from the answer, the list read again, a failure
 * said in Settings' error line with the sizes read again. A write that failed partway answers what went and why.
 */
export async function deleteOldArchived(days: number, threadIds: readonly string[]): Promise<void> {
  const host = oldArchivedHost;
  host?.setError(null);
  try {
    const answer = await post<{ thread_ids: string[]; store: InboxStorageModel; error?: string }>(inboxUrl('/settings/storage/old-archived/delete'), { days, thread_ids: [...threadIds] });
    for (const thread of answer.thread_ids) noteDeletedHere({ thread });
    host?.adoptStore(answer.store);
    if (answer.error) host?.setError(answer.error);
  } catch (cause) {
    host?.setError(cause instanceof Error ? cause.message : String(cause));
    host?.readStore();
  }
  because('own-act'); await host?.refreshList(true);
}

/**
 * Settings → General → Appearance → thread panes (config.json `inboxSplitView`, off by default). The save's own answer
 * goes into the window's settings, so the switch and the panes agree even with the event stream down; every other
 * window takes it from `event: capabilities`, which the save sends to all of them (capabilities.ts). Until the answer
 * lands the switch shows the person's choice. A save that fails puts the switch back and says so.
 */
export function useSplitViewSwitch(saved: boolean): { on: boolean; failed: boolean; toggle: () => void } {
  const [asked, setAsked] = useState<boolean | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => setAsked(null), [saved]);
  const on = asked ?? saved;
  const toggle = () => {
    const next = !on;
    setAsked(next);
    setFailed(false);
    post<{ split_view: { on: boolean } }>(inboxUrl('/settings'), { split_view: { on: next } }).then(
      (saved) => adoptSplitView?.(saved.split_view.on),
      () => {
        setAsked(null);
        setFailed(true);
      },
    );
  };
  return { on, failed, toggle };
}
