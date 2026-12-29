/**
 * The `CodeHighlightWorker` of Plannotator's own windows (@plannotator/ui/utils/codeHighlight): the Inbox, plan
 * review and annotate make a code fence's markup in a Web Worker (fence.worker.ts, fenceMarkup.ts), so the page
 * never tokenizes and only writes the markup.
 *
 * The worker starts on the first fence, once per page. It has no grammars of its own: each request carries those the
 * page's highlighter has attached and the worker has not been sent (all of them, so a grammar that injects into
 * another one is there too), and the request's theme, as Pierre resolved them. Anything that fails (no Worker, a CSP
 * that refuses it, a grammar that does not clone, a worker gone silent) answers null, and the page highlights that
 * fence itself.
 */
import type { CodeHighlightWorker } from '@plannotator/ui/utils/codeHighlight';
import type { FenceLanguage, FenceMarkupReply, FenceMarkupRequest } from './fenceMarkup';

/** A worker that has not said a word yet is given this long; one that has, the time a very large fence takes. */
const SILENT_AT_START_MS = 2000;
const SILENT_MS = 15_000;

/** The page's attached grammars, by name, as Pierre resolved them (what the worker must have too). */
export interface FenceGrammars {
  attached: () => Iterable<string>;
  resolved: (name: string) => FenceLanguage | undefined;
  theme: (name: string) => FenceMarkupRequest['themes'];
}

/** Loaded by the page before any fence is asked for; imported on use so it stays out of a page's first load. */
async function pierreGrammars(): Promise<FenceGrammars> {
  const { AttachedLanguages, ResolvedLanguages, getResolvedThemes } = await import('@pierre/diffs');
  return {
    attached: () => AttachedLanguages,
    resolved: (name) => ResolvedLanguages.get(name) as FenceLanguage | undefined,
    // Pierre resolves a theme as its own DiffsTheme (since 1.6); the worker's Shiki loads the TextMate theme inside
    // it, under the name the page asks for.
    theme: (name) => getResolvedThemes([name as never]).flatMap((theme) => (theme.textmate ? [{ ...theme.textmate, name }] : [])),
  };
}

const startWorker = () => import('./fence.worker?worker&inline').then((module) => new module.default());

export function createFenceWorker(start: () => Promise<Worker> = startWorker, loadGrammars: () => Promise<FenceGrammars> = pierreGrammars): CodeHighlightWorker {
  let started: Promise<Worker | null> | null = null;
  let loaded: Promise<FenceGrammars> | null = null;
  let broken = false;
  let nextId = 0;
  const waiting = new Map<number, (html: string | null) => void>();
  const sentLangs = new Set<string>();
  const sentThemes = new Set<string>();
  let spoken = false;
  let silence: ReturnType<typeof setTimeout> | undefined;
  /** Counted from the last word, or from the first request of a worker that had nothing to do. */
  const listen = () => {
    clearTimeout(silence);
    // A page that was busy itself hears the answers it slept through first.
    const late = () => (silence = setTimeout(fail, 250));
    silence = waiting.size > 0 ? setTimeout(late, spoken ? SILENT_MS : SILENT_AT_START_MS) : undefined;
  };
  const fail = () => {
    broken = true;
    clearTimeout(silence);
    void started?.then((w) => w?.terminate());
    for (const done of waiting.values()) done(null);
    waiting.clear();
  };
  const worker = () =>
    (started ??= start().then(
      (w) => {
        w.addEventListener('message', (event: MessageEvent<FenceMarkupReply>) => {
          spoken = true;
          const done = waiting.get(event.data?.id);
          waiting.delete(event.data?.id);
          listen();
          done?.(typeof event.data.html === 'string' ? event.data.html : null);
        });
        w.addEventListener('error', fail);
        w.addEventListener('messageerror', fail);
        return w;
      },
      () => {
        fail();
        return null;
      },
    ));
  return {
    async html(code, lang, theme) {
      if (broken) return null;
      const w = await worker();
      if (!w || broken) return null;
      const grammars = await (loaded ??= loadGrammars());
      const langs: FenceLanguage[] = [];
      for (const name of grammars.attached()) {
        if (sentLangs.has(name)) continue;
        const resolved = grammars.resolved(name);
        if (resolved) langs.push(resolved);
      }
      let themes: FenceMarkupRequest['themes'] = [];
      if (!sentThemes.has(theme)) {
        try {
          themes = grammars.theme(theme);
        } catch {
          return null;
        }
      }
      const id = ++nextId;
      return new Promise<string | null>((resolve) => {
        waiting.set(id, resolve);
        if (waiting.size === 1) listen();
        try {
          w.postMessage({ id, code, lang, theme, langs, themes } satisfies FenceMarkupRequest);
        } catch {
          waiting.delete(id);
          listen();
          resolve(null);
          return;
        }
        for (const lang of langs) sentLangs.add(lang.name);
        sentThemes.add(theme);
      });
    },
  };
}
