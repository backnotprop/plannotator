/**
 * A code-review suggestion emptied over the lines it was made on (#4797): the
 * reviewer suggests removing those lines. `suggestedCode: ''` with the lines in
 * `originalCode` is a removal; `suggestedCode` undefined is no suggestion at all.
 */
interface SuggestionFields {
  suggestedCode?: string;
  originalCode?: string;
}

/** The suggestion removes its lines: emptied, with the lines it was on kept. */
export function suggestsRemoval(a: SuggestionFields): boolean {
  return a.suggestedCode === '' && !!a.originalCode;
}

/** The comment carries a suggestion: replacement code, or a removal. */
export function hasSuggestion(a: SuggestionFields): boolean {
  return !!a.suggestedCode || suggestsRemoval(a);
}
