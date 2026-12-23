/**
 * External Annotations — shared types, store logic, and SSE helpers.
 *
 * Runtime-agnostic: no node:fs, no node:http, no Bun APIs.
 * Both the Bun server handler and Pi server handler import this module
 * and wrap it with their respective HTTP transport layers.
 *
 * The store is generic — plan servers store Annotation objects,
 * review servers store CodeAnnotation objects. The mode-specific
 * input transformers handle validation and field assignment.
 */

// Reply-threading validation for PATCH ingest, re-exported so both HTTP
// adapters import it from the module they already use.
export { validateReplyTarget } from "./annotation-threads";

import {
  parseDiagramAdditionalTargets,
  DIAGRAM_ANCHOR_EXPECTATION,
  parseDiagramAnchor,
  type DiagramAnchor,
} from "./diagram-anchor";
import { parseImageRegion, type ImageRegion } from "./image-region";
import { parseSheetAnchor, SHEET_ANCHOR_EXPECTATION, type SheetAnchor } from "./sheet-anchor";
import {
  MAX_PAGE_URL_LENGTH,
  parseHtmlAdditionalTargets,
  parseHtmlElementAnchor,
  parseHtmlElementContext,
} from "./html-anchor";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Constraint for any annotation type the store can hold. */
export type StorableAnnotation = { id: string; source?: string };

export type ExternalAnnotationEvent<T = unknown> =
  | { type: "snapshot"; annotations: T[] }
  | { type: "add"; annotations: T[] }
  | { type: "remove"; ids: string[] }
  | { type: "clear"; source?: string }
  | { type: "update"; id: string; annotation: T }
  /**
   * Not an annotation change: the agent session that opened this review
   * closed it (`POST /api/host/close`, packages/shared/host-control.ts). The
   * tab shows it; the reviewer's unsent comments stay in the draft. `by`:
   * "agent" when the agent asked to close it, "session" when plan mode or the
   * agent session itself ended (Pi's plan review).
   */
  | { type: "session-closed"; by: "agent" | "session"; unsentAnnotations: number }
  /**
   * Not an annotation change: whether the agent that asked for this code
   * review is gone, so nothing can receive its decision
   * (packages/shared/review-agent-gone.ts). Sent when it changes, and, once a
   * host has set it, to every stream that opens. The review stays open: the tab keeps
   * every comment and its draft, and says so.
   */
  | { type: "agent-gone"; gone: boolean };

// ---------------------------------------------------------------------------
// SSE helpers
// ---------------------------------------------------------------------------

/** Heartbeat comment to keep SSE connections alive (sent every 30s). */
export const HEARTBEAT_COMMENT = ":\n\n";

/** Interval in ms between heartbeat comments. */
export const HEARTBEAT_INTERVAL_MS = 30_000;

/** Encode an event as an SSE `data:` line. */
export function serializeSSEEvent<T>(event: ExternalAnnotationEvent<T>): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}

// ---------------------------------------------------------------------------
// Input validation — shared helpers
// ---------------------------------------------------------------------------

export interface ParseError {
  error: string;
}

/**
 * Unwrap a POST body into an array of raw input objects.
 *
 * Accepts either:
 *   - A single annotation object: `{ source: "...", ... }`
 *   - A batch wrapper: `{ annotations: [{ source: "...", ... }, ...] }`
 */
function unwrapBody(body: unknown): Record<string, unknown>[] | ParseError {
  if (!body || typeof body !== "object") {
    return { error: "Request body must be a JSON object" };
  }

  const obj = body as Record<string, unknown>;

  // Batch format: { annotations: [...] }
  if (Array.isArray(obj.annotations)) {
    if (obj.annotations.length === 0) {
      return { error: "annotations array must not be empty" };
    }
    const items: Record<string, unknown>[] = [];
    for (let i = 0; i < obj.annotations.length; i++) {
      const item = obj.annotations[i];
      if (!item || typeof item !== "object") {
        return { error: `annotations[${i}] must be an object` };
      }
      items.push(item as Record<string, unknown>);
    }
    return items;
  }

  // Single format: { source: "...", ... }
  if (typeof obj.source === "string") {
    return [obj as Record<string, unknown>];
  }

  return { error: 'Missing required "source" field or "annotations" array' };
}

function requireString(obj: Record<string, unknown>, field: string, index: number): string | ParseError {
  const val = obj[field];
  if (typeof val !== "string" || val.length === 0) {
    return { error: `annotations[${index}] missing required "${field}" field` };
  }
  return val;
}

// ---------------------------------------------------------------------------
// Plan mode transformer — produces Annotation objects
// ---------------------------------------------------------------------------

/** The Annotation type shape for plan mode (mirrors packages/ui/types.ts). */
interface PlanAnnotation {
  id: string;
  blockId: string;
  startOffset: number;
  endOffset: number;
  type: string; // AnnotationType value
  text?: string;
  originalText: string;
  createdA: number;
  author?: string;
  source?: string;
  /** A comment on a rendered diagram part (see `diagram-anchor.ts`). The
   *  diagram blocks resolve it against their render; a row that resolves in
   *  no diagram lists as unanchored. */
  diagramAnchor?: DiagramAnchor;
  /** A comment on part of an image (see `image-region.ts`): the viewer
   *  draws its box; the export names the image, its line and the box. */
  imageRegion?: ImageRegion;
  /** A comment on spreadsheet cells (see `sheet-anchor.ts`). */
  sheetAnchor?: SheetAnchor;
}

const VALID_PLAN_TYPES = ["DELETION", "COMMENT", "GLOBAL_COMMENT"];

export function transformPlanInput(
  body: unknown,
): { annotations: PlanAnnotation[] } | ParseError {
  const items = unwrapBody(body);
  if ("error" in items) return items;

  const annotations: PlanAnnotation[] = [];
  for (let i = 0; i < items.length; i++) {
    const obj = items[i];

    const source = requireString(obj, "source", i);
    if (typeof source !== "string") return source;

    // Must have text content
    if (typeof obj.text !== "string" || obj.text.length === 0) {
      return { error: `annotations[${i}] missing required "text" field` };
    }

    // Validate type if provided, default to GLOBAL_COMMENT
    const type = typeof obj.type === "string" ? obj.type : "GLOBAL_COMMENT";
    if (!VALID_PLAN_TYPES.includes(type)) {
      return {
        error: `annotations[${i}] invalid type "${type}". Must be one of: ${VALID_PLAN_TYPES.join(", ")}`,
      };
    }

    // DELETION requires originalText (the text to remove)
    if (type === "DELETION" && (typeof obj.originalText !== "string" || obj.originalText.length === 0)) {
      return { error: `annotations[${i}] DELETION type requires non-empty "originalText" field` };
    }

    // COMMENT requires originalText so the renderer can pin it to a phrase.
    // External agents that want sidebar-only feedback should use GLOBAL_COMMENT
    // instead — without a phrase to anchor to, a COMMENT renders as an empty
    // quote bubble in the sidebar and exports as `Feedback on: ""`.
    if (type === "COMMENT" && (typeof obj.originalText !== "string" || obj.originalText.length === 0)) {
      return {
        error: `annotations[${i}] COMMENT requires non-empty "originalText" field. Use GLOBAL_COMMENT for sidebar-only feedback.`,
      };
    }

    // A diagram anchor is validated by the same fail-closed parser the ui
    // codec and the feedback archive run; a malformed one is refused rather
    // than stored as an anchor nothing can restore.
    let diagramAnchor: DiagramAnchor | undefined;
    if (obj.diagramAnchor !== undefined) {
      const parsed = parseDiagramAnchor(obj.diagramAnchor);
      if (parsed === null) {
        return { error: `annotations[${i}] invalid "diagramAnchor" (${DIAGRAM_ANCHOR_EXPECTATION})` };
      }
      diagramAnchor = parsed;
    }

    // An image region goes through the same fail-closed parser the export
    // and the feedback archive run: a malformed one is refused, never stored.
    let imageRegion: ImageRegion | undefined;
    if (obj.imageRegion !== undefined) {
      const parsed = parseImageRegion(obj.imageRegion);
      if (parsed === null) {
        return { error: `annotations[${i}] invalid "imageRegion" (expected { v: 1, src, sourceLine, box: { x, y, w, h }, naturalWidth, naturalHeight } with the box inside the image)` };
      }
      imageRegion = parsed;
    }

    // A sheet anchor goes through the same fail-closed parser
    // the grid, the export and the archive run; a malformed one is refused.
    let sheetAnchor: SheetAnchor | undefined;
    if (obj.sheetAnchor !== undefined) {
      const parsed = parseSheetAnchor(obj.sheetAnchor);
      if (parsed === null) {
        return { error: `annotations[${i}] invalid "sheetAnchor" (${SHEET_ANCHOR_EXPECTATION})` };
      }
      sheetAnchor = parsed;
    }

    annotations.push({
      id: crypto.randomUUID(),
      blockId: sheetAnchor !== undefined ? "sheet" : "external",
      startOffset: 0,
      endOffset: 0,
      type,
      text: String(obj.text),
      originalText: typeof obj.originalText === "string" ? obj.originalText : "",
      createdA: Date.now(),
      author: typeof obj.author === "string" ? obj.author : undefined,
      source,
      ...(diagramAnchor !== undefined && { diagramAnchor }),
      ...(imageRegion !== undefined && { imageRegion }),
      ...(sheetAnchor !== undefined && { sheetAnchor }),
    });
  }

  return { annotations };
}

// ---------------------------------------------------------------------------
// Review mode transformer — produces CodeAnnotation objects
// ---------------------------------------------------------------------------

/** The CodeAnnotation type shape for review mode (mirrors packages/ui/types.ts). */
interface ReviewAnnotation {
  id: string;
  type: string; // CodeAnnotationType value
  scope?: string;
  filePath: string;
  lineStart: number;
  lineEnd: number;
  side: string;
  text?: string;
  suggestedCode?: string;
  originalCode?: string;
  createdAt: number;
  author?: string;
  source?: string;
  // Agent review metadata (optional — only set by agent review findings)
  severity?: string; // "important" | "nit" | "pre_existing"
  reasoning?: string; // Validation chain explaining how the issue was confirmed
  reviewProfileLabel?: string; // Custom review profile that produced this finding
  prUrl?: string;
  prNumber?: number;
  prTitle?: string;
  prRepo?: string;
  diffScope?: "layer" | "full-stack";
  commitSha?: string;
  commitSubject?: string;
  gitButlerDiffType?: string;
  gitButlerDiffLabel?: string;
  gitButlerBase?: string;
  gitButlerSnapshotId?: string;
  /** Set only to "context": see `isContextAnnotation`. */
  role?: "context";
}

const VALID_REVIEW_TYPES = ["comment", "suggestion", "concern"];
const VALID_REVIEW_ROLES = ["feedback", "context"];

/**
 * A review annotation an outside tool posted with `role: "context"` (#2588):
 * words for the reviewer to read beside the diff, not a comment the reviewer
 * makes. The review app draws it on the diff, and never counts it, saves it in
 * the draft, sends it to the agent or posts it to a platform. POST sets the
 * role; PATCH cannot change it (it is not a patchable field).
 */
export function isContextAnnotation(annotation: { role?: unknown }): boolean {
  return annotation.role === "context";
}

/** The refusal POST and PATCH give a context note left with no file. */
const CONTEXT_NEEDS_FILE = `a "context" note needs a file: use scope "line" or "file"`;

/**
 * A PATCH must not leave a context note with no file (scope "general" or an
 * empty `filePath`): it is drawn only on the diff, so it would be stored but
 * shown and listed nowhere, and the person could not see or delete it.
 * Returns the refusal, or null when the patch is fine (or `stored` is unknown
 * or not a context note).
 */
export function validateContextPatch(
  stored: object | undefined,
  fields: Record<string, unknown>,
): string | null {
  if (!stored || !isContextAnnotation(stored)) return null;
  const current = stored as { scope?: unknown; filePath?: unknown };
  const scope = "scope" in fields ? fields.scope : current.scope;
  const filePath = "filePath" in fields ? fields.filePath : current.filePath;
  if (scope === "general" || typeof filePath !== "string" || filePath === "") {
    return CONTEXT_NEEDS_FILE;
  }
  return null;
}
const VALID_SIDES = ["old", "new"];
const VALID_SCOPES = ["line", "file", "general"];

/** A review finding's placement, derived from what it carries. */
export type FindingPlacement = {
  scope: "line" | "file" | "general";
  filePath: string;
  lineStart: number;
  lineEnd: number;
};

/**
 * Classify an agent review finding by what it carries, so nothing is dropped:
 *   file + a usable line → a line comment
 *   file, no line        → a whole-file comment
 *   neither              → a general (review-level) comment
 *
 * For file and general placements the line is 0; for general the path is "".
 * Consumers branch on `scope`, never on the sentinel values.
 */
export function classifyFindingPlacement(
  filePath: string,
  lineStart: number | null | undefined,
  lineEnd: number | null | undefined,
): FindingPlacement {
  const hasFile = filePath.length > 0;
  const hasLine = typeof lineStart === "number";
  if (hasFile && hasLine) {
    return {
      scope: "line",
      filePath,
      lineStart,
      lineEnd: typeof lineEnd === "number" ? lineEnd : lineStart,
    };
  }
  if (hasFile) {
    return { scope: "file", filePath, lineStart: 0, lineEnd: 0 };
  }
  return { scope: "general", filePath: "", lineStart: 0, lineEnd: 0 };
}

export function transformReviewInput(
  body: unknown,
): { annotations: ReviewAnnotation[] } | ParseError {
  const items = unwrapBody(body);
  if ("error" in items) return items;

  const annotations: ReviewAnnotation[] = [];
  for (let i = 0; i < items.length; i++) {
    const obj = items[i];

    const source = requireString(obj, "source", i);
    if (typeof source !== "string") return source;

    // scope: optional, defaults to "line"
    const scope = typeof obj.scope === "string" ? obj.scope : "line";
    if (!VALID_SCOPES.includes(scope)) {
      return {
        error: `annotations[${i}] invalid scope "${scope}". Must be one of: ${VALID_SCOPES.join(", ")}`,
      };
    }

    // Location requirements depend on scope:
    //   line    → filePath + lineStart + lineEnd required. A finding that claims
    //             a line must carry one, so a broken line finding is rejected
    //             rather than quietly passing as a vaguer comment.
    //   file    → filePath required; line ignored (defaults to 0).
    //   general → no file, no line (review-level; defaults to "" / 0).
    let filePath = "";
    let lineStart = 0;
    let lineEnd = 0;
    if (scope !== "general") {
      const fp = requireString(obj, "filePath", i);
      if (typeof fp !== "string") return fp;
      filePath = fp;
      if (scope === "line") {
        if (typeof obj.lineStart !== "number") {
          return { error: `annotations[${i}] missing required "lineStart" field` };
        }
        if (typeof obj.lineEnd !== "number") {
          return { error: `annotations[${i}] missing required "lineEnd" field` };
        }
        lineStart = obj.lineStart;
        lineEnd = obj.lineEnd;
      } else {
        lineStart = typeof obj.lineStart === "number" ? obj.lineStart : 0;
        lineEnd = typeof obj.lineEnd === "number" ? obj.lineEnd : 0;
      }
    }

    // side: optional, defaults to "new"
    const side = typeof obj.side === "string" ? obj.side : "new";
    if (!VALID_SIDES.includes(side)) {
      return {
        error: `annotations[${i}] invalid side "${side}". Must be one of: ${VALID_SIDES.join(", ")}`,
      };
    }

    // type: optional, defaults to "comment"
    const type = typeof obj.type === "string" ? obj.type : "comment";
    if (!VALID_REVIEW_TYPES.includes(type)) {
      return {
        error: `annotations[${i}] invalid type "${type}". Must be one of: ${VALID_REVIEW_TYPES.join(", ")}`,
      };
    }

    // role: optional, "feedback" (the default) or "context". A context note is
    // drawn only on the diff, so it needs a file to sit on.
    const role = obj.role === undefined ? "feedback" : obj.role;
    if (typeof role !== "string" || !VALID_REVIEW_ROLES.includes(role)) {
      return {
        error: `annotations[${i}] invalid role "${String(role)}". Must be one of: ${VALID_REVIEW_ROLES.join(", ")}`,
      };
    }
    if (role === "context" && scope === "general") {
      return {
        error: `annotations[${i}] ${CONTEXT_NEEDS_FILE}`,
      };
    }

    // Must have at least text or suggestedCode
    if (typeof obj.text !== "string" && typeof obj.suggestedCode !== "string") {
      return {
        error: `annotations[${i}] must have at least one of: text, suggestedCode`,
      };
    }

    if (
      obj.prNumber !== undefined &&
      (typeof obj.prNumber !== "number" || !Number.isSafeInteger(obj.prNumber) || obj.prNumber <= 0)
    ) {
      return { error: `annotations[${i}] invalid prNumber. Must be a positive integer` };
    }
    if (
      obj.diffScope !== undefined &&
      obj.diffScope !== "layer" &&
      obj.diffScope !== "full-stack"
    ) {
      return { error: `annotations[${i}] invalid diffScope. Must be one of: layer, full-stack` };
    }

    annotations.push({
      id: crypto.randomUUID(),
      type,
      scope,
      filePath,
      lineStart,
      lineEnd,
      side,
      text: typeof obj.text === "string" ? obj.text : undefined,
      suggestedCode: typeof obj.suggestedCode === "string" ? obj.suggestedCode : undefined,
      originalCode: typeof obj.originalCode === "string" ? obj.originalCode : undefined,
      createdAt: Date.now(),
      author: typeof obj.author === "string" ? obj.author : undefined,
      source,
      // Agent review metadata (optional — only set by agent review findings)
      ...(typeof obj.severity === "string" && { severity: obj.severity }),
      ...(typeof obj.reasoning === "string" && { reasoning: obj.reasoning }),
      ...(typeof obj.reviewProfileLabel === "string" && { reviewProfileLabel: obj.reviewProfileLabel }),
      ...(typeof obj.prUrl === "string" && { prUrl: obj.prUrl }),
      ...(typeof obj.prNumber === "number" && { prNumber: obj.prNumber }),
      ...(typeof obj.prTitle === "string" && { prTitle: obj.prTitle }),
      ...(typeof obj.prRepo === "string" && { prRepo: obj.prRepo }),
      ...((obj.diffScope === "layer" || obj.diffScope === "full-stack") && { diffScope: obj.diffScope }),
      ...(typeof obj.commitSha === "string" && { commitSha: obj.commitSha }),
      ...(typeof obj.commitSubject === "string" && { commitSubject: obj.commitSubject }),
      ...(typeof obj.gitButlerDiffType === "string" && { gitButlerDiffType: obj.gitButlerDiffType }),
      ...(typeof obj.gitButlerDiffLabel === "string" && { gitButlerDiffLabel: obj.gitButlerDiffLabel }),
      ...(typeof obj.gitButlerBase === "string" && { gitButlerBase: obj.gitButlerBase }),
      ...(typeof obj.gitButlerSnapshotId === "string" && { gitButlerSnapshotId: obj.gitButlerSnapshotId }),
      ...(role === "context" && { role: "context" as const }),
    });
  }

  return { annotations };
}

// ---------------------------------------------------------------------------
// Annotation Store (generic)
// ---------------------------------------------------------------------------

type MutationListener<T> = (event: ExternalAnnotationEvent<T>) => void;

export interface AnnotationStore<T extends StorableAnnotation> {
  /** Add fully-formed annotations. Returns the added annotations. */
  add(items: T[]): T[];
  /** Remove an annotation by ID. Returns true if found. */
  remove(id: string): boolean;
  /** Remove all annotations from a specific source. Returns count removed. */
  clearBySource(source: string): number;
  /**
   * Update an annotation by ID. Returns the updated annotation, or null if
   * not found. The identity fields `id` and `source` are pinned — values for
   * them in `fields` are ignored (`source` gates verbatim skill-instruction
   * injection in exported feedback and must not be clearable via PATCH).
   */
  update(id: string, fields: Partial<T>): T | null;
  /** Remove all annotations. Returns count removed. */
  clearAll(): number;
  /** Get all annotations (snapshot). */
  getAll(): T[];
  /** Monotonic version counter — incremented on every mutation. */
  readonly version: number;
  /** Register a listener for mutation events. Returns unsubscribe function. */
  onMutation(listener: MutationListener<T>): () => void;
}

/**
 * Create an in-memory annotation store.
 *
 * The store is runtime-agnostic — it holds data and emits events.
 * HTTP transport (SSE broadcasting, request parsing) is handled by
 * the server-specific adapter (Bun or Pi).
 */
export function createAnnotationStore<T extends StorableAnnotation>(): AnnotationStore<T> {
  const annotations: T[] = [];
  const listeners = new Set<MutationListener<T>>();
  let version = 0;

  function emit(event: ExternalAnnotationEvent<T>): void {
    for (const listener of listeners) {
      try {
        listener(event);
      } catch {
        // Don't let a failing listener break the store
      }
    }
  }

  return {
    add(items) {
      if (items.length > 0) {
        for (const item of items) {
          annotations.push(item);
        }
        version++;
        emit({ type: "add", annotations: items });
      }
      return items;
    },

    remove(id) {
      const idx = annotations.findIndex((a) => a.id === id);
      if (idx === -1) return false;
      annotations.splice(idx, 1);
      version++;
      emit({ type: "remove", ids: [id] });
      return true;
    },

    update(id, fields) {
      const idx = annotations.findIndex((a) => a.id === id);
      if (idx === -1) return null;
      // Identity fields are pinned and can never be set, cleared, or changed
      // by an update: `id` addresses the annotation, and `source` is the
      // security marker the feedback exporters key on — a tool-submitted
      // annotation (one carrying a `source`) must never receive verbatim
      // SKILL.md injection (#1229). PATCH is an unauthenticated localhost
      // surface, so allowing `{"source": ""}` through the merge would let
      // any local process strip the external marker and re-arm injection.
      const patch = { ...fields } as Record<string, unknown>;
      delete patch.id;
      delete patch.source;
      const merged = { ...annotations[idx], ...(patch as Partial<T>) } as T;
      annotations[idx] = merged;
      version++;
      emit({ type: "update", id, annotation: merged });
      return merged;
    },

    clearBySource(source) {
      const before = annotations.length;
      for (let i = annotations.length - 1; i >= 0; i--) {
        if (annotations[i].source === source) {
          annotations.splice(i, 1);
        }
      }
      const removed = before - annotations.length;
      if (removed > 0) {
        version++;
        emit({ type: "clear", source });
      }
      return removed;
    },

    clearAll() {
      const count = annotations.length;
      if (count > 0) {
        annotations.length = 0;
        version++;
        emit({ type: "clear" });
      }
      return count;
    },

    getAll() {
      return [...annotations];
    },

    get version() {
      return version;
    },

    onMutation(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

// ---------------------------------------------------------------------------
// PATCH validation (shared by both runtimes)
// ---------------------------------------------------------------------------

/**
 * `PATCH /api/external-annotations?id=…` used to merge its body into the
 * stored annotation verbatim: an unauthenticated localhost surface could
 * write `{"diagramAnchor": null}` — a value POST refuses — and the renderer
 * then read `.family` off it and took the page down (#1560 follow-up).
 *
 * The patch is now allowlisted and field-validated with the SAME validators
 * POST applies: a structured field goes through its own fail-closed parser
 * and a bad value is a 400, never a stored one. Unknown keys are dropped
 * (the wire shape is additive, so an unknown key is a newer or foreign
 * writer, not a reason to refuse the whole patch); `id` and `source` stay
 * immutable — the store pins them too, this is the outer layer.
 *
 * Empty after filtering is fine: the PATCH is then a no-op that still
 * answers 200 with the annotation, exactly as a patch of unknown keys did.
 * `null` on an optional field keeps its established meaning — clear it — and
 * is normalized to `undefined` so the stored row never holds a nullish value
 * a consumer could read a property off; a required field refuses it.
 */
export type AnnotationPatchMode = "plan" | "review";

type FieldValidator = (value: unknown) => { value: unknown } | ParseError;

/** Cap mirrors the viewer's own diagram multi-select ceiling. */
const MAX_DIAGRAM_ADDITIONAL_TARGETS = 16;
const MAX_PATCH_IMAGES = 50;
const MAX_PATCH_IMAGE_STRING = 4096;

const ok = (value: unknown): { value: unknown } => ({ value });

const str: FieldValidator = (value) =>
  typeof value === "string" ? ok(value) : { error: "must be a string" };

const bool: FieldValidator = (value) =>
  typeof value === "boolean" ? ok(value) : { error: "must be a boolean" };

const finiteNumber: FieldValidator = (value) =>
  typeof value === "number" && Number.isFinite(value)
    ? ok(value)
    : { error: "must be a finite number" };

const positiveInt: FieldValidator = (value) =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? ok(value)
    : { error: "must be a positive integer" };

const oneOf =
  (values: readonly string[]): FieldValidator =>
  (value) =>
    typeof value === "string" && values.includes(value)
      ? ok(value)
      : { error: `must be one of: ${values.join(", ")}` };

const cappedStr =
  (max: number): FieldValidator =>
  (value) =>
    typeof value === "string" && value.length <= max
      ? ok(value)
      : { error: `must be a string of at most ${max} characters` };

/** Attached images: `{ path, name }` pairs. */
const imageList: FieldValidator = (value) => {
  if (!Array.isArray(value)) return { error: "must be an array" };
  if (value.length > MAX_PATCH_IMAGES) {
    return { error: `must have at most ${MAX_PATCH_IMAGES} entries` };
  }
  const out: Array<{ path: string; name: string }> = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return { error: "entries must be { path, name } objects" };
    }
    const { path, name } = entry as Record<string, unknown>;
    if (typeof path !== "string" || path.length === 0 || path.length > MAX_PATCH_IMAGE_STRING) {
      return { error: 'entries need a non-empty string "path"' };
    }
    if (typeof name !== "string" || name.length > MAX_PATCH_IMAGE_STRING) {
      return { error: 'entries need a string "name"' };
    }
    out.push({ path, name });
  }
  return ok(out);
};

/** Parser-backed validators: the stored value is REPLACED by what the parser
 *  returns, so a merged field is always one the renderer can read. */
const viaParser =
  <T>(parse: (value: unknown) => T | null | undefined, hint: string): FieldValidator =>
  (value) => {
    const parsed = parse(value);
    if (parsed === null || parsed === undefined) return { error: hint };
    return ok(parsed);
  };

/** Lenient array parsers (junk entries are dropped, never fatal) still
 *  require an array: a scalar is a caller error worth reporting. */
const viaArrayParser =
  <T>(parse: (value: unknown) => T[]): FieldValidator =>
  (value) =>
    Array.isArray(value) ? ok(parse(value)) : { error: "must be an array" };

const PLAN_PATCH_FIELDS: Record<string, FieldValidator> = {
  type: oneOf(VALID_PLAN_TYPES),
  text: str,
  originalText: str,
  author: str,
  images: imageList,
  isQuickLabel: bool,
  quickLabelTip: str,
  diffContext: oneOf(["added", "removed", "modified"]),
  pageUrl: cappedStr(MAX_PAGE_URL_LENGTH),
  prUrl: str,
  inReplyTo: str,
  blockId: str,
  startOffset: finiteNumber,
  endOffset: finiteNumber,
  diagramAnchor: viaParser(
    parseDiagramAnchor,
    DIAGRAM_ANCHOR_EXPECTATION,
  ),
  diagramAdditionalTargets: viaArrayParser((value) =>
    parseDiagramAdditionalTargets(value, MAX_DIAGRAM_ADDITIONAL_TARGETS),
  ),
  imageRegion: viaParser(
    parseImageRegion,
    'expected { v: 1, src, sourceLine, box: { x, y, w, h }, naturalWidth, naturalHeight } with the box inside the image',
  ),
  htmlAnchor: viaParser(
    parseHtmlElementAnchor,
    'expected { selector, tagName, text?, point? }',
  ),
  htmlAdditionalTargets: viaArrayParser((value) => parseHtmlAdditionalTargets(value)),
  sheetAnchor: viaParser(parseSheetAnchor, SHEET_ANCHOR_EXPECTATION),
  elementContext: viaParser(
    parseHtmlElementContext,
    'expected a bounded element description carrying a "tag"',
  ),
};

const REVIEW_PATCH_FIELDS: Record<string, FieldValidator> = {
  type: oneOf(VALID_REVIEW_TYPES),
  scope: oneOf(VALID_SCOPES),
  side: oneOf(VALID_SIDES),
  filePath: str,
  lineStart: finiteNumber,
  lineEnd: finiteNumber,
  charStart: finiteNumber,
  charEnd: finiteNumber,
  tokenText: str,
  selectedText: str,
  selectedTextFromEdits: bool,
  text: str,
  suggestedCode: str,
  originalCode: str,
  images: imageList,
  author: str,
  severity: oneOf(["important", "nit", "pre_existing"]),
  reasoning: str,
  reviewProfileLabel: str,
  conventionalLabel: str,
  decorations: (value) => {
    if (!Array.isArray(value)) return { error: "must be an array" };
    const allowed = ["blocking", "non-blocking", "if-minor"];
    for (const entry of value) {
      if (typeof entry !== "string" || !allowed.includes(entry)) {
        return { error: `entries must be one of: ${allowed.join(", ")}` };
      }
    }
    return ok([...value]);
  },
  inReplyTo: str,
  prUrl: str,
  prNumber: positiveInt,
  prTitle: str,
  prRepo: str,
  diffScope: oneOf(["layer", "full-stack"]),
  commitSha: str,
  commitSubject: str,
  gitButlerDiffType: str,
  gitButlerDiffLabel: str,
  gitButlerBase: str,
  gitButlerSnapshotId: str,
};

/**
 * Fields that carry the annotation's structure rather than its content: a
 * PATCH may change them, never clear them. An annotation with no `type`, or a
 * line comment with no `filePath`, is not a thing the UI can render — and the
 * anchors are the crash vector this validator exists for, so `null` on one is
 * the caller error it looks like (400), not a silent un-anchoring.
 */
const NON_CLEARABLE_FIELDS = new Set([
  "type",
  "originalText",
  "blockId",
  "startOffset",
  "endOffset",
  "scope",
  "side",
  "filePath",
  "lineStart",
  "lineEnd",
  "diagramAnchor",
  "diagramAdditionalTargets",
  "imageRegion",
  "htmlAnchor",
  "htmlAdditionalTargets",
  "elementContext",
  "sheetAnchor",
]);

/**
 * Validate and narrow a PATCH body for `mode`. Returns the fields that may be
 * merged into the stored annotation, or a `ParseError` naming the field whose
 * value failed its validator.
 */
export function validateAnnotationPatch(
  mode: AnnotationPatchMode,
  body: unknown,
): { fields: Record<string, unknown> } | ParseError {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { error: "Request body must be a JSON object" };
  }
  const fieldsByName = mode === "plan" ? PLAN_PATCH_FIELDS : REVIEW_PATCH_FIELDS;
  const fields: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
    // Identity fields are pinned (the store deletes them too).
    if (key === "id" || key === "source" || key === "__proto__") continue;
    const validator = fieldsByName[key];
    // Unknown key: dropped, not fatal — the wire shape is additive.
    if (!validator) continue;
    // `undefined` never survives JSON, but a host calling the validator
    // directly may pass it: treat it as "not provided".
    if (value === undefined) continue;
    if (value === null) {
      if (NON_CLEARABLE_FIELDS.has(key)) {
        return { error: `invalid "${key}": must not be null` };
      }
      fields[key] = undefined;
      continue;
    }
    const result = validator(value);
    if ("error" in result) return { error: `invalid "${key}": ${result.error}` };
    fields[key] = result.value;
  }
  return { fields };
}
