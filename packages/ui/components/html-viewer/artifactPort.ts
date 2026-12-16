/**
 * The host's half of a page's actions on the frame guard's port (core artifact-action.ts, frame-guard.ts), the same
 * for both frame hosts (HtmlEmbedBlock's embed frame and HtmlViewer). The guard's own proof (a trusted press in the
 * frame, while it has the person's focus) is the rule; the host adds two things:
 * - it answers every action on the port, whether it landed (`plannotator-ack` in the page);
 * - it tells the guard when the person pressed Tab in the host, so focus their Tab brings in is theirs and a
 *   keyboard-only person acts there with no extra step (the guard cannot tell that from the page's own focus());
 * - it tells every other frame when the person presses a pointer or focus moves anywhere else in the window, so what
 *   they had chosen there is not theirs once they left, whether or not the browser blurred that frame.
 */
import { ARTIFACT_ACK_MESSAGE, ARTIFACT_AWAY_MESSAGE, ARTIFACT_FOCUS_MESSAGE, PAGE_FILE_MESSAGE, PAGE_FILES_MESSAGE, type ArtifactAction, type ArtifactActionResult } from '@plannotator/core/artifact-action';

/** A host's callback for a page's action: what it answers goes back to the page (nothing: it landed). */
export type ArtifactActionHandler = (action: ArtifactAction, frame: HTMLIFrameElement) => Promise<ArtifactActionResult> | ArtifactActionResult | void;

/** Runs the host's answer to one action and posts it to the page on its port. */
export function answerArtifactAction(port: MessagePort, id: string, result: Promise<ArtifactActionResult> | ArtifactActionResult | void): void {
  const post = (answer: ArtifactActionResult) => {
    try {
      port.postMessage({ type: ARTIFACT_ACK_MESSAGE, id, ...answer });
    } catch {
      // A port closed with its frame: nobody is left to answer.
    }
  };
  Promise.resolve(result).then(
    (answer) => post((answer as ArtifactActionResult | undefined) ?? { ok: true }),
    () => post({ ok: false, reason: 'failed' }),
  );
}

// The person's Tab in the host counts for the one action frame it moves focus into, and for nothing else: noted at
// its keydown, it is forgotten when focus lands on a host element (the Tab stayed in the host), when a handler
// cancelled it, or after TAB_MS (long: the host's blur waits while the page runs its own focus handlers). When it
// takes focus out of the host window (its blur), the frame that has focus then
// and still has it a task later (a page that took focus with its own focus() in between gets nothing) hears of it,
// with the Tab's time; the guard counts focus that came in with that Tab only (frame-guard.ts). A key pressed before
// the word arrives waits in the frame for it.
const TAB_MS = 1000;
const tabPorts = new Map<HTMLIFrameElement, MessagePort>();
let tab: { at: number; event: KeyboardEvent } | null = null;
let tabWatched = false;
function watchTab(): void {
  if (tabWatched) return;
  tabWatched = true;
  document.addEventListener(
    'keydown',
    (event) => {
      if (event.isTrusted && event.key === 'Tab') tab = { at: Date.now(), event };
    },
    true,
  );
  // The person left a frame for something else in this window: every other frame hears it, with the time.
  const away = (target: EventTarget | null) => {
    const at = Date.now();
    for (const [frame, port] of tabPorts) {
      if (frame === target) continue;
      try {
        port.postMessage({ type: ARTIFACT_AWAY_MESSAGE, at });
      } catch {
        // Closed with its frame.
      }
    }
  };
  document.addEventListener('pointerdown', (event) => away(event.target), true);
  document.addEventListener(
    'focusin',
    (event) => {
      if (!(event.target instanceof HTMLIFrameElement)) tab = null;
      away(event.target);
    },
    true,
  );
  // Not a capture listener: an element's blur does not bubble, so this is the window's own.
  window.addEventListener('blur', () => {
    const pressed = tab;
    tab = null;
    if (!pressed || pressed.event.defaultPrevented || Date.now() - pressed.at > TAB_MS) return;
    const frame = document.activeElement;
    if (!(frame instanceof HTMLIFrameElement) || !tabPorts.has(frame)) return;
    setTimeout(() => {
      if (document.activeElement !== frame) return;
      try {
        tabPorts.get(frame)?.postMessage({ type: ARTIFACT_FOCUS_MESSAGE, at: pressed.at });
      } catch {
        // Closed with its frame.
      }
    }, 0);
  });
}

/**
 * Tells the frame's guard, on its port, when the person's Tab (or Shift+Tab) in the host moves focus into this frame:
 * focus that came in with it is theirs (frame-guard.ts). Neither Chromium nor WebKit fires a focus event on the frame
 * element then, so the host reads where focus is when its window loses it.
 */
export function watchFocusIn(frame: HTMLIFrameElement, port: MessagePort): () => void {
  watchTab();
  tabPorts.set(frame, port);
  return () => {
    if (tabPorts.get(frame) === port) tabPorts.delete(frame);
  };
}

/**
 * The pictures of the page's own message, which the page draws by name (`<img src="harbor-001.png">`, core
 * frame-guard.ts): their names and sizes, and their bytes for one drawn `px` device pixels wide (0: not laid out),
 * or null. Only what `list` names is ever loaded: a name the page makes up gets nothing.
 */
export interface PageFiles {
  /** `copies`: the widths of the smaller copies `load` may fetch for it, smallest first (`keyOf`'s widths). */
  list: readonly { name: string; width?: number; height?: number; copies?: number[] }[];
  load(name: string, px: number): Promise<Blob | null>;
  /** What one load fetches for that name at that width (the file and the copy): asks with the same key share it. */
  keyOf?(name: string, px: number): string;
}

/** Loads at a time for one page: the window's own calls never wait behind its pictures. */
export const PAGE_FILE_LOADS = 4;

/**
 * A load that failed is tried again after each of these waits, then given up until the page is opened again: a page
 * that names a broken picture again and again never loops its load.
 */
export const PAGE_FILE_RETRY_MS: readonly number[] = [2000, 4000, 8000];

/**
 * The host's half of a page's files on the guard's port: the list once, at the port's taking (empty without files,
 * so the guard lets the page's own pictures go), then each picture's bytes as the guard asks for one near the
 * screen. Answers whether a port message was the guard's ask.
 */
export function servePageFiles(port: MessagePort, files: PageFiles | undefined, retryMs: readonly number[] = PAGE_FILE_RETRY_MS): (data: unknown) => boolean {
  const list = files?.list ?? [];
  const names = new Set(list.map((file) => file.name));
  try {
    port.postMessage({ type: PAGE_FILES_MESSAGE, files: list.map(({ name, width, height, copies }) => ({ name, width, height, copies })) });
  } catch {
    // Closed with its frame.
  }
  // One answer per file and width for the page's life (asked again, it is the same bytes: no second load), and at
  // most PAGE_FILE_LOADS loads at a time, those on screen before the ones asked ahead.
  const answers = new Map<string, Promise<Blob | null>>();
  const waiting: { key: string; near: boolean; start: () => void }[] = [];
  let running = 0;
  const next = () => {
    while (running < PAGE_FILE_LOADS && waiting.length > 0) {
      const at = waiting.findIndex((job) => job.near);
      const [job] = waiting.splice(at < 0 ? 0 : at, 1);
      running++;
      job!.start();
    }
  };
  const answerFor = (name: string, px: number, near: boolean): Promise<Blob | null> => {
    const key = files!.keyOf ? files!.keyOf(name, px) : `${name}\n${px}`;
    const kept = answers.get(key);
    if (kept) {
      if (near) for (const job of waiting) if (job.key === key) job.near = true;
      return kept;
    }
    // A load that failed is tried again after a growing wait (the machine that owns it was away a moment), a few
    // times; then the answer stays none for the page's life, so asking again loads nothing.
    const answer = new Promise<Blob | null>((resolve) => {
      const queue = (tries: number, isNear: boolean) =>
        waiting.push({
          key,
          near: isNear,
          start: () => {
            files!.load(name, px).catch(() => null).then((blob) => {
              running--;
              const wait = retryMs[tries];
              if (blob || wait === undefined) resolve(blob);
              else setTimeout(() => {
                queue(tries + 1, false);
                next();
              }, wait);
              next();
            });
          },
        });
      queue(0, near);
    });
    answers.set(key, answer);
    next();
    return answer;
  };
  return (data) => {
    const ask = data as { type?: unknown; req?: unknown; name?: unknown; px?: unknown; near?: unknown } | null;
    if (!ask || ask.type !== PAGE_FILE_MESSAGE) return false;
    if (typeof ask.req !== 'string') return true;
    const req = ask.req;
    const name = typeof ask.name === 'string' ? ask.name : '';
    const px = typeof ask.px === 'number' && Number.isFinite(ask.px) && ask.px > 0 ? ask.px : 0;
    const load = files && names.has(name) ? answerFor(name, px, ask.near === true) : Promise.resolve(null);
    void load.then((blob) => {
      try {
        port.postMessage(blob ? { type: PAGE_FILE_MESSAGE, req, blob } : { type: PAGE_FILE_MESSAGE, req });
      } catch {
        // Closed with its frame.
      }
    });
    return true;
  };
}
