/**
 * Rename… on an agent's row of the reply's "to" list (the owner's pick, "Rename in the thread", 2026-11-30): the box
 * (@plannotator/ui's ReplyRecipient.tsx, and the phone's sheet, components/PhoneReplyRecipient.tsx) draws the row's ⋯
 * and its menu; the field in the row is the sidebar's agent name field (components/ProjectRow.tsx `ProjectNameField`,
 * as agents/AgentsSection.tsx draws it), and the save is the sidebar's (agents/saveAgentName.ts). So it is one rename:
 * Enter saves, Escape cancels, an empty name gives the agent its own name back, the same refusals and words, and the
 * new name shows at once in the list, the thread's author lines and the sidebar (agents/agentNames.ts).
 *
 * The name is kept by the agent's id, as the sidebar keeps it, when the agents' list knows the session; else by the
 * session (every place reads a given name by any of the agent's ids). A thread on a linked machine that keeps no
 * names (no `agent-name` mark) offers no Rename…, as its sidebar rows offer none.
 */
import { useState } from 'react';
import type { InboxAgent } from '@plannotator/core/inbox-types';
import type { RecipientRename, RecipientRenameFieldProps, RecipientRow } from '@plannotator/ui/components/inbox-thread/reply';
import { agentNamesNow, givenName } from '../agents/agentNames';
import { agentOwnName } from '../agents/model';
import { saveAgentName } from '../agents/saveAgentName';
import { inboxAgentsFlat, inboxAgentsNow } from '../agentsList';
import { ProjectNameField } from '../components/ProjectRow';
import type { InboxToastModel } from '../components/Toast';

export interface RecipientRenameHost {
  /** The linked machine the thread is on; null: this one. */
  machine: { marks?: readonly string[] } | null;
  onToast?: (toast: Omit<InboxToastModel, 'id'>) => void;
  /** The pane's live region. */
  announce: (text: string) => void;
}

/** The agent the list reads for a thread's session (its id, the session it runs as, or one it continues), or null. */
export function agentOfSession(session: string): InboxAgent | null {
  return inboxAgentsFlat(inboxAgentsNow()).find((agent) => agent.id === session || agent.session === session || (agent.continues ?? []).includes(session)) ?? null;
}

const noToast = () => {};

function RecipientNameField({ row, name, done, onToast, announce }: RecipientRenameFieldProps & Omit<RecipientRenameHost, 'machine'>) {
  // Read once, as the field opens: the agent and whether it has a given name now.
  const [agent] = useState(() => agentOfSession(row.session));
  const [named] = useState(() => givenName(agentNamesNow(), agent?.id, row.session, agent?.session, ...(agent?.continues ?? [])) !== null);
  // Its own name, what an empty field gives it back: its session's title, else the name the list gives it.
  const own = (agent && agentOwnName(agent)) || row.fallback || row.label;
  return (
    <ProjectNameField
      name={name}
      folder={own}
      label="Agent name"
      emptyResets
      announce={announce}
      others={[]}
      onCancel={done}
      onSave={async (typed) => {
        // Empty on an agent with no given name: nothing to save (the sidebar's rule).
        const saved = typed === '' && !named ? true : await saveAgentName(agent ?? row.session, typed === '' ? null : typed, own, { showToast: onToast ?? noToast, say: announce });
        if (saved) done(true);
        return saved;
      }}
    />
  );
}

/**
 * The box's `rename`, or undefined where the thread's machine keeps no names. On a linked machine's thread only a row
 * whose agent the agents' list knows is offered: the name goes to the machine that list says runs it (agentFaces.ts
 * `machineOfAgent`). An agent it does not list (an ended one) would be named by its bare session on this machine, where
 * its own machine never reads it, so its row has no ⋯, as the sidebar offers no Rename… for an agent it does not list.
 */
export function recipientRename({ machine, onToast, announce }: RecipientRenameHost): RecipientRename | undefined {
  if (machine && !(machine.marks ?? []).includes('agent-name')) return undefined;
  return {
    field: (props) => <RecipientNameField {...props} onToast={onToast} announce={announce} />,
    ...(machine ? { offers: (row: RecipientRow) => agentOfSession(row.session) !== null } : {}),
  };
}
