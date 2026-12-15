import { type KeyboardEvent, type ReactNode, useEffect, useLayoutEffect, useRef } from "react";
import { HostTitle } from "../HostTitle";
import { SpaceLiveIcon, SpaceLiveName } from "./live";
import { type SpaceLabelsInput, spaceLabels } from "./labels";

export interface SpaceTab {
  readonly key: string;
  /** The tab's name: its text, hover text and close label. */
  readonly label: string;
  readonly icon?: ReactNode | undefined;
  /** A file name: mono, and it may shrink while not active. */
  readonly mono?: boolean | undefined;
  /** Beside the name, in the accent: "3 new". */
  readonly fresh?: string | undefined;
  readonly closable?: boolean | undefined;
  /** Draws the name itself; put `className` on the element holding the text. */
  readonly name?: ((className: string) => ReactNode) | undefined;
  /** Writes seen on this tab's document while an agent works on it (`editSeq`); the icon goes live and the name sweeps on each new one. */
  readonly pulse?: number | undefined;
}

const idPart = (key: string) => key.replace(/[^A-Za-z0-9_-]/gu, (c) => `_${c.codePointAt(0)?.toString(16) ?? ""}`);

const tabId = (idPrefix: string, key: string) => `${idPrefix}-tab-${idPart(key)}`;

/** Props for the element that draws a tab's body: it names its tab and the tab controls it. */
export const spaceTabPanelProps = (idPrefix: string, key: string) =>
  ({
    id: `${idPrefix}-panel-${idPart(key)}`,
    role: "tabpanel",
    "aria-labelledby": tabId(idPrefix, key),
    tabIndex: 0,
  }) as const;

const CloseMark = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden className="pn-space-tab-x">
    <path d="M3 3L9 9M9 3L3 9" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
  </svg>
);

/** Keep a child in the strip's view by scrolling the strip alone, never the page around it. */
const reveal = (strip: HTMLElement, child: Element | undefined) => {
  if (!(child instanceof HTMLElement)) return;

  const box = child.getBoundingClientRect();
  const left = box.left - strip.getBoundingClientRect().left + strip.scrollLeft;
  const right = left + box.width;

  if (left < strip.scrollLeft) strip.scrollLeft = left;
  else if (right > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = right - strip.clientWidth;
};

/**
 * The tabs beside a space's panel: the host says which tabs are open and draws
 * the active one's body itself (`spaceTabPanelProps`). The strip follows the
 * tabs pattern: one Tab stop, arrows, Home and End move between tabs and open
 * them, Delete closes a closable one, a middle click closes it too. It fades at
 * an edge that scrolls, takes the mouse wheel sideways, and keeps the active
 * tab in view.
 */
export const SpaceTabs = ({
  tabs,
  active,
  idPrefix,
  onOpen,
  onClose,
  trailing,
  labels: given,
}: {
  tabs: readonly SpaceTab[];
  active: string;
  /** Unique on the page: the tabs' and panels' ids start with it. */
  idPrefix: string;
  onOpen: (key: string) => void;
  onClose?: ((key: string) => void) | undefined;
  /** After the strip: Spaces puts its people row and document actions here. */
  trailing?: ReactNode;
  labels?: SpaceLabelsInput | undefined;
}) => {
  const labels = spaceLabels(given);
  const list = useRef<HTMLDivElement>(null);
  const refocus = useRef(false);
  const at = tabs.findIndex((tab) => tab.key === active);

  useEffect(() => {
    const el = list.current;

    if (el === null) return undefined;

    const fade = () => {
      const left = el.scrollLeft > 1;
      const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
      const next = left && right ? "both" : left ? "left" : right ? "right" : "";

      if (el.dataset["fade"] !== next) el.dataset["fade"] = next;
    };

    const wheel = (event: WheelEvent) => {
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX) || el.scrollWidth <= el.clientWidth) return;

      event.preventDefault();
      el.scrollLeft += event.deltaY;
    };

    const sizes = new ResizeObserver(fade);
    const kids = new MutationObserver(fade);

    sizes.observe(el);
    kids.observe(el, { childList: true });
    el.addEventListener("scroll", fade, { passive: true });
    el.addEventListener("wheel", wheel, { passive: false });

    return () => {
      sizes.disconnect();
      kids.disconnect();
      el.removeEventListener("scroll", fade);
      el.removeEventListener("wheel", wheel);
    };
  }, []);

  useLayoutEffect(() => {
    if (list.current !== null) reveal(list.current, list.current.children[at]);
  }, [at]);

  useLayoutEffect(() => {
    if (!refocus.current) return;

    refocus.current = false;
    list.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
  }, [tabs, active]);

  const close = (key: string) => {
    if (onClose === undefined) return;

    refocus.current = list.current?.contains(document.activeElement) === true;
    onClose(key);
  };

  const closable = (tab: SpaceTab) => tab.closable === true && onClose !== undefined;

  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    const from = tabs.findIndex((tab) => tab.key === (event.target as HTMLElement).dataset["key"]);
    const tab = tabs[from];

    if (tab === undefined) return;

    if (event.key === "Delete") {
      if (closable(tab)) {
        event.preventDefault();
        close(tab.key);
      }

      return;
    }

    const to =
      event.key === "ArrowRight"
        ? (from + 1) % tabs.length
        : event.key === "ArrowLeft"
          ? (from - 1 + tabs.length) % tabs.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? tabs.length - 1
              : undefined;

    const next = to === undefined ? undefined : tabs[to];

    if (next === undefined) return;

    event.preventDefault();
    onOpen(next.key);
    list.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(next.key)}"]`)?.focus();
  };

  return (
    <div className="pn-space-tabbar">
      <div ref={list} role="tablist" className="pn-space-tabs" onKeyDown={keys}>
        {tabs.map((tab) => {
          const on = tab.key === active;
          const name = `pn-space-tab-name${on ? " pn-space-tab-name-active" : ""}${tab.mono === true ? " pn-space-tab-name-mono" : ""}`;

          return (
            <div
              key={tab.key}
              role="presentation"
              className="pn-space-tab"
              data-active={on ? "" : undefined}
              data-mono={tab.mono === true ? "" : undefined}
              data-icon={tab.icon === undefined ? undefined : ""}
            >
              <HostTitle title={tab.label}>
                <button
                  type="button"
                  role="tab"
                  id={tabId(idPrefix, tab.key)}
                  aria-controls={spaceTabPanelProps(idPrefix, tab.key).id}
                  aria-selected={on}
                  aria-keyshortcuts={closable(tab) ? "Delete" : undefined}
                  tabIndex={on || (at === -1 && tab === tabs[0]) ? 0 : -1}
                  data-key={tab.key}
                  className="pn-space-tab-open"
                  onClick={() => {
                    onOpen(tab.key);
                  }}
                  onMouseDown={(event) => {
                    if (event.button === 1) event.preventDefault();
                  }}
                  onAuxClick={(event) => {
                    if (event.button === 1 && closable(tab)) close(tab.key);
                  }}
                >
                  {tab.icon !== undefined && (
                    <SpaceLiveIcon live={tab.pulse !== undefined} size={12}>
                      {tab.icon}
                    </SpaceLiveIcon>
                  )}
                  {tab.name === undefined ? (
                    <SpaceLiveName pulse={tab.pulse} className={name}>
                      {tab.label}
                    </SpaceLiveName>
                  ) : (
                    tab.name(name)
                  )}
                  {tab.pulse !== undefined && <span className="pn-space-sr">, {labels.liveTab}</span>}
                  {tab.fresh !== undefined && <span className="pn-space-tab-fresh">{tab.fresh}</span>}
                </button>
              </HostTitle>
              {closable(tab) && (
                <button
                  type="button"
                  tabIndex={-1}
                  aria-hidden
                  aria-label={labels.closeTab(tab.label)}
                  className="pn-space-tab-close"
                  onClick={() => {
                    close(tab.key);
                  }}
                >
                  <CloseMark />
                </button>
              )}
            </div>
          );
        })}
      </div>
      {trailing}
    </div>
  );
};
