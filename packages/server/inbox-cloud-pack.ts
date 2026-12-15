/**
 * What goes with an agent when the person moves it to another computer (Cloud agents, step 4): its conversation as a
 * clean session file, and its work as a git bundle. Nothing that signs in goes: a clean file keeps the conversation
 * and drops every line or field that names the account (Claude Code's `session-owner`, `api-request*`; Codex's
 * `creator_*` and its reasoning, which is encrypted for the account that wrote it). The folder is rewritten to the
 * other computer's.
 *
 * The bundle holds the branch and one more commit, `refs/handoff/wip`, made with a temporary index from every
 * uncommitted and untracked file (ignored ones stay), so the person's own worktree and index are never touched.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const WIP_REF = "refs/handoff/wip";

export interface CleanSession {
  text: string;
  /** Lines in `text`: a session brought back appends what the other computer wrote after them. */
  lines: number;
}

const CLAUDE_KEEP_TYPES = new Set(["user", "assistant", "summary", "custom-title"]);
const CLAUDE_KEEP_FIELDS = new Set([
  "type", "uuid", "parentUuid", "logicalParentUuid", "isSidechain", "isMeta", "isCompactSummary", "sessionId",
  "timestamp", "cwd", "gitBranch", "version", "message", "summary", "leafUuid", "customTitle",
]);

const jsonLines = (text: string): Record<string, unknown>[] =>
  text.split("\n").flatMap((line) => {
    if (!line.trim()) return [];
    try {
      const value = JSON.parse(line);
      return value && typeof value === "object" && !Array.isArray(value) ? [value as Record<string, unknown>] : [];
    } catch {
      return [];
    }
  });

const pick = (entry: Record<string, unknown>, keep: Set<string>) =>
  Object.fromEntries(Object.entries(entry).filter(([key]) => keep.has(key)));

const moved = (cwd: unknown, from: string, to: string) =>
  typeof cwd === "string" && (cwd === from || cwd.startsWith(`${from}/`)) ? to + cwd.slice(from.length) : cwd;

const done = (entries: unknown[]): CleanSession => ({
  text: entries.map((e) => JSON.stringify(e)).join("\n") + (entries.length ? "\n" : ""),
  lines: entries.length,
});

/**
 * A Claude Code transcript with only its conversation. A dropped line's children point at its parent instead, so the
 * chain Claude Code follows from the last message back stays whole. Thinking blocks go: their signatures belong to
 * the account that wrote them.
 */
export function cleanClaudeSession(text: string, from: string, to: string): CleanSession {
  const entries = jsonLines(text);
  const parentOf = new Map<string, unknown>();
  for (const e of entries) {
    if (!CLAUDE_KEEP_TYPES.has(String(e.type)) && typeof e.uuid === "string") parentOf.set(e.uuid, e.parentUuid ?? null);
  }
  const kept = (uuid: unknown): unknown => {
    for (let at = uuid, hops = 0; hops < entries.length + 1; hops++) {
      if (typeof at !== "string" || !parentOf.has(at)) return at;
      at = parentOf.get(at);
    }
    return null;
  };
  return done(
    entries
      .filter((e) => CLAUDE_KEEP_TYPES.has(String(e.type)))
      .map((e) => {
        const out = pick(e, CLAUDE_KEEP_FIELDS);
        if ("parentUuid" in out) out.parentUuid = kept(out.parentUuid);
        if ("cwd" in out) out.cwd = moved(out.cwd, from, to);
        const message = out.message as { content?: unknown } | undefined;
        if (message && Array.isArray(message.content)) {
          out.message = {
            ...message,
            content: message.content.filter((b) => !(b && typeof b === "object" && /thinking$/.test(String((b as { type?: unknown }).type)))),
          };
        }
        return out;
      }),
  );
}

const CODEX_META_FIELDS = new Set(["id", "session_id", "timestamp", "cwd", "cli_version", "source", "model_provider", "originator", "base_instructions"]);
const CODEX_TURN_FIELDS = new Set(["turn_id", "root_turn_id", "cwd", "model", "effort", "summary", "approval_policy", "sandbox_policy"]);
const CODEX_ITEMS = new Set(["message", "function_call", "function_call_output", "custom_tool_call", "custom_tool_call_output"]);
const CODEX_ITEM_DROP = new Set(["internal_chat_message_metadata_passthrough"]);

/** A Codex rollout with its session_meta (less who made it), each turn_context, and the conversation's items. */
export function cleanCodexSession(text: string, from: string, to: string): CleanSession {
  const out: unknown[] = [];
  for (const e of jsonLines(text)) {
    const payload = e.payload as Record<string, unknown> | undefined;
    if (!payload || typeof payload !== "object") continue;
    if (e.type === "session_meta" || e.type === "turn_context") {
      const p = pick(payload, e.type === "session_meta" ? CODEX_META_FIELDS : CODEX_TURN_FIELDS);
      if ("cwd" in p) p.cwd = moved(p.cwd, from, to);
      out.push({ timestamp: e.timestamp, type: e.type, payload: p });
    } else if (e.type === "response_item" && CODEX_ITEMS.has(String(payload.type))) {
      out.push({ timestamp: e.timestamp, type: e.type, payload: Object.fromEntries(Object.entries(payload).filter(([k]) => !CODEX_ITEM_DROP.has(k))) });
    }
  }
  return done(out);
}

/** The lines the other computer added after the `sent` it was given, cleaned again with its folder back to ours. */
export function sessionTail(kind: "claude-code" | "codex", text: string, sent: number, from: string, to: string): string {
  const tail = text.split("\n").filter((l) => l.trim()).slice(sent).join("\n");
  return (kind === "codex" ? cleanCodexSession : cleanClaudeSession)(tail, from, to).text;
}

async function git(folder: string, args: string[], env: Record<string, string> = {}): Promise<string> {
  // No hook or fsmonitor of the person's runs from what we do in their repository.
  const run = Bun.spawn(["git", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-C", folder, ...args], {
    env: { ...process.env, ...env, GIT_TERMINAL_PROMPT: "0" },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [out, err, code] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited]);
  if (code !== 0) throw new Error(`git ${args[0]}: ${err.trim() || `exit ${code}`}`);
  return out.trim();
}

export interface PackedWork {
  branch: string;
  /** Files changed or new since the branch's last commit. */
  uncommitted: number;
  head: string;
  /** The tree of everything that went, committed or not: coming back, this copy is safe to update while it still matches. */
  tree: string;
}

/** The tree of the worktree as it is (ignored files left out), made with a temporary index; the real one is untouched. */
async function snapshot(folder: string, head: string): Promise<{ tree: string; uncommitted: number }> {
  const scratch = mkdtempSync(join(tmpdir(), "pn-pack-"));
  try {
    const index = { GIT_INDEX_FILE: join(scratch, "index") };
    await git(folder, ["read-tree", head], index);
    await git(folder, ["add", "-A"], index);
    const tree = await git(folder, ["write-tree"], index);
    const uncommitted = (await git(folder, ["diff", "--name-only", "--cached", head], index)).split("\n").filter(Boolean).length;
    return { tree, uncommitted };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

export const PLANNOTATOR = {
  GIT_AUTHOR_NAME: "Plannotator", GIT_AUTHOR_EMAIL: "inbox@plannotator.invalid",
  GIT_COMMITTER_NAME: "Plannotator", GIT_COMMITTER_EMAIL: "inbox@plannotator.invalid",
};

/** What would go now, without writing anything: the branch and how many files are not committed. */
export async function peekWork(folder: string): Promise<{ branch: string; uncommitted: number }> {
  const branch = await git(folder, ["symbolic-ref", "--short", "HEAD"]);
  const uncommitted = (await git(folder, ["status", "--porcelain", "-uall"])).split("\n").filter(Boolean).length;
  return { branch, uncommitted };
}

/** Writes `bundle` from the repository at `folder`: its branch, and every change not committed yet as `WIP_REF`. */
export async function packWork(folder: string, bundle: string): Promise<PackedWork> {
  const branch = await git(folder, ["symbolic-ref", "--short", "HEAD"]).catch(() => {
    throw new Error("The work is not on a branch.");
  });
  const head = await git(folder, ["rev-parse", "HEAD"]);
  const { tree, uncommitted } = await snapshot(folder, head);
  const wip = await git(folder, ["commit-tree", tree, "-p", head, "-m", "Uncommitted work"], PLANNOTATOR);
  await git(folder, ["update-ref", WIP_REF, wip]);
  try {
    await git(folder, ["bundle", "create", bundle, branch, WIP_REF]);
  } finally {
    await git(folder, ["update-ref", "-d", WIP_REF]);
  }
  return { branch, uncommitted, head, tree };
}

export interface TakenWork {
  /** New commits on the branch. */
  commits: number;
  uncommitted: number;
  /**
   * Where the work landed: on the branch itself, or beside it on `aside` when this computer's copy changed since it
   * went (a commit, an edit) and taking it would overwrite that.
   */
  aside: string | null;
}

/**
 * Takes a bundle from the other side back into `folder`. While this copy is still exactly what went (`sent`), the
 * branch moves to the new commits and the files not committed there come back not committed here; otherwise all of
 * it lands on a new branch beside this one, and nothing here changes.
 */
export async function takeWork(folder: string, bundle: string, sent: PackedWork): Promise<TakenWork> {
  const { branch, head } = sent;
  const theirs = `refs/handoff/back/${branch}`;
  await git(folder, ["fetch", "--no-tags", bundle, `+refs/heads/${branch}:${theirs}`, `+${WIP_REF}:${WIP_REF}`]);
  try {
    const tip = await git(folder, ["rev-parse", theirs]);
    const wip = await git(folder, ["rev-parse", `${WIP_REF}^{tree}`]);
    const commits = Number(await git(folder, ["rev-list", "--count", `${head}..${tip}`])) || 0;
    const uncommitted = (await git(folder, ["diff", "--name-only", tip, WIP_REF])).split("\n").filter(Boolean).length;
    const onBranch = await git(folder, ["symbolic-ref", "--short", "HEAD"]).catch(() => "");
    const ours = await git(folder, ["rev-parse", "HEAD"]);
    if (onBranch === branch && ours === head && (await snapshot(folder, head)).tree === sent.tree) {
      await git(folder, ["read-tree", sent.tree]);
      await git(folder, ["read-tree", "-m", "-u", sent.tree, wip]);
      await git(folder, ["update-ref", `refs/heads/${branch}`, tip, head]);
      await git(folder, ["reset", "--quiet"]);
      return { commits, uncommitted, aside: null };
    }
    const aside = await freeBranch(folder, `${branch}-back`);
    await git(folder, ["branch", aside, uncommitted > 0 ? await git(folder, ["rev-parse", WIP_REF]) : tip]);
    return { commits, uncommitted, aside };
  } finally {
    await git(folder, ["update-ref", "-d", theirs]).catch(() => {});
    await git(folder, ["update-ref", "-d", WIP_REF]).catch(() => {});
  }
}

async function freeBranch(folder: string, name: string): Promise<string> {
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? name : `${name}-${n}`;
    const taken = await git(folder, ["rev-parse", "--verify", "--quiet", `refs/heads/${candidate}`]).then(() => true, () => false);
    if (!taken) return candidate;
  }
}

/**
 * The other computer's side, as one shell script each way. `unpack`: clone the bundle into `dir`, put the uncommitted
 * files back as uncommitted, and the session file where its agent looks. `repack`: the same bundle back from `dir`.
 */
export function unpackScript(o: { bundle: string; dir: string; branch: string; session: string; sessionPath: string }): string {
  const q = shellQuote;
  return [
    "set -eu",
    `rm -rf ${q(o.dir)}`,
    `git clone -q -b ${q(o.branch)} ${q(o.bundle)} ${q(o.dir)}`,
    `cd ${q(o.dir)}`,
    `git remote remove origin`,
    `git fetch -q ${q(o.bundle)} ${q(WIP_REF)}`,
    `git checkout -q FETCH_HEAD -- .`,
    `git reset -q`,
    `mkdir -p "$(dirname ${q(o.sessionPath)})"`,
    `mv ${q(o.session)} ${q(o.sessionPath)}`,
    `rm -f ${q(o.bundle)}`,
  ].join("\n");
}

export function repackScript(o: { bundle: string; dir: string; branch: string }): string {
  const q = shellQuote;
  return [
    "set -eu",
    `cd ${q(o.dir)}`,
    `export GIT_INDEX_FILE="$(mktemp)"`,
    `rm -f "$GIT_INDEX_FILE"`,
    `git read-tree HEAD`,
    `git add -A`,
    `tree=$(git write-tree)`,
    `wip=$(GIT_AUTHOR_NAME=Plannotator GIT_AUTHOR_EMAIL=inbox@plannotator.invalid GIT_COMMITTER_NAME=Plannotator GIT_COMMITTER_EMAIL=inbox@plannotator.invalid git commit-tree "$tree" -p HEAD -m "Uncommitted work")`,
    `rm -f "$GIT_INDEX_FILE"`,
    `unset GIT_INDEX_FILE`,
    `git update-ref ${q(WIP_REF)} "$wip"`,
    `git bundle create -q ${q(o.bundle)} ${q(o.branch)} ${q(WIP_REF)}`,
    `git update-ref -d ${q(WIP_REF)}`,
  ].join("\n");
}

export const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
