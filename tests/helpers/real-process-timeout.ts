import { setDefaultTimeout } from 'bun:test';

/**
 * Called at the top of every test file that starts a real Inbox or a child process (an agent, a CLI, git): 30 s per test
 * instead of Bun's 5 s, which a busy lane passes on a process start alone (one timeout mid-`act()` fails the rest of the file).
 * A call, not a bare import: Bun keeps the default per file but runs a module once per process, so an import alone
 * reached only the first file of a unit lane. Each wait inside a test keeps its own short limit and names what it waited
 * for, so a real hang still shows at once. Pure unit tests keep Bun's 5 s.
 */
export function realProcessTimeout(): void {
  setDefaultTimeout(30_000);
}
