import { expect } from './inbox-test';

type Question = { key: string; state: string; revision: number };
type Model = { thread?: { messages: { id: string; questions?: Question[] }[] }; messages?: { id: string; questions?: Question[] }[] };

/**
 * The `supersedes` refs an agent sends to replace a message's questions on purpose while the person has picked on one.
 * A plain ref to a picked question is refused (#5618: the pick may still be sent); the ref at the revision the pick is
 * at replaces it. Waits until one of them reads as picked, so the pick the window saved is the one named; a question
 * not picked on keeps a plain ref. `keys` defaults to every question of the message.
 */
export async function replaceOnPurpose(base: string, threadId: string, messageId: string, keys?: string[]): Promise<string[]> {
  const read = async (): Promise<Question[]> => {
    const response = await fetch(new URL(`/api/inbox/threads/${threadId}`, base), { headers: { Accept: 'application/json' } });
    const model = (await response.json()) as Model;
    const questions = (model.thread?.messages ?? model.messages ?? []).find((m) => m.id === messageId)?.questions ?? [];
    return keys ? questions.filter((q) => keys.includes(q.key)) : questions;
  };
  await expect.poll(async () => (await read()).some((q) => q.state === 'picked'), { timeout: 15_000 }).toBe(true);
  return (await read()).map((q) => (q.state === 'picked' ? `${messageId}/${q.key}@${q.revision}` : `${messageId}/${q.key}`));
}
