import type { InboxAttachmentVerdictReply } from '@plannotator/core/inbox-review';
import type { QuestionAnswer } from '@plannotator/core/question-block';
import type { ReplyViewing } from '../replyViewing';

/**
 * What a tag in the reply box does (approval "inbox-tag-handoff", A2): `ask`,
 * today's tag (this one reply); `add`, the session joins the thread; `handoff`,
 * it takes the thread over.
 */
export type TagMode = 'ask' | 'add' | 'handoff';

export type ReplyInput = InboxAttachmentVerdictReply & {
  idempotency_key: string;
  words: string;
  /** The picks this reply sends (`message_id`: another message of the same session; `answer`: sent with no draft saved, absent: the saved pick). */
  questions: { message_id?: string; key: string; revision: number; answer?: QuestionAnswer }[];
  feedback?: string;
  annotation_ids?: string[];
  /** The file on screen, on the reply a Send from full screen's floating box writes its words on. */
  viewing?: ReplyViewing;
  /** Sent from the thread's canvas (canvas/canvasApi.ts): the Inbox writes what the agent reads of the drawing. */
  sketch?: { kind: 'sketch' | 'selection'; elements: string[]; pictures: Record<string, string> };
  /** Another live session takes the reply, or a new one starts for it (`launch`): the session that asked has ended. */
  to?: { host?: string; session: string } | { launch: { agent: string; project_id: string; model?: string; effort?: string } };
  /**
   * The open questions the person chose to skip ("Skip them"), on this message or (with
   * `message_id`) another of the same session. A Send never skips anything else.
   */
  skip?: { message_id?: string; key: string }[];
  /** The action items whose Done or Can't do it waits in the draft (approval "inbox-action-items-in-reply"); one on another message of the same session names it. */
  actions?: { message_id?: string; key: string }[];
  /** Files pasted into the reply box (upload ids): attachments on this reply. */
  uploads?: string[];
  /** The sessions the person tagged with `@` (approval "inbox-tag-agents"): each one gets this reply too. */
  tags?: { host?: string | null; session: string; label?: string; mode?: TagMode }[];
  /**
   * This reply carries the reply box's words: their draft goes (approval "inbox-reply-drafts"),
   * named by the `updated_at` they were saved as ('' when not known), or holding exactly these
   * words; a newer, different draft from another window stays.
   */
  clear_draft?: string;
  /** A reply directed to a worker of the thread’s session. */
  subagent?: string;
  /** The person's verdict on the review this message carries (Approve / Send feedback in the review's header; Code review on). */
  review_verdict?: 'approved' | 'changes_requested';
  /** The owning Inbox writes the quote lead the agent reads. */
  quote?: { of: string; words?: string; time?: string };
  goal?: string;
  /** The answer carries the thread as a read of it would (`thread_read`): the Send's last reply asks, and reads nothing after. */
  with_thread?: boolean;
  /** New thread from this message: no #tag read, no still-open line, no length noted. */
  author_only?: boolean;
  /** A skill emoji pressed: drawn as a reply whose words are "🦃 /bro" (thread/skillReaction.ts). */
  skill_reaction?: { emoji: string; skill: string };
  /** Start / Send back on the agent's plan card (plan/PlanCard.tsx): `message_id` the plan's message. */
  plan?: { outcome: 'start' | 'send_back' | 'start_anyway'; message_id?: string; decisions?: { key: number; to: string; title?: string; from?: string }[] };
};
