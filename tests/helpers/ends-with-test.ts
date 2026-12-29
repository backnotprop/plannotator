/**
 * The first line of a fake CLI's script that can outlive its test: it exits within a second once the test process that
 * wrote it is gone. A killed test process never runs its clean-up, and leaves the fake's folder in place too.
 */
export const endsWithTest = (owner: number = process.pid): string =>
  `setInterval(() => { try { process.kill(${owner}, 0); } catch (e) { if (e.code === "ESRCH") process.exit(0); } }, 1000).unref();\n`;
