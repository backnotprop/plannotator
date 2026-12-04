/**
 * A stack's shape and who owns which layer, read from core's tree (`InboxPullStack.parents`, the one source of it):
 * what lands next, what each layer sits on, the next layer up, and which review thread a verdict on a layer (or on
 * the whole stack) goes to. Never from the layers' order in the list: a fork's second branch comes after the
 * first's upper layers there.
 */
import {
  inboxPullAncestors,
  inboxPullIsOpen,
  inboxPullLabel,
  inboxPullLandsNext,
  inboxPullParent,
  type InboxPull,
  type InboxPullLink,
  type InboxPullStack,
  type InboxReviewsAnswer,
} from '@plannotator/core/inbox-types';
import { stackLink } from '@plannotator/core/inbox-pull-handoff';

export { stackLink };

/**
 * The stack's link (`stackLink`) is a thread that only named the PR, not a review of it: Reviews lists the stack as
 * not reviewed (core `inboxReviewRows`: a thread owns a PR the person handed it, or one its latest review is of). An
 * ended agent's link is not live either way. Reviews' StackView, the thread's PR list and a stack's page read it here.
 */
export function linkOnlyNamed(stack: Pick<InboxPullStack, 'id'>, link: InboxPullLink | null, reviews: Pick<InboxReviewsAnswer, 'rows'> | null | undefined): boolean {
  return !!link && link.agent?.ended !== true && reviews?.rows.find((row) => row.stacks.some((s) => s.id === stack.id))?.reviewed === false;
}

type Links = Readonly<Record<string, InboxPullLink>>;

/** Open or a draft: core's `inboxPullIsOpen`, the one rule the server, the stacks and the hand-off use too. */
export const isOpen = inboxPullIsOpen;

/** The open layer a layer sits on, through merged layers between; null on none. */
function openUnder(stack: InboxPullStack, key: string): InboxPull | null {
  return inboxPullAncestors(stack, key).find(isOpen) ?? null;
}

/** The layer after this one in landing order: the first open layer that sits on it (a fork's sibling is not next); null at the top. */
export function nextLayer(stack: InboxPullStack, key: string): InboxPull | null {
  return stack.layers.find((l) => isOpen(l) && l.key !== key && openUnder(stack, l.key)?.key === key) ?? null;
}

/**
 * "Layer N of M" for an open layer, on its own line of the stack: N counts the open layers it sits on (through merged
 * ones) and itself; M adds the longest line of open layers above it. In a fork each branch counts only its own
 * layers, never a sibling's. Null for a layer that is not open.
 */
export function layerPosition(stack: InboxPullStack, key: string): { at: number; of: number } | null {
  const layer = stack.layers.find((l) => l.key === key);
  if (!layer || !isOpen(layer)) return null;
  const at = inboxPullAncestors(stack, key).filter(isOpen).length + 1;
  // Core's tree has no cycles; `seen` only keeps a bad one from looping.
  const above = (from: string, seen: Set<string>): number => {
    let most = 0;
    for (const l of stack.layers) {
      if (!isOpen(l) || seen.has(l.key) || openUnder(stack, l.key)?.key !== from) continue;
      most = Math.max(most, 1 + above(l.key, new Set(seen).add(l.key)));
    }
    return most;
  };
  return { at, of: at + above(key, new Set([key])) };
}

/** Where "Open the diff" starts (layer by layer): the next layer to land that is not a draft, else the next to land. */
export function startLayer(stack: InboxPullStack): InboxPull | null {
  const open = stack.layers.filter(isOpen);
  return open.find((l) => l.state === 'open') ?? open[0] ?? null;
}

/** The layer marked "Lands next": the lowest open one, only in a stack of several open layers. */
export function landsNextLayer(stack: InboxPullStack): InboxPull | null {
  const next = inboxPullLandsNext(stack);
  return next && stack.layers.filter(isOpen).length >= 2 ? next : null;
}

/**
 * "After #412" (it sits on an open layer), "Also on #9101" (a second layer on the same one: the stack forks there),
 * "On #411, merged", "Based on main" (the next to land, in a stack), "Based on dr/route53" (the next to land, alone,
 * on a branch that is not its repository's default one, when the forge said which that is), or null. Nothing is said
 * of a base no PR the Inbox read has as its head: its PR may be a teammate's the searches did not return.
 */
export function layerBaseWords(pull: InboxPull, stack: InboxPullStack): string | null {
  const under = inboxPullParent(stack, pull.key);
  if (under && isOpen(under)) {
    // Siblings by number: the first is "After", every other one "Also on" (a fork, not a chain).
    const first = stack.layers.find((l) => isOpen(l) && stack.parents[l.key] === under.key);
    return first && first.key !== pull.key ? `Also on ${inboxPullLabel(under)}` : `After ${inboxPullLabel(under)}`;
  }
  if (under) return `On ${inboxPullLabel(under)}, merged`;
  if (!isOpen(pull) || inboxPullLandsNext(stack)?.key !== pull.key) return null;
  if (stack.layers.length > 1) return `Based on ${pull.base}`;
  return pull.default_branch && pull.base !== pull.default_branch ? `Based on ${pull.base}` : null;
}

/** A row's chain of marks: every layer up to five; past that the first two, "+N", and the last two. */
export function chainMarks(layers: readonly InboxPull[]): (InboxPull | { more: number })[] {
  if (layers.length <= 5) return [...layers];
  return [layers[0]!, layers[1]!, { more: layers.length - 4 }, layers[layers.length - 2]!, layers[layers.length - 1]!];
}


/**
 * Where a verdict on one layer goes: that layer's own agent thread; else the thread of the nearest linked layer it
 * sits on (down its own line of the stack, never a sibling's); else, when only one thread links the stack, that one.
 * With several agents on one stack, each gets verdicts only for its own layers and the ones above them. Among the
 * person's own open layers only; null for a teammate's PR, which never takes a verdict here (the person reviews it
 * on the forge). In a fork, a thread that has an open layer on another branch was handed that branch's chain: a
 * thread handed #412 and #414 was never told about their sibling #413, so #413 has no agent until it is linked itself.
 */
export function layerVerdictLink(layer: InboxPull, stack: InboxPullStack, links: Links): InboxPullLink | null {
  if (!layer.mine) return null;
  if (links[layer.key]) return links[layer.key]!;
  // On this layer's own line: a layer it sits on, or one that sits on it.
  const onLine = (l: InboxPull) =>
    inboxPullAncestors(stack, layer.key).some((a) => a.key === l.key) || inboxPullAncestors(stack, l.key).some((a) => a.key === layer.key);
  const offBranch = (thread: string) =>
    isOpen(layer) && stack.layers.some((l) => l.key !== layer.key && isOpen(l) && links[l.key]?.thread_id === thread && !onLine(l));
  const owned = (l: InboxPull) => l.mine && isOpen(l) && !!links[l.key] && !offBranch(links[l.key]!.thread_id);
  const below = inboxPullAncestors(stack, layer.key).find(owned);
  if (below) return links[below.key]!;
  const linked = stack.layers.filter(owned);
  const threads = new Set(linked.map((l) => links[l.key]!.thread_id));
  return threads.size === 1 ? links[linked[0]!.key]! : null;
}

/**
 * Where a "Whole stack" verdict goes: the thread of the person's own lowest open linked layer, so a stack whose layers
 * several agents linked still sends it to one thread. A teammate's layers are skipped (their thread is not the
 * person's), so with a teammate's lower layer linked this can differ from `stackLink`, the thread the page names; in a
 * fork it can be a sibling branch's thread. With none of the person's layers linked, the layer's own
 * (`layerVerdictLink`), if any. Null for a teammate's PR, which never takes a verdict here.
 */
export function stackVerdictLink(layer: InboxPull, stack: InboxPullStack, links: Links): InboxPullLink | null {
  if (!layer.mine) return null;
  const owned = stack.layers.find((l) => l.mine && isOpen(l) && !!links[l.key]);
  return (owned ? links[owned.key]! : null) ?? layerVerdictLink(layer, stack, links);
}
