#!/usr/bin/env bash
# Publishes one npm tarball so that the release job can be re-run:
#   scripts/npm-publish-once.sh ./npm-packages/x.tgz --ignore-scripts --provenance --access public
# A version npm already has is skipped. A transparency log error from npm's
# provenance signing (Sigstore, transient) is retried once, after checking
# that the version did not land anyway. Any other failure fails the step.
# NPM names the npm command (tests stub it).
set -euo pipefail

npm_cmd=${NPM:-npm}
tarball=$1
spec=$(tar -xzOf "$tarball" package/package.json | node -e \
	'const p = JSON.parse(require("fs").readFileSync(0, "utf8")); console.log(p.name + "@" + p.version)')
version=${spec##*@}

# Exit 0 when npm has $spec, 1 when it does not; anything else stops the script.
on_npm() {
	local out
	if out=$("$npm_cmd" view "$spec" version 2>&1); then
		grep -qxF "$version" <<<"$out"
		return
	fi
	if [[ $out == *E404* ]]; then return 1; fi
	printf '%s\n' "$out" >&2
	echo "::error::Could not ask npm whether it has $spec; not publishing." >&2
	exit 1
}

if on_npm; then
	echo "npm already has $spec: skipping."
	exit 0
fi

for attempt in 1 2; do
	if out=$("$npm_cmd" publish "$@" 2>&1); then
		printf '%s\n' "$out"
		echo "Published $spec."
		exit 0
	fi
	printf '%s\n' "$out" >&2
	if [[ $attempt == 2 || $out != *TLOG_CREATE_ENTRY_ERROR* ]]; then exit 1; fi
	echo "Transparency log error; checking whether $spec landed anyway."
	sleep 5
	if on_npm; then
		echo "npm has $spec after all: done."
		exit 0
	fi
	echo "Not on npm; publishing $spec once more."
done
