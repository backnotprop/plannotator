import { type ReactNode, useEffect, useLayoutEffect, useRef } from "react";
import { type SpaceLabelsInput, spaceLabels } from "./labels";

export interface SpaceTab {
  readonly key: string;
  /** The tab's name: its text, title and close label. */
  readonly label: string;
  readonly icon?: ReactNode | undefined;
  /** A file name: mono, and it may shrink while not active. */
  readonly mono?: boolean | undefined;
  /** Beside the name, in the accent: "3 new". */
  readonly fresh?: string | undefined;
  readonly closable?: boolean | undefined;
  /** Draws the name itself (Spaces animates a live one); put `className` on the element holding the text. */
  readonly name?: ((className: string) => ReactNode) | undefined;
}

const CloseMark = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden className="pn-space-tab-x">
    <path d="M3 3L9 9M9 3L3 9" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
  </svg>
);

const Tab = ({
  tab,
  active,
  closeLabel,
  onOpen,
  onClose,
}: {
  tab: SpaceTab;
  active: boolean;
  closeLabel: string;
  onOpen: () => void;
  onClose: (() => void) | undefined;
}) => {
  const name = `pn-space-tab-name${active ? " pn-space-tab-name-active" : ""}${tab.mono === true ? " pn-space-tab-name-mono" : ""}`;

  return (
    <div
      className="pn-space-tab"
      data-active={active ? "" : undefined}
      data-mono={tab.mono === true ? "" : undefined}
      data-icon={tab.icon === undefined ? undefined : ""}
    >
      <button
        type="button"
        role="tab"
        aria-selected={active}
        title={tab.label}
        className="pn-space-tab-open"
        onClick={onOpen}
        onAuxClick={(event) => {
          if (event.button === 1) onClose?.();
        }}
      >
        {tab.icon}
        {tab.name === undefined ? <span className={name}>{tab.label}</span> : tab.name(name)}
        {tab.fresh !== undefined && <span className="pn-space-tab-fresh">{tab.fresh}</span>}
      </button>
      {onClose !== undefined && (
        <button type="button" aria-label={closeLabel} className="pn-space-tab-close" onClick={onClose}>
          <CloseMark />
        </button>
      )}
    </div>
  );
};

/**
 * The tabs beside a space's panel: the host says which tabs are open and draws
 * the active one's body itself. The strip fades at an edge that scrolls and
 * keeps the active tab in view; a middle click closes a closable tab.
 */
export const SpaceTabs = ({
  tabs,
  active,
  onOpen,
  onClose,
  trailing,
  labels: given,
}: {
  tabs: readonly SpaceTab[];
  active: string;
  onOpen: (key: string) => void;
  onClose?: ((key: string) => void) | undefined;
  /** After the strip: Spaces puts its people row and document actions here. */
  trailing?: ReactNode;
  labels?: SpaceLabelsInput | undefined;
}) => {
  const labels = spaceLabels(given);
  const list = useRef<HTMLDivElement>(null);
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

    const sizes = new ResizeObserver(fade);
    const kids = new MutationObserver(fade);

    sizes.observe(el);
    kids.observe(el, { childList: true });
    el.addEventListener("scroll", fade, { passive: true });

    return () => {
      sizes.disconnect();
      kids.disconnect();
      el.removeEventListener("scroll", fade);
    };
  }, []);

  useLayoutEffect(() => {
    list.current?.children[at]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [at]);

  return (
    <>
      <div ref={list} role="tablist" className="pn-space-tabs">
        {tabs.map((tab) => (
          <Tab
            key={tab.key}
            tab={tab}
            active={tab.key === active}
            closeLabel={labels.closeTab(tab.label)}
            onOpen={() => {
              onOpen(tab.key);
            }}
            onClose={
              tab.closable === true && onClose !== undefined
                ? () => {
                    onClose(tab.key);
                  }
                : undefined
            }
          />
        ))}
      </div>
      {trailing}
    </>
  );
};
