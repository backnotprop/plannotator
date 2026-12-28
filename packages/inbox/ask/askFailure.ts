/** Why a question got no answer; `unanswered` is what the agent's side said about it. */
export interface InboxAskFailure {
  failure?: 'gone' | 'taken_over' | 'failed';
  unanswered?: { code?: string; error: string };
}
