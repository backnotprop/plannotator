/**
 * ResizeHandle collapse button forwards pointerdown immediately to the grab zone
 * so fast drags over iframes never stall, while a tap or keyboard click collapses.
 * Requires DOM (DOM_TESTS=1).
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { act, type PointerEvent as ReactPointerEvent } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const hasDom = typeof document !== 'undefined';
const componentModule = hasDom ? await import('./ResizeHandle') : null;

let roots: Root[] = [];
afterEach(() => {
  act(() => roots.forEach((root) => root.unmount()));
  roots = [];
});

function mountHandle(onPointerDown: (e: ReactPointerEvent) => void, onCollapse: () => void) {
  const { ResizeHandle } = componentModule!;
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  act(() => {
    root.render(
      <ResizeHandle
        isDragging={false}
        onPointerDown={onPointerDown}
        onDoubleClick={() => {}}
        style={{ touchAction: 'none' }}
        side="right"
        onCollapse={onCollapse}
      />,
    );
  });
  return {
    container,
    button: container.querySelector<HTMLButtonElement>('[data-collapse="right"]')!,
    grabZone: container.querySelector<HTMLDivElement>('div[style*="touch-action"]')!,
  };
}

function dispatchPointer(target: EventTarget, type: string, init: { pointerId?: number; button?: number; clientX?: number; clientY?: number }) {
  const EventCtor = typeof PointerEvent !== 'undefined' ? PointerEvent : MouseEvent;
  const ev = new EventCtor(type, {
    bubbles: true,
    cancelable: true,
    button: init.button ?? 0,
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
    ...(typeof PointerEvent !== 'undefined' ? { pointerId: init.pointerId ?? 1 } : {}),
  });
  target.dispatchEvent(ev);
}

describe.if(hasDom)('ResizeHandle collapse button', () => {
  test('tapping the collapse button without moving calls onCollapse once and forwards pointerdown immediately', () => {
    const starts: Array<{ currentTarget: EventTarget | null; pointerId: number }> = [];
    let collapsed = 0;
    const { button, grabZone } = mountHandle(
      (e) => starts.push({ currentTarget: e.currentTarget, pointerId: e.pointerId }),
      () => { collapsed += 1; },
    );

    act(() => {
      dispatchPointer(button, 'pointerdown', { pointerId: 3, clientX: 100, clientY: 200 });
      dispatchPointer(window, 'pointerup', { pointerId: 3, clientX: 101, clientY: 201 });
      button.click();
    });

    expect(starts.length).toBe(1);
    expect(starts[0].currentTarget).toBe(grabZone);
    expect(collapsed).toBe(1);
  });

  test('dragging more than 4px from the collapse button forwards immediately to grabZone and suppresses onCollapse', () => {
    const starts: Array<{ currentTarget: EventTarget | null; clientX: number; pointerId: number }> = [];
    let collapsed = 0;
    const { button, grabZone } = mountHandle(
      (e) => starts.push({ currentTarget: e.currentTarget, clientX: e.clientX, pointerId: e.pointerId }),
      () => { collapsed += 1; },
    );

    act(() => {
      dispatchPointer(button, 'pointerdown', { pointerId: 5, clientX: 100, clientY: 200 });
    });
    expect(starts.length).toBe(1);
    expect(starts[0].currentTarget).toBe(grabZone);
    expect(starts[0].clientX).toBe(100);
    expect(starts[0].pointerId).toBe(5);

    act(() => {
      dispatchPointer(window, 'pointermove', { pointerId: 5, clientX: 70, clientY: 200 });
      dispatchPointer(window, 'pointerup', { pointerId: 5, clientX: 70, clientY: 200 });
      button.click();
    });

    expect(collapsed).toBe(0);
  });

  test('Enter on the button right after a drag that began on it still collapses', async () => {
    let collapsed = 0;
    const { button } = mountHandle(() => {}, () => { collapsed += 1; });

    // Released off the button, so the browser sends it no click.
    act(() => {
      dispatchPointer(button, 'pointerdown', { pointerId: 8, clientX: 100, clientY: 200 });
      dispatchPointer(window, 'pointermove', { pointerId: 8, clientX: 60, clientY: 200 });
      dispatchPointer(window, 'pointerup', { pointerId: 8, clientX: 60, clientY: 200 });
    });
    expect(collapsed).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 5));
    act(() => button.click());

    expect(collapsed).toBe(1);
  });

  test('keyboard click without pointerdown calls onCollapse once', () => {
    let collapsed = 0;
    const { button } = mountHandle(() => {}, () => { collapsed += 1; });

    act(() => {
      button.click();
    });

    expect(collapsed).toBe(1);
  });
});
