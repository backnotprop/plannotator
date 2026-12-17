/**
 * Every dynamic import in the Inbox window's build fetches its chunk, and the chunks that chunk imports, before it
 * imports. WebKit (Safari, every iPhone browser) keeps a module failed for the life of the page once a file it
 * imports did not arrive: asking for it again fails with no request, so a view opened while the line was down stayed
 * on "Couldn't load this view" after the line came back. A `fetch()` that fails leaves the module loader untouched,
 * so the import only runs once every file has arrived (and is in the browser's cache: the files are immutable), and
 * a dropped line fails before it, to be asked again later (lazyParts.tsx, askAgain.ts).
 *
 * The files fetched first are the target's own chunk and every chunk it imports statically, at any depth, less those
 * the importing chunk or the entry already loaded (none: nothing to fetch, the import runs at once). A 404 is an answer (the window is older than the Inbox's build):
 * the import runs and fails as before, and the window moves onto the new build (newBuild.ts). A network failure
 * throws the browser's own words for a chunk that did not load, which the window's chunk-failure checks read.
 */
import type { Plugin, Rollup } from 'vite';

const CALL = '__plannotatorFetchFirst';
const SITE = new RegExp(`${CALL}\\((["'])([^"']+)\\1,`, 'g');

/** The head script that defines the fetch every wrapped import calls. A file fetched (or in flight) is not fetched again. */
export const INBOX_FETCH_FIRST_SCRIPT = `<script>(function(){
var seen=new Map();
function one(u){
var p=seen.get(u);if(p)return p;
p=fetch(u).then(function(r){if(r.status===404){seen.delete(u);return}if(!r.ok)throw 0;return r.arrayBuffer().then(function(){})}).catch(function(){seen.delete(u);throw new TypeError("Failed to fetch dynamically imported module: "+u)});
seen.set(u,p);return p}
globalThis.${CALL}=function(files,base){return Promise.all(files.map(function(f){return one(new URL(f,base).href)}))};
})()</script>`;

function closure(bundle: Rollup.OutputBundle, start: string, into = new Set<string>()): Set<string> {
  if (into.has(start)) return into;
  into.add(start);
  const chunk = bundle[start];
  if (chunk?.type === 'chunk') for (const next of chunk.imports) closure(bundle, next, into);
  return into;
}

/**
 * A lazy chunk names its files in the call itself (its name's hash covers every one of them). The entry names none:
 * its hash stays the same when a lazy part changes (inbox-imports.ts), so its calls read their files from the page,
 * by number (`entry`).
 */
export function inboxFetchFirst(): Plugin {
  const fromEntry: string[] = [];
  return {
    name: 'plannotator-inbox-fetch-first',
    apply: 'build',
    renderStart() {
      fromEntry.length = 0;
    },
    renderDynamicImport({ chunk, targetChunk }) {
      // An import of something outside the build (a computed URL) is left as it is.
      if (!targetChunk) return null;
      const files = chunk.isEntry ? `globalThis.${CALL}.entry[${fromEntry.push(targetChunk.fileName) - 1}]` : JSON.stringify(targetChunk.fileName);
      return { left: `globalThis.${CALL}(${files},import.meta.url).then(()=>import(`, right: '))' };
    },
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const page = bundle['index.html'];
        if (page?.type !== 'asset' || typeof page.source !== 'string' || !page.source.includes('</head>')) {
          throw new Error('inbox-fetch-first: the build emitted no index.html with a </head>');
        }
        const chunks = Object.values(bundle).filter((output): output is Rollup.OutputChunk => output.type === 'chunk');
        const entry = chunks.filter((chunk) => chunk.isEntry);
        if (entry.length !== 1) throw new Error(`inbox-fetch-first: ${entry.length} entry chunks, expected one`);
        const dir = entry[0]!.fileName.slice(0, entry[0]!.fileName.lastIndexOf('/') + 1);
        const loadedByEntry = closure(bundle, entry[0]!.fileName);
        const first = (target: string, loaded: Set<string>) => {
          if (!bundle[target]) throw new Error(`inbox-fetch-first: an import of ${target}, which the build did not emit`);
          const files = [...closure(bundle, target)].filter((file) => !loaded.has(file));
          if (files.some((file) => !file.startsWith(dir))) throw new Error(`inbox-fetch-first: ${target} imports a chunk outside ${dir}`);
          return files.map((file) => './' + file.slice(dir.length));
        };
        const names = new Map(chunks.map((chunk) => [chunk.preliminaryFileName, chunk.fileName] as const));
        const lists = fromEntry.map((name) => first(names.get(name) ?? name, loadedByEntry));
        const script = INBOX_FETCH_FIRST_SCRIPT.replace('</script>', () => `;globalThis.${CALL}.entry=${JSON.stringify(lists)}</script>`);
        page.source = page.source.replace('</head>', () => `${script}\n  </head>`);
        for (const chunk of chunks) {
          if (chunk.isEntry || !chunk.code.includes(CALL)) continue;
          const loaded = closure(bundle, chunk.fileName, new Set(loadedByEntry));
          chunk.code = chunk.code.replace(SITE, (_site, _quote, target: string) => `${CALL}(${JSON.stringify(first(target, loaded))},`);
          if (new RegExp(`${CALL}\\(["']`).test(chunk.code)) throw new Error(`inbox-fetch-first: ${chunk.fileName} keeps an import it did not wrap`);
        }
      },
    },
  };
}
