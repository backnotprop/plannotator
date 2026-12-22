import { afterEach, expect, test } from 'bun:test';
import { FilmFrames } from './frames';

const real = { document: globalThis.document, now: performance.now };
afterEach(() => {
  Object.defineProperty(globalThis, 'document', { configurable: true, writable: true, value: real.document });
  performance.now = real.now;
});

test('a film whose frames take long gets a few, and the reader stops: the page is never held', async () => {
  let clock = 0;
  performance.now = () => clock;
  class Film extends EventTarget {
    videoWidth = 16;
    videoHeight = 9;
    set src(_: string) {
      queueMicrotask(() => this.dispatchEvent(new Event('loadedmetadata')));
    }
    private at = 0;
    get currentTime() {
      return this.at;
    }
    set currentTime(time: number) {
      this.at = time;
      clock += 5000;
      queueMicrotask(() => this.dispatchEvent(new Event('seeked')));
    }
    pause() {}
    load() {}
    removeAttribute() {}
    remove() {}
  }
  const canvas = () => ({ getContext: () => ({ drawImage() {} }) });
  Object.defineProperty(globalThis, 'document', { configurable: true, writable: true, value: { createElement: (tag: string) => (tag === 'video' ? new Film() : canvas()) } });
  const frames = new FilmFrames({ src: '/slow', key: 'slow', height: 52, onFrame: () => {}, onPeek: () => {}, onUnreadable: () => {} });
  frames.want(Array.from({ length: 16 }, (_, i) => i * 40), 1);
  await Bun.sleep(300);
  frames.peek(100);
  frames.want([5, 45, 85], 1);
  await Bun.sleep(50);
  expect(frames.count).toBe(6);
  frames.close();
});
