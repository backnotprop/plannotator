/**
 * Multiple Inboxes: the log of an Inbox other than the first. It is the inner log, and every seq it stores also
 * becomes the first Inbox's floor (`<dataDir>/inbox/seq.json`). All of a computer's Inboxes share one seq clock
 * (`../clock.ts`), and an older Plannotator opens only the first Inbox's folder: the floor keeps it from handing
 * out a seq that a line in another Inbox already holds, so a downgrade hides that Inbox's threads and loses
 * nothing. (The same rule today's log keeps for the files an older Inbox never reads, `FLOORED` in jsonl-log.ts.)
 */
import type { InboxLine, InboxProject } from "@plannotator/core/inbox-types";
import { keepInboxSeqFloor } from "./jsonl-log";
import type { InboxLog, InboxLogFactory } from "./log";

export function flooringFirstInbox(inner: InboxLogFactory, firstDir: string): InboxLogFactory {
  return (dir) => {
    const log = inner(dir);
    const floor = (seq: number) => {
      try {
        keepInboxSeqFloor(firstDir, seq);
      } catch {
        // Best effort, as the first Inbox's own floor: the line is written; only a downgrade reads the floor.
      }
    };
    const flooring: InboxLog = {
      read: () => log.read(),
      append(line: InboxLine, project: InboxProject | null) {
        log.append(line, project);
        floor(line.seq);
      },
      keyTaken: (key) => log.keyTaken(key),
      createProject(project, line) {
        log.createProject(project, line);
        floor(line.seq);
      },
      deleteThread: (project, threadId, messageIds, seq) => log.deleteThread(project, threadId, messageIds, seq),
      deleteProject: (project, seq) => log.deleteProject(project, seq),
      cardLines: (project, cardId) => log.cardLines(project, cardId),
      usage: (project) => log.usage(project),
    };
    return flooring;
  };
}
