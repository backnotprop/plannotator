export const RULES_COUNT_WITHIN = 400;

/**
 * A slot's rules, each as written: a line at the margin with the indented (or blank) lines under it. Joined with
 * `\n` they are the slot's text again, so taking one out leaves every other exactly as it was.
 */
export function ruleLinesOf(text: string | null): string[] {
  return (text ?? '').split(/\n(?=\S)/).filter((rule) => rule.trim() !== '');
}

let editorWanted = false;

export function wantRulesEditor(): void {
  editorWanted = true;
}

export function takeRulesEditorWish(): boolean {
  const wanted = editorWanted;
  editorWanted = false;
  return wanted;
}

/**
 * What the rules editor's Save writes: the person's text, merged with what changed in the slot since the editor
 * opened (`opened` → `now`): a line an agent added meanwhile is kept after it, and a line an agent took out or
 * replaced meanwhile stays out (its replacement is one that landed). A line the person took out was in `opened`, so
 * it stays out.
 */
export function rulesWithLanded(text: string | null, opened: string | null, now: string | null): string | null {
  const lines = (value: string | null) => (value ?? '').split('\n').map((line) => line.trim()).filter((line) => line !== '');
  const [was, held] = [new Set(lines(opened)), new Set(lines(now))];
  const typed = (text ?? '').split('\n');
  const kept = typed.filter((line) => !(was.has(line.trim()) && !held.has(line.trim())));
  const known = new Set([...was, ...lines(text)]);
  const landed = lines(now).filter((line) => !known.has(line));
  if (landed.length === 0 && kept.length === typed.length) return text;
  const out = [...kept.map((line) => line.trimEnd()), ...landed].filter((line) => line.trim() !== '');
  return out.length > 0 ? out.join('\n') : null;
}

export function rulesSet(rules: { shared: string | null; runtimes: Record<string, string | null> } | undefined): boolean {
  return !!rules && (rules.shared !== null || Object.values(rules.runtimes).some((own) => own !== null));
}
