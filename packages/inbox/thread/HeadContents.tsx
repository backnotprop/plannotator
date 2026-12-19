/**
 * PROPOSAL ONLY (`?head=c`, thread/headLook.ts): one control for what the thread holds. The bar's own buttons stay
 * mounted and hidden (headLook.css); each row here presses its button, so every view opens exactly as it does today.
 */
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Menu } from '@base-ui/react/menu';
import { Icon } from '../icons';
import { Tip } from '../components/Tip';
import { isPhone } from '../phone';
import { RefMarkIcon } from '../board/RefMark';
import { ListCheckGlyph } from '../threadPane/ListCheckGlyph';

interface Row { key: string; label: string; count: string; icon: ReactNode; press: () => void }

const KINDS: { key: string; at: string; label: (b: HTMLElement) => string; icon: ReactNode }[] = [
  { key: 'questions', at: '[data-questions-only-switch]', label: (b) => (b.getAttribute('aria-pressed') === 'true' ? 'Back to the whole thread' : 'Open questions'), icon: <Icon name="questionBubble" size={15} /> },
  { key: 'pane', at: '[data-thread-pane-button]', label: (b) => (b.getAttribute('aria-pressed') === 'true' ? 'Close Work and decisions' : 'Work and decisions'), icon: <ListCheckGlyph size={15} /> },
  { key: 'pulls', at: '[data-pr-button]', label: () => 'Pull requests', icon: <RefMarkIcon kind="pr" state="unknown" size={15} /> },
  { key: 'artifacts', at: '[data-artifacts-button]:not([aria-pressed="true"])', label: (b) => (b.getAttribute('aria-label')?.startsWith('Links') ? 'Links' : 'Artifacts'), icon: <Icon name="artifacts" size={15} /> },
];

function rowsOf(head: Element | null): Row[] {
  if (!head) return [];
  return KINDS.flatMap((kind) => {
    const button = head.querySelector<HTMLElement>(kind.at);
    if (!button) return [];
    const count = button.dataset.prN && button.dataset.prN !== '0' ? button.dataset.prN : (button.querySelector('.ib-artbtn-n')?.textContent ?? '').trim();
    return [{ key: kind.key, label: kind.label(button), count, icon: kind.icon, press: () => requestAnimationFrame(() => button.click()) }];
  });
}

export function HeadContents() {
  const mark = useRef<HTMLSpanElement>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [open, setOpen] = useState(false);
  // Drawn inside the window's root, so its styles reach the menu's icons.
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const sig = useRef('');
  useLayoutEffect(() => {
    const head = mark.current?.closest('.ib-phead') ?? null;
    setRoot(mark.current?.closest<HTMLElement>('.pn-inbox') ?? null);
    const read = () => {
      const next = rowsOf(head);
      const nextSig = next.map((r) => `${r.key}:${r.label}:${r.count}`).join('|');
      if (nextSig === sig.current) return;
      sig.current = nextSig;
      setRows(next);
    };
    read();
    if (!head || typeof MutationObserver === 'undefined') return;
    const watch = new MutationObserver(read);
    watch.observe(head, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['aria-pressed', 'data-pr-n', 'aria-label'] });
    return () => watch.disconnect();
  }, []);
  const phone = isPhone();
  return (
    <>
      <span ref={mark} hidden />
      {rows.length > 0 && (
        <Menu.Root open={open} onOpenChange={setOpen} modal={false}>
          <Tip content="In this thread">
            <Menu.Trigger className="ib-iconbtn ib-hc-btn" aria-label="In this thread" data-open={open ? '' : undefined} data-head-contents="">
              <Icon name="artifacts" size={17} />
            </Menu.Trigger>
          </Tip>
          <Menu.Portal container={root ?? undefined}>
            {phone && <Menu.Backdrop className="ib-pm-scrim" />}
            <Menu.Positioner className="ib-pm-pos" side="bottom" align="end" sideOffset={4} data-phone={phone ? '' : undefined}>
              <Menu.Popup className="ib-pm ib-hc-menu" aria-label="In this thread" data-head-contents-menu="">
                {rows.map((row) => (
                  <Menu.Item key={row.key} className="ib-pmi" label={row.label} onClick={row.press} data-head-contents-row={row.key}>
                    {row.icon}
                    {row.label}
                    {row.count !== '' && <span className="ib-hc-n">{row.count}</span>}
                  </Menu.Item>
                ))}
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
      )}
    </>
  );
}
