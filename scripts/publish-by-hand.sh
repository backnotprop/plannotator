#!/usr/bin/env bash
# Publish the npm packages the release pipeline does not publish by itself.
#
# Start it from inside any clone of backnotprop/plannotator, on any branch, even
# one that does not have this script:
#
#   git fetch origin && bash <(git show origin/main:scripts/publish-by-hand.sh)
#
# Options (after the command): --dry-run, --ref <tag-or-sha>, --only <pkg>,
# --remote <name>. See usage below.
#
# It never uses the files of the folder it was started from: it fetches origin
# and builds in a fresh temporary checkout of the named commit, which it removes
# at the end. A version npm already has is skipped, so it is safe to run again.
# Publishing needs your own terminal: npm asks you to confirm each publish in the
# browser (your security key). Anywhere else (no terminal, CI, an agent) it only
# prints what it would publish.
#
# Order and sources (see .agents/skills/release/SKILL.md, "Publishing by hand"):
#   core, diagrams, ui, references   from the chosen commit (default: origin's newest
#                                    release tag vX.Y.Z, the one guides.show is deployed for)
#   dsh, cline, openclaw             from the release tag v<their version>: release.yml
#                                    packs them, but its publish fails until their npm
#                                    trusted publisher is set up.
set -eu

# name|folder|source ("ref": the chosen commit; "tag": the release tag of its version)
PACKAGES='@plannotator/core|packages/core|ref
@plannotator/diagrams|packages/diagrams|ref
@plannotator/ui|packages/ui|ref
@plannotator/references|packages/references|ref
@plannotator/dsh|apps/dsh-plugin|tag
@plannotator/cline|apps/cline-plugin|tag
@plannotator/openclaw|apps/openclaw-plugin|tag'

VIEWER_BASE="${PUBLISH_BY_HAND_VIEWER_BASE:-https://guides.show/v1/}"
WAIT_SECONDS="${PUBLISH_BY_HAND_WAIT_SECONDS:-120}"

START='git fetch origin && bash <(git show origin/main:scripts/publish-by-hand.sh)'

usage() {
	cat <<EOF
Publish the npm packages the release pipeline does not publish by itself.
Run it from inside any clone of backnotprop/plannotator (any branch):

  $START
  $START --dry-run

  --dry-run          build, pack and check everything; publish nothing
  --ref <ref>        a tag, branch (main) or commit on origin (default: its newest release tag vX.Y.Z)
  --only <pkg>       one package (ui, @plannotator/ui, ...)
  --remote <name>    the remote that points to github.com/backnotprop/plannotator (default origin)
EOF
}

DRY_RUN=0
REF=""
ONLY=""
REMOTE=origin
while [ $# -gt 0 ]; do
	case "$1" in
		--dry-run) DRY_RUN=1 ;;
		--remote) [ $# -ge 2 ] || { echo "--remote needs a remote name" >&2; exit 2; }; REMOTE="$2"; shift ;;
		--remote=*) REMOTE="${1#--remote=}" ;;
		--ref) [ $# -ge 2 ] || { echo "--ref needs a tag or sha" >&2; exit 2; }; REF="$2"; shift ;;
		--ref=*) REF="${1#--ref=}" ;;
		--only) [ $# -ge 2 ] || { echo "--only needs a package name" >&2; exit 2; }; ONLY="$2"; shift ;;
		--only=*) ONLY="${1#--only=}" ;;
		-h|--help) usage; exit 0 ;;
		*) echo "unknown option: $1" >&2; usage >&2; exit 2 ;;
	esac
	shift
done
case "$ONLY" in ""|@*) ;; *) ONLY="@plannotator/$ONLY" ;; esac
if [ -n "$ONLY" ] && ! printf '%s\n' "$PACKAGES" | grep -q "^$ONLY|"; then
	echo "--only: $ONLY is not one of the packages published by hand:" >&2
	printf '%s\n' "$PACKAGES" | cut -d'|' -f1 | sed 's/^/  /' >&2
	exit 2
fi

for tool in git bun npm node tar curl; do
	command -v "$tool" >/dev/null 2>&1 || { echo "needs $tool on PATH" >&2; exit 1; }
done

# The clone is the current folder (the script may come from `bash <(git show ...)`).
# Only its .git is used: its working files, branch and changes are never read.
REPO=$(git rev-parse --show-toplevel 2>/dev/null) || {
	echo "Run this from inside a clone of backnotprop/plannotator (any branch):" >&2
	echo "  $START" >&2
	exit 1
}

# Publish only what github.com/backnotprop/plannotator has, never a fork's code.
URL=$(git -C "$REPO" config --get "remote.$REMOTE.url" 2>/dev/null) || {
	echo "This clone has no remote named $REMOTE. Name the one for github.com/backnotprop/plannotator with --remote <name>." >&2
	exit 1
}
case "$URL" in
	https://github.com/backnotprop/plannotator|https://github.com/backnotprop/plannotator.git|https://github.com/backnotprop/plannotator/) ;;
	git@github.com:backnotprop/plannotator|git@github.com:backnotprop/plannotator.git) ;;
	ssh://git@github.com/backnotprop/plannotator|ssh://git@github.com/backnotprop/plannotator.git) ;;
	*)
		echo "Not publishing: remote $REMOTE is $URL, not github.com/backnotprop/plannotator." >&2
		echo "Use --remote <name> for the remote that points there." >&2
		exit 1
		;;
esac

TMP=$(mktemp -d "${TMPDIR:-/tmp}/plannotator-publish.XXXXXX")
cleanup() {
	# Only this run's own worktrees and temporary folder.
	if [ -f "$TMP/worktrees" ]; then
		while IFS= read -r wt; do
			git -C "$REPO" worktree remove --force "$wt" >/dev/null 2>&1 || true
		done < "$TMP/worktrees"
	fi
	case "$TMP" in */plannotator-publish.??????) rm -rf -- "$TMP" ;; esac
}
trap cleanup EXIT
trap 'exit 130' INT TERM

say() { printf '%s\n' "$*"; }

# --- 1. What to publish, read from the commit (no checkout needed yet) ------
say "Fetching $REMOTE ($URL)..."
git -C "$REPO" fetch --quiet --tags "$REMOTE"
# The tags origin has (tag<TAB>commit), read from origin itself: a tag that exists
# only in this clone is never used.
git -C "$REPO" ls-remote --tags "$REMOTE" | awk -F'\t' '
	{ n = $2; sub(/^refs\/tags\//, "", n)
	  if (n ~ /\^\{\}$/) { sub(/\^\{\}$/, "", n); peeled[n] = $1 } else { plain[n] = $1 } }
	END { for (n in plain) print n "\t" ((n in peeled) ? peeled[n] : plain[n]) }' > "$TMP/origin-tags.tsv"
origin_tag() { awk -F'\t' -v t="$1" '$1 == t { print $2 }' "$TMP/origin-tags.tsv"; }

refuse_ref() {
	echo "Not publishing: --ref $REF is not a tag, branch or pushed commit on $REMOTE." >&2
	exit 1
}
USER_REF="$REF"
if [ -z "$REF" ]; then
	# Default: origin's newest release tag. guides.show is deployed at release tags only,
	# so the guide viewer a core built there pins is live; main's may not be yet.
	REF=$(cut -f1 "$TMP/origin-tags.tsv" | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | sort -t. -k1.2,1n -k2,2n -k3,3n | tail -1)
	[ -n "$REF" ] || { echo "$REMOTE has no release tag vX.Y.Z; name a ref with --ref" >&2; exit 1; }
	SPEC="$REF (the newest release tag on $REMOTE)"
	SHA=$(origin_tag "$REF")
	git -C "$REPO" cat-file -e "$SHA^{commit}" 2>/dev/null || { echo "could not read $REF after fetching $REMOTE" >&2; exit 1; }
else
	SPEC="$REF"
	REF_TAG="${REF#refs/tags/}"
	REF_BRANCH="${REF#"$REMOTE"/}"
	SHA=$(origin_tag "$REF_TAG")
	if [ -n "$SHA" ]; then
		git -C "$REPO" cat-file -e "$SHA^{commit}" 2>/dev/null || refuse_ref
	elif [ "$REF_BRANCH" != HEAD ] && SHA=$(git -C "$REPO" rev-parse --verify --quiet "refs/remotes/$REMOTE/$REF_BRANCH^{commit}"); then
		:
	elif printf '%s' "$REF" | grep -Eq '^[0-9a-f]{7,40}$' && SHA=$(git -C "$REPO" rev-parse --verify --quiet "$REF^{commit}"); then
		# A commit counts only when a branch on the remote contains it, or a tag there names it.
		if [ -z "$(git -C "$REPO" for-each-ref --count=1 --contains "$SHA" "refs/remotes/$REMOTE/")" ] &&
			! cut -f2 "$TMP/origin-tags.tsv" | grep -qx "$SHA"; then
			refuse_ref
		fi
	else
		refuse_ref
	fi
fi
say "Publishing from $SPEC at $SHA"
say "  $(git -C "$REPO" log -1 --format='%s (%cd)' --date=short "$SHA")"
say "  (a fresh checkout of that commit; the files in $REPO are not used)"

PLAN="$TMP/plan.tsv"
REPO="$REPO" SHA="$SHA" ONLY="$ONLY" PACKAGES="$PACKAGES" PLAN="$PLAN" ORIGIN_TAGS="$TMP/origin-tags.tsv" node - <<'NODE' || exit $?
const { spawnSync } = require("node:child_process");
const { readFileSync, writeFileSync } = require("node:fs");
const { REPO, SHA, ONLY, PACKAGES, PLAN, ORIGIN_TAGS } = process.env;

const originTags = new Map(
	readFileSync(ORIGIN_TAGS, "utf8").split("\n").filter(Boolean).map((l) => l.split("\t")),
);
/** The commit of a release tag as origin has it; null when origin has no such tag. */
const tagCommit = (tag) => originTags.get(tag) ?? null;
const manifestAt = (sha, dir) => {
	const r = spawnSync("git", ["-C", REPO, "show", `${sha}:${dir}/package.json`], { encoding: "utf8" });
	return r.status === 0 ? JSON.parse(r.stdout) : null;
};
const npmCache = new Map();
/** Every version npm has, [] when the package was never published. */
const npmVersions = (name) => {
	if (npmCache.has(name)) return npmCache.get(name);
	const r = spawnSync("npm", ["view", name, "versions", "--json"], { encoding: "utf8" });
	let versions;
	if (r.status === 0) {
		const out = r.stdout.trim();
		const parsed = out ? JSON.parse(out) : [];
		versions = Array.isArray(parsed) ? parsed : [parsed];
	} else if (/E404/.test(r.stderr + r.stdout)) {
		versions = [];
	} else {
		console.error(`npm view ${name} failed:\n${r.stderr || r.stdout}`);
		process.exit(1);
	}
	npmCache.set(name, versions);
	return versions;
};
const parse = (v) => {
	const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(v);
	return m ? { n: [+m[1], +m[2], +m[3]], pre: m[4] } : null;
};
/** semver order (prerelease below its release; prerelease ids compared as strings) */
const cmp = (a, b) => {
	const x = parse(a), y = parse(b);
	if (!x || !y) return 0;
	for (let i = 0; i < 3; i++) if (x.n[i] !== y.n[i]) return x.n[i] - y.n[i];
	if (x.pre === y.pre) return 0;
	if (!x.pre) return 1;
	if (!y.pre) return -1;
	return x.pre < y.pre ? -1 : 1;
};
const highest = (vs) => vs.reduce((best, v) => (best === null || cmp(v, best) > 0 ? v : best), null);
const EXACT = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

const rows = [];
const problems = [];
const going = new Map(); // name -> version this run publishes, in order
for (const line of PACKAGES.split("\n")) {
	const [name, dir, source] = line.split("|");
	if (ONLY && name !== ONLY) continue;
	let commit = SHA;
	let from = "";
	const atRef = manifestAt(SHA, dir);
	if (!atRef) { rows.push({ name, version: "-", npm: "-", action: `not in this commit (${dir})` }); continue; }
	let manifest = atRef;
	if (source === "tag") {
		const tag = `v${atRef.version}`;
		const c = tagCommit(tag);
		if (!c) { rows.push({ name, version: atRef.version, npm: highest(npmVersions(name)) ?? "none", action: `waits for the ${tag} release tag` }); continue; }
		commit = c;
		from = c === SHA ? "" : tag; // named in the plan only when it is not the commit above
		manifest = manifestAt(c, dir) ?? atRef;
	}
	if (manifest.private) { rows.push({ name, version: manifest.version, npm: "-", action: "private, never published" }); continue; }
	const version = manifest.version;
	const versions = npmVersions(name);
	const top = highest(versions);
	const npmShown = top ?? "none";
	if (versions.includes(version)) { rows.push({ name, version, npm: npmShown, action: "already on npm" }); continue; }
	if (top && cmp(top, version) > 0) {
		rows.push({ name, version, npm: npmShown, action: "REFUSED: npm has a higher version" });
		problems.push(`${name}: npm already has ${top}, higher than ${version} in this commit. Never publish an older number; is this the right commit?`);
		continue;
	}
	// A sibling pinned exactly must be on npm already, or go out earlier in this run.
	for (const [dep, rawSpec] of Object.entries(manifest.dependencies ?? {})) {
		if (!dep.startsWith("@plannotator/")) continue;
		let spec = String(rawSpec);
		if (spec === "workspace:*" || spec === "workspace:") {
			const sib = PACKAGES.split("\n").map((l) => l.split("|")).find(([n]) => n === dep);
			const sibManifest = sib ? manifestAt(commit, sib[1]) : null;
			spec = sibManifest?.version ?? spec;
		}
		if (!EXACT.test(spec)) continue;
		if (going.get(dep) === spec) continue;
		if (npmVersions(dep).includes(spec)) continue;
		const later = PACKAGES.split("\n").some((l) => l.startsWith(`${dep}|`));
		problems.push(`${name} ${version} pins ${dep} ${spec}, which npm does not have${later ? ` and this run does not publish first (publish ${dep} ${spec} before ${name})` : ""}.`);
	}
	going.set(name, version);
	rows.push({ name, version, npm: npmShown, action: top ? "publish" : "publish (first publish)", dir, commit, from, first: top ? 0 : 1, publish: true });
}

const w = Math.max(...rows.map((r) => r.name.length), 7);
const move = (r) => `${r.npm} -> ${r.version}`;
const mw = Math.max(...rows.map((r) => move(r).length), 13);
console.log("");
console.log(`  ${"Package".padEnd(w)}  ${"npm -> this".padEnd(mw)}  What happens`);
for (const r of rows) {
	const where = r.publish && r.from ? `, from tag ${r.from}` : "";
	console.log(`  ${r.name.padEnd(w)}  ${move(r).padEnd(mw)}  ${r.action}${where}`);
}
console.log("");
writeFileSync(
	PLAN,
	rows.filter((r) => r.publish).map((r) => [r.name, r.dir, r.version, r.commit, r.first, r.from].join("\t")).join("\n") + (going.size ? "\n" : ""),
);
if (problems.length) {
	for (const p of problems) console.error(`Stopped: ${p}`);
	console.error("Nothing was published.");
	process.exit(3);
}
NODE

COUNT=$(grep -c . "$PLAN" || true)
if [ "$COUNT" -eq 0 ]; then
	say "Nothing to publish: npm has every version."
	exit 0
fi

# --- 2. Only from the owner's own terminal ----------------------------------
if [ "$DRY_RUN" -eq 0 ]; then
	WHY=""
	if [ -n "${CI:-}" ] || [ -n "${GITHUB_ACTIONS:-}" ]; then WHY="this is CI"
	elif [ -n "${CLAUDECODE:-}" ] || [ -n "${CODEX_SANDBOX:-}" ] || [ -n "${CODEX_CI:-}" ]; then WHY="this is an agent session"
	elif [ ! -t 0 ] || [ ! -t 1 ]; then WHY="there is no terminal to confirm in"
	fi
	if [ -n "$WHY" ]; then
		say "Would publish the $COUNT package(s) marked publish above. Not publishing: $WHY."
		say "To publish, run this in your own terminal, inside this clone:"
		say "  $START${USER_REF:+ --ref $USER_REF}${ONLY:+ --only $ONLY}"
		say "To build and check everything without publishing, add --dry-run."
		exit 0
	fi
fi

# --- 3. Fresh checkouts, install, build and pack ----------------------------
mkdir -p "$TMP/tarballs"
checkout_for() { # commit -> folder (made once per commit)
	dir="$TMP/checkout-$(printf '%s' "$1" | cut -c1-12)"
	if [ ! -d "$dir" ]; then
		say "" >&2
		say "Checking out $(printf '%s' "$1" | cut -c1-12) into a temporary folder..." >&2
		printf '%s\n' "$dir" >> "$TMP/worktrees"
		git -C "$REPO" worktree add --quiet --detach "$dir" "$1" >&2 || return 1
		say "Installing (bun install --frozen-lockfile)..." >&2
		(cd "$dir" && bun install --frozen-lockfile >&2) || { say "Stopped: bun install --frozen-lockfile failed." >&2; return 1; }
		ci_bun=$(sed -n 's/^ *bun-version: *\([0-9.]*\).*/\1/p' "$dir/.github/workflows/release.yml" 2>/dev/null | head -1)
		if [ -n "$ci_bun" ] && [ "$ci_bun" != "$(bun --version)" ]; then
			say "Note: this is Bun $(bun --version); the release builds with Bun $ci_bun. The guide viewer pin check below catches a build that differs." >&2
		fi
	fi
	printf '%s\n' "$dir"
}

field() { node -e 'const p=require(process.argv[1]);const v=process.argv[2].split(".").reduce((o,k)=>o&&o[k],p);process.stdout.write(v==null?"":String(v))' "$1" "$2"; }

viewer_check() { # tarball of @plannotator/core: its pinned guides.show viewer must be live
	manifest=$(tar -xOzf "$1" package/guide-viewer-manifest.ts 2>/dev/null) || { say "Stopped: the packed core has no guide-viewer-manifest.ts (its prepack did not run)." >&2; return 1; }
	for key in js css; do
		file=$(printf '%s\n' "$manifest" | sed -n "s/^ *$key: *\"\\([^\"]*\\)\".*/\\1/p" | head -1)
		[ -n "$file" ] || { say "Stopped: no $key in the packed core's guide-viewer-manifest.ts." >&2; return 1; }
		code=$(curl -sS -o /dev/null -I -w '%{http_code}' "$VIEWER_BASE$file" || echo 000)
		if [ "$code" != 200 ]; then
			say "Stopped before core: $VIEWER_BASE$file answers $code, so guide pages of every host would load without it." >&2
			say "  Deploy guides.show from the same commit first: gh workflow run guides-show-deploy.yml --ref <the branch or tag at $SHA>" >&2
			say "  then run this script again." >&2
			return 1
		fi
		say "  guides.show serves $file (200)"
	done
}

: > "$TMP/packed.tsv"
SIBLING_ARGS=""
N=0
# The plan is read on fd 3: the builds and npm keep the terminal on stdin.
while IFS="$(printf '\t')" read -r name dir version commit first from <&3; do
	[ -n "$name" ] || continue
	co=$(checkout_for "$commit")
	pkg="$co/$dir"
	say ""
	say "Building $name $version${from:+ (from $from)}..."
	# What npm publish runs: prepublishOnly, then prepack (bun pm pack runs prepack,
	# prepare and postpack itself and writes workspace: pins as real versions).
	if [ -n "$(field "$pkg/package.json" scripts.prepublishOnly)" ]; then
		(cd "$pkg" && bun run prepublishOnly)
	fi
	N=$((N + 1))
	mkdir -p "$TMP/tarballs/$N"
	(cd "$pkg" && bun pm pack --destination "$TMP/tarballs/$N" >/dev/null)
	tgz=""
	for f in "$TMP/tarballs/$N"/*.tgz; do [ -f "$f" ] && tgz="$f"; done
	[ -n "$tgz" ] || { say "Stopped: bun pm pack made no tarball for $name." >&2; exit 1; }
	tar -xOzf "$tgz" package/package.json > "$TMP/packed-manifest.json"
	got="$(field "$TMP/packed-manifest.json" name)@$(field "$TMP/packed-manifest.json" version)"
	if [ "$got" != "$name@$version" ]; then
		say "Stopped: the tarball is $got, expected $name@$version." >&2
		exit 1
	fi
	if grep -q '"workspace:' "$TMP/packed-manifest.json"; then
		say "Stopped: the packed $name still has a workspace: dependency." >&2
		exit 1
	fi
	say "  packed $(basename "$tgz") ($(tar -tzf "$tgz" | grep -c .) files)"
	if [ "$name" = "@plannotator/core" ]; then viewer_check "$tgz" || exit 1; fi
	if [ "$commit" = "$SHA" ]; then SIBLING_ARGS="$SIBLING_ARGS $name"; fi
	printf '%s\t%s\t%s\t%s\n' "$name" "$version" "$tgz" "$first" >> "$TMP/packed.tsv"
done 3< "$PLAN"

if [ -n "$SIBLING_ARGS" ]; then
	main_co=$(checkout_for "$SHA")
	if [ -f "$main_co/scripts/check-sibling-deps.ts" ]; then
		say ""
		# shellcheck disable=SC2086
		(cd "$main_co" && bun run check:sibling-deps $SIBLING_ARGS) || { say "Stopped: a sibling dependency does not resolve. Nothing was published." >&2; exit 1; }
	fi
fi

if [ "$DRY_RUN" -eq 1 ]; then
	say ""
	say "Dry run: every package above was built, packed and checked. Nothing was published."
	exit 0
fi

# --- 4. Publish, one browser check each -------------------------------------
say ""
if ! npm whoami >/dev/null 2>&1; then
	say "npm is not signed in on this computer. Signing in (npm opens the browser)..."
	npm login --auth-type=web
fi
say "Publishing as $(npm whoami). For each package npm prints a link and \"Press ENTER to open in the browser\": press Enter, then confirm with your security key."

# What npm serves for name@version, or nothing; one call never takes more than 20 s.
view_version() {
	: > "$TMP/view.out"
	npm view "$1" version --fetch-timeout=15000 --fetch-retries=0 > "$TMP/view.out" 2>/dev/null &
	vp=$!
	# The watchdog must not hold this function's output open, or $(view_version) waits for it.
	( sleep 20; kill "$vp" 2>/dev/null ) >/dev/null 2>&1 </dev/null &
	wd=$!
	wait "$vp" 2>/dev/null || true
	kill "$wd" 2>/dev/null || true
	cat "$TMP/view.out"
}

PUBLISHED=""
NEEDS_TRUSTED=""
TOLD_PIPELINE=0
while IFS="$(printf '\t')" read -r name version tgz first <&3; do
	[ -n "$name" ] || continue
	say ""
	case "$name" in
		@plannotator/dsh|@plannotator/cline|@plannotator/openclaw)
			if [ "$TOLD_PIPELINE" -eq 0 ]; then
				say "dsh, cline and openclaw go out built on this computer, without the release pipeline's provenance and security gate, because their npm trusted publisher is not set up yet; the page printed at the end fixes that for next time."
				TOLD_PIPELINE=1
			fi
			;;
	esac
	say "Publishing $name $version..."
	if ! npm publish "$tgz" --ignore-scripts --access public; then
		say ""
		say "Stopped: npm did not publish $name $version."
		say "  Published in this run: ${PUBLISHED:-none}"
		say "  Not published: $(awk -F'\t' -v start="$name" 'f||$1==start{f=1;printf "%s%s %s", (n++?", ":""), $1, $2}' "$TMP/packed.tsv")"
		say "  Run the script again when it is fixed: it skips what npm already has."
		exit 1
	fi
	waited=0
	until [ "$(view_version "$name@$version")" = "$version" ]; do
		if [ "$waited" -ge "$WAIT_SECONDS" ]; then
			say "Stopped: npm accepted $name $version but has not served it for $WAIT_SECONDS seconds."
			say "  Published in this run: ${PUBLISHED:+$PUBLISHED, }$name $version (not yet visible)"
			say "  Run the script again in a few minutes: it skips what npm already has."
			exit 1
		fi
		sleep 5
		waited=$((waited + 5))
	done
	say "  npm serves $name@$version"
	PUBLISHED="${PUBLISHED:+$PUBLISHED, }$name $version"
	# The release pipeline publishes these three once their trusted publisher is set up;
	# any package's first publish needs one too.
	case "$name" in
		@plannotator/dsh|@plannotator/cline|@plannotator/openclaw) NEEDS_TRUSTED="$NEEDS_TRUSTED $name" ;;
		*) if [ "$first" = 1 ]; then NEEDS_TRUSTED="$NEEDS_TRUSTED $name"; fi ;;
	esac
done 3< "$TMP/packed.tsv"

say ""
say "Done. Published: $PUBLISHED"
if [ -n "$NEEDS_TRUSTED" ]; then
	say ""
	say "One thing only you can do on npmjs.com, once per package, so the release pipeline publishes it next time:"
	for name in $NEEDS_TRUSTED; do
		say "  $name: https://www.npmjs.com/package/$name/access"
	done
	say "  Under \"Trusted Publisher\" choose GitHub Actions: organization backnotprop, repository plannotator,"
	say "  workflow release.yml, environment npm-publish."
fi
