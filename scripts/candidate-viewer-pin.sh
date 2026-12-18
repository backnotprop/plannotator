#!/usr/bin/env bash
# The guide viewer a candidate pins (.github/workflows/candidate.yml). Exported and shared guides load the pinned
# viewer files from guides.show, which publishes them on release tags only (guides-show-deploy.yml), never for a
# candidate. So: this commit's viewer when guides.show already serves its files (the viewer has not changed since a
# release), else the latest release's viewer, built from that release's tag (release.yml's viewer-pin-live proved
# guides.show serves it). Either way a candidate's guides open.
#   bash scripts/candidate-viewer-pin.sh <owner/repo>
set -euo pipefail
repo="$1"
base="https://guides.show/v1"
live() { curl -fsSI --max-time 20 "$base/$1" > /dev/null; }
pinned() { jq -r ".$1" apps/guides-show/dist/viewer/manifest.json; }

bun run build:viewer-pin
if live "$(pinned js)" && live "$(pinned css)"; then
  echo "guides.show serves this commit's viewer ($(pinned js)): pinned"
  exit 0
fi
# The release page's redirect, as install.sh reads it (no API rate limit).
tag=$(curl -fsSL -o /dev/null -w '%{url_effective}' --max-time 30 "https://github.com/$repo/releases/latest" | sed 's|.*/tag/||')
[[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "no latest release tag ($tag)" >&2; exit 1; }
echo "guides.show does not serve this commit's viewer ($(pinned js)): pinning $tag's"
dir="$(mktemp -d)/viewer-release"
git clone --quiet --depth 1 --branch "$tag" "https://github.com/$repo.git" "$dir"
(cd "$dir" && bun install --frozen-lockfile > /dev/null && bun run build:viewer-pin > /dev/null)
js=$(jq -r .js "$dir/apps/guides-show/dist/viewer/manifest.json")
css=$(jq -r .css "$dir/apps/guides-show/dist/viewer/manifest.json")
live "$js" && live "$css" || { echo "guides.show does not serve $tag's viewer ($js) either" >&2; exit 1; }
cp "$dir/packages/core/guide-viewer-manifest.ts" packages/core/guide-viewer-manifest.ts
echo "pinned $tag's viewer ($js)"
