/**
 * Highlights that leave the page's own text nodes where React put them.
 *
 * web-highlighter paints by putting a copy of a text node in its mark and taking the node itself out of the page, and
 * takes a mark off by merging the words into the node after it, dropping the one before. React still holds those nodes:
 * the next part it draws beside one goes "before a node that is not a child", which throws and takes the view down.
 * Here the node stays, empty, before a mark on its words, and gets them back when the mark goes.
 */
import type Highlighter from '@plannotator/web-highlighter';
import type { SelectedNodeLike } from './selectionBoundary';

const MARK = 'mark[data-highlight-id]';
const isText = (node: Node | null): node is Text => node?.nodeType === Node.TEXT_NODE;

export function keepOwnTextNodes(highlighter: Highlighter) {
  /** Text nodes a highlight made: never React's. */
  const made = new WeakSet<Node>();

  /** Give the words of each made node back to the text node before it. */
  const join = (nodes: readonly Node[]) => {
    for (const node of nodes) {
      const before = node.previousSibling;
      if (!isText(node) || !made.has(node) || !isText(before)) continue;
      before.appendData(node.data);
      node.remove();
    }
  };

  const remove = highlighter.remove.bind(highlighter);
  highlighter.remove = (id: string) => {
    // Between two comments, the library has no text beside the mark to merge into.
    const gone = id ? [...document.querySelectorAll<HTMLElement>(MARK)].filter((mark) => mark.dataset.highlightId === id && !mark.dataset.highlightIdExtra) : [];
    const fences = gone.map((mark) => {
      const fence = [document.createComment(''), document.createComment('')] as const;
      mark.before(fence[0]);
      mark.after(fence[1]);
      return fence;
    });
    try {
      remove(id);
    } finally {
      for (const [from, to] of fences) {
        const words: Node[] = [];
        for (let node = from.nextSibling; node && node !== to; node = node.nextSibling) {
          if (isText(node)) made.add(node);
          words.push(node);
        }
        if (to.nextSibling) words.push(to.nextSibling);
        from.remove();
        to.remove();
        join(words);
      }
    }
  };

  return {
    /** The library split the ends of a selection: the later half of each is a node it made. */
    split(selected: readonly SelectedNodeLike[]) {
      for (const { $node, splitType } of selected as readonly (SelectedNodeLike & { splitType?: string })[]) {
        const node = $node as Node;
        if (splitType === 'head' || splitType === 'both') made.add(node);
        if ((splitType === 'tail' || splitType === 'both') && node.nextSibling) made.add(node.nextSibling);
      }
    },
    /** The nodes to paint: a made one for each of the page's own, which stays before it. */
    standIns(selected: SelectedNodeLike[]): SelectedNodeLike[] {
      return selected.map((one) => {
        const node = one.$node as Node;
        if (!isText(node) || made.has(node) || node.parentElement?.closest(MARK)) return one;
        const words = document.createTextNode(node.data);
        made.add(words);
        node.after(words);
        node.data = '';
        return { ...one, $node: words };
      });
    },
  };
}
