/**
 * An agent's given name kept (agentFaces.ts `keepAgentName`), for both places the person renames it: Rename… and
 * Reset name on its sidebar row (projectWrites.ts) and Rename… on its row of a thread's "to" list
 * (thread/recipientRename.tsx). One save, one toast, one spoken line, so the two renames are one feature.
 *
 * True when the field may close: kept, or held for a linked machine that is away (the window's toast says so). A
 * refusal shows its words in the toast ("The name did not change." when it has none) and leaves the field open.
 */
import { InboxHeldError } from '../api';
import type { InboxToastModel } from '../components/Toast';
import { errorToast } from '../toastError';
import { keepAgentName, type AgentFaceRef } from './agentFaces';

export interface AgentNameHost {
  showToast: (toast: Omit<InboxToastModel, 'id'>) => void;
  /** The window's live region. */
  say: (text: string) => void;
}

/** `name` null: back to its own name, `own` (what it then shows). */
export async function saveAgentName(agent: AgentFaceRef, name: string | null, own: string, host: AgentNameHost): Promise<boolean> {
  try {
    await keepAgentName(agent, name);
  } catch (cause) {
    host.showToast(errorToast(cause, 'The name did not change.'));
    return cause instanceof InboxHeldError;
  }
  host.say(name === null ? `Name reset${own ? ` to ${own}` : ''}.` : `Renamed to ${name}.`);
  return true;
}
