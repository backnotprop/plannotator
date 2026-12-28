const PRESSED_MS = 30_000;
const BACK_MS = 5_000;
const marks = new Map<string, number>();

/** A write by the person that puts questions back in the queue (`ids`: threads, messages or questions). */
export async function bringsBack<T>(ids: string | readonly string[], write: Promise<T>): Promise<T> {
  const list = typeof ids === 'string' ? [ids] : ids;
  const mark = (ms: number) => list.forEach((id) => marks.set(id, Date.now() + ms));
  mark(PRESSED_MS);
  try {
    const answer = await write;
    mark(BACK_MS);
    return answer;
  } catch (cause) {
    list.forEach((id) => marks.delete(id));
    throw cause;
  }
}

export function broughtBack(...ids: string[]): boolean {
  const now = Date.now();
  for (const [id, until] of marks) if (until <= now) marks.delete(id);
  return ids.some((id) => marks.has(id));
}

export const bringsBackIf = <T>(on: boolean, ids: string, write: Promise<T>): Promise<T> => (on ? bringsBack(ids, write) : write);

export const resetBroughtBackForTests = (): void => marks.clear();
