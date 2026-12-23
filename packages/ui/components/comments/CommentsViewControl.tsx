import { EyeOff, List, MessageSquare, MessageSquareOff, PanelRight } from 'lucide-react';

import { cn } from '../../lib/utils';
import { Button } from '../ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu';
import type { CommentsView } from './commentsView';

/** The control's words. Every one can be replaced through `labels`. */
export interface CommentsViewControlLabels {
  /** The button's name and tooltip, and the menu's name. Labels are used as given, never changed in case. */
  comments: string;
  beside: string;
  list: string;
  hidden: string;
  /** The button's name while `pending`. */
  pending: string;
}

const DEFAULT_LABELS: CommentsViewControlLabels = {
  comments: 'Comments',
  beside: 'Beside the text',
  list: 'List',
  hidden: 'Hidden',
  pending: 'Comments, not available yet',
};

/** The pressed look: the quiet fill, with the hover one step up. */
const PRESSED = 'bg-muted text-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-accent';

export interface CommentsViewControlProps {
  view: CommentsView;
  onChoose: (next: CommentsView) => void;
  /** Open threads, shown after the icon when above zero. `undefined`: not known yet, nothing shown. */
  count: number | undefined;
  /** Comments cannot be used yet: the button is disabled. Default false. */
  pending?: boolean;
  /** The page can draw comments beside the text. `false`: the control is one button that opens and closes the list. Default true. */
  besideAvailable?: boolean;
  /** The one button's press when `besideAvailable` is false. */
  onToggleList?: () => void;
  /** Moves the menu along its edge, to clear a neighbour of the host's. Default 0. */
  menuAlignOffset?: number;
  labels?: Partial<CommentsViewControlLabels>;
}

/**
 * The switch between the three comment views (`useCommentsView`): a small
 * ghost button that opens a menu of Beside the text, List and Hidden. On a
 * page that cannot draw comments beside the text it is a plain toggle for the
 * list. Built on the package's `Button` and `DropdownMenu`.
 *
 * Hooks for a host's styles and tests: `data-comments-view` on the button
 * (the view, or `closed` on the toggle), `data-comments-view-menu` on the
 * menu and `data-comments-view-option` on each choice.
 */
export function CommentsViewControl({
  view,
  onChoose,
  count,
  pending = false,
  besideAvailable = true,
  onToggleList,
  menuAlignOffset = 0,
  labels,
}: CommentsViewControlProps) {
  const words = { ...DEFAULT_LABELS, ...labels };
  const counted = count === undefined ? '' : `, ${count}`;
  if (!besideAvailable) {
    const open = view === 'list';
    return (
      <Button
        variant="ghost"
        size="xs"
        disabled={pending}
        data-comments-view={open ? 'list' : 'closed'}
        aria-pressed={open}
        onClick={onToggleList}
        className={cn('shrink-0', open && PRESSED)}
        aria-label={pending ? words.pending : `${words.comments}${counted}`}
        title={words.comments}
      >
        <MessageSquare className="size-3.5" aria-hidden="true" />
        <span className="sr-only">{words.comments}</span>
        {count !== undefined && count > 0 && <span className="text-xs tabular-nums">{count}</span>}
      </Button>
    );
  }
  const Icon = view === 'hidden' ? MessageSquareOff : MessageSquare;
  const shownCount = view !== 'hidden' && count !== undefined && count > 0;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="xs"
            disabled={pending}
            data-comments-view={view}
            className={cn('shrink-0', view === 'list' && PRESSED)}
            aria-label={pending ? words.pending : `${words.comments}${counted}, ${words[view]}`}
            title={words.comments}
          >
            <Icon className="size-3.5" aria-hidden="true" />
            <span className="sr-only">{words.comments}</span>
            {shownCount && <span className="text-xs tabular-nums">{count}</span>}
          </Button>
        }
      />
      <DropdownMenuContent align="end" alignOffset={menuAlignOffset} className="min-w-44" data-comments-view-menu="">
        <DropdownMenuRadioGroup
          aria-label={words.comments}
          value={view}
          onValueChange={(next) => onChoose(next as CommentsView)}
        >
          <DropdownMenuRadioItem value="beside" closeOnClick data-comments-view-option="beside">
            <PanelRight aria-hidden="true" />
            {words.beside}
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="list" closeOnClick data-comments-view-option="list">
            <List aria-hidden="true" />
            {words.list}
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="hidden" closeOnClick data-comments-view-option="hidden">
            <EyeOff aria-hidden="true" />
            {words.hidden}
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
