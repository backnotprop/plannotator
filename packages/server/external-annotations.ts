/**
 * External Annotations — Bun server handler.
 *
 * Thin HTTP adapter over the shared annotation store. Handles routing,
 * request parsing, and SSE broadcasting using Bun's Request/Response +
 * ReadableStream APIs.
 *
 * The Pi extension has a mirror handler using node:http primitives at
 * apps/pi-extension/server/external-annotations.ts.
 */

import {
  createAnnotationStore,
  transformPlanInput,
  transformReviewInput,
  serializeSSEEvent,
  HEARTBEAT_COMMENT,
  HEARTBEAT_INTERVAL_MS,
  validateReplyTarget,
  validateAnnotationPatch,
  validateContextPatch,
  type AnnotationStore,
  type StorableAnnotation,
  type ExternalAnnotationEvent,
} from "@plannotator/shared/external-annotation";

export type { ExternalAnnotationEvent } from "@plannotator/shared/external-annotation";

// ---------------------------------------------------------------------------
// Handler interface (matches existing EditorAnnotationHandler pattern)
// ---------------------------------------------------------------------------

export interface ExternalAnnotationHandler {
  handle: (
    req: Request,
    url: URL,
    options?: { disableIdleTimeout?: () => void },
  ) => Promise<Response | null>;
  /** Push annotations directly into the store (bypasses HTTP, reuses same validation). */
  addAnnotations: (body: unknown) => { ids: string[] } | { error: string };
  /** Send an event that is not a store mutation (session-closed) to every open stream. */
  broadcast: (event: ExternalAnnotationEvent<StorableAnnotation>) => void;
  /**
   * Whether the agent that asked for this review is gone (`agent-gone`):
   * sent to every open stream when it changes, and, once set, to every
   * stream that opens (gone or back), so a tab opened, reloaded or
   * reconnected later says where things stand.
   * Only the CLI's code review sets it (apps/hook/server/review-agent-watch.ts);
   * Pi's review server lives in Pi's own process, so its agent is never gone
   * while a tab can still reach it.
   */
  setAgentGone: (gone: boolean) => void;
  /** How many tabs hold the stream open now. */
  openStreams: () => number;
}

// ---------------------------------------------------------------------------
// Route prefix
// ---------------------------------------------------------------------------

const BASE = "/api/external-annotations";
const STREAM = `${BASE}/stream`;

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

export function createExternalAnnotationHandler(
  mode: "plan" | "review",
): ExternalAnnotationHandler {
  const store: AnnotationStore<StorableAnnotation> = createAnnotationStore();
  const subscribers = new Set<ReadableStreamDefaultController>();
  const encoder = new TextEncoder();
  const transform = mode === "plan" ? transformPlanInput : transformReviewInput;

  const broadcast = (event: ExternalAnnotationEvent<StorableAnnotation>) => {
    const data = encoder.encode(serializeSSEEvent(event));
    for (const controller of subscribers) {
      try {
        controller.enqueue(data);
      } catch {
        // Controller closed — clean up on next iteration
        subscribers.delete(controller);
      }
    }
  };

  // Wire store mutations → SSE broadcast
  store.onMutation(broadcast);

  // null until a host says (only the CLI's code review does): no stream hears it then.
  let agentGone: boolean | null = null;

  return {
    broadcast,

    setAgentGone(gone: boolean) {
      if (gone === agentGone) return;
      agentGone = gone;
      broadcast({ type: "agent-gone", gone });
    },

    openStreams: () => subscribers.size,

    addAnnotations(body: unknown): { ids: string[] } | { error: string } {
      const parsed = transform(body);
      if ("error" in parsed) return { error: parsed.error };
      const created = store.add(parsed.annotations);
      return { ids: created.map((a) => a.id) };
    },

    async handle(
      req: Request,
      url: URL,
      options?: { disableIdleTimeout?: () => void },
    ): Promise<Response | null> {
      // --- SSE stream ---
      if (url.pathname === STREAM && req.method === "GET") {
        options?.disableIdleTimeout?.();

        let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
        let ctrl: ReadableStreamDefaultController;

        const stream = new ReadableStream({
          start(controller) {
            ctrl = controller;

            // Send current state as snapshot
            const snapshot: ExternalAnnotationEvent<StorableAnnotation> = {
              type: "snapshot",
              annotations: store.getAll(),
            };
            controller.enqueue(encoder.encode(serializeSSEEvent(snapshot)));
            // Every stream hears where things stand, back included: a tab that
            // reconnects after missing `gone: false` takes its notice down.
            if (agentGone !== null) controller.enqueue(encoder.encode(serializeSSEEvent({ type: "agent-gone", gone: agentGone })));

            subscribers.add(controller);

            // Heartbeat to keep connection alive
            heartbeatTimer = setInterval(() => {
              try {
                controller.enqueue(encoder.encode(HEARTBEAT_COMMENT));
              } catch {
                // Stream closed
                if (heartbeatTimer) clearInterval(heartbeatTimer);
                subscribers.delete(controller);
              }
            }, HEARTBEAT_INTERVAL_MS);
          },
          cancel() {
            if (heartbeatTimer) clearInterval(heartbeatTimer);
            subscribers.delete(ctrl);
          },
        });

        return new Response(stream, {
          headers: {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-cache",
            Connection: "keep-alive",
          },
        });
      }

      // --- GET snapshot (polling fallback) ---
      if (url.pathname === BASE && req.method === "GET") {
        const since = url.searchParams.get("since");
        if (since !== null) {
          const sinceVersion = parseInt(since, 10);
          if (!isNaN(sinceVersion) && sinceVersion === store.version) {
            return new Response(null, { status: 304 });
          }
        }
        return Response.json({
          annotations: store.getAll(),
          version: store.version,
        });
      }

      // --- POST (add single or batch) ---
      if (url.pathname === BASE && req.method === "POST") {
        try {
          const body = await req.json();
          const parsed = transform(body);

          if ("error" in parsed) {
            return Response.json({ error: parsed.error }, { status: 400 });
          }

          const created = store.add(parsed.annotations);
          return Response.json(
            { ids: created.map((a) => a.id) },
            { status: 201 },
          );
        } catch {
          return Response.json({ error: "Invalid JSON" }, { status: 400 });
        }
      }

      // --- PATCH (update fields on a single annotation) ---
      if (url.pathname === BASE && req.method === "PATCH") {
        const id = url.searchParams.get("id");
        if (!id) {
          return Response.json({ error: "Missing ?id parameter" }, { status: 400 });
        }
        let body: unknown;
        try {
          body = await req.json();
        } catch {
          return Response.json({ error: "Invalid JSON" }, { status: 400 });
        }
        // Field-level validation with the same validators POST applies:
        // unknown keys are dropped and a malformed structured value is a 400,
        // never a stored one that the renderer then reads a property off
        // (`{"diagramAnchor": null}` used to blank the page).
        const patch = validateAnnotationPatch(mode, body);
        if ("error" in patch) {
          return Response.json({ error: patch.error }, { status: 400 });
        }
        const contextProblem = validateContextPatch(
          store.getAll().find((a) => a.id === id),
          patch.fields,
        );
        if (contextProblem) return Response.json({ error: contextProblem }, { status: 400 });
        // A reply must point at an existing, different annotation and must
        // not close a cycle: the export and the panel treat cycle members as
        // roots, but the invalid state should not be creatable in the first
        // place. (POST never carries inReplyTo, so PATCH is the only ingest.)
        if ("inReplyTo" in patch.fields) {
          const problem = validateReplyTarget(store.getAll(), id, patch.fields.inReplyTo);
          if (problem) return Response.json({ error: problem }, { status: 400 });
        }
        const updated = store.update(id, patch.fields as Partial<StorableAnnotation>);
        if (!updated) {
          return Response.json({ error: "Not found" }, { status: 404 });
        }
        return Response.json({ annotation: updated });
      }

      // --- DELETE (by id, by source, or clear all) ---
      if (url.pathname === BASE && req.method === "DELETE") {
        const id = url.searchParams.get("id");
        const source = url.searchParams.get("source");

        if (id) {
          store.remove(id);
          return Response.json({ ok: true });
        }

        if (source) {
          const count = store.clearBySource(source);
          return Response.json({ ok: true, removed: count });
        }

        const count = store.clearAll();
        return Response.json({ ok: true, removed: count });
      }

      // Not handled — pass through
      return null;
    },
  };
}
