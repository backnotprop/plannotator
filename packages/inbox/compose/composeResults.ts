import type { InboxDraft } from '@plannotator/core/inbox-types';

export interface ComposeSent {
  threadId: string;
  session: string;
  host: string;
  projectName: string;
  draftId: string | null;
  cardId?: string | null;
  launched?: boolean;
  pullKeys?: readonly string[] | null;
  machine?: string | null;
  pullAsk?: 'guide' | 'custom' | 'picture_it' | null;
  /** Sent as New coordinator with its chip pressed (coordinator/coordinatorCompose.tsx): the thread is to be made one. */
  coordinator?: true;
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
  words: { body: string; thread_name?: string; card?: InboxDraft['card']; pulls?: InboxDraft['pulls']; board_request?: true };
}

export interface ComposeJoined {
  threadId: string;
  threadName: string;
  agent: string;
  draftId: string | null;
}
