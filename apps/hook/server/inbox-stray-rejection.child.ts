/**
 * Child process for inbox-stray-rejection.test.ts. No Inbox: it leaves one
 * promise rejection unhandled, then prints "alive" and exits 0. With argv
 * "with" it first installs the Inbox's listener (writing to the log file named
 * in argv); without it, Bun ends it with exit code 1 before "alive".
 *
 * With argv "serving" it calls what the serving Inbox calls
 * (`keepServingThroughStrayRejections`, from inbox-command.ts `serveInbox`)
 * and rejects nothing itself: the test sandbox's knob leaves the rejection.
 */
import { inboxLogAndStderr, keepRunningThroughStrayRejections, keepServingThroughStrayRejections } from "./inbox-stray-rejection";

const [mode, logFile] = process.argv.slice(2);
if (mode === "serving") {
  keepServingThroughStrayRejections(logFile!);
} else {
  if (mode === "with") {
    keepRunningThroughStrayRejections(inboxLogAndStderr(logFile!));
    // Exactly once: a second call installs nothing.
    if (keepRunningThroughStrayRejections(inboxLogAndStderr(logFile!))) process.exit(3);
  }
  void Promise.reject(new Error("stray from a background job"));
}
// The knob's rejection comes about 200 ms after the call.
setTimeout(() => {
  process.stdout.write(`alive listeners=${process.listenerCount("unhandledRejection")}\n`);
  process.exit(0);
}, mode === "serving" ? 800 : 100);
