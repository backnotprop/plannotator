import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from 'react';
import type { InputMethod } from '../types';
import {
  buildSemanticTargetGraph,
  createSemanticTargetRange,
  resolveSemanticTargetAtPoint,
  type SemanticTarget,
} from '../utils/blockTargeting';
import { followableLinkOf, LINK_HOLD_PIN_MS, LINK_HOLD_SLOP_PX } from '../utils/followableLink';

/** After a hold pinned, how long its release may still send a click that is swallowed (the bridge's 800 ms). */
const HOLD_RELEASE_CLICK_MS = 800;
/** A hold's release never seen (the bridge's `HOLD_SWALLOW_MAX_MS`). */
const HOLD_SWALLOW_MAX_MS = 10000;

/**
 * Every mounted document's touch-hold start, behind ONE window touchstart
 * listener (capture): a thread mounts one document per message, so a listener
 * per document would grow with the thread.
 */
const touchStartHandlers = new Set<(e: TouchEvent) => void>();
const dispatchTouchStart = (e: TouchEvent) => {
  for (const handler of [...touchStartHandlers]) handler(e);
};
function onWindowTouchStart(handler: (e: TouchEvent) => void): () => void {
  if (touchStartHandlers.size === 0) {
    window.addEventListener('touchstart', dispatchTouchStart, { capture: true, passive: true });
  }
  touchStartHandlers.add(handler);
  return () => {
    touchStartHandlers.delete(handler);
    if (touchStartHandlers.size === 0) window.removeEventListener('touchstart', dispatchTouchStart, true);
  };
}

/** Inputs for pointer Pinpoint targeting within one rendered document. */
export interface UsePinpointOptions {
  containerRef: RefObject<HTMLElement | null>;
  inputMethod: InputMethod;
  /** Disable when toolbar/popover/diff is active */
  enabled: boolean;
  /** Submit a text range through the shared annotation pipeline. */
  onSelectRange: (range: Range) => void;
  /** Handle code block clicks (needs special annotation path) */
  onCodeBlockClick: (blockId: string, element: HTMLElement) => void;
}

/** Live pointer-owned state returned by `usePinpoint`. */
export interface UsePinpointReturn {
  /** Live target from the canonical semantic graph under the pointer. */
  hoverTarget: SemanticTarget | null;
  /** Release pointer-owned feedback so keyboard navigation can take over. */
  clearHover: () => void;
}

/**
 * Whether the document's selection is a drag that covers `link`: the click
 * that ends such a drag neither follows nor pins (the HTML viewer's
 * `dragEndedClick`).
 */
function dragSelectionReaches(link: Element): boolean {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return false;
  try {
    return selection.getRangeAt(0).intersectsNode(link);
  } catch {
    return false;
  }
}

/** Pin a resolved target: a code block through its own path, anything else as a text range. */
function pinResolved(
  container: HTMLElement,
  resolved: SemanticTarget,
  onSelectRange: (range: Range) => void,
  onCodeBlockClick: (blockId: string, element: HTMLElement) => void,
) {
  if (resolved.kind === 'code') {
    // Route to existing code block annotation path
    const codeBlockContainer = container.querySelector(`[data-block-id="${resolved.blockId}"]`) as HTMLElement;
    if (codeBlockContainer) {
      onCodeBlockClick(resolved.blockId, codeBlockContainer);
    }
    return;
  }

  // Create a text-level Range spanning the target element's content.
  // web-highlighter needs ranges anchored to text nodes, not elements.
  const range = createSemanticTargetRange(resolved);
  if (!range) return;

  onSelectRange(range);
}

/**
 * Resolve pointer hover and clicks through the canonical semantic target graph.
 *
 * The hook mutates only its transient hover marker and removes it when disabled
 * or unmounted.
 */
export function usePinpoint({
  containerRef,
  inputMethod,
  enabled,
  onSelectRange,
  onCodeBlockClick,
}: UsePinpointOptions): UsePinpointReturn {
  const [hoverTarget, setHoverTarget] = useState<SemanticTarget | null>(null);
  const hoverElementRef = useRef<HTMLElement | null>(null);

  const isActive = inputMethod === 'pinpoint' && enabled;
  // Read by the touch hold, whose listeners outlive a disarm (see below).
  const activeRef = useRef(isActive);
  activeRef.current = isActive;
  const onSelectRangeRef = useRef(onSelectRange);
  onSelectRangeRef.current = onSelectRange;
  const onCodeBlockClickRef = useRef(onCodeBlockClick);
  onCodeBlockClickRef.current = onCodeBlockClick;
  const clearHover = useCallback(() => {
    hoverElementRef.current?.removeAttribute('data-pinpoint-hover');
    hoverElementRef.current = null;
    setHoverTarget(null);
  }, []);

  // Clear hover when deactivated
  useEffect(() => {
    if (!isActive) {
      clearHover();
    }
  }, [clearHover, isActive]);

  // Mousemove / touchstart — resolve target and update hover state
  useEffect(() => {
    const container = containerRef.current;
    if (!isActive || !container) return;

    let graph = buildSemanticTargetGraph(container);
    let graphIsDirty = false;
    const liveGraph = () => {
      if (graphIsDirty) {
        graph = buildSemanticTargetGraph(container);
        graphIsDirty = false;
      }
      return graph;
    };
    const observer = new MutationObserver(() => {
      graphIsDirty = true;
    });
    observer.observe(container, { childList: true, subtree: true });

    // Cmd/Ctrl state, read from each pointer move and from the keys, and the
    // last pointer position so a key press can redraw the hover in place.
    let modifierHeld = false;
    let lastPointer: { clientX: number; clientY: number; target: HTMLElement } | null = null;

    const updateHover = (clientX: number, clientY: number, target: HTMLElement) => {
      // A followable link shows no pin outline until Cmd/Ctrl is held, so the
      // outline matches what a click will do (a plain click follows it).
      if (!modifierHeld && followableLinkOf(target)) {
        clearHover();
        return;
      }
      const resolved = resolveSemanticTargetAtPoint(
        liveGraph(),
        target,
        { clientX, clientY },
      );

      if (resolved) {
        if (resolved.element !== hoverElementRef.current) {
          hoverElementRef.current?.removeAttribute('data-pinpoint-hover');
          resolved.element.setAttribute('data-pinpoint-hover', '');
          hoverElementRef.current = resolved.element;
          setHoverTarget(resolved);
        }
      } else {
        clearHover();
      }
    };

    const handleMouseMove = (e: MouseEvent) => {
      modifierHeld = e.metaKey || e.ctrlKey;
      lastPointer = { clientX: e.clientX, clientY: e.clientY, target: e.target as HTMLElement };
      watchKeys(true);
      updateHover(e.clientX, e.clientY, e.target as HTMLElement);
    };

    const handleModifierKey = (e: KeyboardEvent) => {
      if (e.key !== 'Meta' && e.key !== 'Control') return;
      modifierHeld = e.metaKey || e.ctrlKey;
      if (lastPointer) updateHover(lastPointer.clientX, lastPointer.clientY, lastPointer.target);
    };

    const handleTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      // Touch has no modifier: a tap on a link follows it, so it gets no hover.
      modifierHeld = false;
      lastPointer = null;
      watchKeys(false);
      const touch = e.touches[0];
      const target = document.elementFromPoint(touch.clientX, touch.clientY) as HTMLElement;
      if (target) updateHover(touch.clientX, touch.clientY, target);
    };

    const handleMouseLeave = () => {
      lastPointer = null;
      watchKeys(false);
      clearHover();
    };

    // Cmd/Ctrl released in another window (Cmd-Tab away) sends no keyup here:
    // drop the held modifier so a link's pin outline does not stay drawn.
    const handleBlur = () => {
      if (!modifierHeld) return;
      modifierHeld = false;
      if (lastPointer) updateHover(lastPointer.clientX, lastPointer.clientY, lastPointer.target);
    };

    // The keys and blur matter only while the pointer is over this document,
    // so the window listens for them only then: a thread mounts one document
    // per message, and listeners per message would grow with the thread.
    let keysWatched = false;
    const watchKeys = (on: boolean) => {
      if (on === keysWatched) return;
      keysWatched = on;
      if (on) {
        window.addEventListener('keydown', handleModifierKey);
        window.addEventListener('keyup', handleModifierKey);
        window.addEventListener('blur', handleBlur);
      } else {
        window.removeEventListener('keydown', handleModifierKey);
        window.removeEventListener('keyup', handleModifierKey);
        window.removeEventListener('blur', handleBlur);
      }
    };

    // Armed: on a screen without hover, theme.css turns off the link callout so
    // a press-and-hold on a link can pin it (the touch hold below).
    container.setAttribute('data-pinpoint-armed', '');
    container.addEventListener('mousemove', handleMouseMove);
    container.addEventListener('mouseleave', handleMouseLeave);
    container.addEventListener('touchstart', handleTouchStart, { passive: true });

    return () => {
      observer.disconnect();
      hoverElementRef.current?.removeAttribute('data-pinpoint-hover');
      hoverElementRef.current = null;
      container.removeAttribute('data-pinpoint-armed');
      container.removeEventListener('mousemove', handleMouseMove);
      container.removeEventListener('mouseleave', handleMouseLeave);
      container.removeEventListener('touchstart', handleTouchStart);
      watchKeys(false);
    };
  }, [clearHover, isActive, containerRef]);

  // Touch: a tap on a followable link follows it (the click handler below takes
  // it as a plain click) and a press-and-hold of LINK_HOLD_PIN_MS pins it, as a
  // Cmd/Ctrl-click does: the HTML viewer bridge's rule (the owner's amendment
  // to `html-link-click`). A finger that moves past LINK_HOLD_SLOP_PX (a
  // scroll), a second finger or a scroll cancels the hold. While a hold is in
  // progress its link carries `data-pinpoint-link-hold` (theme.css: no link
  // callout, no native selection under the finger), and Android's contextmenu,
  // its long-press signal, fires the hold at once. The release of a hold that
  // pinned never follows the link: its touchend is cancelled so no click is
  // synthesized, and a click that still arrives is swallowed once. Not tied to
  // `isActive`: the pin opens the composer, which disarms Pinpoint while the
  // finger is still down, and that release must still not open the link.
  // Touch events only, so a mouse is never affected.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let hold: {
      timer: ReturnType<typeof setTimeout>;
      x: number;
      y: number;
      id: number;
      target: HTMLElement;
      link: Element;
    } | null = null;
    // After a hold pinned, until its release's click (if any) is swallowed or
    // the next gesture starts.
    let held: { link: Element; released: boolean; until: number } | null = null;

    const cancelHold = () => {
      if (!hold) return;
      clearTimeout(hold.timer);
      hold.link.removeAttribute('data-pinpoint-link-hold');
      hold = null;
      syncGesture();
    };
    const endHeld = () => {
      held?.link.removeAttribute('data-pinpoint-link-hold');
      held = null;
      syncGesture();
    };
    const releaseHeld = () => {
      if (!held || held.released) return;
      held.released = true;
      held.until = Date.now() + HOLD_RELEASE_CLICK_MS;
      held.link.removeAttribute('data-pinpoint-link-hold');
    };

    const fireHold = () => {
      const pending = hold;
      if (!pending) return;
      clearTimeout(pending.timer);
      hold = null;
      const resolved = activeRef.current && pending.target.isConnected
        ? resolveSemanticTargetAtPoint(
          buildSemanticTargetGraph(container),
          pending.target,
          { clientX: pending.x, clientY: pending.y },
        )
        : null;
      if (!resolved) {
        pending.link.removeAttribute('data-pinpoint-link-hold');
        syncGesture();
        return;
      }
      held = { link: pending.link, released: false, until: Date.now() + HOLD_SWALLOW_MAX_MS };
      // The same pin a Cmd/Ctrl-click makes; a selection the long press began
      // is dropped so the touch selection code does not also highlight it.
      window.getSelection()?.removeAllRanges();
      clearHover();
      pinResolved(container, resolved, onSelectRangeRef.current, onCodeBlockClickRef.current);
    };

    // On the window: any new touch, inside the document or not, ends the last
    // hold's swallow, so it never eats an unrelated tap.
    const handleTouchStart = (e: TouchEvent) => {
      cancelHold();
      endHeld();
      if (!activeRef.current || e.touches?.length !== 1) return;
      const target = e.target as HTMLElement;
      const link = followableLinkOf(target);
      if (!link || !container.contains(link)) return;
      const touch = e.touches[0];
      link.setAttribute('data-pinpoint-link-hold', '');
      hold = {
        x: touch.clientX,
        y: touch.clientY,
        id: touch.identifier,
        target,
        link,
        timer: setTimeout(fireHold, LINK_HOLD_PIN_MS),
      };
      syncGesture();
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (!hold) return;
      const touches = e.touches ?? [];
      let touch: Touch | null = null;
      for (let i = 0; i < touches.length; i += 1) {
        if (touches[i].identifier === hold.id) touch = touches[i];
      }
      if (
        !touch
        || touches.length !== 1
        || Math.abs(touch.clientX - hold.x) > LINK_HOLD_SLOP_PX
        || Math.abs(touch.clientY - hold.y) > LINK_HOLD_SLOP_PX
      ) {
        cancelHold();
      }
    };

    const handleTouchEnd = (e: TouchEvent) => {
      if (held && !held.released) {
        // The release of the hold that pinned: no click, so the link stays shut.
        if (e.cancelable) e.preventDefault();
        releaseHeld();
        return;
      }
      cancelHold(); // a tap: the click that follows it follows the link
    };

    const handleTouchCancel = () => {
      cancelHold();
      releaseHeld();
    };

    const handleContextMenu = (e: MouseEvent) => {
      if (hold) {
        e.preventDefault();
        fireHold();
        return;
      }
      if (held && Date.now() < held.until) e.preventDefault();
    };

    // A mouse or pen press, or a key, after the release: the next click is its own.
    const handlePointerDown = (e: PointerEvent) => {
      if (e.pointerType !== 'touch' && held?.released) endHeld();
    };
    const handleKeyDown = () => {
      if (held?.released) endHeld();
    };

    // On the window, before the pinpoint click handler and the link's own.
    const handleClick = (e: MouseEvent) => {
      if (!held) return;
      const swallow = Date.now() < held.until;
      endHeld();
      if (!swallow) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };

    // The rest of a gesture's listeners are on only while a hold is in
    // progress or its release is still owed a swallow (every handler below is
    // a no-op otherwise), so an idle document holds none of them.
    let gestureWatched = false;
    const syncGesture = () => {
      const on = hold !== null || held !== null;
      if (on === gestureWatched) return;
      gestureWatched = on;
      if (on) {
        container.addEventListener('touchmove', handleTouchMove, { capture: true, passive: true });
        container.addEventListener('touchend', handleTouchEnd, { capture: true, passive: false });
        container.addEventListener('touchcancel', handleTouchCancel, true);
        container.addEventListener('contextmenu', handleContextMenu, true);
        window.addEventListener('scroll', cancelHold, true);
        window.addEventListener('pointerdown', handlePointerDown, true);
        window.addEventListener('keydown', handleKeyDown, true);
        window.addEventListener('click', handleClick, true);
      } else {
        container.removeEventListener('touchmove', handleTouchMove, true);
        container.removeEventListener('touchend', handleTouchEnd, true);
        container.removeEventListener('touchcancel', handleTouchCancel, true);
        container.removeEventListener('contextmenu', handleContextMenu, true);
        window.removeEventListener('scroll', cancelHold, true);
        window.removeEventListener('pointerdown', handlePointerDown, true);
        window.removeEventListener('keydown', handleKeyDown, true);
        window.removeEventListener('click', handleClick, true);
      }
    };

    const stopTouchStart = onWindowTouchStart(handleTouchStart);

    return () => {
      stopTouchStart();
      cancelHold();
      endHeld();
    };
  }, [clearHover, containerRef]);

  // Click — create Range and trigger web-highlighter
  useEffect(() => {
    const container = containerRef.current;
    if (!isActive || !container) return;

    const handleClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      // A `:::question` card's form controls are the answer UI, never a pin
      // target: a click on a radio, a checkbox or a text box answers.
      const inQuestion = !!target.closest?.('fieldset.question-block');
      if (inQuestion && target.closest('input, textarea, select')) return;

      // A plain click on a followable link follows it, Cmd/Ctrl-click pins it
      // (same rule as the HTML viewer, owner's ruling `html-link-click`).
      // Returning here leaves the click to the link's own handler, the same
      // path Select mode takes. The click that ends a drag over the link
      // neither follows nor pins.
      const followable = followableLinkOf(target);
      if (followable && container.contains(followable) && !e.metaKey && !e.ctrlKey) {
        clearHover();
        if (dragSelectionReaches(followable)) {
          e.preventDefault();
          e.stopPropagation();
        }
        return;
      }

      const resolved = resolveSemanticTargetAtPoint(
        buildSemanticTargetGraph(container),
        target,
        { clientX: e.clientX, clientY: e.clientY },
      );
      if (!resolved) return;

      // Pinning a choice's text must not also pick the choice: the row is a
      // <label>, which would forward this click to its radio or checkbox.
      if (inQuestion && target.closest('[data-question-option]')) {
        e.preventDefault();
      }

      // A click that pins a link (Cmd/Ctrl, or one that goes nowhere) must not
      // also follow it: stop the link's own handler (linked doc, anchor) too.
      const link = (target.closest('a') as HTMLAnchorElement | null);
      if (link && container.contains(link)) {
        e.preventDefault();
        e.stopPropagation();
      }

      // Clear hover state
      resolved.element.removeAttribute('data-pinpoint-hover');
      setHoverTarget(null);

      pinResolved(container, resolved, onSelectRange, onCodeBlockClick);
    };

    // Use capture phase so we get the click before a link's own handler
    container.addEventListener('click', handleClick, true);

    return () => {
      container.removeEventListener('click', handleClick, true);
    };
  }, [clearHover, isActive, containerRef, onCodeBlockClick, onSelectRange]);

  return { hoverTarget, clearHover };
}
