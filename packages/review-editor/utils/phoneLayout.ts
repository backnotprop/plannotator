export function phoneDiffStyle(phone: boolean, saved: 'split' | 'unified'): 'split' | 'unified' {
  return phone ? 'unified' : saved;
}

/**
 * A fresh review on a phone opens the file sheet first. A pull request review does not: it lands on the PR's
 * description, and the sheet would cover it; the file list stays one tap away on the header's button.
 */
export function opensNavigatorOnLoad(phone: boolean, viewedCount: number, pullRequest = false): boolean {
  return phone && viewedCount === 0 && !pullRequest;
}
