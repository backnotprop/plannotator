/**
 * A computer's Inbox list draws its first rows, then the rest in the next tasks (packages/inbox/components/phoneRowMount.tsx);
 * until then each run ends in a `[data-rows-rest]` block. For a test of a long list as the person finds it once the rows
 * are in: waits, in act, until no block is left.
 */
import { act } from 'react';

export async function listFilled(root: ParentNode = document, tasks = 500): Promise<void> {
  for (let i = 0; i < tasks && root.querySelector('[data-rows-rest]'); i++) await act(async () => new Promise<void>((done) => setTimeout(done, 0)));
  if (root.querySelector('[data-rows-rest]')) throw new Error('the list never drew all its rows');
}
