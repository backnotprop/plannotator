/**
 * Folders that can hold a read until the person answers macOS's dialog (Documents, iCloud Drive…). The Inbox registers
 * who asks for them in a child process (packages/server/inbox-folder-gate.ts); everywhere else these answer "go ahead".
 * They only ask ahead: no read is refused here, so one nobody asked for behaves as it always did.
 */
export interface FolderGate {
  ask(path: string): Promise<string | null>;
  /** `quiet`: only says whether it is waiting, and asks for nothing. */
  held(path: string, quiet?: boolean): boolean;
}

const gates = new Set<FolderGate>();

export function addFolderGate(gate: FolderGate): () => void {
  gates.add(gate);
  return () => void gates.delete(gate);
}

/** Before a read: asks for the folders these absolute paths lead into. The name of one that hasn't answered in time; null: go ahead. */
export async function askFolders(paths: readonly (string | null | undefined)[]): Promise<string | null> {
  if (gates.size === 0) return null;
  const named = [...new Set(paths)].filter((path): path is string => !!path && !path.includes("\0"));
  const waits = await Promise.all([...gates].flatMap((gate) => named.map((path) => gate.ask(path))));
  return waits.find((name) => name !== null) ?? null;
}

/** Whether a real path is in a folder still unanswered, at once. One nobody asked for yet is asked for now. */
export function folderHeld(path: string | null | undefined, quiet = false): boolean {
  if (!path) return false;
  for (const gate of gates) if (gate.held(path, quiet)) return true;
  return false;
}

/** What an agent reads about a path whose folder hasn't answered: the one place for those words. */
export function folderUnansweredText(field: string, path: string): string {
  return field === "project_path" ? "project_path: no such folder." : `${field}: ${path}: no such file.`;
}
