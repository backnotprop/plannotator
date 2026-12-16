import { useLayoutEffect, useRef, useState } from 'react';
import { Popover } from '@base-ui/react/popover';
import { IconPerson, IconX } from '@pierre/icons';
import { BoatPlaceMark, ConductorPlaceMark } from '@plannotator/ui/components/inbox-thread/placeMarks';
import { Icon } from '../icons';
import tot from '../assets/totman/classic-totman.svg';
import laptop from './tray-mac.svg';
import mini from './tray-mini.svg';
import desktop from './tray-desktop.svg';
import css from './cableTray.css?inline';
import type { MachinePlace } from './machinePlaces';

function PlaceMark({ cloud, name }: MachinePlace) {
  if (cloud === 'boat') return <BoatPlaceMark />;
  if (cloud === 'conductor') return <ConductorPlaceMark />;
  if (cloud) return <Icon name="cloud" />;
  const picture = /\bmini\b/i.test(name) ? mini : /\b(desktop|studio|workstation|desk)\b/i.test(name) ? desktop : laptop;
  return <img alt="" src={picture} />;
}

const ease = 'cubic-bezier(.22,.72,.26,1)';
const reduce = '(prefers-reduced-motion: reduce)';
const canMove = () => !document.hidden && !matchMedia(reduce).matches;

// CSS sizes the keys and hub. Measure only when the tray changes shape. The
// SVG and the rider share a path in local pixels, even during the opening zoom.
function useCables(count: number) {
  const tree = useRef<HTMLDivElement>(null);
  const [paths, setPaths] = useState<string[]>([]);
  useLayoutEffect(() => {
    const graph = tree.current!;
    const hub = graph.querySelector<HTMLElement>('.ib-co-hub')!;
    const key = graph.querySelector<HTMLElement>('li button')!;
    const dense = count > 3;
    const layout = () => {
      const x = hub.offsetLeft + hub.offsetWidth / 2;
      const y = graph.clientHeight / 2;
      const right = key.offsetLeft;
      const gap = right - x;
      setPaths(Array.from({ length: count }, (_, i) => {
        const end = (i + .5) * 2 * y / count;
        const rise = ((2 * i + 1 - count) / count) * hub.offsetWidth * (dense ? .65 : .17);
        return `M${x} ${y} C${x + gap * (dense ? .32 : .48)} ${y + rise} ${right - gap * .48} ${end} ${right} ${end}`;
      }));
    };
    layout();
    const observer = new ResizeObserver(layout);
    observer.observe(graph);
    return () => observer.disconnect();
  }, [count]);
  return { tree, paths };
}

function Cable({ path, dense }: { path: string; dense: boolean }) {
  return (
    <svg className="ib-co-cable" aria-hidden="true" fill="none" strokeWidth={dense ? 4 : 8}>
      <path d={path} stroke="var(--shade)" transform="translate(0 4)" style={{ filter: 'blur(1.4px)' }} />
      <path d={path} stroke="var(--edge)" />
      <path d={path} stroke="var(--wire)" strokeWidth={dense ? 3 : 6.5} transform="translate(0 -.65)" />
      <path d={path} stroke="#22116950" strokeDasharray="1 2" strokeWidth={dense ? 2 : 6} />
      <path d={path} stroke="#fff8" strokeWidth="1" transform="translate(0 -1.5)" />
    </svg>
  );
}

// Sample the browser's path once at the start. Only transform and opacity
// change in flight, so the compositor can carry the Tot while React updates
// the Threads list. Equal distances keep the easing independent of curvature.
function rideFrames(path: string) {
  const curve = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  curve.setAttribute('d', path);
  const length = curve.getTotalLength();
  const segments = Math.max(1, Math.ceil(length / 6));
  return Array.from({ length: segments + 1 }, (_, i) => {
    const { x, y } = curve.getPointAtLength(length * i / segments);
    return { transform: `translate(${x}px, ${y}px) translate(-50%, -50%)`, opacity: 1 };
  });
}

function PlaceKey({ place, path, index, total, chosen, onPick }: {
  place: MachinePlace; path: string; index: number; total: number; chosen: boolean; onPick: (key: string) => void;
}) {
  const { key, name, agents, needs, offline } = place;
  const count = agents.size;
  const ask = !offline && needs.size > 0;
  const help = ask ? `, ${needs.size} need${needs.size === 1 ? 's' : ''} you` : '';
  const label = offline ? 'offline' : `${count} agent${count === 1 ? '' : 's'}${help}`;
  const button = useRef<HTMLButtonElement>(null);
  const rider = useRef<HTMLImageElement>(null);
  const digit = useRef<HTMLElement>(null);
  const prior = useRef<HTMLElement>(null);
  const previous = useRef({ count, ask, offline });
  const trip = useRef<{ from: number; animations: Animation[] } | null>(null);

  useLayoutEffect(() => {
    const old = previous.current;
    previous.current = { count, ask, offline };
    const active = trip.current;
    const riding = active?.animations[0].playState === 'running';
    const from = riding ? active.from : old.count;
    if ((offline !== old.offline || ask !== old.ask) && canMove()) {
      button.current!.animate([{ scale: '.97' }, { scale: '1' }], { duration: 240, easing: ease });
    }
    if (offline === old.offline && (count === old.count ||
      // During a burst React replaces the destination digit under the mask.
      (riding && Math.sign(count - from) === Math.sign(old.count - from)))) return;
    active?.animations.forEach((animation) => animation.cancel());
    trip.current = null;
    if (!path || !canMove() || offline || old.offline || count === from) return;

    const up = count > from;
    const duration = 650;
    const ride = rider.current!.animate(
      rideFrames(path),
      { duration, direction: up ? 'normal' : 'reverse', easing: 'cubic-bezier(.36,.1,.64,.9)' },
    );
    const mask = prior.current!;
    mask.textContent = from.toLocaleString('en-US');
    mask.classList.toggle('wide', from >= 1000);
    const roll = { duration: 310, delay: duration, easing: ease, fill: 'backwards' } as const;
    const out = mask.animate([{ translate: '0 0', opacity: 1 }, { translate: up ? '0 -105%' : '0 105%', opacity: 1 }], roll);
    const enter = digit.current!.animate([{ translate: up ? '0 105%' : '0 -105%' }, { translate: '0 0' }], roll);
    trip.current = { from, animations: [ride, out, enter] };
  }, [count, ask, offline, path]);

  return (
    <li data-ask={ask || undefined} data-off={offline || undefined}>
      <Cable path={path} dense={total > 3} />
      <img className="ib-co-rider" alt="" src={tot} ref={rider} />
      <button ref={button} type="button" aria-label={`${name}, ${label}`} aria-pressed={chosen} style={{ top: `${(index + .5) * 100 / total}%` }}
        onClick={() => onPick(key)}>
        <span className="ib-co-art" aria-hidden="true"><PlaceMark {...place} /></span>
        <span><bdi title={name}>{name}</bdi>{(ask || offline) && <small>{offline ? 'Offline' : 'Needs you'}</small>}</span>
        <span className="ib-co-count" aria-hidden="true">
          <b ref={digit} className={count >= 1000 ? 'wide' : undefined}>{offline ? '—' : count.toLocaleString('en-US')}</b>
          <b ref={prior} />
        </span>
      </button>
    </li>
  );
}

export default function CableTray({ places, chosen, phone, onPick }: {
  places: MachinePlace[]; chosen?: string; phone: boolean; onPick: (key: string | null) => void;
}) {
  const { tree, paths } = useCables(places.length);
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = panel.current!;
    const motion = matchMedia(reduce);
    const settle = () => {
      root.toggleAttribute('data-still', !canMove());
      if (!canMove()) root.getAnimations({ subtree: true }).forEach((a) => a.cancel());
    };
    settle();
    document.addEventListener('visibilitychange', settle);
    motion.addEventListener('change', settle);
    if (canMove()) {
      root.animate([{ opacity: 0, transform: 'scale(.94) translateY(-10px)' }, { opacity: 1, transform: 'none' }], { duration: 340, easing: ease });
      root.querySelectorAll('.ib-co-cable').forEach((line) => line.animate(
        [{ clipPath: 'inset(-5% 85% -5% 0)' }, { clipPath: 'inset(-5% 0 -5% 0)' }], { duration: 370, easing: ease }));
      root.querySelectorAll('li button').forEach((key, i) => key.animate(
        [{ opacity: 0, translate: '-10px 0' }, { opacity: 1, translate: '0 0' }],
        { duration: 290, delay: 100 + i * 21, easing: ease, fill: 'backwards' }));
    }
    return () => {
      document.removeEventListener('visibilitychange', settle);
      motion.removeEventListener('change', settle);
      root.getAnimations({ subtree: true }).forEach((a) => a.cancel());
    };
  }, []);

  return (
    <>
      <style>{css}</style>
      {/* A press beside the tray only closes it: the dimmed Inbox under it takes no presses. */}
      <Popover.Backdrop className={phone ? 'ib-oq-scrim' : 'ib-oq-scrim ib-co-veil'} />
      <Popover.Positioner className="ib-oq-pos ib-co-position" data-phone={phone ? '' : undefined}>
        <Popover.Popup ref={panel} className="ib-co-graph" aria-label="Where agents are running">
          <div className="ib-co-tray">
            <div className="ib-co-tray-title">Running agents<Popover.Close aria-label="Close"><IconX size={16} aria-hidden="true" /></Popover.Close></div>
            <div className="ib-co-tree" data-dense={places.length > 3 || undefined} ref={tree} style={{ minHeight: places.length * 52 }}>
              <button type="button" className="ib-co-hub" aria-label="You, all threads" onClick={() => onPick(null)}><span aria-hidden="true"><IconPerson />You</span></button>
              <ul>
                {places.map((place, i) => <PlaceKey key={place.key} place={place} path={paths[i] ?? ''} index={i} total={places.length} chosen={place.key === chosen} onPick={onPick} />)}
              </ul>
            </div>
          </div>
        </Popover.Popup>
      </Popover.Positioner>
    </>
  );
}
