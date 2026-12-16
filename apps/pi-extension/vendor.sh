#!/usr/bin/env bash
# Vendor shared modules into generated/ for Pi extension.
# Single source of truth — used by both `npm run build` and CI test workflow.
set -euo pipefail
cd "$(dirname "$0")"

rm -rf generated
# The viewer pin is generated, not committed: make sure one exists (a no-op
# when it does; a checkout that skipped `bun install` gets the fallback pin).
bun ../guides-show/build/sync-manifest.ts --if-missing
mkdir -p generated generated/ai/providers

# Modules that MOVED to @plannotator/core — vendor the real impl from core.
for f in feedback-templates project diff-type file-kind review-prompt guide-prompt favicon favicon-style forge-refs code-file annotatable annotation-threads diagram-anchor image-region html-anchor markdown-structure question-block question-scenarios question-details text-cut inline-markdown server-session external-annotation agent-jobs agent-switch source-save open-in-apps diff-paths diff-files guide guide-notes guide-format guide-viewer-manifest compress crypto package-changes package-changes-npm forge-ref-card forge-profile-card linear-ref-card problem problem-words theme-file pierre-long-lines usage-metrics html-diff artifact-action frame-guard; do
  src="../../packages/core/$f.ts"
  printf '// @generated — DO NOT EDIT. Source: packages/core/%s.ts\n' "$f" | cat - "$src" > "generated/$f.ts"
done

# Node-bound shared modules that now import types from @plannotator/core/*-types —
# vendor from shared, rewrite the bare core specifier to the flat relative path.
for f in config storage workspace-status; do
  src="../../packages/shared/$f.ts"
  printf '// @generated — DO NOT EDIT. Source: packages/shared/%s.ts\n' "$f" | cat - "$src" \
    | sed "s|from ['\"]@plannotator/core/\\([^'\"]*\\)-types['\"]|from './\\1-types.ts'|g" \
    > "generated/$f.ts"
done

# Extracted type files those node-bound modules now depend on — vendor from core.
for f in config-types storage-types workspace-status-types; do
  src="../../packages/core/$f.ts"
  printf '// @generated — DO NOT EDIT. Source: packages/core/%s.ts\n' "$f" | cat - "$src" > "generated/$f.ts"
done

# Everything else in the original flat list stays sourced from packages/shared.
for f in child-env cli-lookup codex-cli annotate-bundle plannotator-tool prompts review-core repo-files repo-files-node review-file-filter fuzzy-path review-image review-lfs review-markdown-image review-progress generated-files feedback-archive cli-pagination jj-core gitbutler-core vcs-core review-args advertised-url review-open-state draft review-draft annotate-draft annotate-history annotate-live-version annotate-vscode-diff pr-types pr-context-live pr-artifact-document pr-marked pr-gitlab-versions pr-provider pr-stack pr-gitlab-stack pr-github pr-github-account pr-gitlab pr-gitlab-file-threads pr-bitbucket pr-forgejo checklist integrations-common notion repo reference-common markdown-extensions resolve-file doc-resolve file-browser-watch-core file-browser-files annotate-reference-roots-node worktree worktree-pool html-to-markdown html-assets html-assets-node byte-range open-in-locate app-html packed-app diagram-engine-assets sem-diff-assets url-to-markdown annotate-args annotate-target at-reference review-workspace-node review-workspace pfm-reminder improvement-hooks code-nav repo-file data-dir semantic-diff-types call-flow-types call-flow-languages call-flow-pack-locks call-flow-install-lock call-flow call-flow-install single-flight source-save-node review-profiles guide-store review-guide-open guide-instructions-store commit-avatars commit-history port-range annotate-client-lease annotate-decision archive-mode tailscale live-proxy-port plannotator-server-marker plannotator-ports live-proxy-core live-probe live-proxy-node loopback-host loopback-proxy tailnet-audience this-machine-reader reference-reader host-control request-origin request-host path-segment local-image update-check system-trusted-ca daily-ping usage-report star-ask launch-switch browser-intent agent-program package-metadata package-changes-service ref-cards ref-cards-node profile-cards review-live review-agent-gone review-agent-gone-words skill-sources sem-diff-opinion sem-diff-openai tool-state theme-files linear-cards presenter; do
  src="../../packages/shared/$f.ts"
  # Shared modules that import browser-safe siblings from @plannotator/core
  # (e.g. guide-store → core/guide-format): generated/ is flat and vendors the
  # same core module names, so the bare specifier maps to a flat relative path.
  printf '// @generated — DO NOT EDIT. Source: packages/shared/%s.ts\n' "$f" | cat - "$src" \
    | sed "s|from ['\"]@plannotator/core/\\([^'\"]*\\)['\"]|from './\\1.ts'|g" \
    > "generated/$f.ts"
done

printf '// @generated — DO NOT EDIT. Source: packages/shared/review-approval.ts\n' | cat - ../../packages/shared/review-approval.ts > generated/review-approval.ts

# Power Up's provider calls (sem-diff-opinion imports the engine's opinions and its Candidate type).
sem_jiff=node_modules/@plannotator/sem-jiff/src
printf '// @generated — DO NOT EDIT. Source: @plannotator/sem-jiff src/candidate.ts\n' | cat - "$sem_jiff/candidate.ts" > generated/sem-diff-candidate.ts
printf '// @generated — DO NOT EDIT. Source: @plannotator/sem-jiff src/opinions.ts\n' | cat - "$sem_jiff/opinions.ts" \
  | sed "s|from ['\"]\./candidate\.ts['\"]|from './sem-diff-candidate.ts'|g" > generated/sem-diff-opinions.ts
printf '// @generated — DO NOT EDIT. Source: @plannotator/sem-jiff src/grammars.ts\n' | cat - "$sem_jiff/grammars.ts" > generated/sem-diff-grammars.ts
sed -i.bak -e "s|from ['\"]@plannotator/sem-jiff/opinions['\"]|from './sem-diff-opinions.ts'|g" -e "s|from ['\"]@plannotator/sem-jiff/candidate['\"]|from './sem-diff-candidate.ts'|g" generated/sem-diff-opinion.ts generated/sem-diff-openai.ts && rm -f generated/sem-diff-opinion.ts.bak generated/sem-diff-openai.ts.bak
sed -i.bak -e "s|from ['\"]@plannotator/sem-jiff/grammars['\"]|from './sem-diff-grammars.ts'|g" generated/sem-diff-assets.ts && rm -f generated/sem-diff-assets.ts.bak

# The Plannotator Inbox connection (plannotator_inbox and the reply wake):
# the pure contract and the node-runtime link the OpenCode plugin uses too.
# agent-link imports ./connection, ../loopback-proxy (vendored flat above) and
# node: modules, so the folder keeps its own relative imports. tailnet (the serve header names, for
# tailnet-audience and so this-machine-reader) imports ../tailscale.
# pi-session-claim (which process runs a Pi session) imports node: only.
# turned-on (whether the person turned the Inbox on here) imports ./connection and node:.
# session-off imports ./session-start-off, which imports ./connection.
mkdir -p generated/inbox
for f in connection agent-link tailnet pi-session-claim turned-on session-off session-start-off; do
  src="../../packages/shared/inbox/$f.ts"
  printf '// @generated — DO NOT EDIT. Source: packages/shared/inbox/%s.ts\n' "$f" | cat - "$src" > "generated/inbox/$f.ts"
done

# call-flow.ts imports the repository-owned npm manifest and lock that are
# written into the managed runtime. Keep those verified install inputs beside
# the vendored module so raw-TS Pi distributions use the identical bytes.
mkdir -p generated/call-flow-runtime
cp ../../packages/shared/call-flow-runtime/package.json generated/call-flow-runtime/package.json
cp ../../packages/shared/call-flow-runtime/package-lock.json generated/call-flow-runtime/package-lock.json
rm -rf generated/call-flow-runtime/packs
cp -R ../../packages/shared/call-flow-runtime/packs generated/call-flow-runtime/packs

# Vendor review agent modules from packages/server/ — rewrite imports for generated/ layout
for f in agent-review-message codex-review claude-review review-findings marker-review acp-review path-utils review-skill-loader skill-dirs plugin-skill-reads plugin-skills plugin-skills-codex plugin-skills-extensions plugin-skills-opencode agent-files; do
  src="../../packages/server/$f.ts"
  printf '// @generated — DO NOT EDIT. Source: packages/server/%s.ts\n' "$f" | cat - "$src" \
    | sed 's|from "@plannotator/acp-client/client"|from "./acp-client/client.ts"|' \
    | sed 's|from "./vcs"|from "./review-core.ts"|' \
    | sed 's|from "./pr"|from "./pr-provider.ts"|' \
    | sed 's|from "./path-utils"|from "./path-utils.ts"|' \
    | sed 's|from "./review-skill-loader"|from "./review-skill-loader.ts"|' \
    | sed 's|from "./skill-dirs"|from "./skill-dirs.ts"|' \
    | sed 's|from "@plannotator/shared/skill-sources"|from "./skill-sources.ts"|' \
    | sed 's|from "./plugin-skills"|from "./plugin-skills.ts"|' \
    | sed 's|from "./plugin-skill-reads"|from "./plugin-skill-reads.ts"|' \
    | sed 's|from "./plugin-skills-\([a-z]*\)"|from "./plugin-skills-\1.ts"|' \
    | sed 's|from "./agent-files"|from "./agent-files.ts"|' \
    | sed 's|from "@plannotator/shared/review-workspace"|from "./review-workspace.ts"|' \
    | sed 's|from "@plannotator/shared/review-profiles"|from "./review-profiles.ts"|' \
    | sed 's|from "@plannotator/shared/agent-program"|from "./agent-program.ts"|' \
    | sed 's|from "@plannotator/shared/external-annotation"|from "./external-annotation.ts"|' \
    | sed 's|from "@plannotator/shared/data-dir"|from "./data-dir.ts"|' \
    | sed 's|from "@plannotator/shared/review-prompt"|from "./review-prompt.ts"|' \
    | sed 's|from "@plannotator/ai/providers/ask-ai-env"|from "./ai/providers/ask-ai-env.ts"|' \
    > "generated/$f.ts"
done

# Plannotator's ACP client (packages/acp-client), which acp-review.ts drives
# Antigravity's review with (`agy acp`). Its relative imports stay in the folder.
mkdir -p generated/acp-client
for f in client which spawn-plan; do
  printf '// @generated — DO NOT EDIT. Source: packages/acp-client/%s.ts\n' "$f" | cat - "../../packages/acp-client/$f.ts" > "generated/acp-client/$f.ts"
done

# guide-review lives in packages/server/guide/ — parent-relative and
# shared-package imports map to the flat generated/ layout, plus its own
# marker-review import (guide's marker-engine support reuses marker-review.ts's
# nonce/extraction primitives, same as review.ts does).
for f in guide-review; do
  src="../../packages/server/guide/$f.ts"
  printf '// @generated — DO NOT EDIT. Source: packages/server/guide/%s.ts\n' "$f" | cat - "$src" \
    | sed 's|from "\.\./vcs"|from "./review-core.ts"|' \
    | sed 's|from "\.\./pr"|from "./pr-provider.ts"|' \
    | sed 's|from "\.\./agent-review-message"|from "./agent-review-message.ts"|' \
    | sed 's|from "\.\./marker-review"|from "./marker-review.ts"|' \
    | sed 's|from "\.\./claude-review"|from "./claude-review.ts"|' \
    | sed 's|from "\.\./config"|from "./config.ts"|' \
    | sed 's|from "@plannotator/shared/guide"|from "./guide.ts"|' \
    | sed 's|from "@plannotator/shared/guide-format"|from "./guide-format.ts"|' \
    | sed 's|from "@plannotator/shared/data-dir"|from "./data-dir.ts"|' \
    | sed 's|from "@plannotator/shared/guide-prompt"|from "./guide-prompt.ts"|' \
    | sed 's|from "@plannotator/ai/providers/ask-ai-env"|from "./ai/providers/ask-ai-env.ts"|' \
    > "generated/$f.ts"
done

# guide-share lives in packages/server/guide/ too — the producer half of the
# guide share hosting contract. Pure Web-API code (fetch, CompressionStream,
# crypto.subtle) over the shared compress/crypto/guide-format modules, all of
# which are vendored flat above.
for f in guide-share; do
  src="../../packages/server/guide/$f.ts"
  printf '// @generated — DO NOT EDIT. Source: packages/server/guide/%s.ts\n' "$f" | cat - "$src" \
    | sed 's|from "@plannotator/shared/compress"|from "./compress.ts"|' \
    | sed 's|from "@plannotator/shared/crypto"|from "./crypto.ts"|' \
    | sed 's|from "@plannotator/shared/guide-format"|from "./guide-format.ts"|' \
    > "generated/$f.ts"
done

# Live-app bridge sources from packages/ui — dependency-free string constants
# (BRIDGE_SCRIPT, LIVE_BRIDGE_BOOTSTRAP, ANNOTATION_HIGHLIGHT_CSS) the annotate
# command composes into the proxy-served bridge body for live app sessions.
printf '// @generated — DO NOT EDIT. Source: packages/ui/components/html-viewer/bridge-script.ts\n' \
  | cat - "../../packages/ui/components/html-viewer/bridge-script.ts" > "generated/bridge-script.ts"
# bridge-script.ts imports the sandbox shim (a dependency-free string constant too).
printf '// @generated — DO NOT EDIT. Source: packages/ui/components/html-viewer/sandboxShim.ts\n' \
  | cat - "../../packages/ui/components/html-viewer/sandboxShim.ts" > "generated/sandboxShim.ts"
# ...and the link guard (its script lives in core's frame-guard, vendored above).
printf '// @generated — DO NOT EDIT. Source: packages/ui/components/html-viewer/linkGuard.ts\n' \
  | cat - "../../packages/ui/components/html-viewer/linkGuard.ts" \
  | sed "s|from ['\"]@plannotator/core/frame-guard['\"]|from './frame-guard'|g" > "generated/linkGuard.ts"

# Vendor the moved AI context types and the model catalog from core into generated/ai/.
for f in ai-context model-catalog model-fallbacks child-input; do
  printf '// @generated — DO NOT EDIT. Source: packages/core/%s.ts\n' "$f" \
    | cat - "../../packages/core/$f.ts" > "generated/ai/$f.ts"
done

for f in index types provider session-manager endpoints context base-session session-bridge session-bridge-pull session-bridge-pull-client; do
  src="../../packages/ai/$f.ts"
  printf '// @generated — DO NOT EDIT. Source: packages/ai/%s.ts\n' "$f" | cat - "$src" \
    | sed -e "s|from ['\"]@plannotator/core/ai-context['\"]|from './ai-context.ts'|g" \
          -e "s|from ['\"]@plannotator/core/model-catalog['\"]|from './model-catalog.ts'|g" \
    > "generated/ai/$f.ts"
done

for f in claude-agent-sdk codex-app-server opencode-sdk opencode-v2 command-path child-io ask-ai-env pi-sdk pi-sdk-node pi-events pi-version qwen-sdk qwen-events; do
  src="../../packages/ai/providers/$f.ts"
  printf '// @generated — DO NOT EDIT. Source: packages/ai/providers/%s.ts\n' "$f" | cat - "$src" \
    | sed -e "s|from ['\"]@plannotator/core/model-catalog['\"]|from '../model-catalog.ts'|g" \
          -e "s|from ['\"]@plannotator/core/child-input['\"]|from '../child-input.ts'|g" \
    > "generated/ai/providers/$f.ts"
done

# ---------------------------------------------------------------------------
# Normalize vendored specifiers to the dialect this package actually runs in.
#
# The Pi extension is distributed and executed as raw TypeScript through jiti
# (and Bun in tests). A relative "./x.js" specifier names a file that never
# exists here, so jiti reaches it only through a slow last-resort fallback
# (~2ms per import, ~30ms across the eager graph); extensionless imports still
# require probing. Exact ".ts" paths avoid both and satisfy native Node's
# TypeScript resolver, which remaps neither form. Bare specifiers (node:*, npm
# packages) are untouched. This also covers verbatim-copied files whose sources
# use either house style, and any future rule in either style.
find generated -name '*.ts' | while read -r f; do
  sed -E \
    -e "s|(from[[:space:]]+['\"])(\.\.?/[^'\"]+)\.js(['\"])|\1\2.ts\3|g" \
    -e "s|(import[[:space:]]*\(['\"])(\.\.?/[^'\"]+)\.js(['\"])|\1\2.ts\3|g" \
    -e "s|(import[[:space:]]+['\"])(\.\.?/[^'\"]+)\.js(['\"])|\1\2.ts\3|g" \
    -e "s|(from[[:space:]]+['\"])(\.\.?/([^'\"/]+/)*[^'\"/.]+)(['\"])|\1\2.ts\4|g" \
    -e "s|(import[[:space:]]*\(['\"])(\.\.?/([^'\"/]+/)*[^'\"/.]+)(['\"])|\1\2.ts\4|g" \
    -e "s|(import[[:space:]]+['\"])(\.\.?/([^'\"/]+/)*[^'\"/.]+)(['\"])|\1\2.ts\4|g" \
    "$f" > "$f.tmp" && mv "$f.tmp" "$f"
done

# ---------------------------------------------------------------------------
# Vendor the plannotator knowledge skill. Without this, a Pi user gets the
# extension but none of the CLI reference the other hosts ship as a skill.
# bundled-skill.ts offers it to Pi from `resources_discover`, and only when no
# other plannotator skill is loaded (the CLI installer's ~/.agents/skills copy
# wins), so the two install paths never collide (#1642).
#
# Deliberately NOT given the `// @generated` header the .ts files above carry:
# a SKILL.md must open with its YAML frontmatter on line 1, and any prepended
# comment makes the skill unparseable to every loader that reads it. The copy
# is kept honest the same way plannotator.html and call-flow-runtime/ are —
# it is gitignored, so the only copy that can ever exist is this one.
#
# The copy is user-invoked only (`disable-model-invocation: true`, added to its
# frontmatter here; the source stays model-invocable for the hosts whose
# installer asks the user, #1377). An npm-only Pi install never answered that
# question, so the #842 promise holds: no Plannotator skill in Pi's system
# prompt unless the user chose it. `/skill:plannotator` still loads it, and the
# `plannotator` tool's own description is what the model sees.
rm -rf skills
mkdir -p skills
cp -R ../skills/core/plannotator skills/plannotator
mkdir -p skills/diagram
cp ../skills/core/diagram/SKILL.md skills/diagram/SKILL.md
awk 'NR == 1 && $0 != "---" { exit 1 } NR == 2 && $0 !~ /^name: / { exit 1 } { print } NR == 2 { print "disable-model-invocation: true" }' \
  ../skills/core/plannotator/SKILL.md > skills/plannotator/SKILL.md
