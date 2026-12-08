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
 * Kept by the file's identity and version (id, current or sent, and that version's sha256): a changed file is a
 * new key, so it reads again and never draws what it was. Least recently used goes first past the budget
 * (`stageBudget`).
 */
import { useEffect, useRef, useState } from 'react';
import type { InboxAttachmentState } from '@plannotator/core/inbox-types';
import type { AttachmentView } from './api';
import { CODE_HIGHLIGHT_MAX_CHARS, inboxViewKind } from './attachments';
import type { InboxFileSource } from './fileSource';
import { fittedImage, versionSha, viewerBox } from './fittedImage';
export { viewerImageUrl } from './fittedImage';
import { isPhone } from './phone';
import { attachmentDrawReady } from './threadDrawReady';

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

const sameFileVersion = (a: string, b: string) => a.slice(0, a.lastIndexOf(':')) === b.slice(0, b.lastIndexOf(':'));

function drawReadyDefault(attachment: InboxAttachmentState, view: AttachmentView): Promise<void> {
  return attachmentDrawReady(inboxViewKind(attachment.kind, attachment.name, view.text), attachment.name, view.text, view.text.length <= CODE_HIGHLIGHT_MAX_CHARS);
}

/** Stops a picture's load and lets its decoded copy go. */
function unload(img: HTMLImageElement): void {
  img.removeAttribute('src');
}

interface TextRead {
  promise: Promise<AttachmentView>;
  abort: AbortController | null;
  /** The pane waits on it: never cancelled by a change of neighbours. */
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
  private neighbours: StagedFile[] = [];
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

  /** A view kept and ready to draw, or null. */
  ready(attachment: InboxAttachmentState, version: StageVersion): AttachmentView | null {
    return this.views.get(stageKey(attachment, version)) ?? null;
  }

  /**
   * The pane's own read of the file it opens: joins a read ahead of it (no second request), else reads; ready to draw
   * once it resolves (its chunks loaded), and kept for a step back.
   */
  read(attachment: InboxAttachmentState, version: StageVersion): Promise<AttachmentView> {
    const key = stageKey(attachment, version);
    const kept = this.views.get(key);
    if (kept) return Promise.resolve(kept);
    const running = this.reads.get(key);
    if (running) {
      running.claimed = true;
      running.wake?.();
      return running.promise;
    }
    return this.startRead(key, attachment, version, null).promise;
  }

  /**
   * The pane opened a file with these neighbours: work for a file that is no longer a neighbour stops, and nothing
   * new starts until the open file has painted (`shown`).
   */
  open(attachment: InboxAttachmentState, version: StageVersion, neighbours: readonly StagedFile[]): void {
    this.openKey = stageKey(attachment, version);
    this.painted = false;
    this.cancelWait?.();
    this.cancelWait = null;
    this.neighbours = this.deps.saveData?.() ?? savingData() ? [] : neighbours.filter((file) => this.worthPreparing(file));
    const keep = new Set([this.openKey, ...this.neighbours.map((file) => stageKey(file.attachment, file.version))]);
    for (const [key, read] of this.reads) {
      if (keep.has(key) || read.claimed || !read.abort) continue;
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
      read.abort?.abort();
      read.wake?.();
    }
    this.reads.clear();
    for (const img of this.loading.values()) unload(img);
    this.loading.clear();
    this.views.clear();
    this.pictures.clear();
    this.neighbours = [];
    this.openKey = null;
    this.painted = false;
  }

  private worthPreparing({ attachment, version }: StagedFile): boolean {
    const size = (version === 'current' ? attachment.current?.size : undefined) ?? attachment.size;
    if (attachment.kind === 'image') {
      const pixels = (attachment.width ?? 0) * (attachment.height ?? 0);
      if (this.deps.fitted?.(attachment, version)) return size <= COPY_MAX_BYTES && pixels <= COPY_MAX_PIXELS;
      return size <= this.budget.pictureMaxBytes && pixels <= this.budget.pictureMaxPixels;
    }
    return TEXT_VIEW_KINDS.has(inboxViewKind(attachment.kind, attachment.name)) && size <= this.budget.textMaxBytes;
  }

  private inFlight(): number {
    let n = this.loading.size;
    for (const read of this.reads.values()) if (read.abort) n++;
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
      if (key === this.openKey || this.views.has(key) || this.pictures.has(key) || this.reads.has(key) || this.loading.has(key)) continue;
      if (file.attachment.kind === 'image') this.startPicture(key, file);
      else this.startRead(key, file.attachment, file.version, new AbortController()).promise.catch(() => {});
    }
  }

  private done(): void {
    // One finished: the next waits for idle time again.
    if (this.painted) this.schedule();
  }

  private startRead(key: string, attachment: InboxAttachmentState, version: StageVersion, abort: AbortController | null): TextRead {
    const generation = this.generation;
    const entry: TextRead = { promise: Promise.resolve(null as unknown as AttachmentView), abort, claimed: abort === null, wake: null };
    const promise = this.deps.read(attachment, version, abort?.signal).then(async (view) => {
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
      await (this.deps.drawReady ?? drawReadyDefault)(attachment, view);
      if (abort?.signal.aborted) throw new DOMException('Aborted', 'AbortError');
      // Only text is kept: a page, a diagram or a drawing reads again as it always did.
      if (generation === this.generation && TEXT_VIEW_KINDS.has(inboxViewKind(attachment.kind, attachment.name, view.text))) {
        this.views.set(key, view, view.text.length * 2 + (view.html?.length ?? 0) * 2);
      }
      return view;
    });
    entry.promise = promise;
    this.reads.set(key, entry);
    const settle = () => {
      if (this.reads.get(key) !== entry) return;
      this.reads.delete(key);
      if (abort) this.done();
    };
    promise.then(settle, settle);
    return entry;
  }

  private startPicture(key: string, { attachment, version }: StagedFile): void {
    const img = this.deps.image?.() ?? new Image();
    img.decoding = 'async';
    (img as HTMLImageElement & { fetchPriority?: string }).fetchPriority = 'low';
    const copy = this.deps.fitted?.(attachment, version) ?? null;
    img.src = copy?.src ?? this.deps.imageUrl(attachment, version);
    this.loading.set(key, img);
    const generation = this.generation;
    const pixels = copyPixels(attachment.width ?? 0, attachment.height ?? 0, copy?.width);
    // Decoded RGBA; a picture whose size is not recorded counts ten times its file.
    const bytes = pixels > 0 ? pixels * 4 : attachment.size * 10;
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
        this.pictures.set(key, img, bytes);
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
  const sourceRef = useRef(source);
  sourceRef.current = source;
  const [stage] = useState(
    () =>
      new FileStage({
        read: (attachment, version, signal) => sourceRef.current.view(attachment, version, signal),
        imageUrl: (attachment, version) => sourceRef.current.imageUrl(attachment, version),
        fitted: (attachment, version) => fittedImage(sourceRef.current.imageUrl(attachment, version), attachment, versionSha(attachment, version), viewerBox()),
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
