/**
 * Multiple Inboxes: the log of an Inbox other than the first. It is the inner log, and every seq it stores also
 * becomes the first Inbox's floor (`<dataDir>/inbox/seq.json`). All of a computer's Inboxes share one seq clock
 * (`../clock.ts`), and an older Plannotator opens only the first Inbox's folder: the floor keeps it from handing
 * out a seq that a line in another Inbox already holds, so a downgrade hides that Inbox's threads and loses
 * nothing. (The same rule today's log keeps for the files an older Inbox never reads, `FLOORED` in jsonl-log.ts.)
 */
import type { InboxLine, InboxProject } from "@plannotator/core/inbox-types";
import { keepInboxSeqFloor, readInboxSeqFloor } from "./jsonl-log";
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
    // The floor is raised BEFORE the line is written: a crash between the two leaves an unused number, never a line
    // whose seq an older build opening only the first Inbox could hand out again.
    const flooring: InboxLog = {
      read: () => log.read(),
      append(line: InboxLine, project: InboxProject | null) {
        floor(line.seq);
        log.append(line, project);
      },
      keyTaken: (key) => log.keyTaken(key),
      createProject(project, line) {
        floor(line.seq);
        log.createProject(project, line);
      },
      deleteThread: (project, threadId, messageIds, seq, also) => {
        floor(seq);
        log.deleteThread(project, threadId, messageIds, seq, also);
      },
      threadRaw: (project, threadId, messageIds, also) => log.threadRaw(project, threadId, messageIds, also),
      appendRaw(project, lines) {
        // A move's copy keeps its seqs (floored when first written). The floor is only ever raised: never lowered to them.
        const high = lines.reduce((max, line) => Math.max(max, line.seq), 0);
        if (high > readInboxSeqFloor(firstDir)) floor(high);
        log.appendRaw(project, lines);
      },
      deleteProject: (project, seq) => {
        floor(seq);
        log.deleteProject(project, seq);
      },
      dropInitiatives: (ids, seq) => {
        floor(seq);
        log.dropInitiatives(ids, seq);
      },
      cardLines: (project, cardId) => log.cardLines(project, cardId),
      usage: (project) => log.usage(project),
    };
    return flooring;
  };
}
