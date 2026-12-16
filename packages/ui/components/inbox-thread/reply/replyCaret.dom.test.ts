import { expect, test } from 'bun:test';
import { focusReplyEnd } from './replyCaret';

const dom = typeof document !== 'undefined';

test.skipIf(!dom)('the reply box keeps the focus it was given, but never takes it back from a person who left', async () => {
  const text = document.createElement('textarea');
  document.body.append(text);
  const frame = () => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
  try {
    focusReplyEnd({ current: text });
    await frame();
    expect(document.activeElement === text).toBe(true);
    focusReplyEnd({ current: text });
    text.blur();
    await frame();
    expect(document.activeElement === text).toBe(false);
  } finally {
    text.remove();
  }
});
