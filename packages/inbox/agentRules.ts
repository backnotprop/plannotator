export const RULES_COUNT_WITHIN = 400;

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
 * What the rules editor's Save writes: the person's text, then each line the slot gained since the editor opened
 * (`opened`) that the text does not have, as the Inbox holds them `now`: an agent's "Don't ask again" rule saved
 * meanwhile stays, never overwritten. A line the person took out was in `opened`, so it stays out.
 */
export function rulesWithLanded(text: string | null, opened: string | null, now: string | null): string | null {
  const lines = (value: string | null) => (value ?? '').split('\n').map((line) => line.trim()).filter((line) => line !== '');
  const known = new Set([...lines(opened), ...lines(text)]);
  const landed = lines(now).filter((line) => !known.has(line));
  if (landed.length === 0) return text;
  return [...(lines(text).length > 0 ? [text!.trimEnd()] : []), ...landed].join('\n');
}

export function rulesSet(rules: { shared: string | null; runtimes: Record<string, string | null> } | undefined): boolean {
  return !!rules && (rules.shared !== null || Object.values(rules.runtimes).some((own) => own !== null));
}
