/**
 * A link to a thread in an agent's message, drawn as the thread it names (marked by threadRefs/text.ts): a chip in a
 * sentence, a card for an address alone on its line.
 *
 * - Chip, in the words: the person's own mention chip (threadRefs.css paints it exactly as inbox.css paints a sent
 *   mention: the thread mark and the tint), holding the label or current list name, then its state
 *   (threadRefs/state.ts) as a small mark with a few words. Its tooltip (ui's `Tip`) gives the state in full, the
 *   project and the computer.
 * - Card, for a link alone on its line: one compact row with the thread mark, the name and the state, then the project
 *   (and the computer when another one) and the first line of the thread's latest message. The whole card is the link.
 *
 * Both are plain links to `#thread=<id>`: App.tsx's link handler opens the thread in the window as a row does, and a
 * ⌘/Ctrl-click or a middle click opens a new tab. Keep an agent's label when supplied. A bare id or hash is text
 * until the window knows that thread. An explicit link still reaches archived threads outside the current list.
 */
import type { ReactNode } from 'react';
import { InlineMarkdown } from '@plannotator/ui/components/InlineMarkdown';
import type { LocalLinkResolution } from '@plannotator/ui/components/LocalLinkContext';
import { Icon } from '../icons';
import { Tip } from '../components/Tip';
import { useRelativeClock } from '../relativeTime';
import { threadRefState, type ThreadRefState } from './state';
import { useMessageLink } from './messageLink';
import { messageRefOfHref, threadRefOfHref, type ThreadRefTarget } from './text';
import { useThreadRef } from './useThreadRef';

/**
 * As ui draws a full URL: a plain click is App.tsx's (in place); what it leaves to the browser (an Alt click, a click in
 * a dialog) goes to a new tab or a download, never to this window's own hash (WebKit followed it on an Alt click).
 */
const BROWSER_OWN = { target: '_blank', rel: 'noopener noreferrer' } as const;

function hashOf(target: ThreadRefTarget): string {
  return `#thread=${target.id}${target.msg ? `&msg=${target.msg}` : ''}`;
}

/** The state's mark: the open questions' bubble, a working ring, a tick, the archive glyph, the news dot. */
function StateIcon({ state }: { state: ThreadRefState }) {
  switch (state.kind) {
    case 'wait':
    case 'stop':
    case 'hold':
      return <Icon name="questionBubble" size={12} />;
    case 'working':
      return <span className="ib-tref-ring" aria-hidden="true" />;
    case 'done':
      return <Icon name="checkCircle" size={13} />;
    case 'archived':
      return <Icon name="archive" size={12} />;
    case 'new':
      return <span className="ib-tref-dot" aria-hidden="true" />;
    default:
      return null;
  }
}

/**
 * The chip's thread mark, its name, then its state's pill. The mark and the name's first word are one unbreakable run,
 * and so are the name's last word and the pill, so neither the mark nor the pill ever sits on a line alone; the pill
 * is plain inline text (its words are its `::after`, threadRefs.css), never a box the line may break after, so the
 * sentence's comma after the chip stays on its line.
 */
function ChipName({ name, state }: { name: string; state: ThreadRefState | null }) {
  const firstEnd = /^\s*\S+/.exec(name)?.[0].length ?? name.length;
  const lastAt = Math.max(name.search(/\S+\s*$/), 0);
  const mark = <span className="ib-tref-mark" aria-hidden="true" />;
  const pill = state && (
    <span className="ib-tref-st" data-k={state.kind} data-short={state.short ?? ''} aria-hidden="true">
      {state.kind === 'new' ? null : <StateIcon state={state} />}
    </span>
  );
  if (lastAt < firstEnd) {
    return (
      <bdi className="ib-tref-n">
        <span className="ib-tref-glue">
          {mark}
          {name}
          {pill}
        </span>
      </bdi>
    );
  }
  return (
    <bdi className="ib-tref-n">
      <span className="ib-tref-glue">
        {mark}
        {name.slice(0, firstEnd)}
      </span>
      {name.slice(firstEnd, lastAt)}
      <span className="ib-tref-glue">
        {name.slice(lastAt)}
        {pill}
      </span>
    </bdi>
  );
}

function ChipTip({ name, state, project, machine }: { name: string; state: ThreadRefState | null; project: string | null; machine: string | null }) {
  const where = [project, machine].filter(Boolean).join(' · ');
  return (
    <span className="ib-tip-proj" data-tref-tip="">
      <bdi className="ib-tip-name">{name}</bdi>
      {(state || where) && <span className="ib-tip-sub">{[state?.words, where].filter(Boolean).join(' · ')}</span>}
    </span>
  );
}

/** The link as the agent wrote it: a thread of another Inbox that this window does not hold. */
function AsWritten({ target }: { target: ThreadRefTarget }) {
  const from = target.from!;
  return <InlineMarkdown text={target.said ? `[${target.said.replace(/[[\]]/g, '\\$&')}](${from})` : from} />;
}

function MessageRef({ id, said }: { id: string; said: string | null }) {
  const { data: thread } = useMessageLink(id);
  if (!thread) return <>{said ?? `#msg=${id}`}</>;
  return <ThreadRefChip target={{ id: thread, msg: id, kind: 'chip', said, from: null }} />;
}

export function ThreadRefChip({ target }: { target: ThreadRefTarget }) {
  const found = useThreadRef(target.id);
  const now = useRelativeClock(found.status === 'found' && !!(found.row?.steps_progress?.doing || found.row?.waiting_on));
  if (found.status !== 'found' && target.from) return <AsWritten target={target} />;
  // A clean thread link, so Copy link address gives the thread's address and nothing of the window's own.
  const href = hashOf(target);
  if (found.status !== 'found') {
    if (target.kind === 'id') return <>{target.id}</>;
    if (target.kind === 'hash') return <>{href}</>;
    return (
      <a href={href} {...BROWSER_OWN} className="ib-tref" data-tref-chip={target.id} data-tref-state={found.status}>
        <ChipName name={target.said ?? target.id} state={null} />
      </a>
    );
  }
  const state = found.row ? threadRefState(found.row, now, found.agentWorking) : null;
  return (
    <Tip content={<ChipTip name={found.name} state={state} project={found.project} machine={found.machine} />}>
      <a href={href} {...BROWSER_OWN} className="ib-tref" data-tref-chip={target.id} data-tref-state={state?.kind ?? 'found'} data-unread={found.row?.unread ? '' : undefined}>
        <ChipName name={target.said ?? found.name} state={state && state.kind !== 'calm' ? state : null} />
        {state && <span className="ib-sr">{`, ${state.words}`}</span>}
      </a>
    </Tip>
  );
}

export function ThreadRefCard({ target }: { target: ThreadRefTarget }) {
  const found = useThreadRef(target.id);
  const now = useRelativeClock(found.status === 'found' && !!(found.row?.steps_progress?.doing || found.row?.waiting_on));
  if (found.status !== 'found' && target.from) return <AsWritten target={target} />;
  const href = hashOf(target);
  const state = found.status === 'found' && found.row ? threadRefState(found.row, now, found.agentWorking) : null;
  const name = target.said ?? (found.status === 'found' ? found.name : target.id);
  const where = found.status === 'found' ? [found.project, found.machine].filter(Boolean).join(' · ') : '';
  const preview = found.status === 'found' ? (found.row?.latest_preview ?? '').split('\n').find((line) => line.trim() !== '')?.trim() : undefined;
  const second: ReactNode = (
    <>
      {where && <span className="ib-tref-cwhere">{where}</span>}
      {where && preview && <span aria-hidden="true"> · </span>}
      {preview && (
        <bdi className="ib-tref-cprev" data-tref-preview="">
          {preview}
        </bdi>
      )}
    </>
  );
  return (
    <a href={href} {...BROWSER_OWN} className="ib-tref-card" data-tref-card={target.id} data-tref-state={state?.kind ?? found.status} data-unread={found.status === 'found' && found.row?.unread ? '' : undefined}>
      <span className="ib-tref-cmark" aria-hidden="true" />
      <span className="ib-tref-cmain">
        <span className="ib-tref-cl1">
          <bdi className="ib-tref-cname">{name}</bdi>
          {state && state.kind !== 'calm' && (
            <span className="ib-tref-cstate" data-k={state.kind}>
              <StateIcon state={state} />
              <span>{state.words}</span>
            </span>
          )}
        </span>
        {/* Reserve the preview line even before the list arrives so the card keeps its height. */}
        <span className="ib-tref-cl2">{where || preview ? second : ' '}</span>
      </span>
      <span className="ib-tref-cgo" aria-hidden="true">
        <Icon name="chevR" size={14} />
      </span>
    </a>
  );
}

/**
 * The window's answer for a marked link (useBodyLinks.tsx's resolver), or null for any other link: drawn as a chip or
 * a card in place of the link ui would draw.
 */
export function threadRefResolution(href: string): LocalLinkResolution | null {
  const message = messageRefOfHref(href);
  if (message) return { kind: 'open', href: `#msg=${message.id}`, open: () => {}, wrap: () => <MessageRef {...message} /> };
  const target = threadRefOfHref(href);
  if (!target) return null;
  const drawn = target.kind === 'card' ? <ThreadRefCard target={target} /> : <ThreadRefChip target={target} />;
  return { kind: 'open', href: hashOf(target), open: () => {}, wrap: () => drawn };
}
