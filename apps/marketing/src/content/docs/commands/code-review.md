---
title: "Code Review"
description: "The /plannotator-review slash command for reviewing local changes, comparing branches, or reviewing GitHub pull requests."
ogImage: "https://plannotator.ai/assets/code-review-og-v2.jpg"
sidebar:
  order: 11
section: "Commands"
---

The `/plannotator-review` command opens an interactive code review UI for your local changes or a GitHub pull request.

## Usage

**Review local changes:**

```
/plannotator-review
```

**Review another repository or worktree:**

```bash
plannotator review ../feature-worktree
plannotator review "../my repo" --base main
```

The slash command accepts the same target: `/plannotator-review ./backend`.
Paths resolve relative to the invoking terminal or agent session. A directory
inside a repository selects its root; a non-repository parent reviews its nested
repositories together. The target selects the review workspace, not a file filter.
Feedback returns to the invoking session and names the directory active at submission,
including after switching worktrees.

Supply one directory or PR URL. A sole word is a directory target: if no such
folder exists, or it is a file, the command stops and opens nothing. The error
names the folder it looked in, suggests a close folder name when there is one
("Did you mean src/components?"), and shows the command to run instead.
Inside a sentence, a path-shaped word that names an existing directory is the target;
one that names nothing or a file is prose. Two directories, or a directory combined
with `--patch-file`, is an error. Other words are ignored as prose with a notice, so
`/plannotator-review review the frontend/backend split` still reviews the current
workspace; write `./backend` rather than a bare `backend` inside a sentence. OpenCode directory
targets require an updated Plannotator CLI; an older binary is rejected instead of
opening the wrong repo.

**Review a GitHub pull request:**

```
/plannotator-review https://github.com/owner/repo/pull/123
```

PR review uses the `gh` CLI for authentication, so private repos work automatically if you're authenticated with `gh auth login`.

GitLab merge request URLs are also supported when the `glab` CLI is installed and authenticated.

Bitbucket Cloud pull request URLs (`https://bitbucket.org/<workspace>/<repo>/pull-requests/<id>`) work with an Atlassian API token instead of a CLI. See [Bitbucket Cloud PR review](/docs/guides/bitbucket/).

Forgejo and Gitea pull request URLs (`https://<host>/<owner>/<repo>/pulls/<id>`, on any host) work with an access token instead of a CLI. See [Forgejo and Gitea PR review](/docs/guides/forgejo/).

**Review a patch file, with no repository:**

```
plannotator review --patch-file reading.diff
curl -s https://example.com/change.diff | plannotator review --patch-file -
```

`--patch-file` opens the review UI against a caller-supplied unified diff — a
patch from an email, a paste, a CI artifact, or a remote agent — with no Git
repo, no worktree and no VCS detection. Use `-` to read the patch from stdin.

The patch is the whole session, so everything that would read a working tree is
switched off: no staging, no hunk-context expansion, no "Open in editor" or code
navigation, no diff-type or base switching, no Git status or commit panels, and
no diff-staleness refresh. Annotating, Ask AI, Guided Review and submitting
feedback all work as usual, and the header names the patch instead of a branch.

Because it replaces VCS detection entirely, `--patch-file` cannot be combined
with a directory, a PR/MR URL, `--base`, `--diff-type`, `--git`/`--gitbutler`, or
`--local`/`--no-local`; each combination is a startup error naming the conflict,
as is an empty or unreadable patch.

## How it works

**Local review:**

```
User runs /plannotator-review
        ↓
Agent runs: plannotator review
        ↓
the detected VCS provider captures changes
        ↓
Review server starts, opens browser with diff viewer
        ↓
User annotates code, provides feedback
        ↓
Send Feedback → feedback sent to agent
Approve → configured approval prompt sent to agent
```

In Claude Code, a bare Approve (no notes) on a review you opened yourself is only logged. An agent that opens a review and waits for your sign-off passes `gate: true` to its `plannotator` tool (or runs `plannotator review --gate`), and then your bare Approve reaches it too.

**PR review:**

```
User runs /plannotator-review <github-url>
        ↓
Agent runs: plannotator review <github-url>
        ↓
gh CLI fetches PR diff and metadata
        ↓
Review server starts, opens browser with diff viewer
        ↓
User annotates code, provides feedback
        ↓
Send Feedback → PR context included in feedback
Approve → configured approval prompt sent to agent
```

When you switch the review destination to the PR or MR itself, the header posts a platform review instead. **Post Comments** posts a neutral comment review. **Post comments, then…** opens the submission dialog with a choice between **Comment** and **Request changes**, and the empty-state **Request changes…** opens it with Request changes selected. On GitHub, Request changes posts a real "Changes requested" review. GitHub does not let you request changes on your own pull request, so that option is disabled there. On GitLab, Request changes adds you as a reviewer if you are not one and marks you as having requested changes, after your comments are posted. On Bitbucket Cloud, Approve and Request changes set your decision on the pull request (Bitbucket's Approve and Request changes buttons), after your comments are posted.

To keep a review with the agent only, open it with `plannotator review --agent-only <url>`. The page then offers no way to post to the PR or MR, and the server refuses to.

## Stacked PRs and MRs

When a PR or MR targets a non-default branch, Plannotator marks it as stacked in the review header. The default view remains **Layer**, which matches the platform diff and is the safe mode for posting inline review comments.

If Plannotator has a local checkout for the PR or MR, the header also offers **Full stack**. Full stack shows everything from the repository default branch through the current checked-out head, which helps you understand the whole chain before reviewing the current layer.

Platform posting is intentionally limited to **Layer** because GitHub and GitLab inline comments are anchored to the PR or MR's own diff. Use **Full stack** for comprehension and agent review, then switch back to **Layer** before posting to the platform.

## Switching diff types

By default the review opens showing **all changes since your base branch** — everything a pull request would show if you committed and pushed right now: committed work, uncommitted edits, and untracked files, compared against the merge base with `main` (or your default branch). You can switch what you're comparing using the diff type dropdown in the toolbar. The available options are:

- **All changes** (since main) - committed + uncommitted + untracked, vs the merge base with your base branch. The default, and the diff behind the Git status panel view.
- **Uncommitted changes** - everything that differs from HEAD, including untracked files
- **Staged changes** - only what's in the staging area (what `git commit` would include)
- **Unstaged changes** - working tree changes that haven't been staged yet, plus untracked files
- **Last commit** - the diff introduced by the most recent commit
- **vs main** (or your default branch) - all committed changes on your branch compared to the base branch. Only appears when you're on a branch other than the default.

Your default view and diff type live in **Settings → Review**, which keeps a separate default diff for Git and for Jujutsu repositories. On repos where the base branch can't be resolved, the review falls back to uncommitted changes.

If the base branch has moved on GitHub since your last fetch, a "Baseline is behind" banner offers a one-click fetch so you're reviewing against the real base.

Answering that question needs one network call, `git ls-remote --symref origin HEAD`. It runs when the review opens, when the diff loads, when you switch diff type or base (the "Diff out of date · Refresh" button counts), and when you press Fetch — at most once a minute, and never on a timer, so a review page you leave open makes no further requests. If a remote probe is expensive or intrusive on your setup — most sharply when SSH authentication is backed by a hardware token, where each probe is a physical touch prompt — turn it off entirely with `plannotator review --no-git-remote-check`, `PLANNOTATOR_GIT_REMOTE_CHECK=0`, or `{ "gitRemoteCheck": false }` in `~/.plannotator/config.json`. The compare target then comes from your local refs only and the banner never appears — and with it the one-click Fetch, since that button lives in the banner. Fetching from your own terminal is unaffected. The trade-off: a push that lands mid-review is noticed on your next refresh, switch, or reload rather than within the minute.

You can also pick a specific commit as the diff base from the base branch picker. This lets you compare against any of the last 20 commits on your branch rather than just the branch tip.

## Opening on a specific base

The review can also open against a caller-chosen compare target and diff mode, straight from the command line:

```bash
# stack: main → feature/part-1 → feature/part-2 (HEAD)
plannotator review --base feature/part-1
# opens "All changes since feature/part-1" — only what this layer adds

# committed work on this layer only, no working-tree noise
plannotator review --base feature/part-1 --diff-type merge-base

# pin to a remote ref or a commit rather than a moving branch tip
plannotator review --base origin/feature/part-1
plannotator review --base HEAD~3
```

`--base` accepts anything git resolves: a local branch, a remote-tracking ref, a tag, or a commit SHA. `--diff-type` accepts the nine git diff modes (`since-base`, `local-vs-remote`, `uncommitted`, `staged`, `unstaged`, `last-commit`, `branch`, `merge-base`, `all`).

Both flags are **session-only**: they seed how the session opens, the base picker and diff type dropdown stay fully usable, and nothing is written to your saved defaults — your next plain `plannotator review` opens exactly as before.

Notes:

- A `--base` ref that does not resolve is a startup error (with near-match branch suggestions), never a silently wrong diff.
- If your saved default diff mode is not base-relative (for example `uncommitted`), `--base` opens the session on `since-base` for that session and says so on stderr; your saved default is untouched.
- A base with no remote tracking branch works fine — it simply never shows the "Baseline is behind" banner, which only applies to the remote default branch.
- The flags are git-only: they error on jj, GitButler, Perforce, multi-repo workspace reviews, and with PR URLs (a PR's base comes from the pull request).

### Jujutsu (jj) diff modes

In a jj workspace, the diff type picker shows jj-native options instead of git modes:

- **Current** - working-copy changes
- **Last** - the previous change
- **Line** - the current mutable line of work, starting where it diverged from immutable history
- **All** - all local changes not yet on the remote
- **Evolution** - amendment history for the current change (requires 2+ evolog entries)

The base for **Line** is named after the bookmark on the commit the line forked
from, preferring its remote bookmark. Bookmarks generated by `jj git push
--change` are skipped, because they name a single change rather than a line of
work; the commit id is used instead. When jj cannot resolve a fork point at all,
the base falls back to `trunk()`.

The **Commits** panel view works in jj workspaces too (pure jj and colocated
with git). The rail starts at the working copy `@` and follows first parents;
a fresh, empty working copy with no description is left out. The badge on the
working copy reads `@`, and each row shows its change id. The divider sits
where the line of work meets its base (the **Line** base, or the revision you
picked for it). Clicking a revision opens its diff against its first parent.
It needs jj 0.33 or newer.

### GitButler diff modes

Plannotator automatically recognizes an active GitButler workspace when the checked-out ref is `gitbutler/workspace` (or the legacy `gitbutler/integration` ref) and the repository has GitButler's local target-ref configuration. GitButler CLI **0.21.0 or newer** must be available as `but` on `PATH`. Use `--gitbutler` to require this provider explicitly, or `--git` to inspect the repository through Plannotator's ordinary Git provider instead.

The picker keeps GitButler's different change models separate:

- **Workspace** - every applied committed change plus all assigned, unassigned, and untracked working-tree changes, compared with GitButler's reported merge base. This is the default.
- **Stack** - committed changes for a complete multi-branch stack, from the workspace merge base through the stack tip.
- **Branch** - committed changes introduced by one branch layer in a stack.

Stack and branch views are intentionally **committed-only**. GitButler currently has no authoritative one-shot diff that combines a stack's committed history with its assigned working-tree hunks; composing those independent hunks can produce an invalid patch when stacked branches edit the same lines. Assigned and unassigned changes remain visible in the Workspace view.

GitButler assignment is also not Git's staging index: a change can be assigned per hunk to one of several lanes. Plannotator therefore keeps assignment read-only and does not show Git stage/unstage controls in a GitButler review. Git-status sections, the commit rail, and base-fetch controls remain Git-only. Nested multi-repository reviews support the aggregate Workspace view but not GitButler stack or branch drill-down.

The rendered patch and expanded file contents are authoritative for Stack and Branch views. Plannotator disables “Open in editor,” code navigation, semantic diff, and VS Code editor annotations there because those features resolve against the live combined GitButler workspace rather than the selected committed layer. Agent filesystem tools can still see later branch layers or other applied stacks, so review prompts explicitly preserve the on-screen patch as the source of truth.

The standalone GitButler CLI installer supports macOS and Linux. On Windows, install GitButler Desktop and make `but.exe` available on `PATH`. GitButler edit mode (`gitbutler/edit`) is not treated as a virtual-branch workspace.

## Naming the tab

The tab reads `<repository> · Code Review`, so two reviews of one repository (say, a pull request and your local changes) share a title. `--title` names the tab instead, exactly as given:

```bash
plannotator review https://github.com/acme/payments-service/pull/12 --title "PR 12: refunds"
```

The header keeps its branch and repository. A blank title is ignored.

## The diff viewer

The review UI shows your changes in a familiar diff format:

- **Left panel views** — Tree, Git status and Commits as tabs at the top of the left panel (see below)
- **Viewed tracking** to mark files as reviewed and track your progress
- **Unified diff** showing additions and deletions in context
- **Annotation tools** with the same annotation types as plan review (delete, comment, quick label, "looks good")

### Viewed tracking

For local Git and pull-request reviews, viewed marks are saved independently of
annotation drafts. They survive feedback submission, server restarts, and reopening
the same review—even with **Auto-mark viewed** turned off. Unchanged files keep
their marks; changed files become unviewed. Local Git progress is scoped to the
worktree, branch, and comparison selection; pull-request progress is scoped to the
PR and its Layer or Full-stack view.

Files whose content cannot be reliably identified, such as oversized untracked
files, do not restore as viewed. Workspace, non-Git, and piped-patch reviews retain
their existing draft-based viewed tracking.

Progress is stored under `~/.plannotator/review-progress/` (or
`PLANNOTATOR_DATA_DIR`), one small record per file that includes the file's path.
Nothing prunes it; `plannotator uninstall --purge` removes it. To turn it off, set
`PLANNOTATOR_REVIEW_PROGRESS=0` or add `{ "reviewProgress": false }` to
`~/.plannotator/config.json`; viewed marks then use the draft-based tracking.

### Auto-mark viewed

Files check themselves off as you read. On the all-files surface a file is
marked viewed when you scroll past it, and in the single-file panel when you
move on to another file; in both cases only after it was actually on screen
long enough to have been read, so a fast flick to the bottom marks nothing.
Collapsed cards never mark, which means generated files stay unchecked until
you deliberately expand them.

Un-viewing a file is a "come back to this" gesture: auto-view never re-marks a
file you un-checked, until you mark it viewed by hand again. A file whose
content changes under a refresh loses its checkmark, because a check on code
the agent just rewrote is misleading.

It is on by default, and there are two off switches: **Settings → Review →
Auto-mark viewed**, and the **Auto-mark viewed** item in the **…** menu above
the file list. The first time it fires, a toast points at both.

### Optional analysis layers

**Semantic Changes** (the **Semantic diff** row in the left panel, and the **sem** count on each file) summarizes added, modified, moved, and deleted named entities in TypeScript (and TSX), JavaScript, Python, Go, Rust, Java, C#, PHP, Ruby, Kotlin, and Swift files, read by Plannotator's built-in engine in the browser. Rows name the entity's kind (function, method, class and so on) and the class it sits in, when the engine can tell. New and deleted files list each of their declarations. Imports, binary files and changes outside any named entity are counted in the summary; binary files are also listed by name. Moves, renames, extracts and inlines are labelled in all eleven languages, and so is a block that was both moved and edited, except in Swift, Ruby and Kotlin, where it shows as an ordinary edit. Files in other languages show the ordinary diff.

Open **Settings → Analysis** to turn Call Flow on or off. Disabling it avoids its analysis work and leaves the ordinary patch unchanged. **Call Flow** compares CallDiff's inferred call trees across the exact before/after Git snapshots behind the current review. Call Flow is off by default and requires Node.js 22.18 or newer. Its toggle names the current review's languages and estimated footprint; enabling it consents to one background install of the roughly 5 MB pruned core plus only the needed grammar packs. A later missing language does not block installed ones: affected files are listed as skipped while support installs automatically, and analysis refreshes in the same session. Each target gets one automatic attempt per review session; failed targets expose a quiet Retry in the panel. When enabled, Call Flow appears in two places:

- **Dock** — switch between expandable entry-path trees with source navigation and CallDiff's exact, copyable raw output. Each entry path is a card. A row leads with the called function's name, and a green or red dot marks a new or removed call. Its `file:line` chip is strong when the call moves into another file and faint when it stays in the same file.
- **Lens** — a compact `flow N` badge in each impacted file header, opening the complete inferred entry trees that contain a changed call in that file, plus a link to the full Dock.

In either structured tree, use the comment action on a changed call to open Plannotator's ordinary code-review annotation toolbar without leaving Call Flow. The resulting file-and-line annotation appears in the diff and sidebar and follows the normal feedback and hosted-review submission path. Unchanged context rows remain available for navigation but cannot become inline diff comments.

The Dock and every Lens share one snapshot-bound result. CallDiff provenance is available from the Dock's info control rather than occupying the primary analysis heading.

The Dock's compact **Languages** detail lists cumulative installed size plus every supported family's installed state and estimated pruned size. It supports install-ahead-of-need; per-pack removal is not available in this version.

For working-tree modes, Plannotator creates temporary synthetic Git commits from the already-visible patch; it never stages files or changes the source repository. Before the worker starts, the server maps changed extensions to installed packs and gives CallDiff an exact snapshot path set for those language families. Analysis cannot install packages: its grammar cache is the verified managed store and npm is blocked in the worker. The result is snapshot-bound, cached per review, and discarded if the underlying review changes while it runs.

Call Flow is syntactic and does not resolve types, imports, runtime dispatch, or data flow. It currently requires a local Git checkout and is unavailable for multi-repository workspace reviews, GitButler committed views, jj, P4, and the baseline-free All Files mode.

### Panel views

The left panel has three views. **Tree** is the default. At the very top, **Go to file…** opens Go to File (⌘P / Ctrl+P). The view tabs under it are session-scoped — glancing at another view never changes your saved default (change that in Settings → Review). Left and Right arrows move between the tabs; Enter or Space opens one.

Under the tabs, the comparison reads as one sentence, for example **All changes ⌄ since main ⌄**: click the first words to pick which changes are shown, and the branch to pick what they are compared with. A long branch name keeps its start and end; hover it for the full name. The **All changes** row below opens every change of the review in one scrolling view.

Above the files, a row that stays in view while you scroll holds **Changes** and **All files** (the files this review changes, or every file of the repository), Search in diff, Collapse all, and a **…** menu with Copy all diffs, Auto-mark viewed, Group by kind and the per-file Viewed and Git add buttons. Under it, the progress reads "0 of 12 viewed · 1 staged", with the eye that hides viewed files.

- **Git status** — your changes grouped the way `git status` groups them: **Committed / Changes / Untracked**. Each row shows viewed state, a stage/unstage button, the change-type letter, and +/- counts. Only available with the "All changes" diff.
- **Tree** (default) — the classic file tree over whichever diff type you've selected.
- **Commits** — a linear history rail of your branch, newest first, with an "In origin/main" divider where your work meets the base. Clicking a commit opens that commit's own diff (vs its parent), headed by the full commit message. Local git and jj sessions (not GitButler, Perforce, multi-repo workspaces, or PR reviews); a commit is never saved as your opening view.

## Annotating code

Select any text in the diff to annotate it, just like in plan review. Your annotations are exported as structured feedback referencing specific lines and files.

## Ask AI

When an AI provider is available, the diff viewer includes inline AI chat. Select lines in the diff and choose "Ask AI" to ask questions about the code. Responses stream into a sidebar panel grouped by file.

### Ask this session

When the review was opened from Claude Code (with the [Plannotator mod](/docs/guides/claude-code/#the-plannotator-mod)), Pi, or OpenCode 2, Ask AI is answered by that agent session by default. You can pick another provider from the same bar. Your question shows in the agent's chat. If the agent is busy, choose **Ask when it finishes** or **Interrupt and ask now**. In remote mode, from OpenCode 1, or with the Claude Code mod off, you pick a provider as described below. Review agents, Code Tour and Guided Review still run their own Claude or Codex models. See [Ask this session](/docs/guides/ai-features/#ask-this-session).

### Supported providers

Plannotator supports multiple AI providers. Providers are auto-detected based on which CLI tools are installed on your system:

- **Claude** requires the `claude` CLI ([Claude Code](https://docs.anthropic.com/en/docs/claude-code))
- **Codex** requires the `codex` CLI ([OpenAI Codex](https://github.com/openai/codex))
- **Pi** requires the `pi` CLI ([Pi](https://github.com/earendil-works/pi))
- **OpenCode** requires the `opencode` CLI ([OpenCode](https://opencode.ai))

All providers can be available simultaneously. Plannotator does not manage API keys, so you must be authenticated with each CLI independently (`claude` uses `~/.claude/` credentials, `codex` uses `OPENAI_API_KEY`, `pi` and `opencode` use their own local configuration).

### Choosing a provider

When multiple providers are available, set your default in **Settings → AI**. The AI tab shows all detected providers as selectable cards. Your choice persists across sessions.

If only one provider is installed, it's used automatically with no configuration needed.

## Guided Review

A Guided Review turns the changeset into an ordered, chaptered walkthrough: an agent organizes the diff into sections — the heart of the change first, consequences next, glue last — each pairing a prose overview and per-file summaries with the live, annotatable diffs it covers. Annotations made inside a guide are the same annotations as everywhere else and export in the same feedback.

Open it with the **Guide** button in the review header (or `Mod+Shift+G`), pick an agent and model, and generate. Sections track a per-section "reviewed" state so you can work through a large change in order. Guides run on Claude or Codex natively, and on Cursor, OpenCode, Pi, or GitHub Copilot CLI when those binaries are installed.

### Portable guides

**Download portable guide** (top-right of a guide) saves the guide as one small HTML file you can send to anyone: it contains the guide, the exact diff it was generated against, and where the change came from (repo, branch, PR link, generating agent). The file renders identically to the in-app guide — same chapters, same diff viewer, syntax highlighting, light/dark — by loading the viewer from `guides.show`, so its size is roughly the size of the diff, never the app. It opens straight from disk. Without internet the file still shows the guide text and file list.

The same export is available from the command line — `plannotator guide list` shows saved guides, `plannotator guide export --id <id>` writes the HTML — and `plannotator guide export --guide guide.json --patch guide.patch` wraps a guide an agent wrote itself (the standalone `guided-review` skill, `npx skills add plannotator/guides`; see [portable guide format](/docs/reference/portable-guides/)). The skill was called `plannotator-guide` before; to switch, run `npx skills remove plannotator-guide` (add `-g` if you installed it globally), then `npx skills add plannotator/guides`. The same command also offers `guided-plan`, which turns a plan for a change into one cited, readable page. Guides generated before this feature have no retained diff and are not exportable.

**Create share link** (in the same Share menu, or `plannotator guide share`) uploads the guide and its diff once to guides.show and gives you a link instead of a file; the upload is encrypted by default with the key carried only in the link, and the one-time delete token (or **Remove link**) takes it down. See [share links](/docs/reference/portable-guides/#share-links).

## How review agents prompt the CLI

The review agents (Claude, Codex, Guided Review) shell out to external CLIs — Claude and Codex natively, plus Cursor, OpenCode, Pi, and GitHub Copilot CLI as additional engines for review and guide jobs. Plannotator controls the user message and output schema; the CLI's own harness owns the system prompt. See the [Prompts reference](/docs/reference/prompts/) for the full breakdown of what each provider sends, how the pieces join, and which knobs you can tune per job.

## Submitting feedback

- **Send Feedback** formats your annotations and sends them to the agent
- **Approve** sends a review-approval prompt to the agent. By default this says no changes were requested, and you can override it in `~/.plannotator/config.json`.

After submission, the agent receives your feedback. By default, Plannotator tells it to verify each submitted finding against the code, discuss its verdicts before changing code, and not review the rest of the diff for additional issues. You can replace this suffix with `prompts.review.denied` in `~/.plannotator/config.json`.

### Customizing the approval prompt

You can override the approval prompt in `~/.plannotator/config.json`.

```json
{
  "prompts": {
    "review": {
      "approved": "# Code Review\n\nCommit these changes now.",
      "runtimes": {
        "opencode": {
          "approved": "# Code Review\n\nNo further changes requested. Commit your work."
        }
      }
    }
  }
}
```

Resolution order:

1. `prompts.review.runtimes.<runtime>.approved`
2. `prompts.review.approved`
3. Plannotator's built-in default

Runtime keys use Plannotator's runtime identifiers. For code review, the current values are `claude-code`, `opencode`, `copilot-cli`, `pi`, and `codex`.

## Recovering unfinished reviews

Unsubmitted comments in local Git and PR reviews survive changes to the diff.
Reopen the review and use the draft restore prompt to recover them. Local drafts
belong to the worktree, branch, and comparison you selected; changing branches,
worktrees, diff modes, or base references opens a separate draft. On detached
HEAD, drafts are scoped to that commit.

Restored line comments stay inline only when their text and surrounding context
still match at the same lines. Comments on changed, moved, or missing code remain
in the sidebar and exported feedback, labelled **Outdated**, with their original
code excerpt. File and general comments are retained. Refreshing an open review
uses the same checks.

Submitting or explicitly closing the review clears its draft. Closing just the
browser tab keeps it for later. Draft recovery is independent of viewed-file
progress and works with `PLANNOTATOR_REVIEW_PROGRESS=0`.

If another tab changes the active review target, a notice explains that draft
saving is paused. Use **Refresh review** to resume in place; your comments stay
in the tab throughout the refresh.

Drafts from older versions can still be recovered on their unchanged patch;
already-orphaned drafts cannot be associated with a branch retroactively.
Workspace, non-Git, and piped-patch reviews still require an unchanged diff to
restore a draft.

## Server API

| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/api/diff` | GET | Returns diff data including `rawPatch`, `gitRef`, `origin`, `diffType`, `base`, `hideWhitespace`, `gitContext`, plus the git-status `sections` and commit-metadata sidecars |
| `/api/diff/switch` | POST | Switch diff type (including `commit:<sha>`), base branch/commit, or whitespace mode |
| `/api/diff/fresh` | GET | Cheap staleness probe backing the "Diff out of date" notice |
| `/api/commits` | GET | One page of the branch's linear history for the Commits panel |
| `/api/fetch-base` | POST | Fetch the base branch's remote tracking ref ("Baseline is behind" banner) |
| `/api/file-content` | GET | Full file content for expandable diff context |
| `/api/git-add` | POST | Stage or unstage a file |
| `/api/feedback` | POST | Submit review feedback |
| `/api/image` | GET | Serve image by path |
| `/api/upload` | POST | Upload image attachment |
| `/api/draft` | GET/POST/DELETE | Auto-save annotation drafts |
| `/api/review-progress?snapshot=<snapshotId>` | GET/POST | Load or save durable viewed-file progress; writes carry the scope key and per-file fingerprints, and stale snapshots are rejected |
| `/api/ai/capabilities` | GET | Check available AI providers |
| `/api/ai/session` | POST | Create or fork an AI session |
| `/api/ai/query` | POST | Send prompt, stream SSE response |
| `/api/ai/abort` | POST | Abort current AI query |
| `/api/ai/permission` | POST | Respond to tool approval request |
| `/api/agents/capabilities` | GET | Check available agent providers |
| `/api/agents/jobs` | GET/POST/DELETE | Manage agent jobs (review, Guided Review) |
| `/api/guide/:jobId` | GET | Fetch a completed Guided Review (sections, summaries, file refs) |
| `/api/guide/:jobId/export` | GET | Download a guide (live id or `saved:{id}`) as one portable HTML file; `/export-info` returns its size and languages |
| `/api/guide/:jobId/share` | POST/DELETE | Create a share link for a guide on the guide host (`{ public?, ttlSeconds? }`; encrypted unless `public`) or remove the recorded one; `/share-info` reports whether sharing is enabled, the host, and an existing link |
| `/api/guide/:jobId/reviewed` | PUT | Persist per-section reviewed state |
| `/api/code-nav/resolve` | POST | Find symbol definitions/references for code navigation |
| `/api/code-nav/file` | GET | Read a working-tree file for code-nav preview |
| `/api/pr-list` | GET | List PRs for the current repo |
| `/api/pr-switch` | POST | Switch to a different PR in-place |
| `/api/pr-diff-scope` | POST | Switch between Layer and Full-stack diff scope |
