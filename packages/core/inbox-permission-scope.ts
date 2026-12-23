/**
 * A command the person allowed, remembered by what it does and where (the owner, 2026-12-19: "I don't want to have
 * to approve the agent using AWS-CLI to upload scripts if I've already given approval for that specific bucket"),
 * for the repo it was allowed in only (their pick: "Only the repo where you allowed it").
 *
 * A scope is the program and its action, and the one place it acts on: `aws s3 cp` to `s3://bucket`, `curl` to a
 * host, `git push` to a remote. Any other command is remembered as its exact text. It is kept as one line of the
 * person's rules, the only place it shows and the only switch: taking the line out of Settings forgets it.
 *
 * Conservative on purpose: anything it cannot read for sure (quotes it cannot close, a backslash, `$(…)`, a
 * backtick, a redirection, flags that change where a command acts) has no scope, so it is neither remembered nor
 * answered, and the person is asked as today. Claude Code's own rules match command text only, and its docs say a
 * different invocation slips past them; this reads the target.
 */

export interface PermissionScope {
  /** The program and action (`aws s3 cp`), or a whole command when `target` is null. */
  command: string;
  /** Where it acts (`s3://bucket`, `https://host`, a git remote); null: `command` is matched as exact text. */
  target: string | null;
}

/** A command longer than this is never remembered as exact text: the rule line must stay readable. */
export const PERMISSION_EXACT_MAX = 160;

/** Shell words, or null when the text holds anything this reader does not take for sure. */
function words(text: string): string[] | null {
  if (/[\\`<>]|\$\(/.test(text)) return null;
  const out: string[] = [];
  let word = "";
  let quote: "'" | '"' | null = null;
  let started = false;
  for (const ch of text) {
    if (quote) {
      if (ch === quote) quote = null;
      else if (quote === '"' && ch === "$") return null;
      else word += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      started = true;
    } else if (/\s/.test(ch)) {
      if (started) out.push(word);
      word = "";
      started = false;
    } else {
      if (ch === "$") return null;
      word += ch;
      started = true;
    }
  }
  if (quote) return null;
  if (started) out.push(word);
  return out;
}

/** The parts of a command line: split at `&&`, `||`, `;`, `|`, `&` and newlines outside quotes; null when unreadable. */
function parts(command: string): string[] | null {
  const out: string[] = [];
  let part = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      part += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      part += ch;
    } else if (ch === "\n" || ch === ";" || ch === "|" || ch === "&") {
      out.push(part);
      part = "";
      if ((ch === "|" || ch === "&") && command[i + 1] === ch) i++;
    } else part += ch;
  }
  if (quote) return null;
  out.push(part);
  return out.map((p) => p.trim()).filter((p) => p !== "");
}

const originOf = (url: string): string => {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
};

const one = (values: readonly string[]): string | null => (values.length > 0 && values.every((v) => v === values[0]) ? values[0]! : null);

/** One part's scope; `free` for a step with no effect (`cd`, `true`); null when it has none. */
function scopeOfPart(text: string): PermissionScope | "free" | null {
  const all = words(text);
  if (!all) return null;
  let at = 0;
  while (at < all.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(all[at]!)) at++;
  const w = all.slice(at);
  if (w.length === 0) return null;
  if (at > 0) return exact(text);
  const [program, action] = w;
  if ((program === "cd" && w.length <= 2) || program === "true") return "free";
  const flags = w.filter((x) => x.startsWith("-"));
  if (program === "aws" && action === "s3" && /^(cp|sync|mv|rm|ls)$/.test(w[2] ?? "")) {
    if (flags.some((f) => /^--(endpoint-url|profile|region)\b/.test(f))) return exact(text);
    const bucket = one(w.filter((x) => x.startsWith("s3://")).map((x) => x.slice(5).split("/")[0]!));
    return bucket ? { command: `aws s3 ${w[2]}`, target: `s3://${bucket}` } : exact(text);
  }
  if (program === "gsutil" && /^(cp|rsync|mv|rm|ls)$/.test(action ?? "")) {
    const bucket = one(w.filter((x) => x.startsWith("gs://")).map((x) => x.slice(5).split("/")[0]!));
    return bucket ? { command: `gsutil ${action}`, target: `gs://${bucket}` } : exact(text);
  }
  if (program === "curl" || program === "wget") {
    // Only a plain read: anything that sends, uploads or signs in is its exact text.
    if (flags.some((f) => /^-(X|d|F|T|u|H|K)|^--(data|form|upload|request|user|header|post|method|config)/.test(f))) return exact(text);
    const host = one(w.filter((x) => /^https?:\/\//.test(x)).map(originOf));
    return host ? { command: program, target: host } : exact(text);
  }
  if (program === "git" && action === "push") {
    if (flags.length > 0) return exact(text);
    const remote = w[2];
    return remote ? { command: "git push", target: remote } : exact(text);
  }
  return exact(text);
}

const exact = (text: string): PermissionScope | null => {
  const shown = text.replace(/\s+/g, " ").trim();
  return shown.length > 0 && shown.length <= PERMISSION_EXACT_MAX && !shown.includes("`") ? { command: shown, target: null } : null;
};

/** The scopes a command needs, one per part that does something; null when any part has none. */
export function permissionScopes(command: string): PermissionScope[] | null {
  const list = parts(command);
  if (!list || list.length === 0) return null;
  const out: PermissionScope[] = [];
  for (const part of list) {
    const scope = scopeOfPart(part);
    if (scope === null) return null;
    if (scope !== "free" && !out.some((s) => s.command === scope.command && s.target === scope.target)) out.push(scope);
  }
  return out.length > 0 ? out : null;
}

const listed = (items: readonly string[]) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);
const shown = (scope: PermissionScope) => (scope.target === null ? `\`${scope.command}\`` : `\`${scope.command}\` on \`${scope.target}\``);

export const PERMISSION_ALWAYS_PREFIX = "Always allow ";
export const isPermissionAlwaysLabel = (label: string): boolean => label.startsWith(PERMISSION_ALWAYS_PREFIX);

/** The card's choice that keeps these scopes in the person's rules for the repo; null when too long to read whole. */
export function permissionAlwaysLabel(repo: string, scopes: readonly PermissionScope[], max = 200): string | null {
  const label = `${PERMISSION_ALWAYS_PREFIX}${listed(scopes.map(shown))} in ${repo}`;
  return label.length <= max ? label : null;
}

/** The person's rule line for a scope in a repo. */
export function permissionScopeLine(repo: string, scope: PermissionScope): string {
  return `In ${repo}, agents may run ${shown(scope)} without asking.`;
}

const LINE = /^In (.+), agents may run `([^`]+)`(?: on `([^`]+)`)? without asking\.$/;

/** A rule line read back: its repo and scope, or null when it is not one. */
export function readPermissionScopeLine(line: string): { repo: string; scope: PermissionScope } | null {
  const m = LINE.exec(line.trim());
  return m ? { repo: m[1]!, scope: { command: m[2]!, target: m[3] ?? null } } : null;
}

/** Whether every part of the command falls inside a scope the person's rules allow in this repo. */
export function permissionCovered(command: string, repo: string, ruleLines: readonly string[]): boolean {
  const needed = permissionScopes(command);
  if (!needed) return false;
  const allowed = ruleLines.map(readPermissionScopeLine).filter((r) => r !== null && r.repo === repo).map((r) => r!.scope);
  return needed.every((n) => allowed.some((a) => a.command === n.command && a.target === n.target));
}
