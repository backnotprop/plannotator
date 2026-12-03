import type { SecondOpinionLink, SemDiffOperation } from '@plannotator/sem-jiff';
import { SKIM_KINDS } from '@plannotator/sem-jiff/summary';
import type { SemanticDiffChange } from '@plannotator/shared/semantic-diff-types';

const CHANGE_TYPE: Record<SemDiffOperation['type'], string> = {
  moved: 'moved',
  movedWithEdit: 'moved & edited',
  edited: 'modified',
  added: 'added',
  deleted: 'deleted',
  renamed: 'renamed',
  reordered: 'reordered',
  reformatted: 'reformatted',
  extractedFunction: 'extracted',
  inlinedFunction: 'inlined',
};

const MAX_NAME = 80;
const ID = '[A-Za-z_$][\\w$]*';
const GENERIC = '<[^()]*>';
const KEYWORDS = 'function|def|fn|func|fun|class|interface|type|enum|const|let|var|val|struct|trait|impl|object|protocol|extension|module|record|namespace|typealias';
const MODIFIERS = 'export|default|declare|abstract|async|public|private|protected|internal|fileprivate|open|static|final|sealed|data|inner|value|annotation|companion|inline|suspend|operator|infix|tailrec|external|override|readonly|virtual|partial|unsafe|extern|mutating|nonmutating|convenience|required|dynamic|lazy|indirect|nonisolated|synchronized|pub(?:\\([^)]*\\))?';
const ATTRIBUTE = '@[\\w.]+(?:\\([^)]*\\))?\\s+|\\[[^\\]]*\\]\\s*';
const LEAD = `^\\s*(?:${ATTRIBUTE}|(?:${MODIFIERS}|${KEYWORDS})\\s+)*`;
const NAMED = new RegExp(
  `${LEAD}(?:${KEYWORDS})(?:\\s*\\*\\s*|\\s+)(?:\\([^)]*\\)\\s*)?(?:${GENERIC}\\s*)?(?:${ID}(?:${GENERIC})?\\??\\.)*(?!(?:${KEYWORDS})\\b)(${ID})`,
);
const RUST_IMPL = new RegExp(`${LEAD}impl\\s*(?:${GENERIC})?\\s+(?:[\\w:]+(?:${GENERIC})?\\s+for\\s+)?([\\w:]*?)(${ID})\\s*(?:${GENERIC})?\\s*(?:where\\b|\\{|$)`);
const PARAMS = '\\((?:[^()]|\\([^()]*\\))*\\)';
const METHOD = new RegExp(`^(?:(?:public|private|protected|static|async|readonly|override|get|set)\\s+)*\\*?(${ID})\\s*(?:${GENERIC})?\\s*${PARAMS}\\s*(?::\\s*[^=;{}]+)?\\{\\s*$`);
/**
 * A Java or C# type's arguments, nested up to three deep: never across an `=`, so a local
 * `List<String> names = new ArrayList<>()` is not a method. Balanced, so `<a> <b>` is two, never one: a line of
 * many such tokens cannot make the pattern backtrack exponentially.
 */
const TYPE_ARG = '[^<>()=;]';
const TYPE_ARGS = `<(?:${TYPE_ARG}|<(?:${TYPE_ARG}|<${TYPE_ARG}*>)*>)*>`;
/** Longer lines are not read as Java or C# methods: a declaration is never this long, and the pattern stays cheap. */
const MAX_TYPED_LINE = 500;
const TYPED_METHOD = new RegExp(
  `^\\s*((?:${ATTRIBUTE}|(?:${MODIFIERS})\\s+|${TYPE_ARGS}\\s+)*)(?:([A-Za-z_][\\w.]*(?:${TYPE_ARGS})?(?:\\[\\])*\\??)\\s+)?(${ID})\\s*(?:${TYPE_ARGS})?\\s*\\(`,
);
const TYPED_FILE = /\.(?:java|cs)$/i;
const NOT_A_NAME = new Set(['if', 'for', 'foreach', 'while', 'switch', 'catch', 'return', 'function', 'else', 'elif', 'do', 'try', 'with', 'match', 'loop', 'when', 'guard', 'unless', 'until', 'using', 'lock', 'fixed', 'synchronized', 'new', 'throw', 'await', 'yield', 'case', 'goto', 'sizeof', 'typeof', 'nameof', 'default']);

function typedMethodName(line: string): string | null {
  if (line.length > MAX_TYPED_LINE) return null;
  const match = TYPED_METHOD.exec(line);
  if (!match) return null;
  const [, modifiers, type, name] = match;
  if (!modifiers && !type) return null;
  if (NOT_A_NAME.has(name!) || (type && NOT_A_NAME.has(type))) return null;
  return name!;
}

function declaredName(line: string, typed = false): string | null {
  const impl = RUST_IMPL.exec(line);
  if (impl) return impl[2]!;
  const named = NAMED.exec(line)?.[1];
  if (named) return named;
  const method = METHOD.exec(line.trim())?.[1];
  if (method && !NOT_A_NAME.has(method)) return method;
  return typed ? typedMethodName(line) : null;
}

export function shortName(line: string, filePath = ''): string {
  return declaredName(line, TYPED_FILE.test(filePath)) ?? line;
}

const OPEN_BRACE = /^\s*\{\s*$/;
const indentOf = (line: string) => /^\s*/.exec(line)![0].length;
/** An indented variable (`const`, `let`, `var`, `val`): a field or property in a class, a local anywhere else. */
const VARIABLE = /^\s+(?:const|let|var|val)\b/;
const LOOP = /^\s*for\b/;
/** Declarations whose body holds members (fields, properties), not statements: `impl` and `extension` have no kind word. */
const MEMBER_HOLDERS = new Set(['class', 'interface', 'struct', 'enum', 'namespace', 'module', '']);

/**
 * The name a line declares, if it declares something the list shows. A local (a variable declared in a function's
 * body, or in no declaration at all) declares nothing here: it is an edit of the function around it.
 */
function ownerName(lines: readonly string[], line: number, typed: boolean): string | null {
  const text = lines[line - 1] ?? '';
  if (LOOP.test(text)) return null;
  const name = declaredName(text, typed);
  if (!name || !VARIABLE.test(text)) return name;
  return inMemberHolder(lines, line) ? name : null;
}

/**
 * Whether a line sits directly in a class-like body (a class, struct, interface, enum, namespace, module, `impl`,
 * `extension`, `object`), judged by the nearest line above with less indent: its header, past an Allman `{` or the
 * end of a multi-line signature. A line in anything else (a method, a field's arrow function, an `init {` or
 * `static {` block) is in a body of statements.
 */
function inMemberHolder(lines: readonly string[], line: number): boolean {
  let indent = indentOf(lines[line - 1] ?? '');
  let strict = true;
  for (let at = line - 2; at >= 0; at--) {
    const value = lines[at]!;
    if (value.trim() === '') continue;
    const here = indentOf(value);
    if (strict ? here >= indent : here > indent) continue;
    if (OPEN_BRACE.test(value) || SIGNATURE_END.test(value)) {
      // The header is the line above with the indent of this `{` or `) {`.
      indent = here;
      strict = false;
      continue;
    }
    return MEMBER_HOLDERS.has(keywordKind(value));
  }
  return false;
}

/** A class field holding a function (`handle = () => {`, `private onClick = async (e) => {`): named by the field, in a class-like body. */
const FIELD_FUNCTION = new RegExp(`^\\s*(?:(?:public|private|protected|static|readonly|override|declare)\\s+)*#?(${ID})\\??\\s*(?::[^=]+)?=\\s*(?:async\\s+)?(?:function\\b|(?:<[^()]*>\\s*)?(?:\\([^)]*\\)|${ID})\\s*(?::[^=]+)?=>)`);

function fieldFunctionName(lines: readonly string[], line: number): string | null {
  const name = FIELD_FUNCTION.exec(lines[line - 1] ?? '')?.[1];
  return name && indentOf(lines[line - 1]!) > 0 && inMemberHolder(lines, line) ? name : null;
}

/**
 * The last line of a signature written over several lines (`): number {`, `):`, `) int {`, `) -> str:`):
 * its declaration starts at the line with the same indent above the parameters. Not a call's `);` or `).then(`.
 */
const SIGNATURE_END = /^\s*\)(?!\s*[.;,])\s*(?:(?::|->)\s*[^{=;]*?|[\w*[\](), <>.]*?)?\s*(?:\{|:|=>\s*\{?)?\s*$/;
/** The first line of such a signature when no keyword names it: a method (`  greet(`, `  async load<T>(`). */
const SIGNATURE_HEAD = new RegExp(`^\\s*(?:(?:public|private|protected|static|async|readonly|override|get|set)\\s+)*\\*?(${ID})\\s*(?:${GENERIC})?\\s*\\(\\s*$`);

function signatureHead(line: string): string | null {
  const name = SIGNATURE_HEAD.exec(line)?.[1];
  return name && !NOT_A_NAME.has(name) ? name : null;
}

/**
 * The declaration a line sits in, with that declaration's first line. A line that declares something itself
 * sits in nothing, unless `outer` asks for the declaration around it (a method's class).
 */
function enclosing(lines: readonly string[], line: number | undefined, typed: boolean, outer = false): { name: string; text: string; line: number } | null {
  if (line == null) return null;
  const own = lines[line - 1] ?? '';
  if (!outer && ownerName(lines, line, typed)) return null;
  let indent = own.trim() === '' ? Infinity : indentOf(own);
  let signature = false;
  for (let at = line - 2; at >= 0; at--) {
    const value = lines[at]!;
    if (value.trim() === '' || OPEN_BRACE.test(value)) continue;
    const here = indentOf(value);
    if (here > indent || (here === indent && !signature)) continue;
    indent = here;
    if (SIGNATURE_END.test(value)) {
      signature = true;
      continue;
    }
    const name = ownerName(lines, at + 1, typed) ?? (signature ? signatureHead(value) : fieldFunctionName(lines, at + 1));
    signature = false;
    if (name) return { name, text: value, line: at + 1 };
    if (here === 0) return null;
  }
  return null;
}

const CLOSER = /^\s*(?:[}\])]|end\b)/;

/** The lines of the declaration that starts on `start`: its signature and body, to its closing `}` or `end`, or to where the indent drops back. */
function declarationExtent(lines: readonly string[], start: number): LineRange {
  const indent = indentOf(lines[start - 1] ?? '');
  let end = start;
  for (let at = start; at < lines.length; at++) {
    const value = lines[at]!;
    if (value.trim() === '') continue;
    if (indentOf(value) > indent || SIGNATURE_END.test(value) || OPEN_BRACE.test(value)) {
      end = at + 1;
      continue;
    }
    if (CLOSER.test(value)) end = at + 1;
    break;
  }
  return { start, end };
}


const MEANINGLESS = /^[^\p{L}\p{N}_$]*$/u;

function lineText(lines: readonly string[], line: number | undefined): string {
  if (line == null) return '';
  const value = lines[line - 1]?.trim() ?? '';
  return value.length > MAX_NAME ? `${value.slice(0, MAX_NAME - 1)}…` : value;
}

type LineRange = { start: number; end: number };

/** The first line of an operation that holds anything: a block the engine reports often starts at the blank line above it. */
function firstLine(lines: readonly string[], ranges: readonly LineRange[]): { text: string; line: number | undefined } {
  for (const range of ranges) {
    for (let line = range.start; line <= range.end && line < range.start + 40; line++) {
      const text = lineText(lines, line);
      if (text !== '') return { text, line };
    }
  }
  return { text: '', line: ranges[0]?.start };
}

function declarationLine(lines: readonly string[], ranges: readonly LineRange[]): string {
  for (const range of ranges) {
    for (let line = range.start; line <= range.end && line < range.start + 40; line++) {
      const value = lineText(lines, line);
      if (/\b(function|def|fn|func|fun|class)\b/.test(value)) return value;
    }
  }
  return '';
}

/** The declaration an operation is about, as the engine names it (`symbol` on the operation, left out when it is unsure). */
export interface OperationSymbol {
  name: string;
  kind: string;
  oldName?: string;
  container?: string;
}

export function operationSymbol(op: SemDiffOperation): OperationSymbol | null {
  const symbol = op.symbol as Partial<Record<string, unknown>> | undefined;
  if (!symbol || typeof symbol !== 'object') return null;
  const { name, kind, oldName, container } = symbol;
  if (typeof name !== 'string' || name.trim() === '' || typeof kind !== 'string') return null;
  return {
    name,
    kind,
    ...(typeof oldName === 'string' && oldName !== '' && { oldName }),
    ...(typeof container === 'string' && container !== '' && { container }),
  };
}

/** The kind column shows the engine's word; "other" says nothing, so it is left empty. */
const kindWord = (kind: string) => (kind === 'other' ? '' : kind);

/**
 * `orphan`: a plain edit with no declaration to name it (an import, a module-level statement): counted, never listed.
 * `named`: the engine named it (`symbol`), so its kind, name and container are the engine's.
 * `extent`: for a row named by the declaration it sits in, that declaration's lines (in the old text when `old`).
 * `whole`: for a declaration added or deleted whole, its lines (in the old text when `old`).
 * `side`: for a plain edit, whether its operation only added lines or only deleted them.
 * `renameFrom`: for a move named from the code, the old name it may be a rename of, and which side's first line must come apart whole for that.
 * `movedInto`: for a move named by the declaration around it, that it came from another declaration.
 */
type Folded = SemanticDiffChange & {
  folded: boolean;
  orphan?: boolean;
  named?: boolean;
  extent?: LineRange & { old: boolean };
  whole?: LineRange & { old: boolean };
  side?: 'added' | 'deleted';
  renameFrom?: { name: string; needs: 'old' | 'new' | null };
  movedInto?: boolean;
};

/** Whether `part` only adds (or deletes) lines inside the declaration `row` adds (or deletes) whole: then it is part of that addition. */
function partOfWhole(row: Folded, part: Folded): boolean {
  const whole = row.whole;
  if (!whole || part.side !== row.changeType) return false;
  const [start, end] = whole.old ? [part.oldStartLine, part.oldEndLine] : [part.startLine, part.endLine];
  return start != null && end != null && start >= whole.start && end <= whole.end;
}

const PLAIN = new Set<string>(['added', 'deleted', 'edited']);
const PLAIN_ROW = new Set<string>(['added', 'deleted', 'modified']);
const MOVE_OPS = new Set<string>(['moved', 'movedWithEdit']);
const MOVE_ROWS = new Set<string>([CHANGE_TYPE.moved, CHANGE_TYPE.movedWithEdit]);

/** Kinds named by the keyword that declares them, in the engine's words; used only where the engine names nothing. */
const KEYWORD_KIND: Record<string, string> = {
  function: 'function', def: 'function', fn: 'function', func: 'function', fun: 'function',
  class: 'class', object: 'class', record: 'class',
  interface: 'interface', trait: 'interface', protocol: 'interface',
  enum: 'enum', struct: 'struct', type: 'type', typealias: 'type',
  namespace: 'namespace', module: 'module',
  const: 'variable', let: 'variable', var: 'variable', val: 'variable',
};
const KEYWORD_AT = new RegExp(`${LEAD}(${KEYWORDS})\\b`);
/** A function declared in these is a method: `impl` (Rust) and `extension` (Swift) have no kind word. */
const METHOD_HOLDERS = new Set(['class', 'interface', 'struct', 'enum', '']);
const GO_RECEIVER = /^\s*func\s*\(\s*(?:[A-Za-z_]\w*\s+)?\*?([A-Za-z_]\w*)/;
const CONSTRUCTORS = new Set(['constructor', '__init__']);

function keywordKind(line: string): string {
  if (RUST_IMPL.test(line)) return '';
  const keyword = KEYWORD_AT.exec(line)?.[1];
  return keyword ? KEYWORD_KIND[keyword] ?? '' : 'method';
}

type Declared = { name: string; kind: string; container?: string; start: number; end: number };

/**
 * The declarations an added or deleted block holds at its own top level (a new file's functions and classes,
 * two functions added side by side), for when the engine names none: one row each. Members of a class in the
 * block are not listed, as the engine lists an added class as one row.
 */
function blockDeclarations(lines: readonly string[], ranges: readonly LineRange[], typed: boolean): Declared[] {
  const rows: number[] = [];
  for (const range of ranges) for (let line = range.start; line <= range.end; line++) if ((lines[line - 1] ?? '').trim() !== '') rows.push(line);
  if (rows.length === 0) return [];
  const top = rows.reduce((least, line) => Math.min(least, indentOf(lines[line - 1]!)), Infinity);
  const found: Declared[] = [];
  for (const [index, line] of rows.entries()) {
    const text = lines[line - 1]!;
    if (indentOf(text) !== top) continue;
    const name = ownerName(lines, line, typed);
    if (!name) continue;
    const previous = found.at(-1);
    // The one before ends at the last line that holds anything above this one.
    if (previous) previous.end = Math.max(previous.start, rows[index - 1]!);
    found.push({ name, ...declarationAt(lines, line, typed, name), start: line, end: rows.at(-1)! });
  }
  return found;
}

/** The kind and container of the declaration on a line, read from its keyword and the declaration around it. */
function declarationAt(lines: readonly string[], line: number, typed: boolean, name: string): { kind: string; container?: string } {
  const text = lines[line - 1] ?? '';
  let kind = keywordKind(text);
  let container: string | undefined;
  const receiver = GO_RECEIVER.exec(text)?.[1];
  if (receiver) {
    kind = 'method';
    container = receiver;
  } else if (indentOf(text) > 0) {
    const outer = enclosing(lines, line, typed, true);
    if (outer) {
      container = outer.name;
      if (kind === 'function' && METHOD_HOLDERS.has(keywordKind(outer.text))) kind = 'method';
    }
  }
  if (kind === 'method' && CONSTRUCTORS.has(name)) kind = 'constructor';
  return { kind, ...(container && { container }) };
}

type Rename = { oldName: string; newName: string; oldStart: number; oldEnd: number; newStart: number; newEnd: number };
type TextRange = { start: { line: number; character: number }; end: { line: number; character: number } };

function sigilFor(path: string): RegExp | null {
  if (/\.(php|phtml)$/i.test(path)) return /\$$/;
  if (/\.(rb|rake|gemspec)$/i.test(path) || /(^|\/)(Rakefile|Gemfile)$/.test(path)) return /(?:@@?|(?<![:\w]):)$/;
  return null;
}

function rangeText(lines: string[], range: TextRange | undefined, sigil: RegExp | null): string {
  if (!range || range.start.line !== range.end.line) return '';
  const line = lines[range.start.line - 1] ?? '';
  const word = line.slice(range.start.character, range.end.character);
  const lead = sigil?.exec(line.slice(0, range.start.character))?.[0] ?? '';
  return word.startsWith(lead) ? word : lead + word;
}

function renamesOf(op: SemDiffOperation, oldLines: string[], newLines: string[], oldSigil: RegExp | null, newSigil: RegExp | null): Rename[] {
  if (op.type !== 'renamed') return [];
  return (op.spans ?? []).flatMap((span) => {
    if (span.relation !== 'replaced') return [];
    const oldName = rangeText(oldLines, span.old[0], oldSigil);
    const newName = rangeText(newLines, span.new[0], newSigil);
    if (!oldName || !newName || oldName === newName) return [];
    const oldRows = span.old.map((range) => range.start.line);
    const newRows = span.new.map((range) => range.start.line);
    return [{ oldName, newName, oldStart: Math.min(...oldRows), oldEnd: Math.max(...oldRows), newStart: Math.min(...newRows), newEnd: Math.max(...newRows) }];
  });
}

function mergeInto(target: Folded, change: Folded): void {
  if (target.changeType !== change.changeType) target.changeType = 'modified';
  if (!target.entityType) target.entityType = change.entityType;
  const low = (x: number | null, y: number | null) => (x == null ? y : y == null ? x : Math.min(x, y));
  const high = (x: number | null, y: number | null) => (x == null ? y : y == null ? x : Math.max(x, y));
  target.startLine = low(target.startLine, change.startLine);
  target.endLine = high(target.endLine, change.endLine);
  target.oldStartLine = low(target.oldStartLine, change.oldStartLine);
  target.oldEndLine = high(target.oldEndLine, change.oldEndLine);
  target.structuralChange = target.structuralChange || change.structuralChange;
}

/** One file's rows for the Semantic diff list, and how many unnamed (module-level) edits it left out. */
export interface SemDiffRows {
  changes: SemanticDiffChange[];
  orphans: number;
}

export function semDiffChanges(
  filePath: string,
  operations: SemDiffOperation[],
  oldText: string,
  newText: string,
  oldFilePath: string | null = null,
  links: readonly SecondOpinionLink[] = [],
): SemanticDiffChange[] {
  return semDiffRows(filePath, operations, oldText, newText, oldFilePath, links).changes;
}

/** Rows of one declaration share a key: its class, name and kind (`const User` and `type User` are two). */
const rowKey = (row: Pick<SemanticDiffChange, 'container' | 'entityName' | 'entityType'>) => `${row.container ?? ''}\0${row.entityName}\0${row.entityType}`;

/** The first line of the declaration named `name` that holds a row's lines, when the code shows it. */
function headerLine(lines: readonly string[], start: number | null, end: number | null, name: string, typed: boolean): number | undefined {
  if (start == null) return undefined;
  const last = Math.min(end ?? start, start + 40);
  for (let line = start; line <= last; line++) if (declaredName(lines[line - 1] ?? '', typed) === name) return line;
  const around = enclosing(lines, start, typed, true);
  return around?.name === name ? around.line : undefined;
}

export function semDiffRows(
  filePath: string,
  operations: SemDiffOperation[],
  oldText: string,
  newText: string,
  oldFilePath: string | null = null,
  links: readonly SecondOpinionLink[] = [],
): SemDiffRows {
  const typed = TYPED_FILE.test(filePath);
  const named = (line: string) => declaredName(line, typed) ?? line;
  const oldLines = oldText.split('\n');
  const newLines = newText.split('\n');
  const oldSigil = sigilFor(oldFilePath ?? filePath);
  const newSigil = sigilFor(filePath);
  // The names each side declares anywhere, locals included (a name the other side keeps as a local is not gone, so a move
  // to or from it is no rename): read once per side, one line at a time, and only when a move asks.
  const declaredNames: { old?: Set<string>; new?: Set<string> } = {};
  const declares = (which: 'old' | 'new', name: string) => {
    let names = declaredNames[which];
    if (!names) {
      names = new Set();
      for (const line of which === 'old' ? oldLines : newLines) {
        const found = declaredName(line, typed);
        if (found) names.add(found);
      }
      declaredNames[which] = names;
    }
    return names.has(name);
  };
  const rows: Folded[] = operations.flatMap((op, index): Folded[] => {
    const link = links.find((candidate) => candidate.operationIndex === index);
    const linked = link ? { origin: 'second-opinion' as const, band: link.band, model: link.model, candidateId: link.candidateId } : {};
    const symbol = operationSymbol(op);
    const plain = PLAIN.has(op.type);
    const structuralChange = !SKIM_KINDS.includes(op.type);
    const renames = renamesOf(op, oldLines, newLines, oldSigil, newSigil);
    if (renames.length > 0) {
      // The spans keep a name's sigil (`$amt`, `:count`); the engine's symbol adds the kind and container when it is about the same name.
      const same = renames.length === 1 && symbol?.oldName != null && renames[0]!.newName.endsWith(symbol.name) && renames[0]!.oldName.endsWith(symbol.oldName);
      return renames.map((rename) => ({
        entityId: null,
        changeType: CHANGE_TYPE.renamed,
        entityType: same ? kindWord(symbol!.kind) : '',
        entityName: rename.newName,
        oldEntityName: rename.oldName,
        ...(same && symbol!.container && { container: symbol!.container }),
        filePath,
        oldFilePath,
        startLine: rename.newStart,
        endLine: rename.newEnd,
        oldStartLine: rename.oldStart,
        oldEndLine: rename.oldEnd,
        structuralChange,
        ...linked,
        folded: false,
        ...(same && { named: true }),
      }));
    }
    const oldRange = op.lines.old[0];
    const newRange = op.lines.new[0];
    const oldEnd = op.lines.old.at(-1)?.end ?? null;
    const newEnd = op.lines.new.at(-1)?.end ?? null;
    const place = {
      filePath,
      oldFilePath,
      startLine: newRange?.start ?? null,
      endLine: newEnd,
      oldStartLine: oldRange?.start ?? null,
      oldEndLine: oldEnd,
      structuralChange,
    };
    // A plain operation with only new lines adds them, one with only old lines deletes them, whatever its type says.
    const side = !plain ? null : !oldRange && newRange ? 'added' : !newRange && oldRange ? 'deleted' : null;
    if (symbol) {
      return [{
        entityId: null,
        changeType: CHANGE_TYPE[op.type] ?? 'modified',
        entityType: kindWord(symbol.kind),
        entityName: symbol.name,
        oldEntityName: symbol.oldName && symbol.oldName !== symbol.name ? symbol.oldName : null,
        ...(symbol.container && { container: symbol.container }),
        ...place,
        ...linked,
        folded: false,
        named: true,
        ...(side && { side }),
        // An import is module-level: counted, not listed, as `sem` did.
        ...(symbol.kind === 'import' && !link && { orphan: true }),
      }];
    }
    // Where the engine names nothing, the row is named from the code.
    const added = side === 'added';
    if (side && !link) {
      const [lines, ranges] = added ? [newLines, op.lines.new] : [oldLines, op.lines.old];
      const declared = blockDeclarations(lines, ranges, typed);
      if (declared.length > 0) {
        return declared.map((declaration) => ({
          entityId: null,
          changeType: CHANGE_TYPE[side],
          entityType: declaration.kind,
          entityName: declaration.name,
          oldEntityName: null,
          ...(declaration.container && { container: declaration.container }),
          ...place,
          ...(added
            ? { startLine: declaration.start, endLine: declaration.end }
            : { oldStartLine: declaration.start, oldEndLine: declaration.end }),
          folded: false,
          whole: { old: !added, ...declarationExtent(lines, declaration.start) },
        }));
      }
    }
    const helper = op.type === 'extractedFunction'
      ? declarationLine(newLines, op.lines.new)
      : op.type === 'inlinedFunction'
        ? declarationLine(oldLines, op.lines.old)
        : '';
    const newFirst = firstLine(newLines, op.lines.new);
    const oldFirst = firstLine(oldLines, op.lines.old);
    const name = helper || newFirst.text || oldFirst.text;
    const oldName = oldFirst.text;
    const ownerLines = newRange ? newLines : oldLines;
    const around = helper || op.type === 'renamed' ? null : enclosing(ownerLines, newRange ? newFirst.line : oldFirst.line, typed);
    const owner = around?.name ?? null;
    const ownLine = newRange ? newFirst.line : oldFirst.line;
    // An edit of a declaration's own first line (its signature) is named and kinded like an edit in its body, so the two are one row.
    const moving = MOVE_OPS.has(op.type);
    const ownerDeclaration = around
      ? declarationAt(ownerLines, around.line, typed, around.name)
      : (plain || moving) && !helper && ownLine != null && declaredName(name, typed)
        ? declarationAt(ownerLines, ownLine, typed, declaredName(name, typed)!)
        : null;
    // A move that starts at a declaration's own first line on one side may be that declaration renamed (`old -> new`), but only
    // when the old name is declared nowhere in the new text and the new name nowhere in the old (not even as a local), and, where the other side starts
    // inside a declaration, that declaration's first line comes apart, deleted or added whole (checked when joining, below).
    // Statements moved from one function into another (neither side starts at a declaration) are never a rename.
    const oldAround = moving && oldRange ? enclosing(oldLines, oldFirst.line, typed) : null;
    const oldOwnName = moving && oldRange && oldFirst.line != null ? oldAround?.name ?? ownerName(oldLines, oldFirst.line, typed) : null;
    const newOwnName = owner ?? declaredName(name, typed);
    const renameFrom = oldOwnName && newOwnName && oldOwnName !== newOwnName && (!around || !oldAround)
      && !declares('new', oldOwnName) && !declares('old', newOwnName)
      ? { name: oldOwnName, needs: oldAround ? 'old' as const : around ? 'new' as const : null }
      : null;
    const orphan = plain && !owner && !helper && !declaredName(name, typed) && !link;
    return [{
      entityId: null,
      // A statement added to or removed from a declaration edits that declaration.
      changeType: owner && plain ? 'modified' : side ?? CHANGE_TYPE[op.type] ?? 'modified',
      entityType: ownerDeclaration?.kind ?? '',
      ...(ownerDeclaration?.container && { container: ownerDeclaration.container }),
      ...(side && { side }),
      entityName: owner ?? named(name),
      oldEntityName: !owner && op.type === 'renamed' && oldName && named(oldName) !== named(name) ? named(oldName) : null,
      ...place,
      ...linked,
      folded: owner !== null && !link,
      ...(renameFrom && { renameFrom }),
      ...(moving && owner && oldOwnName && oldOwnName !== owner && { movedInto: true }),
      ...(orphan && { orphan: true }),
      ...(around && { extent: { old: !newRange, ...declarationExtent(ownerLines, around.line) } }),
    }];
  });
  // A row named from the code by the declaration it sits in joins the engine's row for that declaration:
  // where the engine names one declaration by that name inside the lines of this one, its kind and container win.
  // One of the same name elsewhere (`render` in another class) is another declaration.
  const engineRows = new Map<string, Folded[]>();
  for (const row of rows) if (row.named && !row.orphan) engineRows.set(row.entityName, [...(engineRows.get(row.entityName) ?? []), row]);
  for (const row of rows) {
    if (row.named || !row.folded || !row.extent) continue;
    const extent = row.extent;
    const inside = (engineRows.get(row.entityName) ?? []).filter((candidate) => {
      const [start, end] = extent.old ? [candidate.oldStartLine, candidate.oldEndLine] : [candidate.startLine, candidate.endLine];
      return start != null && end != null && start <= extent.end && end >= extent.start;
    });
    const keys = new Set(inside.map(rowKey));
    const match = keys.size === 1 ? inside[0]! : null;
    if (!match) continue;
    row.entityType = match.entityType || row.entityType;
    if (match.container) row.container = match.container;
    else delete row.container;
  }
  // A declaration moved and renamed (or edited on its first line): the engine pairs its body as moved and reports that
  // first line apart, deleted on the old side or added on the new. The line is part of the move: one row.
  const joined = new Set<Folded>();
  for (const move of rows) {
    if (move.orphan || !MOVE_ROWS.has(move.changeType)) continue;
    const sides = new Set<'old' | 'new'>();
    for (const part of rows) {
      const whole = part.whole;
      if (!whole || part.named || joined.has(part) || part.changeType !== (whole.old ? 'deleted' : 'added')) continue;
      if (part.entityName !== (whole.old ? move.renameFrom?.name ?? move.oldEntityName ?? move.entityName : move.entityName)) continue;
      const [start, end] = whole.old ? [move.oldStartLine, move.oldEndLine] : [move.startLine, move.endLine];
      if (start == null || end == null || start > whole.end || end < whole.start) continue;
      const type = move.changeType;
      mergeInto(move, part);
      move.changeType = type;
      if (!move.container && part.container) move.container = part.container;
      joined.add(part);
      sides.add(whole.old ? 'old' : 'new');
    }
    // The rename stands only when the declaration it came from (or went into) came apart whole; else lines moved
    // into another declaration that was there before make that declaration modified (one added whole with them is
    // that declaration moved and edited), and a move to a declaration of its own keeps its name.
    const rename = move.renameFrom;
    if (rename && (rename.needs == null || sides.has(rename.needs))) move.oldEntityName = rename.name;
    else if (move.movedInto && !sides.has('new')) move.changeType = 'modified';
  }
  // Overloads (two `add` methods in one class) share a key: rows whose declarations start on different lines stay apart.
  type Place = { new?: number; old?: number };
  const places = new Map<Folded, Place>();
  const placeOf = (row: Folded): Place => {
    let place = places.get(row);
    if (!place) {
      place = {
        new: headerLine(newLines, row.startLine, row.endLine, row.entityName, typed),
        old: headerLine(oldLines, row.oldStartLine, row.oldEndLine, row.oldEntityName ?? row.entityName, typed),
      };
      places.set(row, place);
    }
    return place;
  };
  const samePlace = (kept: Folded, row: Folded) => {
    const [a, b] = [placeOf(kept), placeOf(row)];
    return !(a.new != null && b.new != null && a.new !== b.new) && !(a.old != null && b.old != null && a.old !== b.old);
  };
  const merge = (kept: Folded, row: Folded) => {
    const [a, b] = [placeOf(kept), placeOf(row)];
    places.set(kept, { new: a.new ?? b.new, old: a.old ?? b.old });
    mergeInto(kept, row);
  };
  const out: Folded[] = [];
  const byName = new Map<string, Folded[]>();
  let orphans = 0;
  for (const row of rows) {
    if (joined.has(row) || MEANINGLESS.test(row.entityName.trim())) continue;
    if (row.orphan) {
      orphans++;
      continue;
    }
    const key = rowKey(row);
    const kept = row.candidateId ? undefined : byName.get(key)?.find((candidate) => samePlace(candidate, row));
    if (kept && !kept.candidateId) {
      // Several edits in one declaration are one row. An engine-named move, rename or the like keeps its own row.
      const bothPlain = PLAIN_ROW.has(kept.changeType) && PLAIN_ROW.has(row.changeType);
      // A plain edit of a declaration that was moved and edited is part of that edit: the row stays "moved, edited".
      const movedEdited = [kept, row].find((one) => one.changeType === CHANGE_TYPE.movedWithEdit);
      const editOfMove = movedEdited != null && PLAIN_ROW.has((movedEdited === kept ? row : kept).changeType);
      const fold = kept.named || row.named ? bothPlain || kept.changeType === row.changeType : kept.folded || row.folded;
      if (editOfMove) {
        merge(kept, row);
        kept.changeType = CHANGE_TYPE.movedWithEdit;
        kept.oldEntityName = kept.oldEntityName ?? movedEdited.oldEntityName;
        kept.folded = true;
        delete kept.whole;
        delete kept.side;
        continue;
      }
      if (fold) {
        // Lines added inside a declaration that is itself added (the engine reported them one by one) leave it added.
        const whole = partOfWhole(kept, row) ? kept : partOfWhole(row, kept) ? row : null;
        const [wholeType, wholeLines] = [whole?.changeType, whole?.whole];
        merge(kept, row);
        kept.folded = true;
        if (wholeType) {
          kept.changeType = wholeType;
          kept.whole = wholeLines;
          delete kept.side;
        }
        continue;
      }
      if (kept.changeType !== row.changeType && [kept.changeType, row.changeType].every((type) => type === 'added' || type === 'deleted')) {
        merge(kept, row);
        kept.changeType = 'modified';
        continue;
      }
    }
    // A declaration deleted and added again under another kind (`function f` rewritten as `const f = () =>`) is one modified row, of its new kind.
    const complement = !kept && !row.candidateId && (row.changeType === 'added' || row.changeType === 'deleted')
      ? out.find((other) => !other.candidateId && other.changeType === (row.changeType === 'added' ? 'deleted' : 'added')
        && other.entityName === row.entityName && (other.container ?? '') === (row.container ?? '') && samePlace(other, row))
      : undefined;
    if (complement) {
      const kind = row.changeType === 'added' ? row.entityType : complement.entityType;
      merge(complement, row);
      complement.changeType = 'modified';
      complement.entityType = kind;
      continue;
    }
    if (!kept && !row.candidateId) byName.set(key, [...(byName.get(key) ?? []), row]);
    out.push(row);
  }
  return { changes: out.map(({ folded: _folded, orphan: _orphan, named: _named, extent: _extent, whole: _whole, side: _side, renameFrom: _renameFrom, movedInto: _movedInto, ...change }) => change), orphans };
}
