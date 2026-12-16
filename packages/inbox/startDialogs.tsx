/**
 * The two dialogs outside the line of one-time dialogs that the Inbox page mounts once: the launch dialog
 * (launchDialog.tsx), ahead of every other one-time dialog, and the "Update Claude Code" alert (oldClaudeCodeAlert.tsx),
 * once, while Claude Code is too old for the mod, never over another dialog.
 */
import type { InboxAgentsModel } from '@plannotator/core/inbox-types';
import { InboxLaunchDialog } from './launchDialog';
import { OldClaudeCodeAlert } from './oldClaudeCodeAlert';

export interface InboxStartDialogsProps {
  /** The list has loaded on the Inbox page, past the first-run screen and the tour, with no update under way. */
  ready: boolean;
  /** The Inbox says a launch campaign is due here (settings `reveal.launch`). */
  launchDue: boolean;
  /** The welcome to the code review Inbox lets the launch dialog go on this load (`reviewWelcome.launchMay`). */
  launchMay: boolean;
  /** Something typed or open over the page now (App's `oneTimeHeldBack`). */
  heldBack: () => boolean;
  /** The agents read (`old_claude_code`, `old_claude_code_in_ms`). */
  agents: InboxAgentsModel | null | undefined;
  /** Read the agents again (App's `refreshAgents`). */
  rereadAgents: () => unknown;
  /** This Inbox's Plannotator version. */
  plannotatorVersion: string | null | undefined;
}

export function InboxStartDialogs({ ready, launchDue, launchMay, heldBack, agents, rereadAgents, plannotatorVersion }: InboxStartDialogsProps) {
  return (
    <>
      <InboxLaunchDialog due={launchDue} ready={ready && launchMay} heldBack={heldBack} />
      <OldClaudeCodeAlert
        due={agents?.old_claude_code}
        dueInMs={agents?.old_claude_code_in_ms}
        reread={rereadAgents}
        ready={ready}
        heldBack={heldBack}
        plannotatorVersion={plannotatorVersion}
      />
    </>
  );
}
