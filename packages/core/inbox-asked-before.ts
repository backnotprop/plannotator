/**
 * What a question the agent is about to send was already answered by (the owner, 2026-12-19: "I don't want to ever
 * have to fucking tell a thing to like merge something after I've already proved how it looks during development";
 * their pick, "Same pictures, plus code changes that don't touch the screen"). Pure: the server reads the thread, the
 * PR's changed files and the pictures, and asks these.
 */

const words = (text: string) =>
  text
    .toLowerCase()
    .replace(/[`*_~"'“”‘’()[\]{}.,:;!?…—–-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

type Asked = { prompt: string; choices: readonly string[]; pictures?: readonly string[] };

/** The same question: the same words (case, punctuation and spacing aside), the same choices and the same pictures, in any order. */
export function sameQuestion(a: Asked, b: Asked): boolean {
  if (words(a.prompt) !== words(b.prompt) || words(a.prompt) === "") return false;
  const same = (x: readonly string[], y: readonly string[]) => x.length === y.length && [...x].sort().every((c, i) => c === [...y].sort()[i]);
  return same(a.choices.map(words), b.choices.map(words)) && same(a.pictures ?? [], b.pictures ?? []);
}

const NO = /^(no|not|change|keep today|today|hold|later|don'?t|deny|skip|none|neither|leave it|wait)\b/i;
const YES = /^(yes|ship|build|approve|looks? (good|right)|merge|go|use (it|this|these)|keep (it|all|both)|add (it|both)|as (shown|filmed|drawn|built))\b/i;

/** A yes to how something looks: one choice, not a no, and a look picked by its picture, the recommended one, or a yes. */
export function lookApproved(answer: { selected: readonly string[]; skipped?: boolean } | null, recommended: ReadonlySet<string>, pictured: ReadonlySet<string> = new Set()): boolean {
  if (!answer || answer.skipped || answer.selected.length !== 1) return false;
  const picked = answer.selected[0]!.trim();
  if (NO.test(picked)) return false;
  return pictured.has(picked) || recommended.has(picked) || YES.test(picked);
}

/** A question that asks to merge or ship. */
export const asksToShip = (prompt: string): boolean => /\b(merge|ship|release|go live|land|deploy)\b/i.test(prompt);

/**
 * Whether a changed file can change what a screen shows. Conservative and the same for every repo: only tests, Markdown
 * and CI configuration cannot; anything else can (code, styles, pictures, fonts, lockfiles, configuration).
 */
export function touchesScreen(path: string): boolean {
  const p = path.replace(/\\/g, "/").replace(/^\.\//, "");
  if (/(^|\/)(tests?|__tests__|e2e)\//.test(p)) return false;
  if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(p)) return false;
  if (/\.md$/i.test(p)) return false;
  if (/^\.github\//.test(p) || /^\.circleci\//.test(p) || p === ".gitlab-ci.yml") return false;
  return true;
}
