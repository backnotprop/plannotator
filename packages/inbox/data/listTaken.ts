import { inboxAgentsTogether } from '@plannotator/core/inbox-list-delta';
import { inboxSectionsAsOf } from '@plannotator/core/inbox-snooze';
import { localIdsIn, type ListModel } from '../api';
import { learnDefaultRefHost } from '../defaultRefHost';
import { rememberLocal, rememberMachine, rowsToLearn, setSelfMachine } from '../inboxUrl';
import { learnProjects } from '../projectPictures';
import { learnWhatsNewSeen } from '../whatsNewSeen';
import type { InboxDef } from '../../shared/inbox/inbox-set';
import { takeInboxes } from '../inboxes/current';

/** The merged list names each row's and project's machine: their routes go there from now on (inboxUrl.ts). */
function learnMachines(model: ListModel): void {
  setSelfMachine(model.self, model.machines);
  // Archived stars and coordinator workers can be outside the ordinary sections.
  // Only the rows this list brought new or changed: 10,000 unchanged ones took 55 ms on every agent's write.
  const rows = rowsToLearn([...model.sections.flatMap((section) => section.threads), ...(model.snoozed ?? []), ...(model.pins ?? []), ...(model.coordinator_rows ?? [])]);
  // Restore each agent's machine before claiming local ids: in agents_more only the map key says whose first thread and project these are. The ranking names no machine; the rows do.
  const besides = { ...model, sections: undefined, snoozed: undefined, pins: undefined, coordinator_rows: undefined, ranking: undefined };
  rememberLocal(localIdsIn({ rows, ...besides, ...(model.agents_more ? { agents_more: undefined, agents: inboxAgentsTogether(model) } : {}) }));
  for (const row of rows) rememberMachine([row.thread_id], row.machine);
  for (const project of model.projects) rememberMachine([project.id], project.machine);
  // Letter marks (letterMarks.tsx): the projects' names, their pictures' keys, and each agent session's project.
  learnProjects(model.projects, rows);
  // The host an owner/repo#123 links on in a thread with no repo: the one most projects use (defaultRefHost.ts).
  learnDefaultRefHost(model.projects);
  // The newest release whose What's new the person opened, on any window of this Inbox: the Help menu's dot (whatsNewSeen.ts).
  learnWhatsNewSeen(model);
}

/** A list as the window takes it, from a read or a frame. */
export function listTaken(read: ListModel): ListModel {
  const model = read.snoozed ? { ...read, ...inboxSectionsAsOf(read.sections, read.snoozed) } : read;
  learnMachines(model);
  // Before the list draws: after it, the whole list would be drawn and then drawn again filtered.
  takeInboxes(model.inboxes as InboxDef[] | undefined);
  return model;
}
