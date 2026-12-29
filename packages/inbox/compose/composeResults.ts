import type { CoordinatorLinkedProject, InboxCoordinator } from '../../shared/inbox/coordinator-types';
import type { InboxAgentRuntime, InboxDraft } from '@plannotator/core/inbox-types';

export interface ComposeSent {
  threadId: string;
  session: string;
  host: string;
  /** The app the session runs in when not its host's own (Oh My Pi): what names it. */
  runtime?: InboxAgentRuntime;
  projectName: string;
  draftId: string | null;
  cardId?: string | null;
  launched?: boolean;
  pullKeys?: readonly string[] | null;
  machine?: string | null;
  pullAsk?: 'guide' | 'custom' | 'picture_it' | null;
  /** Sent as New coordinator with its chip pressed (coordinator/coordinatorCompose.tsx): the thread is to be made one. */
  coordinator?: true;
  madeCoordinator?: InboxCoordinator | string;
  /** With it: what its folder menu's ticks ask of the make (coordinatorCompose.tsx); absent when nothing was ticked. */
  coordinatorScope?: 'all' | 'ticked';
  /** The projects ticked on linked computers. */
  coordinatorLinked?: readonly CoordinatorLinkedProject[];
}

export interface ComposeHeld {
  key: string;
  queued: boolean;
  machineName: string;
  asleep: boolean;
  agentName: string;
  first?: string;
  draftId: string | null;
  /** The files it carries (this Inbox's uploads, held with it): a Cancel keeps them in Drafts with the words. */
  files?: string[];
  words: { body: string; thread_name?: string; card?: InboxDraft['card']; pulls?: InboxDraft['pulls']; board_request?: true; ship_it?: true; mentions?: InboxDraft['mentions'] };
}

export interface ComposeJoined {
  threadId: string;
  threadName: string;
  agent: string;
  draftId: string | null;
}
