/**
 * Child process for inbox-stray-rejection.test.ts. No Inbox: it leaves one
 * promise rejection unhandled, then prints "alive" and exits 0. With argv
 * "with" it first installs the Inbox's listener (writing to the log file named
 * in argv); without it, Bun ends it with exit code 1 before "alive".
 */
import { inboxLogAndStderr, keepRunningThroughStrayRejections } from "./inbox-stray-rejection";

const [mode, logFile] = process.argv.slice(2);
if (mode === "with") {
  keepRunningThroughStrayRejections(inboxLogAndStderr(logFile!));
  // Exactly once: a second call installs nothing.
  if (keepRunningThroughStrayRejections(inboxLogAndStderr(logFile!))) process.exit(3);
}
void Promise.reject(new Error("stray from a background job"));
setTimeout(() => {
  process.stdout.write(`alive listeners=${process.listenerCount("unhandledRejection")}\n`);
  process.exit(0);
}, 100);
