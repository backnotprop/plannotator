/**
 * Writing to a process the server started, on its stdin (Bun's FileSink).
 *
 * A child that is gone (it crashed, was stopped, or closed its stdin) makes the write fail with EPIPE, and Bun
 * reports that in more than one way: write() or end() throws; write(), flush() and end() share one pending promise
 * that rejects when the write was still under way (a line larger than the pipe holds); or write() hands back its own
 * already rejected promise (the child already gone, as on Linux CI) while end() answers a number (Bun 1.4.4). A
 * try/catch sees only the throw. A rejected promise that nothing holds is an unhandled rejection, and Bun ends the
 * process on one: the whole server, Inbox included. The helpers live in core (packages/core/child-input.ts), which
 * the Ask AI providers can import too; the server's call sites import them from here.
 */

export { closeChildInput, writeInputAndClose, writeToChild, type ChildInput } from "@plannotator/core/child-input";
