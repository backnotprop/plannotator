/**
 * The picture at the top of "Choose how your list looks" (approval "inbox-rows-dialog"): an Inbox window with example
 * projects, the sidebar open beside the list, its rows in the look the list starts with. As the dialog opens a short
 * demo plays on it (listIntro.ts `rowsIntroScene`): the projects' letters pop into the rows, their pictures land on
 * them, and the notes look's card rises in at the bottom right. Then it holds.
 *
 * It follows the window's mode (the owner, q-fd707b9e: "follow the mode"). No agent icons. Not interactive and not
 * announced: the dialog's words say what it is. The example projects' pictures are bundled (assets/rows-intro), so it
 * never asks anyone for anything.
 */
import type { CSSProperties } from 'react';
import { hueOf, markLetters } from '../letterMarks';
import type { RowsIntroScene } from '../listIntro';
import { Icon } from '../icons';
import { FilterGlyph } from './ListFilter';
import plannotatorLogo from '../assets/rows-intro/plannotator.webp';
import bunLogo from '../assets/rows-intro/oven-sh.webp';
import supabaseLogo from '../assets/rows-intro/supabase.webp';
import viteLogo from '../assets/rows-intro/vitejs.webp';
import dockerLogo from '../assets/rows-intro/docker.webp';
import zedLogo from '../assets/rows-intro/zed-industries.webp';
import huggingfaceLogo from '../assets/rows-intro/huggingface.webp';
import redisLogo from '../assets/rows-intro/redis.webp';
import vercelLogo from '../assets/rows-intro/vercel.webp';

interface ExampleRow {
  project: string;
  title: string;
  preview: string;
  time: string;
  asks?: boolean;
  seen?: boolean;
  logo?: string;
}

const WAITING: readonly ExampleRow[] = [
  { project: 'plannotator', title: 'Review the inbox header change', preview: 'Two layouts to pick from, both in the thread', asks: true, time: '2:41 PM', logo: plannotatorLogo },
  { project: 'bun', title: 'Bump the test runner timeout', preview: 'bun test hits 5 s on the slow CI runners', asks: true, time: '2:17 PM', logo: bunLogo },
  { project: 'supabase', title: 'Add a row-level policy example', preview: 'Which table should the example use?', asks: true, time: '1:58 PM', logo: supabaseLogo },
];
const NEW: readonly ExampleRow[] = [
  { project: 'vite', title: 'Bump the dev server to 6.1', preview: 'Two plugins need a new peer range', time: '1:12 PM', logo: viteLogo },
  { project: 'compose', title: 'Fix the volume mount order', preview: 'Named volumes now mount before binds', time: '12:46 PM', seen: true, logo: dockerLogo },
  { project: 'zed', title: 'Speed up the project search', preview: 'Search over 40k files drops from 1.9 s to 0.4 s', time: '11:30 AM', seen: true, logo: zedLogo },
  { project: 'transformers', title: 'Update the tokenizer docs', preview: 'The fast tokenizer page had the old flags', time: '10:05 AM', seen: true, logo: huggingfaceLogo },
  { project: 'redis', title: 'Tidy the eviction settings', preview: 'maxmemory-policy moves next to maxmemory', time: '9:48 AM', seen: true, logo: redisLogo },
  { project: 'next.js', title: 'Fix the image loader cache key', preview: 'Width was missing from the key', time: '9:20 AM', seen: true, logo: vercelLogo },
];
/** The sidebar's projects, in the order the Inbox lists them; `waiting`: threads waiting on you. */
const PROJECTS: readonly { name: string; waiting?: number }[] = [
  { name: 'plannotator', waiting: 1 },
  { name: 'bun', waiting: 1 },
  { name: 'supabase', waiting: 1 },
  { name: 'vite' },
  { name: 'dotfiles' },
  { name: 'compose' },
  { name: 'zed' },
  { name: 'transformers' },
  { name: 'infra-terraform' },
  { name: 'redis' },
  { name: 'next.js' },
];

/** The notes look's two invented threads (approval round 3: "Spring newsletter", waiting; "Trip plan: Lisbon", done). */
const NOTES: readonly { title: string; preview: string; time: string; status: 'waiting' | 'done' }[] = [
  { title: 'Spring newsletter', preview: 'The intro still runs long. Should I cut the second story, or move it to the end?', time: '3:12 PM', status: 'waiting' },
  { title: 'Trip plan: Lisbon', preview: 'Flights and the flat are booked. The day-by-day list is pinned in the thread.', time: '11:05 AM', status: 'done' },
];

/** A project's letters (letterMarks.tsx's rules and classes; the hue from its id), its picture over them once it lands. */
function Mark({ name, logo }: { name: string; logo?: string }) {
  const letters = markLetters(name);
  return (
    <span className="ib-lm ib-rl-mark" data-hue={hueOf(`prj_${name}`)} data-size={14} data-solid="" data-kind={letters.kind} data-n={letters.count}>
      {letters.text}
      {logo && <img src={logo} alt="" decoding="async" />}
    </span>
  );
}

function Row({ row, i }: { row: ExampleRow; i: number }) {
  return (
    <div className="ib-rl-row" data-new={row.seen ? undefined : ''} style={{ '--i': i } as CSSProperties}>
      <div className="ib-rl-l1">
        <span className="ib-rl-title">{row.title}</span>
        <span className="ib-rl-time">{row.time}</span>
      </div>
      <div className="ib-rl-l2">{row.preview}</div>
      <div className="ib-rl-l3">
        <Mark name={row.project} logo={row.logo} />
        <span className="ib-rl-proj">{row.project}</span>
        {row.asks && <Icon name="questionBubble" size={14} />}
      </div>
    </div>
  );
}

function StatusMark({ status }: { status: 'waiting' | 'done' }) {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="8" cy="8" r="6.25" />
      {status === 'waiting' ? <path d="M4.25 8.75h7.5a3.75 3.75 0 0 1-7.5 0Z" fill="currentColor" stroke="none" /> : <path d="m5.4 8.2 1.8 1.8 3.4-3.6" />}
    </svg>
  );
}

/**
 * The example window (`scene`'s marks and pictures) in its frame. `moving`: the demo plays, so the letters pop and the
 * pictures land with motion; otherwise each change is instant (reduced motion, the held picture after a key or a click).
 */
export function RowsIntroWindow({ scene, moving }: { scene: RowsIntroScene; moving: boolean }) {
  return (
    <div className="ib-rl-comp" data-marks={scene.marks ? '' : undefined} data-logos={scene.logos ? '' : undefined} data-moving={moving ? '' : undefined}>
      <aside className="ib-rl-sb">
        <div className="ib-rl-bar">
          <Icon name="panelsHide" size={16} />
          <Icon name="chevL" size={16} />
          <Icon name="chevR" size={16} />
        </div>
        <div className="ib-rl-brand">
          Plannotator<span>Inbox</span>
          <Icon name="search" size={16} />
          <Icon name="compose" size={16} />
        </div>
        <div className="ib-rl-nav">
          <Icon name="inbox" size={16} />
          Inbox<span className="ib-rl-n">{WAITING.length}</span>
        </div>
        <div className="ib-rl-phead">
          <Icon name="folder" size={16} />
          Projects
        </div>
        {PROJECTS.map((project) => (
          <div className="ib-rl-prow" key={project.name}>
            <span className="ib-rl-pn">{project.name}</span>
            {project.waiting ? <span className="ib-rl-n">{project.waiting}</span> : null}
          </div>
        ))}
      </aside>
      <div className="ib-rl-lp">
        <div className="ib-rl-lhead">
          <span className="ib-rl-h">Inbox</span>
          <FilterGlyph size={16} />
          <Icon name="dots" size={16} className="ib-rl-more" />
        </div>
        <div className="ib-rl-tabs">
          <span>New</span>
          <span>Recent</span>
          <span>Not seen</span>
        </div>
        {[...WAITING, ...NEW].map((row, i) => (
          <Row key={row.title} row={row} i={i} />
        ))}
      </div>
    </div>
  );
}

/** The notes look, stacked on the picture's bottom right (approval round 3): it rises in as the demo lands. */
export function RowsIntroNotes({ shown, moving }: { shown: boolean; moving: boolean }) {
  return (
    <div className="ib-rl-stack" data-off={shown ? undefined : ''} data-moving={moving ? '' : undefined} aria-hidden="true">
      {NOTES.map((note) => (
        <div className="ib-rl-nrow" data-status={note.status} key={note.title}>
          <div className="ib-rl-nt">{note.title}</div>
          <div className="ib-rl-np">{note.preview}</div>
          <div className="ib-rl-nb">
            <span>{note.time}</span>
            <span className="ib-rl-stm">
              <StatusMark status={note.status} />
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}
