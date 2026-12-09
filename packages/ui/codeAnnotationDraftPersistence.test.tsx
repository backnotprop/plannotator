/**
 * Draft persistence tests for the code-review annotation autosave
 * (useCodeAnnotationDraft), exercising the REAL stack: the actual hook mounted
 * in React on one side, the actual saveDraft/loadDraft/deleteDraft disk layer
 * (packages/shared/draft.ts) on the other, joined by a fetch shim that mirrors
 * the review server's /api/draft pass-through handlers.
 *
 * Regression guard for #948: deleting every annotation must remove the draft
 * from disk (not leave a stale one that the recovery banner re-offers on
 * refresh). Also guards that a fresh, unengaged session never deletes an
 * unrestored draft sitting on disk at mount.
 *
 * Requires DOM_TESTS=1 (happy-dom preload). Run:
 *   DOM_TESTS=1 bun test codeAnnotationDraftPersistence
 */
import { describe, test, expect, beforeAll, afterAll, afterEach } from 'bun:test';
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { useCodeAnnotationDraft } from './hooks/useCodeAnnotationDraft';
import { localReviewDraftTransport } from '../review-editor/utils/localReviewDraft';
import { resetDraftTransport, setDraftTransport } from './hooks/useAnnotationDraft';
import type { CodeAnnotation } from './types';
import { saveDraft, loadDraft, deleteDraft, getDraftGeneration, missingDraftHeaders } from '../shared/draft';

const hasDom = typeof document !== 'undefined';

const DRAFT_KEY = 'code-annotation-draft-test';
const DEBOUNCE_WAIT_MS = 650; // hook debounce is 500ms

const ANNOTATION = {
  id: 'a1',
  filePath: 'src/index.ts',
  lineStart: 10,
  lineEnd: 10,
  side: 'new',
  type: 'comment',
  comment: 'fix this',
  originalText: 'const x = 1;',
} as unknown as CodeAnnotation;

const CONTEXT_NOTE: CodeAnnotation = {
  id: 'context-1',
  type: 'comment',
  filePath: 'src/index.ts',
  lineStart: 10,
  lineEnd: 10,
  side: 'new',
  text: 'The caller expects this value on startup.',
  createdAt: 1,
  source: 'review-agent',
  role: 'context',
};

// ---------------------------------------------------------------------------
// Real-disk fetch shim (mirrors the review server's /api/draft handlers)
// ---------------------------------------------------------------------------

const realFetch = globalThis.fetch;
let dataDir = '';
let prevDataDirEnv: string | undefined;
// Records every /api/draft request so tests can assert on what the hook actually
// sent (e.g. that an external-annotation clear issued no DELETE).
const draftCalls: { method: string; url: string }[] = [];

function installFetchShim() {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.startsWith('/api/draft')) {
      const parsedUrl = new URL(url, 'http://localhost');
      const method = init?.method ?? 'GET';
      draftCalls.push({ method, url });
      if (method === 'GET') {
        const data = loadDraft(DRAFT_KEY);
        return data
          ? new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } })
          : new Response(null, { status: 204, headers: missingDraftHeaders(getDraftGeneration(DRAFT_KEY)) });
      }
      if (method === 'POST') {
        saveDraft(DRAFT_KEY, JSON.parse(String(init?.body)));
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (method === 'DELETE') {
        const rawGeneration = parsedUrl.searchParams.get('generation');
        const generation = rawGeneration === null ? undefined : Number(rawGeneration);
        deleteDraft(DRAFT_KEY, Number.isFinite(generation) && generation >= 0 ? generation : undefined);
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
    }
    return new Response('Not found', { status: 404 });
  }) as typeof fetch;
}

beforeAll(() => {
  if (!hasDom) return;
  dataDir = mkdtempSync(join(tmpdir(), 'plannotator-code-draft-test-'));
  prevDataDirEnv = process.env.PLANNOTATOR_DATA_DIR;
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  installFetchShim();
});

afterAll(() => {
  if (!hasDom) return;
  globalThis.fetch = realFetch;
  if (prevDataDirEnv === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
  else process.env.PLANNOTATOR_DATA_DIR = prevDataDirEnv;
  rmSync(dataDir, { recursive: true, force: true });
});

afterEach(() => {
  if (!hasDom) return;
  deleteDraft(DRAFT_KEY);
  draftCalls.length = 0;
});

// ---------------------------------------------------------------------------
// Hook harness (the review hook is reactive — it autosaves on prop change)
// ---------------------------------------------------------------------------

type HookOptions = Parameters<typeof useCodeAnnotationDraft>[0];
type HookResult = ReturnType<typeof useCodeAnnotationDraft>;

const options = (over: Partial<HookOptions> = {}): HookOptions => ({
  annotations: [],
  viewedFiles: new Set<string>(),
  isApiMode: true,
  submitted: false,
  ...over,
});

function Harness({ opts, resultRef }: { opts: HookOptions; resultRef: { current: HookResult | null } }) {
  resultRef.current = useCodeAnnotationDraft(opts);
  return null;
}

interface Session {
  result: { current: HookResult | null };
  rerender: (opts: HookOptions) => Promise<void>;
  unmount: () => Promise<void>;
}

const tick = (ms: number) => act(async () => new Promise((r) => setTimeout(r, ms)));

async function mountSession(opts: HookOptions): Promise<Session> {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const resultRef: { current: HookResult | null } = { current: null };
  let root: Root;
  await act(async () => {
    root = createRoot(host);
    root.render(<Harness opts={opts} resultRef={resultRef} />);
  });
  await tick(0); // let the on-mount GET .then chain settle (sets hasMountedRef)
  return {
    result: resultRef,
    rerender: async (next: HookOptions) => {
      await act(async () => {
        root.render(<Harness opts={next} resultRef={resultRef} />);
      });
    },
    unmount: async () => {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    },
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('code-review annotation draft persistence', () => {
  for (const priorWrite of [false, true]) {
    test.skipIf(!hasDom)(`a rejecting flush still allows switching and saving the next target (prior write: ${priorWrite})`, async () => {
      const attempts: object[] = [];
      const transportA = {
        load: async () => ({ data: null, generation: null }),
        save: async (body: object) => { attempts.push(body); throw new Error('offline'); },
        remove: async () => {},
      };
      const saved: object[] = [];
      const transportB = { ...transportA, save: async (body: object) => { saved.push(body); } };
      const s = await mountSession(options({ transport: transportA }));
      try {
        if (priorWrite) {
          await s.rerender(options({ transport: transportA, annotations: [ANNOTATION] }));
          await tick(DEBOUNCE_WAIT_MS); // leaves an already-rejected in-flight write
        }
        const latest = { ...ANNOTATION, text: 'latest edit' };
        await s.rerender(options({ transport: transportA, annotations: [latest] }));
        await act(async () => {
          await s.result.current!.flushBeforeSwitch();
          s.result.current!.adoptDraftTarget({ found: false, draftGeneration: null }, transportB);
        });
        expect(attempts.at(-1)).toMatchObject({ codeAnnotations: [latest] });
        await s.rerender(options({ transport: transportB, annotations: [latest] }));
        await tick(DEBOUNCE_WAIT_MS);
        expect(saved.at(-1)).toMatchObject({ codeAnnotations: [latest] });
      } finally { await s.unmount(); }
    });
  }

  for (const operation of ['initial load', 'target load', 'save'] as const) {
    test.skipIf(!hasDom)(`a target-mismatch 409 on ${operation} offers recovery and retains comments through an in-place refresh`, async () => {
      const diskFetch = globalThis.fetch;
      let activeTarget = operation === 'initial load' ? 'local-other' : 'local-a';
      let conflicts = 0;
      globalThis.fetch = (async (input, init) => {
        const requested = new URL(String(input), 'http://localhost').searchParams.get('target');
        if (requested !== activeTarget) {
          conflicts++;
          return Response.json({ code: 'draft_target_changed', error: 'Review draft target changed' }, { status: 409 });
        }
        return diskFetch(input, init);
      }) as typeof fetch;
      const transport = localReviewDraftTransport('local-a', 'page-1');
      const s = await mountSession(options({ transport }));
      try {
        const comments = [{ ...ANNOTATION, localReviewTarget: 'local-a' }];
        activeTarget = 'local-other';
        if (operation === 'target load') {
          await act(async () => { s.result.current!.adoptDraftTarget({ found: true, draftGeneration: 7 }, transport); });
        }
        await s.rerender(options({ transport, annotations: comments }));
        await tick(DEBOUNCE_WAIT_MS);
        expect(s.result.current!.draftTargetChanged).toBe(true);
        expect(conflicts).toBe(1); // a mismatch is not a transient load failure
        expect(loadDraft(DRAFT_KEY)).toBeNull(); // never writes into the other target

        // A failed refresh must keep the notice; successful in-place refresh
        // selects this tab's comparison again without clearing its comments.
        await act(async () => { s.result.current!.adoptDraftTarget(undefined); });
        expect(s.result.current!.draftTargetChanged).toBe(true);
        await act(async () => {
          await s.result.current!.flushBeforeSwitch();
          activeTarget = 'local-a';
          s.result.current!.adoptDraftTarget({ found: false, draftGeneration: 9 }, transport);
        });
        await tick(DEBOUNCE_WAIT_MS);
        expect(s.result.current!.draftTargetChanged).toBe(false);
        expect(loadDraft(DRAFT_KEY)).toMatchObject({ codeAnnotations: comments, draftGeneration: 10 });
      } finally {
        await s.unmount();
        globalThis.fetch = diskFetch;
      }
    });
  }

  test.skipIf(!hasDom)('a slow initial restore read cannot offer the previous target after a switch', async () => {
    let finishLoad!: (value: { data: unknown; generation: null }) => void;
    const oldTransport = {
      load: () => new Promise<{ data: unknown; generation: null }>(resolve => { finishLoad = resolve; }),
      save: async () => {}, remove: async () => {},
    };
    const saved: object[] = [];
    const nextTransport = {
      load: async () => ({ data: null, generation: null }),
      save: async (body: object) => { saved.push(body); }, remove: async () => {},
    };
    const s = await mountSession(options({ transport: oldTransport }));
    try {
      await act(async () => { s.result.current!.adoptDraftTarget({ found: false, draftGeneration: 7 }, nextTransport); });
      await s.rerender(options({ transport: nextTransport }));
      await act(async () => { finishLoad({ data: { codeAnnotations: [ANNOTATION], ts: Date.now() }, generation: null }); });
      expect(s.result.current!.draftBanner).toBeNull();
      await s.rerender(options({ transport: nextTransport, annotations: [{ ...ANNOTATION, id: 'new-target' }] }));
      await tick(DEBOUNCE_WAIT_MS);
      expect(saved.at(-1)).toMatchObject({ codeAnnotations: [{ ...ANNOTATION, id: 'new-target' }], draftGeneration: 8 });
    } finally { await s.unmount(); }
  });

  test.skipIf(!hasDom)('switching before the debounce saves to the old target, reads the new target, then resumes there', async () => {
    const savedA: object[] = [];
    const savedB: object[] = [];
    const merged: CodeAnnotation[] = [];
    const transportA = {
      load: async () => ({ data: null, generation: null }),
      save: async (body: object) => { savedA.push(body); },
      remove: async () => {},
    };
    const onB = { ...ANNOTATION, id: 'on-b' };
    let finishLoad!: (value: { data: unknown; generation: null }) => void;
    const transportB = {
      load: () => new Promise<{ data: unknown; generation: null }>(resolve => { finishLoad = resolve; }),
      save: async (body: object) => { savedB.push(body); },
      remove: async () => {},
    };
    const s = await mountSession(options({ transport: transportA }));
    try {
      await s.rerender(options({ transport: transportA, annotations: [ANNOTATION] }));
      // Switch immediately; waiting for debounce here would hide lost edits.
      await act(async () => { await s.result.current!.flushBeforeSwitch(); });
      expect(savedA).toHaveLength(1);
      expect(savedA[0]).toMatchObject({ codeAnnotations: [ANNOTATION] });
      await tick(DEBOUNCE_WAIT_MS);
      expect(savedA).toHaveLength(1);
      await act(async () => {
        s.result.current!.adoptDraftTarget({ found: true, draftGeneration: 40 }, transportB);
      });
      await s.rerender(options({
        transport: transportB, annotations: [ANNOTATION],
        onDraftTargetMerge: items => { merged.push(...items.annotations); },
      }));
      await tick(DEBOUNCE_WAIT_MS);
      expect(savedB).toEqual([]); // never overwrite B before reading it
      await act(async () => { finishLoad({ data: { codeAnnotations: [onB], draftGeneration: 40 }, generation: null }); });
      expect(merged).toEqual([onB]);
      await s.rerender(options({ transport: transportB, annotations: [ANNOTATION, ...merged] }));
      await tick(DEBOUNCE_WAIT_MS);
      expect(savedB.at(-1)).toMatchObject({ codeAnnotations: [ANNOTATION, onB], draftGeneration: 41 });
      expect(savedA).toHaveLength(1);
    } finally { await s.unmount(); }
  });

  test.skipIf(!hasDom)('a viewed-only draft is offered if independent progress becomes unavailable after loading', async () => {
    saveDraft(DRAFT_KEY, { viewedFiles: ['a.ts'], autoViewSuppressed: ['b.ts'], ts: Date.now() });
    const s = await mountSession(options({ persistViewedFiles: false }));
    expect(s.result.current!.draftBanner).toBeNull();
    await s.rerender(options({ persistViewedFiles: true }));
    expect(s.result.current!.draftBanner?.viewedCount).toBe(1);
    let restored: ReturnType<HookResult['restoreDraft']>;
    await act(async () => { restored = s.result.current!.restoreDraft(); });
    expect(restored!.viewedFiles).toEqual(['a.ts']);
    expect(restored!.autoViewSuppressed).toEqual(['b.ts']);
    await s.unmount();
  });

  test.skipIf(!hasDom)('a context-only draft can be restored and cleared without counting a reviewer comment', async () => {
    const first = await mountSession(options({ contextNotes: [CONTEXT_NOTE] }));
    try {
      await tick(DEBOUNCE_WAIT_MS);
      expect(loadDraft(DRAFT_KEY)).toMatchObject({ codeAnnotations: [], contextNotes: [CONTEXT_NOTE] });
    } finally { await first.unmount(); }

    let restoredNotes: CodeAnnotation[] = [];
    const second = await mountSession(options({
      contextNotes: [],
      onRestoreContextNotes: notes => { restoredNotes = notes; },
    }));
    try {
      expect(second.result.current!.draftBanner).toBeNull();
      expect(restoredNotes).toEqual([CONTEXT_NOTE]);
      await second.rerender(options({ contextNotes: restoredNotes }));
      await second.rerender(options({ contextNotes: [] }));
      await tick(DEBOUNCE_WAIT_MS);
      expect(loadDraft(DRAFT_KEY)).toMatchObject({ contextNotes: [], codeAnnotations: [] });
      expect(draftCalls.some(call => call.method === 'DELETE')).toBe(false);
    } finally { await second.unmount(); }
  });

  test.skipIf(!hasDom)('incoming context leaves an unrestored draft on disk', async () => {
    const saved = { codeAnnotations: [ANNOTATION], contextNotes: [CONTEXT_NOTE], draftGeneration: 4, ts: Date.now() };
    saveDraft(DRAFT_KEY, saved);
    const recovered: CodeAnnotation[] = [];
    const s = await mountSession(options({
      contextNotes: [],
      onRestoreContextNotes: notes => { recovered.push(...notes); },
    }));
    try {
      expect(recovered).toEqual([CONTEXT_NOTE]);
      await s.rerender(options({ contextNotes: [{ ...CONTEXT_NOTE, id: 'new-live-note' }] }));
      await tick(DEBOUNCE_WAIT_MS);
      expect(loadDraft(DRAFT_KEY)).toEqual(saved);
      expect(s.result.current!.draftBanner).toMatchObject({ count: 1 });
      await act(async () => {
        expect(s.result.current!.restoreDraft()).toMatchObject({
          annotations: [ANNOTATION],
        });
      });
    } finally { await s.unmount(); }
  });

  test.skipIf(!hasDom)('switching targets offers the new draft context independently of reviewer comments', async () => {
    saveDraft(DRAFT_KEY, { codeAnnotations: [], contextNotes: [CONTEXT_NOTE], draftGeneration: 2, ts: Date.now() });
    const nextNote = { ...CONTEXT_NOTE, id: 'next-target-note', filePath: 'src/other.ts' };
    const transport = {
      load: async () => ({ data: { codeAnnotations: [], contextNotes: [nextNote], patchChanged: true }, generation: 3 }),
      save: async () => {},
      remove: async () => {},
    };
    const recovered: Array<{ notes: CodeAnnotation[]; patchChanged: boolean }> = [];
    const s = await mountSession(options({
      contextNotes: [],
      onRestoreContextNotes: (notes, patchChanged) => { recovered.push({ notes, patchChanged }); },
    }));
    try {
      expect(s.result.current!.draftBanner).toBeNull();
      expect(recovered).toEqual([{ notes: [CONTEXT_NOTE], patchChanged: false }]);
      await act(async () => {
        await s.result.current!.flushBeforeSwitch();
        s.result.current!.adoptDraftTarget({ found: true, draftGeneration: 3 }, transport);
      });
      expect(s.result.current!.draftBanner).toBeNull();
      expect(recovered).toEqual([
        { notes: [CONTEXT_NOTE], patchChanged: false },
        { notes: [nextNote], patchChanged: true },
      ]);
    } finally { await s.unmount(); }
  });

  test.skipIf(!hasDom)('independent progress never restores legacy viewed marks or puts them in annotation drafts', async () => {
    saveDraft(DRAFT_KEY, { codeAnnotations: [ANNOTATION], viewedFiles: ['stale.ts'], autoViewSuppressed: ['stale.ts'], ts: Date.now() });
    const s = await mountSession(options({ persistViewedFiles: false }));
    expect(s.result.current!.draftBanner?.viewedCount).toBe(0);
    let restored: ReturnType<HookResult['restoreDraft']>;
    await act(async () => { restored = s.result.current!.restoreDraft(); });
    expect(restored!.annotations).toHaveLength(1);
    expect(restored!.viewedFiles).toEqual([]);
    expect(restored!.autoViewSuppressed).toEqual([]);
    await s.rerender(options({ persistViewedFiles: false, annotations: [ANNOTATION], viewedFiles: new Set(['fresh.ts']) }));
    await tick(DEBOUNCE_WAIT_MS);
    expect(loadDraft(DRAFT_KEY)).toMatchObject({ codeAnnotations: [ANNOTATION] });
    expect((loadDraft(DRAFT_KEY) as { viewedFiles?: string[] }).viewedFiles).toBeUndefined();
    await s.unmount();
  });

  test.skipIf(!hasDom)('deleting every annotation removes the draft so it does not resurrect (#948)', async () => {
    // Session 1: mount empty (lets the on-mount GET settle so hasMountedRef is
    // set), then the user adds an annotation -> it autosaves to disk.
    const s1 = await mountSession(options());
    await s1.rerender(options({ annotations: [ANNOTATION] }));
    await tick(DEBOUNCE_WAIT_MS);
    const afterSave = loadDraft(DRAFT_KEY) as { codeAnnotations?: unknown[] } | null;
    expect(afterSave).not.toBeNull();
    expect(afterSave!.codeAnnotations).toHaveLength(1);

    // User deletes the last annotation -> list empty. Pre-fix the autosave
    // skipped, leaving the stale draft on disk; now it must delete it.
    await s1.rerender(options({ annotations: [] }));
    await tick(DEBOUNCE_WAIT_MS);
    expect(loadDraft(DRAFT_KEY)).toBeNull();
    await s1.unmount();

    // Session 2: fresh page -> no draft on disk -> no recovery banner.
    const s2 = await mountSession(options());
    expect(s2.result.current!.draftBanner).toBeNull();
    await s2.unmount();
  });

  test.skipIf(!hasDom)('external (source-tagged) annotation churn does not arm engagement or delete the draft', async () => {
    // External-tool annotations (SSE-sourced) arrive via allAnnotations without
    // user action. They must NOT count as "the user had content", or clearing
    // them would fire a tombstone delete. (Regression guard for the engagement
    // signal being keyed on user-authored annotations only.)
    const EXTERNAL = { ...(ANNOTATION as object), id: 'ext1', source: 'eslint' } as unknown as CodeAnnotation;

    const s = await mountSession(options());
    // External annotation appears, then disappears — pure external churn.
    await s.rerender(options({ annotations: [EXTERNAL] }));
    await tick(DEBOUNCE_WAIT_MS);
    await s.rerender(options({ annotations: [] }));
    await tick(DEBOUNCE_WAIT_MS);

    // Engagement is keyed on user-authored annotations, so the external clear must
    // NOT have issued an empty-state DELETE. (If external annotations armed the
    // flag, a draft holding real user work in an interleaved session could be
    // wiped.) Assert directly on the wire: no DELETE was sent.
    expect(draftCalls.filter((c) => c.method === 'DELETE')).toHaveLength(0);
    await s.unmount();
  });

  test.skipIf(!hasDom)('a fresh, unengaged session does not delete an unrestored draft on disk', async () => {
    // A draft from a previous session sits on disk.
    saveDraft(DRAFT_KEY, {
      codeAnnotations: [ANNOTATION],
      viewedFiles: [],
      draftGeneration: 1,
      ts: Date.now(),
    });

    // Mount fresh: the user has NOT restored, so annotations are empty. The
    // empty-state autosave must NOT fire a delete (the guard keys on having had
    // annotations this session, which we haven't).
    const s = await mountSession(options());
    expect(s.result.current!.draftBanner).toEqual({ count: 1, viewedCount: 0, timeAgo: 'just now' });

    // Re-render still-empty (new Set identity) to actually run the autosave
    // effect through the guard path, then wait past the debounce.
    await s.rerender(options({ viewedFiles: new Set<string>() }));
    await tick(DEBOUNCE_WAIT_MS);

    // The unrestored draft survives — the banner can still offer it.
    const stillThere = loadDraft(DRAFT_KEY) as { codeAnnotations?: unknown[] } | null;
    expect(stillThere).not.toBeNull();
    expect(stillThere!.codeAnnotations).toHaveLength(1);
    await s.unmount();
  });

  test.skipIf(!hasDom)('auto-view suppression round-trips, and an older draft without it restores empty', async () => {
    // Guards the "come back to this" contract across a reload: a file the
    // reviewer un-viewed must still be off-limits to auto-view after the draft
    // comes back. The second half guards backward compatibility — a draft
    // written before the field must restore, not throw or resurrect state.
    const s1 = await mountSession(options());
    await s1.rerender(options({
      annotations: [ANNOTATION],
      viewedFiles: new Set(['src/a.ts']),
      autoViewSuppressed: new Set(['src/b.ts']),
    }));
    await tick(DEBOUNCE_WAIT_MS);
    const saved = loadDraft(DRAFT_KEY) as { autoViewSuppressed?: string[] } | null;
    expect(saved!.autoViewSuppressed).toEqual(['src/b.ts']);
    await s1.unmount();

    const s2 = await mountSession(options());
    // restoreDraft clears the banner, so it is a state update like any other.
    let restoredSuppressed: string[] = [];
    await act(async () => { restoredSuppressed = s2.result.current!.restoreDraft().autoViewSuppressed; });
    expect(restoredSuppressed).toEqual(['src/b.ts']);
    await s2.unmount();

    // A draft written by a build that predates the field.
    deleteDraft(DRAFT_KEY);
    saveDraft(DRAFT_KEY, {
      codeAnnotations: [ANNOTATION],
      viewedFiles: ['src/a.ts'],
      draftGeneration: 1,
      ts: Date.now(),
    });
    const s3 = await mountSession(options());
    let restored = { viewedFiles: [] as string[], autoViewSuppressed: [] as string[] };
    await act(async () => { restored = s3.result.current!.restoreDraft(); });
    expect(restored.viewedFiles).toEqual(['src/a.ts']);
    expect(restored.autoViewSuppressed).toEqual([]);
    await s3.unmount();
  });

  test.skipIf(!hasDom)('suppression alone does not keep an otherwise empty draft alive', async () => {
    // Deliberate edge (#948 semantics stay untouched): the un-view set is not
    // content. A session with nothing but suppression is still empty and still
    // tombstones, so clear-everything keeps meaning what it means today.
    const s = await mountSession(options());
    await s.rerender(options({ annotations: [ANNOTATION] }));
    await tick(DEBOUNCE_WAIT_MS);
    expect(loadDraft(DRAFT_KEY)).not.toBeNull();

    await s.rerender(options({ annotations: [], autoViewSuppressed: new Set(['src/b.ts']) }));
    await tick(DEBOUNCE_WAIT_MS);
    expect(loadDraft(DRAFT_KEY)).toBeNull();
    await s.unmount();
  });
});

describe('PR draft served for a changed patch (#1590)', () => {
  test.skipIf(!hasDom)('restoreDraft reports the server patchChanged flag so the host re-checks anchors; absent means false', async () => {
    // The review server adds patchChanged when it serves a PR draft through
    // the target key for a different patch. Losing it on the way through the
    // hook would restore stale line comments as if nothing had moved.
    saveDraft(DRAFT_KEY, { codeAnnotations: [ANNOTATION], draftGeneration: 1, ts: Date.now(), patchChanged: true });
    const s = await mountSession(options());
    expect(s.result.current!.draftBanner).not.toBeNull();
    let restored: ReturnType<HookResult['restoreDraft']> | null = null;
    await act(async () => { restored = s.result.current!.restoreDraft(); });
    expect(restored!.patchChanged).toBe(true);
    expect(restored!.annotations).toHaveLength(1);
    await s.unmount();

    deleteDraft(DRAFT_KEY);
    saveDraft(DRAFT_KEY, { codeAnnotations: [ANNOTATION], draftGeneration: 1, ts: Date.now() });
    const s2 = await mountSession(options());
    let plain: ReturnType<HookResult['restoreDraft']> | null = null;
    await act(async () => { plain = s2.result.current!.restoreDraft(); });
    expect(plain!.patchChanged).toBe(false);
    await s2.unmount();
  });
});

describe('in-place switch onto another draft target (#1590)', () => {
  // A host that behaves like the review App: it owns the annotation list,
  // appends whatever the hook auto-merges after a switch, and can be edited.
  interface Host {
    result: { current: HookResult | null };
    ids: () => string[];
    setAnnotations: (next: CodeAnnotation[]) => Promise<void>;
    setViewed: (next: Set<string>) => Promise<void>;
    adopt: (state: { found: boolean; draftGeneration: number | null }) => Promise<void>;
    unmount: () => Promise<void>;
  }

  const ann = (id: string) => ({ ...(ANNOTATION as object), id }) as unknown as CodeAnnotation;

  async function mountHost(initial: CodeAnnotation[], extra: Partial<HookOptions> = {}): Promise<Host> {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const resultRef: { current: HookResult | null } = { current: null };
    const control: {
      setAnnotations?: React.Dispatch<React.SetStateAction<CodeAnnotation[]>>;
      setViewed?: React.Dispatch<React.SetStateAction<Set<string>>>;
      annotations: CodeAnnotation[];
    } = { annotations: initial };
    function MergingHost() {
      const [annotations, setAnnotations] = React.useState<CodeAnnotation[]>(initial);
      const [viewedFiles, setViewed] = React.useState<Set<string>>(new Set());
      control.setAnnotations = setAnnotations;
      control.setViewed = setViewed;
      control.annotations = annotations;
      resultRef.current = useCodeAnnotationDraft(options({
        annotations,
        viewedFiles,
        onDraftTargetMerge: (items) => setAnnotations((prev) => [...prev, ...items.annotations]),
        ...extra,
      }));
      return null;
    }
    let root: Root;
    await act(async () => {
      root = createRoot(host);
      root.render(<MergingHost />);
    });
    await tick(0);
    return {
      result: resultRef,
      ids: () => control.annotations.map((a) => a.id),
      setAnnotations: async (next) => { await act(async () => { control.setAnnotations!(next); }); },
      setViewed: async (next) => { await act(async () => { control.setViewed!(next); }); },
      adopt: async (state) => { await act(async () => { resultRef.current!.adoptDraftTarget(state); }); },
      unmount: async () => { await act(async () => { root.unmount(); }); host.remove(); },
    };
  }

  const diskIds = () =>
    ((loadDraft(DRAFT_KEY) as { codeAnnotations?: Array<{ id: string }> } | null)?.codeAnnotations ?? []).map((a) => a.id);

  test.skipIf(!hasDom)('adopting the target floor lets the next autosave land past an old tombstone', async () => {
    const h = await mountHost([]);
    // The target just switched onto was submitted at generation 40 earlier.
    saveDraft(DRAFT_KEY, { codeAnnotations: [ANNOTATION], draftGeneration: 39, ts: Date.now() });
    deleteDraft(DRAFT_KEY, 40);
    await h.adopt({ found: false, draftGeneration: 40 });
    await h.setAnnotations([ann('new-after-switch')]);
    await tick(DEBOUNCE_WAIT_MS);
    const saved = loadDraft(DRAFT_KEY) as { draftGeneration?: number } | null;
    expect(diskIds()).toEqual(['new-after-switch']);
    expect(saved!.draftGeneration!).toBeGreaterThan(40);
    await h.unmount();
  });

  test.skipIf(!hasDom)('no edit: the switch merges the target\'s unsent items into the session and saves both, with no blocking banner', async () => {
    const h = await mountHost([ann('mine')]);
    saveDraft(DRAFT_KEY, { codeAnnotations: [ann('waiting-on-b')], draftGeneration: 12, ts: Date.now() });
    await h.adopt({ found: true, draftGeneration: 12 });
    await h.setViewed(new Set(['src/b.ts'])); // the switch replaces viewed files
    await tick(DEBOUNCE_WAIT_MS);
    expect(h.ids()).toEqual(['mine', 'waiting-on-b']);
    expect(diskIds()).toEqual(['mine', 'waiting-on-b']);
    expect(h.result.current!.draftBanner).toBeNull();
    // Nothing is left waiting: later edits keep saving.
    await h.setAnnotations([ann('mine'), ann('waiting-on-b'), ann('later')]);
    await tick(DEBOUNCE_WAIT_MS);
    expect(diskIds()).toEqual(['mine', 'waiting-on-b', 'later']);
    await h.unmount();
  });

  test.skipIf(!hasDom)('an emptied session does not delete the target\'s draft; its items are merged in instead', async () => {
    const h = await mountHost([]);
    await h.setAnnotations([ann('mine')]);
    await h.setAnnotations([]); // engaged, then emptied
    await tick(DEBOUNCE_WAIT_MS);
    saveDraft(DRAFT_KEY, { codeAnnotations: [ann('waiting-on-b')], draftGeneration: 20, ts: Date.now() });
    await h.adopt({ found: true, draftGeneration: 20 });
    await h.setViewed(new Set());
    await tick(DEBOUNCE_WAIT_MS);
    expect(h.ids()).toEqual(['waiting-on-b']);
    expect(diskIds()).toEqual(['waiting-on-b']);
    await h.unmount();
  });

  test.skipIf(!hasDom)('a comment deleted this session is not merged back from a target saved before the delete', async () => {
    const h = await mountHost([ann('keep'), ann('x')]);
    await h.setAnnotations([ann('keep')]); // x deleted
    saveDraft(DRAFT_KEY, { codeAnnotations: [ann('keep'), ann('x'), ann('y')], draftGeneration: 30, ts: Date.now() });
    await h.adopt({ found: true, draftGeneration: 30 });
    await tick(0);
    expect(h.ids()).toEqual(['keep', 'y']);
    await h.unmount();
  });

  test.skipIf(!hasDom)('switching back onto a target holding only this session\'s own items merges nothing', async () => {
    let merges = 0;
    const s = await mountSession(options({ annotations: [ann('mine')], onDraftTargetMerge: () => { merges += 1; } }));
    saveDraft(DRAFT_KEY, { codeAnnotations: [ann('mine')], draftGeneration: 3, ts: Date.now() });
    await act(async () => { s.result.current!.adoptDraftTarget({ found: true, draftGeneration: 3 }); });
    await tick(0);
    expect(merges).toBe(0);
    expect(s.result.current!.draftBanner).toBeNull();
    await s.unmount();
  });

  describe('switching again while the previous target\'s load is still in flight', () => {
    // A transport whose loads resolve only when the test says so, so a slow
    // B load can be made to land after the switch to C.
    function deferredTransport() {
      const loads: Array<(v: { data: unknown; generation: number | null }) => void> = [];
      const saves: Array<{ codeAnnotations?: Array<{ id: string }> }> = [];
      setDraftTransport({
        load: () => new Promise((resolve) => { loads.push(resolve); }),
        save: async (body) => { saves.push(body as { codeAnnotations?: Array<{ id: string }> }); },
        remove: async () => {},
      });
      return { loads, saves };
    }

    afterEach(() => { resetDraftTransport(); });

    test.skipIf(!hasDom)('a failed switch keeps the current target protected until its pending draft load merges', async () => {
      const t = deferredTransport();
      const h = await mountHost([ann('mine')]);
      try {
        t.loads.shift()!({ data: null, generation: null });
        await tick(0);
        await h.adopt({ found: true, draftGeneration: 5 });
        await h.setViewed(new Set(['b.ts']));
        await act(async () => {
          await h.result.current!.flushBeforeSwitch();
          h.result.current!.adoptDraftTarget(undefined); // attempted switch failed
        });
        await tick(DEBOUNCE_WAIT_MS);
        expect(t.saves).toEqual([]); // must not overwrite the unread draft
        await act(async () => {
          t.loads.shift()!({ data: { codeAnnotations: [ann('waiting-on-b')], draftGeneration: 5 }, generation: null });
        });
        await tick(DEBOUNCE_WAIT_MS);
        expect(h.ids()).toEqual(['mine', 'waiting-on-b']);
        expect(t.saves.at(-1)?.codeAnnotations?.map(a => a.id)).toEqual(['mine', 'waiting-on-b']);
      } finally { await h.unmount(); }
    });

    test.skipIf(!hasDom)('a failed switch cannot release an unreadable target to autosave', async () => {
      const t = scriptedTransport(['fail', 'fail', 'fail', 'fail', bDraft]);
      const h = await mountHost([ann('mine')]);
      try {
        await h.adopt({ found: true, draftGeneration: 5 });
        await h.setViewed(new Set(['b.ts']));
        await tick(DEBOUNCE_WAIT_MS);
        await act(async () => { h.result.current!.adoptDraftTarget(undefined); });
        await h.setAnnotations([ann('mine'), ann('later')]);
        await tick(DEBOUNCE_WAIT_MS); // retries the protected read, then merges
        await tick(DEBOUNCE_WAIT_MS);
        expect(h.ids()).toEqual(['mine', 'later', 'waiting-on-b']);
        expect(t.saves.every(body => body.codeAnnotations?.some(a => a.id === 'waiting-on-b'))).toBe(true);
        expect(t.saves.length).toBeGreaterThan(0);
      } finally { await h.unmount(); }
    });

    test.skipIf(!hasDom)('A→B(draft, slow)→C(no draft): nothing stale is merged, and C keeps saving', async () => {
      const t = deferredTransport();
      const h = await mountHost([ann('mine')]);
      t.loads.shift()?.({ data: null, generation: null }); // the page-load GET
      await tick(0);
      await h.adopt({ found: true, draftGeneration: 5 }); // B: load in flight
      await h.setViewed(new Set(['b.ts']));
      await h.adopt({ found: false, draftGeneration: null }); // C
      await h.setAnnotations([ann('mine'), ann('on-c')]);
      await tick(DEBOUNCE_WAIT_MS);
      expect(t.saves.at(-1)?.codeAnnotations?.map((a) => a.id)).toEqual(['mine', 'on-c']);
      // B's load finally lands: ignored.
      await act(async () => { t.loads.shift()?.({ data: { codeAnnotations: [ann('stale-b')], draftGeneration: 5, ts: 1 }, generation: null }); });
      await tick(0);
      expect(h.ids()).toEqual(['mine', 'on-c']);
      expect(h.result.current!.draftBanner).toBeNull();
      await h.unmount();
    });

    test.skipIf(!hasDom)('A→B(draft, slow)→C(draft): only C\'s items merge; B resolving late is ignored', async () => {
      const t = deferredTransport();
      const h = await mountHost([ann('mine')]);
      t.loads.shift()?.({ data: null, generation: null });
      await tick(0);
      await h.adopt({ found: true, draftGeneration: 5 }); // B
      await h.adopt({ found: true, draftGeneration: 7 }); // C
      const [bLoad, cLoad] = [t.loads.shift()!, t.loads.shift()!];
      await act(async () => { cLoad({ data: { codeAnnotations: [ann('on-c')], draftGeneration: 7, ts: 1 }, generation: null }); });
      await act(async () => { bLoad({ data: { codeAnnotations: [ann('stale-b')], draftGeneration: 5, ts: 1 }, generation: null }); });
      await tick(DEBOUNCE_WAIT_MS);
      expect(h.ids()).toEqual(['mine', 'on-c']);
      expect(t.saves.at(-1)?.codeAnnotations?.map((a) => a.id)).toEqual(['mine', 'on-c']);
      await h.unmount();
    });

    // A transport whose target loads follow a script: each entry answers one
    // load call ('fail' rejects, 'hang' never settles, otherwise resolves).
    function scriptedTransport(script: Array<'fail' | 'hang' | { data: unknown }>) {
      const saves: Array<{ codeAnnotations?: Array<{ id: string }> }> = [];
      let calls = 0;
      setDraftTransport({
        load: () => {
          calls += 1;
          if (calls === 1) return Promise.resolve({ data: null, generation: null }); // page-load GET
          const step = script.shift() ?? 'fail';
          if (step === 'fail') return Promise.reject(new Error('offline'));
          if (step === 'hang') return new Promise(() => {});
          return Promise.resolve({ data: step.data, generation: null });
        },
        save: async (body) => { saves.push(body as { codeAnnotations?: Array<{ id: string }> }); },
        remove: async () => {},
      });
      return { saves, loadCalls: () => calls - 1 };
    }
    const bDraft = { data: { codeAnnotations: [{ ...(ANNOTATION as object), id: 'waiting-on-b' }], draftGeneration: 5, ts: 1 } };

    test.skipIf(!hasDom)('a failed read is retried once; when the retry succeeds the draft merges and saving resumes', async () => {
      const t = scriptedTransport(['fail', bDraft]);
      const h = await mountHost([ann('mine')]);
      await h.adopt({ found: true, draftGeneration: 5 });
      await h.setViewed(new Set(['b.ts']));
      await tick(DEBOUNCE_WAIT_MS);
      expect(t.loadCalls()).toBe(2);
      expect(h.ids()).toEqual(['mine', 'waiting-on-b']);
      expect(t.saves.at(-1)?.codeAnnotations?.map((a) => a.id)).toEqual(['mine', 'waiting-on-b']);
      await h.unmount();
    });

    test.skipIf(!hasDom)('a hung read times out into the same retry path instead of pausing autosave', async () => {
      const t = scriptedTransport(['hang', bDraft]);
      const h = await mountHost([ann('mine')], { targetLoadTimeoutMs: 50 });
      await h.adopt({ found: true, draftGeneration: 5 });
      await h.setViewed(new Set(['b.ts']));
      await tick(100); // the 50ms timeout fires; the retry reads B and merges
      await tick(DEBOUNCE_WAIT_MS);
      expect(h.ids()).toEqual(['mine', 'waiting-on-b']);
      expect(t.saves.at(-1)?.codeAnnotations?.map((a) => a.id)).toEqual(['mine', 'waiting-on-b']);
      await h.unmount();
    });

    test.skipIf(!hasDom)('when both attempts fail the unread draft is never overwritten; the next change retries the read and saves once it succeeds', async () => {
      // Initial read: two failures. The switch's own save attempt re-reads:
      // two more failures. The next edit's save attempt re-reads: success.
      const t = scriptedTransport(['fail', 'fail', 'fail', 'fail', bDraft]);
      const h = await mountHost([ann('mine')]);
      await h.adopt({ found: true, draftGeneration: 5 });
      await h.setViewed(new Set(['b.ts']));
      await tick(DEBOUNCE_WAIT_MS);
      expect(t.saves).toEqual([]); // nothing written over B's unread draft
      // The reviewer keeps working: the next save attempt re-reads B first.
      await h.setAnnotations([ann('mine'), ann('later')]);
      await tick(DEBOUNCE_WAIT_MS); // this save attempt re-reads B and merges
      await tick(DEBOUNCE_WAIT_MS); // then the merged state is saved
      expect(h.ids()).toEqual(['mine', 'later', 'waiting-on-b']);
      expect(t.saves.at(-1)?.codeAnnotations?.map((a) => a.id)).toEqual(['mine', 'later', 'waiting-on-b']);
      await h.unmount();
    });

    test.skipIf(!hasDom)('an unreadable target does not block the session: switching on resumes saving under the next target', async () => {
      const t = scriptedTransport(['fail', 'fail']);
      const h = await mountHost([ann('mine')]);
      await h.adopt({ found: true, draftGeneration: 5 });
      await h.setViewed(new Set(['b.ts']));
      await tick(DEBOUNCE_WAIT_MS);
      expect(t.saves).toEqual([]);
      await h.adopt({ found: false, draftGeneration: null }); // on to C
      await tick(DEBOUNCE_WAIT_MS);
      expect(t.saves.at(-1)?.codeAnnotations?.map((a) => a.id)).toEqual(['mine']);
      await h.unmount();
    });
  });
});

// A render error's notice takes the review's place (ui's RegionBoundary), and its Reload reloads the page: neither may
// drop the comment saved half a second after it was made. What regresses: a comment added just before the failure is
// gone after Reload.
describe('a render error, and its Reload, keep the comment waiting to be saved', () => {
  function recordingTransport(order: string[] = []) {
    const saves: { codeAnnotations?: CodeAnnotation[] }[] = [];
    return {
      saves,
      order,
      transport: {
        load: async () => ({ data: null, generation: null }),
        save: async (body: object) => {
          saves.push(body as { codeAnnotations?: CodeAnnotation[] });
          order.push('save');
        },
        remove: async () => {},
      },
    };
  }

  test.skipIf(!hasDom)('the host unmounting with a save still waiting sends it', async () => {
    const t = recordingTransport();
    const s = await mountSession(options({ transport: t.transport }));
    await s.rerender(options({ transport: t.transport, annotations: [ANNOTATION] }));
    expect(t.saves).toEqual([]);
    await s.unmount();
    await tick(20);
    expect(t.saves.map((d) => d.codeAnnotations?.map((a) => a.id))).toEqual([['a1']]);
  });

  test.skipIf(!hasDom)('a change of the comments sends no extra save: only the last state, after the pause', async () => {
    const t = recordingTransport();
    const s = await mountSession(options({ transport: t.transport }));
    try {
      await s.rerender(options({ transport: t.transport, annotations: [ANNOTATION] }));
      await s.rerender(options({ transport: t.transport, annotations: [ANNOTATION, { ...ANNOTATION, id: 'a2' }] }));
      await tick(20);
      expect(t.saves).toEqual([]);
      await tick(DEBOUNCE_WAIT_MS);
      expect(t.saves.map((d) => d.codeAnnotations?.map((a) => a.id))).toEqual([['a1', 'a2']]);
    } finally { await s.unmount(); }
  });

  test.skipIf(!hasDom)("a failure box's Reload sends the waiting save before the page reloads", async () => {
    const { reloadAfterFlush } = await import('./utils/beforeReload');
    const t = recordingTransport();
    const s = await mountSession(options({ transport: t.transport }));
    try {
      await s.rerender(options({ transport: t.transport, annotations: [ANNOTATION] }));
      await act(async () => {
        await reloadAfterFlush(() => t.order.push('reload'));
      });
      expect(t.order).toEqual(['save', 'reload']);
      expect(t.saves[0]?.codeAnnotations?.map((a) => a.id)).toEqual(['a1']);
      // Sent once: the pause's own save does not follow.
      await tick(DEBOUNCE_WAIT_MS);
      expect(t.saves).toHaveLength(1);
    } finally { await s.unmount(); }
  });
});
