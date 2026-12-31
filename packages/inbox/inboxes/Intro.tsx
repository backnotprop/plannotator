/**
 * The one-time introduction to several Inboxes (reveals.ts `inboxes`): a picture drawn from the person's own threads that
 * goes once through making an Inbox, moving threads to it and opening another, then rests. Not now, Escape or a press outside leaves
 * a tip at the + (IntroTip.tsx); both are the one reveal.
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { INBOX_COLOURS } from '../../shared/inbox/inbox-set';
import { pageHeading } from '../components/CodeReviewOffer';
import { PictureRow, type RevealAt } from '../components/ListDefaultIntro';
import { TaterMark } from '../components/TaterMark';
import { Modal } from '../components/Updates';
import type { InboxListSection } from '@plannotator/core/inbox-types';
import { Icon } from '../icons';
import { RowMarksScope } from '../letterMarks';
import { introFills } from '../listDefaultIntro';
import { listLookClasses, useListLook } from '../listLook';
import { soonMayClaim, useLineReveal } from '../reveal';
import { prefersReducedMotion } from '../settle';
import { givenName, inboxesNow } from './current';
import { InboxMark, requestNewInbox, Waits } from './InboxCard';
import { IntroTip } from './IntroTip';
import { introFinances, introSplit, introWaits } from './introPicture';
import './intro.css';

export const INBOXES_VIDEO_URL = 'https://plannotator.ai/inboxes/';

const LINES = ['Keep work, money, job hunting and side projects apart', 'Agents show only in the Inboxes they work in', 'The same Inboxes on all your linked computers'];

/** Made after Work in the picture, one after another. The first is opened at the end; the others hold nothing. */
const MORE = ['Personal finances', 'Job hunting', 'StarCraft Rebuild'];
/** A line of the card (inboxes.css `.ib-ibx-row`), and of the sidebar under it. */
const LINE = 46, NAV = 32;

/** The picture's steps, and when each starts, ms. The last one is where it rests. */
const STEPS = { one: 0, naming: 900, made: 2_500, open: 3_000, third: 3_700, fourth: 4_100, fifth: 4_500, moved: 5_500, finances: 7_100 } as const;
type Step = keyof typeof STEPS;
const ORDER = Object.keys(STEPS) as Step[];

/** Where an element is laid out in the picture, whatever it is moved by now. */
function placeIn(frame: HTMLElement, el: HTMLElement): { x: number; y: number } {
  let x = 0, y = 0;
  for (let at: HTMLElement | null = el; at && at !== frame; at = at.offsetParent as HTMLElement | null) (x += at.offsetLeft), (y += at.offsetTop);
  return { x, y };
}

interface PictureProps {
  phone: boolean;
  sections: readonly InboxListSection[];
  names: ReadonlyMap<string, string>;
}

function Picture({ phone, sections, names }: PictureProps) {
  const [look] = useListLook();
  const [{ first, other }] = useState(() => introSplit(sections, phone));
  const [finances] = useState(() => introFinances(new Date()));
  const [mine] = useState(() => inboxesNow()!.list[0]!);
  const [step, setStep] = useState<Step>(() => (prefersReducedMotion() ? 'finances' : 'one'));
  useEffect(() => {
    if (prefersReducedMotion()) return;
    const timers = ORDER.slice(1).map((next) => setTimeout(() => setStep(next), STEPS[next]));
    return () => timers.forEach(clearTimeout);
  }, []);
  const since = (from: Step) => ORDER.indexOf(step) >= ORDER.indexOf(from);
  const [colour, ...spare] = INBOX_COLOURS.filter((one) => one !== mine.colour);
  const added = { name: mine.name === 'Work' ? 'Home' : 'Work', colour: colour! };
  const more = MORE.map((name, at) => ({ name, colour: spare[at * 2 + 1]! }));
  const toCome = more.length - (['third', 'fourth', 'fifth'] as const).filter(since).length;
  const showing = since('finances') ? 'finances' : 'mine';

  // How far each row goes: those that move, onto the other Inbox's line in the card; those under them, up into their
  // place. On a phone the list is longer than the picture and the card covers its end: a row either would cut is not drawn.
  const frame = useRef<HTMLDivElement>(null);
  const [laid, setLaid] = useState<{ moves: { x: number; y: number; scale: number }[]; ends: Record<'mine' | 'finances', number[]>; cards: number[]; foot: number }>();
  useEffect(() => {
    // The dialog opens in its own effect, after this one: until then nothing in it has a size.
    const measuring = requestAnimationFrame(() => {
      const box = frame.current, to = box?.querySelector<HTMLElement>('[data-intro-to]');
      if (!box || !to) return;
      const all = <T,>(selector: string, read: (el: HTMLElement) => T) => [...box.querySelectorAll<HTMLElement>(selector)].map(read);
      const target = placeIn(box, to);
      const end = (el: HTMLElement) => placeIn(box, el).y + el.offsetHeight;
      let gone = 0;
      const moves = all('[data-intro-row]', (el) => {
        if (el.dataset.introRow !== 'goes') return { x: 0, y: -gone, scale: 1 };
        const at = placeIn(box, el), scale = Math.min(to.offsetWidth / el.offsetWidth, to.offsetHeight / el.offsetHeight);
        gone += el.offsetHeight;
        return { x: target.x - at.x, y: target.y + (to.offsetHeight - el.offsetHeight * scale) / 2 - at.y, scale };
      });
      setLaid({ moves, ends: { mine: all('[data-intro-list="mine"] .ib-in-row', end), finances: all('[data-intro-list="finances"] .ib-in-row', end) }, cards: all('.ib-in-card', (el) => el.offsetTop), foot: box.offsetHeight });
    });
    return () => cancelAnimationFrame(measuring);
  }, []);
  const rowStyle = (which: 'mine' | 'finances', at: number, goes: boolean): CSSProperties | undefined => {
    if (!laid) return undefined;
    const moved = which === 'mine' && since('moved');
    const { x, y, scale } = moved ? laid.moves[at]! : { x: 0, y: 0, scale: 1 };
    const card = step === 'naming' ? laid.cards[0]! : since('open') ? laid.cards[1]! + toCome * LINE : laid.foot;
    if (phone && laid.ends[which][at]! + (goes ? 0 : y) > card) return { opacity: 0, transform: goes ? undefined : `translateY(${y}px)` };
    if (!moved) return undefined;
    return goes ? ({ transform: `translate(${x}px, ${y}px) scale(${scale})`, opacity: 0, '--at': first.slice(0, at).filter((item) => item.goes).length } as CSSProperties) : { transform: `translateY(${y}px)` };
  };

  const swap = (on: boolean, className: string, children: ReactNode, listed?: string) => (
    <div className={`ib-in-swap ${className}`} data-in={on ? '' : undefined} data-intro-list={listed}>
      {children}
    </div>
  );
  const shape = phone ? 'phone' : 'wide';
  const projects = (rows: typeof other) => [...new Map(rows.map(({ row }) => [row.project.id, names.get(row.project.id) ?? row.project.name])).entries()].slice(0, 7);
  // The sidebar's lines the card reaches are not drawn while it is up, so none is half under it.
  const under = step === 'naming' ? 3 : since('open') ? Math.ceil(((2 + more.length - toCome) * LINE + 4) / NAV) : 0;
  const nav = (rows: typeof other) => (
    <>
      <div className="ib-nav ib-on" data-under={under > 0 ? '' : undefined}><Icon name="inbox" />Inbox{introWaits(rows).waiting > 0 && <span className="ib-n">{introWaits(rows).waiting}</span>}</div>
      {projects(rows).map(([id, name], at) => <div key={id} className="ib-nav" data-under={under > at + 1 ? '' : undefined}><span className="ib-in-cut">{name}</span></div>)}
    </>
  );
  const title = (name: string) => <span className="ib-in-title">{name}{phone && since('made') && <Icon name="chevD" size={14} />}</span>;
  const list = (which: 'mine' | 'finances') =>
    swap(showing === which, 'ib-in-list', (
      <>
        <div className="ib-in-lhead">{title(which === 'mine' ? mine.name : more[0]!.name)}</div>
        <div className="ib-lbody">
          <div className="ib-group">
            {(which === 'mine' ? first : finances.map((item) => ({ ...item, goes: false }))).map((item, at) => (
              <div key={item.row.thread_id} className="ib-in-row" data-intro-row={which === 'finances' ? undefined : item.goes ? 'goes' : ''} style={rowStyle(which, at, item.goes)}>
                <PictureRow {...{ row: item.row, drawn: item.drawn, names, look, shape }} />
              </div>
            ))}
          </div>
        </div>
      </>
    ), which);
  const stay = first.filter((item) => !item.goes), go = first.filter((item) => item.goes);
  const counts = (before: typeof other, after: typeof other) => (
    <span className="ib-in-counts">
      {swap(!since('moved'), 'ib-in-count', <Waits {...introWaits(before)} />)}
      {swap(since('moved'), 'ib-in-count', <Waits {...introWaits(after)} />)}
    </span>
  );
  const row = (inbox: { name: string; colour: typeof mine.colour }, on: boolean, waits: ReactNode, to: boolean) => (
    <div className="ib-pmi ib-ibx-row" data-intro-on={on ? '' : undefined} data-intro-to={to ? '' : undefined}>
      <InboxMark name={inbox.name} colour={inbox.colour} />
      <span className="ib-ibx-text">
        <span className="ib-ibx-name">{inbox.name}</span>
        {waits}
      </span>
      <Icon name="check" size={15} className="ib-pmi-check" />
    </div>
  );
  return (
    <div className="ib-in-pic" aria-hidden="true" data-intro-step={step}>
      <div className="ib-in-frame" inert ref={frame}>
        {!phone && (
          <div className="ib-in-side">
            <div className="ib-brand">
              <TaterMark />
              {swap(!since('made'), 'ib-in-name', <><b>{givenName(mine) ?? 'Plannotator'}</b><span className="ib-in-tail" data-plus={step === 'naming' ? '' : undefined}><span>{givenName(mine) ? '' : 'Inbox'}</span><i className="ib-in-plus"><Icon name="plus" size={16} /></i></span></>)}
              {swap(since('made') && showing === 'mine', 'ib-in-name', <><b>{mine.name}</b><Icon name="chevD" size={14} /></>)}
              {swap(showing === 'finances', 'ib-in-name', <><b>{more[0]!.name}</b><Icon name="chevD" size={14} /></>)}
            </div>
            <div className="ib-in-navs">
              {swap(showing === 'mine', 'ib-in-nav', nav(first))}
              {swap(showing === 'finances', 'ib-in-nav', nav(finances))}
            </div>
          </div>
        )}
        <RowMarksScope look={look}>
          <section className={`ib-listcol ib-in-col${phone ? '' : ' ib-fullw'}${look.hideProject ? ' ib-noproj' : ''}${listLookClasses(look)}`}>
            {list('mine')}
            <RowMarksScope look={look} pictures={false}>{list('finances')}</RowMarksScope>
          </section>
        </RowMarksScope>
        <div className="ib-pm ib-ibx-card ib-in-card" data-in={step === 'naming' ? '' : undefined}>
          <div className="ib-ibx-new">
            <div className="ib-ibx-field">
              <InboxMark name={added.name} colour={added.colour} />
              <span className="ib-in-typed">{[...added.name].map((letter, at) => <span key={at} style={{ transitionDelay: `${350 + [0, 110, 190, 310][at]!}ms` }}>{letter}</span>)}</span>
            </div>
            <div className="ib-ibx-foot">
              <div className="ib-ibx-hues">
                {INBOX_COLOURS.map((colour, hue) => <span key={colour} className="ib-ibx-hue ib-lm" data-hue={hue}>{colour === added.colour && <Icon name="check" size={12} />}</span>)}
              </div>
              <span className="ib-btn ib-pri ib-sm">Create</span>
            </div>
          </div>
        </div>
        <div className="ib-pm ib-ibx-card ib-in-card ib-in-several" data-in={since('open') ? '' : undefined} style={{ '--to-come': toCome } as CSSProperties}>
          <i className="ib-in-face" />
          <i className="ib-in-top"><i /></i>
          <i className="ib-in-grow"><i /></i>
          {row(mine, showing === 'mine', counts(first, stay), false)}
          {row(added, false, counts(other, [...other, ...go]), true)}
          {more.map((inbox, at) => <div key={inbox.name} className="ib-in-more" data-in={at < more.length - toCome ? '' : undefined}>{row(inbox, at === 0 && showing === 'finances', at === 0 ? <Waits {...introWaits(finances)} /> : null, false)}</div>)}
        </div>
      </div>
    </div>
  );
}

export function InboxesIntro({ onNew, onClose, ...picture }: PictureProps & { onNew: () => void; onClose: () => void }) {
  return (
    <Modal labelledBy="ib-in-title" describedBy="ib-in-words" testId="inboxes-intro" onClose={onClose} ownKeys initialFocus="#ib-in-title" fallbackFocus={pageHeading} className={`ib-ld ib-in${picture.phone ? ' ib-ld-phone' : ''}`}>
      <Picture {...picture} />
      <div className="ib-ld-head">
        <h2 id="ib-in-title" tabIndex={-1}>You can have more than one Inbox</h2>
        <p id="ib-in-words">Give other work an Inbox of its own, and switch between them from the name at the top.</p>
      </div>
      <ul className="ib-in-lines">
        {LINES.map((line) => (
          <li key={line}>
            <Icon name="check" size={14} />
            {line}
          </li>
        ))}
      </ul>
      <div className="ib-ld-foot">
        <a className="ib-in-video" href={INBOXES_VIDEO_URL} target="_blank" rel="noopener noreferrer">Watch the video</a>
        <button type="button" className="ib-btn" onClick={onClose} data-inboxes-intro="not-now">Not now</button>
        <button type="button" className="ib-btn ib-pri" onClick={onNew} data-inboxes-intro="new">New Inbox</button>
      </div>
    </Modal>
  );
}

interface IntroInput extends RevealAt, PictureProps {
  /** The line has it next on this load. */
  due: boolean;
  listLoaded: boolean;
  firstRun: boolean;
  /** The rows of `sections` the whole Inbox's list draws. */
  whole: (sections: readonly InboxListSection[]) => InboxListSection[];
}

/** A press on New Inbox: the card or the phone's sheet, once what opens it is on screen (the sidebar may be on its way in). */
function openNewInbox(tries = 60): void {
  requestAnimationFrame(() => {
    if (!requestNewInbox() && tries > 0) openNewInbox(tries - 1);
  });
}

const one = () => inboxesNow()?.list.length === 1;

export function useInboxesIntro({ due, listLoaded, firstRun, phone, sections, whole, names, ...at }: IntroInput) {
  const reveal = useLineReveal({ id: 'inboxes', due, ...at, leaveCounts: () => false, atOnce: true, mayClaim: (pageAge) => soonMayClaim({ listLoaded, firstRun }, pageAge) && one() && introFills(whole(sections)), holds: one });
  const [tip, setTip] = useState(false);
  const drawn = useMemo(() => (reveal.stage === 'open' ? whole(sections) : []), [reveal.stage]); // eslint-disable-line react-hooks/exhaustive-deps -- as it opened.
  return {
    stage: reveal.stage,
    /** `docked`: the sidebar is on screen; `showSidebar` brings it for the card that makes an Inbox. */
    draw: ({ docked, showSidebar, say }: { docked: boolean; showSidebar: () => void; say: (text: string) => void }) => {
      const onNew = () => {
        reveal.close();
        if (!phone && !docked) showSidebar();
        openNewInbox();
      };
      const onClose = () => {
        reveal.close();
        setTip(!phone && docked);
      };
      if (reveal.stage === 'open') return <InboxesIntro {...{ phone, names, onNew, onClose }} sections={drawn} />;
      return tip ? <IntroTip gone={!docked || !at.clear} onSay={say} onLeave={() => setTip(false)} /> : null;
    },
  };
}
