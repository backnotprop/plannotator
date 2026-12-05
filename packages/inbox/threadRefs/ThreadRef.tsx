/**
 * A link to a thread in an agent's message, drawn as the thread it names (marked by threadRefs/text.ts, behind the
 * temporary `?threadref=` look switch, threadRefs/look.ts).
 *
 * - Chip, in the words: the person's own mention chip (its href ends `&mention`, so inbox.css paints it exactly as a
 *   sent mention: the thread mark and the tint), holding the thread's name as the list shows it now, then its state
 *   (threadRefs/state.ts) as a small mark with a few words. Its tooltip (ui's `Tip`) gives the state in full, the
 *   project and the computer.
 * - Card, for a link alone on its line: one compact row with the thread mark, the name and the state, then the project
 *   (and the computer when another one) and the first line of the thread's latest message. The whole card is the link.
 *
 * Both are plain links to `#thread=<id>`: App.tsx's link handler opens the thread in the window as a row does, and a
 * ⌘/Ctrl-click or a middle click opens a new tab, as every thread link does. The name is always the thread's own (so a
 * rename shows at once); the agent's link text shows only while the thread is looked up and when it is not found.
 * Not found: on this Inbox, a quiet chip with the agent's words (or "Thread not found"); at another address (another
 * Inbox altogether), the link exactly as the agent wrote it.
 */
import type { ReactNode } from 'react';
import { InlineMarkdown } from '@plannotator/ui/components/InlineMarkdown';
import type { LocalLinkResolution } from '@plannotator/ui/components/LocalLinkContext';
import { Icon } from '../icons';
import { Tip } from '../components/Tip';
import { useRelativeClock } from '../relativeTime';
import { threadRefState, type ThreadRefState } from './state';
import { threadRefOfHref, type ThreadRefTarget } from './text';
import { useThreadRef } from './useThreadRef';

const NOT_FOUND = 'Thread not found';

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

export function ThreadRefChip({ target }: { target: ThreadRefTarget }) {
  const found = useThreadRef(target.id);
  const now = useRelativeClock(found.status === 'found' && !!found.row?.steps_progress?.doing);
  if (found.status === 'missing' && target.from) return <AsWritten target={target} />;
  const href = `${hashOf(target)}&mention`;
  if (found.status !== 'found') {
    const words = target.said ?? (found.status === 'missing' ? NOT_FOUND : 'Thread');
    const chip = (
      <a href={href} className="ib-tref" data-tref-chip={target.id} data-tref-state={found.status}>
        {words}
      </a>
    );
    return found.status === 'missing' ? <Tip content="This thread is not in this Inbox">{chip}</Tip> : chip;
  }
  const state = found.row ? threadRefState(found.row, now, found.agentWorking) : null;
  return (
    <Tip content={<ChipTip name={found.name} state={state} project={found.project} machine={found.machine} />}>
      <a href={href} className="ib-tref" data-tref-chip={target.id} data-tref-state={state?.kind ?? 'found'} data-unread={found.row?.unread ? '' : undefined}>
        <bdi className="ib-tref-n">{found.name}</bdi>
        {state && state.kind !== 'calm' && (
          <span className="ib-tref-st" data-k={state.kind} aria-hidden="true">
            <StateIcon state={state} />
            {state.short}
          </span>
        )}
        {state && <span className="ib-sr">{`, ${state.words}`}</span>}
      </a>
    </Tip>
  );
}

export function ThreadRefCard({ target }: { target: ThreadRefTarget }) {
  const found = useThreadRef(target.id);
  const now = useRelativeClock(found.status === 'found' && !!found.row?.steps_progress?.doing);
  if (found.status === 'missing' && target.from) return <AsWritten target={target} />;
  const href = hashOf(target);
  const state = found.status === 'found' && found.row ? threadRefState(found.row, now, found.agentWorking) : null;
  const name = found.status === 'found' ? found.name : (target.said ?? (found.status === 'missing' ? NOT_FOUND : 'Thread'));
  const where = found.status === 'found' ? [found.project, found.machine].filter(Boolean).join(' · ') : found.status === 'missing' ? 'Not in this Inbox' : '';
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
    <a href={href} className="ib-tref-card" data-tref-card={target.id} data-tref-state={state?.kind ?? found.status} data-unread={found.status === 'found' && found.row?.unread ? '' : undefined}>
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
        {(where || preview) && <span className="ib-tref-cl2">{second}</span>}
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
  const target = threadRefOfHref(href);
  if (!target) return null;
  const drawn = target.kind === 'card' ? <ThreadRefCard target={target} /> : <ThreadRefChip target={target} />;
  return { kind: 'open', href: hashOf(target), open: () => {}, wrap: () => drawn };
}
