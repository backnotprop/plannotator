import { memo, useLayoutEffect, useRef, useState } from 'react';
import { AGENT_TOTS, ORIGINAL_TOTS, type CoordinatorTot } from '../../shared/inbox/coordinator-tot';
import { useTotMotion } from './totMotion';
import { TOT_ART } from './totman';
import type { TotMood } from './totMood';

// The small (under 48px) crew rig. The tiny portraits share the 128-unit visor, pupils and lip.
// Keep the actual hat image, including its highlights and rim, underneath the expression layers.
const order: readonly CoordinatorTot[] = [...ORIGINAL_TOTS, ...AGENT_TOTS];
const eyes = 'translate(-11.1 15) scale(1.24 1.28)';
const lip = 'translate(-11 23) scale(1.25 1.22)';
const ink = '#0c2656';
const joy = 'M-5 2C-3 -5 2 -6 5 1';
const wink = new Set<string>(['artist', 'pi', 'qwen-code', 't3-code', 'devin', 'kiro']);

function visibleMotion(el: HTMLElement) {
  return !el.hasAttribute('data-off') && !matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function Pupils({ side }: { side?: 'left' | 'right' }) {
  return (
    <svg viewBox="0 0 128 128">
      <g transform={eyes}>
        {[44, 77].map((x, i) => side === (i ? 'left' : 'right') ? null : (
          <g key={x} transform={`translate(${x} 43)`}>
            <ellipse rx="5.6" ry="7.9" fill={ink} />
            <ellipse cx="-1.55" cy="-2.9" rx="1.58" ry="2.02" fill="white" />
          </g>
        ))}
      </g>
    </svg>
  );
}

function Expression({ classic, mood }: { classic: boolean; mood: TotMood }) {
  const ask = mood === 'ask';
  const done = mood === 'done';
  return (
    <svg viewBox="0 0 128 128" fill="none" strokeLinecap="round" strokeLinejoin="round">
      {(classic || mood !== 'idle') && (
        <g transform={eyes} stroke={ink} strokeWidth={done ? 3.6 : 2.55}>
          <path transform="translate(44 43)" d={done ? joy : ask ? 'M-6 -12Q0 -15 5 -10' : 'M-7 -12.6Q-2 -12.5 4 -10.3'} />
          <path transform="translate(77 43) scale(-1 1)" d={done ? joy : ask ? 'M-6 -10Q0 -16 7 -12' : 'M-7 -12.6Q-2 -12.5 4 -10.3'} />
        </g>
      )}
      <g transform={lip}>
        {done ? <>
          <path d="M52 57Q60 60 68 56C68 67 55 69 52 57Z" fill="#4a201b" stroke="#4a201b" strokeWidth="1.9" />
          <path d="M56 62Q60 59 65 61Q61 66 56 62" fill="#ff8675" />
        </> : ask ? <ellipse cx="60" cy="59" rx="3.1" ry="3.7" fill="#4a201b" /> :
          <path d={mood === 'working' ? 'M56 59Q60 60 64 58' : 'M52 58Q60 62.5 68 58'} stroke="#1d1927" strokeWidth="2.85" />}
      </g>
    </svg>
  );
}

/** Only an edge into success gets Pride. Opening a past conversation must never replay it. */
export const TotRig = memo(function TotRig({ tot, signal = 'idle', preview = false, calm = false }: { tot: CoordinatorTot; signal?: TotMood; preview?: boolean; calm?: boolean }) {
  const root = useRef<HTMLSpanElement>(null);
  const previous = useRef(signal);
  const [mood, setMood] = useState<TotMood>(signal === 'done' || (calm && signal === 'working') ? 'idle' : signal);
  const pose = useRef(new Map<HTMLElement, string>());
  const index = order.indexOf(tot);
  useTotMotion(root, index, mood, pose);
  // A change can arrive halfway through a glance or tilt. Keep the actual pose until the new
  // tracks are mounted, then blend into them. No frame callbacks or reads during a loop.
  function change(next: TotMood) {
    const el = root.current!;
    if (mood === next) return;
    if (typeof el.animate === 'function' && visibleMotion(el)) {
      for (const layer of el.querySelectorAll<HTMLElement>('.ib-tot-head, .ib-tot-gaze, .ib-tot-lip')) {
        pose.current.set(layer, getComputedStyle(layer).transform);
      }
    }
    setMood(next);
  }
  useLayoutEffect(() => {
    if (mood !== 'done') return;
    const el = root.current!;
    // A change to reduced motion cancels Pride. It must not replay if motion is enabled again.
    const finish = (event: AnimationEvent) => {
      if (event.animationName === 'ib-pride') change('idle');
    };
    el.addEventListener('animationend', finish);
    el.addEventListener('animationcancel', finish);
    return () => {
      el.removeEventListener('animationend', finish);
      el.removeEventListener('animationcancel', finish);
    };
  }, [mood]);
  useLayoutEffect(() => {
    const celebrate = previous.current === 'working' && signal === 'done' && visibleMotion(root.current!);
    previous.current = signal;
    change(signal === 'done' && !celebrate ? 'idle' : calm && signal === 'working' ? 'idle' : signal);
  }, [signal, calm]);

  const classic = tot === 'classic-totman';
  const sleep = tot === 'night-owl';
  const winks = wink.has(tot);
  return (
    <span ref={root} className="ib-tot" aria-hidden="true" data-mood={mood} data-preview={preview || undefined}>
      <span className="ib-tot-head">
        <img className="ib-co-totman" alt="" draggable={false} src={TOT_ART[tot]} />
        <svg viewBox="0 0 128 128" className="ib-tot-paper">
          <g fill={classic ? '#b2d6fc' : '#d8efff'}>
            <rect x="31" y={classic ? 52 : 56} width="25" height={classic ? 31 : 27} rx="6" />
            <rect x="72" y={classic ? 52 : 56} width="25" height={classic ? 31 : 27} rx="6" />
          </g>
          <rect x="50" y="90" width="28" height="11" rx="4" fill="#fc9417" />
        </svg>
        <span className="ib-tot-open">
          <span className="ib-tot-gaze"><span className="ib-tot-lids">
            {winks ? <><Pupils side="right" /><span className="ib-tot-relax"><Pupils side="left" /></span></> : <Pupils />}
          </span></span>
        </span>
        {(sleep || winks) && <svg viewBox="0 0 128 128" className={sleep ? 'ib-tot-nap' : 'ib-tot-wink'}>
          <g transform={eyes} stroke={ink} strokeWidth={sleep ? 3.2 : 3.6} strokeLinecap="round" fill="none">
            <path transform="translate(44 43)" d={sleep ? 'M-5 0Q0 7 5 0' : joy} />
            {sleep && <path transform="translate(77 43)" d="M-5 0Q0 7 5 0" />}
          </g>
        </svg>}
        <span className="ib-tot-lip"><Expression classic={classic} mood={mood} /></span>
      </span>
    </span>
  );
});
