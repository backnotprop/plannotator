import { expect, test } from 'bun:test';
import { readChatPage } from './pageInput';

const large = 'x'.repeat(1_000_000);

test.skipIf(typeof document === 'undefined')('only a large page competing with a coordinator reply yields before mounting', async () => {
  const host = document.createElement('div');
  host.innerHTML = '<div data-co-chat><div class="ib-rbox"><textarea></textarea></div></div><input>';
  document.body.appendChild(host);
  try {
    const reply = host.querySelector('textarea')!;
    const elsewhere = host.querySelector('input')!;
    const finishesThisTurn = async (html: string, target?: Element) => {
      let done = false;
      let started = false;
      const load = readChatPage(async () => {
        started = true;
        return { html };
      }).then(() => { done = true; });
      expect(started).toBe(true);
      target?.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(resolve => setTimeout(resolve, 0));
      const immediate = done;
      await load;
      return immediate;
    };
    expect(await finishesThisTurn(large)).toBe(true);
    expect(await finishesThisTurn(large, elsewhere)).toBe(true);
    expect(await finishesThisTurn('<p>Ready</p>', reply)).toBe(true);
    expect(await finishesThisTurn(large, reply)).toBe(false);
  } finally {
    host.remove();
  }
});
