/**
 * The "since you were last here" lines under a coordinator's greeting (docs/agent-guides/inbox-coordinator.md; owner's
 * yes, 2026-12-03): the coordinator curates them; the person clears them. Pointing at a line, or focusing it, shows a
 * small × at its end ("Clear this line"; always shown on a touch screen or a phone); with two lines or more, a quiet
 * "Clear" after the last one clears every line shown. Gone at once; refused, they come back with the Inbox's toast. No
 * confirmation. What is cleared stays cleared (coordinator-cleared.ts): the coordinator is told, in its `person` view.
 */
import { useLayoutEffect, useRef } from 'react';
import { computeListIndices, parseMarkdownToBlocks, resolveReferenceLinks } from '@plannotator/core/markdown-blocks';
import { clearedKey, withCleared } from '../../shared/inbox/coordinator-cleared';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import type { InboxToastModel } from '../components/Toast';
import { Icon } from '../icons';
import { errorToast } from '../toastError';
import { SinceLine } from './CoordinatorChat';
import { coordinatorWrites } from './coordinatorStore';
import type { CoordinatorLines } from './useCoordinatorLines';

export type CoordinatorToast = (toast: Omit<InboxToastModel, 'id'>) => void;

interface Props {
  coordinator: InboxCoordinator;
  /** The summary's lines the person has not cleared, in order (none: nothing is drawn). */
  shown: readonly string[];
  lines: CoordinatorLines;
  onOpen: (thread: string) => void;
  phone: boolean;
  onToast?: CoordinatorToast;
  /** Where focus goes when no line is left (the block itself). */
  onEmptied: () => void;
}

/** Each old plain line and each list item keeps its own ×. A table, quote or fence needs its source lines together. */
function recapItems(summary: string, shown: readonly string[]) {
  // Keep blanks within fenced code and between a reference link and its definition.
  const source = summary.split('\n').filter((line) => !line.trim() || shown.includes(line));
  const markdown = source.join('\n');
  if (resolveReferenceLinks(markdown) !== markdown) return [{ text: markdown, lines: shown }];
  const blocks = parseMarkdownToBlocks(markdown, { frontmatter: false });
  const numbers = computeListIndices(blocks);
  const items: { text: string; lines: readonly string[] }[] = [];
  for (const [i, block] of blocks.entries()) {
    const part = source.slice(block.startLine - 1, (blocks[i + 1]?.startLine ?? source.length + 1) - 1);
    const lines = part.filter((line) => line.trim());
    if (block.type === 'paragraph') {
      for (const text of lines) items.push({ text, lines: [text] });
    } else {
      // Separate viewers for the × buttons still share the list's numbering.
      const text = part.join('\n').trimEnd();
      items.push({ text: numbers[i] == null ? text : text.replace(/^(\s*)\d+/, (_, indent) => indent + numbers[i]), lines });
    }
  }
  return items;
}

export function PresenceLines({ coordinator, shown, lines, onOpen, phone, onToast, onEmptied }: Props) {
  const box = useRef<HTMLDivElement>(null);
  // After a press removed a line with focus on its ×: the line now at that place (else the one before) takes it.
  const refocus = useRef<number | null>(null);
  useLayoutEffect(() => {
    const at = refocus.current;
    if (at === null) return;
    refocus.current = null;
    const buttons = box.current?.querySelectorAll<HTMLButtonElement>('[data-co-clear-one]');
    const next = buttons?.[Math.min(at, buttons.length - 1)];
    if (next) next.focus();
    else onEmptied();
  });
  const clear = (texts: readonly string[], focusAt: number | null) => {
    refocus.current = focusAt;
    coordinatorWrites.clear(coordinator.id, texts, { withCleared, clearedKey }).catch((cause) => onToast?.(errorToast(cause, 'That did not work; try again.')));
  };
  // Focus follows only when the press had it (a key, or a click that focused the button).
  const focused = (event: { detail: number; currentTarget: Element }) => event.detail === 0 || document.activeElement === event.currentTarget;
  if (shown.length === 0) return null;
  const items = recapItems(coordinator.summary?.text ?? '', shown);
  return (
    <div className="ib-co-pres-lines" ref={box} data-co-touch={phone ? '' : undefined}>
      {items.map((item, i) => (
        <SinceLine
          key={`${i}:${item.text}`}
          text={item.text}
          lines={lines}
          onOpen={onOpen}
          end={
            <button type="button" className="ib-co-x" aria-label={item.lines.length > 1 ? 'Clear this block' : 'Clear this line'} data-co-clear-one="" onClick={(e) => clear(item.lines, focused(e) ? i : null)}>
              <Icon name="x" size={12} />
            </button>
          }
        />
      ))}
      {items.length >= 2 && (
        <button type="button" className="ib-co-clearall" data-co-clear-all="" onClick={(e) => clear(shown, focused(e) ? 0 : null)}>
          Clear
        </button>
      )}
    </div>
  );
}
