# Code review speed

Compares two builds of the CLI on what a reviewer waits for. Nothing here touches your data dir, your Inbox, a browser of yours or the network: each session gets its own scratch home, and the repositories are clones in a temp folder.

Build a CLI for each side with the compile step of `.github/workflows/release.yml` (a git worktree of the base commit works well for the first), then:

```bash
# Do both give the same answers? Exit 1 and a list when they do not.
bun scripts/review-perf/same-answers.ts --base ./plannotator-base --next ./plannotator-next

# Which is faster, in real Chrome? Run it alone on a quiet machine.
bun scripts/review-perf/window.ts --base ./plannotator-base --next ./plannotator-next
```

- `world.ts` makes the repositories: `medium` (147 changed files) and `large` (517) replay this repository's own history as one uncommitted change, so they need a full clone; `awkward` is a small one with a rename, a mode change, a symlink, staged and unstaged edits to one file, whitespace-only and oversized files.
- `window.ts` alternates the builds and prints the median and range. `apart: true` means the slowest run of the new build beat the fastest run of the old one.
- `same-answers.ts` asks both servers for every kind of diff, a sample of file contents, and whether the diff is stale after an edit, an undo and a new file.
- Where the time goes: every wait here is Git processes. `GIT_TRACE2_EVENT=<folder>` on the CLI writes one file per process with its start and end.
