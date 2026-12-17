/**
 * The file pane's stage: it keeps the files a person has stepped through, and gets the next and the previous file
 * ready while they read the one open, so a step (or a step back) draws from memory instead of an empty pane while
 * the Inbox answers. One stage per pane (useFileStage), released when the pane closes.
 *
 * - Text (Markdown, code, plain text): the view is read and its draw chunks loaded (grammars, KaTeX: threadDrawReady.ts,
 *   #2593), then kept. A page, a diagram or a drawing is never read ahead (it reads as before).
 * - Pictures: the address the viewer draws at Fit (its fitted copy, fittedImage.ts, or the original) is fetched and
 *   decoded, and the element kept so the viewer's `<img>` of the same address finds it decoded. The budget counts the
 *   copy's decoded size. An original drawn as itself and bigger than the budget's limit is skipped; a copy is read
 *   ahead whatever the original's size, up to the Inbox's scaling cap (past it the Inbox would send the original).
 * - Films, recordings, PDFs: nothing.
 *
 * When it runs: never in the step's own task. Preparing starts only once the open file has painted (`shown`), after
 * the next frame, in idle time (`requestIdleCallback`, with a timeout), at most two files in flight, and not at all
 * when the browser asks to save data. A kept view the pane draws is drawn after the step's frame has painted
 * (`afterPaint`), so a long Markdown or code render is never inside the click.
 *
 * Kept by the file's identity and version (id, current or sent, and the sha256 the Inbox reported for the bytes it
 * read): a changed file is a new key, so it reads again and never draws what it was. The window's own copy of the
 * hash can be behind (it refreshes on a thread record or focus), so a kept view of the file as it is now is drawn at
 * once and read again in idle time, and redrawn only if the Inbox's hash changed (`drawKept`). Least recently used
 * goes first past the budget (`stageBudget`). A picture is drawn from a copy only while the size recorded at send
 * still describes its bytes (fittedImage.ts `viewerCopy`), and the viewer checks that hash again itself.
 */
import { useContext, useEffect, useRef, useState } from 'react';
import { FileTools } from './coordinator/fileTools';
import { readChatPage } from './coordinator/pageInput';
import type { InboxAttachmentState } from '@plannotator/core/inbox-types';
import type { AttachmentView } from './api';
import { CODE_HIGHLIGHT_MAX_CHARS, inboxViewKind } from './attachments';
import type { InboxFileSource } from './fileSource';
import { viewerCopy } from './fittedImage';
import { askPicture } from './pictureNow';
export { viewerImageUrl } from './fittedImage';
import { isPhone } from './phone';
import { codeFileReady } from './lazyParts';
import { attachmentDrawReady, rehearseCode } from './threadDrawReady';

export type StageVersion = 'current' | 'sent';

/** What the stage may hold and fetch. Text bytes are counted as UTF-16 (two per character); a picture as decoded RGBA. */
export interface StageBudget {
  /** Views kept, and their bytes together. */
  views: number;
  viewBytes: number;
  /** A text file bigger than this is not read ahead (it still reads when opened). */
  textMaxBytes: number;
  /** Pictures kept decoded, and their decoded bytes together. */
  pictures: number;
  pictureBytes: number;
  /** A picture bigger than this (pixels, or file bytes) is not read ahead. */
  pictureMaxPixels: number;
  pictureMaxBytes: number;
}

const MiB = 1024 * 1024;

/**
 * A desktop: 24 views (8 MiB), 2 pictures (72 MiB decoded: the two neighbours, at most two 4K frames), originals up
 * to 16.7 MP (4096 x 4096) and 24 MiB.
 */
export const DESKTOP_BUDGET: StageBudget = {
  views: 24,
  viewBytes: 8 * MiB,
  textMaxBytes: 2 * MiB,
  pictures: 2,
  pictureBytes: 72 * MiB,
  pictureMaxPixels: 4096 * 4096,
  pictureMaxBytes: 24 * MiB,
};

/** A phone, or a device with 4 GB or less: 8 views (2 MiB), 2 pictures (32 MiB decoded), up to 4.2 MP (2048 x 2048) and 4 MiB. */
export const SMALL_BUDGET: StageBudget = {
  views: 8,
  viewBytes: 2 * MiB,
  textMaxBytes: 512 * 1024,
  pictures: 2,
  pictureBytes: 32 * MiB,
  pictureMaxPixels: 2048 * 2048,
  pictureMaxBytes: 4 * MiB,
};

/** The budget for this window: the small one on a phone-sized window or a device reporting 4 GB of memory or less. */
export function stageBudget(): StageBudget {
  const memory = typeof navigator === 'undefined' ? undefined : (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  let phone = false;
  try {
    phone = typeof window !== 'undefined' && typeof window.matchMedia === 'function' && isPhone();
  } catch {
    phone = false;
  }
  return phone || (typeof memory === 'number' && memory <= 4) ? SMALL_BUDGET : DESKTOP_BUDGET;
}

function savingData(): boolean {
  return typeof navigator !== 'undefined' && (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;
}

/** Runs `run` after the next frame has painted; returns a cancel. */
export function afterPaint(run: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (typeof requestAnimationFrame !== 'function') {
    timer = setTimeout(run, 0);
    return () => clearTimeout(timer);
  }
  const frame = requestAnimationFrame(() => {
    timer = setTimeout(run, 0);
  });
  return () => {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
  };
}

/** Runs `run` after the next paint, in idle time (at most a second later); returns a cancel. */
export function whenIdle(run: () => void): () => void {
  let cancelIdle = () => {};
  const cancelPaint = afterPaint(() => {
    if (typeof requestIdleCallback === 'function') {
      const id = requestIdleCallback(() => run(), { timeout: 1000 });
      cancelIdle = () => cancelIdleCallback(id);
    } else {
      const id = setTimeout(run, 50);
      cancelIdle = () => clearTimeout(id);
    }
  });
  return () => {
    cancelPaint();
    cancelIdle();
  };
}

/** Least recently used first out, past a count or a byte total. An entry bigger than the whole budget is not kept. */
export class StageCache<V> {
  private entries = new Map<string, { value: V; bytes: number }>();
  private total = 0;
  constructor(
    private readonly count: number,
    private readonly maxBytes: number,
    private readonly drop: (value: V) => void = () => {},
  ) {}
  get size(): number {
    return this.entries.size;
  }
  get bytes(): number {
    return this.total;
  }
  has(key: string): boolean {
    return this.entries.has(key);
  }
  get(key: string): V | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }
  set(key: string, value: V, bytes: number): boolean {
    this.delete(key);
    if (bytes > this.maxBytes || this.count < 1) {
      this.drop(value);
      return false;
    }
    this.entries.set(key, { value, bytes });
    this.total += bytes;
    while (this.entries.size > this.count || this.total > this.maxBytes) this.delete(this.entries.keys().next().value!);
    return true;
  }
  delete(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    this.total -= entry.bytes;
    this.drop(entry.value);
  }
  keys(): string[] {
    return [...this.entries.keys()];
  }
  clear(): void {
    for (const key of this.keys()) this.delete(key);
  }
}

/** A file and the version the pane would open it at. */
export interface StagedFile {
  attachment: InboxAttachmentState;
  version: StageVersion;
}

export interface StageDeps {
  read(attachment: InboxAttachmentState, version: StageVersion, signal?: AbortSignal): Promise<AttachmentView>;
  imageUrl(attachment: InboxAttachmentState, version: StageVersion): string;
  /** The smaller copy the viewer draws instead (its address and width), or null for the original. Default: none. */
  fitted?(attachment: InboxAttachmentState, version: StageVersion): { src: string; width: number } | null;
  /** Resolves once the view can draw finished. Default: attachmentDrawReady. */
  drawReady?(attachment: InboxAttachmentState, view: AttachmentView): Promise<void>;
  budget?: StageBudget;
  /** Schedules preparing. Default: whenIdle. */
  idle?(run: () => void): () => void;
  saveData?(): boolean;
  /** A new picture element. Default: `new Image()`. */
  image?(): HTMLImageElement;
  /** Asks the Inbox what a picture is now, before it is read ahead (pictureNow.ts askPicture). Default: nothing asked. */
  ask?(attachment: InboxAttachmentState): Promise<unknown>;
}

/** A picture drawn from a copy is read ahead up to the Inbox's scaling caps (inbox-image-scale.ts: 32 MiB, 50 MP); past them it would send the original. */
const COPY_MAX_BYTES = 32 * MiB;
const COPY_MAX_PIXELS = 50_000_000;

/** The pixels of a picture `width` by `height` as decoded from a copy `copy` wide (the picture itself when no copy). */
export function copyPixels(width: number, height: number, copy: number | undefined): number {
  if (!copy || !width || copy >= width) return width * height;
  return copy * Math.round((height * copy) / width);
}

const TEXT_VIEW_KINDS = new Set(['markdown', 'code', 'text']);
const MAX_IN_FLIGHT = 2;

/** The key a file is kept under: its id, version, and that version's sha256. */
export function stageKey(attachment: InboxAttachmentState, version: StageVersion): string {
  return `${attachment.id}:${version}:${version === 'sent' ? attachment.sent_sha256 : (attachment.current?.sha256 ?? '')}`;
}

/** The key a view read from the Inbox is kept under: the hash the Inbox reported for the bytes it read. */
export function viewKey(view: AttachmentView, version: StageVersion): string {
  return stageKey(view.attachment, version);
}

const sameFileVersion = (a: string, b: string) => a.slice(0, a.lastIndexOf(':')) === b.slice(0, b.lastIndexOf(':'));

function drawReadyDefault(attachment: InboxAttachmentState, view: AttachmentView): Promise<void> {
  const kind = inboxViewKind(attachment.kind, attachment.name, view.text);
  const ready = attachmentDrawReady(kind, attachment.name, view, view.text.length <= CODE_HIGHLIGHT_MAX_CHARS);
  return kind === 'code' ? Promise.all([ready, codeFileReady()]).then(() => {}) : ready;
}

/**
 * Starts what a code file needs to draw besides its text (the code view, its language's grammar), known from its name:
 * asked for with the file instead of after it, so the pane's first code file is not empty for both waits in turn.
 */
function startCodeDraw(attachment: InboxAttachmentState): Promise<void> | null {
  if (inboxViewKind(attachment.kind, attachment.name) !== 'code') return null;
  void codeFileReady();
  const highlight = (attachment.current?.size ?? attachment.size) <= CODE_HIGHLIGHT_MAX_CHARS;
  const ready = attachmentDrawReady('code', attachment.name, { text: '' }, highlight);
  return highlight ? ready : null;
}

/**
 * A message shows code files: once the window is idle, what they draw with is loaded and has run once, so the first
 * one opened has only its text to wait for. Once per language in a window; nothing when the browser asks to save data.
 */
export function useCodeFilesWarm(attachments: readonly InboxAttachmentState[]): void {
  const code = attachments.filter((attachment) => inboxViewKind(attachment.kind, attachment.name) === 'code');
  const key = code.map((attachment) => attachment.id).join('|');
  useEffect(() => {
    if (!key || savingData()) return;
    let live = true;
    const cancel = whenIdle(() => {
      for (const file of code) void startCodeDraw(file)?.then(() => live && rehearseCode(file.name, whenIdle));
    });
    return () => {
      live = false;
      cancel();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
}

/** Stops a picture's load and lets its decoded copy go. */
function unload(img: HTMLImageElement): void {
  // Removing the attribute leaves a broken-image shadow tree and its
  // viewport listener alive in Chromium, even after the stage is gone.
  img.src = '';
}

interface TextRead {
  promise: Promise<AttachmentView>;
  abort: AbortController;
  /** The pane waits on it until another file takes its place. */
  claimed: boolean;
  /** Ends its wait for idle time at once (the pane claimed it, or it was cancelled). */
  wake: (() => void) | null;
}

export class FileStage {
  readonly budget: StageBudget;
  private readonly views: StageCache<AttachmentView>;
  private readonly pictures: StageCache<HTMLImageElement>;
  private readonly reads = new Map<string, TextRead>();
  private readonly loading = new Map<string, HTMLImageElement>();
  /** A window's key whose read the Inbox answered for newer bytes, and the key that view is kept under (`keep`). */
  private readonly newer = new Map<string, string>();
  private neighbours: StagedFile[] = [];
  /** Kept pictures asked about again since the neighbours last changed (askAgain). */
  private readonly asked = new Set<string>();
  /** One speculative attempt per neighbour until the selection or its neighbours change. */
  private readonly started = new Set<string>();
  private openKey: string | null = null;
  private painted = false;
  private cancelWait: (() => void) | null = null;
  /** Bumped by release(): work begun before it keeps nothing. */
  private generation = 0;

  constructor(private readonly deps: StageDeps) {
    this.budget = deps.budget ?? stageBudget();
    this.views = new StageCache(this.budget.views, this.budget.viewBytes);
    this.pictures = new StageCache(this.budget.pictures, this.budget.pictureBytes, unload);
  }

  /** What is kept and in flight now (tests, and the study's probe). */
  get state(): { views: number; viewBytes: number; pictures: number; pictureBytes: number; inFlight: number } {
    return { views: this.views.size, viewBytes: this.views.bytes, pictures: this.pictures.size, pictureBytes: this.pictures.bytes, inFlight: this.inFlight() };
  }

  /** A view kept and ready to draw, or null: the one kept under the window's hash, or the Inbox's newer read for it. */
  ready(attachment: InboxAttachmentState, version: StageVersion): AttachmentView | null {
    return this.kept(stageKey(attachment, version)) ?? null;
  }

  private kept(key: string): AttachmentView | undefined {
    const newer = this.newer.get(key);
    return (newer === undefined ? undefined : this.views.get(newer)) ?? this.views.get(key);
  }

  /**
   * The pane's own read of the file it opens: joins a read ahead of it (no second request), else reads; ready to draw
   * once it resolves (its chunks loaded), and kept for a step back.
   */
  read(attachment: InboxAttachmentState, version: StageVersion): Promise<AttachmentView> {
    const key = stageKey(attachment, version);
    const kept = this.kept(key);
    if (kept) return Promise.resolve(kept);
    const running = this.reads.get(key);
    if (running) {
      running.claimed = true;
      running.wake?.();
      return running.promise;
    }
    return this.startRead(key, attachment, version, true).promise;
  }

  /**
   * The pane opened a file with these neighbours: work for a file that is no longer a neighbour stops, and nothing
   * new starts until the open file has painted (`shown`).
   */
  open(attachment: InboxAttachmentState, version: StageVersion, neighbours: readonly StagedFile[]): void {
    const next = stageKey(attachment, version);
    this.painted = false;
    this.started.clear();
    this.openKey = next;
    this.asked.clear();
    this.cancelWait?.();
    this.cancelWait = null;
    this.neighbours = this.deps.saveData?.() ?? savingData() ? [] : neighbours.filter((file) => this.worthPreparing(file));
    const asked = [this.openKey, ...this.neighbours.map((file) => stageKey(file.attachment, file.version))];
    const keep = new Set([...asked, ...asked.flatMap((key) => this.newer.get(key) ?? [])]);
    for (const [key, read] of this.reads) {
      if (key === next || (!read.claimed && keep.has(key))) continue;
      read.abort.abort();
      read.wake?.();
      this.reads.delete(key);
    }
    for (const [key, img] of this.loading) {
      if (keep.has(key)) continue;
      unload(img);
      this.loading.delete(key);
    }
    // A file that changed since it was kept: its old copy goes.
    for (const key of [...this.views.keys(), ...this.pictures.keys()]) {
      if (!keep.has(key) && [...keep].some((k) => sameFileVersion(k, key))) {
        this.views.delete(key);
        this.pictures.delete(key);
      }
    }
  }

  /** The open file has painted: prepare its neighbours, after the next frame, in idle time. */
  shown(): void {
    if (this.painted || this.openKey === null) return;
    this.painted = true;
    this.schedule();
  }

  /** The pane closed: everything in flight stops and nothing stays kept. The stage can be used again. */
  release(): void {
    this.generation++;
    this.cancelWait?.();
    this.cancelWait = null;
    for (const read of this.reads.values()) {
      read.abort.abort();
      read.wake?.();
    }
    this.reads.clear();
    for (const img of this.loading.values()) unload(img);
    this.loading.clear();
    this.views.clear();
    this.newer.clear();
    this.pictures.clear();
    this.neighbours = [];
    this.started.clear();
    this.openKey = null;
    this.painted = false;
  }

  /**
   * Draws a kept view (`draw`) once the step's frame has painted; null when none is kept for the file as the window
   * knows it. The file as it is now may have changed on disk without the window hearing (its record refreshes on a
   * thread record or focus), so a 'current' view is read again quietly in idle time after it is drawn, and drawn
   * again only when the Inbox reports another hash (nothing redraws when it is unchanged). Returns the cancel.
   */
  drawKept(attachment: InboxAttachmentState, version: StageVersion, draw: (view: AttachmentView) => void): (() => void) | null {
    const kept = this.ready(attachment, version);
    if (!kept) return null;
    const abort = new AbortController();
    let cancelIdle = () => {};
    const cancelPaint = afterPaint(() => {
      draw(kept);
      if (version === 'current') cancelIdle = this.idle(() => void this.recheck(attachment, kept, abort.signal).then((next) => next && !abort.signal.aborted && draw(next)));
    });
    return () => {
      abort.abort();
      cancelPaint();
      cancelIdle();
    };
  }

  /** The file read again: its new view (kept in place of the old) when the Inbox's hash differs, else null. */
  private async recheck(attachment: InboxAttachmentState, kept: AttachmentView, signal: AbortSignal): Promise<AttachmentView | null> {
    const generation = this.generation;
    try {
      const next = await this.deps.read(attachment, 'current', signal);
      if (signal.aborted || generation !== this.generation || viewKey(next, 'current') === viewKey(kept, 'current')) return null;
      await (this.deps.drawReady ?? drawReadyDefault)(attachment, next);
      if (signal.aborted || generation !== this.generation) return null;
      this.views.delete(viewKey(kept, 'current'));
      this.keep(next, 'current', stageKey(attachment, 'current'));
      return next;
    } catch {
      // Not readable now (gone, changed type): nothing kept of it, so the next step reads it as the pane does.
      if (!signal.aborted) this.views.delete(viewKey(kept, 'current'));
      return null;
    }
  }

  /**
   * Keeps a text view under the hash the Inbox reported for it, never the window's copy of the hash (which may be
   * behind). The window's key (`asked`) points at it when they differ: what the Inbox read after the window last heard
   * is the newest there is, so a step to it draws at once (and reads again in idle time), and read-ahead is done.
   */
  private keep(view: AttachmentView, version: StageVersion, asked: string): void {
    if (!TEXT_VIEW_KINDS.has(inboxViewKind(view.attachment.kind, view.attachment.name, view.text))) return;
    const key = viewKey(view, version);
    // A file back at the hash the window holds (A, then B, then A again) must not keep pointing at B.
    if (asked !== key) this.newer.set(asked, key);
    else this.newer.delete(asked);
    this.views.set(key, view, view.text.length * 2 + (view.html?.length ?? 0) * 2);
  }

  private worthPreparing({ attachment, version }: StagedFile): boolean {
    const size = (version === 'current' ? attachment.current?.size : undefined) ?? attachment.size;
    if (attachment.kind === 'image') {
      const pixels = (attachment.width ?? 0) * (attachment.height ?? 0);
      const copy = this.deps.fitted?.(attachment, version);
      // A copy too big to keep here (a tall screenshot's 1600-wide copy on a phone) is not fetched to be thrown away.
      if (copy) return size <= COPY_MAX_BYTES && pixels <= COPY_MAX_PIXELS && copyPixels(attachment.width ?? 0, attachment.height ?? 0, copy.width) <= this.budget.pictureMaxPixels;
      return size <= this.budget.pictureMaxBytes && pixels <= this.budget.pictureMaxPixels;
    }
    return TEXT_VIEW_KINDS.has(inboxViewKind(attachment.kind, attachment.name)) && size <= this.budget.textMaxBytes;
  }

  private inFlight(): number {
    let n = this.loading.size;
    for (const read of this.reads.values()) if (!read.claimed) n++;
    return n;
  }

  private idle(run: () => void): () => void {
    return (this.deps.idle ?? whenIdle)(run);
  }

  private schedule(): void {
    if (this.cancelWait || !this.painted) return;
    let wait: (() => void) | null = null;
    let ran = false;
    wait = this.idle(() => {
      ran = true;
      if (this.cancelWait === wait) this.cancelWait = null;
      this.pump();
    });
    if (!ran) this.cancelWait = wait;
  }

  private pump(): void {
    if (!this.painted) return;
    for (const file of this.neighbours) {
      if (this.inFlight() >= MAX_IN_FLIGHT) return;
      const key = stageKey(file.attachment, file.version);
      if (this.pictures.has(key) && key !== this.openKey) this.askAgain(key, file);
      if (key === this.openKey || this.kept(key) || this.pictures.has(key) || this.reads.has(key) || this.loading.has(key)) continue;
      // A failed or uncacheable result must not retry every time the browser goes idle.
      if (this.started.has(key)) continue;
      this.started.add(key);
      if (file.attachment.kind === 'image') this.startPicture(key, file);
      else this.startRead(key, file.attachment, file.version, false).promise.catch(() => {});
    }
  }

  /**
   * A picture kept from earlier is asked about again once each time it becomes a neighbour (the file may have changed
   * on disk since): when the viewer would now draw another address, the kept one goes and the new one is read ahead.
   */
  private askAgain(key: string, file: StagedFile): void {
    if (file.version !== 'current' || !this.deps.ask || this.asked.has(key)) return;
    this.asked.add(key);
    const generation = this.generation;
    void this.deps
      .ask(file.attachment)
      .catch(() => {})
      .then(() => {
        const img = this.pictures.has(key) ? this.pictures.get(key) : undefined;
        if (!img || generation !== this.generation) return;
        const drawn = this.deps.fitted?.(file.attachment, file.version)?.src ?? this.deps.imageUrl(file.attachment, file.version);
        if (img.src && !img.src.endsWith(drawn)) {
          this.pictures.delete(key);
          this.started.delete(key);
          this.schedule();
        }
      });
  }

  private done(): void {
    // One finished: the next waits for idle time again.
    if (this.painted) this.schedule();
  }

  private startRead(key: string, attachment: InboxAttachmentState, version: StageVersion, claimed: boolean): TextRead {
    const abort = new AbortController();
    const generation = this.generation;
    const entry: TextRead = { promise: Promise.resolve(null as unknown as AttachmentView), abort, claimed, wake: null };
    if (entry.claimed) void startCodeDraw(attachment);
    const promise = this.deps.read(attachment, version, abort.signal).then(async (view) => {
      abort.signal.throwIfAborted();
      // Read ahead: what its draw needs is worked out in idle time too, never in the way of a click (unless the
      // person has stepped to it and the pane waits on it).
      if (!entry.claimed) {
        await new Promise<void>((resolve) => {
          const cancel = this.idle(resolve);
          entry.wake = () => {
            cancel();
            resolve();
          };
        });
      }
      entry.wake = null;
      abort.signal.throwIfAborted();
      await (this.deps.drawReady ?? drawReadyDefault)(attachment, view);
      abort.signal.throwIfAborted();
      if (generation === this.generation) this.keep(view, version, key);
      return view;
    });
    entry.promise = promise;
    this.reads.set(key, entry);
    const settle = () => {
      if (this.reads.get(key) !== entry) return;
      this.reads.delete(key);
      if (!claimed) this.done();
    };
    promise.then(settle, settle);
    return entry;
  }

  private startPicture(key: string, file: StagedFile): void {
    const img = this.deps.image?.() ?? new Image();
    img.decoding = 'async';
    (img as HTMLImageElement & { fetchPriority?: string }).fetchPriority = 'low';
    this.loading.set(key, img);
    const generation = this.generation;
    // Read ahead at once from what the window holds, and ask beside it what the file is now (one HEAD, never in the
    // way of the decode): a file changed on disk since the window heard is then read ahead again as it is, and the
    // viewer draws that, at its size, when the person steps there (pictureNow.ts).
    // (Not twice: a kept picture asked about again and found changed is read ahead on that answer.)
    const ask = file.version === 'current' && this.deps.ask && !this.asked.has(key) ? this.deps.ask : null;
    this.asked.add(key);
    this.decodePicture(key, file, img, generation);
    if (!ask) return;
    void ask(file.attachment)
      .catch(() => {})
      .then(() => {
        if (generation !== this.generation) return;
        const drawn = this.deps.fitted?.(file.attachment, file.version)?.src ?? this.deps.imageUrl(file.attachment, file.version);
        if (!img.src || img.src.endsWith(drawn)) return;
        // What was read ahead is no longer what the viewer would draw: let it go, and read ahead again.
        if (this.loading.get(key) === img) {
          this.loading.delete(key);
          unload(img);
        } else if (this.pictures.has(key) && this.pictures.get(key) === img) this.pictures.delete(key);
        else return;
        this.started.delete(key);
        this.schedule();
      });
  }

  private decodePicture(key: string, { attachment, version }: StagedFile, img: HTMLImageElement, generation: number): void {
    const copy = this.deps.fitted?.(attachment, version) ?? null;
    img.src = copy?.src ?? this.deps.imageUrl(attachment, version);
    const decoded =
      typeof img.decode === 'function'
        ? img.decode()
        : new Promise<void>((resolve, reject) => {
            img.onload = () => resolve();
            img.onerror = () => reject(new Error('picture'));
          });
    decoded.then(
      () => {
        if (this.loading.get(key) !== img || generation !== this.generation) return;
        this.loading.delete(key);
        // Counted as decoded (RGBA) from the picture actually decoded: an Inbox that could not scale sends the original
        // at a copy's address. Past the per-picture cap it goes at once (StageCache keeps none bigger than the whole budget).
        const pixels = img.naturalWidth > 0 ? img.naturalWidth * img.naturalHeight : copyPixels(attachment.width ?? 0, attachment.height ?? 0, copy?.width);
        if (pixels > this.budget.pictureMaxPixels) unload(img);
        // A picture whose size is not known counts ten times its file.
        else this.pictures.set(key, img, pixels > 0 ? pixels * 4 : attachment.size * 10);
        this.done();
      },
      () => {
        if (this.loading.get(key) !== img) return;
        this.loading.delete(key);
        unload(img);
        this.done();
      },
    );
  }
}

/** The pane's stage, released when the pane unmounts. */
export function useFileStage(source: InboxFileSource): FileStage {
  const tab = useContext(FileTools);
  const inDock = useRef(false);
  inDock.current = tab !== undefined;
  const sourceRef = useRef(source);
  sourceRef.current = source;
  const [stage] = useState(
    () =>
      new FileStage({
        read: (attachment, version, signal) => {
          const read = () => sourceRef.current.view(attachment, version, signal);
          return inDock.current && attachment.kind === 'html' ? readChatPage(read, signal) : read();
        },
        imageUrl: (attachment, version) => sourceRef.current.imageUrl(attachment, version),
        fitted: (attachment, version) => viewerCopy(sourceRef.current.imageUrl(attachment, version), attachment, version),
        ask: (attachment) => askPicture(sourceRef.current.imageUrl(attachment, 'current'), attachment),
      }),
  );
  useEffect(() => () => stage.release(), [stage]);
  return stage;
}

/**
 * The open file and its neighbours in the steps (the one before and the one after; none outside a set of steps):
 * the stage hears of each change, and prepares once `painted` (an image says so itself, through `stage.shown`).
 */
export function useStageNeighbours(
  stage: FileStage,
  steps: readonly { attachment: InboxAttachmentState }[],
  index: number,
  open: StagedFile,
  painted: boolean,
  versionOf: (attachment: InboxAttachmentState) => StageVersion,
): void {
  const around = index < 0 ? [] : [steps[index + 1], steps[index - 1]].filter((step) => step !== undefined);
  const neighbours = around.map((step) => ({ attachment: step.attachment, version: versionOf(step.attachment) }));
  const openKey = stageKey(open.attachment, open.version);
  const key = neighbours.map((file) => stageKey(file.attachment, file.version)).join('|');
  useEffect(() => {
    stage.open(open.attachment, open.version, neighbours);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage, openKey, key]);
  useEffect(() => {
    if (painted) stage.shown();
  }, [stage, openKey, key, painted]);
}
