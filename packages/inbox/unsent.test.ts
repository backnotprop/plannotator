import { expect, test } from 'bun:test';
import { replyBeingWritten, reportUnsentReply, unsentReply } from './unsent';

test('an empty second pane cannot clear a file or active reply in a parked pane', () => {
  const first = {}, second = {};
  try {
    reportUnsentReply({ subject: 'Review', files: true, writing: true }, first);
    reportUnsentReply({ subject: 'Research', files: false }, second);
    expect(unsentReply()).toEqual({ subject: 'Review' });
    expect(replyBeingWritten()).toBe(true);
    reportUnsentReply(null, second);
    expect(unsentReply()?.subject).toBe('Review');
  } finally {
    reportUnsentReply(null, second);
    reportUnsentReply(null, first);
  }
  expect(unsentReply()).toBeNull();
  expect(replyBeingWritten()).toBe(false);
});
