/** Tiny Crew v8. Times are percentages of each Tot's own rhythm. Only the HTML wrappers move. */
import { useLayoutEffect, useRef, type RefObject } from 'react';
import { agentMotionStill, watchMarkMotion } from '../agents/motion';
import type { TotMood } from './totMood';

function poses(...groups: [string, ...number[]][]): Keyframe[] {
  return groups.flatMap(([transform, ...times]) => times.map(time => ({
    transform, offset: time / 100, easing: 'ease-in-out',
  }))).sort((a, b) => a.offset - b.offset);
}

// A single v8 Look, led by the eyes. Give each portrait its own direction and beat.
// A quiet window must actually come to rest, including the lids and smile.
const glances = ['translate(4.65%,-.65%)', 'translate(-3.88%,1.9%)', 'translate(-2.62%,-.7%)'];
const close = 'translateY(1%) scaleY(.17)';
const flutter = poses(['none', 0, 62, 76, 100], [close, 68, 70]);
const twice = poses(['none', 0, 55, 67, 72, 84, 100], [close, 60, 62, 77, 79]);
const grin = poses(['none', 0, 14, 66, 100], ['translateX(1.37%) scale(1.15,1.18)', 28, 51]);
const think = poses(
  ['translate(-2.4%,2%)', 0, 11, 100],
  ['translate(2.4%,2%)', 16, 26],
  ['translate(5.33%,2%)', 30, 39],
  ['translate(-2.4%,4%)', 45, 53],
  ['translate(3.4%,4%)', 57, 70],
  ['translate(5.33%,3%)', 77, 87],
);
const ask = poses(
  ['translateY(-1%)', 0, 9, 80, 100],
  ['translate(1.94%,-1.7%)', 12, 40],
  ['translate(-1.94%,-1.75%)', 43, 73],
);
const blink = poses(
  ['none', 0, 17, 19.5, 56, 58.5, 90, 92.5, 100],
  ['translateY(1%) scaleY(.17)', 17.9, 18.28, 56.9, 57.28, 90.9, 91.28],
);
const double = poses(
  ['none', 0, 9, 11.6, 46, 48.55, 49.7, 52.2, 85, 87.6, 100],
  ['translateY(1%) scaleY(.17)', 10, 10.32, 47, 47.28, 50.65, 50.9, 86, 86.3],
);
const query = poses(
  ['none', 0, 7, 48, 90, 100],
  ['rotate(6deg)', 16, 35],
  ['rotate(-5deg)', 58, 74],
);
const read = poses(
  ['rotate(-1.4deg)', 0, 10, 100],
  ['rotate(2deg)', 33, 40],
  ['rotate(-1deg) translateY(.94%)', 50, 53],
  ['rotate(2.2deg) translateY(.94%)', 75, 86],
);
const smile = poses(
  ['none', 0, 11, 29, 80, 95, 100],
  ['translateX(1.37%) scale(1.15,1.18)', 15, 22],
  ['translateX(-.98%) scale(.85,1.15)', 84, 89],
);

const wink = [0, 24, 29, 47, 52, 100];
const nap = [0, 7, 12, 71, 76, 100];
function swap(times: number[], open: boolean) {
  return times.map((time, i) => ({ opacity: (i % 4 < 2) === open ? 1 : 0, offset: time / 100 }));
}

function salt(i: number, x: number) {
  const v = Math.sin(i * 28.137 + x * 9.75 + 1) * 47281;
  return v - Math.floor(v);
}

/** Keep the intersection result across a change of expression, including while outside the viewport. */
export function useTotMotion(root: RefObject<HTMLElement | null>, index: number, mood: TotMood, pose: RefObject<Map<HTMLElement, string>>) {
  const tracks = useRef<Animation[]>([]);
  useLayoutEffect(() => {
    const el = root.current!;
    return watchMarkMotion(el, off => {
      if (el.hasAttribute('data-off') === off) return;
      el.toggleAttribute('data-off', off);
      for (const track of tracks.current) {
        if (track.playState === 'finished') continue;
        if (off) track.pause();
        else track.play();
      }
    });
  }, [root]);
  useLayoutEffect(() => playTot(root.current!, index, mood, pose.current, tracks.current), [root, index, mood, pose]);
}

function playTot(el: HTMLElement, index: number, mood: TotMood, from: Map<HTMLElement, string>, tracks: Animation[]) {
  const rhythm = Math.round(5200 + 2600 * salt(index, 1));
  const idle = mood === 'idle';
  const period = Math.round(rhythm * (idle ? .26 : mood === 'working' ? .58 : 1));
  const gap = Math.round(8000 + 3700 * salt(index, 3));
  const phase = salt(index, 2);
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const play = (part: string, keys: Keyframe[], duration = period, offset = idle ? 0 : phase) => {
    const layer = el.querySelector('.ib-tot-' + part)!;
    tracks.push(layer.animate(keys, { duration, delay: -offset * duration, iterations: idle ? 1 : Infinity }));
  };
  const stop = () => {
    for (const track of tracks) track.cancel();
    tracks.length = 0;
  };
  const start = () => {
    stop();
    if (agentMotionStill()) return;
    if (idle) {
      const toward = glances[Math.floor(phase * glances.length)]!;
      play('gaze', poses(['none', 0, 9, 65, 100], [toward, 21, 52]));
      play('lids', index % 3 ? flutter : twice);
      play('lip', grin);
      if (el.querySelector('.ib-tot-nap')) {
        play('nap', swap(nap, true));
        play('open', swap(nap, false));
      } else if (el.querySelector('.ib-tot-wink')) {
        play('relax', swap(wink, true));
        play('wink', swap(wink, false));
      }
    } else if (mood !== 'done') {
      play('lids', index % 3 ? blink : double, gap);
      play('gaze', mood === 'ask' ? ask : think, period, 0);
      if (mood === 'ask') {
        play('head', query, period, 0);
        play('lip', smile);
      } else if (el.closest('[data-size="30"]')) play('head', read, period, 0);
    }
    for (const [layer, transform] of from) {
      tracks.push(layer.animate([{ transform }, { transform: getComputedStyle(layer).transform }], { duration: 160, easing: 'ease-out' }));
    }
    from.clear();
    if (el.hasAttribute('data-off')) for (const track of tracks) track.pause();
  };
  // Replay on attention without a pointer tracker, a clock, or cutting off a glance in progress.
  const target = idle ? el.closest<HTMLElement>('.ib-co-nav, .ib-co-head') : null;
  const greet = () => {
    if (!el.hasAttribute('data-off') && tracks.every(track => track.playState === 'finished')) start();
  };
  target?.addEventListener('pointerenter', greet);
  target?.addEventListener('focusin', greet);
  start();
  reduced.addEventListener?.('change', start);
  return () => {
    reduced.removeEventListener?.('change', start);
    target?.removeEventListener('pointerenter', greet);
    target?.removeEventListener('focusin', greet);
    stop();
  };
}
