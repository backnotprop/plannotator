import { afterPaint } from '../afterPaint';

interface Host {
  /** A message still put away: its element. */
  waiting(id: string): HTMLElement | undefined;
  bring(ids: string[]): void;
}

/**
 * Put-away messages the reader comes near, drawn again before they are in view: at once within one screen; farther off
 * one after each paint (two small ones), the nearest ahead of the reader first.
 */
export function createDrawNear({ waiting, bring }: Host) {
  const near = new Set<string>();
  let root: HTMLElement | null = null;
  let cancel: (() => void) | null = null;
  let up = true;

  function draw(painted: boolean) {
    if (!root || near.size === 0) return;
    const view = root.getBoundingClientRect();
    const all: { id: string; height: number; gap: number; ahead: boolean }[] = [];
    for (const id of near) {
      const box = waiting(id)?.getBoundingClientRect();
      if (!box) near.delete(id);
      else all.push({ id, height: box.height, gap: Math.max(view.top - box.bottom, box.top - view.bottom), ahead: box.bottom <= view.top === up });
    }
    let back = all.filter(({ gap }) => gap <= view.height);
    if (back.length === 0 && painted) {
      all.sort((a, b) => Number(b.ahead) - Number(a.ahead) || a.gap - b.gap);
      back = all.slice(0, all.length > 1 && all[0]!.height + all[1]!.height <= view.height / 2 ? 2 : 1);
    }
    for (const { id } of back) near.delete(id);
    bring(back.map(({ id }) => id));
    if (near.size > 0) cancel ??= afterPaint(() => {
      cancel = null;
      draw(true);
    });
  }

  return {
    start: (scroller: HTMLElement) => void (root = scroller),
    add(id: string) {
      near.add(id);
      draw(false);
    },
    drop: (id: string) => void near.delete(id),
    scrolled(by: number) {
      if (by !== 0) up = by < 0;
      draw(false);
    },
    stop() {
      cancel?.();
      cancel = null;
      root = null;
      near.clear();
    },
  };
}
