/**
 * A `bun --preload` for a CLI run from source: the embedded Inbox page's import
 * (zstd-compressed) gives the path `PLANNOTATOR_TEST_INBOX_PAGE` names, so a
 * test decides whether that page exists and what it holds (zstd bytes)
 * without touching `apps/hook/dist`.
 */
Bun.plugin({
  name: "redirect-inbox-page",
  setup(build) {
    build.onLoad({ filter: /[\\/]embedded-pages[\\/]inbox\.html\.zst$/ }, () => ({
      exports: { default: process.env.PLANNOTATOR_TEST_INBOX_PAGE },
      loader: "object",
    }));
  },
});
