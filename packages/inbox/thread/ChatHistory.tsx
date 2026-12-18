import { cloneElement, Component, isValidElement, startTransition, type HTMLAttributes, type ReactElement, type ReactNode, type RefObject } from 'react';
import { atEnd } from '../seenOnSight';
import { whenIdle } from '../fileStage';

// A batch commits in one task, so a key pressed then waits for it. Fill in only after typing pauses.
const QUIET_MS = 1000;

interface Props {
  body: RefObject<HTMLElement | null>;
  enabled: boolean;
  children: ReactNode[];
}

type Row = HTMLAttributes<HTMLElement> & { 'data-message-article'?: string; 'data-new'?: string };

function later({ enabled, children }: Props): string[] {
  if (!enabled) return [];
  const rows = children.filter((row): row is ReactElement<Row> => isValidElement<Row>(row) && !!row.props['data-message-article']);
  if (rows.length <= 4) return [];
  const ids = rows.map(row => row.props['data-message-article']!);
  const firstNew = rows.findIndex(row => row.props['data-new'] !== undefined);
  // Open at the newest end unless a new-message line needs the preceding message in view.
  // Always mount the tail immediately too, including an arriving reply or pending Send.
  if (firstNew === -1) return ids.slice(0, -4).reverse();
  return [...ids.slice(0, Math.max(0, firstNew - 1)).reverse(), ...ids.slice(firstNew + 4, -1)];
}

interface State { pending: string[] }
type Anchor = { row: HTMLElement; top: number; scroll: number } | null;

/** Keep the keyed articles and refs in reading order for the unread count. Only their
 * offscreen contents wait. A batch updates this subtree without redrawing the composer. */
export class ChatHistory extends Component<Props, State, Anchor> {
  state = { pending: later(this.props) };
  private cancel?: () => void;
  private typed = -Infinity;
  private onInput = () => { this.typed = performance.now(); };

  reveal(messageId: string): boolean {
    if (!this.state.pending.includes(messageId)) return false;
    this.setState({ pending: [] });
    return true;
  }

  static getDerivedStateFromProps(props: Props, state: State) {
    return !props.enabled && state.pending.length ? { pending: [] } : null;
  }

  // Short messages may not fill a screen. A scroll or a jump can also catch up
  // with the idle work. Never leave an unbuilt row in the reading area, and
  // build only those: the row above an unread landing starts at its edge.
  watch(body: HTMLElement) {
    if (!this.state.pending.length) return;
    const check = () => {
      if (!this.state.pending.length || !body.clientHeight) return;
      const edge = body.getBoundingClientRect();
      const near = new Set<string>();
      for (const row of body.querySelectorAll<HTMLElement>('[data-message-article][inert]')) {
        const top = row.getBoundingClientRect().top;
        if (top >= edge.top - 80 && top <= edge.bottom + 80) near.add(row.dataset.messageArticle!);
      }
      if (near.size) this.setState(({ pending }) => ({ pending: pending.filter((id) => !near.has(id)) }));
    };
    check();
    body.addEventListener('scroll', check, { passive: true });
    return () => body.removeEventListener('scroll', check);
  }

  componentDidMount() {
    document.addEventListener('keydown', this.onInput, true);
    document.addEventListener('input', this.onInput, true);
    this.schedule();
  }

  componentWillUnmount() {
    document.removeEventListener('keydown', this.onInput, true);
    document.removeEventListener('input', this.onInput, true);
    this.cancel?.();
  }

  getSnapshotBeforeUpdate(_: Props, prev: State): Anchor {
    if (prev.pending.length <= this.state.pending.length) return null;
    const body = this.props.body.current;
    if (!body || !body.clientHeight) return null;
    const edge = body.getBoundingClientRect().top;
    const rows = [...body.querySelectorAll<HTMLElement>('[data-message-article]:not([inert])')];
    // At the end the person may already be pressing the latest attachment.
    // Keep that report still even when part of the preceding row fits above it.
    const row = body.scrollTop > 0 && atEnd(body) ? rows.at(-1) : rows.find(r => r.getBoundingClientRect().bottom > edge);
    return row ? { row, top: row.getBoundingClientRect().top, scroll: body.scrollTop } : null;
  }

  componentDidUpdate(_: Props, _prev: State, anchor: Anchor) {
    const body = this.props.body.current;
    if (anchor && body?.contains(anchor.row) && body.scrollTop === anchor.scroll) {
      const delta = anchor.row.getBoundingClientRect().top - anchor.top;
      if (Math.abs(delta) >= 0.5) body.scrollTop += delta;
    }
    this.schedule();
  }

  private schedule() {
    if (!this.state.pending.length || this.cancel) return;
    const wait = this.typed + QUIET_MS - performance.now();
    if (wait > 0) {
      const timer = setTimeout(() => { this.cancel = undefined; this.schedule(); }, wait);
      this.cancel = () => clearTimeout(timer);
      return;
    }
    this.cancel = whenIdle(() => {
      this.cancel = undefined;
      if (performance.now() - this.typed < QUIET_MS) return this.schedule();
      startTransition(() => this.setState(({ pending }) => ({ pending: pending.slice(1) })));
    });
  }

  render() {
    if (!this.state.pending.length) return this.props.children;
    const pending = new Set(this.state.pending);
    return this.props.children.map(row => {
      if (!isValidElement<Row>(row) || !pending.has(row.props['data-message-article']!)) return row;
      return cloneElement(row, { inert: true, className: undefined }, null);
    });
  }
}
