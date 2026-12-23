import { rexMarkWaits, type RexMarkKey } from './rexMarkArt';
import { agentMotionStill, watchMarkMotion } from './motion';

// The approved jelly curves, sampled at the original percentages. Each track is shared
// by all copies. A browser Animation owns the clock, including negative start delays.
const jiggleA: Keyframe[] = [
  { offset: 0, scale: '1 1', rotate: '0deg' },
  { offset: 0.04, scale: '1.096 0.904', rotate: '4.77deg' },
  { offset: 0.08, scale: '1.1 0.9', rotate: '5.44deg' },
  { offset: 0.12, scale: '1.047 0.953', rotate: '3.32deg' },
  { offset: 0.16, scale: '0.99 1.01', rotate: '0.49deg' },
  { offset: 0.2, scale: '0.962 1.038', rotate: '-1.45deg' },
  { offset: 0.24, scale: '0.966 1.034', rotate: '-1.96deg' },
  { offset: 0.28, scale: '0.987 1.013', rotate: '-1.35deg' },
  { offset: 0.32, scale: '1.007 0.993', rotate: '-0.36deg' },
  { offset: 0.36, scale: '1.015 0.985', rotate: '0.41deg' },
  { offset: 0.4, scale: '1.011 0.989', rotate: '0.69deg' },
  { offset: 0.44, scale: '1.003 0.997', rotate: '0.54deg' },
  { offset: 0.48, scale: '0.997 1.003', rotate: '0.19deg' },
  { offset: 0.52, scale: '0.995 1.005', rotate: '-0.1deg' },
  { offset: 0.56, scale: '0.996 1.004', rotate: '-0.24deg' },
  { offset: 0.6, scale: '0.999 1.001', rotate: '-0.21deg' },
  { offset: 0.64, scale: '1.002 0.998', rotate: '-0.09deg' },
  { offset: 0.68, scale: '1.002 0.998', rotate: '0.02deg' },
  { offset: 0.72, scale: '1.001 0.999', rotate: '0.08deg' },
  { offset: 0.76, scale: '1 1', rotate: '0.08deg' },
  { offset: 0.8, scale: '0.999 1.001', rotate: '0.04deg' },
  { offset: 0.84, scale: '0.999 1.001', rotate: '0deg' },
  { offset: 0.88, scale: '1 1', rotate: '-0.03deg' },
  { offset: 0.96, scale: '1 1', rotate: '-0.02deg' },
  { offset: 1, scale: '1 1', rotate: '0deg' },
];
const jiggleB: Keyframe[] = [
  { offset: 0, scale: '1 1' },
  { offset: 0.04, scale: '1.067 0.933' },
  { offset: 0.08, scale: '1.051 0.949' },
  { offset: 0.12, scale: '1.004 0.996' },
  { offset: 0.16, scale: '0.977 1.023' },
  { offset: 0.2, scale: '0.98 1.02' },
  { offset: 0.24, scale: '0.997 1.003' },
  { offset: 0.28, scale: '1.008 0.992' },
  { offset: 0.36, scale: '1.002 0.998' },
  { offset: 0.4, scale: '0.997 1.003' },
  { offset: 0.48, scale: '0.999 1.001' },
  { offset: 0.52, scale: '1.001 0.999' },
  { offset: 0.6, scale: '1 1' },
  { offset: 1, scale: '1 1' },
];
const jump: Keyframe[] = [
  { offset: 0, translate: '0 0px', scale: '1 1' },
  { offset: 0.023, translate: '0 -4.24px', scale: '1 1' },
  { offset: 0.045, translate: '0 -6px', scale: '1 1' },
  { offset: 0.068, translate: '0 -4.24px', scale: '1 1' },
  { offset: 0.091, translate: '0 0px', scale: '1 1' },
  { offset: 0.114, translate: '0 0.8px', scale: '1.161 0.839' },
  { offset: 0.136, translate: '0 0px', scale: '1 1' },
  { offset: 0.159, translate: '0 0px', scale: '0.954 1.046' },
  { offset: 0.182, translate: '0 0px', scale: '1 1' },
  { offset: 0.205, translate: '0 0.07px', scale: '1.013 0.987' },
  { offset: 0.227, translate: '0 0px', scale: '1 1' },
  { offset: 0.25, translate: '0 0px', scale: '0.996 1.004' },
  { offset: 0.273, translate: '0 0px', scale: '1 1' },
  { offset: 1, translate: '0 0px', scale: '1 1' },
];
const lagA: Keyframe[] = [
  { offset: 0, translate: '0px 0' },
  { offset: 0.08, translate: '-0.53px 0' },
  { offset: 0.12, translate: '-0.83px 0' },
  { offset: 0.16, translate: '-0.55px 0' },
  { offset: 0.2, translate: '-0.08px 0' },
  { offset: 0.24, translate: '0.24px 0' },
  { offset: 0.28, translate: '0.3px 0' },
  { offset: 0.32, translate: '0.17px 0' },
  { offset: 0.36, translate: '0px 0' },
  { offset: 0.4, translate: '-0.1px 0' },
  { offset: 0.48, translate: '-0.05px 0' },
  { offset: 0.52, translate: '0.01px 0' },
  { offset: 0.56, translate: '0.04px 0' },
  { offset: 0.64, translate: '0.01px 0' },
  { offset: 0.68, translate: '-0.01px 0' },
  { offset: 0.72, translate: '-0.02px 0' },
  { offset: 0.76, translate: '-0.01px 0' },
  { offset: 0.8, translate: '0px 0' },
  { offset: 0.88, translate: '0.01px 0' },
  { offset: 0.92, translate: '0px 0' },
  { offset: 1, translate: '0px 0' },
];
const lagB: Keyframe[] = [
  { offset: 0, translate: '0 0px' },
  { offset: 0.08, translate: '0 0.49px' },
  { offset: 0.12, translate: '0 0.38px' },
  { offset: 0.16, translate: '0 0.04px' },
  { offset: 0.2, translate: '0 -0.17px' },
  { offset: 0.24, translate: '0 -0.15px' },
  { offset: 0.28, translate: '0 -0.03px' },
  { offset: 0.32, translate: '0 0.06px' },
  { offset: 0.4, translate: '0 0.01px' },
  { offset: 0.44, translate: '0 -0.02px' },
  { offset: 0.52, translate: '0 -0.01px' },
  { offset: 0.56, translate: '0 0.01px' },
  { offset: 0.64, translate: '0 0px' },
  { offset: 1, translate: '0 0px' },
];
const qTilt: Keyframe[] = [
  { offset: 0, rotate: '0deg' },
  { offset: 0.063, rotate: '4.97deg' },
  { offset: 0.125, rotate: '9.19deg' },
  { offset: 0.188, rotate: '12.01deg' },
  { offset: 0.25, rotate: '13deg' },
  { offset: 0.313, rotate: '12.01deg' },
  { offset: 0.375, rotate: '9.19deg' },
  { offset: 0.438, rotate: '4.97deg' },
  { offset: 0.5, rotate: '0deg' },
  { offset: 0.563, rotate: '-4.97deg' },
  { offset: 0.625, rotate: '-9.19deg' },
  { offset: 0.688, rotate: '-12.01deg' },
  { offset: 0.75, rotate: '-13deg' },
  { offset: 0.813, rotate: '-12.01deg' },
  { offset: 0.875, rotate: '-9.19deg' },
  { offset: 0.938, rotate: '-4.97deg' },
  { offset: 1, rotate: '0deg' },
];
const qBob: Keyframe[] = [
  { offset: 0, translate: '0 0.76px' },
  { offset: 0.063, translate: '0 0.89px' },
  { offset: 0.125, translate: '0 0.88px' },
  { offset: 0.188, translate: '0 0.74px' },
  { offset: 0.25, translate: '0 0.49px' },
  { offset: 0.313, translate: '0 0.16px' },
  { offset: 0.375, translate: '0 -0.19px' },
  { offset: 0.438, translate: '0 -0.51px' },
  { offset: 0.5, translate: '0 -0.76px' },
  { offset: 0.563, translate: '0 -0.89px' },
  { offset: 0.625, translate: '0 -0.88px' },
  { offset: 0.688, translate: '0 -0.74px' },
  { offset: 0.75, translate: '0 -0.49px' },
  { offset: 0.813, translate: '0 -0.16px' },
  { offset: 0.875, translate: '0 0.19px' },
  { offset: 0.938, translate: '0 0.51px' },
  { offset: 1, translate: '0 0.76px' },
];
const qBreathe: Keyframe[] = [
  { offset: 0, scale: '1.073' },
  { offset: 0.063, scale: '1.054' },
  { offset: 0.125, scale: '1.028' },
  { offset: 0.188, scale: '0.997' },
  { offset: 0.25, scale: '0.967' },
  { offset: 0.313, scale: '0.941' },
  { offset: 0.375, scale: '0.925' },
  { offset: 0.438, scale: '0.92' },
  { offset: 0.5, scale: '0.927' },
  { offset: 0.563, scale: '0.946' },
  { offset: 0.625, scale: '0.972' },
  { offset: 0.688, scale: '1.003' },
  { offset: 0.75, scale: '1.033' },
  { offset: 0.813, scale: '1.059' },
  { offset: 0.875, scale: '1.075' },
  { offset: 0.938, scale: '1.08' },
  { offset: 1, scale: '1.073' },
];
const keyKnock: Keyframe[] = [
  { offset: 0, rotate: '0deg' },
  { offset: 0.026, rotate: '-20.18deg' },
  { offset: 0.053, rotate: '-9.08deg' },
  { offset: 0.079, rotate: '4.04deg' },
  { offset: 0.105, rotate: '5.48deg' },
  { offset: 0.132, rotate: '0.84deg' },
  { offset: 0.158, rotate: '-21.28deg' },
  { offset: 0.184, rotate: '-13.51deg' },
  { offset: 0.211, rotate: '2.49deg' },
  { offset: 0.237, rotate: '6.56deg' },
  { offset: 0.263, rotate: '1.95deg' },
  { offset: 0.289, rotate: '-1.77deg' },
  { offset: 0.316, rotate: '-1.58deg' },
  { offset: 0.342, rotate: '0deg' },
  { offset: 0.368, rotate: '0.64deg' },
  { offset: 0.395, rotate: '0.29deg' },
  { offset: 0.421, rotate: '-0.13deg' },
  { offset: 0.447, rotate: '-0.17deg' },
  { offset: 0.474, rotate: '-0.03deg' },
  { offset: 0.5, rotate: '0.06deg' },
  { offset: 0.526, rotate: '0.04deg' },
  { offset: 0.553, rotate: '-0.01deg' },
  { offset: 0.579, rotate: '-0.02deg' },
  { offset: 0.605, rotate: '-0.01deg' },
  { offset: 0.632, rotate: '0deg' },
  { offset: 1, rotate: '0deg' },
];
const keyNudge: Keyframe[] = [
  { offset: 0, translate: '0px 0' },
  { offset: 0.026, translate: '-0.48px 0' },
  { offset: 0.053, translate: '-0.2px 0' },
  { offset: 0.079, translate: '0.08px 0' },
  { offset: 0.105, translate: '0.1px 0' },
  { offset: 0.132, translate: '0.01px 0' },
  { offset: 0.158, translate: '-0.5px 0' },
  { offset: 0.184, translate: '-0.29px 0' },
  { offset: 0.211, translate: '0.05px 0' },
  { offset: 0.237, translate: '0.11px 0' },
  { offset: 0.263, translate: '0.03px 0' },
  { offset: 0.289, translate: '-0.03px 0' },
  { offset: 0.316, translate: '-0.02px 0' },
  { offset: 0.342, translate: '0px 0' },
  { offset: 0.368, translate: '0.01px 0' },
  { offset: 0.395, translate: '0px 0' },
  { offset: 1, translate: '0px 0' },
];
const signinWalk: Keyframe[] = [
  { offset: 0, translate: '-2.6px 0' },
  { offset: 0.029, translate: '-1.77px 0' },
  { offset: 0.059, translate: '-0.63px 0' },
  { offset: 0.088, translate: '0.35px 0' },
  { offset: 0.118, translate: '0.9px 0' },
  { offset: 0.147, translate: '0.99px 0' },
  { offset: 0.176, translate: '0.73px 0' },
  { offset: 0.206, translate: '0.31px 0' },
  { offset: 0.235, translate: '-0.07px 0' },
  { offset: 0.265, translate: '-0.31px 0' },
  { offset: 0.294, translate: '-0.37px 0' },
  { offset: 0.324, translate: '-0.29px 0' },
  { offset: 0.353, translate: '-0.15px 0' },
  { offset: 0.382, translate: '0px 0' },
  { offset: 0.412, translate: '0.1px 0' },
  { offset: 0.441, translate: '0.14px 0' },
  { offset: 0.471, translate: '0.12px 0' },
  { offset: 0.5, translate: '0.07px 0' },
  { offset: 0.529, translate: '0.01px 0' },
  { offset: 0.559, translate: '-0.03px 0' },
  { offset: 0.588, translate: '-0.05px 0' },
  { offset: 0.647, translate: '-0.03px 0' },
  { offset: 0.676, translate: '-0.01px 0' },
  { offset: 0.706, translate: '0px 0' },
  { offset: 1, translate: '0px 0' },
];
const signinSway: Keyframe[] = [
  { offset: 0, rotate: '0deg' },
  { offset: 0.063, rotate: '1.91deg' },
  { offset: 0.125, rotate: '3.54deg' },
  { offset: 0.188, rotate: '4.62deg' },
  { offset: 0.25, rotate: '5deg' },
  { offset: 0.313, rotate: '4.62deg' },
  { offset: 0.375, rotate: '3.54deg' },
  { offset: 0.438, rotate: '1.91deg' },
  { offset: 0.5, rotate: '0deg' },
  { offset: 0.563, rotate: '-1.91deg' },
  { offset: 0.625, rotate: '-3.54deg' },
  { offset: 0.688, rotate: '-4.62deg' },
  { offset: 0.75, rotate: '-5deg' },
  { offset: 0.813, rotate: '-4.62deg' },
  { offset: 0.875, rotate: '-3.54deg' },
  { offset: 0.938, rotate: '-1.91deg' },
  { offset: 1, rotate: '0deg' },
];
// Same surge as the coordinator's rex-working in rexMark.css.
const working: Keyframe[] = [
  { offset: 0, transform: 'rotate(0deg)', easing: 'cubic-bezier(0.425,0.677,0.575,0.827)' },
  { offset: 0.5, transform: 'rotate(180deg)', easing: 'cubic-bezier(0.425,0.173,0.575,0.323)' },
  { offset: 1, transform: 'rotate(360deg)' },
];

/** On the mark and on the place that takes turns with it: rexMark.css names both, so a hold restyles only the parts that move. */
function hold(mark: HTMLElement, off: boolean) {
  mark.toggleAttribute('data-rx-off', off);
  mark.closest('.ib-place')?.toggleAttribute('data-rx-off', off);
}

export function watchRexLoops(mark: HTMLElement, key: RexMarkKey, seed: { tempo: number; phase: number }) {
  if (key !== 'working' && !rexMarkWaits(key)) {
    return watchMarkMotion(mark, off => hold(mark, off));
  }
  const layer = mark.querySelector<HTMLElement>('.ib-rxm-l:not([data-rx-out])')!;
  const animations: Animation[] = [];
  // Match the previous three-decimal CSS inputs exactly.
  const tempo = Number(seed.tempo.toFixed(3));
  const phase = Number(seed.phase.toFixed(3));
  const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  const play = (part: string, frames: Keyframe[], ms: number, lead = 0) => {
    const target = layer.querySelector<HTMLElement>('.ib-rxm-' + part)!;
    const duration = ms / tempo;
    const animation = target.animate(frames, { duration, delay: -lead / tempo - phase * duration, iterations: Infinity });
    if (mark.hasAttribute('data-rx-off')) animation.pause();
    animations.push(animation);
  };
  const clear = () => {
    for (const a of animations) a.cancel();
    animations.length = 0;
  };
  const start = () => {
    clear();
    if (motion?.matches || agentMotionStill()) return;
    if (key === 'working') play('arc', working, 1900);
    if (!rexMarkWaits(key)) return;
    play('jump', jump, 3300);
    play('a', jiggleA, 1250);
    play('b', jiggleB, 1730, 500);
    play('ga', lagA, 1250);
    // Keep the translation separate from the glyph's one-off arrival scale.
    play('gb', lagB, 1730, 500);
    if (key === 'question') {
      play('g', qTilt, 1700);
      play('g', qBob, 1150);
      play('g', qBreathe, 900);
    } else if (key === 'permission') {
      play('g', keyKnock, 1900);
      play('b', keyNudge, 1900);
    } else if (key === 'signin') {
      play('g', signinWalk, 1700);
      play('b', signinSway, 2100);
    }
  };
  const stop = watchMarkMotion(mark, off => {
    hold(mark, off);
    for (const a of animations) {
      if (off) a.pause();
      else a.play();
    }
  });
  start();
  motion?.addEventListener?.('change', start);
  return () => {
    stop();
    motion?.removeEventListener?.('change', start);
    clear();
  };
}
