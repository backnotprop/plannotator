/**
 * The compiled CLI's code highlighter: a worker, started when a document links
 * a code file or one is opened. `build:hook` bundles it with Pierre and every
 * Shiki grammar and stores it zstd-compressed (build/compress-embedded.ts).
 * Compiled into the CLI's own bundle it took 25 MB of the binary; it takes 1.5.
 *
 * The process owns the worker: it serves one session and exits, and the worker
 * never keeps it alive.
 */
import type { CodeHighlighter, HighlightError, HighlightResult } from "@plannotator/server/code-highlighter";
import type { WorkerReply, WorkerRequest } from "@plannotator/server/code-highlighter-worker";
import { readEmbeddedZstd } from "./embedded-zstd";

type Started = { ok: true; highlight: CodeHighlighter["highlight"] } | { ok: false; error: HighlightError };

const failed = (kind: HighlightError["kind"], cause: unknown): { ok: false; error: HighlightError } => ({
  ok: false,
  error: { kind, cause: cause instanceof Error ? cause.message : String(cause) },
});

/** Settles once the worker is ready or cannot load. `onDeath`: it was ready and stopped; every unanswered file has its answer. */
function startWorker(source: Uint8Array<ArrayBuffer>, onDeath: () => void): Promise<Started> {
  return new Promise((settle) => {
    const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
    const worker = new Worker(url, { ref: false });
    const waiting = new Map<number, (result: HighlightResult) => void>();
    let nextId = 0;
    let phase: "loading" | "ready" | "stopped" = "loading";

    const finish = (id: number, result: HighlightResult) => {
      waiting.get(id)?.(result);
      waiting.delete(id);
    };
    const stopped = (cause: string) => {
      const before = phase;
      phase = "stopped"; // a crash reports twice: the error, then the close
      if (before === "stopped") return;
      URL.revokeObjectURL(url);
      if (before === "loading") return settle(failed("load-failed", cause));
      onDeath();
      for (const id of [...waiting.keys()]) finish(id, failed("worker-died", cause));
    };

    worker.onmessage = ({ data }: MessageEvent<WorkerReply>) => {
      switch (data.kind) {
        case "ready":
          phase = "ready";
          URL.revokeObjectURL(url);
          return settle({
            ok: true,
            highlight: (file) =>
              new Promise((resolve) => {
                const request: WorkerRequest = { id: nextId++, file };
                waiting.set(request.id, resolve);
                worker.postMessage(request);
              }),
          });
        case "highlighted":
          return finish(data.id, { ok: true, html: data.html });
        case "refused":
          return finish(data.id, failed("highlight-failed", data.cause));
      }
    };
    worker.onerror = (event) => {
      worker.terminate();
      stopped(event.message);
    };
    worker.addEventListener("close", () => stopped("the worker exited"));
  });
}

export function workerHighlighter(readSource: () => Promise<Uint8Array>): CodeHighlighter {
  let current: Promise<Started> | null = null;

  // A dead worker is replaced by the next request; a source that does not load never will.
  const start = async (): Promise<Started> => {
    try {
      return await startWorker(new Uint8Array(await readSource()), () => (current = null));
    } catch (error) {
      return failed("load-failed", error);
    }
  };
  const worker = () => (current ??= start());

  return {
    prepare() {
      void worker();
    },
    async highlight(file) {
      const started = await worker();
      return started.ok ? started.highlight(file) : started;
    },
  };
}

export const embeddedHighlighter = workerHighlighter(() =>
  // @ts-ignore - Bun import attribute for an embedded file
  readEmbeddedZstd(import("../dist/embedded/code-highlighter-worker.js.zst", { with: { type: "file" } })),
);
