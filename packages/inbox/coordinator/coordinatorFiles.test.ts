import { expect, test } from 'bun:test';
import type { InboxThread } from '@plannotator/core/inbox-types';
import { fileNameIn } from './coordinatorFiles';

const thread = (messages: object[]) => ({ messages }) as unknown as InboxThread;

test("a file's tab is named for the attached file, or the picture in a message's text, by its id", () => {
  const read = thread([
    { id: 'm1', attachments: [{ id: 'att_a', name: 'landing.png' }] },
    { id: 'm2', attachments: [], inline_images: [{ id: 'att_b', name: 'hero-crop.png' }] },
  ]);
  expect(fileNameIn(read, 'att_a')).toBe('landing.png');
  expect(fileNameIn(read, 'att_b')).toBe('hero-crop.png');
  expect(fileNameIn(read, 'att_gone')).toBe('File');
  expect(fileNameIn(null, 'att_a')).toBe('File');
});
