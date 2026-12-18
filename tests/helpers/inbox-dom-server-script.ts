import { resolve } from 'node:path';
import './real-process-timeout';

/** The DOM tests' real Inbox, run as its own process (inbox-dom-server.ts); importing it gives the file the longer limit. */
export const SERVER_SCRIPT = resolve(import.meta.dir, 'inbox-dom-server.ts');
