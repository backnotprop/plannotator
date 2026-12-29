/**
 * Customize sidebar (approval "inbox-sidebar-customize", 2026-11-08, take B "the panel"): a small panel beside the
 * sidebar (a bottom sheet on a phone) that lists the sidebar's items in two groups, Top and Bottom, as they stand.
 * Each row: a grip, the item's icon and name, and a switch (a lock for Inbox and Settings, which never hide). The
 * logo heads Top and the Help ("?") and light/dark buttons sit under Settings: they hide, they do not move. Between
 * the groups, the sections that scroll there (Starred, Agents, Tags, Projects): they hide, they do not move.
 *
 * Moving: drag a grip (within a group or across), or press it (a click, Enter, Space) for Move up, Move down and
 * Move to top / bottom; no arrow keys, no new shortcut. "Start from" applies Default, All at top or Minimal ("Custom"
 * when none). "Reset to default" and Done at the foot; Escape and × close it too. Every change shows in the sidebar
 * at once and is saved for the person (sidebarLayout.ts).
 *
 * Opened from the sidebar's right-click menu and from Settings → General → Sidebar. Focus lands on its title and
 * goes back to what opened it.
 */
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { Menu } from '@base-ui/react/menu';
import {
  INBOX_SIDEBAR_DEFAULT,
  INBOX_SIDEBAR_PRESET_ORDER,
  INBOX_SIDEBAR_PRESETS,
  inboxSidebarCanStep,
  inboxSidebarHideable,
  inboxSidebarMove,
  inboxSidebarPreset,
  inboxSidebarSame,
  inboxSidebarShown,
  inboxSidebarStackOf,
  inboxSidebarStep,
  inboxSidebarToStack,
  type InboxSidebarItem,
  type InboxSidebarLayout,
  type InboxSidebarStack,
} from '@plannotator/core/inbox-sidebar';
import { GogglesMark } from '../agents/AgentsSection';
import { TagIcon } from './InitiativePeek';
import { useInboxAgents } from '../agentsList';
import { Icon } from '../icons';
import { usePhone } from '../phone';
import { useSuperOn } from '../super/superOn';
import { SwarmGlyph } from '../swarm/SwarmBadge';
import { useSwarmSwitch } from '../swarm/swarmOn';
import { sidebarItemIcon } from '../sidebarItems';
import { closeSidebarCustomizer, readSidebarLayout, useSidebarCustomizerOpen, useSidebarLayout, writeSidebarLayout } from '../sidebarLayout';
import { useSidebarItemLabel } from '../coordinator/sidebarItemLabel';
import { setSidebarItemShown, sidebarItemLocked, sidebarItemOn, sidebarListedItems } from '../sidebarShow';

function Grip() {
  return (
    <svg className="ib-sbc-grip-ic" viewBox="0 0 10 16" width="10" height="16" aria-hidden="true">
      {[3, 8, 13].map((y) => (
        <g key={y}>
          <circle cx="2.5" cy={y} r="1.3" />
          <circle cx="7.5" cy={y} r="1.3" />
        </g>
      ))}
    </svg>
  );
}

/** An item's icon; Agents draws the section's own goggles, Tags the tag's `#`. */
function ItemIcon({ item }: { item: InboxSidebarItem }) {
  return item === 'agents' ? <GogglesMark /> : item === 'tags' ? <TagIcon className="ib-ic" /> : item === 'swarms' ? <SwarmGlyph size={16} /> : <Icon name={sidebarItemIcon(item)} />;
}

type Drop = { stack: InboxSidebarStack; index: number };
type Drag = { item: InboxSidebarItem; y: number; dy: number; drop: Drop | null };

/** Where a drag at `y` lands: the group under it, and the place among that group's rows (counted without the dragged one). */
function dropAt(root: HTMLElement | null, layout: InboxSidebarLayout, item: InboxSidebarItem, y: number): Drop | null {
  for (const zone of root?.querySelectorAll<HTMLElement>('[data-sbc-zone]') ?? []) {
    const box = zone.getBoundingClientRect();
    if (y < box.top - 14 || y > box.bottom + 14) continue;
    const stack = zone.dataset.sbcZone as InboxSidebarStack;
    const rows = [...zone.querySelectorAll<HTMLElement>('[data-sbc-row]')].filter((el) => el.dataset.sbcRow !== item);
    const before = rows.find((row) => {
      const r = row.getBoundingClientRect();
      return y < r.top + r.height / 2;
    })?.dataset.sbcRow as InboxSidebarItem | undefined;
    const list = (stack === 'top' ? layout.top : layout.bottom).filter((other) => other !== item);
    return { stack, index: before ? list.indexOf(before) : list.length };
  }
  return null;
}

export function SidebarCustomizer({
  drawn,
  machines,
  reviewOnly,
  onOpen,
}: {
  drawn: ReadonlySet<InboxSidebarItem>;
  /** A machine is linked: the sidebar draws Agents even on an Inbox whose list names none. */
  machines?: boolean;
  /** The Inbox for code review only (reviewOnly.ts): Code review is held on, so Reviews is locked (sidebarShow.ts). */
  reviewOnly?: boolean;
  onOpen?: () => void;
}) {
  const open = useSidebarCustomizerOpen();
  const phone = usePhone();
  useSuperOn(); // the Routines slot's icon follows the switch (sidebarItemIcon)
  const swarmOn = useSwarmSwitch();
  const labelOf = useSidebarItemLabel();
  const layout = useSidebarLayout();
  const panel = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const [left, setLeft] = useState(12);
  const [drag, setDrag] = useState<Drag | null>(null);
  const close = () => closeSidebarCustomizer()?.focus({ preventScroll: true });
  useLayoutEffect(() => {
    if (!open) return;
    onOpen?.();
    const side = document.querySelector('.ib-side');
    const right = side?.getBoundingClientRect().right ?? 0;
    setLeft(Math.round(right > 0 ? right + 10 : 12));
    title.current?.focus({ preventScroll: true });
    // The sidebar may slide open (onOpen): place the panel beside it once it has.
    const later = window.setTimeout(() => {
      const now = document.querySelector('.ib-side')?.getBoundingClientRect().right ?? 0;
      if (now > 0) setLeft(Math.round(now + 10));
    }, 320);
    return () => window.clearTimeout(later);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const key = (event: KeyboardEvent) => {
      // A grip's own menu takes its Escape first.
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('[data-sbc-move-menu]')) return;
      event.preventDefault();
      close();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [open]);
  if (!open) return null;

  const preset = inboxSidebarPreset(layout);
  // Drawn rows, and Reviews with Code review off (its switch off: sidebarShow.ts), each in its saved place.
  const listed = sidebarListedItems(drawn, reviewOnly === true);
  const drawnIn = (stack: InboxSidebarStack) => (stack === 'top' ? layout.top : layout.bottom).filter((item) => listed.has(item));
  const startDrag = (item: InboxSidebarItem, event: ReactPointerEvent<HTMLElement>, onPress: () => void) => {
    // A touch never drags (the sheet scrolls under it): a tap is a click, which opens the grip's menu.
    if (event.button !== 0 || event.pointerType === 'touch') return;
    const y0 = event.clientY;
    const row = event.currentTarget.closest<HTMLElement>('[data-sbc-row]');
    const dy = y0 - (row?.getBoundingClientRect().top ?? y0);
    let moved = false;
    const move = (e: PointerEvent) => {
      if (!moved && Math.abs(e.clientY - y0) < 4) return;
      moved = true;
      setDrag({ item, y: e.clientY, dy, drop: dropAt(panel.current, readSidebarLayout(), item, e.clientY) });
    };
    const up = (e: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      setDrag(null);
      if (!moved) return onPress();
      const now = readSidebarLayout();
      const drop = e.type === 'pointerup' ? dropAt(panel.current, now, item, e.clientY) : null;
      if (drop) void writeSidebarLayout(inboxSidebarMove(now, item, drop.stack, drop.index));
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };
  const group = (stack: InboxSidebarStack) => {
    const items = drawnIn(stack);
    const rows: ReactNode[] = items.map((item) => <ItemRow key={item} item={item} layout={layout} drawn={drawn} listed={listed} reviewOnly={reviewOnly === true} lifted={drag?.item === item} onGrip={startDrag} />);
    if (drag?.drop?.stack === stack) {
      const rest = (stack === 'top' ? layout.top : layout.bottom).filter((item) => item !== drag.item);
      const before = rest[drag.drop.index];
      const at = before === undefined ? -1 : items.indexOf(before);
      rows.splice(at < 0 ? items.length : at, 0, <div key="drop" className="ib-sbc-gap" aria-hidden="true" />);
    }
    return (
      <div className="ib-sbc-zone" data-sbc-zone={stack} role="group" aria-labelledby={`ib-sbc-${stack}`}>
        <div className="ib-sbc-glabel" id={`ib-sbc-${stack}`}>
          {stack === 'top' ? 'Top' : 'Bottom'}
        </div>
        {stack === 'top' && drawn.has('logo') && <FixedRow item="logo" layout={layout} />}
        {rows.length ? rows : <div className="ib-sbc-empty">Drag items here</div>}
      </div>
    );
  };
  return (
    <>
      {phone && <div className="ib-sbc-scrim" aria-hidden="true" onClick={close} />}
      <div
        ref={panel}
        className="ib-sbc"
        role="dialog"
        aria-labelledby="ib-sbc-title"
        data-sidebar-customizer=""
        data-phone={phone ? '' : undefined}
        data-dragging={drag ? '' : undefined}
        style={phone ? undefined : { left }}
      >
        <div className="ib-sbc-head">
          <h2 id="ib-sbc-title" ref={title} tabIndex={-1}>
            Customize sidebar
          </h2>
          <button type="button" className="ib-sbc-x" aria-label="Close" onClick={close}>
            <Icon name="x" />
          </button>
        </div>
        <div className="ib-sbc-start" data-sidebar-preset={preset ?? 'custom'}>
          <span className="ib-sr" id="ib-sbc-start">
            Start from
          </span>
          <span className="ib-seg ib-seg-sm" role="group" aria-labelledby="ib-sbc-start" aria-describedby={preset ? undefined : 'ib-sbc-custom'}>
            {INBOX_SIDEBAR_PRESET_ORDER.map((choice) => (
              <button
                key={choice}
                type="button"
                className="ib-seg-o"
                aria-pressed={preset === choice}
                data-on={preset === choice ? '' : undefined}
                data-preset={choice}
                onClick={() => void writeSidebarLayout(INBOX_SIDEBAR_PRESETS[choice].layout)}
              >
                {INBOX_SIDEBAR_PRESETS[choice].label}
              </button>
            ))}
          </span>
          {!preset && (
            <span className="ib-sbc-custom" id="ib-sbc-custom">
              Custom
            </span>
          )}
        </div>
        <div className="ib-sbc-body">
          {group('top')}
          <FixedRow item="starred" layout={layout} />
          {swarmOn && !reviewOnly && <FixedRow item="swarms" layout={layout} />}
          {drawn.has('agents') && <AgentsRow layout={layout} machines={machines === true} />}
          {drawn.has('tags') && <FixedRow item="tags" layout={layout} />}
          <FixedRow item="projects" layout={layout} />
          {group('bottom')}
        </div>
        <div className="ib-sbc-foot">
          <button type="button" className="ib-btn ib-ghost ib-sm" disabled={inboxSidebarSame(layout, INBOX_SIDEBAR_DEFAULT)} onClick={() => void writeSidebarLayout(INBOX_SIDEBAR_DEFAULT)} data-sidebar-reset="">
            Reset to default
          </button>
          <button type="button" className="ib-btn ib-sm ib-pri" onClick={close} data-sidebar-done="">
            Done
          </button>
        </div>
      </div>
      {drag && (
        <div
          className="ib-sbc-ghost"
          aria-hidden="true"
          style={{ top: drag.y - drag.dy, left: (panel.current?.getBoundingClientRect().left ?? left) + 10, width: (panel.current?.getBoundingClientRect().width ?? 300) - 20 }}
        >
          <Grip />
          <ItemIcon item={drag.item} />
          {labelOf(drag.item)}
        </div>
      )}
    </>
  );
}

/** `locked`: never hides here (sidebarShow.ts: Inbox and Settings, and Reviews in the Inbox for code review only). */
/** `on`: the layout's, or a capability's row's capability (sidebarShow.ts `sidebarItemOn`). The switch stays put when flipped. */
function ShowSwitch({
  item,
  layout,
  locked = !inboxSidebarHideable(item),
  on = inboxSidebarShown(layout, item),
}: {
  item: InboxSidebarItem;
  layout: InboxSidebarLayout;
  locked?: boolean;
  on?: boolean;
}) {
  if (locked) {
    return (
      <span className="ib-sbc-lock" data-sbc-locked="">
        <Icon name="lock" />
        <span className="ib-sr">Always shown</span>
      </span>
    );
  }
  return (
    <button
      type="button"
      role="switch"
      className="ib-sw"
      aria-checked={on}
      aria-labelledby={`ib-sbc-l-${item}`}
      data-sidebar-switch={item}
      // Reviews: off or on turns Code review off or on, as its Settings switch does (sidebarShow.ts).
      onClick={() => setSidebarItemShown(item, !on)}
    />
  );
}

/** Agents, while the sidebar draws the section (as Sidebar.tsx decides: the list names agents, or a machine is linked). */
function AgentsRow({ layout, machines }: { layout: InboxSidebarLayout; machines: boolean }) {
  const agents = useInboxAgents();
  return agents !== null || machines ? <FixedRow item="agents" layout={layout} /> : null;
}

/** The logo (heads Top), the sections between the groups and the Settings row's buttons: they hide, they do not move. */
function FixedRow({ item, layout, sub }: { item: InboxSidebarItem; layout: InboxSidebarLayout; sub?: boolean }) {
  const labelOf = useSidebarItemLabel();
  return (
    <div className={`ib-sbc-row${sub ? ' ib-sbc-sub' : ' ib-sbc-fixed'}`} data-off={inboxSidebarShown(layout, item) ? undefined : ''} data-sbc-fixed={item}>
      <ItemIcon item={item} />
      <span className="ib-sbc-l" id={`ib-sbc-l-${item}`}>
        {labelOf(item)}
      </span>
      <ShowSwitch item={item} layout={layout} />
    </div>
  );
}

function ItemRow({
  item,
  layout,
  drawn,
  listed,
  reviewOnly,
  lifted,
  onGrip,
}: {
  item: InboxSidebarItem;
  layout: InboxSidebarLayout;
  drawn: ReadonlySet<InboxSidebarItem>;
  /** The rows the panel lists (sidebarShow.ts `sidebarListedItems`): a move steps past these. */
  listed: ReadonlySet<InboxSidebarItem>;
  reviewOnly: boolean;
  lifted: boolean;
  onGrip: (item: InboxSidebarItem, event: ReactPointerEvent<HTMLElement>, onPress: () => void) => void;
}) {
  const [menu, setMenu] = useState(false);
  const grip = useRef<HTMLButtonElement>(null);
  // A mouse or pen press is handled on its own (a drag, or the menu once it lets go): the click that follows is not.
  const pointerPress = useRef(false);
  const shown = (other: InboxSidebarItem) => listed.has(other);
  const on = sidebarItemOn(item, layout, drawn);
  const stack = inboxSidebarStackOf(layout, item);
  const name = useSidebarItemLabel()(item);
  const act = (next: InboxSidebarLayout) => {
    void writeSidebarLayout(next);
  };
  return (
    <>
      <div className="ib-sbc-row" data-sbc-row={item} data-off={on ? undefined : ''} data-lifted={lifted ? '' : undefined}>
        <button
          ref={grip}
          type="button"
          className="ib-sbc-grip"
          aria-label={`Move ${name}`}
          aria-haspopup="menu"
          aria-expanded={menu}
          data-sidebar-grip={item}
          onPointerDown={(event) => {
            pointerPress.current = event.button === 0 && event.pointerType !== 'touch';
            onGrip(item, event, () => setMenu(true));
          }}
          onClick={() => {
            if (pointerPress.current) {
              pointerPress.current = false;
              return;
            }
            // Enter, Space or a tap.
            setMenu(true);
          }}
        >
          <Grip />
        </button>
        <Menu.Root open={menu} onOpenChange={setMenu} modal={false}>
          <Menu.Portal container={grip.current?.closest<HTMLElement>('.pn-inbox') ?? undefined}>
            <Menu.Positioner className="ib-pm-pos ib-sbc-movepos" anchor={grip} side="bottom" align="start" sideOffset={4}>
              <Menu.Popup className="ib-pm" aria-label={`Move ${name}`} data-sbc-move-menu={item} finalFocus={grip}>
                <Menu.Item className="ib-pmi" disabled={!inboxSidebarCanStep(layout, item, -1, shown)} onClick={() => act(inboxSidebarStep(readSidebarLayout(), item, -1, shown))} data-sbc-move="up">
                  <Icon name="chevU" />
                  <span className="ib-pmi-l">Move up</span>
                </Menu.Item>
                <Menu.Item className="ib-pmi" disabled={!inboxSidebarCanStep(layout, item, 1, shown)} onClick={() => act(inboxSidebarStep(readSidebarLayout(), item, 1, shown))} data-sbc-move="down">
                  <Icon name="chevD" />
                  <span className="ib-pmi-l">Move down</span>
                </Menu.Item>
                <Menu.Separator className="ib-pm-sep" />
                <Menu.Item
                  className="ib-pmi"
                  onClick={() => act(inboxSidebarToStack(readSidebarLayout(), item, stack === 'top' ? 'bottom' : 'top'))}
                  data-sbc-move={stack === 'top' ? 'bottom' : 'top'}
                >
                  <Icon name={stack === 'top' ? 'arrowDown' : 'arrowUp'} />
                  <span className="ib-pmi-l">{stack === 'top' ? 'Move to bottom' : 'Move to top'}</span>
                </Menu.Item>
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
        <ItemIcon item={item} />
        <span className="ib-sbc-l" id={`ib-sbc-l-${item}`}>
          {name}
        </span>
        <ShowSwitch item={item} layout={layout} locked={sidebarItemLocked(item, reviewOnly)} on={on} />
      </div>
      {item === 'settings' && (['help', 'theme'] as const).filter(shown).map((sub) => <FixedRow key={sub} item={sub} layout={layout} sub />)}
    </>
  );
}
