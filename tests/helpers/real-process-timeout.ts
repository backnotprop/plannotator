import { setDefaultTimeout } from 'bun:test';

/**
 * Imported by every test file that starts a real Inbox or a child process (an agent, a CLI, git): 30 s per test instead
 * of Bun's 5 s, which a busy lane passes on a process start alone (one timeout mid-`act()` fails the rest of the file).
 * Each wait inside a test keeps its own short limit and names what it waited for, so a real hang still shows at once.
 * Pure unit tests keep Bun's 5 s.
 */
setDefaultTimeout(30_000);
