import { expect, test } from 'bun:test';
import { FrameSteps } from './frameSteps';

/** A film that shows its frame at or before the time asked, as browsers do. */
class Film extends EventTarget {
  seeking = false;
  private at = 0;
  private see: ((now: number, meta: { mediaTime: number }) => void) | null = null;
  constructor(readonly frames: number[], readonly duration: number) {
    super();
  }
  get currentTime() {
    return this.at;
  }
  set currentTime(time: number) {
    this.at = time;
    this.seeking = true;
    queueMicrotask(() => {
      this.seeking = false;
      this.dispatchEvent(new Event('seeked'));
      const see = this.see;
      this.see = null;
      see?.(0, { mediaTime: this.shown });
    });
  }
  get shown() {
    return this.frames.filter((frame) => frame <= this.at + 1e-6).at(-1)!;
  }
  requestVideoFrameCallback(see: (now: number, meta: { mediaTime: number }) => void) {
    this.see = see;
    return 1;
  }
  cancelVideoFrameCallback() {}
}

test('an arrow key moves by one real frame each press, whatever the film\'s rate and its stills', async () => {
  const frames = [0, 0.033, 0.066, 1.5, 1.533, 1.566, 1.6, 4, 4.016, 4.033, 4.2];
  const film = new Film(frames, 6);
  const steps = new FrameSteps(film as unknown as HTMLVideoElement, () => 1 / 15, () => true);
  film.currentTime = 0.0001;
  await Bun.sleep(1);
  const press = async (way: 1 | -1) => {
    steps.press(way, false);
    await Bun.sleep(5);
    return film.shown;
  };
  const on: number[] = [];
  for (let i = 1; i < frames.length; i++) on.push(await press(1));
  expect(on).toEqual(frames.slice(1));
  expect(await press(1)).toBe(4.2);
  const back: number[] = [];
  for (let i = 1; i < frames.length; i++) back.push(await press(-1));
  expect(back).toEqual(frames.slice(0, -1).reverse());
  steps.close();
});
