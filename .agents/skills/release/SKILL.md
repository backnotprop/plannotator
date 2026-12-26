---
name: release-plannotator
description: Prepare and execute a Plannotator release — draft release notes with full contributor credit, bump versions across all package files, build in dependency order, and kick off the tag-driven release pipeline. Use this skill whenever the user mentions preparing a release, bumping versions, writing release notes, tagging a release, or publishing. Also trigger when the user says things like "let's ship", "prep a release", "what's changed since last release", or "time to cut a new version".
---

# Plannotator Release

The process has four phases. Phase 1 (release notes) is where most of the work happens — present the draft for review before proceeding to later phases.

## Phase 1: Draft Release Notes

This is the most important phase. The release notes are the public face of each version and the primary way the community sees their contributions recognized.

### Step 1: Determine scope

1. Find the latest release tag: `git tag --sort=-v:refname | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | head -1` (a candidate tag vX.Y.Z-rc.N is never a release)
2. Determine the new version number. Ask the user if unclear (patch, minor, or major).
3. Gather all changes since the last tag:
   - `git log --oneline <last-tag>..HEAD` for commit history
   - `git log --merges --oneline <last-tag>..HEAD` for merged PRs
4. For each PR, use `gh pr view <number> --json title,author,body,closedIssues,labels` to get details.

### Step 2: Research contributors

This is critical. Every person who participated in the release gets credit — not just PR authors.

For each PR and linked issue, collect:
- **PR authors** — the person who wrote the code
- **Issue reporters** — who filed the bug or feature request
- **Issue commenters** — who participated in the discussion with useful context
- **Discussion creators** — who started relevant GitHub Discussions
- **Feature requestors** — check the linked "closes #N" issues and their authors

Use the GitHub API via `gh`:
```bash
# Get issue details including author
gh issue view <number> --json author,title,body

# Get issue comments to find participants
gh api repos/backnotprop/plannotator/issues/<number>/comments --jq '.[].user.login'

# Get PR review comments
gh api repos/backnotprop/plannotator/pulls/<number>/comments --jq '.[].user.login'
```

### Step 3: Write the release notes

Read the reference release notes in `references/` for the canonical template structure. These are real release notes from previous versions — match their tone, structure, and level of detail.

- `release-notes-v0.13.0.md` — large release, 14 PRs, 3 first-time contributors, "New Contributors" + narrative "Contributors" section
- `release-notes-v0.12.0.md` — large community release, 14 PRs, 10 external, detailed narrative "Contributors" section
- `release-notes-v0.13.1.md` — small patch release, 2 PRs, no external authors, "Community" section focused on issue reporters

Pay attention to how each reference handles contributor crediting differently. Pick the pattern that fits the release's contributor profile — a release with many external PRs warrants a narrative "Contributors" section; a patch driven by issue reports uses a lighter "Community" section.

Write the file to the repo root as `RELEASE_NOTES_v<VERSION>.md`.

#### Structure

1. **X/Twitter follow link** — first line, always the same:
   ```
   Follow [@plannotator](https://x.com/plannotator) on X for updates
   ```

2. **"Missed recent releases?"** collapsible table — copy from the previous release's notes, then:
   - Add the previous release (the one you're succeeding) as the newest row
   - Keep roughly 10-12 rows; drop the oldest if needed
   - Each row: version link + comma-separated feature highlights (short phrases). For the previous release's row, use the words of its TL;DR lines (below), joined by commas, without the labels

3. **"What's New in vX.Y.Z"** — the heart of the notes
   - **TL;DR first.** Directly under the `## What's New in vX.Y.Z` heading, put a `### TL;DR` heading and a list of 3 to 5 lines. The Inbox's What's new page reads this block: it shows it at the top of the release and in its list of releases. GitHub shows it too.
     ```markdown
     ## What's New in v0.28.53

     ### TL;DR

     - **New:** Start an agent in a new folder, or from a git URL
     - **New:** "+" on each project row starts a session there
     - **Changed:** New message offers the open thread's files
     - **Off by default:** Float reply drafts: a draft you leave floats in the corner

     Starting an agent from New message now covers a new folder, …
     ```
     - Write each line as `- **Label:** text`. Use only these labels, spelled exactly so: New, Changed, Fixed, Removed, Off by default.
     - Keep each line extremely terse: 10 words or fewer, no full stop at the end. Say what the user sees, in the user's words, not in code terms.
     - Put no links, PR numbers or names in the lines. Use `code` only for a setting or a variable that the user types.
     - Put the biggest change first. Use Removed for something that is gone, and Off by default for a feature the user must turn on.
     - Put nothing between the `### TL;DR` heading and its list. The opening sentences come after the list.
   - Open with 1-3 sentences summarizing the release theme and scope. Mention how many PRs, how many from external contributors, any first-timers.
   - Each major feature/fix gets its own `###` subsection with:
     - A descriptive heading (not the PR title verbatim — rephrase for clarity)
     - 1-4 paragraphs explaining what changed and why it matters. Be specific and concrete. Describe the problem that existed before, what the change does, and how users experience it.
     - Credit line at the bottom: PR link, linked issues with `closing [#N]`, and contributor attribution
   - Minor changes go under `### Additional Changes` as bold-titled bullets

4. **Install / Update** — standard block, read from the previous release notes and reuse verbatim

5. **"What's Changed"** — bullet list of every PR in the release:
   ```
   - feat: descriptive PR title by @author in [#N](url)
   ```

6. **"New Contributors"** — if any first-time contributors:
   ```
   - @username made their first contribution in [#N](url)
   ```

7. **"Contributors" or "Community"** — narrative section recognizing everyone who participated:
   - PR authors get a sentence about what they built
   - Issue reporters and commenters get listed with what they reported/discussed
   - Group community issue reporters in a bullet list at the end

8. **Full Changelog link**:
   ```
   **Full Changelog**: https://github.com/backnotprop/plannotator/compare/<prev-tag>...<new-tag>
   ```

#### Writing guidelines

- **Narrative over noise.** Write in clear, readable prose. Not marketing-speak, not changelog-dump. Explain what changed and why someone should care, in plain language.
- **Bullets where they help.** Use bullet lists for enumerating discrete items (additional changes, contributor lists). Use paragraphs for explaining features.
- **No cliches or buzzwords.** Don't say "exciting", "game-changing", "seamless", "powerful". Just describe what happened.
- **No punchlines.** Don't end sections with a clever quip or a summary zinger. Let the feature speak for itself.
- **Speak through practical benefit.** Describe what changed and what it means for the user in concrete, reliable terms. Not aspirational, not hype — just what it does.
- **Don't overuse em dashes.** One or two per release is fine. If you notice them stacking up, restructure the sentence instead.
- **Grammatical structure matters.** Vary sentence structure. Active voice. Concrete subjects and verbs.
- **Contributor tags.** Use `@username` — bare at-mentions, not markdown links like `[@user](url)`. GitHub renders bare `@mentions` with avatar icons in release notes. This is important for community recognition.
- **Every contributor counts.** Everyone who filed an issue, left a comment that shaped a decision, or participated in a discussion gets mentioned. This project's community is its lifeblood.

### Step 4: Present for review

Write the draft to `RELEASE_NOTES_v<VERSION>.md` in the repo root and tell the user it's ready for review. Do not `git add` or commit this file — release notes are kept untracked by design. Wait for their feedback before proceeding to Phase 2.

---

## Phase 2: Version Bump

Bump the version string in the **files listed below** (and only these — other package.json files use stub versions). `scripts/check-release-version.mjs` (run in CI and on the tag) fails if any of them disagrees:

| File | Field |
|------|-------|
| `package.json` (root) | `"version"` |
| `apps/opencode-plugin/package.json` | `"version"` |
| `apps/dsh-plugin/package.json` | `"version"` |
| `apps/cline-plugin/package.json` | `"version"` |
| `apps/openclaw-plugin/package.json` | `"version"` |
| `apps/pi-extension/package.json` | `"version"` |
| `apps/hook/.claude-plugin/plugin.json` | `"version"` |
| `apps/hook-run/.claude-plugin/plugin.json` | `"version"` (the companion plugin `plannotator-run`, kept in step with the main one) |
| `apps/skills/.codex-plugin/plugin.json` | `"version"` |
| `apps/copilot/plugin.json` | `"version"` |
| `apps/zcode/.zcode-plugin/plugin.json` | `"version"` |
| `.github/plugin/marketplace.json` | `"version"` of the `plannotator-copilot` entry |
| `openpackage.yml` (root) | `version:` |
| `packages/server/package.json` | `"version"` |

Read each file, confirm the current version matches expectations, then update them atomically.

`node scripts/check-release-version.mjs` (also `bun run check:release-version`) checks these files and fails the release when one differs; `apps/dsh-plugin/package.json` (`@plannotator/dsh`), `apps/cline-plugin/package.json` (`@plannotator/cline`) and `apps/openclaw-plugin/package.json` (`@plannotator/openclaw`) are among them.

`@plannotator/openclaw` (`apps/openclaw-plugin`) goes to npm like `@plannotator/cline`, in a publish step allowed to fail until its first version is on npm and its trusted publisher is set up. Its ClawHub release is not automated yet: see "OpenClaw on npm and ClawHub" in `docs/agent-guides/project-and-development.md`.

The DeepSeek Harness plugin is checked like the other packages: the release workflow's `test` job runs `bun run typecheck` (which includes `apps/dsh-plugin/tsconfig.json`) and `bun test` (which includes `apps/dsh-plugin` and `apps/hook/server/dsh-*.test.ts`).

Do not bump the VS Code extension (`apps/vscode-extension/package.json`) — it has independent versioning. The Droid manifest (`apps/droid-plugin/.factory-plugin/plugin.json`) is exempt too: Droid tracks the plugin by the marketplace's git commit and treats `version` as metadata.

### Refresh the Feedback form's "These might help" list

After the bump, and with `RELEASE_NOTES_v<VERSION>.md` in the repo root, run:

```bash
bun scripts/feedback-search-index.ts
```

It reads public release notes, open issue titles, fixed closed issue titles (with the release whose notes link their fix) and open and merged PR titles with `gh`, and rewrites `packages/inbox/feedbackSearch.data.json`. If `gh` fails or nothing comes back, the file stays as it is.

---

## Phase 3: Build

Run builds in dependency order:

```bash
bun run build:review    # 1. Code review editor (standalone Vite build)
bun run build:hook      # 2. Plan review + hook server (copies review's built HTML into hook dist)
bun run build:opencode  # 3. OpenCode plugin (copies built HTML from hook + review)
bun run build:dsh       # 4. DeepSeek Harness plugin (Node bundle; no HTML)
bun run build:cline     # 5. Cline plugin (Node bundle; no HTML)
bun run build:openclaw  # 6. OpenClaw plugin (Node bundle; no HTML)
bun run build:pi        # 7. Pi extension (chains review → hook → pi internally, safe to run after 1-2)
```

`build:pi` chains review and hook internally, so after steps 1-2 it only runs the pi-specific build.

Verify all builds succeed before proceeding.

### Pi Parity Gate

After builds pass, audit the Pi extension to ensure all server-side imports resolve in the published package. This catches missing files before they reach npm.

1. **Check imports vs `files` array.** Trace all local imports (starting with `./` or `../`) from `index.ts`, `server.ts`, `tool-scope.ts`, and every file in `server/`. Verify each target is covered by a pattern in the `files` array of `apps/pi-extension/package.json`.

2. **Check `vendor.sh` covers all shared/ai imports.** Every `../generated/*.js` import in the server files must have a corresponding entry in `vendor.sh`'s copy loops. If a new shared module or AI module was added to `packages/shared/` or `packages/ai/` and is imported by Pi's server code, it must be added to `vendor.sh`.

3. **Dry-run the pack.** Run `cd apps/pi-extension && bun pm pack --dry-run` and verify the output includes every file the server imports. Look specifically for any newly added files since the last release.

4. **Quick smoke test.** Confirm `generated/` contains all expected files after build, especially any new ones (e.g., a new shared module added in this release cycle).

If anything is missing, fix it before proceeding to Phase 4. Common fixes:
- Add the file to `vendor.sh`'s copy loop
- Add the file or directory to the `files` array in `package.json`
- Add an import path fix (Pi uses `../generated/` not `@plannotator/shared` or `@plannotator/ai`)

---

## Phase 4: Commit, Tag, and Release

Before the bump, check that the release takes nothing back that the owner said yes to (`<last>` is the last release tag):

```bash
plannotator inbox approvals check --range <last>..HEAD
```

It reads the Inbox's own record. Exit 3 names the yes and the lines gone. If the owner asked for the new version, record it (`plannotator inbox approvals link <new> --replaces <old>`); otherwise put the screen back, or show the owner before tagging. Any other failure, or no Inbox, does not stop a release.

1. **Commit the version bump:**
   ```
   chore: bump version to X.Y.Z
   ```
   Stage only the listed version-bumped files and `packages/inbox/feedbackSearch.data.json`. Do not stage the release notes file (it's untracked by design).

2. **Push the bump, then run the heavy run on main and wait for it.** A push to main runs only the light tier (Test's plan, Checks, the tree-wide lane and the tests the change affects; Security). Every heavy suite (Test in full, Inbox window e2e, Browser smoke, Windows, Inbox Pi, Inbox Claude Code, Inbox login session, DAST, Inbox speed) runs in one workflow, `heavy.yml`, on main every 3 hours, so start it on the bump commit by hand. Find the run by its commit and event, never with `--limit 1`: a new run takes a few seconds to appear, and the newest one listed may be an older run. Run this block as ONE shell command: shell variables do not carry over between separate shell calls. It prints `TAG_SHA=<sha>` only when the run passed; write that SHA down for step 3.
   ```bash
   git push origin main
   BUMP=$(git rev-parse HEAD)   # the bump commit you just pushed
   gh workflow run heavy.yml --ref main
   RUN=
   for i in $(seq 1 18); do
     sleep 10
     # a run of this dispatch is not finished yet; an older finished run on the same commit is not it
     RUN=$(gh run list --workflow heavy.yml --event workflow_dispatch --commit "$BUMP" --json databaseId,status --jq '[.[] | select(.status != "completed")][0].databaseId // empty')
     [ -n "$RUN" ] && break
   done
   if [ -z "$RUN" ]; then echo "no heavy run on $BUMP after 3 minutes: see the next point"; exit 1; fi
   echo "heavy run $RUN on $BUMP"
   gh run watch "$RUN" --exit-status && echo "GREEN: TAG_SHA=$BUMP" || echo "RED: heavy run $RUN failed; do not tag"
   ```
   - **No run on `$BUMP` after 3 minutes:** someone merged to main between your push and the dispatch, so the run is on a newer commit. List the latest ones with `gh run list --workflow heavy.yml --event workflow_dispatch --limit 5 --json databaseId,headSha,createdAt`, take the one created after your dispatch, and watch it (`gh run watch <id> --exit-status`). That commit contains the bump: when the run has passed, its `headSha` is `TAG_SHA`. Tag that `headSha`, never main's newer head. After a partial run (below), also check that everything from the red run to that `headSha` is still test files; if not, run the full heavy run.
   - **Do not tag** until the run's `Heavy CI (all green)` check has passed, or the partial re-run described below has passed. Tag exactly `TAG_SHA`, the commit that run passed on, even if main has moved on since.
   - **It failed, and the failure is flaky** (the job's log shows a known flaky spec, a runner or network error): rerun only the failed jobs with `gh run rerun <id> --failed`, then `gh run watch <id> --exit-status` again. A rerun that passes makes the run green on the same commit: `gh run view <id> --json headSha --jq .headSha` is `TAG_SHA`.
   - **`Inbox speed` failed:** this build's Inbox is clearly slower than the last release's, measured again before it said so. Its summary has the numbers; fix the slowdown, never rerun it until it passes (`scripts/inbox-perf/README.md`, "Against the last release").
   - **It failed for real:** its summary names the first failing job. Merge the fix to main, dispatch `heavy.yml` on main again, find that run by the new head commit (the loop above, with `BUMP=$(git rev-parse origin/main)` after `git fetch origin main`), and when it has passed, the commit it ran on is `TAG_SHA`. It contains the bump, so the release's version checks still pass.
   - **It failed for real in one lane (exactly one failed job), and the fix changes only test files** (the owner, asked on 2026-12-14 "When a full run fails in one lane and the fix touches only test files, may I re-run just that lane and release?", answered "Yes"): re-run only that lane's suite, not the whole run. Merge the fix to main, check that nothing else landed since the red run (`git diff --name-only --no-renames <red run's headSha> origin/main` lists only `*.test.ts`, `*.test.tsx` or `*.spec.ts` files; nothing under `scripts/` or `.github/`, no manifest or lockfile; a file under `tests/` also needs the full heavy run today, because some code may load files there at run time), then run the loop above with `BUMP=$(git rev-parse origin/main)` and the dispatch line `gh workflow run heavy.yml --ref main -f lanes="<the failed job, as the run names it, e.g. Test / Unit tests (unit-4)>"`. That partial run runs the whole suite of the named job; its check is `Heavy CI (partial run)`. When it has passed, its commit is `TAG_SHA`. The `heavy-gate` job accepts it only when all of these hold. The nearest earlier commit with a finished full heavy run on main is the base commit, and the newest such run on it failed in exactly that one job (no other job failed, was cancelled or skipped). Every heavy run on any commit from the base commit to `TAG_SHA` counts, on any branch or tag, full or partial, however old. None of those runs was cancelled. None has a failed job other than that one job, and none on `TAG_SHA` has a failed job at all. If one of them is still going, the gate waits for it. Every change since the base commit is a test file that no product code imports. A heavy run on `TAG_SHA`, on main or on the tag, passed every job of that suite. Two or more failed jobs, even in one suite, need the full heavy run. A typo in `lanes` leaves a failed pick job on that commit, and then only a full heavy run helps. A scheduled full run may start on that commit meanwhile: the gate waits for it, and any failure in it refuses. An old cancelled or red run on one of those commits also refuses. If the gate refuses, its log says why: run the full heavy run on the tag.
   - The release workflow enforces this: its `heavy-gate` job refuses to attest, release or publish unless a heavy run passed on the tagged commit, or the test-only re-run above passed on it. It waits up to an hour for a heavy run on that commit that is still going (for the test-only re-run, on any commit from the base commit to it). If the tag is on a commit with no green heavy run and main has moved on, run the heavy run on the tag itself: `gh workflow run heavy.yml --ref vX.Y.Z`. When its `Heavy CI (all green)` check has passed, choose "Re-run failed jobs" on the release run. The release's `test` job starts only after `heavy-gate` has ended (and skips when it failed), and skips its own full `bun test` when that heavy run was on main with only bump files changed since, or was a full run dispatched on the tag for exactly the tagged commit (scripts/release-test-reuse.ts).

   - **Have the relay proof run on `TAG_SHA`.** It checks the Apple push body byte for byte, the phone path end to end, the Muse page's steps and the Android push. It runs outside this repository, daily against main, so its daily run may not have seen `TAG_SHA`. The lead starts it by hand on `TAG_SHA`, and the tag waits until it is green.

3. **Create and push the tag** on the commit the green heavy run ran on:
   ```bash
   git tag vX.Y.Z <TAG_SHA>   # the SHA step 2 printed after GREEN
   git push origin vX.Y.Z
   ```
   The `v*` tag push triggers the release pipeline (`.github/workflows/release.yml`).

4. **The pipeline handles everything else:**
   - Runs tests
   - Cross-compiles binaries for 6 platforms (macOS ARM64/x64, Linux x64/ARM64, Windows x64/ARM64)
   - Compiles paste service binaries (same 6 platforms)
   - `sign-macos`: signs the four macOS binaries (CLI and paste, arm64 and x64) with Developer ID, hardened runtime and a secure timestamp, notarizes them, and replaces the `binaries` artifact and their `.sha256` before any smoke, scan, attestation or packing reads them. Does nothing while `MACOS_SIGNING` is not `true`: the binaries then ship as built (see macOS signing below)
   - Packs the npm packages (`@plannotator/opencode`, `@plannotator/pi-extension`, `@plannotator/dsh`, `@plannotator/cline`, `@plannotator/openclaw`) in a credential-free job, into the one artifact the security gate scans (`NPM_SUBJECTS` in `scripts/release-security/release-evidence.mjs`; `tests/release-gate-subjects.test.ts` fails when release.yml packs or publishes a tarball outside it)
   - Downloads pinned, checksum-verified Syft and Grype binaries; generates and schema-validates the release-wide CycloneDX SBOM after all shipped subjects exist
   - Forces the repository-owned, suppression-free Grype configuration, retries the official database update up to three times, requires a valid/active schema-v6 database no more than 120 hours old with no pending update, and preserves the machine-readable scan/database/policy evidence as a workflow artifact
   - Rejects every scanner-side ignored match, then blocks before any attestation or publication on CISA KEV or fixable Critical findings classified as shipped/runtime or unknown-applicability. High, development-only, and no-fix Critical findings are report-only but remain in the evidence
   - `viewer-pin-live`: requires guides.show (deployed for the same tag by `guides-show-deploy.yml`) to serve the guide viewer JS and CSS that the `build` and `npm-package` jobs pinned, retrying for about 5 minutes; `attest`, `release` and `npm-publish` wait for it, so a failure attests, releases and publishes nothing. Recovery: deploy guides.show on the tag (`gh workflow run guides-show-deploy.yml --ref vX.Y.Z`), then "Re-run failed jobs" on the release run
   - Generates SLSA build provenance attestations for all 12 binaries via `actions/attest-build-provenance` (signed through Sigstore, recorded in Rekor)
   - Uses the separate official `actions/attest` SBOM path to bind the CycloneDX predicate to all 12 binaries and the `@plannotator/opencode`, `@plannotator/pi-extension`, `@plannotator/dsh`, `@plannotator/cline` and `@plannotator/openclaw` tarballs through the same GitHub OIDC/Sigstore service. This is an inventory attestation, not a replacement for SLSA or npm provenance
   - Creates the GitHub Release with all binaries, SHA256 sidecars, the versioned CycloneDX SBOM, and its SHA256 sidecar attached
   - Publishes `@plannotator/opencode` and `@plannotator/pi-extension` to npm with provenance, then the gated `@plannotator/dsh` and `@plannotator/cline` tarballs, and `@plannotator/openclaw` last; the `@plannotator/dsh` and `@plannotator/openclaw` steps are allowed to fail until their trusted publishing is set up (a failure there shows as a warning; check it with `npm view`). Each step goes through `scripts/npm-publish-once.sh`: it skips a version npm already has and retries a Sigstore transparency log error (`TLOG_CREATE_ENTRY_ERROR`) once, after checking the version did not land anyway. So when `npm-publish` fails halfway, "Re-run failed jobs" finishes it: it skips what went out and publishes the rest with provenance

   **SBOM scope:** the public document is a release-wide Syft inventory of the monorepo's locked build inputs and dependencies. It is deliberately not described as exact binary runtime contents. Coverage testing found that Bun standalone executables hide bundled JavaScript dependency metadata from Syft. The OpenCode tarball is similarly opaque; the Pi tarball exposes only a partial view through nested package-lock files. The scope and limitations are also embedded in the CycloneDX metadata.

   **Exceptions:** there is no active production exception file. If a future release baseline needs one, do not add a loose ignore. Add a repository-reviewed OpenVEX document and explicitly wire it through `PLANNOTATOR_RELEASE_VEX`; each statement must match one exact package URL and vulnerability ID and carry `not_affected` status, an OpenVEX justification, impact statement, HTTPS evidence, owner, created date, and expiration date. The policy tests reject expired, malformed, broad, and nonmatching records.

   **Note on immutable releases:** The repo has GitHub Immutable Releases enabled, so once the `v*` tag is pushed and the release is created, the tag→commit and tag→asset bindings are permanent. You cannot delete and re-create a tag to "fix" a bad release — you must ship a new version. Release notes remain editable (see step 6), but everything else is locked.

5. **Monitor the pipeline:**
   Watch the release workflow run until it completes:
   ```bash
   gh run list --workflow=release.yml --limit=1
   gh run view <run-id> --log
   ```
   Verify:
   - All jobs pass, including `heavy-gate`, `release-security`, `viewer-pin-live`, `attest`, `release`, and `npm-publish`
   - `release-security-evidence` records the Syft/Grype versions, active database schema/build/checksum/update status, all Grype matches, and an `ACCEPT` policy decision
   - The GitHub Release was created with all binary artifacts, SHA256 sidecars, the versioned `plannotator-X.Y.Z-release-sbom.cdx.json`, and its `.sha256` sidecar
   - npm packages published successfully (check with `npm view @plannotator/opencode version`, `npm view @plannotator/dsh version`, `npm view @plannotator/cline version`, `npm view @plannotator/openclaw version` and `npm view @plannotator/pi-extension version`). If `npm-publish` failed, "Re-run failed jobs" before publishing anything by hand

   A pull request proves generation, schema/sentinel validation, database policy, Grype evaluation, least-privilege job wiring, and all report artifacts. GitHub OIDC issuance, publication to the artifact-attestation service, and final release-asset publication only run for a real eligible `v*` tag. For the first release after this control lands, complete this bounded tag-only verification before calling the rollout complete:

   Before tagging that first release, update the canonical Mintlify page at `https://docs.plannotator.ai/open-source/start/installation#pin-or-verify-a-release` with the SBOM scope/limitations, Grype policy, download/checksum commands, and both predicate-verification commands from the README. The legacy Astro files under `apps/marketing/src/content/docs/` are redirect-only/deprecated copies and are not the public documentation source. Confirm the live Mintlify page contains the material; do not let its publication lag the shipped control.

   ```bash
   tag=vX.Y.Z
   version="${tag#v}"
   gh release download "$tag" --pattern 'plannotator-linux-x64*' --pattern "plannotator-${version}-release-sbom.cdx.json*" --dir /tmp/plannotator-release-verify
   (cd /tmp/plannotator-release-verify && sha256sum --check plannotator-linux-x64.sha256)
   (cd /tmp/plannotator-release-verify && sha256sum --check "plannotator-${version}-release-sbom.cdx.json.sha256")

   gh attestation verify /tmp/plannotator-release-verify/plannotator-linux-x64 \
     --repo backnotprop/plannotator \
     --source-ref "refs/tags/$tag" \
     --signer-workflow backnotprop/plannotator/.github/workflows/release.yml \
     --predicate-type https://slsa.dev/provenance/v1

   gh attestation verify /tmp/plannotator-release-verify/plannotator-linux-x64 \
     --repo backnotprop/plannotator \
     --source-ref "refs/tags/$tag" \
     --signer-workflow backnotprop/plannotator/.github/workflows/release.yml \
     --predicate-type https://cyclonedx.org/bom
   ```

   Also extract the attested CycloneDX predicate with `gh attestation verify --format json --jq '.[0].verificationResult.statement.predicate'`, canonicalize both it and the downloaded release SBOM with `jq -S`, and `cmp` them. Verify one npm tarball subject the same way if you download the exact published tarball. Record any tag-only discrepancy as a release blocker and ship a new version rather than mutating an immutable release.

   If anything fails, investigate the logs and report to the user before retrying.

6. **Replace the release notes:**
   Once the release is live and verified, replace the auto-generated notes body with the drafted release notes:
   ```bash
   gh release edit vX.Y.Z --notes-file RELEASE_NOTES_v<VERSION>.md
   ```

### macOS signing

`sign-macos` in release.yml signs only when the repository variable `MACOS_SIGNING` is `true`, and only on main or a `v*` tag. Off, it does nothing on Linux and the binaries ship as built. On, it runs on a Mac in the `apple-signing` environment (main and `v*` only): `codesign --options runtime --timestamp` with `scripts/macos-signing/entitlements.plist` (Bun's JIT entitlements; without them hardened runtime turns the JIT off and JavaScript runs about 6 times slower), identifiers `ai.plannotator.cli` and `ai.plannotator.paste`, then one `xcrun notarytool submit --wait`. A bare binary cannot be stapled; macOS checks the ticket online. Turn it on with `gh variable set MACOS_SIGNING --body true --repo backnotprop/plannotator`, off with `gh variable delete MACOS_SIGNING --repo backnotprop/plannotator`.

The secrets, in the `apple-signing` environment and shared with `snapshots-sign-check.yml`:

| Secret | Value |
| --- | --- |
| `APPLE_DEVELOPER_ID_P12` | The Developer ID Application certificate and its private key as a .p12, base64 |
| `APPLE_DEVELOPER_ID_P12_PASSWORD` | That .p12's password |
| `APPLE_DEVELOPER_ID_IDENTITY` | The certificate's name, `Developer ID Application: <Name> (<Team ID>)` |
| `APPLE_NOTARY_KEY_P8` | The App Store Connect API key file `AuthKey_<KEY_ID>.p8`, base64 |
| `APPLE_NOTARY_KEY_ID` | That key's Key ID |
| `APPLE_NOTARY_ISSUER_ID` | The Issuer ID on the same App Store Connect page |

Setting them up for a new Apple account. Steps 2 and 4 need the owner's Apple account; an agent can do 1 and 3, and the owner sets the secrets:

1. `bash scripts/macos-signing/developer-id.sh csr` writes a private key and `developer-id.csr` to `~/plannotator-developer-id`.
2. The Account Holder, at developer.apple.com > Certificates > +, picks Developer ID Application (G2 Sub-CA), uploads `developer-id.csr` and downloads the `.cer`.
3. `bash scripts/macos-signing/developer-id.sh p12 <downloaded .cer>` checks the certificate matches the key, writes `developer-id.p12` and its password, and prints the `gh secret set` commands.
4. At App Store Connect > Users and Access > Integrations > App Store Connect API, create a Team key with Developer access. Note the Issuer ID and Key ID, and download `AuthKey_<KEY_ID>.p8` (it downloads once).
5. Run the six `gh secret set` commands from step 3, set `MACOS_SIGNING`, then `gh workflow run release.yml --ref main` (a dry run) signs and notarizes without releasing: check that `sign-macos` passed.

### Publishing by hand

The tag pipeline publishes only `@plannotator/opencode` and `@plannotator/pi-extension` (and `@plannotator/dsh`, `@plannotator/cline`, `@plannotator/openclaw` once their npm trusted publisher is set up; until then their publish step fails with E404). `@plannotator/core`, `@plannotator/diagrams`, `@plannotator/ui` and `@plannotator/references` are never published by CI.

The owner publishes all of these with one command, in their own terminal, from inside any clone on any branch, even one that does not contain the script:

```bash
git fetch origin && bash <(git show origin/main:scripts/publish-by-hand.sh)
```

Never type `npm publish` in a package folder: a folder can be at an old version. The script refuses unless the remote is github.com/backnotprop/plannotator (`--remote <name>` names another remote with that URL). It fetches it and builds in a fresh temporary checkout of origin's newest release tag `vX.Y.Z` (guides.show is deployed at release tags only, so the viewer that core pins there is live; `--ref` names another tag, branch or commit that origin has, such as `origin/main` once guides.show is deployed for it; dsh, cline and openclaw always come from origin's tag of their version, and go out without the pipeline's provenance and security gate until their trusted publisher is set up), skips what npm has, refuses a version lower than npm's, checks exact sibling pins, the guides.show viewer pin before core and `check:sibling-deps`, then publishes in order (core, diagrams, ui, references, dsh, cline, openclaw). npm asks for one browser check per package. The packages go out one right after the other, with no wait for npm to serve each; a failed publish does not stop the rest, except the packages that pin it exactly, which it skips; at the end it lists what did and did not go out and exits non-zero. It is safe to run again. `--dry-run` builds and checks everything and publishes nothing; agents run only `--dry-run`.

---

## Checklist

Before tagging, verify:
- [ ] All listed version files bumped consistently, `.github/plugin/marketplace.json` included (`bun run check:release-version` passes)
- [ ] `bun scripts/feedback-search-index.ts` run, and `packages/inbox/feedbackSearch.data.json` in the release commit
- [ ] The published-package floor guard is green (`bun test tests/published-package-floors.test.ts`), and no `engines.node`/`npm`/`opencode`/`vscode`/`bun`, `os`, `cpu`, `libc` or host peer was added or changed on a published package without an `ALLOWED` entry the owner signed off (`engines.vscode` is pinned at `^1.85.0`: a raise stops updates for Cursor, Windsurf and older VS Code). npm silently installs an older version for anyone whose runtime misses such a field: 0.28.32's Pi Node floor kept older-Node users on 0.28.31
- [ ] Sibling dependencies resolve: `bun run check:sibling-deps @plannotator/opencode @plannotator/pi-extension` passes (it reads npm). When `@plannotator/core` and `@plannotator/ui` ship, the owner runs `scripts/publish-by-hand.sh` (see "Publishing by hand"): it publishes core before ui and runs this check with every package going out; ui pins an exact core, and a ui published first fails to install with ETARGET
- [ ] Never `npm deprecate` the current `latest`: npm then picks the newest non-deprecated version for bare and range installs, so everyone silently stays behind. Ship a new version instead
- [ ] Never reuse a version number once its bump commit is on `main`, even if the tag or publish failed: Claude Code caches plugins by version string, so a second build under the same number never reaches users who fetched the first. Bump again
- [ ] Release notes drafted and reviewed
- [ ] `plannotator inbox approvals check --range <last>..HEAD` takes nothing back the owner did not ask for
- [ ] The notes start with a `### TL;DR` of 3 to 5 labelled lines, directly under "What's New in vX.Y.Z"
- [ ] `bun run build:review` succeeded
- [ ] `bun run build:hook` succeeded
- [ ] `bun run build:opencode` succeeded
- [ ] `bun run build:dsh` succeeded
- [ ] `bun run build:cline` succeeded
- [ ] `bun run build:openclaw` succeeded
- [ ] `bun run build:pi` succeeded (or pi-specific build step)
- [ ] Version bump committed
- [ ] `heavy.yml` dispatched on main (`gh workflow run heavy.yml --ref main`), its run found by commit (step 2), its `Heavy CI (all green)` check green (or, after a fix that changes only test files, the partial re-run of the one failed lane's suite green, step 2), and the tag on exactly the commit that run passed on (the release's `heavy-gate` job checks it again)
- [ ] Pi parity gate passed (imports, vendor.sh, dry-run pack)
- [ ] No stale build artifacts (clean builds, no cache issues — run `bun install` first if dependencies changed)
- [ ] The PR-safe `release-security` job generated a schema-valid, sentinel-complete SBOM and accepted the Grype policy with a fresh database
- [ ] No scanner binary, database, generated SBOM/report, credential, or `DO_NOT_COMMIT` content is staged
- [ ] For the first SBOM-enabled release, the canonical Mintlify install/verification page contains the README's SBOM scope, policy, checksum, SLSA, and CycloneDX commands (do not edit the deprecated Astro docs instead)
- [ ] If `scripts/install.sh` (or `install.ps1` / `install.cmd`) changed since the last release, ops copies the tag's three scripts to the install scripts bucket so `https://plannotator.ai/install.sh` serves the new copy (the owner's standing yes, 2026-12-19; the deploy role cannot write that bucket, so it takes the owner's AWS profile on this computer). The bucket keeps no old versions: download the three live files first. Then, from the tag (`git show vX.Y.Z:scripts/install.sh > …`), `aws s3 cp install.sh s3://plannotator-install-scripts/install.sh --content-type 'text/x-shellscript; charset=utf-8'`, the same for `install.ps1` and `install.cmd` with `--content-type 'text/plain; charset=utf-8'`, then `aws cloudfront create-invalidation --distribution-id E284ON0A27O2H6 --paths /install.sh /install.ps1 /install.cmd`, and check that each served file's md5 equals the tag's. Safe updates (from 0.28.33) depend on it: an update checks the binary against the checksums Plannotator fetched only when plannotator.ai serves an `install.sh` that reads `PLANNOTATOR_EXPECTED_SHA256`. Until it does, updates still work exactly as before (an older script ignores the variable), but without that check. Confirm with `curl -fsSL https://plannotator.ai/install.sh | grep -c PLANNOTATOR_EXPECTED_SHA256` (non-zero).
- [ ] If `USAGE_SCHEMA_VERSIONS` in `packages/core/usage-metrics.ts` changed since the last release, the telemetry Worker is deployed from main before the tag is pushed (owner only: `apps/telemetry/README.md`, "Report versions" and "To deploy"). A Worker that does not know the new version answers `400`, and the Inbox's usage reports wait (at most 7 days) until it is deployed.
- [ ] The release publishes `plannotator-darwin-arm64.sha256`, `plannotator-darwin-x64.sha256`, `plannotator-linux-arm64.sha256` and `plannotator-linux-x64.sha256` under exactly these names, with the binaries. Never rename, merge (for example into one `checksums.txt`), drop or delay them: every binary from 0.28.33 on downloads these names before it updates, and fails to update without its own (`packages/server/update-prepare.ts` `candidateAssets`; guarded by `update-prepare.test.ts`).

After tagging, verify:
- [ ] Release workflow completed with `heavy-gate`, `release-security`, `viewer-pin-live`, `attest`, `release`, and `npm-publish` green (if `viewer-pin-live` failed: deploy guides.show on the tag, then "Re-run failed jobs")
- [ ] GitHub Release created with all binaries, sidecars, SBOM, and SBOM sidecar
- [ ] One native binary passes both the explicit SLSA and CycloneDX predicate checks pinned to the tag and signer workflow
- [ ] Downloaded SBOM checksum passes and canonical JSON matches the attested predicate
- [ ] `release-security-evidence` shows a fresh/active database and an accepted policy decision
- [ ] npm packages published at correct version
- [ ] npm trusted-publishing provenance remains visible for both packages
- [ ] Release notes replaced via `gh release edit`
