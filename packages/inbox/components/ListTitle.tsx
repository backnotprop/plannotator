/** The list's title in its header: a click reads the list again. With several Inboxes and no sidebar beside it, the whole list's title is their switcher. */
import { useCallback, useState, type ReactNode } from 'react';
import { Icon } from '../icons';
import { useInboxTitle } from '../inboxes/InboxHead';
import { inboxAppShortcuts } from '../shortcuts/app.shortcuts';
import { useShortcutAria, withShortcut } from '../shortcuts/hint';
import { ProjectName } from './ProjectName';
import { isTextCut, ProjectTipText, Tip } from './Tip';

export interface ListTitleProps {
  title: string;
  mark?: ReactNode;
  path: string | null;
  whole: boolean;
  /** The element that says what the button does, outside the heading. */
  hintId: string;
  onRefresh?: () => void;
  refreshSpin?: number | null;
}

export function ListTitle({ title, mark, path, whole, hintId, onRefresh, refreshSpin }: ListTitleProps) {
  /** Shift+R's name on the ↻ (approval "inbox-refresh-key"), gone with single keys off. */
  const refreshKeys = useShortcutAria({ scope: inboxAppShortcuts, action: 'refresh' });
  const refreshTip = withShortcut('Refresh', { scope: inboxAppShortcuts, action: 'refresh' });
  /** The name's tooltip without a project: the name while the header cuts it, else the ↻'s own "Refresh ⇧R". */
  const [titleCut, setTitleCut] = useState(false);
  const titleTipWhen = useCallback((trigger: Element) => {
    setTitleCut(isTextCut(trigger));
    return true;
  }, []);
  const inboxes = useInboxTitle(whole);
  if (inboxes.title) return <>{inboxes.sheet}{inboxes.title}</>;
  const own = onRefresh ? (
      <h1 dir="auto" className="ib-lhead-h">
        {/* Two tooltips, each on its own part: the name's (a project's full name and folder, never beside the name;
            else the name when the header cuts it, else the ↻'s), and the ↻'s, below it: "Refresh" with Shift+R's
            two keycaps (the owner, on #2911; withShortcut leaves the keys out with single keys or Show keys on
            buttons off, and Tip opens on no touch screen). The ↻'s box takes the gap, so no part of the button
            is without a tooltip. */}
        <button
          type="button"
          className="ib-lhead-title"
          onClick={onRefresh}
          aria-describedby={hintId}
          aria-keyshortcuts={refreshKeys}
          data-list-refresh=""
          data-refreshing={refreshSpin != null ? '' : undefined}
        >
          {mark && <span className="ib-lhead-mark">{mark}</span>}
          {path ? (
            <Tip content={<ProjectTipText name={title} root={path} />}>
              <span className="ib-lhead-tt"><ProjectName name={title} /></span>
            </Tip>
          ) : (
            <Tip content={titleCut ? title : refreshTip} when={titleTipWhen} side={titleCut ? 'top' : 'bottom'}>
              <span className="ib-lhead-tt">{title}</span>
            </Tip>
          )}
          <Tip content={refreshTip} side="bottom">
            <span className="ib-lhead-ic" data-list-refresh-icon="">
              <Icon key={refreshSpin ?? 'rest'} name="refresh" size={16} className="ib-ic-refresh" />
            </span>
          </Tip>
        </button>
      </h1>
    ) : (
      <Tip content={path ? <ProjectTipText name={title} root={path} /> : title} cut={!path}>
        <h1 dir="auto">
          {mark && <span className="ib-lhead-mark">{mark}</span>}
          {path ? <ProjectName name={title} /> : title}
        </h1>
      </Tip>
    );
  return <>{inboxes.sheet}{own}</>;
}
