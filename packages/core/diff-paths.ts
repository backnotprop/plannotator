export interface DiffPathPair {
  oldPath?: string;
  newPath?: string;
}

/** Single-char C escapes git emits (see git's quote.c) mapped to their byte. */
const C_ESCAPES: Record<string, number> = {
  '"': 0x22, "\\": 0x5c, a: 0x07, b: 0x08, f: 0x0c,
  n: 0x0a, r: 0x0d, t: 0x09, v: 0x0b,
};

/**
 * Undo git's C-style path quoting (core.quotePath): `"caf\303\251.txt"` →
 * `café.txt`. Octal escapes are RAW BYTES of the UTF-8 encoded path —
 * consecutive octal escapes are collected into a byte buffer and decoded as
 * one UTF-8 sequence. JSON.parse cannot do this: octal escapes are invalid
 * JSON, so non-ASCII names silently kept their literal `\303\251` form and
 * broke every downstream file access.
 *
 * Literal (non-escaped) characters are appended as-is, NOT pushed through the
 * byte decoder — our own quoteGitPath (JSON.stringify, used when synthesizing
 * workspace patch headers) leaves unicode unescaped inside quotes, and those
 * headers round-trip through this function too. Unquoted values pass through
 * untouched.
 */
export function unquoteGitPath(value: string): string {
  if (!value.startsWith('"') || !value.endsWith('"')) return value;
  const inner = value.slice(1, -1);
  // The bytes are part of a filename, so a leading U+FEFF is literal text.
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  let out = "";
  let pendingBytes: number[] = [];
  const flush = (): void => {
    if (pendingBytes.length > 0) {
      out += decoder.decode(new Uint8Array(pendingBytes));
      pendingBytes = [];
    }
  };
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] !== "\\") {
      // Appending code units in order preserves any literal unicode,
      // including surrogate pairs.
      flush();
      out += inner[i];
      continue;
    }
    const next = inner[i + 1];
    if (next >= "0" && next <= "7") {
      // Octal escape: up to 3 digits, one raw byte of the UTF-8 path.
      let oct = "";
      let j = i + 1;
      while (j < inner.length && oct.length < 3 && inner[j] >= "0" && inner[j] <= "7") {
        oct += inner[j];
        j++;
      }
      pendingBytes.push(parseInt(oct, 8) & 0xff);
      i = j - 1;
    } else if (next !== undefined && next in C_ESCAPES) {
      flush();
      out += String.fromCharCode(C_ESCAPES[next]);
      i++;
    } else if (next === "u" && /^[0-9a-fA-F]{4}$/.test(inner.slice(i + 2, i + 6))) {
      // \uXXXX: never emitted by git, but our own quoteGitPath is
      // JSON.stringify, which uses it for control chars lacking a short
      // JSON escape (e.g. a vertical tab, \u000b) — synthesized workspace headers round-trip
      // through here, so this must decode or the path keeps a literal
      // backslash and file access breaks.
      flush();
      out += String.fromCharCode(parseInt(inner.slice(i + 2, i + 6), 16));
      i += 5;
    } else {
      // Unknown escape — keep the backslash literally.
      flush();
      out += "\\";
    }
  }
  flush();
  return out;
}

export function quoteGitPath(value: string): string {
  if (!/[\s"\\]/.test(value)) return value;
  return JSON.stringify(value);
}

/**
 * Drop the CR of a CRLF patch line before reading a header token, then the tab
 * git appends after a path that contains a space. The CR is a line ending, not
 * part of a name: git quotes a name that really holds one, so an unquoted
 * trailing CR can only come from a patch whose lines end CRLF.
 */
function stripPathMetadata(token: string): string {
  const line = token.endsWith("\r") ? token.slice(0, -1) : token;
  const tabIndex = line.indexOf("\t");
  return tabIndex === -1 ? line : line.slice(0, tabIndex);
}

export function parsePatchPathToken(token: string, side: "a" | "b"): string | null {
  const pathToken = stripPathMetadata(token);
  if (pathToken === "/dev/null") return "/dev/null";
  const unquoted = unquoteGitPath(pathToken);
  const prefix = `${side}/`;
  return unquoted.startsWith(prefix) ? unquoted.slice(prefix.length) : null;
}

function scanHeaderToken(input: string): { token: string; rest: string } | null {
  const trimmed = input.trimStart();
  if (!trimmed) return null;

  if (trimmed.startsWith('"')) {
    let escaped = false;
    for (let i = 1; i < trimmed.length; i += 1) {
      const char = trimmed[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (char === "\\") {
        escaped = true;
        continue;
      }
      if (char === '"') {
        return { token: trimmed.slice(0, i + 1), rest: trimmed.slice(i + 1) };
      }
    }
    return null;
  }

  const space = trimmed.indexOf(" ");
  if (space === -1) return { token: trimmed, rest: "" };
  return { token: trimmed.slice(0, space), rest: trimmed.slice(space + 1) };
}

const COMBINED_HEADERS = ["diff --cc ", "diff --combined "];

export function parseDiffGitHeader(header: string): DiffPathPair {
  // Combined diffs name just the result, without an a/ or b/ prefix.
  const combined = COMBINED_HEADERS.find((prefix) => header.startsWith(prefix));
  if (combined) {
    const path = parseDiffMetadataPathToken(header.slice(combined.length));
    return path ? { oldPath: path, newPath: path } : {};
  }

  const prefix = "diff --git ";
  if (!header.startsWith(prefix)) return {};

  // A CRLF patch's header carries its line ending; every branch below reads
  // the header without it, so no path includes that CR.
  const rest = (header.endsWith("\r") ? header.slice(0, -1) : header).slice(prefix.length);
  // Git C-quotes a path as a whole or not at all, and an unquoted path never
  // holds a `"`. So after a quoted first path, an unquoted second one runs to
  // the end of the line, spaces included.
  if (rest.trimStart().startsWith('"')) {
    const first = scanHeaderToken(rest);
    const tail = first ? first.rest.trimStart() : "";
    const second = tail.startsWith('"') ? scanHeaderToken(tail) : tail ? { token: tail, rest: "" } : null;
    if (first && second) return headerPathPair(first.token, second.token);
  }

  // Like git apply: when both sides name the same path, split the header at its
  // middle, so a path containing " b/" is not cut at that inner " b/".
  const half = (rest.length - 1) / 2;
  if (Number.isInteger(half) && rest.startsWith("a/") && rest.slice(half, half + 3) === " b/" && rest.slice(2, half) === rest.slice(half + 3)) {
    return { oldPath: rest.slice(2, half), newPath: rest.slice(2, half) };
  }

  // An unquoted first path ends where the quoted second one starts: at the
  // line's first `"`, which closes the line. Only when that quoted span is a
  // real `b/` path: a non-Git patch producer can leave a `"` in an unquoted
  // name, and then the plain split below reads it as before.
  const quote = rest.indexOf('"');
  if (quote > 0 && rest[quote - 1] === " ") {
    const second = scanHeaderToken(rest.slice(quote));
    if (second && second.rest.trim() === "") {
      const pair = headerPathPair(rest.slice(0, quote - 1), second.token);
      if (pair.newPath !== undefined) return pair;
    }
  }

  const match = rest.match(/^a\/(.+) b\/(.+)$/);
  if (!match) return {};
  return { oldPath: match[1], newPath: match[2] };
}

/** The two sides of a `diff --git` header read token by token; a side without its `a/` or `b/` prefix is left out. */
function headerPathPair(oldToken: string, newToken: string): DiffPathPair {
  const oldPath = parsePatchPathToken(oldToken, "a");
  const newPath = parsePatchPathToken(newToken, "b");
  return {
    oldPath: oldPath && oldPath !== "/dev/null" ? oldPath : undefined,
    newPath: newPath && newPath !== "/dev/null" ? newPath : undefined,
  };
}

export function formatPatchPathToken(side: "a" | "b", filePath: string): string {
  if (filePath === "/dev/null") return filePath;
  return quoteGitPath(`${side}/${filePath}`);
}

export function parseDiffMetadataPathToken(token: string): string {
  // Trailers of a CRLF patch line end in CR; the path itself never does
  // unquoted (git escapes a name that really holds one).
  const line = token.endsWith("\r") ? token.slice(0, -1) : token;
  if (line === "/dev/null") return line;
  return unquoteGitPath(line);
}

export function formatDiffMetadataPathToken(filePath: string): string {
  if (filePath === "/dev/null") return filePath;
  return quoteGitPath(filePath);
}

export function isGitBinaryPatchHeader(line: string): boolean {
  return line === "GIT binary patch" || line === "GIT binary patch\r";
}

export function parseDiffFilePathLines(lines: string[]): DiffPathPair {
  let oldPath: string | undefined;
  let newPath: string | undefined;

  for (const line of lines) {
    if (line.startsWith("@@") || isGitBinaryPatchHeader(line)) break;
    if (line.startsWith("--- ")) {
      const parsed = parsePatchPathToken(line.slice(4), "a");
      if (parsed && parsed !== "/dev/null") oldPath = parsed;
    } else if (line.startsWith("+++ ")) {
      const parsed = parsePatchPathToken(line.slice(4), "b");
      if (parsed && parsed !== "/dev/null") newPath = parsed;
    }
  }

  return { oldPath, newPath };
}

/**
 * Extended-header line the review core injects into the display-only stub it
 * emits for a file whose bytes exceed the review size cap. Without it the stub
 * is indistinguishable from a genuine binary file, and the UI could only show
 * a header-only card with no counts and no explanation — which reads as broken.
 *
 * Lives here (rather than in review-core) so the browser bundle can detect the
 * shape without pulling the whole node-facing review core in. Both server
 * runtimes get it from review-core, which is vendored to Pi alongside this file.
 *
 * The `#` prefix is what makes detection unambiguous: diff CONTENT lines are
 * always prefixed with `+`, `-`, or a space, so a bare match on this exact line
 * can only come from the extended header we wrote. Git ignores unknown
 * extended-header lines, and @pierre/diffs parses the stub identically with or
 * without it.
 */
export const OVERSIZED_REVIEW_STUB_MARKER = "#plannotator-oversized-file";

/**
 * Human-readable form of the cap for UI copy. The authoritative byte value is
 * `MAX_REVIEW_FILE_CONTENT_BYTES` in review-core, which is node-facing; a
 * review-core test asserts the two never drift.
 */
export const OVERSIZED_REVIEW_STUB_LIMIT_LABEL = "5 MB";

export const OVERSIZED_REVIEW_STUB_BYTES_PREFIX = "#plannotator-file-bytes";

export function oversizedReviewStubBytes(patch: string): { old?: number; new?: number } | null {
  const line = patch.split("\n").find((row) => row.startsWith(`${OVERSIZED_REVIEW_STUB_BYTES_PREFIX} `));
  if (!line) return null;
  const sizes: { old?: number; new?: number } = {};
  for (const match of line.matchAll(/\b(old|new)=(\d+)\b/g)) sizes[match[1] as "old" | "new"] = Number(match[2]);
  return sizes;
}

export function oversizedReviewStubBytesLine(sizes: { old?: number | null; new?: number | null }): string | null {
  const parts = (["old", "new"] as const).flatMap((side) => (typeof sizes[side] === "number" ? [`${side}=${sizes[side]}`] : []));
  return parts.length > 0 ? `${OVERSIZED_REVIEW_STUB_BYTES_PREFIX} ${parts.join(" ")}` : null;
}

/** True when `patch` is one of our oversized-file stubs (see the marker above). */
export function isOversizedReviewStubPatch(patch: string): boolean {
  return patch.split("\n").some((line) => line === OVERSIZED_REVIEW_STUB_MARKER);
}

/**
 * True when a single file's patch chunk carries a binary marker and no hunks,
 * so a diff renderer has literally nothing to draw for it.
 *
 * The GENERAL case, of which `isOversizedReviewStubPatch` above is the one
 * specific case we can name: git emits this shape for real binary files, and
 * the review core emits it for files it declined to read. Either way the card
 * renders as a bare header with no counts and no body, which reads as a broken
 * or empty diff rather than as content that was deliberately not shown.
 *
 * Callers that can say something more specific should ask the marker predicate
 * FIRST and fall back to this one, so a marker-carrying stub is explained once,
 * by the message that knows why.
 *
 * Scanning stops at the first hunk header: content lines always carry a `+`,
 * `-`, or space prefix, so a `Binary files ` line at column zero before any
 * `@@ ` can only be the extended header git (or the stub builder) wrote.
 */
export function isContentlessBinaryPatch(patch: string): boolean {
  let hasBinaryMarker = false;
  for (const line of patch.split("\n")) {
    if (line.startsWith("@@ ")) return false;
    if (line.startsWith("Binary files ") || isGitBinaryPatchHeader(line)) {
      hasBinaryMarker = true;
    }
  }
  return hasBinaryMarker;
}

/**
 * File extensions the code-review image preview (#1598) renders as Before /
 * After images: the formats every evergreen browser decodes. tiff and heic are
 * Safari-only, so they keep the plain binary notice.
 */
export const REVIEW_IMAGE_PREVIEW_EXTENSIONS: readonly string[] = [
  "png", "jpg", "jpeg", "gif", "webp", "svg", "avif", "bmp", "ico", "apng",
];

/** Per-side byte cap for an image preview. Separate from the 5 MB text cap. */
export const MAX_REVIEW_IMAGE_PREVIEW_BYTES = 10 * 1024 * 1024;
/** Human-readable form of the byte cap for UI copy. */
export const MAX_REVIEW_IMAGE_PREVIEW_LABEL = "10 MB";
/** Per-side decoded-size cap (width × height), so a small file cannot bomb the decoder. */
export const MAX_REVIEW_IMAGE_PREVIEW_PIXELS = 50_000_000;

/** Whether a path names a previewable image by its extension (case-insensitive). */
export function isReviewImagePath(path: string | undefined | null): boolean {
  if (!path) return false;
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  if (dot < 0) return false;
  return REVIEW_IMAGE_PREVIEW_EXTENSIONS.includes(name.slice(dot + 1).toLowerCase());
}

/**
 * True when a single file's patch chunk has no hunks to draw and either side's
 * path is a previewable image. "No hunks" rather than "has a binary marker":
 * the GitHub files-API and GitLab JSON fallbacks emit header-only chunks for
 * binaries with no marker at all, and those deserve a preview too.
 */
export function isImagePreviewCandidate(
  patch: string,
  path: string,
  oldPath?: string,
  lfsSupported = false,
): boolean {
  if (!isReviewImagePath(path) && !isReviewImagePath(oldPath)) return false;
  return !patch.split("\n").some((line) => line.startsWith("@@ ")) || (lfsSupported && parseLfsPointerDiff(patch) !== null);
}

export interface LfsPointer {
  oid: string;
  size: number;
}

export function parseLfsPointer(text: string): LfsPointer | null {
  const match = /^version https:\/\/git-lfs\.github\.com\/spec\/v1\noid sha256:([a-fA-F0-9]{64})\nsize (0|[1-9][0-9]*)\n?$/.exec(text);
  if (!match) return null;
  const size = Number(match[2]);
  return Number.isSafeInteger(size) ? { oid: match[1].toLowerCase(), size } : null;
}

/** Only a complete, single-hunk replacement proves both image identities. */
export function parseLfsPointerDiff(patch: string): { old?: LfsPointer; new?: LfsPointer } | null {
  const lines = patch.split("\n");
  const hunks = lines.flatMap((line, index) => line.startsWith("@@ ") ? [index] : []);
  if (hunks.length !== 1) return null;
  const header = /^@@ -(0,0|1,3) \+(0,0|1,3) @@(?: .*)?$/.exec(lines[hunks[0]]);
  if (!header || (header[1] === "0,0" && header[2] === "0,0")) return null;
  const old: string[] = [];
  const next: string[] = [];
  for (const [index, line] of lines.slice(hunks[0] + 1).entries()) {
    if (line === "" && index === lines.length - hunks[0] - 2) continue;
    if (line === "\\ No newline at end of file") continue;
    if (line[0] === " " || line[0] === "-") old.push(line.slice(1));
    if (line[0] === " " || line[0] === "+") next.push(line.slice(1));
    if (![" ", "-", "+"].includes(line[0])) return null;
  }
  const before = header[1] === "0,0" ? undefined : parseLfsPointer(old.join("\n"));
  const after = header[2] === "0,0" ? undefined : parseLfsPointer(next.join("\n"));
  if ((header[1] === "0,0" ? old.length !== 0 : !before) || (header[2] === "0,0" ? next.length !== 0 : !after)) return null;
  return { ...(before ? { old: before } : {}), ...(after ? { new: after } : {}) };
}

// ── Where a patch's files and headers really are ───────────────────────────
//
// A patch's lines are `\n` lines (a CRLF patch's lines just end in `\r`). A
// multiline `^` also matches after a lone `\r`, U+2028 or U+2029, which a
// changed line can hold, so `/^diff --git /m` and friends read the text after
// one of those as a file header. These answer the same questions on `\n`
// lines only, and give exactly what the multiline patterns gave for any
// patch without such a character, CRLF patches included.

/** The offsets of ordinary and combined Git headers at the start of a `\n` line. */
export function patchFileStarts(patch: string): number[] {
  const starts: number[] = [];
  for (let at = patch.indexOf("diff --"); at !== -1; at = patch.indexOf("diff --", at + 1)) {
    if (at !== 0 && patch[at - 1] !== "\n") continue;
    if (patch.startsWith("diff --git ", at) || COMBINED_HEADERS.some((prefix) => patch.startsWith(prefix, at))) {
      starts.push(at);
    }
  }
  return starts;
}

/**
 * The patch cut at its files: `prefix` is any text before the first file, and
 * each of `files` starts with its Git header and runs to the next file.
 * `prefix + files.join("")` is the patch again, byte for byte.
 */
export function splitPatchFiles(patch: string): { prefix: string; files: string[] } {
  const starts = patchFileStarts(patch);
  return {
    prefix: patch.slice(0, starts[0] ?? patch.length),
    files: starts.map((start, index) => patch.slice(start, starts[index + 1] ?? patch.length)),
  };
}

/** True when a `\n` line of `text` (the first line included) starts with `linePrefix`. */
export function hasPatchLine(text: string, linePrefix: string): boolean {
  return text.startsWith(linePrefix) || text.includes(`\n${linePrefix}`);
}

/**
 * One file's header lines: its `\n` lines before its first hunk (`@@`). A
 * changed line lives only inside a hunk, so a header read from these lines
 * (`index`, `similarity index`, …) is never one a changed line wrote.
 */
export function patchHeaderLines(filePatch: string): string[] {
  // Cut before splitting, so a large file's body is never split into lines.
  if (filePatch.startsWith("@@")) return [];
  const hunk = filePatch.indexOf("\n@@");
  return (hunk === -1 ? filePatch : filePatch.slice(0, hunk)).split("\n");
}

export function parseDiffMetadataPathLines(lines: string[]): DiffPathPair {
  let oldPath: string | undefined;
  let newPath: string | undefined;

  for (const line of lines) {
    if (line.startsWith("rename from ") || line.startsWith("copy from ")) {
      const parsed = parseDiffMetadataPathToken(line.slice(line.indexOf(" from ") + " from ".length));
      if (parsed !== "/dev/null") oldPath = parsed;
    } else if (line.startsWith("rename to ") || line.startsWith("copy to ")) {
      const parsed = parseDiffMetadataPathToken(line.slice(line.indexOf(" to ") + " to ".length));
      if (parsed !== "/dev/null") newPath = parsed;
    }
  }

  return { oldPath, newPath };
}
