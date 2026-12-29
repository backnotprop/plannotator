import { basename, posix as pathPosix, resolve as resolvePath } from "path";
import {
  HTML_ASSET_ERROR_CSP,
  HTML_ASSET_DOCUMENT_CSP,
  HTML_ASSET_ROUTE_PREFIX,
  prependNoNetworkMarker,
  buildHtmlAssetErrorDocument,
  encodeHtmlAssetPath,
  htmlAssetBaseHref,
  htmlAssetDocumentHeaders,
  htmlAssetHeaders,
  isFramedEmbeddedDocumentRequest,
  resolveHtmlAssetRoute,
  rewriteCssAssetReferences,
  rewriteHtmlAssetReferences,
  type HtmlOutsideAssetUrlMapper,
} from "@plannotator/shared/html-assets";
import {
  inlineHtmlLocalAssets,
  folderSessionAssetAllowed,
  htmlAssetContext,
  htmlAssetPathRefused,
  isWithinDirectory,
  MAX_HTML_ASSET_BYTES,
  htmlAssetFileState,
  OUTSIDE_ROOT_HTML_DOCUMENT_CSP,
  outsideRootAssetAllowsCors,
  refusesOutsideRootHtmlAsset,
} from "@plannotator/shared/html-assets-node";
import { askFolders } from "@plannotator/shared/inbox/folder-asks";

export { inlineHtmlLocalAssets };

/**
 * A failure inside the asset route. Framed and `.html` requests get a tiny
 * HTML document naming the file; everything else keeps the JSON shape the
 * route has always answered with.
 */
function assetError(
  status: number,
  message: string,
  asDocument: boolean,
  name?: string,
): Response {
  if (!asDocument) return Response.json({ error: message }, { status });
  return new Response(buildHtmlAssetErrorDocument(status, message, name), {
    status,
    headers: htmlAssetDocumentHeaders(HTML_ASSET_ERROR_CSP),
  });
}

/**
 * The catch-all's guard: a request the browser will render as a nested
 * document, AND whose path names a file, must never receive the editor app.
 * That is the bug this whole change is about — Plannotator rendering inside an
 * annotated page's embed — and the `<base href>` fix removes the usual way of
 * getting here, so anything still arriving is a genuinely missing file and
 * deserves to say so. The path condition is what keeps the app document itself
 * (`/`) out of it: see `pathNamesEmbeddedDocument` for why the shape of the
 * path, and not `Sec-Fetch-Site`, is the signal.
 */
export function framedDocumentNotFound(req: Request, url: URL): Response | null {
  if (!isFramedEmbeddedDocumentRequest(req.headers.get("sec-fetch-dest"), url.pathname)) {
    return null;
  }
  const name = url.pathname.split("/").filter(Boolean).pop();
  return new Response(buildHtmlAssetErrorDocument(404, "Not found", name), {
    status: 404,
    headers: htmlAssetDocumentHeaders(HTML_ASSET_ERROR_CSP),
  });
}

/**
 * Options a host opts into; annotate passes none and keeps its behaviour.
 * The Inbox serves the folder of an HTML file an agent attached from
 * anywhere (a home folder, say), so it refuses hidden paths and secret
 * names, and gives nested documents no network.
 */
export interface HtmlAssetRegistryOptions {
  /**
   * Refuse (404) an asset whose path, as requested or as its realpath under
   * the root, names something this host never serves: the Inbox refuses any
   * segment starting with `.` and the dotenv family.
   */
  refuseAssetPath?: (relativePath: string) => boolean;
  /** The CSP of an embedded `.html` document. Default HTML_ASSET_DOCUMENT_CSP. */
  documentCsp?: string;
  /**
   * Annotate folder sessions: the selected folder is the asset root for every
   * document inside it, so `../assets/x.css` resolves. Outside the page's own
   * directory such a root refuses hidden paths and the dotenv family
   * (`folderSessionAssetAllowed`).
   */
  folderPath?: string;
  /**
   * Annotate: whether an HTML file sits inside the session's roots. One that
   * does not (a tab on this machine opened it from anywhere, #2291) gets a
   * root that serves only render types, never hidden paths or data files
   * (`refusesOutsideRootHtmlAsset`), with CORS for fonts only. Absent: every
   * root is treated as inside.
   */
  isInsideRoots?: (htmlFilePath: string) => boolean;
  /**
   * Whether a request is a page on this machine (`isThisMachineRequest`).
   * Roots outside the session's roots are minted only for such a page, and
   * answer only such a page: anyone else gets 404.
   */
  isThisMachine?: (req: Request) => boolean;
  /**
   * The Inbox: a picture the page names OUTSIDE its root (`../shots/a.png`,
   * `/Users/me/a.png`, `file:///Users/me/a.png`) loads too, wherever it is on
   * this computer. Each such path that `allows` (judged on the absolute path
   * as named) gets an unguessable token of its own, for that one file, and
   * `serve` answers it (the host checks what it is and where it really
   * leads). Absent (annotate, the Pi server): nothing outside the root is
   * rewritten or served, as before.
   */
  pictures?: {
    allows: (absolutePath: string) => boolean;
    serve: (absolutePath: string, req: Request) => Promise<Response>;
  };
}

export function createHtmlAssetRegistry(options: HtmlAssetRegistryOptions = {}) {
  const folderPath = options.folderPath;
  const rootsByToken = new Map<string, string>();
  const tokensByScope = new Map<string, string>();
  /**
   * Folder-session tokens: one per (selected folder, document directory), so
   * the route knows which page's directory a request comes from.
   */
  const docDirByToken = new Map<string, string>();
  /** Tokens of roots outside the session's roots (`isInsideRoots`). */
  const outsideTokens = new Set<string>();
  const isOutside = (htmlFilePath: string) => options.isInsideRoots ? !options.isInsideRoots(htmlFilePath) : false;
  /** `pictures`: one token per picture file a page names outside its root, and back. */
  const picturesByToken = new Map<string, string>();
  /** Roots registered for a page that shows only its own folder's pictures (`ownOnly`). */
  const ownOnlyTokens = new Set<string>();
  const pictureTokens = new Map<string, string>();
  const mintToken = () => crypto.randomUUID().replace(/-/g, "").slice(0, 16);

  /** The asset-route URL of a picture outside the root (`/api/html-assets/<token>/<name>`), or null. */
  function outsideMapper(root: string): HtmlOutsideAssetUrlMapper | undefined {
    const pictures = options.pictures;
    if (!pictures) return undefined;
    return (path) => {
      const absolute = resolvePath(root, path);
      if (!pictures.allows(absolute)) return null;
      let token = pictureTokens.get(absolute);
      if (!token) {
        token = mintToken();
        pictureTokens.set(absolute, token);
        picturesByToken.set(token, absolute);
      }
      return `${HTML_ASSET_ROUTE_PREFIX}/${token}/${encodeURIComponent(basename(absolute))}`;
    };
  }

  /** A picture token's file, when the request names one; "mismatch" when the name after the token is not its own. */
  function pictureOf(pathname: string): string | "mismatch" | null {
    if (picturesByToken.size === 0 || !pathname.startsWith(`${HTML_ASSET_ROUTE_PREFIX}/`)) return null;
    const [token, ...rest] = pathname.slice(HTML_ASSET_ROUTE_PREFIX.length + 1).split("/");
    const absolute = picturesByToken.get(token ?? "");
    if (!absolute) return null;
    let name: string;
    try {
      name = decodeURIComponent(rest.join("/"));
    } catch {
      return "mismatch";
    }
    return name === basename(absolute) ? absolute : "mismatch";
  }

  /**
   * A document or stylesheet served from the root, with its pictures outside
   * the root pointed at their tokens (`pictures` only). The bytes as they are
   * when it names none, so everything else is served exactly as before.
   */
  async function withOutsidePictures(file: ReturnType<typeof Bun.file>, root: string, assetPath: string, document: boolean): Promise<string | null> {
    const outside = outsideMapper(root);
    if (!outside) return null;
    let changed = false;
    const mapper: HtmlOutsideAssetUrlMapper = (path) => {
      const url = outside(path);
      if (url) changed = true;
      return url;
    };
    const text = await file.text();
    const folder = pathPosix.dirname(assetPath);
    const basePath = folder === "." ? "" : folder;
    // Inside the root nothing is rewritten (the local mapper says no): those resolve natively, as before.
    const rewritten = document
      ? rewriteHtmlAssetReferences(text, () => null, { assetBasePath: basePath, outsideAssetUrlFor: mapper })
      : rewriteCssAssetReferences(text, () => null, basePath, mapper);
    return changed ? rewritten : null;
  }

  function register(baseDir: string, docDir: string | null = null, outside = false, ownOnly = false): string {
    const root = resolvePath(baseDir);
    const scope = `${ownOnly ? "own\0" : ""}${outside ? "outside\0" : ""}${docDir ? `${root}\0${docDir}` : root}`;
    const existing = tokensByScope.get(scope);
    if (existing) return existing;
    const token = mintToken();
    if (ownOnly) ownOnlyTokens.add(token);
    tokensByScope.set(scope, token);
    rootsByToken.set(token, root);
    if (docDir) docDirByToken.set(token, docDir);
    if (outside) outsideTokens.add(token);
    return token;
  }

  /** `ownOnly`: the page shows no picture from outside its folder (`pictures` is not asked), served or framed. */
  function rewriteHtml(html: string, htmlFilePath: string, ownOnly = false): string {
    if (/^https?:\/\//i.test(htmlFilePath)) return html;
    // Outside the session's roots the viewer's srcdoc frame gets no network
    // either (HTML_NO_NETWORK_MARKER), as the asset route's document does.
    const outside = isOutside(htmlFilePath);
    try {
      const { root, basePath, docDir } = htmlAssetContext(htmlFilePath, folderPath);
      const token = register(root, docDir, outside, ownOnly);
      return rewriteHtmlAssetReferences(
        html,
        (assetPath) => `${HTML_ASSET_ROUTE_PREFIX}/${token}/${encodeHtmlAssetPath(assetPath)}`,
        // The base is root-relative on purpose: a srcdoc document resolves its
        // own <base href> against the PARENT's URL, which is this server, so
        // `/api/html-assets/<token>/` lands on the right origin without the
        // rewrite needing to know the port.
        {
          baseHref: htmlAssetBaseHref(token) + (basePath ? `${encodeHtmlAssetPath(basePath)}/` : ""),
          assetBasePath: basePath,
          outsideAssetUrlFor: ownOnly ? undefined : outsideMapper(root),
          noNetwork: outside,
        },
      );
    } catch {
      return outside ? prependNoNetworkMarker(html) : html;
    }
  }

  /**
   * The asset-route URL of an HTML file itself (`/api/html-assets/<token>/<name>`),
   * so a top-level tab of it resolves its relative assets, anchors and frames
   * from its own folder, with the document CSP. Null for a URL.
   */
  function documentUrl(htmlFilePath: string, ownOnly = false): string | null {
    if (/^https?:\/\//i.test(htmlFilePath)) return null;
    const { root, basePath, docDir } = htmlAssetContext(htmlFilePath, folderPath);
    const token = register(root, docDir, isOutside(htmlFilePath), ownOnly);
    const name = htmlFilePath.split(/[\\/]/).pop() ?? "";
    return `${htmlAssetBaseHref(token)}${encodeHtmlAssetPath(basePath ? `${basePath}/${name}` : name)}`;
  }

  function inlineHtml(html: string, htmlFilePath: string): string {
    return inlineHtmlLocalAssets(html, htmlFilePath, folderPath, isOutside(htmlFilePath) ? refusesOutsideRootHtmlAsset : undefined);
  }

  async function handle(req: Request, url: URL): Promise<Response | null> {
    const picture = pictureOf(url.pathname);
    if (picture === "mismatch") return assetError(404, "Not found", false);
    if (picture) {
      const waits = await askFolders([picture]);
      return waits ? assetError(504, `${waits} isn't responding.`, false) : options.pictures!.serve(picture, req);
    }

    const decision = resolveHtmlAssetRoute(
      { pathname: url.pathname, secFetchDest: req.headers.get("sec-fetch-dest") },
      (token) => rootsByToken.get(token),
    );
    if (decision.kind === "not-asset-route") return null;
    if (decision.kind === "error") {
      return assetError(decision.status, decision.message, decision.asDocument, decision.name);
    }

    const { token, root, assetPath, contentType, document, asDocument, maxBytes } = decision;
    const resolved = resolvePath(root, assetPath);
    const waits = await askFolders([resolved]);
    if (waits) return assetError(504, `${waits} isn't responding.`, asDocument, assetPath);
    if (!isWithinDirectory(resolved, root)) {
      return assetError(403, "Access denied", asDocument, assetPath);
    }
    // The host's own rule (the Inbox), judged as requested and by where the
    // path really leads under the root; and a folder session's rule (the
    // page's own directory as before, the rest of the folder minus hidden
    // paths).
    const docDir = docDirByToken.get(token);
    const outside = outsideTokens.has(token);
    if (
      (outside && !(options.isThisMachine?.(req) ?? false)) ||
      (options.refuseAssetPath && htmlAssetPathRefused(root, assetPath, options.refuseAssetPath)) ||
      (docDir && !folderSessionAssetAllowed(root, docDir, assetPath)) ||
      (outside && htmlAssetPathRefused(root, assetPath, refusesOutsideRootHtmlAsset))
    ) {
      return assetError(404, "Not found", asDocument, assetPath);
    }

    try {
      const cap = Math.min(maxBytes, MAX_HTML_ASSET_BYTES);
      // A regular file by its real path: a FIFO or device would block the read.
      const state = htmlAssetFileState(resolved, cap);
      if (state === "missing" || state === "not-file") {
        return assetError(404, "Not found", asDocument, assetPath);
      }
      if (state === "too-large") {
        return assetError(413, "Asset too large", asDocument, assetPath);
      }
      const file = Bun.file(resolved);
      // A root outside the session's roots: only fonts are readable by script.
      const cors: Record<string, string> = !outside || outsideRootAssetAllowsCors(assetPath) ? { "Access-Control-Allow-Origin": "*" } : {};
      const pictured = !ownOnlyTokens.has(token) && (document || contentType.startsWith("text/css")) ? await withOutsidePictures(file, root, assetPath, document) : null;
      if (document) {
        return new Response(pictured ?? file, {
          headers: {
            // Outside the session's roots a page gets no network (connect-src 'none').
            ...htmlAssetDocumentHeaders(outside ? OUTSIDE_ROOT_HTML_DOCUMENT_CSP : (options.documentCsp ?? HTML_ASSET_DOCUMENT_CSP)),
            // Kept for parity with the other assets: a nested document load is
            // not a CORS request, but a `fetch('./page.html')` from the
            // opaque-origin frame is.
            ...cors,
          },
        });
      }
      return new Response(pictured ?? file, {
        headers: {
          // Sandboxed: an SVG or XML asset opened as a document never runs script on this origin.
          ...htmlAssetHeaders(contentType),
          ...cors,
        },
      });
    } catch {
      return assetError(500, "Failed to read asset", asDocument, assetPath);
    }
  }

  return { rewriteHtml, inlineHtml, documentUrl, handle };
}

