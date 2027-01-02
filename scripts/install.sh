#!/bin/bash
set -e

REPO="backnotprop/plannotator"
INSTALL_DIR="$HOME/.local/bin"

# First plannotator release that carries SLSA build-provenance attestations.
# Releases before this tag were cut before release.yml added the
# `actions/attest-build-provenance` step, so `gh attestation verify` will
# fail with "no attestations found" for them regardless of authenticity.
# When provenance verification is enabled (via flag, env var, or
# config.json in the Plannotator data folder), the installer compares the resolved tag
# against this constant and fails fast with a clear message instead of
# downloading a binary, running SHA256, and then hitting a cryptic gh
# failure. Bumped once at the first attested release via the release skill.
MIN_ATTESTED_VERSION="v0.17.2"

# Compare two vMAJOR.MINOR.PATCH tags. Returns 0 (success) if $1 >= $2.
# Uses `sort -V` (version sort) which handles minor/patch width correctly
# unlike plain lexicographic comparison (e.g. v0.9.0 vs v0.10.0).
version_ge() {
    [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | tail -n 1)" = "$1" ]
}

# A plain release tag: "v" and three dot-separated runs of ASCII digits,
# nothing else (no suffix, no slash, no query, no whitespace). Used for the
# tag "latest" resolves to, which comes from the network (the API's
# tag_name, or the releases/latest redirect) and goes into download URLs,
# the attestation --source-ref and git clone --branch. Digits are spelled
# out instead of [0-9] so a non-C locale's collation cannot widen the range.
is_release_tag() {
    case "$1" in
        v*) ;;
        *) return 1 ;;
    esac
    _rt_rest="${1#v}"
    case "$_rt_rest" in
        ''|*[!0123456789.]*|.*|*.|*..*) return 1 ;;
        *.*.*.*) return 1 ;;
        *.*.*) return 0 ;;
        *) return 1 ;;
    esac
}

VERSION="latest"
# Tracks whether a version was explicitly set via --version or positional.
# Used to reject mixing --version <tag> with a stray positional token,
# which would otherwise silently overwrite the earlier value and 404.
VERSION_EXPLICIT=0
# Three-layer opt-in for SLSA build-provenance verification.
# Precedence: CLI flag > env var > config.json in the data folder > default (off).
# -1 = flag not set yet (fall through to lower layers); 0 = disable; 1 = enable.
VERIFY_ATTESTATION_FLAG=-1
# Three-layer opt-in for the CallDiff call-flow runtime (large on-disk
# footprint, default off). The normal path installs it in-app from the review
# UI; this flag exists for scripted installs.
# Precedence: --with-call-flow > PLANNOTATOR_INSTALL_CALLDIFF > config.json
# installCallFlow > default (off).
WITH_CALL_FLOW_FLAG=-1
# T3 support is installed only by an explicit flag, never by the plugin,
# environment auto-detection, config.json or the guided-install wizard.
T3_HOOK_FLAG=-1
# Guided-install answers. Precedence: CLI flags > wizard (terminal, first run
# or --reconfigure) > saved prefs from a previous run > defaults (no extras,
# nothing model-invocable). Empty string = not set by a flag.
EXTRAS_FLAG=""
MODEL_INVOCABLE_FLAG=""
NON_INTERACTIVE=0
RECONFIGURE=0
# Binary-only mode. Installs just the plannotator binary (to $INSTALL_DIR) and
# no persistent state elsewhere — no CallDiff runtime, no
# skills, hooks, slash commands, or per-agent config (Claude, Codex, OpenCode,
# Gemini, Kiro, Vibe, Qwen Code). Set by --minimal (1) / --no-minimal (0); -1 =
# neither flag given (fall through to the PLANNOTATOR_MINIMAL env var). Resolved
# after arg parsing so a flag overrides the env var in either direction.
MINIMAL_FLAG=-1
# Per-agent integration opt-outs (#1178). Skip means do-not-write: when a
# skipped agent is detected, the installer reports "detected, skipped" and
# writes nothing to that agent's home; it never removes an integration a
# previous install already wired. 1 = flag passed. Resolution (flag > env >
# config skipInstall.<agent> > default off) happens after _config_dir is known.
SKIP_CODEX_FLAG=0
SKIP_GEMINI_FLAG=0
SKIP_KIRO_FLAG=0
SKIP_VIBE_FLAG=0
SKIP_OPENCODE_FLAG=0
SKIP_QWEN_FLAG=0
SKIP_ZCODE_FLAG=0
# Same shape, but scoped to the skills/slash-command sparse checkout rather
# than one agent's home: --skip-skills turns the whole fetch into a no-op for
# every scope it writes (Claude, ~/.agents, OpenCode, Gemini, Kiro), including
# the extras and the skill-scope cleanup sweeps. Needed by any environment that
# cannot reach github.com for the tag being installed — the release smoke test
# installs a synthetic v9.9.9 whose tag has no GitHub counterpart.
SKIP_SKILLS_FLAG=0
# Claude Code plugin update opt-out. Not an agent home: when the claude CLI is
# on PATH and plannotator@plannotator is already installed, the installer runs
# `claude plugin marketplace update plannotator` and `claude plugin update
# plannotator@plannotator --scope user` (Claude Code does not auto-update GitHub
# marketplaces). --skip-claude-plugin turns that off. Same three layers.
SKIP_CLAUDE_PLUGIN_FLAG=0

usage() {
    cat <<'USAGE'
Usage: install.sh [--version <tag>] [--verify-attestation | --skip-attestation]
                  [--extras | --no-extras] [--model-invocable <list>|none]
                  [--minimal | --no-minimal] [--skip-codex] [--skip-gemini]
                  [--skip-kiro] [--skip-vibe] [--skip-opencode] [--skip-skills]
                  [--skip-qwen] [--skip-zcode] [--with-t3 | --without-t3]
                  [--skip-claude-plugin] [--non-interactive] [--reconfigure] [--help]
       install.sh <tag>

Options:
  --version <tag>        Install a specific version (e.g. vX.Y.Z or X.Y.Z;
                         see https://github.com/backnotprop/plannotator/releases).
                         Defaults to the latest GitHub release.
  --verify-attestation   Require SLSA build-provenance verification via
                         `gh attestation verify`. Fails the install if gh is
                         not available or the check does not pass.
  --skip-attestation     Force-skip provenance verification even if enabled
                         via env var or config.json in your Plannotator
                         data folder (`plannotator data-dir`).
  --with-call-flow       Also install the optional pruned CallDiff core
                         (about 5 MB on macOS arm64, needs Node.js 22.18+).
                         By default it is NOT installed; the review UI offers
                         a one-click install when Call flow is enabled. Also
                         enabled by PLANNOTATOR_INSTALL_CALLDIFF=1 or
                         { "installCallFlow": true } in config.json.
  --extras               Install the extra skills (compound, setup-goal,
                         visual-explainer) via `npx skills add` without asking.
  --with-t3              Install the optional T3 Code Claude Bash hook into
                         ${CLAUDE_CONFIG_DIR:-~/.claude}/settings.json.
                         Off by default. Authorize T3 separately with
                         plannotator t3 login --url <T3 MCP URL>.
  --without-t3           Remove only the T3 Code hook from that Claude profile.
                         Preserves other hooks, settings and T3 credentials.
                         Both T3 flags are skipped by --minimal.
  --no-extras            Skip the extras without asking.
  --model-invocable <l>  Comma-separated skill names to make model-invocable
                         (e.g. plannotator-review,plannotator-compound), or
                         "none". Skills are user-invoked-only by default.
  --minimal              Install only the plannotator binary (aliased
                         --binary-only). Skips the CallDiff runtime and every
                         per-agent integration (skills, hooks, slash commands, and config
                         for Claude, Codex, OpenCode, Gemini, Kiro, Vibe,
                         Qwen Code, and ZCode). No
                         persistent state is written outside $HOME/.local/bin
                         (a temp download file is still used and removed). Also
                         enabled by exporting PLANNOTATOR_MINIMAL=1.
  --no-minimal           Force a full install even when PLANNOTATOR_MINIMAL is
                         set in the environment.
  --skip-codex           Do not write the Codex integration (hooks.json /
                         config.toml under CODEX_HOME) even when Codex is
                         detected. Never removes an existing integration.
                         Also enabled by PLANNOTATOR_SKIP_CODEX_INSTALL=1 or
                         { "skipInstall": { "codex": true } } in
                         config.json in your Plannotator data folder
                         (`plannotator data-dir`) (flag > env var > config).
  --skip-gemini          Same opt-out for the Gemini CLI integration
                         (~/.gemini policy, settings hook, commands). Env var:
                         PLANNOTATOR_SKIP_GEMINI_INSTALL; config key:
                         skipInstall.gemini.
  --skip-kiro            Same opt-out for the Kiro CLI integration
                         (~/.kiro skills and agent). Env var:
                         PLANNOTATOR_SKIP_KIRO_INSTALL; config key:
                         skipInstall.kiro.
  --skip-vibe            Same opt-out for the Mistral Vibe integration
                         (the managed hooks.toml block and the skills under
                         VIBE_HOME). Env var:
                         PLANNOTATOR_SKIP_VIBE_INSTALL; config key:
                         skipInstall.vibe.
  --skip-opencode        Do not write the OpenCode integration (command stubs
                         under ~/.config/opencode/commands and the OpenCode
                         plugin cache clear) even when OpenCode is detected.
                         Env var:
                         PLANNOTATOR_SKIP_OPENCODE_INSTALL; config key:
                         skipInstall.opencode.
  --skip-qwen            Same opt-out for the Qwen Code integration (the
                         plannotator extension installed with `qwen extensions
                         install`, and the skills under ${QWEN_HOME:-~/.qwen}).
                         Env var: PLANNOTATOR_SKIP_QWEN_INSTALL; config key:
                         skipInstall.qwen.
  --skip-zcode           Same opt-out for the ZCode integration (the commands,
                         hooks and MCP server under ${ZCODE_HOME:-~/.zcode},
                         and the plugin source in the Plannotator data folder).
                         Env var: PLANNOTATOR_SKIP_ZCODE_INSTALL; config key:
                         skipInstall.zcode.
  --skip-skills          Do not fetch or write the /plannotator-* skills and
                         slash commands (the sparse checkout that feeds Claude
                         Code, ~/.agents, OpenCode, Gemini, Kiro, Vibe, the
                         Qwen Code extension, and ZCode's plugin source), the
                         extras, or the skill-scope
                         cleanup sweeps. Nothing
                         already installed is removed. The binary, hooks, and
                         per-agent config still install. Use it where
                         github.com cannot serve the tag being installed. Env
                         var: PLANNOTATOR_SKIP_SKILLS_INSTALL; config key:
                         skipInstall.skills.
  --skip-claude-plugin   Do not update an installed Claude Code plugin. By
                         default, when the claude CLI is on PATH and the
                         plannotator@plannotator plugin is installed, the
                         installer runs `claude plugin marketplace update
                         plannotator` and `claude plugin update
                         plannotator@plannotator --scope user`. It never
                         installs the plugin, and skips a --version pin. Env
                         var: PLANNOTATOR_SKIP_CLAUDE_PLUGIN_UPDATE;
                         config key: skipInstall.claudePlugin.
  --non-interactive      Never prompt, even in a terminal. Uses flags, then
                         saved answers from a previous run, then the defaults
                         (no extras, nothing model-invocable).
  --reconfigure          Re-open the guided questions even if answers were
                         saved by a previous run.
  -h, --help             Show this help and exit.

Only the apps found on this machine get files: Claude Code skills when Claude
Code is found, ~/.agents/skills when an app that reads it is found (Codex,
Qwen Code, Pi, Oh My Pi, Gemini CLI, OpenCode, Vibe,
DSH, Copilot CLI, Amp, Cline, Cursor, AtomCode), OpenCode commands when
OpenCode is found. A folder that already holds Plannotator's files keeps being updated.
Install an app later and the next update (or a re-run) sets it up.

Guided install: when run in a terminal for the first time (or with
--reconfigure), the installer asks whether to install the extra skills and
whether any skills should be callable by the model. Answers are saved to
<data dir>/install-prefs and
reused silently on re-runs. Piped/CI runs (no terminal) never prompt and
keep the defaults.

Provenance verification is off by default. Enable it by any of:
  - passing --verify-attestation
  - exporting PLANNOTATOR_VERIFY_ATTESTATION=1
  - setting { "verifyAttestation": true } in config.json in your Plannotator data folder (`plannotator data-dir`)
When enabled, the attestation bundle is fetched from GitHub's public
attestations API and verified with `gh attestation verify --bundle`, so no
gh login is required. The credential-free path needs one JSON tool on PATH
(node, python3, or jq) to extract the bundle; without one, and whenever the
public bundle fetch or bundle verification does not complete, gh's
authenticated fetch runs as the fallback.

Examples:
  curl -fsSL https://plannotator.ai/install.sh | bash
  curl -fsSL https://plannotator.ai/install.sh | bash -s -- --version vX.Y.Z
  curl -fsSL https://plannotator.ai/install.sh | bash -s -- --no-extras --model-invocable none
  bash install.sh vX.Y.Z
USAGE
}

while [ $# -gt 0 ]; do
    case "$1" in
        --version)
            if [ -z "${2:-}" ]; then
                echo "--version requires an argument" >&2
                usage >&2
                exit 1
            fi
            case "$2" in
                -*)
                    echo "--version requires a tag value, got flag: $2" >&2
                    usage >&2
                    exit 1
                    ;;
            esac
            VERSION="$2"
            VERSION_EXPLICIT=1
            shift 2
            ;;
        --version=*)
            value="${1#--version=}"
            if [ -z "$value" ]; then
                echo "--version requires an argument" >&2
                usage >&2
                exit 1
            fi
            case "$value" in
                -*)
                    echo "--version requires a tag value, got flag: $value" >&2
                    usage >&2
                    exit 1
                    ;;
            esac
            VERSION="$value"
            VERSION_EXPLICIT=1
            shift
            ;;
        --verify-attestation)
            if [ "$VERIFY_ATTESTATION_FLAG" = "0" ]; then
                echo "--verify-attestation and --skip-attestation are mutually exclusive" >&2
                usage >&2
                exit 1
            fi
            VERIFY_ATTESTATION_FLAG=1
            shift
            ;;
        --skip-agent-terminal|--skip-agent-terminal-install|--with-agent-terminal|--without-agent-terminal)
            shift # Compatibility with older install scripts.
            ;;
        --with-call-flow)
            WITH_CALL_FLOW_FLAG=1
            shift
            ;;
        --skip-attestation)
            if [ "$VERIFY_ATTESTATION_FLAG" = "1" ]; then
                echo "--skip-attestation and --verify-attestation are mutually exclusive" >&2
                usage >&2
                exit 1
            fi
            VERIFY_ATTESTATION_FLAG=0
            shift
            ;;
        --extras)
            EXTRAS_FLAG="yes"
            shift
            ;;
        --no-extras)
            EXTRAS_FLAG="no"
            shift
            ;;
        --model-invocable)
            if [ -z "${2:-}" ]; then
                echo "--model-invocable requires a comma-separated skill list or 'none'" >&2
                usage >&2
                exit 1
            fi
            MODEL_INVOCABLE_FLAG="$2"
            shift 2
            ;;
        --model-invocable=*)
            MODEL_INVOCABLE_FLAG="${1#--model-invocable=}"
            if [ -z "$MODEL_INVOCABLE_FLAG" ]; then
                echo "--model-invocable requires a comma-separated skill list or 'none'" >&2
                usage >&2
                exit 1
            fi
            shift
            ;;
        --non-interactive|--yes)
            NON_INTERACTIVE=1
            shift
            ;;
        --reconfigure)
            RECONFIGURE=1
            shift
            ;;
        --minimal|--binary-only)
            if [ "$MINIMAL_FLAG" = "0" ]; then
                echo "--minimal and --no-minimal are mutually exclusive" >&2
                usage >&2
                exit 1
            fi
            MINIMAL_FLAG=1
            shift
            ;;
        --no-minimal)
            if [ "$MINIMAL_FLAG" = "1" ]; then
                echo "--no-minimal and --minimal are mutually exclusive" >&2
                usage >&2
                exit 1
            fi
            MINIMAL_FLAG=0
            shift
            ;;
        --with-t3|--without-t3)
            _t3_value=1
            [ "$1" = "--without-t3" ] && _t3_value=0
            if [ "$T3_HOOK_FLAG" -ne -1 ] && [ "$T3_HOOK_FLAG" -ne "$_t3_value" ]; then
                echo "--with-t3 and --without-t3 are mutually exclusive" >&2
                exit 1
            fi
            T3_HOOK_FLAG="$_t3_value"
            shift
            ;;
        --skip-codex)
            SKIP_CODEX_FLAG=1
            shift
            ;;
        --skip-gemini)
            SKIP_GEMINI_FLAG=1
            shift
            ;;
        --skip-kiro)
            SKIP_KIRO_FLAG=1
            shift
            ;;
        --skip-vibe)
            SKIP_VIBE_FLAG=1
            shift
            ;;
        --skip-opencode)
            SKIP_OPENCODE_FLAG=1
            shift
            ;;
        --skip-qwen)
            SKIP_QWEN_FLAG=1
            shift
            ;;
        --skip-zcode)
            SKIP_ZCODE_FLAG=1
            shift
            ;;
        --skip-skills)
            SKIP_SKILLS_FLAG=1
            shift
            ;;
        --skip-claude-plugin)
            SKIP_CLAUDE_PLUGIN_FLAG=1
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        -*)
            echo "Unknown option: $1" >&2
            usage >&2
            exit 1
            ;;
        *)
            # Positional form: install.sh vX.Y.Z (matches install.cmd interface).
            # Reject if --version was already passed — silent overwrite is worse
            # than a clean usage error.
            if [ "$VERSION_EXPLICIT" -eq 1 ]; then
                echo "Unexpected positional argument: $1 (version already set)" >&2
                usage >&2
                exit 1
            fi
            VERSION="$1"
            VERSION_EXPLICIT=1
            shift
            ;;
    esac
done

# Resolve binary-only mode. Precedence: --minimal / --no-minimal flag >
# PLANNOTATOR_MINIMAL env var > default (off). The env var lets `curl ... | bash`
# runs opt in without a flag, matching how PLANNOTATOR_SKIP_SKILLS_INSTALL et al.
# work; --no-minimal lets a flag override an env var that enables it.
minimal=0
case "${PLANNOTATOR_MINIMAL:-}" in
    1|true|yes|TRUE|YES|True|Yes) minimal=1 ;;
esac
if [ "$MINIMAL_FLAG" -ne -1 ]; then
    minimal="$MINIMAL_FLAG"
fi

case "$(uname -s)" in
    Darwin) os="darwin" ;;
    Linux)  os="linux" ;;
    *)      echo "Unsupported OS. For Windows, run: irm https://plannotator.ai/install.ps1 | iex" >&2; exit 1 ;;
esac

case "$(uname -m)" in
    x86_64|amd64)   arch="x64" ;;
    arm64|aarch64)  arch="arm64" ;;
    *)              echo "Unsupported architecture: $(uname -m)" >&2; exit 1 ;;
esac

platform="${os}-${arch}"
binary_name="plannotator-${platform}"

# Clean up old Windows install locations (for users running bash on Windows)
if [ -n "$USERPROFILE" ]; then
    # Running on Windows (Git Bash, MSYS, etc.) - clean up old locations
    rm -f "$USERPROFILE/.local/bin/plannotator" "$USERPROFILE/.local/bin/plannotator.exe" 2>/dev/null || true
    rm -f "$LOCALAPPDATA/plannotator/plannotator.exe" 2>/dev/null || true
    echo "Cleaned up old Windows install locations"
fi

if [ "$VERSION" = "latest" ]; then
    echo "Fetching latest version..."

    # api.github.com caps unauthenticated requests at 60/hour per source IP,
    # which fails installs behind shared egress IPs (NAT/CGNAT/corporate
    # proxies) and during repeated/debug runs within an hour. Attach an
    # Authorization header when a token is available (raises the limit to
    # 5000/hour); when none is found, fall back to anonymous (unchanged
    # behavior). Precedence matches `gh`: GITHUB_TOKEN > GH_TOKEN > gh auth token.
    GH_AUTH_HEADER=()
    if [ -n "${GITHUB_TOKEN:-${GH_TOKEN:-}}" ]; then
        GH_AUTH_HEADER=(-H "Authorization: Bearer ${GITHUB_TOKEN:-${GH_TOKEN}}")
    elif command -v gh >/dev/null 2>&1; then
        # --hostname github.com scopes the fallback to github.com credentials,
        # so a gh setup whose default host is a GitHub Enterprise server never
        # leaks a GHES token to api.github.com. On an ancient gh without the
        # flag, stderr is swallowed and we fall back to anonymous.
        if _gh_token="$(gh auth token --hostname github.com 2>/dev/null)" && [ -n "$_gh_token" ]; then
            GH_AUTH_HEADER=(-H "Authorization: Bearer ${_gh_token}")
        fi
    fi
    # A stale/revoked token (expired GITHUB_TOKEN lingering in CI images,
    # dotfiles, direnv) gets a 401 here and would break an install that
    # works fine anonymously today. Retry anonymously ONLY on HTTP 401:
    # requests carrying invalid credentials count against the anonymous
    # 60/hour per-IP pool, so a blind retry on any failure would double the
    # burn, and network failures gain nothing from a second attempt.
    # Note: no -f here, so a 401 body doesn't abort curl before -w prints
    # the status code. See backnotprop/plannotator#1157.
    _api_url="https://api.github.com/repos/${REPO}/releases/latest"
    _api_body=$(curl -sSL -w '\n%{http_code}' "${GH_AUTH_HEADER[@]}" "$_api_url" 2>/dev/null) || true
    _api_code="${_api_body##*$'\n'}"
    if [ "$_api_code" = "401" ] && [ ${#GH_AUTH_HEADER[@]} -gt 0 ]; then
        _api_body=$(curl -sSL -w '\n%{http_code}' "$_api_url" 2>/dev/null) || true
        _api_code="${_api_body##*$'\n'}"
    fi
    if [ "$_api_code" = "200" ]; then
        # Pull "tag_name" out of the JSON by key, not by line: GitHub can serve
        # the response compact (one line), where a line-based grep+cut picks up
        # the first quoted value on that line ("url") instead (#1655). Only a
        # plain vX.Y.Z-style tag is accepted; anything else counts as a failure.
        latest_tag=$(printf '%s' "$_api_body" | tr -d '\n\r' | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)
        is_release_tag "$latest_tag" || latest_tag=""
    else
        latest_tag=""
    fi
    # Drop the local token copies; GITHUB_TOKEN / GH_TOKEN themselves remain
    # in the environment exactly as the user set them.
    unset _gh_token GH_AUTH_HEADER _api_url _api_body _api_code

    # The API failed (anonymous rate limit of 60/hour per IP, a proxy that
    # blocks api.github.com): read the tag from the redirect that
    # github.com/<repo>/releases/latest answers with (.../releases/tag/vX.Y.Z),
    # which is not rate-limited and needs no token or gh.
    if [ -z "$latest_tag" ]; then
        _latest_url=$(curl -fsSLI -o /dev/null -w '%{url_effective}' "https://github.com/${REPO}/releases/latest" 2>/dev/null) || true
        latest_tag="${_latest_url##*/}"
        is_release_tag "$latest_tag" || latest_tag=""
        unset _latest_url
    fi

    if [ -z "$latest_tag" ]; then
        echo "Failed to fetch latest version (check your connection, or pass --version vX.Y.Z)" >&2
        exit 1
    fi
else
    # Normalize: auto-prefix v if missing (matches install.cmd behaviour)
    case "$VERSION" in
        v*) latest_tag="$VERSION" ;;
        *)  latest_tag="v$VERSION" ;;
    esac
fi

echo "Installing plannotator ${latest_tag}..."

# Resolve SLSA build-provenance verification opt-in BEFORE the download so we
# can fail fast without wasting bandwidth if the requested tag predates
# provenance support. The three layers (config file, env var, CLI flag) are
# all cheap to check — no reason to defer this past the arg parse.
#
# Precedence: CLI flag > env var > config.json in the data folder > default (off).
verify_attestation=0

# Layer 3: config file (lowest precedence of the opt-in sources).
# Crude grep against a flat boolean — PlannotatorConfig has no nested
# verifyAttestation, so false positives are not a concern.
# Resolve the data directory, expanding ~ the same way the runtime does
# (packages/shared/data-dir.ts). Unset: an existing ~/.plannotator (legacy
# default) wins, unless it holds none of Plannotator's data while
# $XDG_DATA_HOME/plannotator does (a stray folder, #2305); otherwise an
# explicitly-set absolute XDG_DATA_HOME places it at
# $XDG_DATA_HOME/plannotator; otherwise ~/.plannotator.
# BEGIN data-dir resolution (tests/data-dir-mirrors.test.ts runs this block)
_holds_plannotator_data() {
    for _marker in history sessions drafts inbox claude-code-mod install-flags.json; do
        [ -e "$1/$_marker" ] && return 0
    done
    return 1
}
_raw_dir="${PLANNOTATOR_DATA_DIR:-}"
case "$_raw_dir" in
    "")
        _config_dir="$HOME/.plannotator"
        _xdg_dir=""
        # Trimmed like the runtime's XDG_DATA_HOME?.trim().
        _xdg_home=$(printf '%s' "${XDG_DATA_HOME:-}" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')
        case "$_xdg_home" in
            /*) _xdg_dir="$_xdg_home/plannotator" ;;
        esac
        if [ -e "$_config_dir" ]; then
            if [ -n "$_xdg_dir" ] && [ -e "$_xdg_dir" ] && _holds_plannotator_data "$_xdg_dir" && ! _holds_plannotator_data "$_config_dir"; then
                _config_dir="$_xdg_dir"
            fi
        elif [ -n "$_xdg_dir" ]; then
            _config_dir="$_xdg_dir"
        fi
        ;;
    "~")     _config_dir="$HOME" ;;
    "~/"*)   _config_dir="$HOME/${_raw_dir#\~/}" ;;
    *)       _config_dir="$_raw_dir" ;;
esac
# END data-dir resolution
if [ -f "$_config_dir/config.json" ]; then
    if grep -q '"verifyAttestation"[[:space:]]*:[[:space:]]*true' "$_config_dir/config.json" 2>/dev/null; then
        verify_attestation=1
    fi
fi

# Layer 2: env var (overrides config file).
case "${PLANNOTATOR_VERIFY_ATTESTATION:-}" in
    1|true|yes|TRUE|YES|True|Yes) verify_attestation=1 ;;
    0|false|no|FALSE|NO|False|No) verify_attestation=0 ;;
esac

# Layer 1: CLI flag (overrides everything).
if [ "$VERIFY_ATTESTATION_FLAG" -ne -1 ]; then
    verify_attestation="$VERIFY_ATTESTATION_FLAG"
fi

# Resolve the CallDiff call-flow runtime opt-in. Same three-layer shape as
# verifyAttestation: CLI flag > env var > config.json > default (off). The
# config grep targets a flat top-level boolean, matching verifyAttestation.
install_call_flow=0
if [ -f "$_config_dir/config.json" ]; then
    if grep -q '"installCallFlow"[[:space:]]*:[[:space:]]*true' "$_config_dir/config.json" 2>/dev/null; then
        install_call_flow=1
    fi
fi
case "${PLANNOTATOR_INSTALL_CALLDIFF:-}" in
    1|true|yes|TRUE|YES|True|Yes) install_call_flow=1 ;;
    0|false|no|FALSE|NO|False|No) install_call_flow=0 ;;
esac
if [ "$WITH_CALL_FLOW_FLAG" -ne -1 ]; then
    install_call_flow="$WITH_CALL_FLOW_FLAG"
fi

# Resolve the per-agent integration opt-outs (#1178). Same three-layer shape
# as verifyAttestation: CLI flag > env var > config.json > default (off).
# The config layer first extracts JUST the skipInstall object (from the
# first "{" after the "skipInstall" key to its first "}" — the object is a
# flat map of booleans, so the first closing brace ends it) and matches
# per-agent keys only inside that region. This keeps a "codex": true under
# some OTHER key from opting anyone out (M2), works whether the JSON is
# pretty-printed or single-line, and an explicit `"codex": false` inside
# skipInstall is honored as a veto rather than being ignored. Each resolved
# skip remembers its source so the detected-but-skipped report can name
# what the user set.
skip_codex=0
skip_codex_source=""
skip_gemini=0
skip_gemini_source=""
skip_kiro=0
skip_kiro_source=""
skip_vibe=0
skip_vibe_source=""
skip_opencode=0
skip_opencode_source=""
skip_qwen=0
skip_qwen_source=""
skip_zcode=0
skip_zcode_source=""
# skipInstall.skills is not an agent — it opts out of the skills/slash-command
# checkout for every scope at once — but it shares the same three layers and
# the same key region, so it rides along in the loop below.
skip_skills=0
skip_skills_source=""
# skipInstall.claudePlugin opts out of updating an installed Claude Code plugin.
skip_claude_plugin=0
skip_claude_plugin_source=""
_skip_install_block=""
if [ -f "$_config_dir/config.json" ]; then
    _skip_install_block=$(awk '
        { buf = buf $0 "\n" }
        END {
            # Token check: the key must be followed by optional whitespace,
            # a colon, and the object brace - so a STRING VALUE that merely
            # contains "skipInstall" cannot anchor the extraction. Non-token
            # occurrences are skipped and the scan continues.
            pos = 1
            while (1) {
                i = index(substr(buf, pos), "\"skipInstall\"")
                if (i == 0) exit
                i = pos + i - 1
                rest = substr(buf, i + 13)
                if (match(rest, /^[ \t\r\n]*:[ \t\r\n]*\{/) != 0) {
                    rest = substr(rest, RLENGTH)
                    k = index(rest, "}")
                    if (k == 0) exit
                    print substr(rest, 1, k)
                    exit
                }
                pos = i + 13
            }
        }' "$_config_dir/config.json" 2>/dev/null) || _skip_install_block=""
fi
if [ -n "$_skip_install_block" ]; then
    for _agent in codex gemini kiro vibe opencode qwen zcode skills claudePlugin; do
        if printf '%s' "$_skip_install_block" | grep -q "\"$_agent\"[[:space:]]*:[[:space:]]*false"; then
            continue # explicit false is a veto, never a skip
        fi
        if printf '%s' "$_skip_install_block" | grep -q "\"$_agent\"[[:space:]]*:[[:space:]]*true"; then
            case "$_agent" in
                codex)
                    skip_codex=1
                    skip_codex_source="config skipInstall.codex"
                    ;;
                gemini)
                    skip_gemini=1
                    skip_gemini_source="config skipInstall.gemini"
                    ;;
                kiro)
                    skip_kiro=1
                    skip_kiro_source="config skipInstall.kiro"
                    ;;
                vibe)
                    skip_vibe=1
                    skip_vibe_source="config skipInstall.vibe"
                    ;;
                opencode)
                    skip_opencode=1
                    skip_opencode_source="config skipInstall.opencode"
                    ;;
                qwen)
                    skip_qwen=1
                    skip_qwen_source="config skipInstall.qwen"
                    ;;
                zcode)
                    skip_zcode=1
                    skip_zcode_source="config skipInstall.zcode"
                    ;;
                skills)
                    skip_skills=1
                    skip_skills_source="config skipInstall.skills"
                    ;;
                claudePlugin)
                    skip_claude_plugin=1
                    skip_claude_plugin_source="config skipInstall.claudePlugin"
                    ;;
            esac
        fi
    done
    unset _agent
fi
unset _skip_install_block
case "${PLANNOTATOR_SKIP_CODEX_INSTALL:-}" in
    1|true|yes|TRUE|YES|True|Yes)
        skip_codex=1
        skip_codex_source="PLANNOTATOR_SKIP_CODEX_INSTALL"
        ;;
    0|false|no|FALSE|NO|False|No)
        skip_codex=0
        skip_codex_source=""
        ;;
esac
case "${PLANNOTATOR_SKIP_GEMINI_INSTALL:-}" in
    1|true|yes|TRUE|YES|True|Yes)
        skip_gemini=1
        skip_gemini_source="PLANNOTATOR_SKIP_GEMINI_INSTALL"
        ;;
    0|false|no|FALSE|NO|False|No)
        skip_gemini=0
        skip_gemini_source=""
        ;;
esac
case "${PLANNOTATOR_SKIP_KIRO_INSTALL:-}" in
    1|true|yes|TRUE|YES|True|Yes)
        skip_kiro=1
        skip_kiro_source="PLANNOTATOR_SKIP_KIRO_INSTALL"
        ;;
    0|false|no|FALSE|NO|False|No)
        skip_kiro=0
        skip_kiro_source=""
        ;;
esac
case "${PLANNOTATOR_SKIP_VIBE_INSTALL:-}" in
    1|true|yes|TRUE|YES|True|Yes)
        skip_vibe=1
        skip_vibe_source="PLANNOTATOR_SKIP_VIBE_INSTALL"
        ;;
    0|false|no|FALSE|NO|False|No)
        skip_vibe=0
        skip_vibe_source=""
        ;;
esac
case "${PLANNOTATOR_SKIP_OPENCODE_INSTALL:-}" in
    1|true|yes|TRUE|YES|True|Yes)
        skip_opencode=1
        skip_opencode_source="PLANNOTATOR_SKIP_OPENCODE_INSTALL"
        ;;
    0|false|no|FALSE|NO|False|No)
        skip_opencode=0
        skip_opencode_source=""
        ;;
esac
case "${PLANNOTATOR_SKIP_QWEN_INSTALL:-}" in
    1|true|yes|TRUE|YES|True|Yes)
        skip_qwen=1
        skip_qwen_source="PLANNOTATOR_SKIP_QWEN_INSTALL"
        ;;
    0|false|no|FALSE|NO|False|No)
        skip_qwen=0
        skip_qwen_source=""
        ;;
esac
case "${PLANNOTATOR_SKIP_ZCODE_INSTALL:-}" in
    1|true|yes|TRUE|YES|True|Yes)
        skip_zcode=1
        skip_zcode_source="PLANNOTATOR_SKIP_ZCODE_INSTALL"
        ;;
    0|false|no|FALSE|NO|False|No)
        skip_zcode=0
        skip_zcode_source=""
        ;;
esac
case "${PLANNOTATOR_SKIP_SKILLS_INSTALL:-}" in
    1|true|yes|TRUE|YES|True|Yes)
        skip_skills=1
        skip_skills_source="PLANNOTATOR_SKIP_SKILLS_INSTALL"
        ;;
    0|false|no|FALSE|NO|False|No)
        skip_skills=0
        skip_skills_source=""
        ;;
esac
case "${PLANNOTATOR_SKIP_CLAUDE_PLUGIN_UPDATE:-}" in
    1|true|yes|TRUE|YES|True|Yes)
        skip_claude_plugin=1
        skip_claude_plugin_source="PLANNOTATOR_SKIP_CLAUDE_PLUGIN_UPDATE"
        ;;
    0|false|no|FALSE|NO|False|No)
        skip_claude_plugin=0
        skip_claude_plugin_source=""
        ;;
esac
if [ "$SKIP_CODEX_FLAG" -eq 1 ]; then
    skip_codex=1
    skip_codex_source="--skip-codex"
fi
if [ "$SKIP_GEMINI_FLAG" -eq 1 ]; then
    skip_gemini=1
    skip_gemini_source="--skip-gemini"
fi
if [ "$SKIP_KIRO_FLAG" -eq 1 ]; then
    skip_kiro=1
    skip_kiro_source="--skip-kiro"
fi
if [ "$SKIP_VIBE_FLAG" -eq 1 ]; then
    skip_vibe=1
    skip_vibe_source="--skip-vibe"
fi
if [ "$SKIP_OPENCODE_FLAG" -eq 1 ]; then
    skip_opencode=1
    skip_opencode_source="--skip-opencode"
fi
if [ "$SKIP_QWEN_FLAG" -eq 1 ]; then
    skip_qwen=1
    skip_qwen_source="--skip-qwen"
fi
if [ "$SKIP_ZCODE_FLAG" -eq 1 ]; then
    skip_zcode=1
    skip_zcode_source="--skip-zcode"
fi
if [ "$SKIP_SKILLS_FLAG" -eq 1 ]; then
    skip_skills=1
    skip_skills_source="--skip-skills"
fi
if [ "$SKIP_CLAUDE_PLUGIN_FLAG" -eq 1 ]; then
    skip_claude_plugin=1
    skip_claude_plugin_source="--skip-claude-plugin"
fi

# Pre-flight: if verification is requested, reject tags older than the first
# attested release before we download anything. This catches both explicit
# `--version <old-tag>` and implicit `latest`-resolves-to-old-tag cases with
# a clean, actionable error — no cryptic `gh: no attestations found` after
# a wasted download.
if [ "$verify_attestation" -eq 1 ]; then
    if ! version_ge "$latest_tag" "$MIN_ATTESTED_VERSION"; then
        echo "Provenance verification was requested, but ${latest_tag} predates" >&2
        echo "plannotator's attestation support. The first release carrying signed" >&2
        echo "build provenance is ${MIN_ATTESTED_VERSION}. Options:" >&2
        echo "  - Pin to ${MIN_ATTESTED_VERSION} or later: --version ${MIN_ATTESTED_VERSION}" >&2
        echo "  - Install without provenance verification: --skip-attestation" >&2
        echo "  - Or unset PLANNOTATOR_VERIFY_ATTESTATION / remove verifyAttestation" >&2
        echo "    from config.json in your Plannotator data folder (\`plannotator data-dir\`)" >&2
        exit 1
    fi
fi

release_download_url_allowed() {
    local url="$1" authority host
    case "$url" in
        https://*) authority="${url#https://}" ;;
        http://*) authority="${url#http://}" ;;
        *) return 1 ;;
    esac
    authority="${authority%%[/?#]*}"
    case "$authority" in
        ""|*@*) return 1 ;;
    esac
    case "$url" in
        https://*) return 0 ;;
    esac
    host="$(printf '%s' "$authority" | tr '[:upper:]' '[:lower:]')"
    case "$host" in
        "[::1]"|"[::1]:"*) return 0 ;;
    esac
    host="${host%%:*}"
    [ "$host" = "localhost" ] && return 0
    [[ "$host" =~ ^127\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$ ]]
}

release_download_base="https://github.com/${REPO}/releases/download"
release_download_override="${PLANNOTATOR_RELEASE_DOWNLOAD_URL:-}"
# Read the value as update-prepare does (trim, then drop trailing slashes), so
# the binary and the checksum Plannotator pinned come from the same place.
release_download_override="${release_download_override#"${release_download_override%%[![:space:]]*}"}"
release_download_override="${release_download_override%"${release_download_override##*[![:space:]]}"}"
while [ "${release_download_override%/}" != "$release_download_override" ]; do
    release_download_override="${release_download_override%/}"
done
if [ -n "$release_download_override" ] && release_download_url_allowed "$release_download_override"; then
    release_download_base="$release_download_override"
fi

binary_url="${release_download_base}/${latest_tag}/${binary_name}"
checksum_url="${binary_url}.sha256"

mkdir -p "$INSTALL_DIR"

# Release downloads retry a dropped connection (#2788): one HTTP/2 reset or
# timeout used to fail the whole install or update. This is for the small
# .sha256; the binary resumes instead (download_release_binary below).
# --retry-all-errors (curl 7.71+) also retries the errors plain
# --retry treats as final, such as an HTTP/2 stream error (curl 92); an older
# curl rejects the option, so it gets --retry alone. The probe puts the
# option before --version, which ends curl's option parsing.
curl_retry_args=(--retry 3 --retry-delay 2)
if curl --retry-all-errors --version >/dev/null 2>&1; then
    curl_retry_args+=(--retry-all-errors)
fi

# download_release_file <url> <file> <max seconds> [<retry seconds>]: each
# attempt must connect within 30 s, gives up after a minute below 1 byte/s (an
# update holds its lock while it runs) and after <max seconds>, and no retry
# starts after <retry seconds> (default: <max seconds>). When curl still ends
# in an HTTP/2 error (92), one more run goes over HTTP/1.1. Returns curl's
# exit status.
download_release_file() {
    _dl_status=0
    curl -fsSL "${curl_retry_args[@]}" --connect-timeout 30 --max-time "$3" --retry-max-time "${4:-$3}" \
        --speed-limit 1 --speed-time 60 -o "$2" "$1" || _dl_status=$?
    if [ "$_dl_status" -eq 92 ]; then
        echo "The download hit an HTTP/2 error; trying again over HTTP/1.1..." >&2
        _dl_status=0
        curl -fsSL --http1.1 "${curl_retry_args[@]}" --connect-timeout 30 --max-time "$3" --retry-max-time "${4:-$3}" \
            --speed-limit 1 --speed-time 60 -o "$2" "$1" || _dl_status=$?
    fi
    return "$_dl_status"
}

# download_release_binary <url> <file>: the binary download continues where a
# dropped or stalled connection stopped, instead of starting the ~200 MB again
# from zero. Each attempt is one curl run: the first starts at byte 0, each
# later one asks for the rest with a Range request (curl -C -), always from
# <url> again (a github.com URL that redirects to a signed one that expires,
# so the redirected URL is never reused). curl's own --retry is not used here:
# it throws away the bytes of the attempt it retries. Bounds: at most 30
# attempts, at most 4 in a row that add no bytes, 2 s apart, and nothing runs
# past 6 hours from the start, so a link at about 10 KB/s still finishes the
# binary and a dead or trickling one stops. A stall (below 1 byte/s for 60 s)
# ends an attempt and the next one continues. A server that ignores the Range
# (curl exit 33) gets the whole file again, and later attempts start from zero.
# After an HTTP/2 error (curl 92) the attempts go over HTTP/1.1. curl's error
# is printed only when it gives up, and the status is its last exit code. The
# SHA-256 check below still covers the whole file.
# PLANNOTATOR_DOWNLOAD_STALL_SECONDS and PLANNOTATOR_DOWNLOAD_RETRY_DELAY are
# internal knobs for the tests.
download_release_binary() {
    _db_url="$1"
    _db_file="$2"
    _db_stall="${PLANNOTATOR_DOWNLOAD_STALL_SECONDS:-60}"
    case "$_db_stall" in ''|*[!0-9]*|0) _db_stall=60 ;; esac
    _db_delay="${PLANNOTATOR_DOWNLOAD_RETRY_DELAY:-2}"
    case "$_db_delay" in ''|*[!0-9]*) _db_delay=2 ;; esac
    _db_deadline=$((SECONDS + 21600))
    _db_attempt=0
    _db_idle=0
    _db_range=1
    _db_http=()
    while :; do
        _db_attempt=$((_db_attempt + 1))
        _db_resume=()
        _db_have=$(wc -c < "$_db_file" 2>/dev/null | tr -d ' ') || _db_have=0
        case "$_db_have" in ''|*[!0-9]*) _db_have=0 ;; esac
        if [ "$_db_have" -gt 0 ]; then
            if [ "$_db_range" -eq 1 ]; then
                _db_resume=(-C -)
            else
                : > "$_db_file"
                _db_have=0
            fi
        fi
        _db_left=$((_db_deadline - SECONDS))
        [ "$_db_left" -ge 1 ] || _db_left=1
        _db_status=0
        _db_err=$(curl -fsSL ${_db_http[@]+"${_db_http[@]}"} ${_db_resume[@]+"${_db_resume[@]}"} \
            --connect-timeout 30 --max-time "$_db_left" --speed-limit 1 --speed-time "$_db_stall" \
            -o "$_db_file" "$_db_url" 2>&1) || _db_status=$?
        [ "$_db_status" -ne 0 ] || return 0
        if [ "$_db_status" -eq 33 ]; then
            _db_range=0
        fi
        if [ "$_db_status" -eq 92 ] && [ "${#_db_http[@]}" -eq 0 ]; then
            echo "The download hit an HTTP/2 error; trying again over HTTP/1.1..." >&2
            _db_http=(--http1.1)
        fi
        _db_now=$(wc -c < "$_db_file" 2>/dev/null | tr -d ' ') || _db_now=0
        case "$_db_now" in ''|*[!0-9]*) _db_now=0 ;; esac
        if [ "$_db_now" -gt "$_db_have" ]; then
            _db_idle=0
        else
            _db_idle=$((_db_idle + 1))
        fi
        if [ "$_db_attempt" -ge 30 ] || [ "$_db_idle" -ge 4 ] || [ "$SECONDS" -ge "$_db_deadline" ]; then
            [ -z "$_db_err" ] || printf '%s\n' "$_db_err" >&2
            return "$_db_status"
        fi
        sleep "$_db_delay"
    done
}

# Safe updates (step 1): `plannotator update`, Update now and auto-update run
# this script after the running Plannotator downloaded it, and the .sha256 of
# both binaries this OS may use, with its OWN connection (not this script's
# curl, which on macOS still trusts the leaked eMudhra root keys). They arrive
# as PLANNOTATOR_EXPECTED_SHA256="<asset>=<hex> [<asset>=<hex>]" (this machine's
# CPU type, and the other one when it was available). A valid value for
# ${binary_name} is the expected checksum, and the .sha256 is not fetched again.
# A mismatch exits 113 before anything is replaced, after touching the marker
# file the updater named in PLANNOTATOR_UPDATE_MISMATCH_FILE (the updater only
# reports a mismatch when that marker exists). Without the variables (a
# person running the script, an older Plannotator) nothing changes.
pinned_checksum=""
for _pin_pair in ${PLANNOTATOR_EXPECTED_SHA256:-}; do
    case "$_pin_pair" in
        "${binary_name}="*) pinned_checksum=$(printf '%s' "${_pin_pair#*=}" | tr 'ABCDEF' 'abcdef') ;;
    esac
done
unset _pin_pair
case "$pinned_checksum" in
    *[!0123456789abcdef]*) pinned_checksum="" ;;
esac
[ "${#pinned_checksum}" -eq 64 ] || pinned_checksum=""
if [ -n "$pinned_checksum" ]; then
    expected_checksum="$pinned_checksum"
else
    if [ -n "${PLANNOTATOR_EXPECTED_SHA256:-}" ]; then
        # Only our own bug can cause this (the value comes from the running
        # Plannotator, never the network): check as before rather than block.
        echo "Note: the update carried no checksum for ${binary_name}; checking the release's .sha256 instead."
    fi
    checksum_file=$(mktemp)
    checksum_status=0
    download_release_file "$checksum_url" "$checksum_file" 120 || checksum_status=$?
    if [ "$checksum_status" -ne 0 ]; then
        rm -f "$checksum_file"
        echo "Could not download the checksum for ${binary_name} ${latest_tag} (curl exit ${checksum_status}). Nothing was changed; try again later." >&2
        exit 1
    fi
    expected_checksum=$(cut -d' ' -f1 < "$checksum_file" | tr -d '\r' | tr 'ABCDEF' 'abcdef')
    rm -f "$checksum_file"
    # The same shape check as the pinned value: an empty or garbled .sha256
    # (a proxy's page, a cut-off file) never gets as far as the compare.
    case "$expected_checksum" in
        *[!0123456789abcdef]*) expected_checksum="" ;;
    esac
    if [ "${#expected_checksum}" -ne 64 ]; then
        echo "The checksum file for ${binary_name} ${latest_tag} is not a SHA-256 checksum. Nothing was changed; try again later." >&2
        exit 1
    fi
fi

sha256_of() {
    if [ "$(uname -s)" = "Darwin" ]; then
        # openssl hashes the ~300 MB binary about 4x faster than shasum (perl).
        if command -v openssl >/dev/null 2>&1; then
            openssl dgst -sha256 -r "$1" | cut -d' ' -f1
        else
            shasum -a 256 "$1" | cut -d' ' -f1
        fi
    else
        sha256sum "$1" | cut -d' ' -f1
    fi
}

packed_suffixes=".tar.xz .gz"
case "${PLANNOTATOR_SKIP_COMPRESSED_DOWNLOAD:-}" in
    1|true|yes|TRUE|YES|True|Yes) packed_suffixes="" ;;
esac

can_unpack() {
    case "$1" in
        .tar.xz) command -v tar >/dev/null 2>&1 && { [ "$(uname -s)" = "Darwin" ] || command -v xz >/dev/null 2>&1; } ;;
        .gz) command -v gzip >/dev/null 2>&1 ;;
        *) return 1 ;;
    esac
}

unpack_release_asset() {
    case "$1" in
        .tar.xz) tar -xJOf "$2" "$binary_name" ;;
        .gz) gzip -dc < "$2" ;;
    esac > "$3" 2>/dev/null
}

tmp_file=$(mktemp)
taken=""
actual_checksum=""
# Plannotator downloaded and checked this release in the background
# (PLANNOTATOR_STAGED_BINARY, set only by its update wrapper, only with a
# pinned checksum): used when it still matches, else downloaded as before.
staged_binary="${PLANNOTATOR_STAGED_BINARY:-}"
if [ -n "$staged_binary" ] && [ -n "$pinned_checksum" ] && [ -f "$staged_binary" ] && [ ! -L "$staged_binary" ]; then
    if [ "$(sha256_of "$staged_binary")" = "$expected_checksum" ]; then
        rm -f "$tmp_file"
        tmp_file="$staged_binary"
        actual_checksum="$expected_checksum"
        taken="staged"
    else
        echo "The update downloaded in the background doesn't match its checksum; downloading it again."
    fi
fi
[ -z "$taken" ] || packed_suffixes=""
for packed_suffix in $packed_suffixes; do
    can_unpack "$packed_suffix" || continue
    curl -fsSLI -o /dev/null --connect-timeout 30 --max-time 60 "${binary_url}${packed_suffix}" 2>/dev/null || continue
    packed_file=$(mktemp)
    if download_release_binary "${binary_url}${packed_suffix}" "$packed_file" 2>/dev/null &&
        unpack_release_asset "$packed_suffix" "$packed_file" "$tmp_file"; then
        actual_checksum=$(sha256_of "$tmp_file")
        if [ "$actual_checksum" = "$expected_checksum" ]; then
            taken="${binary_name}${packed_suffix}"
        fi
    fi
    rm -f "$packed_file"
    [ -z "$taken" ] || break
    : > "$tmp_file"
    actual_checksum=""
done

if [ -z "$taken" ]; then
    # Exit 1, not curl's code: the updater gives some codes a meaning.
    binary_status=0
    download_release_binary "$binary_url" "$tmp_file" || binary_status=$?
    if [ "$binary_status" -ne 0 ]; then
        rm -f "$tmp_file"
        echo "Could not download ${binary_name} ${latest_tag} (curl exit ${binary_status}). Nothing was changed; try again later." >&2
        exit 1
    fi
    taken="$binary_name"
fi
if [ "$taken" = "staged" ]; then
    echo "Using ${binary_name} ${latest_tag}, downloaded in the background."
else
    echo "Downloaded ${taken}."
fi

[ -n "$actual_checksum" ] || actual_checksum=$(sha256_of "$tmp_file")

if [ "$actual_checksum" != "$expected_checksum" ]; then
    rm -f "$tmp_file"
    if [ -n "$pinned_checksum" ]; then
        echo "Stopped: the ${latest_tag} download doesn't match the checksum Plannotator fetched for it." >&2
        echo "Nothing was changed; the Plannotator you have still works." >&2
        echo "Something on the network may have changed the download. Try again later, or on another network." >&2
        case "${PLANNOTATOR_UPDATE_MISMATCH_FILE:-}" in
            /*/checksum-mismatch) : > "$PLANNOTATOR_UPDATE_MISMATCH_FILE" 2>/dev/null || true ;;
        esac
        exit 113
    fi
    echo "Checksum verification failed!" >&2
    exit 1
fi
if [ -n "$pinned_checksum" ]; then
    echo "Checksum matches the one Plannotator fetched for ${latest_tag}."
fi

if [ "$verify_attestation" -eq 1 ]; then
    # $verify_attestation was resolved before the download; MIN_ATTESTED_VERSION
    # pre-flight already ran and rejected old tags. At this point we know
    # the tag is attested and gh should find a bundle.
    if command -v gh >/dev/null 2>&1; then
        # Credential-free path first (#1178): the attestations endpoint on
        # api.github.com is world-readable for public repos, so fetch the
        # Sigstore bundle anonymously and hand it to gh via --bundle. The
        # authenticated path fetches the SAME endpoint with an Authorization
        # header it does not need; dropping the login requirement avoids
        # forcing a broadly-scoped plaintext token onto headless machines
        # just to read public data. Single fetch attempt, deliberately never
        # retried: the unauthenticated API allows 60 requests/hour per IP.
        # Any failure on this path (no JSON extractor, network, rate limit,
        # extraction failure, or a gh that cannot handle --bundle) falls
        # back to gh's own authenticated fetch below — verification itself
        # is never skipped.
        #
        # The response is { "attestations": [ { "bundle": {...}, ... } ] }.
        # gh --bundle expects the bundle values themselves, one JSON document
        # per line (the same JSONL format `gh attestation download` writes).
        # The extraction needs a JSON tool: node, then python3, then jq —
        # whichever is present. With none of the three, the credential-free
        # path is unavailable and the fallback runs (M3: the message names
        # that cause instead of blaming a fetch that never happened).
        attestation_bundle=""
        attestation_bundle_dir=""
        bundle_fallback_reason=""
        if ! command -v node >/dev/null 2>&1 && ! command -v python3 >/dev/null 2>&1 && ! command -v jq >/dev/null 2>&1; then
            bundle_fallback_reason="No JSON extractor found (the credential-free bundle path needs node, python3, or jq)"
        else
            _att_json=$(curl -fsSL --connect-timeout 10 --max-time 30 \
                "https://api.github.com/repos/${REPO}/attestations/sha256:${actual_checksum}" 2>/dev/null) || _att_json=""
            if [ -z "$_att_json" ]; then
                bundle_fallback_reason="Could not fetch the attestation bundle from the public API"
            else
                # Private temp dir with the bundle inside (M5): no
                # rename-into-place of a predictable sibling path, and one
                # rm -rf covers every exit. gh requires a .json/.jsonl
                # extension on --bundle files. A mktemp failure degrades to
                # the authenticated fallback, never aborts under set -e.
                attestation_bundle_dir=$(mktemp -d 2>/dev/null) || attestation_bundle_dir=""
                if [ -z "$attestation_bundle_dir" ]; then
                    bundle_fallback_reason="Could not create a temporary directory for the attestation bundle"
                else
                    _att_bundle_file="$attestation_bundle_dir/bundle.jsonl"
                    _att_extract_ok=0
                    if command -v node >/dev/null 2>&1; then
                        if printf '%s' "$_att_json" | node -e '
let d = "";
process.stdin.on("data", (c) => (d += c));
process.stdin.on("end", () => {
  let p;
  try { p = JSON.parse(d); } catch { process.exit(1); }
  const atts = Array.isArray(p.attestations) ? p.attestations : [];
  const lines = atts.map((a) => a && a.bundle).filter(Boolean).map((b) => JSON.stringify(b));
  if (!lines.length) process.exit(1);
  process.stdout.write(lines.join("\n") + "\n");
});
' > "$_att_bundle_file" 2>/dev/null && [ -s "$_att_bundle_file" ]; then
                            _att_extract_ok=1
                        fi
                    elif command -v python3 >/dev/null 2>&1; then
                        if printf '%s' "$_att_json" | python3 -c '
import json, sys
try:
    p = json.load(sys.stdin)
except Exception:
    sys.exit(1)
atts = p.get("attestations") or []
lines = [json.dumps(a["bundle"], separators=(",", ":")) for a in atts if isinstance(a, dict) and a.get("bundle")]
if not lines:
    sys.exit(1)
sys.stdout.write("\n".join(lines) + "\n")
' > "$_att_bundle_file" 2>/dev/null && [ -s "$_att_bundle_file" ]; then
                            _att_extract_ok=1
                        fi
                    else
                        if printf '%s' "$_att_json" | jq -c '.attestations[]?.bundle | select(. != null)' > "$_att_bundle_file" 2>/dev/null && [ -s "$_att_bundle_file" ]; then
                            _att_extract_ok=1
                        fi
                    fi
                    if [ "$_att_extract_ok" -eq 1 ]; then
                        attestation_bundle="$_att_bundle_file"
                    else
                        bundle_fallback_reason="Could not extract a bundle from the attestations API response"
                        rm -rf "$attestation_bundle_dir"
                        attestation_bundle_dir=""
                    fi
                    unset _att_bundle_file _att_extract_ok
                fi
            fi
            unset _att_json
        fi
        # Capture combined output so we can surface gh's actual error message
        # (auth, network, missing attestation, etc.) on failure instead of a
        # generic "verification failed" with no diagnostic detail.
        # Constrain verification to the exact tag + signing workflow — not
        # just "built by somewhere in this repo". --source-ref pins the
        # git ref the attestation was produced from; --signer-workflow pins
        # the workflow file that signed it. Together they prevent accepting
        # a misattached asset or an attestation from an unrelated workflow.
        gh_status=0
        used_bundle=0
        if [ -n "$attestation_bundle" ]; then
            used_bundle=1
            gh_output=$(gh attestation verify "$tmp_file" \
                --bundle "$attestation_bundle" \
                --repo "$REPO" \
                --source-ref "refs/tags/${latest_tag}" \
                --signer-workflow "backnotprop/plannotator/.github/workflows/release.yml" 2>&1) || gh_status=$?
            if [ "$gh_status" -ne 0 ]; then
                # H1: a --bundle failure is not necessarily a provenance
                # failure (an older gh rejects the flag outright, a corrupted
                # bundle write fails parsing, etc.). Retry once through the
                # exact authenticated path before classifying anything; only
                # the retry's verdict is reported. A real provenance failure
                # fails again here, so nothing bad ever slips through.
                echo "Bundle-based verification did not complete; retrying via gh's authenticated fetch."
                used_bundle=0
                gh_status=0
                gh_output=$(gh attestation verify "$tmp_file" \
                    --repo "$REPO" \
                    --source-ref "refs/tags/${latest_tag}" \
                    --signer-workflow "backnotprop/plannotator/.github/workflows/release.yml" 2>&1) || gh_status=$?
            fi
        else
            echo "${bundle_fallback_reason}; falling back to gh's authenticated fetch."
            gh_output=$(gh attestation verify "$tmp_file" \
                --repo "$REPO" \
                --source-ref "refs/tags/${latest_tag}" \
                --signer-workflow "backnotprop/plannotator/.github/workflows/release.yml" 2>&1) || gh_status=$?
        fi
        if [ -n "$attestation_bundle_dir" ]; then rm -rf "$attestation_bundle_dir"; fi
        if [ "$gh_status" -eq 0 ]; then
            if [ "$used_bundle" -eq 1 ]; then
                echo "✓ verified build provenance (SLSA, credential-free via the public attestations API)"
            else
                echo "✓ verified build provenance (SLSA)"
            fi
        else
            echo "$gh_output" >&2
            # Classification precedence: TUF connectivity first, then auth,
            # then real provenance failure (matches install.cmd).
            case "$gh_output" in
                *"Sigstore verifiers"*)
                    # gh could not initialize the Sigstore trusted root. The
                    # TUF root is fetched on EVERY run (not embedded, not
                    # cached), so this is a connectivity failure, not a
                    # provenance failure — the two mean very different things.
                    echo "Could not initialize the Sigstore trust root (TUF)." >&2
                    echo "Provenance verification needs network access on every run; the trusted" >&2
                    echo "root is fetched per-run, never cached. This is a connectivity failure," >&2
                    echo "NOT evidence of a bad binary. Refusing to install unverified; retry" >&2
                    echo "with network access or pass --skip-attestation." >&2
                    ;;
                *"gh auth login"*)
                    # Only reachable on the authenticated path: the bundle
                    # path was unavailable or did not complete AND gh has no
                    # login to fetch the attestation itself. Environment
                    # problem, not a provenance failure.
                    echo "The credential-free bundle path did not complete and gh is not logged" >&2
                    echo "in, so the authenticated fallback could not run. Retry with network" >&2
                    echo "access to api.github.com, run 'gh auth login', or pass --skip-attestation." >&2
                    ;;
                *)
                    echo "Attestation verification failed!" >&2
                    echo "The binary's SHA256 matched, but no valid signed provenance was found" >&2
                    echo "for ${REPO}. Refusing to install." >&2
                    ;;
            esac
            rm -f "$tmp_file"
            exit 1
        fi
    else
        echo "verifyAttestation is enabled but gh CLI was not found." >&2
        echo "Install https://cli.github.com (no login is needed when the public" >&2
        echo "attestation bundle fetch succeeds), or unset" >&2
        echo "PLANNOTATOR_VERIFY_ATTESTATION / remove verifyAttestation from" >&2
        echo "config.json in your Plannotator data folder (\`plannotator data-dir\`) / pass --skip-attestation." >&2
        rm -f "$tmp_file"
        exit 1
    fi
else
    echo "SHA256 verified. For build provenance verification, see"
    echo "https://docs.plannotator.ai/open-source/start/installation#pin-or-verify-a-release"
fi

# Replace the binary atomically: stage the new file next to the target (same
# directory, so the final mv is a rename(2), never a copy), then rename it over
# the old one. A plannotator process that is running right now keeps its open
# inode and finishes normally, and there is no moment where the path is missing
# or half-written — which is what makes a background auto-update run (#1634)
# safe while other sessions are live. A stale .exe from a Windows-style layout
# is still removed as before.
staged_file="$INSTALL_DIR/.plannotator.new.$$"
if ! mv -f "$tmp_file" "$staged_file"; then
    rm -f "$tmp_file" "$staged_file" 2>/dev/null || true
    echo "Could not stage the new binary in ${INSTALL_DIR}." >&2
    exit 1
fi
chmod +x "$staged_file"
if ! mv -f "$staged_file" "$INSTALL_DIR/plannotator"; then
    rm -f "$staged_file" 2>/dev/null || true
    echo "Could not replace ${INSTALL_DIR}/plannotator." >&2
    exit 1
fi
rm -f "$INSTALL_DIR/plannotator.exe" 2>/dev/null || true

echo ""
echo "plannotator ${latest_tag} installed to ${INSTALL_DIR}/plannotator"

# Print the PATH-setup hint if $INSTALL_DIR isn't already on PATH. Extracted so
# both the normal flow and the --minimal early exit below can reuse it.
print_path_advice() {
    if ! echo "$PATH" | tr ':' '\n' | grep -qx "$INSTALL_DIR"; then
        echo ""
        echo "${INSTALL_DIR} is not in your PATH. Add it with:"
        echo ""

        case "$SHELL" in
            */zsh)  shell_config="~/.zshrc" ;;
            */bash) shell_config="~/.bashrc" ;;
            *)      shell_config="your shell config" ;;
        esac

        echo "  echo 'export PATH=\"\$HOME/.local/bin:\$PATH\"' >> ${shell_config}"
        echo "  source ${shell_config}"
    fi
    echo ""
    echo "To uninstall later: plannotator uninstall"
}

# Remember the install-affecting choices this run took from COMMAND-LINE flags
# (#1634), so a background auto-update re-runs this script with the same ones:
# someone who installed with --minimal or --skip-codex must not get a full
# install back on the next update. Only the known flag set is written, as
# neutral ids (never raw argv, paths, or secrets); env vars and config.json
# already survive on their own and are not recorded. A run with none of these
# flags writes an empty set, which is how a manual re-run with no flags goes
# back to defaults. Best effort: a failed write never fails the install.
write_install_flags() {
    _if_list=""
    _if_add() { if [ -z "$_if_list" ]; then _if_list="\"$1\""; else _if_list="$_if_list,\"$1\""; fi; }
    [ "$MINIMAL_FLAG" = "1" ] && _if_add minimal
    [ "$MINIMAL_FLAG" = "0" ] && _if_add no-minimal
    [ "$VERIFY_ATTESTATION_FLAG" = "1" ] && _if_add verify-attestation
    [ "$VERIFY_ATTESTATION_FLAG" = "0" ] && _if_add skip-attestation
    [ "$WITH_CALL_FLOW_FLAG" = "1" ] && _if_add with-call-flow
    [ "$T3_HOOK_FLAG" = "1" ] && _if_add with-t3
    [ "$T3_HOOK_FLAG" = "0" ] && _if_add without-t3
    [ "$SKIP_CODEX_FLAG" = "1" ] && _if_add skip-codex
    [ "$SKIP_GEMINI_FLAG" = "1" ] && _if_add skip-gemini
    [ "$SKIP_KIRO_FLAG" = "1" ] && _if_add skip-kiro
    [ "$SKIP_VIBE_FLAG" = "1" ] && _if_add skip-vibe
    [ "$SKIP_OPENCODE_FLAG" = "1" ] && _if_add skip-opencode
    [ "$SKIP_QWEN_FLAG" = "1" ] && _if_add skip-qwen
    [ "$SKIP_ZCODE_FLAG" = "1" ] && _if_add skip-zcode
    [ "$SKIP_SKILLS_FLAG" = "1" ] && _if_add skip-skills
    [ "$SKIP_CLAUDE_PLUGIN_FLAG" = "1" ] && _if_add skip-claude-plugin
    _if_path="$_config_dir/install-flags.json"
    {
        mkdir -p "$_config_dir" &&
        printf '{"v":1,"flags":[%s]}\n' "$_if_list" > "$_if_path.tmp.$$" &&
        mv -f "$_if_path.tmp.$$" "$_if_path"
    } 2>/dev/null || rm -f "$_if_path.tmp.$$" 2>/dev/null || true
}

# Retire only the old downloaded runtime after the binary swap. Leave links alone.
_old_runtime="$_config_dir/vendor/agent-terminal"
if [ -d "$_old_runtime" ] && [ ! -L "$_config_dir/vendor" ] && [ ! -L "$_old_runtime" ]; then
    rm -rf -- "$_old_runtime" 2>/dev/null || true
fi

# Binary-only mode stops here: the binary is installed, so print PATH advice and
# exit before any sidecar download, agent integration, skill checkout, config
# write, or cache clear. No persistent state is written
# outside $INSTALL_DIR except install-flags.json (write_install_flags above),
# which is what lets a later auto-update stay binary-only. See the MINIMAL_FLAG /
# PLANNOTATOR_MINIMAL resolution near the top.
if [ "$minimal" -eq 1 ]; then
    write_install_flags
    print_path_advice
    echo ""
    echo "Minimal install complete — only the plannotator binary was installed."
    echo "No skills, hooks, agent integrations, or config files were written."
    exit 0
fi

# Optional T3 Code hook (only with --with-t3 / --without-t3). A step that
# fails never fails the install, like the Claude Code plugin update: the
# reason is printed with the command to retry, and the install goes on.
if [ "$T3_HOOK_FLAG" -ne -1 ]; then
    _t3_settings="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/settings.json"
    if [ "$T3_HOOK_FLAG" -eq 1 ]; then
        if PLANNOTATOR_DATA_DIR="$_config_dir" "$INSTALL_DIR/plannotator" t3-hook install --settings "$_t3_settings" --executable "$INSTALL_DIR/plannotator"; then
            echo "T3 authorization is separate: plannotator t3 login --url <T3 MCP URL>"
        else
            echo "T3 Code hook: could not install it (see above); the rest of the install continues. Retry with: plannotator t3-hook install --settings \"$_t3_settings\" --executable \"$INSTALL_DIR/plannotator\"" >&2
        fi
    else
        if ! PLANNOTATOR_DATA_DIR="$_config_dir" "$INSTALL_DIR/plannotator" t3-hook remove --settings "$_t3_settings"; then
            echo "T3 Code hook: could not remove it (see above); the rest of the install continues. Retry with: plannotator t3-hook remove --settings \"$_t3_settings\"" >&2
        fi
    fi
fi

# Strictly opt-in: Call flow is off by default, so a default install never
# downloads even its pruned core. Review-specific packs install in-app.
install_call_flow_runtime() {
    if [ "$install_call_flow" -ne 1 ]; then
        echo "Call-flow analysis: available as an in-app opt-in install (enable Call flow in review Settings), or run: plannotator install-runtime call-flow"
        return 0
    fi

    if ! "$INSTALL_DIR/plannotator" install-runtime call-flow; then
        echo "Call-flow runtime install failed; it remains available as an in-app opt-in install"
    fi
}

install_call_flow_runtime

print_path_advice

# --- Codex CLI / Desktop app support (only if Codex is installed or configured) ---
# Codex stores config and state under $CODEX_HOME when set, falling back to
# ~/.codex (https://developers.openai.com/codex/config-advanced).
CODEX_DIR="${CODEX_HOME:-$HOME/.codex}"

# Install only what the person's own apps need. An app's folder counts as the
# app only when it holds something an outside skills installer (`npx skills
# add -g`, or an earlier Plannotator) would not have made on its own: a folder
# that holds just skills/ (or the other names given) is not the app.
dir_has_other_than() {
    _dho_dir="$1"
    shift
    [ -d "$_dho_dir" ] || return 1
    for _dho_entry in "$_dho_dir"/* "$_dho_dir"/.[!.]* "$_dho_dir"/..?*; do
        [ -e "$_dho_entry" ] || [ -L "$_dho_entry" ] || continue
        _dho_name="${_dho_entry##*/}"
        _dho_skip=0
        for _dho_ignored in skills .DS_Store "$@"; do
            [ "$_dho_name" = "$_dho_ignored" ] && _dho_skip=1
        done
        [ "$_dho_skip" -eq 1 ] || return 0
    done
    return 1
}

# Detection for the agents found by their home folder alone (Gemini, Kiro,
# Vibe): the folder exists and is not just a skills/ folder.
app_home_found() {
    [ -d "$1" ] || return 1
    [ -e "$1/skills" ] || return 0
    dir_has_other_than "$1"
}

# A skill folder that already holds a copy of Plannotator's skills keeps being
# updated, even when its app is not found any more. Nothing is ever deleted.
has_plannotator_skills() {
    for _hps_skill in plannotator-review plannotator-annotate plannotator-last plannotator-inbox plannotator; do
        [ -f "$1/$_hps_skill/SKILL.md" ] && return 0
    done
    return 1
}

codex_home_has_user_config() {
    [ -d "$CODEX_DIR" ] || return 1
    [ -n "$(find "$CODEX_DIR" -mindepth 1 -maxdepth 1 ! -name skills ! -name .DS_Store -print -quit 2>/dev/null)" ]
}

codex_available=0
if command -v codex >/dev/null 2>&1 || codex_home_has_user_config; then
    codex_available=1
fi

kiro_available=0
if command -v kiro-cli >/dev/null 2>&1 || app_home_found "$HOME/.kiro"; then
    kiro_available=1
fi

# Vibe (Mistral's TUI coding agent) stores everything under $VIBE_HOME when
# set, falling back to ~/.vibe (vibe/utils/paths.py:get_vibe_home). Detection
# requires an existing home dir, not merely a `vibe` binary on PATH: a machine
# with an unrelated `vibe` binary must not gain a ~/.vibe the user never had.
# The write legs below only run when detection passed. The hook command is
# argv-only, so it runs under both shell-based and shell-free hook executors;
# the Windows installers print manual instructions instead of wiring hooks
# (older Vibe builds spawned hooks via /bin/sh, which a .sh launcher can't
# reach on Windows).
VIBE_HOME="${VIBE_HOME:-$HOME/.vibe}"
vibe_available=0
if app_home_found "$VIBE_HOME"; then
    vibe_available=1
fi

# Qwen Code keeps its user files in $QWEN_HOME when set, else ~/.qwen
# (Qwen's Storage.getGlobalQwenDir: $QWEN_HOME is the Qwen folder itself, a
# leading ~ is expanded and a relative path is taken from the current folder).
# Detection requires that folder, so an unrelated `qwen` on PATH never gains
# a ~/.qwen. The folder alone is not enough: the `skills` CLI (npx skills add
# -g) makes ~/.qwen/skills for people who never installed Qwen Code. So it
# also needs the qwen command on PATH, or a file only Qwen Code writes there
# (settings.json, installation_id, projects/, extensions/). The extension
# step needs the qwen command.
case "${QWEN_HOME:-}" in
    "") QWEN_DIR="$HOME/.qwen" ;;
    "~") QWEN_DIR="$HOME" ;;
    "~/"*) QWEN_DIR="$HOME/${QWEN_HOME#??}" ;;
    /*) QWEN_DIR="$QWEN_HOME" ;;
    *) QWEN_DIR="$PWD/$QWEN_HOME" ;;
esac
QWEN_SKILLS_DIR="$QWEN_DIR/skills"
qwen_available=0
if [ -d "$QWEN_DIR" ]; then
    if command -v qwen >/dev/null 2>&1 || [ -f "$QWEN_DIR/settings.json" ] ||
        [ -f "$QWEN_DIR/installation_id" ] || [ -d "$QWEN_DIR/projects" ] ||
        [ -d "$QWEN_DIR/extensions" ]; then
        qwen_available=1
    fi
fi

# ZCode keeps its user state in $ZCODE_HOME when set, else ~/.zcode. Like
# Qwen, detection requires that folder, so an unrelated `zcode` on PATH never
# gains a ~/.zcode. The folder alone is not enough (ZCode's preinstalled tools
# create it); ZCode writes cli/config.json on first launch, so it also needs
# that file or a zcode binary on PATH. The plugin's hooks and commands are
# installed into this folder.
case "${ZCODE_HOME:-}" in
    "") ZCODE_DIR="$HOME/.zcode" ;;
    "~") ZCODE_DIR="$HOME" ;;
    "~/"*) ZCODE_DIR="$HOME/${ZCODE_HOME#??}" ;;
    /*) ZCODE_DIR="$ZCODE_HOME" ;;
    *) ZCODE_DIR="$PWD/$ZCODE_HOME" ;;
esac
zcode_available=0
if [ -d "$ZCODE_DIR" ]; then
    if command -v zcode >/dev/null 2>&1 || [ -f "$ZCODE_DIR/cli/config.json" ]; then
        zcode_available=1
    fi
fi

# Gemini CLI: ~/.gemini, unless all it holds is a skills/ folder.
gemini_available=0
if app_home_found "$HOME/.gemini"; then
    gemini_available=1
fi

# Claude Code: the claude command, or a Claude config folder holding more than
# skills/. Its skills go to ${CLAUDE_CONFIG_DIR:-~/.claude}/skills only then,
# or when that folder already has Plannotator's skills (they keep updating).
CLAUDE_SKILLS_DIR="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills"
claude_available=0
if command -v claude >/dev/null 2>&1 || dir_has_other_than "${CLAUDE_CONFIG_DIR:-$HOME/.claude}"; then
    claude_available=1
fi

# OpenCode: the opencode or opencode2 command, OpenCode's own data or cache
# folder, or a config folder holding more than the skills/ and commands/ an
# outside installer (or an earlier Plannotator) makes. Its command stubs are
# written only then, or when Plannotator's stubs are already there.
OPENCODE_CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/opencode"
OPENCODE_COMMANDS_DIR="$OPENCODE_CONFIG_DIR/commands"
opencode_available=0
if command -v opencode >/dev/null 2>&1 || command -v opencode2 >/dev/null 2>&1 ||
    [ -d "${XDG_DATA_HOME:-$HOME/.local/share}/opencode" ] ||
    [ -d "${XDG_CACHE_HOME:-$HOME/.cache}/opencode" ] ||
    dir_has_other_than "$OPENCODE_CONFIG_DIR" commands; then
    opencode_available=1
fi

pi_available=0
if command -v pi >/dev/null 2>&1 || command -v omp >/dev/null 2>&1; then
    pi_available=1
fi

# ~/.agents/skills is read by Codex, Qwen Code, Pi, Oh My Pi, Gemini CLI,
# OpenCode, Vibe, DSH, Copilot CLI, Amp, Cline, Cursor and AtomCode. Claude Code does not read it. Written only when one of them is
# found, or when Plannotator's skills are already there.
AGENTS_SKILLS_DIR="$HOME/.agents/skills"
agents_skill_readers=""
[ "$codex_available" -eq 1 ] && agents_skill_readers="${agents_skill_readers}, Codex"
[ "$qwen_available" -eq 1 ] && agents_skill_readers="${agents_skill_readers}, Qwen Code"
command -v pi >/dev/null 2>&1 && agents_skill_readers="${agents_skill_readers}, Pi"
command -v omp >/dev/null 2>&1 && agents_skill_readers="${agents_skill_readers}, Oh My Pi"
[ "$gemini_available" -eq 1 ] && agents_skill_readers="${agents_skill_readers}, Gemini CLI"
[ "$opencode_available" -eq 1 ] && agents_skill_readers="${agents_skill_readers}, OpenCode"
[ "$vibe_available" -eq 1 ] && agents_skill_readers="${agents_skill_readers}, Vibe"
# Agents the installer sets up nothing else for: found by their command alone.
for _reader in "dsh:DSH" "copilot:Copilot CLI" "amp:Amp" "cline:Cline" "cursor-agent:Cursor" "atomcode:AtomCode"; do
    if command -v "${_reader%%:*}" >/dev/null 2>&1; then
        agents_skill_readers="${agents_skill_readers}, ${_reader#*:}"
    fi
done
agents_skill_readers="${agents_skill_readers#, }"

install_claude_skills=0
if [ "$claude_available" -eq 1 ] || has_plannotator_skills "$CLAUDE_SKILLS_DIR"; then
    install_claude_skills=1
fi
install_agents_skills=0
if [ -n "$agents_skill_readers" ] || has_plannotator_skills "$AGENTS_SKILLS_DIR"; then
    install_agents_skills=1
fi
install_opencode_commands=0
if [ "$skip_opencode" -eq 0 ] && {
    [ "$opencode_available" -eq 1 ] ||
        [ -n "$(find "$OPENCODE_COMMANDS_DIR" -maxdepth 1 -name 'plannotator-*.md' -print -quit 2>/dev/null)" ]
}; then
    install_opencode_commands=1
fi

if [ "$codex_available" -eq 1 ] && [ "$skip_codex" -eq 1 ]; then
    # HONEST three-state reporting (#1178): detected-but-skipped is its own
    # state, never conflated with "not detected". Skip is do-not-write only:
    # nothing under $CODEX_DIR is created, updated, or removed on this run.
    echo ""
    echo "Codex: detected, skipped (${skip_codex_source})."
    if [ -f "$CODEX_DIR/hooks.json" ] && grep -q "plannotator" "$CODEX_DIR/hooks.json" 2>/dev/null; then
        echo "An existing Codex integration at ${CODEX_DIR}/hooks.json was left untouched."
    fi
    echo "Note: the shared agent skills in ~/.agents/skills serve multiple agents"
    echo "(Codex among them) and are still installed."
elif [ "$codex_available" -eq 1 ]; then
    CODEX_CONFIG="$CODEX_DIR/config.toml"
    CODEX_HOOKS="$CODEX_DIR/hooks.json"
    PLANNOTATOR_BIN="${INSTALL_DIR}/plannotator"
    codex_hook_configured=0

    mkdir -p "$CODEX_DIR"

    enable_codex_hooks_config() {
        if [ ! -f "$CODEX_CONFIG" ]; then
            cat > "$CODEX_CONFIG" << 'CODEX_CONFIG_EOF'
[features]
hooks = true
CODEX_CONFIG_EOF
            echo "Created Codex config at ${CODEX_CONFIG}"
            return 0
        fi

        if grep -Eq '^[[:space:]]*features[[:space:]]*=' "$CODEX_CONFIG"; then
            echo ""
            echo "Codex config uses inline features in ${CODEX_CONFIG}; leaving it unchanged."
            echo "If hooks are off there, set hooks = true inside it to enable Plannotator plan review."
            return 1
        fi

        tmp_config="$(mktemp)"
        # Codex refuses to start on a repeated key or table, so features that are
        # already there in any spelling are never added a second time.
        if awk '
            BEGIN {
                part = "([A-Za-z0-9_-]+|\"[^\"]*\"|\047[^\047]*\047)"
                key = "[[:space:]]*" part "([[:space:]]*[.][[:space:]]*" part ")*[[:space:]]*"
                table = "^[[:space:]]*(\\[" key "\\]|\\[\\[" key "\\]\\])[[:space:]]*(#.*)?$"
                features = "[\"\047]?features[\"\047]?"
                hook = "[\"\047]?(codex_hooks|hooks)[\"\047]?[[:space:]]*="
            }
            function is_blank(line) { return line ~ /^[[:space:]]*$/ }
            function is_hook(line) { return line ~ ("^[[:space:]]*" hook) }
            function set_hook(line, prefix) {
                if (saw_hook) return
                saw_hook = 1
                out[++n] = line ~ /^[[:space:]]*(features[.])?hooks[[:space:]]*=[[:space:]]*true[[:space:]]*(#.*)?$/ ? line : prefix "hooks = true"
            }
            { line[NR] = $0 }
            END {
                for (i = 1; i <= NR; i++) {
                    current = line[i]
                    if (quote) {
                        if (index(current, quote)) quote = ""
                        out[++n] = current
                        continue
                    }
                    if (match(current, /^[^#]*=[[:space:]]*("""|\047\047\047)/)) {
                        quote = substr(current, RSTART + RLENGTH - 3, 3)
                        if (index(substr(current, RSTART + RLENGTH), quote)) quote = ""
                    }
                    if (current ~ table) {
                        if (in_features && !saw_hook) set_hook("", "")
                        in_features = (current ~ ("^[[:space:]]*\\[[[:space:]]*" features "[[:space:]]*\\]"))
                        in_hooks = (current ~ /^[[:space:]]*\[\[[[:space:]]*hooks[[:space:]]*[.]/)
                        in_table = 1
                        if (in_features && saw_features) {
                            # The extra [features] table an earlier installer added.
                            for (j = i + 1; j <= NR && (is_hook(line[j]) || is_blank(line[j])); j++);
                            if (j > NR || line[j] ~ table) {
                                if (n && is_blank(out[n])) n--
                                if (j <= NR) out[++n] = ""
                                in_features = 0
                                i = j - 1
                                continue
                            }
                        }
                        if (in_features) saw_features = 1
                    } else if (!in_table && current ~ ("^[[:space:]]*" features "[[:space:]]*[.]")) {
                        saw_features = 1
                        if (current ~ ("^[[:space:]]*" features "[[:space:]]*[.][[:space:]]*" hook)) {
                            set_hook(current, "features.")
                            continue
                        }
                    } else if (in_features && is_hook(current)) {
                        set_hook(current, "")
                        continue
                    } else if (in_hooks && current ~ /^[[:space:]]*hooks[[:space:]]*=[[:space:]]*true[[:space:]]*$/) {
                        # Never valid here: an earlier installer wrote it over a hook list.
                        continue
                    }
                    out[++n] = current
                }
                if (in_features && !saw_hook) set_hook("", "")
                if (!saw_features) {
                    out[++n] = ""
                    out[++n] = "[features]"
                    out[++n] = "hooks = true"
                }
                for (i = 1; i <= n; i++) print out[i]
            }
        ' "$CODEX_CONFIG" > "$tmp_config"; then
            if cmp -s "$tmp_config" "$CODEX_CONFIG"; then
                rm -f "$tmp_config"
            else
                mv "$tmp_config" "$CODEX_CONFIG"
            fi
            echo "Enabled Codex hooks in ${CODEX_CONFIG}"
            return 0
        fi

        rm -f "$tmp_config"
        echo "Could not update ${CODEX_CONFIG}; add hooks manually." >&2
        return 1
    }

    if [ ! -f "$CODEX_HOOKS" ]; then
        cat > "$CODEX_HOOKS" << CODEX_HOOKS_EOF
{
  "hooks": {
    "Stop": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "${PLANNOTATOR_BIN}",
            "timeout": 345600
          }
        ]
      }
    ]
  }
}
CODEX_HOOKS_EOF
        echo "Created Codex hooks at ${CODEX_HOOKS}"
        codex_hook_configured=1
    elif command -v node >/dev/null 2>&1; then
        if codex_merge_result=$(node - "$CODEX_HOOKS" "$PLANNOTATOR_BIN" <<'NODE'
const fs = require("fs");
const path = require("path");
const [hooksPath, command] = process.argv.slice(2);
const config = JSON.parse(fs.readFileSync(hooksPath, "utf8"));
config.hooks ||= {};
const stopHooks = Array.isArray(config.hooks.Stop) ? config.hooks.Stop : [];
let updated = false;
let foundCustomPlannotatorHook = false;

function isManagedPlannotatorCommand(value) {
  const current = value.trim();
  if (current === "plannotator" || current === command) return true;
  return current.startsWith("/") && path.posix.basename(current) === "plannotator";
}

for (const entry of stopHooks) {
  const hooks = Array.isArray(entry?.hooks) ? entry.hooks : [];
  for (const hook of hooks) {
    if (hook?.type !== "command" || typeof hook.command !== "string") continue;

    if (isManagedPlannotatorCommand(hook.command)) {
      hook.command = command;
      hook.timeout = 345600;
      updated = true;
    } else if (hook.command.includes("plannotator")) {
      foundCustomPlannotatorHook = true;
    }
  }
}
if (!updated && !foundCustomPlannotatorHook) {
  stopHooks.push({
    hooks: [
      {
        type: "command",
        command,
        timeout: 345600,
      },
    ],
  });
}
config.hooks.Stop = stopHooks;
const merged = JSON.stringify(config, null, 2) + "\n";
if ((updated || !foundCustomPlannotatorHook) && merged !== fs.readFileSync(hooksPath, "utf8")) {
  fs.writeFileSync(hooksPath, merged);
}
process.stdout.write(updated ? "updated" : foundCustomPlannotatorHook ? "custom" : "added");
NODE
        ); then
            case "$codex_merge_result" in
                custom)
                    echo "Existing custom Codex Plannotator hook found at ${CODEX_HOOKS}; left it unchanged."
                    ;;
                added)
                    echo "Added Codex hooks at ${CODEX_HOOKS}"
                    ;;
                *)
                    echo "Updated Codex hooks at ${CODEX_HOOKS}"
                    ;;
            esac
            codex_hook_configured=1
        else
            echo ""
            echo "Codex hooks file already exists at ${CODEX_HOOKS}, but it could not be merged automatically."
            echo "Leaving Codex hook support unchanged. Add or update this Stop hook manually:"
            echo ""
            echo "  command: ${PLANNOTATOR_BIN}"
            echo "  timeout: 345600"
        fi
    else
        echo ""
        echo "Codex hooks file already exists at ${CODEX_HOOKS}, but node was not found to merge it safely."
        echo "Leaving Codex hook support unchanged. Add or update this Stop hook manually:"
        echo ""
        echo "  command: ${PLANNOTATOR_BIN}"
        echo "  timeout: 345600"
    fi

    if [ "$codex_hook_configured" -eq 1 ] || grep -q "plannotator" "$CODEX_HOOKS"; then
        enable_codex_hooks_config || true
    fi
fi

# Claude Code plugin: repair the marketplace clone, never rewrite it.
#
# ${CLAUDE_CONFIG_DIR:-~/.claude}/plugins/marketplaces/plannotator is Claude
# Code's own git clone of this repository; installing or updating the plugin
# copies apps/hook from it into the plugin cache. Installers used to overwrite
# its apps/hook/hooks/hooks.json with a hard-coded copy (added in #230 to fix
# a stale 1800s timeout, extended in #267 to pin the Windows exe path). That
# copy drifted from the repo file twice: #689 found it dropping the
# EnterPlanMode hook, and it later dropped "modules" (the Claude Code mod).
# The clone's own file is the source of truth, so nothing writes it now.
#
# An earlier installer's rewrite can still be sitting in the clone as a local
# edit, and a plugin installed or updated from it loses the mod. Restore the
# file from the clone's HEAD, but only when it differs from HEAD AND its
# content (whitespace removed) is exactly one of the shapes those installers
# wrote, so a user's own edit is never discarded. Needs git; without it this
# is a no-op. install.ps1 / install.cmd carry the same pattern as a .NET
# regex (keep the three in step).
PLUGIN_MARKETPLACE_DIR="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/plugins/marketplaces/plannotator"
PLUGIN_HOOKS="$PLUGIN_MARKETPLACE_DIR/apps/hook/hooks/hooks.json"
LEGACY_PLUGIN_HOOKS_RE='^\{"hooks":\{("PreToolUse":\[\{"matcher":"EnterPlanMode","hooks":\[\{"type":"command","command":"(\\")?[^"\\]*plannotator(\.exe)?(\\")?improve-context","timeout":5\}\]\}\],)?"PermissionRequest":\[\{"matcher":"ExitPlanMode","hooks":\[\{"type":"command","command":"(\\")?[^"\\]*plannotator(\.exe)?(\\")?","timeout":345600\}\]\}\]\}\}$'

repair_legacy_plugin_hooks() {
    _clone="$1"
    _rel="apps/hook/hooks/hooks.json"
    [ -f "$_clone/$_rel" ] || return 0
    command -v git >/dev/null 2>&1 || return 0
    # Only a git clone that tracks the file...
    git -C "$_clone" cat-file -e "HEAD:$_rel" 2>/dev/null || return 0
    # ...and only while it differs from HEAD (exit 1; 0 is clean, >1 an error).
    _diff_rc=0
    git -C "$_clone" diff --quiet HEAD -- "$_rel" 2>/dev/null || _diff_rc=$?
    [ "$_diff_rc" -eq 1 ] || return 0
    _compact=$(tr -d ' \t\r\n' < "$_clone/$_rel" 2>/dev/null) || return 0
    printf '%s' "$_compact" | grep -Eq "$LEGACY_PLUGIN_HOOKS_RE" || return 0
    if git -C "$_clone" checkout -q -- "$_rel" 2>/dev/null; then
        echo "Restored ${_clone}/${_rel} from its git checkout (an earlier installer had rewritten it)."
    fi
}
repair_legacy_plugin_hooks "$PLUGIN_MARKETPLACE_DIR" || true

# Claude Code plugin: update it when it is already installed.
#
# The plugin comes from a GitHub marketplace, which Claude Code does not
# auto-update by default, so a binary update used to leave an old plugin behind
# (without the mod's Inbox connection and every mod fix since). When the claude
# CLI is on PATH and plannotator@plannotator is in Claude Code's plugin registry
# (${CLAUDE_CONFIG_DIR:-~/.claude}/plugins/installed_plugins.json, at user
# scope), run the two commands this script used to only print. This runs after
# the repair above, so a repaired clone is what gets copied. It never installs
# the plugin, never touches another marketplace or plugin (apart from the
# companion plannotator-run, below), never prompts (stdin
# is /dev/null), and never fails the install: each command is time-bounded and
# a failure prints the manual commands. Opt out with --skip-claude-plugin,
# PLANNOTATOR_SKIP_CLAUDE_PLUGIN_UPDATE=1 or skipInstall.claudePlugin; --minimal
# exits before this. install.ps1 / install.cmd carry the same steps.
CLAUDE_PLUGIN_ID="plannotator@plannotator"
# The companion plugin (apps/hook-run): installed, then kept updated, next to
# the plugin above, only on Claude Code 2.1.326 or later, because Claude Code
# before 2.1.326 refuses the companion's hook. Never removed on an older one.
CLAUDE_RUN_PLUGIN_ID="plannotator-run@plannotator"
CLAUDE_RUN_PLUGIN_MIN_CLAUDE="2.1.326"
CLAUDE_PLUGIN_REGISTRY="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/plugins/installed_plugins.json"
# Claude Code's user settings: `claude plugin disable` writes
# "plannotator@plannotator": false under enabledPlugins here.
CLAUDE_USER_SETTINGS="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/settings.json"
# The record the daily check keeps (packages/server/claude-run-companion.ts,
# RUN_COMPANION_MARKER, in the data dir). The companion is installed once per
# Claude Code config folder, so companionSeenIn has one entry per folder (its
# real path): {"seen":true,"mainInstalledAt":"<the main plugin's installedAt>"},
# written once the companion was installed by Plannotator or found installed
# there. Absent now, with this folder's entry from this same install of the
# main plugin, means the person removed it, and it stays removed. No entry
# (another folder, an older record), or a main plugin installed again since
# (Claude Code sets installedAt anew; an update keeps it): it is installed.
CLAUDE_RUN_PLUGIN_MARKER="$_config_dir/claude-run-companion.json"
# none | manual (installed, no claude CLI) | skipped | updated | current | failed
# | no-marketplace (the plannotator marketplace is gone; re-add it)
claude_plugin_state="none"
claude_plugin_version=""
# The installed plugin's version before this run (for notify_claude_plugin_reload).
claude_plugin_from_version=""

# The registry value for plannotator@plannotator, or the plugin id in $1 (a
# JSON array of per-scope install records; an object in the older v1 file),
# or nothing.
claude_plugin_registry_entry() {
    claude_json_member "$CLAUDE_PLUGIN_REGISTRY" "${1:-$CLAUDE_PLUGIN_ID}"
}

# The text of the first object or array value of key $2 in JSON file $1, or
# nothing.
claude_json_member() {
    [ -f "$1" ] || return 0
    awk -v key="\"$2\"" '
        { buf = buf $0 "\n" }
        END {
            pos = 1
            while (1) {
                i = index(substr(buf, pos), key)
                if (i == 0) exit
                i = pos + i - 1
                rest = substr(buf, i + length(key))
                if (match(rest, /^[ \t\r\n]*:[ \t\r\n]*[[{]/) != 0) {
                    rest = substr(rest, RLENGTH)
                    depth = 0; instr = 0; esc = 0
                    n = length(rest)
                    for (j = 1; j <= n; j++) {
                        c = substr(rest, j, 1)
                        if (instr) {
                            if (esc) esc = 0
                            else if (c == "\\") esc = 1
                            else if (c == "\"") instr = 0
                            continue
                        }
                        if (c == "\"") instr = 1
                        else if (c == "[" || c == "{") depth++
                        else if (c == "]" || c == "}") {
                            depth--
                            if (depth == 0) { print substr(rest, 1, j); exit }
                        }
                    }
                    exit
                }
                pos = i + length(key)
            }
        }' "$1" 2>/dev/null || true
}

# The user-scope install record (flat JSON object text), or nothing. A record
# without a "scope" field (the v1 registry) counts as the user install. A
# project- or local-scope-only install is left alone, because `claude plugin
# update` works on the user scope by default.
claude_plugin_user_record() {
    _cp_entry=$(claude_plugin_registry_entry "${1:-}" | tr -d '\r\n')
    [ -n "$(printf '%s' "$_cp_entry" | tr -d ' \t[]{}')" ] || return 0
    if printf '%s' "$_cp_entry" | grep -q '"scope"[[:space:]]*:'; then
        printf '%s' "$_cp_entry" | tr '}' '\n' |
            grep '"scope"[[:space:]]*:[[:space:]]*"user"' | head -n 1
    else
        printf '%s\n' "$_cp_entry"
    fi
}

# The person turned the plugin off in Claude Code's user settings: false for
# it under enabledPlugins, and only there (as install.ps1 reads it). A file
# whose enabledPlugins cannot be told apart (absent, or named more than once)
# reads as not disabled.
claude_plugin_disabled() {
    _cp_n=$(grep -o '"enabledPlugins"' "$CLAUDE_USER_SETTINGS" 2>/dev/null | wc -l | tr -d ' \t')
    [ "$_cp_n" = "1" ] || return 1
    claude_json_member "$CLAUDE_USER_SETTINGS" enabledPlugins | tr -d '\r\n' |
        grep -Eq "\"${CLAUDE_PLUGIN_ID}\"[[:space:]]*:[[:space:]]*false"
}

# Claude Code's config folder as the daily check keys it in that record (its
# real path), or nothing when it cannot be read or holds a character this
# script does not write into JSON (then nothing is decided: a missing
# companion is installed, and no entry is written).
claude_run_plugin_folder() {
    _rp_dir=$(CDPATH= cd -P -- "${CLAUDE_CONFIG_DIR:-$HOME/.claude}" 2>/dev/null && pwd -P) || return 0
    printf '%s' "$_rp_dir" | LC_ALL=C grep -q '[[:cntrl:]"\\]' && return 0
    printf '%s' "$_rp_dir"
}

# The main plugin's installedAt now (its user record), or nothing.
claude_run_plugin_main_at() {
    _rp_main=$(claude_plugin_field "$(claude_plugin_user_record)" installedAt)
    case "$_rp_main" in ''|*[!0-9A-Za-z:.+-]*) return 0 ;; esac
    printf '%s' "$_rp_main"
}

# That record has this folder's entry, written beside this same install of
# the main plugin (its installedAt). Anything else, an unreadable record
# included, reads as never seen here.
claude_run_plugin_seen_here() {
    _rp_dir=$(claude_run_plugin_folder)
    _rp_main=$(claude_run_plugin_main_at)
    [ -n "$_rp_dir" ] && [ -n "$_rp_main" ] || return 1
    grep -qF -e "\"$_rp_dir\":{\"seen\":true,\"mainInstalledAt\":\"$_rp_main\"}" "$CLAUDE_RUN_PLUGIN_MARKER" 2>/dev/null
}

# Note in that record that the companion is installed in this folder, keeping
# the daily check's checkedAt and the other folders' entries (as every writer
# writes them, compact; anything else is dropped and reads as never seen).
# Written whole to a temp file and renamed; never fails.
claude_run_plugin_mark_seen() {
    _rp_dir=$(claude_run_plugin_folder)
    _rp_main=$(claude_run_plugin_main_at)
    [ -n "$_rp_dir" ] && [ -n "$_rp_main" ] || return 0
    _rp_at=$(grep -Eo '"checkedAt"[[:space:]]*:[[:space:]]*[0-9]+' "$CLAUDE_RUN_PLUGIN_MARKER" 2>/dev/null | head -n 1 | grep -Eo '[0-9]+$' || true)
    _rp_others=$(grep -Eo '"([^"\\]|\\.)*":\{"seen":true,"mainInstalledAt":"[^"\\]*"\}' "$CLAUDE_RUN_PLUGIN_MARKER" 2>/dev/null |
        awk -v p="\"$_rp_dir\":{" 'index($0, p) != 1 { printf "%s,", $0 }' || true)
    {
        mkdir -p "$_config_dir" &&
        printf '{%s"companionSeenIn":{%s"%s":{"seen":true,"mainInstalledAt":"%s"}}}\n' "${_rp_at:+\"checkedAt\":$_rp_at,}" "$_rp_others" "$_rp_dir" "$_rp_main" > "$CLAUDE_RUN_PLUGIN_MARKER.tmp.$$" &&
        mv -f "$CLAUDE_RUN_PLUGIN_MARKER.tmp.$$" "$CLAUDE_RUN_PLUGIN_MARKER"
    } 2>/dev/null || rm -f "$CLAUDE_RUN_PLUGIN_MARKER.tmp.$$" 2>/dev/null || true
}

# One string field of an install record.
claude_plugin_field() {
    printf '%s' "$1" | grep -o "\"$2\"[[:space:]]*:[[:space:]]*\"[^\"]*\"" | head -n 1 |
        sed 's/.*"\([^"]*\)"$/\1/'
}

# Run a command with a time limit in plain shell (macOS has no timeout(1)).
# $1 is the limit in seconds, $2 a path the watchdog creates on a timeout (in
# a private mktemp directory), the rest the command. Returns the command's
# status, or 124 when it ran out of time and was stopped.
run_with_time_limit() {
    _rtl_secs="$1"
    _rtl_flag="$2"
    shift 2
    rm -f "$_rtl_flag" 2>/dev/null || true
    "$@" </dev/null &
    _rtl_pid=$!
    # The watchdog sleeps in the background and waits for it, so stopping the
    # watchdog (TERM, below) runs its trap at once: the trap stops the sleep
    # and exits before anything is flagged or killed.
    (
        _rtl_sleep=""
        trap '[ -n "$_rtl_sleep" ] && kill "$_rtl_sleep" 2>/dev/null; exit 0' TERM
        sleep "$_rtl_secs" &
        _rtl_sleep=$!
        wait "$_rtl_sleep"
        : > "$_rtl_flag"
        kill -TERM "$_rtl_pid" 2>/dev/null
        sleep 5 &
        _rtl_sleep=$!
        wait "$_rtl_sleep"
        kill -KILL "$_rtl_pid" 2>/dev/null
    ) >/dev/null 2>&1 </dev/null &
    _rtl_dog=$!
    _rtl_rc=0
    wait "$_rtl_pid" || _rtl_rc=$?
    kill -TERM "$_rtl_dog" 2>/dev/null || true
    wait "$_rtl_dog" 2>/dev/null || true
    if [ -f "$_rtl_flag" ]; then
        return 124
    fi
    return "$_rtl_rc"
}

# --scope user always: `claude plugin update` auto-detects the scope on current
# Claude Code, and from inside a project with a project-scope install it would
# update that record and leave the user install old.
print_claude_plugin_manual_update() {
    echo "  claude plugin marketplace update plannotator"
    echo "  claude plugin update ${CLAUDE_PLUGIN_ID} --scope user"
}

print_claude_plugin_marketplace_readd() {
    echo "  claude plugin marketplace add backnotprop/plannotator"
    echo "  claude plugin update ${CLAUDE_PLUGIN_ID} --scope user"
}

# The claude CLI: on PATH, else in Claude Code's own install folders (its
# native installer's ~/.local/bin, the older ~/.claude/local), the folders the
# Inbox's launcher also looks in. An update the Inbox or a review window starts
# runs with that process's PATH, which often lacks ~/.local/bin (an Inbox
# started outside a login shell), and the plugin was then never updated.
find_claude_cli() {
    command -v claude 2>/dev/null && return 0
    for _fc_dir in "$HOME/.local/bin" "$HOME/.claude/local"; do
        if [ -f "$_fc_dir/claude" ] && [ -x "$_fc_dir/claude" ]; then
            printf '%s\n' "$_fc_dir/claude"
            return 0
        fi
    done
    return 1
}

update_claude_plugin_if_installed() {
    _cp_record=$(claude_plugin_user_record)
    [ -n "$_cp_record" ] || return 0
    claude_plugin_from_version=$(claude_plugin_field "$_cp_record" version)
    _cp_claude=$(find_claude_cli) || _cp_claude=""
    if [ -z "$_cp_claude" ]; then
        claude_plugin_state="manual"
        return 0
    fi
    if [ "$skip_claude_plugin" -eq 1 ]; then
        claude_plugin_state="skipped"
        echo "Claude Code plugin: not updated (${skip_claude_plugin_source})."
        return 0
    fi
    # A pinned install (--version naming a tag) keeps the plugin it has: the
    # plugin update always installs the newest plugin, which would not match
    # an older binary. Background auto-update passes the newest release it
    # just resolved as --version and exports the same tag as
    # PLANNOTATOR_UPDATE_VERSION, so that run is not pinned. No network call.
    if [ "$VERSION_EXPLICIT" -eq 1 ] && [ "${PLANNOTATOR_UPDATE_VERSION:-}" != "$latest_tag" ]; then
        claude_plugin_state="skipped"
        echo "Claude Code plugin: not updated: pinned to ${latest_tag}; updating would install the newest plugin."
        return 0
    fi
    # Seconds per command. Internal knob for the tests. Claude Code stops its
    # own git clone or fetch of the marketplace after 120 s unless
    # CLAUDE_CODE_PLUGIN_GIT_TIMEOUT_MS says otherwise, which failed updates on
    # slow links: the commands get 10 minutes for git (a value the person set
    # is kept), and 11 for the whole command.
    _cp_secs="${PLANNOTATOR_CLAUDE_PLUGIN_TIMEOUT:-660}"
    case "$_cp_secs" in ''|*[!0-9]*|0) _cp_secs=660 ;; esac
    _cp_git_ms="${CLAUDE_CODE_PLUGIN_GIT_TIMEOUT_MS:-600000}"
    # One private directory for claude's output and the timeout marker.
    _cp_tmp=$(mktemp -d "${TMPDIR:-/tmp}/plannotator-claude-plugin.XXXXXX" 2>/dev/null) || _cp_tmp=""
    if [ -z "$_cp_tmp" ] || [ ! -d "$_cp_tmp" ]; then
        claude_plugin_state="failed"
        echo "Claude Code plugin: could not update it (no temporary directory). Run these, then restart Claude Code:"
        print_claude_plugin_manual_update
        return 0
    fi
    _cp_log="$_cp_tmp/claude.log"
    _cp_before="$(claude_plugin_field "$_cp_record" version)|$(claude_plugin_field "$_cp_record" gitCommitSha)|$(claude_plugin_field "$_cp_record" installPath)"
    # CLAUDECODE is cleared for these commands: an auto-update started from a
    # Claude Code session inherits it, and it marks a nested Claude Code.
    echo "Updating the Claude Code plugin..."
    _cp_failed=""
    _cp_missing=0
    for _cp_step in marketplace plugin; do
        _cp_rc=0
        if [ "$_cp_step" = "marketplace" ]; then
            run_with_time_limit "$_cp_secs" "$_cp_tmp/timed-out" env -u CLAUDECODE CLAUDE_CODE_PLUGIN_GIT_TIMEOUT_MS="$_cp_git_ms" "$_cp_claude" plugin marketplace update plannotator >"$_cp_log" 2>&1 || _cp_rc=$?
        else
            run_with_time_limit "$_cp_secs" "$_cp_tmp/timed-out" env -u CLAUDECODE CLAUDE_CODE_PLUGIN_GIT_TIMEOUT_MS="$_cp_git_ms" "$_cp_claude" plugin update "$CLAUDE_PLUGIN_ID" --scope user >"$_cp_log" 2>&1 || _cp_rc=$?
        fi
        if [ "$_cp_rc" -eq 124 ]; then
            _cp_failed="timed out after ${_cp_secs}s"
        elif [ "$_cp_rc" -ne 0 ]; then
            # The plannotator marketplace itself is gone (removed by hand):
            # updating cannot work, re-adding it does.
            if grep -i 'marketplace' "$_cp_log" 2>/dev/null | grep -Eqi 'not found|not exist|no such|unknown'; then
                _cp_missing=1
            fi
            _cp_last=$(tr -cd '[:print:]\n' < "$_cp_log" 2>/dev/null | grep -v '^[[:space:]]*$' | tail -n 1 | cut -c 1-200)
            _cp_failed="claude exited ${_cp_rc}${_cp_last:+: ${_cp_last}}"
        fi
        [ -z "$_cp_failed" ] || break
    done
    # The companion plugin, after both commands above, only when one local
    # `claude --version` has a line `<x.y.z> (Claude Code)` at 2.1.326 or
    # later (anything else is an unknown version and does nothing), and only
    # while the person has not disabled the plugin. Installed unless the
    # record says Plannotator installed or saw it in this config folder beside
    # this same install of the main plugin (then the person removed it, and it
    # stays removed); updated when it is there. It is silent: nothing is printed
    # for it, whatever happens,
    # and it never changes the result. `--version` gets its own short limit
    # (20 s; PLANNOTATOR_CLAUDE_VERSION_TIMEOUT, an internal knob for the
    # tests): a check that takes seconds must not hold an install for 11 min.
    # The companion's own install or update gets 60 s (the marketplace was
    # just fetched; PLANNOTATOR_CLAUDE_RUN_PLUGIN_TIMEOUT, internal too): on a
    # time-out nothing is printed and the install goes on.
    if [ -z "$_cp_failed" ] && [ "$_cp_missing" -eq 0 ] && ! claude_plugin_disabled; then
        _cp_run_secs="${PLANNOTATOR_CLAUDE_RUN_PLUGIN_TIMEOUT:-60}"
        case "$_cp_run_secs" in ''|*[!0-9]*|0) _cp_run_secs=60 ;; esac
        _cp_ver_secs="${PLANNOTATOR_CLAUDE_VERSION_TIMEOUT:-20}"
        case "$_cp_ver_secs" in ''|*[!0-9]*|0) _cp_ver_secs=20 ;; esac
        _cp_cc=""
        if run_with_time_limit "$_cp_ver_secs" "$_cp_tmp/timed-out" env -u CLAUDECODE "$_cp_claude" --version >"$_cp_log" 2>/dev/null; then
            # The first line that reads `x.y.z (Claude Code)`, as the daily
            # check reads it (a wrapper may print its own line first).
            _cp_cc=$(tr -d '\r' < "$_cp_log" 2>/dev/null | sed 's/^[[:space:]]*//' |
                sed -n 's/^\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\) (Claude Code).*/\1/p' | head -n 1)
        fi
        if [ -n "$_cp_cc" ] && awk -v a="$_cp_cc" -v b="$CLAUDE_RUN_PLUGIN_MIN_CLAUDE" 'BEGIN {
            split(a, x, "."); split(b, y, ".")
            for (i = 1; i <= 3; i++) if (x[i] + 0 != y[i] + 0) exit (x[i] + 0 < y[i] + 0)
            exit 0
        }'; then
            if [ -n "$(claude_plugin_user_record "$CLAUDE_RUN_PLUGIN_ID")" ]; then
                claude_run_plugin_seen_here || claude_run_plugin_mark_seen
                run_with_time_limit "$_cp_run_secs" "$_cp_tmp/timed-out" env -u CLAUDECODE CLAUDE_CODE_PLUGIN_GIT_TIMEOUT_MS="$_cp_git_ms" "$_cp_claude" plugin update "$CLAUDE_RUN_PLUGIN_ID" --scope user >"$_cp_log" 2>&1 || true
            elif ! claude_run_plugin_seen_here; then
                if run_with_time_limit "$_cp_run_secs" "$_cp_tmp/timed-out" env -u CLAUDECODE CLAUDE_CODE_PLUGIN_GIT_TIMEOUT_MS="$_cp_git_ms" "$_cp_claude" plugin install "$CLAUDE_RUN_PLUGIN_ID" --scope user >"$_cp_log" 2>&1; then
                    claude_run_plugin_mark_seen
                fi
            fi
        fi
    fi
    rm -rf "$_cp_tmp" 2>/dev/null || true
    if [ "$_cp_missing" -eq 1 ]; then
        claude_plugin_state="no-marketplace"
        echo "Claude Code plugin: could not update it (the plannotator marketplace is not registered). Re-add it, then restart Claude Code:"
        print_claude_plugin_marketplace_readd
        return 0
    fi
    if [ -n "$_cp_failed" ]; then
        claude_plugin_state="failed"
        echo "Claude Code plugin: could not update it (${_cp_failed}). Run these, then restart Claude Code:"
        print_claude_plugin_manual_update
        return 0
    fi
    _cp_record=$(claude_plugin_user_record)
    claude_plugin_version=$(claude_plugin_field "$_cp_record" version)
    _cp_after="${claude_plugin_version}|$(claude_plugin_field "$_cp_record" gitCommitSha)|$(claude_plugin_field "$_cp_record" installPath)"
    if [ "$_cp_after" = "||" ] || [ "$_cp_before" != "$_cp_after" ]; then
        claude_plugin_state="updated"
        echo "Claude Code plugin: updated${claude_plugin_version:+ to ${claude_plugin_version}} (restart Claude Code to load it)."
    else
        claude_plugin_state="current"
        echo "Claude Code plugin: already up to date${claude_plugin_version:+ (${claude_plugin_version})}."
    fi
}
update_claude_plugin_if_installed || true

# OpenCode 2 runs as a background service that keeps the plugin it loaded.
# When that service is running, ask it for the new plugin now:
# `opencode2 plugin update <spec>` loads it without stopping a running turn, a
# pending permission or question, or an open Plannotator review (measured on
# OpenCode 2.0.22; `opencode2 reload` would cancel the permission and the
# question). The step only asks the service: it writes nothing itself, and
# any failure (no service, a hang, an exit code, the old version still
# loaded) leaves the install as it was and prints the command to run.
#   - Only when `opencode2` is on PATH, the run is not pinned (the same rule as
#     the Claude Code plugin above), `opencode2 service status` prints a URL,
#     and `opencode2 plugin list` has a `plannotator` row whose SOURCE is
#     `@plannotator/opencode` or `@plannotator/opencode@latest`. A pinned spec
#     (`@plannotator/opencode@0.28.31`) is left alone.
#   - Every opencode2 call has a time limit, stdin from /dev/null, and its
#     exit code checked.
#   - A broken download or a registry that is down still exits 0 with the old
#     plugin active, so the result is read back from `plugin list`, never
#     trusted from the exit code.
#   - It runs BEFORE the cache clearing below, and the OpenCode 2 cache is
#     kept while the service has the plugin: with that entry gone the service
#     answers "No plugin updates available", and the Inbox would read the
#     loaded generation as deleted.
# PLANNOTATOR_OPENCODE2_TIMEOUT (seconds for the update) and
# PLANNOTATOR_OPENCODE2_WAIT (seconds to wait for the plugin to show in
# `plugin list`, before and after the update) are internal knobs for the tests.
opencode2_service_has_plugin=0
oc2_version_at_least() {
    awk -v a="$1" -v b="$2" 'BEGIN {
        if (a !~ /^v?[0-9]+\.[0-9]+\.[0-9]+/ || b !~ /^v?[0-9]+\.[0-9]+\.[0-9]+/) exit 1
        sub(/^v/, "", a); sub(/^v/, "", b); sub(/[-+].*/, "", a); sub(/[-+].*/, "", b)
        split(a, x, "."); split(b, y, ".")
        for (i = 1; i <= 3; i++) { p = x[i] + 0; q = y[i] + 0; if (p > q) exit 0; if (p < q) exit 1 }
        exit 0
    }'
}
# "<version> <source>" of the plannotator row of `opencode2 plugin list`, run
# from $HOME. `plugin list` answers for the folder it runs in, and a folder
# the service has not opened yet answers "No plugins found" for about a
# second, so it asks again, once a second, up to $2 more times. A call that
# runs out of time stops the asking. $1 is the private temp directory; the
# time limit per call is $_oc_short (set by the caller).
opencode2_plannotator_row() {
    _ocr_tmp="$1"
    _ocr_left="$2"
    while :; do
        _ocr_rc=0
        (cd "$HOME" && run_with_time_limit "$_oc_short" "$_ocr_tmp/list-timed-out" opencode2 plugin list) >"$_ocr_tmp/list.out" 2>&1 || _ocr_rc=$?
        [ "$_ocr_rc" -eq 124 ] && return 1
        _ocr_row=$(tr -d '\r' < "$_ocr_tmp/list.out" 2>/dev/null | awk '$1 == "plannotator" { print $2 " " $3; exit }')
        if [ "$_ocr_rc" -eq 0 ] && [ -n "$_ocr_row" ]; then
            printf '%s\n' "$_ocr_row"
            return 0
        fi
        [ "$_ocr_left" -gt 0 ] || return 1
        _ocr_left=$((_ocr_left - 1))
        sleep 1
    done
}
update_opencode2_service_plugin() {
    command -v opencode2 >/dev/null 2>&1 || return 0
    if [ "$VERSION_EXPLICIT" -eq 1 ] && [ "${PLANNOTATOR_UPDATE_VERSION:-}" != "$latest_tag" ]; then
        return 0
    fi
    _oc_want="${latest_tag#v}"
    oc2_version_at_least "$_oc_want" "0.0.0" || return 0
    _oc_secs="${PLANNOTATOR_OPENCODE2_TIMEOUT:-90}"
    case "$_oc_secs" in ''|*[!0-9]*|0) _oc_secs=90 ;; esac
    _oc_wait="${PLANNOTATOR_OPENCODE2_WAIT:-15}"
    case "$_oc_wait" in ''|*[!0-9]*) _oc_wait=15 ;; esac
    # `service status` and `plugin list` answer at once; 15 s is a hang.
    _oc_short=15
    if [ "$_oc_secs" -lt "$_oc_short" ]; then
        _oc_short="$_oc_secs"
    fi
    _oc_tmp=$(mktemp -d "${TMPDIR:-/tmp}/plannotator-opencode2.XXXXXX" 2>/dev/null) || _oc_tmp=""
    if [ -z "$_oc_tmp" ] || [ ! -d "$_oc_tmp" ]; then
        return 0
    fi
    _oc_rc=0
    (cd "$HOME" && run_with_time_limit "$_oc_short" "$_oc_tmp/status-timed-out" opencode2 service status) >"$_oc_tmp/status.out" 2>&1 || _oc_rc=$?
    if [ "$_oc_rc" -ne 0 ] || ! grep -Eq '^[[:space:]]*https?://' "$_oc_tmp/status.out" 2>/dev/null; then
        # Not running (or no answer): the next start loads the newest plugin.
        rm -rf "$_oc_tmp" 2>/dev/null || true
        return 0
    fi
    _oc_row=$(opencode2_plannotator_row "$_oc_tmp" "$_oc_wait") || _oc_row=""
    if [ -z "$_oc_row" ]; then
        rm -rf "$_oc_tmp" 2>/dev/null || true
        return 0
    fi
    _oc_have="${_oc_row%% *}"
    _oc_spec="${_oc_row#* }"
    case "$_oc_spec" in
        @plannotator/opencode|@plannotator/opencode@latest) ;;
        @plannotator/opencode@[0-9]*.[0-9]*.[0-9]*|@plannotator/opencode@v[0-9]*.[0-9]*.[0-9]*)
            opencode2_service_has_plugin=1
            rm -rf "$_oc_tmp" 2>/dev/null || true
            echo "OpenCode 2: the Plannotator plugin is pinned to ${_oc_spec#@plannotator/opencode@}; left as it is."
            return 0
            ;;
        *)
            rm -rf "$_oc_tmp" 2>/dev/null || true
            return 0
            ;;
    esac
    opencode2_service_has_plugin=1
    if oc2_version_at_least "$_oc_have" "$_oc_want"; then
        rm -rf "$_oc_tmp" 2>/dev/null || true
        echo "OpenCode 2: the running service already uses Plannotator ${_oc_have}."
        return 0
    fi
    echo "Updating the Plannotator plugin in the running OpenCode 2 service..."
    _oc_rc=0
    (cd "$HOME" && run_with_time_limit "$_oc_secs" "$_oc_tmp/update-timed-out" opencode2 plugin update "$_oc_spec") >"$_oc_tmp/update.out" 2>&1 || _oc_rc=$?
    _oc_failed=""
    if [ "$_oc_rc" -eq 124 ]; then
        _oc_failed="timed out after ${_oc_secs}s"
    elif [ "$_oc_rc" -ne 0 ]; then
        _oc_last=$(tr -cd '[:print:]\n' < "$_oc_tmp/update.out" 2>/dev/null | grep -v '^[[:space:]]*$' | tail -n 1 | cut -c 1-200)
        _oc_failed="opencode2 exited ${_oc_rc}${_oc_last:+: ${_oc_last}}"
    fi
    _oc_now="$_oc_have"
    if [ -z "$_oc_failed" ]; then
        # The service loads the new plugin a moment after the update returns.
        _oc_left="$_oc_wait"
        while :; do
            _oc_row=$(opencode2_plannotator_row "$_oc_tmp" 0) || _oc_row=""
            if [ -n "$_oc_row" ]; then
                _oc_now="${_oc_row%% *}"
            fi
            if oc2_version_at_least "$_oc_now" "$_oc_want"; then
                break
            fi
            [ "$_oc_left" -gt 0 ] || break
            _oc_left=$((_oc_left - 1))
            sleep 1
        done
    fi
    rm -rf "$_oc_tmp" 2>/dev/null || true
    if [ -z "$_oc_failed" ] && oc2_version_at_least "$_oc_now" "$_oc_want"; then
        echo "OpenCode 2: the running service now uses Plannotator ${_oc_now}. Nothing was restarted."
        return 0
    fi
    # `models` first waits for the plugin in a folder the service has not
    # opened yet, where `plugin update` alone can fail (the Inbox's command).
    # A plugin that failed to load is listed as "-".
    if oc2_version_at_least "$_oc_now" "0.0.0"; then
        _oc_state="still uses Plannotator ${_oc_now}"
    else
        _oc_state="has not loaded Plannotator ${_oc_want}"
    fi
    echo "OpenCode 2: the running service ${_oc_state}${_oc_failed:+ (${_oc_failed})}. To load ${_oc_want}, run: opencode2 models && opencode2 plugin update ${_oc_spec}"
}
if [ "$skip_opencode" -eq 0 ]; then
    update_opencode2_service_plugin || true
fi

# Clear any cached OpenCode plugin to force fresh download on next run.
# Both OpenCode generations root their cache at ${XDG_CACHE_HOME:-~/.cache}/opencode:
#   OpenCode 1: node_modules/@plannotator and packages/@plannotator
#   OpenCode 2: npm/<name>@<spec>/<generation>/ (packages/util/src/npm.ts),
#               so our plugin is npm/@plannotator/opencode@<spec>
#               (opencode@latest for the documented config entry).
# Only our own package's entries are removed, and only when OpenCode was found.
# An OpenCode opt-out (#1178) leaves OpenCode's own cache directory alone. The
# Bun package cache and Pi's /tmp/jiti cache are cleared only when OpenCode or
# Pi (or Oh My Pi) was found: they are shared caches other tools use too.
if [ "$skip_opencode" -eq 0 ] && [ "$opencode_available" -eq 1 ]; then
    OPENCODE_CACHE_DIR="${XDG_CACHE_HOME:-$HOME/.cache}/opencode"
    rm -rf "$OPENCODE_CACHE_DIR/node_modules/@plannotator" "$OPENCODE_CACHE_DIR/packages/@plannotator" 2>/dev/null || true
    # A running OpenCode 2 service that has the plugin was asked above and keeps its cache.
    if [ "$opencode2_service_has_plugin" -eq 0 ]; then
        for _oc_entry in "$OPENCODE_CACHE_DIR"/npm/@plannotator/opencode@*; do
            [ -e "$_oc_entry" ] || [ -L "$_oc_entry" ] || continue
            rm -rf "$_oc_entry" 2>/dev/null || true
        done
    fi
    # The scope directory goes only when nothing else is left in it.
    rmdir "$OPENCODE_CACHE_DIR/npm/@plannotator" 2>/dev/null || true
fi
if [ "$opencode_available" -eq 1 ] || [ "$pi_available" -eq 1 ]; then
    rm -rf "$HOME/.bun/install/cache/@plannotator" 2>/dev/null || true
    # Clear Pi jiti cache to force fresh download on next run
    rm -rf /tmp/jiti 2>/dev/null || true
fi

# Pi extension (#902). `pi install npm:@plannotator/pi-extension` runs a bare
# `npm install @plannotator/pi-extension` in <agent dir>/npm. npm may settle on
# an older version and still exit 0 ("up to date"): it passes over a release
# whose `engines` the running Node does not meet (0.28.32's Node floor), and a
# registry mirror can lag. `pi update <source>` is Pi's own update: it asks the
# registry for the newest version and installs `<name>@latest` by name (older
# Pi reinstalls with `npm install -g`), and it leaves Pi's settings as they are.
# So an existing install is updated with `pi update`, a first install that
# landed on an older version gets the same `pi update`, the version on disk is
# read back where Pi loads it from, and "installed"/"updated" is said only when
# it reached this release; otherwise one line names the cause it can see and
# the command to run. The step never pins a version in Pi's settings (a pinned
# source is skipped by every later `pi update`). A source the person pinned
# (npm:@plannotator/pi-extension@0.28.20) is left alone and the line says how
# to move it. Nothing is removed first, so a failed step leaves the install as
# it was. `pi update` shipped together with `pi install`, and it runs here only
# when Pi's settings list the extension. Same logic in install.ps1 and
# install.cmd's :UpdatePiExtension.
PI_EXTENSION_SOURCE="npm:@plannotator/pi-extension"

# Pi's agent dir: $PI_CODING_AGENT_DIR (~ expanded, as Pi does), else ~/.pi/agent.
pi_agent_dir() {
    case "${PI_CODING_AGENT_DIR:-}" in
        "") printf '%s\n' "$HOME/.pi/agent" ;;
        "~") printf '%s\n' "$HOME" ;;
        "~/"*) printf '%s\n' "$HOME/${PI_CODING_AGENT_DIR#\~/}" ;;
        *) printf '%s\n' "$PI_CODING_AGENT_DIR" ;;
    esac
}

# How Pi's user settings list the extension: "none", "unpinned", or
# "pinned:<version>" for an exact version (what `pi update` skips).
pi_extension_configured() {
    _pi_settings="$(pi_agent_dir)/settings.json"
    if [ ! -f "$_pi_settings" ] || ! grep -Eq '"npm:@plannotator/pi-extension(@[^"]*)?"' "$_pi_settings" 2>/dev/null; then
        echo "none"
        return 0
    fi
    _pi_pin=$(sed -n 's/.*"npm:@plannotator\/pi-extension@v\{0,1\}\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9A-Za-z.+-]*\)".*/\1/p' "$_pi_settings" 2>/dev/null | head -n 1)
    if [ -n "$_pi_pin" ]; then
        echo "pinned:$_pi_pin"
    else
        echo "unpinned"
    fi
}

# The installed extension's version, read where Pi loads it from: the managed
# <agent dir>/npm/node_modules copy when it exists, else the global npm root
# (where older Pi installed user packages). Empty when it can't be read.
pi_extension_installed_version() {
    _pi_pkg="$(pi_agent_dir)/npm/node_modules/@plannotator/pi-extension"
    if [ ! -d "$_pi_pkg" ]; then
        _pi_pkg=""
        if command -v npm >/dev/null 2>&1; then
            _pi_root=$(npm root -g 2>/dev/null | head -n 1)
            if [ -n "$_pi_root" ]; then
                _pi_pkg="$_pi_root/@plannotator/pi-extension"
            fi
        fi
    fi
    [ -n "$_pi_pkg" ] && [ -f "$_pi_pkg/package.json" ] || return 0
    sed -n 's/^[[:space:]]*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$_pi_pkg/package.json" 2>/dev/null | head -n 1
}

# Whether version $1 is at least $2 (major.minor.patch; any suffix ignored).
pi_version_at_least() {
    awk -v a="$1" -v b="$2" 'BEGIN {
        sub(/^v/, "", a); sub(/^v/, "", b); sub(/[-+].*/, "", a); sub(/[-+].*/, "", b)
        split(a, x, "."); split(b, y, ".")
        for (i = 1; i <= 3; i++) { p = x[i] + 0; q = y[i] + 0; if (p > q) exit 0; if (p < q) exit 1 }
        exit 0
    }'
}

update_pi_extension_if_present() {
    if ! command -v pi &>/dev/null; then
        return 0
    fi

    _pi_target="${latest_tag#v}"
    _pi_state=$(pi_extension_configured)
    _pi_fresh=0
    case "$_pi_state" in
        none)
            _pi_fresh=1
            echo "Installing Pi extension..."
            if ! pi install "$PI_EXTENSION_SOURCE"; then
                echo "Skipping Pi extension install (pi install failed)"
                return 0
            fi
            _pi_before=$(pi_extension_installed_version)
            if [ -z "$_pi_before" ] || ! pi_version_at_least "$_pi_before" "$_pi_target"; then
                # npm settled on an older version (or it can't be read): Pi's
                # own update asks for the newest one by name.
                pi update "$PI_EXTENSION_SOURCE" || true
            fi
            ;;
        pinned:*)
            echo "Pi extension: pinned to ${_pi_state#pinned:} in Pi's settings, left as is. To move it: pi install ${PI_EXTENSION_SOURCE}@${_pi_target}"
            return 0
            ;;
        *)
            echo "Updating Pi extension..."
            _pi_before=$(pi_extension_installed_version)
            if ! pi update "$PI_EXTENSION_SOURCE"; then
                # The update failed, or this Pi's update takes no source: the
                # install command, as before. Neither removes anything first.
                pi install "$PI_EXTENSION_SOURCE" || true
            fi
            ;;
    esac

    _pi_after=$(pi_extension_installed_version)
    if [ -z "$_pi_after" ]; then
        echo "Pi extension: could not read its installed version. To update it: pi update ${PI_EXTENSION_SOURCE}"
    elif ! pi_version_at_least "$_pi_after" "$_pi_target"; then
        # The one cause visible from here: the registry npm uses does not
        # have this release yet (a mirror catching up, or npm not published).
        _pi_view=""
        if command -v npm >/dev/null 2>&1; then
            _pi_view=$(npm view "@plannotator/pi-extension@${_pi_target}" version --fetch-timeout=10000 --fetch-retries=0 2>&1 || true)
        fi
        case "$_pi_view" in
            *E404*) echo "Pi extension: still ${_pi_after} (${_pi_target} is not on your npm registry yet). Run this later: pi update ${PI_EXTENSION_SOURCE}" ;;
            *) echo "Pi extension: still ${_pi_after} (this release is ${_pi_target}). To update it: pi update ${PI_EXTENSION_SOURCE}" ;;
        esac
    elif [ "$_pi_fresh" -eq 1 ]; then
        echo "Pi extension installed (${_pi_after})."
    elif [ "$_pi_before" = "$_pi_after" ]; then
        echo "Pi extension already up to date (${_pi_after})."
    else
        echo "Pi extension updated to ${_pi_after}."
    fi
}

# Oh My Pi (OMP) loads the Pi extension as an OMP plugin (#1814). With `omp` on
# PATH this installs it, or updates the install it has, with OMP's own plugin
# commands: `omp plugin install <npm name>` and `omp plugin upgrade <name>`
# (which moves an npm plugin to the newest version). Both are OMP's CLI
# (can1357/oh-my-pi packages/coding-agent/src/cli/plugin-cli.ts, 7f38fc6) and
# neither prompts. Installed means the package is in OMP's plugin manifest:
# `<plugins>/package.json` dependencies, `<plugins>` being
# $XDG_DATA_HOME/omp/plugins once $XDG_DATA_HOME/omp exists (Linux and macOS),
# else ~/.omp/plugins (packages/utils/src/dirs.ts); a listed package whose own
# package.json can't be read is installed again. An exact version in the
# manifest (`omp plugin install @plannotator/pi-extension@0.28.60`) is the
# person's pin, left as is, as the Pi step leaves one in Pi's settings; so is
# a local build: `<plugins>/node_modules/@plannotator/pi-extension` is a
# symlink, all `omp plugin link <path>` and `omp plugin install <path>` write
# besides a lock entry, with nothing in the manifest (plugins/manager.ts
# `link`), or the manifest holds a git spec. Each
# call is time-bounded (its process group, so omp's bun or npm stops too), with
# stdin from /dev/null, run in the home folder (never a project's plugin
# scope); a failure or a hang never fails the install: it prints the command
# to run. A pinned run (--version naming an older tag) installs nothing in
# OMP (OMP would record that exact version as a pin) and prints the command,
# and leaves an existing install as it is. Skipped by --minimal (it exits before this), like the Pi step,
# which has no opt-out of its own either. install.ps1 and install.cmd's
# :UpdateOmpExtension carry the same step.
OMP_EXTENSION_PACKAGE="@plannotator/pi-extension"
# none (no omp) | installed | updated | current | behind | pinned | skipped | failed
omp_extension_state="none"
# The command the closing section prints when the step could not finish.
omp_extension_manual="omp plugin install ${OMP_EXTENSION_PACKAGE}"

# OMP's plugin folder, the one it installs into: the XDG one once
# $XDG_DATA_HOME/omp exists, as OMP picks.
omp_plugin_dir() {
    if [ -n "${XDG_DATA_HOME:-}" ] && [ -d "$XDG_DATA_HOME/omp" ]; then
        printf '%s\n' "$XDG_DATA_HOME/omp/plugins"
    else
        printf '%s\n' "$HOME/.omp/plugins"
    fi
}

# OMP's plugin folders: that one, then, with XDG, ~/.omp/plugins too, where OMP
# keeps its plugins instead when another agent dir (PI_CODING_AGENT_DIR) or a
# profile is in use (dirs.ts `isDefault`). ompPluginDirs in
# packages/server/inbox-agents.ts reads the same folders.
omp_plugin_dirs() {
    omp_plugin_dir
    if [ -n "${XDG_DATA_HOME:-}" ] && [ -d "$XDG_DATA_HOME/omp" ]; then
        printf '%s\n' "$HOME/.omp/plugins"
    fi
}

# The extension's spec in one plugin folder: the manifest's ("^0.29.1",
# "0.28.60"), the target of a linked local build (a path), or "".
omp_extension_spec_in() {
    _omp_entry="$1/node_modules/@plannotator/pi-extension"
    if [ -L "$_omp_entry" ]; then
        _omp_s=$(readlink "$_omp_entry" 2>/dev/null)
        printf '%s\n' "${_omp_s:-$_omp_entry}"
        return 0
    fi
    if [ -f "$1/package.json" ] && grep -q '"@plannotator/pi-extension"[[:space:]]*:' "$1/package.json" 2>/dev/null; then
        _omp_s=$(tr -d '\n' < "$1/package.json" 2>/dev/null | grep -o '"@plannotator/pi-extension"[[:space:]]*:[[:space:]]*"[^"]*"' | head -n 1 | sed 's/.*"\([^"]*\)"$/\1/')
        printf '%s\n' "${_omp_s:-listed}"
    fi
}

# The extension's spec as OMP has it, or "" when OMP has none: a pin (an exact
# version) or a local build (a link's target, a git spec) in any of
# omp_plugin_dirs; any other spec only in the folder OMP installs into.
omp_extension_spec() {
    omp_plugin_dirs | {
        _omp_plain=""
        _omp_kept=""
        _omp_first=1
        while IFS= read -r _omp_dir; do
            _omp_s=$(omp_extension_spec_in "$_omp_dir")
            if [ -z "$_omp_kept" ] && [ -n "$_omp_s" ]; then
                case "$_omp_s" in
                    *:*|*/*|*\\*|.*) _omp_kept="$_omp_s" ;;
                    *) if printf '%s' "$_omp_s" | grep -Eq '^v?[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.-]+)?$'; then _omp_kept="$_omp_s"; fi ;;
                esac
            fi
            if [ "$_omp_first" -eq 1 ]; then
                _omp_plain="$_omp_s"
                _omp_first=0
            fi
        done
        printf '%s\n' "${_omp_kept:-$_omp_plain}"
    }
}

# The extension's version as OMP installed it in the folder it installs into:
# "" when OMP's manifest does not list it, "unknown" when it does but the
# package can't be read.
omp_extension_version() {
    _omp_dir=$(omp_plugin_dir)
    if [ -f "$_omp_dir/package.json" ] && grep -q '"@plannotator/pi-extension"[[:space:]]*:' "$_omp_dir/package.json" 2>/dev/null; then
        _omp_v=$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$_omp_dir/node_modules/@plannotator/pi-extension/package.json" 2>/dev/null | head -n 1)
        printf '%s\n' "${_omp_v:-unknown}"
    fi
}

# run_with_time_limit, with the command in its own process group, stopped as a
# whole on the limit (omp's bun or npm child too). Same arguments and status.
run_with_time_limit_group() {
    _rtg_secs="$1"
    _rtg_flag="$2"
    shift 2
    rm -f "$_rtg_flag" 2>/dev/null || true
    set -m
    "$@" </dev/null &
    _rtg_pid=$!
    set +m
    (
        _rtg_sleep=""
        trap '[ -n "$_rtg_sleep" ] && kill "$_rtg_sleep" 2>/dev/null; exit 0' TERM
        sleep "$_rtg_secs" &
        _rtg_sleep=$!
        wait "$_rtg_sleep"
        : > "$_rtg_flag"
        kill -TERM -- "-$_rtg_pid" 2>/dev/null || kill -TERM "$_rtg_pid" 2>/dev/null
        sleep 5 &
        _rtg_sleep=$!
        wait "$_rtg_sleep"
        kill -KILL -- "-$_rtg_pid" 2>/dev/null || kill -KILL "$_rtg_pid" 2>/dev/null
    ) >/dev/null 2>&1 </dev/null &
    _rtg_dog=$!
    _rtg_rc=0
    wait "$_rtg_pid" || _rtg_rc=$?
    kill -TERM "$_rtg_dog" 2>/dev/null || true
    wait "$_rtg_dog" 2>/dev/null || true
    if [ -f "$_rtg_flag" ]; then
        return 124
    fi
    return "$_rtg_rc"
}

update_omp_extension_if_present() {
    command -v omp >/dev/null 2>&1 || return 0
    _omp_secs="${PLANNOTATOR_OMP_PLUGIN_TIMEOUT:-180}"
    case "$_omp_secs" in ''|*[!0-9]*|0) _omp_secs=180 ;; esac
    _omp_target="${latest_tag#v}"
    _omp_spec=$(omp_extension_spec)
    _omp_before=$(omp_extension_version)
    # A local build (a linked folder's path, a git URL): an npm range or tag never holds ":", "/"
    # or "\" and never starts with ".". The person's own, never installed or upgraded over.
    case "$_omp_spec" in
        *:*|*/*|*\\*|.*)
            omp_extension_state="pinned"
            echo "Oh My Pi: Plannotator extension is a local build in OMP (${_omp_spec}), left as is."
            return 0 ;;
    esac
    # An exact version (the rule install.ps1, install.cmd and the Inbox use; "0.29.x" is a range): the person's pin.
    # The way off it installs with no version, which OMP records as a range.
    if printf '%s' "$_omp_spec" | grep -Eq '^v?[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.-]+)?$'; then
        omp_extension_state="pinned"
        echo "Oh My Pi: Plannotator extension pinned to ${_omp_spec#v} in OMP, left as is. To move it: omp plugin install ${OMP_EXTENSION_PACKAGE}"
        return 0
    fi
    _omp_pinned=0
    if [ "$VERSION_EXPLICIT" -eq 1 ] && [ "${PLANNOTATOR_UPDATE_VERSION:-}" != "$latest_tag" ]; then
        _omp_pinned=1
    fi
    # A listed package that can't be read is installed again (OMP reinstalls it).
    _omp_update=0
    if [ -n "$_omp_before" ] && [ "$_omp_before" != "unknown" ]; then _omp_update=1; fi
    if [ "$_omp_update" -eq 1 ] && [ "$_omp_pinned" -eq 1 ]; then
        omp_extension_state="pinned"
        echo "Oh My Pi: the Plannotator extension was not updated: pinned to ${latest_tag}; updating would install the newest extension."
        return 0
    fi
    # A pinned run never installs a fresh one: OMP would record that exact version, a pin every later update leaves.
    if [ "$_omp_pinned" -eq 1 ]; then
        omp_extension_state="skipped"
        omp_extension_manual="omp plugin install ${OMP_EXTENSION_PACKAGE}@${_omp_target}"
        echo "Oh My Pi: the Plannotator extension was not installed: pinned to ${latest_tag}. To install that version: ${omp_extension_manual}"
        return 0
    fi
    if [ "$_omp_update" -eq 1 ]; then
        omp_extension_manual="omp plugin upgrade ${OMP_EXTENSION_PACKAGE}"
        _omp_doing="update"
    else
        omp_extension_manual="omp plugin install ${OMP_EXTENSION_PACKAGE}"
        _omp_doing="install"
    fi
    _omp_tmp=$(mktemp -d "${TMPDIR:-/tmp}/plannotator-omp.XXXXXX" 2>/dev/null) || _omp_tmp=""
    if [ -z "$_omp_tmp" ]; then
        omp_extension_state="failed"
        echo "Oh My Pi: could not ${_omp_doing} the Plannotator extension (no temporary folder). Run this, then restart OMP:"
        echo "  ${omp_extension_manual}"
        return 0
    fi
    _omp_rc=0
    if [ "$_omp_update" -eq 1 ]; then
        echo "Updating the Plannotator extension in Oh My Pi..."
        (cd "$HOME" && run_with_time_limit_group "$_omp_secs" "$_omp_tmp/timed-out" omp plugin upgrade "$OMP_EXTENSION_PACKAGE") >"$_omp_tmp/out" 2>&1 || _omp_rc=$?
    else
        _omp_spec_arg="$OMP_EXTENSION_PACKAGE"
        echo "Installing the Plannotator extension in Oh My Pi..."
        (cd "$HOME" && run_with_time_limit_group "$_omp_secs" "$_omp_tmp/timed-out" omp plugin install "$_omp_spec_arg") >"$_omp_tmp/out" 2>&1 || _omp_rc=$?
    fi
    _omp_after=$(omp_extension_version)
    if [ "$_omp_rc" -ne 0 ] || [ -z "$_omp_after" ] || [ "$_omp_after" = "unknown" ]; then
        if [ "$_omp_rc" -eq 124 ]; then
            _omp_why="it did not finish within ${_omp_secs}s"
        elif [ "$_omp_rc" -ne 0 ]; then
            # Printable text only: a carriage return (a progress line) ends a line, colour codes go.
            _omp_last=$(tr '\r' '\n' < "$_omp_tmp/out" 2>/dev/null | tr -cd '\12\40-\176' | sed 's/\[[0-9;]*[A-Za-z]//g; s/[[:space:]]*$//' | grep -v '^[[:space:]]*$' | tail -n 1 | cut -c1-200)
            _omp_why="omp exited ${_omp_rc}${_omp_last:+: ${_omp_last}}"
        elif [ -z "$_omp_after" ]; then
            _omp_why="OMP's plugin folder does not list it"
        else
            _omp_why="its package in OMP's plugin folder can't be read"
        fi
        rm -rf "$_omp_tmp"
        omp_extension_state="failed"
        echo "Oh My Pi: could not ${_omp_doing} the Plannotator extension (${_omp_why}). Run this, then restart OMP:"
        echo "  ${omp_extension_manual}"
        return 0
    fi
    rm -rf "$_omp_tmp"
    if ! pi_version_at_least "$_omp_after" "$_omp_target"; then
        # The registry does not have this release yet (npm lagging, a mirror).
        omp_extension_state="behind"
        omp_extension_manual="omp plugin upgrade ${OMP_EXTENSION_PACKAGE}"
        echo "Oh My Pi: Plannotator extension still ${_omp_after} (this release is ${_omp_target}). To update it later: ${omp_extension_manual}"
    elif [ "$_omp_update" -eq 0 ]; then
        omp_extension_state="installed"
        echo "Oh My Pi: Plannotator extension installed (${_omp_after}). Restart OMP to load it."
    elif [ "$_omp_before" = "$_omp_after" ]; then
        omp_extension_state="current"
        echo "Oh My Pi: Plannotator extension already up to date (${_omp_after})."
    else
        omp_extension_state="updated"
        echo "Oh My Pi: Plannotator extension updated (${_omp_after}). Restart OMP to load it."
    fi
}

# --- Aggressive cleanup of skills/commands we no longer manage ---
# Echo each removal; ignore missing entries.

# NOTE: legacy Claude command cleanup happens AFTER the skill install below —
# a command file is only removed once its replacement skill is on disk, so a
# failed or skipped skill install never leaves users with neither.

# NOTE: Codex stale-skill cleanup happens AFTER the skill install below —
# the core skills are only removed from the Codex home once their replacement
# exists in ~/.agents/skills, so an old pinned tag never strips Codex users
# of working skills without a successor.
STALE_CODEX_SKILLS_DIR="$CODEX_DIR/skills"

# Old installers (pre core/extra split) ran `cp -r apps/skills/*` against a
# new-layout tag and could leave junk `core`/`extra` directory copies in the
# Claude skills scope. Never valid skill names — always safe to remove.
for junk in core extra; do
    if [ -d "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/$junk" ]; then
        rm -rf "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/$junk"
        echo "Removed stale layout directory ~/.claude/skills/$junk (left by an older installer)"
    fi
done

# Extras are no longer installed by this script anywhere except Kiro. Remove
# previously default-installed copies ONCE per machine — recorded in the
# migrations ledger under the Plannotator data dir — because copies the user
# reinstalls via `npx skills add` are byte-identical to ours and can only be
# told apart by remembering that this cleanup already ran.
MIGRATIONS_DIR="$_config_dir/migrations"
EXTRAS_MIGRATION="$MIGRATIONS_DIR/2026-06-extras-default-install-removed"
if [ ! -f "$EXTRAS_MIGRATION" ]; then
    for scope in "$CLAUDE_SKILLS_DIR" "$AGENTS_SKILLS_DIR"; do
        for skill in plannotator-compound plannotator-setup-goal plannotator-visual-explainer; do
            if [ -d "$scope/$skill" ]; then
                rm -rf "$scope/$skill"
                echo "Removed extra Plannotator skill from ${scope}/$skill (reinstall via npx skills add)"
            fi
        done
    done
    mkdir -p "$MIGRATIONS_DIR"
    : > "$EXTRAS_MIGRATION"
fi

# --- Guided install (interactive terminals only) ---
# Two questions: install the extra skills? make any skills callable by the
# model? Answers persist to $PREFS_FILE and are reused silently on re-runs.
# --reconfigure re-opens the wizard; --non-interactive forces silence; piped
# CI runs without a terminal never prompt. CLI flags win over everything.
PREFS_FILE="$_config_dir/install-prefs"
CORE_SKILL_NAMES="plannotator-review plannotator-annotate plannotator-last"
EXTRA_SKILL_NAMES="plannotator-compound plannotator-setup-goal plannotator-visual-explainer"

saved_extras=""
saved_invocable=""
if [ -f "$PREFS_FILE" ]; then
    saved_extras=$(sed -n 's/^extras=//p' "$PREFS_FILE" | head -1)
    saved_invocable=$(sed -n 's/^model_invocable=//p' "$PREFS_FILE" | head -1)
fi

# Extras already on disk (pre-existing or previously npx-installed)? Then the
# extras question is moot — they still count toward the checkbox list, and we
# never launch the npx flow over them.
extras_present=0
for skill in $EXTRA_SKILL_NAMES; do
    if [ -d "$CLAUDE_SKILLS_DIR/$skill" ] || [ -d "$AGENTS_SKILLS_DIR/$skill" ]; then
        extras_present=1
        break
    fi
done

# A wizard needs a real human at the keyboard. Piped installs (curl | bash)
# still have a terminal at /dev/tty even though stdin is the pipe; CI and
# scripts do not. Some automated contexts (docker run -t, devcontainer and
# provisioner shells) DO expose an openable /dev/tty with nobody behind it —
# opening /dev/tty succeeds, yet a read would block forever. The per-prompt
# timeout below (see PROMPT_TIMEOUT / ask_yes_no) handles that: a mis-detected
# terminal falls through to the safe non-interactive defaults (extras=no,
# model-invocable=none) instead of wedging. We deliberately do NOT
# gate on $CI here — an exported CI var must not silently suppress an explicit
# --reconfigure or --extras in an otherwise interactive shell.
can_prompt=0
if [ "$NON_INTERACTIVE" -eq 0 ] && { : < /dev/tty; } 2>/dev/null; then
    can_prompt=1
fi

# Bound every interactive read so an unattended-but-open /dev/tty auto-takes
# the default rather than hanging. Set PLANNOTATOR_PROMPT_TIMEOUT=0 to wait
# indefinitely (restores the old unbounded behavior); non-numeric falls to 30.
PROMPT_TIMEOUT="${PLANNOTATOR_PROMPT_TIMEOUT:-30}"
case "$PROMPT_TIMEOUT" in
    ''|*[!0-9]*) PROMPT_TIMEOUT=30 ;;
esac

run_wizard=0
if [ "$can_prompt" -eq 1 ]; then
    if [ "$RECONFIGURE" -eq 1 ] || [ ! -f "$PREFS_FILE" ]; then
        run_wizard=1
    fi
fi

# Ask a y/n question on the terminal. $1 prompt, $2 default (yes/no).
ask_yes_no() {
    local prompt="$1" default="$2" answer suffix rc
    suffix="[y/N]"
    [ "$default" = "yes" ] && suffix="[Y/n]"
    printf '%s %s ' "$prompt" "$suffix" > /dev/tty
    # Bounded read so an unattended-but-open /dev/tty (e.g. docker run -t with
    # no human) can't hang the install. Distinguish a human pressing Enter
    # (read succeeds with an empty answer -> use the prompt's $default) from a
    # timeout/EOF with nobody there (read fails -> use the SAFE "no", never the
    # default). Otherwise a prompt whose default is "yes" could
    # silently install software on an unattended terminal.
    # Keep the read in a tested context (`|| rc=$?`) so the read itself never
    # trips `set -e` (active at the top of this script), without relying on the
    # subtle rule that -e is suppressed inside a function called in a tested
    # context. ask_yes_no still returns non-zero on timeout/EOF to signal "no
    # human", so every caller consumes it with `|| wizard_timed_out=1`.
    rc=0
    if [ "$PROMPT_TIMEOUT" -gt 0 ]; then
        IFS= read -r -t "$PROMPT_TIMEOUT" answer < /dev/tty || rc=$?
    else
        IFS= read -r answer < /dev/tty || rc=$?
    fi
    if [ "$rc" -ne 0 ]; then
        printf '\n' > /dev/tty
        echo "no"
        return 1
    fi
    case "$answer" in
        y|Y|yes|YES|Yes) echo "yes" ;;
        n|N|no|NO|No)    echo "no" ;;
        *)               echo "$default" ;;
    esac
}

# Space-toggle checkbox over the skill names in $1 (space-separated), with
# the names in $2 (comma-separated) preselected. Echoes the chosen names as
# a comma list, or "none". Up/down (or j/k) moves, space toggles, enter
# confirms. All I/O goes to /dev/tty so piped stdout is unaffected.
select_skills_checkbox() {
    local names=($1) pre=",$2," idx=0 count key seq i mark cursor
    count=${#names[@]}
    local sel=()
    for ((i = 0; i < count; i++)); do
        case "$pre" in
            *",${names[$i]},"*) sel[i]=1 ;;
            *)                  sel[i]=0 ;;
        esac
    done
    printf 'Space toggles, enter confirms, up/down or j/k moves:\n' > /dev/tty
    while true; do
        for ((i = 0; i < count; i++)); do
            mark=" "; [ "${sel[$i]}" -eq 1 ] && mark="x"
            cursor="  "; [ "$i" -eq "$idx" ] && cursor="> "
            printf '%s[%s] %s\033[K\n' "$cursor" "$mark" "${names[$i]}" > /dev/tty
        done
        IFS= read -rsn1 key < /dev/tty || key=""
        if [ -z "$key" ]; then
            break # enter
        fi
        case "$key" in
            " ") sel[idx]=$((1 - sel[idx])) ;;
            j)   [ "$idx" -lt $((count - 1)) ] && idx=$((idx + 1)) ;;
            k)   [ "$idx" -gt 0 ] && idx=$((idx - 1)) ;;
            $'\x1b')
                seq=""
                IFS= read -rsn2 -t 1 seq < /dev/tty || seq=""
                case "$seq" in
                    '[A') [ "$idx" -gt 0 ] && idx=$((idx - 1)) ;;
                    '[B') [ "$idx" -lt $((count - 1)) ] && idx=$((idx + 1)) ;;
                esac
                ;;
        esac
        printf '\033[%dA' "$count" > /dev/tty
    done
    local out=""
    for ((i = 0; i < count; i++)); do
        if [ "${sel[$i]}" -eq 1 ]; then
            [ -n "$out" ] && out="$out,"
            out="$out${names[$i]}"
        fi
    done
    echo "${out:-none}"
}

extras_choice=""
invocable_choice=""
# Set if any wizard prompt times out / hits EOF (no human answered). A run whose
# answers are synthetic timeout fallbacks must not be persisted as install-prefs.
wizard_timed_out=0

if [ "$run_wizard" -eq 1 ]; then
    {
        echo ""
        echo "=========================================="
        echo "  PLANNOTATOR GUIDED INSTALL"
        echo "=========================================="
        echo ""
    } > /dev/tty
    if [ "$extras_present" -eq 1 ]; then
        echo "Extra skills already installed — keeping them." > /dev/tty
        extras_choice="yes"
    elif [ -n "$EXTRAS_FLAG" ]; then
        # Flag already answered this question — don't ask and then ignore.
        extras_choice="$EXTRAS_FLAG"
    else
        extras_choice=$(ask_yes_no "Install the extra skills (compound planning, setup-goal, visual explainer)?" "${saved_extras:-no}") || wizard_timed_out=1
    fi
    invocable_list="$CORE_SKILL_NAMES"
    if [ "$extras_choice" = "yes" ]; then
        invocable_list="$CORE_SKILL_NAMES $EXTRA_SKILL_NAMES"
    fi
    if [ -n "$MODEL_INVOCABLE_FLAG" ]; then
        # Flag already answered this question — don't ask and then ignore.
        invocable_choice="$MODEL_INVOCABLE_FLAG"
    else
        want_invocable=$(ask_yes_no "Make any skills callable by the model (instead of user-invoked only)?" "no") || wizard_timed_out=1
        if [ "$want_invocable" = "yes" ]; then
            invocable_choice=$(select_skills_checkbox "$invocable_list" "$saved_invocable")
        else
            invocable_choice="none"
        fi
    fi
fi

# Flags override the wizard and saved answers; otherwise saved, then defaults.
[ -n "$EXTRAS_FLAG" ] && extras_choice="$EXTRAS_FLAG"
[ -n "$MODEL_INVOCABLE_FLAG" ] && invocable_choice="$MODEL_INVOCABLE_FLAG"
[ -z "$extras_choice" ] && extras_choice="${saved_extras:-no}"
[ -z "$invocable_choice" ] && invocable_choice="${saved_invocable:-none}"

# Persist only when the wizard ran with real answers, or a flag set something.
# Silent re-runs must not clobber saved answers with defaults, and a wizard that
# timed out to synthetic fallbacks (unattended /dev/tty) must not become sticky
# prefs that suppress the wizard on a later genuine interactive install.
if [ "$wizard_timed_out" -eq 0 ] && { [ "$run_wizard" -eq 1 ] || [ -n "$EXTRAS_FLAG" ] || [ -n "$MODEL_INVOCABLE_FLAG" ]; }; then
    mkdir -p "$_config_dir"
    {
        echo "extras=$extras_choice"
        echo "model_invocable=$invocable_choice"
    } > "$PREFS_FILE"
fi

# Extras install is delegated to the skills CLI (its UI picks the agents).
# Interactive only — the CLI needs the keyboard, so silent runs and CI get
# the printed command instead. Never runs when the extras already exist.
# The extras ARE skills, so --skip-skills suppresses them too — a saved
# extras=yes preference must not smuggle a skill install past the opt-out.
if [ "$skip_skills" -eq 0 ] && [ "$extras_choice" = "yes" ] && [ "$extras_present" -eq 0 ]; then
    if [ "$can_prompt" -eq 1 ] && command -v npx >/dev/null 2>&1; then
        echo "Launching the skills CLI for the extras (pick your agents in its UI)..."
        npx skills add backnotprop/plannotator/apps/skills/extra --global < /dev/tty || \
            echo "skills CLI did not complete — install later with: npx skills add backnotprop/plannotator/apps/skills/extra --global"
    else
        echo "Install the extras with: npx skills add backnotprop/plannotator/apps/skills/extra --global"
    fi
fi

# Skills/commands opt-out. HONEST reporting like the per-agent family: the
# skipped state is announced, and skip means do-not-write — nothing already on
# disk in any skill or command scope is fetched, replaced, or removed on this
# run. Announced here, before the checkout, so the reason precedes the silence.
if [ "$skip_skills" -eq 1 ]; then
    echo ""
    echo "Skills: skipped (${skip_skills_source})."
    echo "No skills or slash commands were fetched, and none already installed"
    echo "were changed or removed. The /plannotator-* commands are NOT installed"
    echo "by this run — re-run without the opt-out to install them."
fi

# Install skills and slash commands from a sparse checkout (requires git).
# Hard requirement: without git we cannot install the /plannotator-* skills,
# so fail loudly instead of leaving a partial install. Hook/config writing
# above has already run by this point; the Pi update and Gemini config below
# are skipped on failure and complete when the user re-runs the installer.
# Nothing is fetched under --skip-skills, so git stops being a requirement
# there — a git-less machine must still get the binary, hooks, and config.
# The checkout feeds only the apps found above (or folders that already hold
# Plannotator's files). With none of them, nothing is fetched and git is not
# needed: the person gets the binary and Plannotator's own files only.
skills_fetch_needed=0
if [ "$install_claude_skills" -eq 1 ] || [ "$install_agents_skills" -eq 1 ] || [ "$install_opencode_commands" -eq 1 ] ||
    { [ "$gemini_available" -eq 1 ] && [ "$skip_gemini" -eq 0 ]; } ||
    { [ "$kiro_available" -eq 1 ] && [ "$skip_kiro" -eq 0 ]; } ||
    { [ "$vibe_available" -eq 1 ] && [ "$skip_vibe" -eq 0 ]; } ||
    { [ "$qwen_available" -eq 1 ] && [ "$skip_qwen" -eq 0 ]; } ||
    { [ "$zcode_available" -eq 1 ] && [ "$skip_zcode" -eq 0 ]; }; then
    skills_fetch_needed=1
fi
# One short line for each skill folder this run leaves out.
if [ "$skip_skills" -eq 0 ] && { [ "$install_claude_skills" -eq 0 ] || [ "$install_agents_skills" -eq 0 ] || [ "$install_opencode_commands" -eq 0 ]; }; then
    echo ""
    if [ "$install_claude_skills" -eq 0 ]; then
        echo "Claude Code: not found, so no skills were written."
    fi
    if [ "$install_agents_skills" -eq 0 ]; then
        echo "Shared agent skills: no app that reads ~/.agents/skills was found, so none were written."
    fi
    if [ "$skip_opencode" -eq 0 ] && [ "$install_opencode_commands" -eq 0 ]; then
        echo "OpenCode: not found, so no commands were written."
    fi
fi

if [ "$skip_skills" -eq 0 ] && [ "$skills_fetch_needed" -eq 1 ] && ! command -v git &>/dev/null; then
    echo "Error: git is required to install Plannotator's skills and slash commands." >&2
    echo "Install git, then run this installer again." >&2
    echo "To install without them, re-run with --skip-skills." >&2
    exit 1
fi

KIRO_SKILLS_DIR="$HOME/.kiro/skills"
VIBE_SKILLS_DIR="$VIBE_HOME/skills"
GEMINI_COMMANDS_DIR="$HOME/.gemini/commands"
skills_tmp=$(mktemp -d)

# An update leaves files that did not change as they are: agent apps watch
# their skill, command and config files, and a rewrite of the same bytes
# still makes each running session reload them.
copy_file_if_changed() {
    cmp -s "$1" "$2/$(basename "$1")" 2>/dev/null || cp "$1" "$2/"
}

copy_skill_if_present() {
    local source_dir="$1"
    local target_dir="$2"

    if [ -d "$source_dir" ]; then
        if diff -rq "$source_dir" "$target_dir/$(basename "$source_dir")" >/dev/null 2>&1; then
            return 0
        fi
        # Remove any existing copy first so re-runs replace rather than
        # nest (cp -r dir dest/dir would otherwise create dest/dir/dir).
        rm -rf "$target_dir/$(basename "$source_dir")"
        cp -r "$source_dir" "$target_dir/"
    fi
}

# /diagram may already be a personal or Effective HTML skill. Only update our copy.
install_diagram_skill() {
    local src="apps/skills/core/diagram" dest="$1/diagram"
    [ -f "$src/SKILL.md" ] || return 0
    if [ -L "$dest" ] || { [ -e "$dest" ] && [ ! -f "$dest/.plannotator-installed" ]; }; then
        return 0
    fi
    mkdir -p "$dest/agents" && copy_file_if_changed "$src/agents/openai.yaml" "$dest/agents" &&
        copy_file_if_changed "$src/.plannotator-installed" "$dest" && copy_file_if_changed "$src/SKILL.md" "$dest"
}

# Copy every command file in a directory if the source dir exists.
# Used for OpenCode (.md stubs) and Gemini (.toml) commands, both of
# which are checked out from the repo rather than generated by heredocs.
copy_commands_if_present() {
    local source_dir="$1"
    local target_dir="$2"

    if [ -d "$source_dir" ] && [ -n "$(ls -A "$source_dir" 2>/dev/null)" ]; then
        mkdir -p "$target_dir"
        for _cc_file in "$source_dir"/*; do
            copy_file_if_changed "$_cc_file" "$target_dir"
        done
    fi
}

# --- Qwen Code version (only when Qwen Code is detected) ---
# Plan review needs extension hooks, which Qwen Code runs from 0.13.0 on.
# Below that, nothing is installed for Qwen Code: no extension, no skills.
# `qwen --version` runs like every qwen command here: with a time limit, no
# input, in an empty temporary folder. A version that cannot be read does not
# block the install.
QWEN_MIN_VERSION="0.13.0"
qwen_too_old=0
qwen_version=""
if [ "$qwen_available" -eq 1 ] && [ "$skip_qwen" -eq 0 ] && [ "$skip_skills" -eq 0 ] && command -v qwen >/dev/null 2>&1; then
    _qv_secs="${PLANNOTATOR_QWEN_EXTENSION_TIMEOUT:-120}"
    case "$_qv_secs" in ''|*[!0-9]*|0) _qv_secs=120 ;; esac
    _qv_tmp=$(mktemp -d "${TMPDIR:-/tmp}/plannotator-qwen.XXXXXX" 2>/dev/null) || _qv_tmp=""
    if [ -n "$_qv_tmp" ] && mkdir "$_qv_tmp/cwd" 2>/dev/null; then
        (cd "$_qv_tmp/cwd" && run_with_time_limit "$_qv_secs" "$_qv_tmp/timed-out" qwen --version) >"$_qv_tmp/out" 2>/dev/null || true
        qwen_version=$(grep -Eo '[0-9]+\.[0-9]+\.[0-9]+' "$_qv_tmp/out" 2>/dev/null | head -n 1) || qwen_version=""
    fi
    if [ -n "$_qv_tmp" ]; then rm -rf "$_qv_tmp" 2>/dev/null || true; fi
    if [ -n "$qwen_version" ] && ! version_ge "$qwen_version" "$QWEN_MIN_VERSION"; then
        qwen_too_old=1
        echo ""
        echo "Qwen Code ${qwen_version} is older than ${QWEN_MIN_VERSION}, so nothing was installed for it. Update Qwen Code to use plan review."
    fi
fi

# Wrap the cd-bearing block in a subshell so any `cd` is scoped to
# the subshell and can't leave the parent script with a dangling CWD.
# Previous version chained `cd` inside an `&&` condition, and if
# sparse-checkout failed the else branch ran without restoring the
# directory — then `rm -rf "$skills_tmp"` below executed while the
# shell's CWD was still inside the directory being deleted. No
# production failure (subsequent code uses absolute paths) but
# structurally incorrect. install.ps1 and install.cmd use
# Push-Location/pushd for the same logic; a subshell is bash's
# equivalent — the parent shell's CWD is inherited in, and any
# cd inside the subshell disappears when the subshell exits.
#
# Do NOT rely on `set -e` in here. POSIX says -e is ignored for every
# command of an AND-OR list except the last, and every shell we tested
# (bash 3.2.57, which is what `curl | bash` gets on macOS, plus bash 5.3,
# dash, zsh, and ksh) carries that suppression into the subshell. Writing
# it as `if ! ( ... ); then` suppresses -e the same way. So the fetch
# steps below carry an explicit `|| exit 1`: without them a failed clone
# ran the whole block anyway, the subshell exited 0 on its trailing `if`,
# and the installer printed "YOU'RE ALL SET!" with no skills installed.
# Everything after the checkout stays best-effort on purpose, matching
# install.cmd, which only checks git clone and lets every xcopy run
# unchecked. A local cp/mkdir/rm hiccup must not be reported through the
# "network or git error" message below.
checkout_failed=0
(
    # --skip-skills / PLANNOTATOR_SKIP_SKILLS_INSTALL / skipInstall.skills.
    # Exit 0 BEFORE the clone so no network call is made and checkout_failed
    # stays 0 — an opt-out is not a fetch failure and must not trip the guard
    # below. The report was already printed above the git check.
    if [ "$skip_skills" -eq 1 ] || [ "$skills_fetch_needed" -eq 0 ]; then
        exit 0
    fi

    cd "$skills_tmp" || exit 1
    # Capture git's stderr instead of discarding it (#1238): on failure the
    # real error is surfaced below so incompatibilities self-diagnose instead
    # of hiding behind the generic "network or git error" message.
    git_err="$skills_tmp/git-stderr"
    surface_git_error() {
        echo "git reported:" >&2
        tail -n 5 "$git_err" >&2
    }
    sparse_clone=1
    # LC_ALL=C pins git's error strings to English: the capability probe below
    # matches the literal "unknown option ... sparse" text, and a localized
    # git (standard Linux NLS builds) would otherwise emit a translated
    # message the match misses, sending old-git non-English users to a hard
    # failure instead of the fallback.
    if ! LC_ALL=C LANGUAGE=C git clone --depth 1 --filter=blob:none --sparse \
        "https://github.com/${REPO}.git" --branch "$latest_tag" repo 2>"$git_err"; then
        # Capability probe, not a version parse (same philosophy as the
        # GitButler flag probing in packages/shared/gitbutler-core.ts):
        # `git clone --sparse` needs git >= 2.25, and an older git (macOS
        # with stale Xcode CLT ships 2.23) rejects the flag instantly with
        # "error: unknown option `sparse'" before any network call (#1238).
        # Fall back to a plain shallow clone — it costs download size, not
        # correctness: every path the copy steps below read is present in
        # the full checkout, and `git sparse-checkout set` (equally missing
        # on that git) is skipped because there is nothing to narrow.
        if grep -qi "unknown option" "$git_err" && grep -qi "sparse" "$git_err"; then
            echo "This git does not support 'git clone --sparse' (needs git >= 2.25) — falling back to a plain shallow clone."
            sparse_clone=0
            rm -rf repo
            if ! git clone --depth 1 \
                "https://github.com/${REPO}.git" --branch "$latest_tag" repo 2>"$git_err"; then
                surface_git_error
                exit 1
            fi
        else
            surface_git_error
            exit 1
        fi
    fi
    cd repo || exit 1
    if [ "$sparse_clone" -eq 1 ]; then
        if ! git sparse-checkout set apps/skills apps/kiro-cli apps/vibe apps/opencode-plugin/commands apps/gemini/commands apps/qwen-code apps/zcode 2>"$git_err"; then
            surface_git_error
            exit 1
        fi
    fi

    # Core skills -> Claude Code (also serve as /plannotator-* slash commands)
    # and the official OpenAI shared-agent path. SOFT guard: a tag pinned
    # via --version may predate the core/extra layout — skip core skills
    # but keep installing the command files below (matches install.ps1 and
    # install.cmd, which guard each block independently).
    # Claude Code and Codex consume different skill bodies. Claude Code reads
    # the apps/skills/claude/* copies, which use dynamic-context injection
    # (`!`plannotator … $ARGUMENTS``) + allowed-tools so /plannotator-* run the
    # binary directly with no permission prompt — matching the old slash
    # commands. Codex (the OpenAI shared-agent path) reads apps/skills/core/*,
    # whose prose bodies the model follows via its own shell; the `!`…``
    # injection is a Claude-Code-only extension, so the two are sourced
    # separately rather than sharing one body.
    if [ "$install_claude_skills" -eq 0 ]; then
        :
    elif [ -d "apps/skills/claude" ] && [ -n "$(ls -A apps/skills/claude 2>/dev/null)" ]; then
        mkdir -p "$CLAUDE_SKILLS_DIR"
        copy_skill_if_present apps/skills/claude/plannotator-review "$CLAUDE_SKILLS_DIR"
        copy_skill_if_present apps/skills/claude/plannotator-annotate "$CLAUDE_SKILLS_DIR"
        copy_skill_if_present apps/skills/claude/plannotator-last "$CLAUDE_SKILLS_DIR"
        copy_skill_if_present apps/skills/claude/plannotator-inbox "$CLAUDE_SKILLS_DIR"
        # The plannotator knowledge skill (CLI reference) has no Claude-only
        # injection form — its body is pure prose — so Claude installs the
        # same single-sourced copy Codex gets from apps/skills/core.
        copy_skill_if_present apps/skills/core/plannotator "$CLAUDE_SKILLS_DIR"
        install_diagram_skill "$CLAUDE_SKILLS_DIR"
        echo "Installed Claude Code skills to ${CLAUDE_SKILLS_DIR}/"
    else
        echo "Tag ${latest_tag} predates the per-agent skill layout — skipping Claude Code skill install"
    fi
    if [ "$install_agents_skills" -eq 0 ]; then
        :
    elif [ -d "apps/skills/core" ] && [ -n "$(ls -A apps/skills/core 2>/dev/null)" ]; then
        mkdir -p "$AGENTS_SKILLS_DIR"
        copy_skill_if_present apps/skills/core/plannotator-review "$AGENTS_SKILLS_DIR"
        copy_skill_if_present apps/skills/core/plannotator-annotate "$AGENTS_SKILLS_DIR"
        copy_skill_if_present apps/skills/core/plannotator-last "$AGENTS_SKILLS_DIR"
        copy_skill_if_present apps/skills/core/plannotator-inbox "$AGENTS_SKILLS_DIR"
        copy_skill_if_present apps/skills/core/plannotator "$AGENTS_SKILLS_DIR"
        install_diagram_skill "$AGENTS_SKILLS_DIR"
        echo "Installed shared agent skills to ${AGENTS_SKILLS_DIR}/${agents_skill_readers:+ (for ${agents_skill_readers})}"
    else
        echo "Tag ${latest_tag} predates the core/extra skill layout — skipping shared agent skill install"
    fi

    # OpenCode slash command stubs (the plugin intercepts execution) — only
    # when OpenCode was found or the stubs are already there. Guard the echo on
    # the same condition as the copy so old pinned tags don't report a
    # success that never happened (ps1/cmd already gate this way).
    if [ "$install_opencode_commands" -eq 1 ] && [ -d "apps/opencode-plugin/commands" ] && [ -n "$(ls -A apps/opencode-plugin/commands 2>/dev/null)" ]; then
        copy_commands_if_present apps/opencode-plugin/commands "$OPENCODE_COMMANDS_DIR"
        echo "Installed OpenCode commands to ${OPENCODE_COMMANDS_DIR}/"
    fi

    # Gemini native TOML commands — only when Gemini is present and not
    # opted out (#1178; skip_gemini is inherited by this subshell).
    if [ "$gemini_available" -eq 1 ] && [ "$skip_gemini" -eq 0 ] && [ -d "apps/gemini/commands" ] && [ -n "$(ls -A apps/gemini/commands 2>/dev/null)" ]; then
        copy_commands_if_present apps/gemini/commands "$GEMINI_COMMANDS_DIR"
        echo "Installed Gemini commands to ${GEMINI_COMMANDS_DIR}/"
    fi

    if [ "$kiro_available" -eq 1 ] && [ "$skip_kiro" -eq 0 ] && [ -d "apps/kiro-cli/skills" ] && [ -n "$(ls -A apps/kiro-cli/skills 2>/dev/null)" ]; then
        mkdir -p "$KIRO_SKILLS_DIR"
        # Kiro-specific skills (origin baked in) come from apps/kiro-cli/skills.
        copy_skill_if_present apps/kiro-cli/skills/plannotator-review "$KIRO_SKILLS_DIR"
        copy_skill_if_present apps/kiro-cli/skills/plannotator-annotate "$KIRO_SKILLS_DIR"
        # /plannotator-inbox needs no origin label: the shell-neutral core copy.
        copy_skill_if_present apps/skills/core/plannotator-inbox "$KIRO_SKILLS_DIR"
        # The plannotator knowledge skill (CLI reference) has no Kiro-specific
        # form, so Kiro receives the single-sourced core copy like every other
        # scope. Without it, Kiro users get the action skills but no reference.
        copy_skill_if_present apps/skills/core/plannotator "$KIRO_SKILLS_DIR"
        install_diagram_skill "$KIRO_SKILLS_DIR"
        # Extras come from apps/skills/extra (not duplicated into apps/kiro-cli/skills).
        copy_skill_if_present apps/skills/extra/plannotator-setup-goal "$KIRO_SKILLS_DIR"
        copy_skill_if_present apps/skills/extra/plannotator-visual-explainer "$KIRO_SKILLS_DIR"
        # Plannotator custom agent — don't clobber a user's existing one.
        if [ ! -f "$HOME/.kiro/agents/plannotator.json" ] && [ -f "apps/kiro-cli/agents/plannotator.json" ]; then
            mkdir -p "$HOME/.kiro/agents"
            cp apps/kiro-cli/agents/plannotator.json "$HOME/.kiro/agents/plannotator.json"
        fi
        echo "Installed Kiro skills to ${KIRO_SKILLS_DIR}/ and agent to ~/.kiro/agents/plannotator.json"
    fi

    # Qwen Code: its own copies of review, annotate and last (they run the
    # command in the background, past the shell tool's time limit). Qwen reads
    # $QWEN_DIR/skills before ~/.agents/skills, so these take the place of the
    # shared copies of the same name. The extension is copied out of the
    # checkout here and installed after this block (it needs the qwen
    # command, and its failure must never count as a fetch failure). A Qwen
    # opt-out, or a Qwen Code too old for plan review, leaves $QWEN_DIR
    # untouched. This block runs in a subshell, so a marker file tells the
    # summary below that the skills were installed.
    if [ "$qwen_available" -eq 1 ] && [ "$skip_qwen" -eq 0 ] && [ "$qwen_too_old" -eq 0 ] && [ -d "apps/qwen-code/skills" ] && [ -n "$(ls -A apps/qwen-code/skills 2>/dev/null)" ]; then
        mkdir -p "$QWEN_SKILLS_DIR"
        copy_skill_if_present apps/qwen-code/skills/plannotator-review "$QWEN_SKILLS_DIR"
        copy_skill_if_present apps/qwen-code/skills/plannotator-annotate "$QWEN_SKILLS_DIR"
        copy_skill_if_present apps/qwen-code/skills/plannotator-last "$QWEN_SKILLS_DIR"
        echo "Installed Qwen Code skills to ${QWEN_SKILLS_DIR}/"
        : > "$skills_tmp/qwen-skills-installed"
    fi
    if [ "$qwen_available" -eq 1 ] && [ "$skip_qwen" -eq 0 ] && [ "$qwen_too_old" -eq 0 ] && [ -f "apps/qwen-code/extension/qwen-extension.json" ]; then
        cp -R apps/qwen-code/extension "$skills_tmp/qwen-extension" 2>/dev/null || rm -rf "$skills_tmp/qwen-extension"
    fi

    # ZCode's plugin source (commands, hooks, MCP, skill) travels out of this
    # subshell for the integration step below. With --skip-skills the checkout
    # never runs, so that step writes only the config hooks and MCP server.
    if [ "$zcode_available" -eq 1 ] && [ "$skip_zcode" -eq 0 ] && [ -d "apps/zcode" ]; then
        rm -rf "$skills_tmp/zcode-source"
        cp -R apps/zcode "$skills_tmp/zcode-source" 2>/dev/null || rm -rf "$skills_tmp/zcode-source"
    fi

    # Vibe — hand-maintained skills (origin baked in) plus the single-sourced
    # knowledge skill. A Vibe opt-out (#1178) leaves $VIBE_HOME entirely
    # untouched. VIBE_HOME is resolved above alongside the Vibe detection.
    if [ "$vibe_available" -eq 1 ] && [ "$skip_vibe" -eq 0 ] && [ -d "apps/vibe/skills" ] && [ -n "$(ls -A apps/vibe/skills 2>/dev/null)" ]; then
        mkdir -p "$VIBE_SKILLS_DIR"
        # Vibe-specific skills (origin baked in) come from apps/vibe/skills.
        copy_skill_if_present apps/vibe/skills/plannotator-review "$VIBE_SKILLS_DIR"
        copy_skill_if_present apps/vibe/skills/plannotator-annotate "$VIBE_SKILLS_DIR"
        copy_skill_if_present apps/vibe/skills/plannotator-last "$VIBE_SKILLS_DIR"
        # /plannotator-inbox needs no origin label: the shell-neutral core copy.
        copy_skill_if_present apps/skills/core/plannotator-inbox "$VIBE_SKILLS_DIR"
        # The plannotator knowledge skill (CLI reference) is agent-agnostic and
        # single-sourced in apps/skills/core; Vibe gets the same copy every
        # other scope does. Without it, Vibe users get launchers but no CLI
        # reference.
        copy_skill_if_present apps/skills/core/plannotator "$VIBE_SKILLS_DIR"
        install_diagram_skill "$VIBE_SKILLS_DIR"
        echo "Installed Vibe skills to ${VIBE_SKILLS_DIR}/"
    fi
) || checkout_failed=1
# --- ZCode (Desktop and CLI) support ---
# ZCode reads user-scope commands from $ZCODE_DIR/commands and runs hooks/MCP
# servers configured in $ZCODE_DIR/cli/config.json. A Desktop install has no
# zcode CLI on PATH, so the hooks are written here with the binary's absolute
# path instead of asking the person to add a marketplace. The plugin source is
# kept under the Plannotator data folder for marketplace installs and updates.
# Like the Qwen Code extension step, this never fails the install: it runs as
# a function called with `|| true` (set -e does not apply inside it), and
# `zcode-install` creates the folders it writes into itself.
install_zcode_if_present() {
    [ "$zcode_available" -eq 1 ] || return 0
    if [ "$skip_zcode" -eq 1 ]; then
        echo ""
        echo "ZCode: detected, skipped (${skip_zcode_source})."
        echo "No files under ${ZCODE_DIR} were written or removed."
        return 0
    fi
    if ! "$INSTALL_DIR/plannotator" zcode-install --help </dev/null >/dev/null 2>&1; then
        echo ""
        echo "This Plannotator release predates the ZCode integration; nothing was written for ZCode."
        return 0
    fi
    ZCODE_CONFIG="$ZCODE_DIR/cli/config.json"
    ZCODE_COMMANDS_DIR="$ZCODE_DIR/commands"
    ZCODE_PLUGIN_DIR="$_config_dir/zcode-plugin"
    ZCODE_SOURCE="$skills_tmp/zcode-source"
    PLANNOTATOR_BIN="${INSTALL_DIR}/plannotator"

    # One writer for all three installers: the binary itself. It merges the
    # hooks and MCP server, copies the commands (only over files carrying
    # the Plannotator marker) and keeps the plugin source current.
    zcode_args=(
        zcode-install
        --config "$ZCODE_CONFIG"
        --binary "$PLANNOTATOR_BIN"
    )
    if [ "$skip_skills" -eq 1 ]; then
        echo "ZCode commands and plugin source skipped (${skip_skills_source})."
    else
        if [ -d "$ZCODE_SOURCE/commands" ]; then
            zcode_args+=(--commands-source "$ZCODE_SOURCE/commands" --commands-dest "$ZCODE_COMMANDS_DIR")
        else
            echo "ZCode commands are not in this checkout; skipped the command files." >&2
        fi
        if [ -d "$ZCODE_SOURCE" ]; then
            zcode_args+=(--plugin-source "$ZCODE_SOURCE" --plugin-dest "$ZCODE_PLUGIN_DIR")
        fi
    fi

    if ! "$PLANNOTATOR_BIN" "${zcode_args[@]}" </dev/null; then
        echo "ZCode setup did not complete; see the message above. ${ZCODE_CONFIG} was left as it was." >&2
    fi
    return 0
}
install_zcode_if_present || true


# --- Qwen Code extension (only when Qwen Code is detected) ---
# The extension (apps/qwen-code/extension: the plan-review hook on
# exit_plan_mode) is installed and updated with Qwen's own commands, which
# copy it into $QWEN_DIR/extensions/plannotator. Plannotator never writes into
# that folder itself. The source comes from the skills checkout above (same
# tag as the binary). It is kept at <data dir>/qwen-code/extension, one path
# that does not change, because Qwen records the path as the extension's
# source, derives the extension's id from it, and reads it on update.
#
# Never breaks or silently changes a working Qwen Code, and never fails the
# install:
# - Installed and the same version: no extension command runs.
# - Installed and another version: `qwen extensions update plannotator`.
#   Qwen keeps the extension's id and its on/off choices (global and per
#   project), so an extension the user turned off stays off. The installer
#   never uninstalls it. Qwen's update exits 0 even when it fails, so the
#   result is read from the installed manifest.
# - Linked with `qwen extensions link` (a developer's checkout), or installed
#   from another source: left as it is.
# - Not installed: `qwen extensions install <source> --consent`.
# - Every qwen command has a time limit and reads no input (the consent
#   prompt is answered by --consent). It runs in an empty temporary folder,
#   so no project's .qwen/settings.json takes part.
# - Any failure prints what happened and the command to run by hand.
qwen_extension_state=""
qwen_extension_off=0
qwen_extension_source=""
run_qwen_extension_command() {
    _qx_rc=0
    (cd "$_qx_tmp/cwd" && run_with_time_limit "$_qx_secs" "$_qx_tmp/timed-out" qwen extensions "$@") >"$_qx_log" 2>&1 || _qx_rc=$?
    _qx_last=$(tr -cd '[:print:]\n' < "$_qx_log" 2>/dev/null | grep -v '^[[:space:]]*$' | tail -n 1 | cut -c 1-200) || _qx_last=""
    if [ "$_qx_rc" -eq 124 ]; then
        _qx_why="timed out after ${_qx_secs}s"
    elif [ "$_qx_rc" -ne 0 ]; then
        _qx_why="qwen exited ${_qx_rc}${_qx_last:+: ${_qx_last}}"
    else
        _qx_why=""
    fi
    return "$_qx_rc"
}

# The "version" of a qwen-extension.json, or nothing.
qwen_manifest_version() {
    [ -f "$1" ] || return 0
    tr -d '\r\n' < "$1" 2>/dev/null | sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1
}

# Succeeds when the plannotator extension is turned off anywhere: its default
# or one project in Qwen's extension store (extension-store/state.json), or a
# "!" rule in the older extensions/extension-enablement.json. Only used to
# say so: the update keeps those choices either way.
qwen_extension_turned_off() {
    _qo_state="$QWEN_DIR/extension-store/state.json"
    if [ -f "$_qo_state" ] && tr -d ' \t\r\n' < "$_qo_state" 2>/dev/null | awk '
        {
            s = $0; n = length(s); depth = 0; instr = 0; esc = 0
            for (i = 1; i <= n; i++) {
                c = substr(s, i, 1)
                if (instr) {
                    if (esc) esc = 0
                    else if (c == "\\") esc = 1
                    else if (c == "\"") instr = 0
                    continue
                }
                if (c == "\"") { instr = 1; continue }
                if (c == "{") { depth++; start[depth] = i; hit[depth] = 0 }
                else if (c == "}" && depth > 0) {
                    obj = substr(s, start[depth], i - start[depth] + 1)
                    if (!hit[depth] && index(obj, "\"name\":\"plannotator\"") && index(obj, "\"defaultActivation\":")) {
                        if (index(obj, "\"disabled\"")) found = 1
                        if (depth > 1) hit[depth - 1] = 1
                    } else if (hit[depth] && depth > 1) hit[depth - 1] = 1
                    depth--
                }
            }
        }
        END { exit found ? 0 : 1 }'; then
        return 0
    fi
    _qo_legacy="$QWEN_DIR/extensions/extension-enablement.json"
    [ -f "$_qo_legacy" ] && tr -d ' \t\r\n' < "$_qo_legacy" 2>/dev/null | grep -q '"plannotator":{"overrides":\[[^]]*"!'
}

install_qwen_extension_if_present() {
    [ "$qwen_available" -eq 1 ] || return 0
    if [ "$skip_qwen" -eq 1 ]; then
        # HONEST reporting (#1178): skip is do-not-write. Nothing under
        # $QWEN_DIR is installed, updated or removed on this run.
        echo ""
        echo "Qwen Code: detected, skipped (${skip_qwen_source})."
        if [ -f "$QWEN_DIR/extensions/plannotator/qwen-extension.json" ]; then
            echo "The installed Qwen Code extension was left untouched."
        fi
        return 0
    fi
    [ "$skip_skills" -eq 0 ] || return 0
    if [ "$qwen_too_old" -eq 1 ]; then
        qwen_extension_state="too-old"
        return 0
    fi
    _qx_src="$skills_tmp/qwen-extension"
    if [ ! -f "$_qx_src/qwen-extension.json" ] || [ ! -f "$_qx_src/hooks/hooks.json" ]; then
        # A pinned tag older than the Qwen Code integration.
        qwen_extension_state="not-in-tag"
        return 0
    fi
    _qx_dest="$QWEN_DIR/extensions/plannotator"
    _qx_record="$_qx_dest/.qwen-extension-install.json"
    if [ -f "$_qx_record" ] && tr -d ' \t\r\n' < "$_qx_record" 2>/dev/null | grep -q '"type":"link"'; then
        # A developer's `qwen extensions link`: Qwen loads their checkout.
        qwen_extension_state="linked"
        echo "Qwen Code extension: linked from a local folder (qwen extensions link), left as it is."
        return 0
    fi
    if ! command -v qwen >/dev/null 2>&1; then
        qwen_extension_state="no-cli"
        echo "Qwen Code extension: not installed (the qwen command is not on PATH)."
        return 0
    fi
    case "$_config_dir" in
        /*) _qx_stable="$_config_dir/qwen-code/extension" ;;
        *) _qx_stable="$PWD/$_config_dir/qwen-code/extension" ;;
    esac
    _qx_new_version=$(qwen_manifest_version "$_qx_src/qwen-extension.json")
    _qx_had=0
    if [ -f "$_qx_dest/qwen-extension.json" ]; then
        _qx_had=1
        _qx_from=""
        if [ -f "$_qx_record" ]; then
            _qx_from=$(tr -d '\r\n' < "$_qx_record" 2>/dev/null | sed -n 's/.*"source"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)
        fi
        if [ "$_qx_from" != "$_qx_stable" ]; then
            # Installed by hand, from a fork or another folder: not ours to change.
            qwen_extension_state="foreign"
            qwen_extension_source="${_qx_from:-an unknown source}"
            echo "Qwen Code extension: installed from ${qwen_extension_source}, not by this installer, so it was left as it is."
            return 0
        fi
    fi
    # Keep the new source at the stable path. It is Plannotator's own folder;
    # Qwen reads it only to install or update.
    rm -rf "$_qx_stable.new" 2>/dev/null || true
    if ! mkdir -p "$(dirname "$_qx_stable")" 2>/dev/null || ! cp -R "$_qx_src" "$_qx_stable.new" 2>/dev/null ||
        ! rm -rf "$_qx_stable" 2>/dev/null || ! mv "$_qx_stable.new" "$_qx_stable" 2>/dev/null; then
        rm -rf "$_qx_stable.new" 2>/dev/null || true
        qwen_extension_state="failed"
        echo "Qwen Code extension: could not write its source to ${_qx_stable}. The installed one was left as it was."
        return 0
    fi
    if [ "$_qx_had" -eq 1 ] && qwen_extension_turned_off; then
        qwen_extension_off=1
    fi
    if [ "$_qx_had" -eq 1 ] && [ "$(qwen_manifest_version "$_qx_dest/qwen-extension.json")" = "$_qx_new_version" ]; then
        qwen_extension_state="current"
        echo "Qwen Code extension: already up to date."
        return 0
    fi
    # Seconds per qwen command. Internal knob for the tests.
    _qx_secs="${PLANNOTATOR_QWEN_EXTENSION_TIMEOUT:-120}"
    case "$_qx_secs" in ''|*[!0-9]*|0) _qx_secs=120 ;; esac
    _qx_tmp=$(mktemp -d "${TMPDIR:-/tmp}/plannotator-qwen.XXXXXX" 2>/dev/null) || _qx_tmp=""
    if [ -z "$_qx_tmp" ] || [ ! -d "$_qx_tmp" ] || ! mkdir "$_qx_tmp/cwd" 2>/dev/null; then
        qwen_extension_state="failed"
        echo "Qwen Code extension: could not install it (no temporary directory)."
        return 0
    fi
    _qx_log="$_qx_tmp/qwen.log"
    if [ "$_qx_had" -eq 1 ]; then
        echo "Updating the Qwen Code extension..."
        run_qwen_extension_command update plannotator || true
        if [ "$(qwen_manifest_version "$_qx_dest/qwen-extension.json")" = "$_qx_new_version" ]; then
            qwen_extension_state="updated"
            echo "Qwen Code extension: updated (restart Qwen Code to load it)."
            if [ "$qwen_extension_off" -eq 1 ]; then
                echo "It stays turned off where you turned it off in Qwen Code."
            fi
        else
            qwen_extension_state="failed"
            echo "Qwen Code extension: could not update it (${_qx_why:-${_qx_last:-qwen did not update it}}). The installed one was left as it was."
            echo "To try again by hand: qwen extensions update plannotator"
        fi
    else
        echo "Installing the Qwen Code extension..."
        if run_qwen_extension_command install "$_qx_stable" --consent; then
            qwen_extension_state="installed"
            echo "Qwen Code extension: installed (restart Qwen Code to load it)."
        else
            qwen_extension_state="failed"
            echo "Qwen Code extension: could not install it (${_qx_why})."
            echo "To try again by hand: qwen extensions install \"${_qx_stable}\""
        fi
    fi
    rm -rf "$_qx_tmp" 2>/dev/null || true
    return 0
}
if [ "${checkout_failed:-0}" -eq 0 ]; then
    install_qwen_extension_if_present || true
fi
qwen_skills_installed=0
if [ -f "$skills_tmp/qwen-skills-installed" ]; then
    qwen_skills_installed=1
fi

rm -rf "$skills_tmp"

if [ "${checkout_failed:-0}" -eq 1 ]; then
    echo "Error: unable to fetch ${REPO} at ${latest_tag} (network or git error)." >&2
    echo "Something went wrong — run the installer again." >&2
    exit 1
fi

# Claude Code commands are deprecated in favor of skills. Remove a legacy
# command file only once its replacement skill is actually on disk — running
# AFTER the install above guarantees a failed or skipped skill install never
# leaves users with neither the command nor the skill.
CLAUDE_COMMANDS_DIR="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/commands"
for cmd in plannotator-review plannotator-annotate plannotator-last; do
    # A skills opt-out installed no replacement this run, so it removes
    # nothing either — skip means do-not-write, never remove.
    if [ "$skip_skills" -eq 1 ]; then
        continue
    fi
    if [ -d "$CLAUDE_SKILLS_DIR/$cmd" ] && [ -f "$CLAUDE_COMMANDS_DIR/$cmd.md" ]; then
        rm -f "$CLAUDE_COMMANDS_DIR/$cmd.md"
        echo "Removed legacy Claude command ${CLAUDE_COMMANDS_DIR}/$cmd.md (replaced by the $cmd skill)"
    fi
done

# plannotator-archive no longer ships as a skill. Remove any stale installed
# copy from every skill scope so upgraders don't keep a dead skill around.
for scope in "$CLAUDE_SKILLS_DIR" "$AGENTS_SKILLS_DIR" "$KIRO_SKILLS_DIR" "$VIBE_SKILLS_DIR"; do
    # A skills opt-out leaves every skill scope untouched, sweep included.
    if [ "$skip_skills" -eq 1 ]; then
        continue
    fi
    # A Kiro opt-out leaves ~/.kiro entirely untouched — including this sweep.
    if [ "$scope" = "$KIRO_SKILLS_DIR" ] && [ "$skip_kiro" -eq 1 ]; then
        continue
    fi
    # A Vibe opt-out leaves $VIBE_HOME entirely untouched — including this sweep.
    if [ "$scope" = "$VIBE_SKILLS_DIR" ] && [ "$skip_vibe" -eq 1 ]; then
        continue
    fi
    if [ -d "$scope/plannotator-archive" ]; then
        rm -rf "$scope/plannotator-archive"
        echo "Removed stale plannotator-archive skill from ${scope}/plannotator-archive"
    fi
done
# The /plannotator-archive OpenCode command was removed too — sweep the stub
# (only npm-plugin-postinstall users ever had it written here). An OpenCode
# opt-out suspends the sweep: skip means do-not-write, never remove.
# A skills opt-out suspends it for the same reason.
if [ "$skip_opencode" -eq 0 ] && [ "$skip_skills" -eq 0 ] && [ -f "$OPENCODE_COMMANDS_DIR/plannotator-archive.md" ]; then
    rm -f "$OPENCODE_COMMANDS_DIR/plannotator-archive.md"
    echo "Removed stale plannotator-archive command from ${OPENCODE_COMMANDS_DIR}/"
fi

# Codex no longer hosts core skills (they now live in ~/.agents/skills).
# Core skills are removed only once their replacement exists; the stale
# shared-agent extras were never Codex's and are removed unconditionally.
for skill in plannotator-review plannotator-annotate plannotator-last plannotator-compound plannotator-setup-goal; do
    # A Codex opt-out leaves $CODEX_DIR entirely untouched — including this
    # stale-skill cleanup. Skip means do-not-write, never remove. A skills
    # opt-out installed no replacement, so it suspends the sweep as well.
    if [ "$skip_codex" -eq 1 ] || [ "$skip_skills" -eq 1 ]; then
        continue
    fi
    if [ -d "$STALE_CODEX_SKILLS_DIR/$skill" ]; then
        case "$skill" in
            plannotator-review|plannotator-annotate|plannotator-last)
                [ -d "$AGENTS_SKILLS_DIR/$skill" ] || continue
                ;;
        esac
        rm -rf "$STALE_CODEX_SKILLS_DIR/$skill"
        echo "Removed Plannotator skill from ${STALE_CODEX_SKILLS_DIR}/$skill"
    fi
done

# Apply the saved model-invocation choices. Installed skill copies always
# arrive locked (disable-model-invocation: true in SKILL.md); for each chosen
# skill we unlock the INSTALLED copy by removing that line, and flip the Codex
# sidecar's allow_implicit_invocation to match. Re-applied on every run
# because installs replace the skill folders wholesale. Source files in the
# repo never change.
# A skills opt-out installed no skill copies this run, so there is nothing to
# unlock — and rewriting a PREVIOUS run's SKILL.md would be a write the opt-out
# promised not to make.
if [ "$skip_skills" -eq 0 ] && [ -n "$invocable_choice" ] && [ "$invocable_choice" != "none" ]; then
    for skill in $(echo "$invocable_choice" | tr ',' ' '); do
        for scope in "$CLAUDE_SKILLS_DIR" "$AGENTS_SKILLS_DIR" "$QWEN_SKILLS_DIR"; do
            # A Qwen opt-out (or a Qwen Code too old for plan review) leaves
            # $QWEN_DIR untouched, a previous run's copies included.
            if [ "$scope" = "$QWEN_SKILLS_DIR" ] && { [ "$qwen_available" -eq 0 ] || [ "$skip_qwen" -eq 1 ] || [ "$qwen_too_old" -eq 1 ]; }; then
                continue
            fi
            skill_md="$scope/$skill/SKILL.md"
            if [ -f "$skill_md" ] && grep -q '^disable-model-invocation: true$' "$skill_md"; then
                grep -v '^disable-model-invocation: true$' "$skill_md" > "$skill_md.tmp" && mv "$skill_md.tmp" "$skill_md"
                echo "Enabled model invocation: ${scope}/${skill}"
            fi
            sidecar="$scope/$skill/agents/openai.yaml"
            if [ -f "$sidecar" ] && grep -q 'allow_implicit_invocation: false' "$sidecar"; then
                sed 's/allow_implicit_invocation: false/allow_implicit_invocation: true/' "$sidecar" > "$sidecar.tmp" && mv "$sidecar.tmp" "$sidecar"
            fi
        done
    done
fi

# Update Pi extension if pi is installed. The extension bundles only the
# plannotator knowledge skill, and offers it to Pi only when no other copy is
# loaded, so it yields to the ~/.agents/skills copy installed above instead of
# colliding with it (#1642). Updating is also what clears that collision for
# anyone on an older extension that declared the skill in its manifest.
update_pi_extension_if_present

# Install or update the extension in Oh My Pi if omp is installed (see
# update_omp_extension_if_present).
update_omp_extension_if_present

# --- Gemini CLI support (only if Gemini is installed) ---
if [ "$gemini_available" -eq 1 ] && [ "$skip_gemini" -eq 1 ]; then
    # HONEST three-state reporting (#1178): detected-but-skipped is its own
    # state. Nothing under ~/.gemini is created, updated, or removed.
    echo ""
    echo "Gemini: detected, skipped (${skip_gemini_source})."
    if [ -f "$HOME/.gemini/settings.json" ] && grep -q '"plannotator"' "$HOME/.gemini/settings.json" 2>/dev/null; then
        echo "An existing Gemini integration at ~/.gemini/settings.json was left untouched."
    fi
elif [ "$gemini_available" -eq 1 ]; then
    # Install policy file
    GEMINI_POLICIES_DIR="$HOME/.gemini/policies"
    mkdir -p "$GEMINI_POLICIES_DIR"
    gemini_policy_tmp=$(mktemp)
    cat > "$gemini_policy_tmp" << 'GEMINI_POLICY_EOF'
# Plannotator policy for Gemini CLI
# Allows exit_plan_mode without TUI confirmation so the browser UI is the sole gate.
[[rule]]
toolName = "exit_plan_mode"
decision = "allow"
priority = 100
GEMINI_POLICY_EOF
    cmp -s "$gemini_policy_tmp" "$GEMINI_POLICIES_DIR/plannotator.toml" || cat "$gemini_policy_tmp" > "$GEMINI_POLICIES_DIR/plannotator.toml"
    rm -f "$gemini_policy_tmp"
    echo "Installed Gemini policy to ${GEMINI_POLICIES_DIR}/plannotator.toml"

    # Configure hook in settings.json
    GEMINI_SETTINGS="$HOME/.gemini/settings.json"
    PLANNOTATOR_HOOK='{"matcher":"exit_plan_mode","hooks":[{"type":"command","command":"plannotator","timeout":345600}]}'

    if [ -f "$GEMINI_SETTINGS" ]; then
        if ! grep -q '"plannotator"' "$GEMINI_SETTINGS" 2>/dev/null; then
            # Merge hook into existing settings.json using node (ships with Gemini CLI)
            if command -v node &>/dev/null; then
                node -e "
                  const fs = require('fs');
                  const settings = JSON.parse(fs.readFileSync('$GEMINI_SETTINGS', 'utf8'));
                  if (!settings.hooks) settings.hooks = {};
                  if (!settings.hooks.BeforeTool) settings.hooks.BeforeTool = [];
                  settings.hooks.BeforeTool.push($PLANNOTATOR_HOOK);
                  fs.writeFileSync('$GEMINI_SETTINGS', JSON.stringify(settings, null, 2) + '\n');
                "
                echo "Added plannotator hook to ${GEMINI_SETTINGS}"
            else
                echo ""
                echo "Add the following to your ~/.gemini/settings.json hooks:"
                echo ""
                echo '  "hooks": {'
                echo '    "BeforeTool": [{'
                echo '      "matcher": "exit_plan_mode",'
                echo '      "hooks": [{"type": "command", "command": "plannotator", "timeout": 345600}]'
                echo '    }]'
                echo '  }'
            fi
        fi
    else
        cat > "$GEMINI_SETTINGS" << 'GEMINI_SETTINGS_EOF'
{
  "hooks": {
    "BeforeTool": [
      {
        "matcher": "exit_plan_mode",
        "hooks": [
          {
            "type": "command",
            "command": "plannotator",
            "timeout": 345600
          }
        ]
      }
    ]
  },
  "experimental": {
    "plan": true
  }
}
GEMINI_SETTINGS_EOF
        echo "Created Gemini settings at ${GEMINI_SETTINGS}"
    fi

    # Gemini slash commands (.toml) are installed from the sparse checkout in
    # the skills/commands install block above (apps/gemini/commands).
fi

# --- Mistral Vibe support (only if Vibe is installed or configured) ---
# Vibe (Mistral's TUI coding agent) hooks are [[hooks]] TOML blocks in
# $VIBE_HOME/hooks.toml (stable since Vibe 2.25; no config flag needed).
# Plan review gates exit_plan_mode via a pre_tool hook. The hook command is
# argv-only (absolute binary path, no env prefix) so it survives both shell
# and shell-free hook execution. plannotator detects the Vibe origin from
# the hook payload itself; PLANNOTATOR_ORIGIN=mistral-vibe remains the
# documented manual override. A managed marker block coexists with any
# user/Orca hooks.
VIBE_HOOKS="$VIBE_HOME/hooks.toml"
VIBE_MANAGED_START="# >>> plannotator-managed-vibe-hooks (managed; do not edit) >>>"
VIBE_MANAGED_END="# <<< plannotator-managed-vibe-hooks <<<"

if [ "$vibe_available" -eq 1 ] && [ "$skip_vibe" -eq 1 ]; then
    # HONEST three-state reporting (#1178): detected-but-skipped is its own
    # state. Skip is do-not-write: nothing under $VIBE_HOME is created,
    # updated, or removed on this run.
    echo ""
    echo "Vibe: detected, skipped (${skip_vibe_source})."
    if [ -f "$VIBE_HOOKS" ] && grep -q "plannotator" "$VIBE_HOOKS" 2>/dev/null; then
        echo "An existing Vibe integration at ${VIBE_HOOKS} was left untouched."
    fi
    echo "Note: the shared agent skills in ~/.agents/skills serve multiple agents"
    echo "and are installed when one of them is found."
elif [ "$vibe_available" -eq 1 ]; then
    mkdir -p "$VIBE_HOME"
    PLANNOTATOR_BIN="${INSTALL_DIR}/plannotator"

    # Strip any existing managed block (markers inclusive), then append a
    # fresh one. awk prints every line except the managed region. A start
    # marker with no end marker swallows everything to EOF (the block is
    # always written with both markers, so this is corrupt-input handling,
    # not a normal path): a truncated managed block has no trailing user
    # TOML worth preserving, and dropping it fails closed into a clean
    # rewrite. Atomic write via a temp file in the same dir + rename; keep
    # a .bak for recovery.
    write_vibe_hooks_block() {
        _new_body=""
        if [ -f "$VIBE_HOOKS" ]; then
            _new_body=$(awk -v s="$VIBE_MANAGED_START" -v e="$VIBE_MANAGED_END" '
                BEGIN { in_block = 0 }
                $0 == s { in_block = 1; next }
                in_block && $0 == e { in_block = 0; next }
                in_block { next }
                { print }
            ' "$VIBE_HOOKS")
            # Trim trailing blank lines so the appended block sits cleanly.
            _new_body=$(printf '%s\n' "$_new_body" | sed -e '/^$/N;/^\n$/D')
        fi
        [ -f "$VIBE_HOOKS" ] && cp "$VIBE_HOOKS" "$VIBE_HOOKS.bak"
        {
            printf '%s\n' "$_new_body"
            cat << VIBE_HOOKS_BLOCK_EOF
# >>> plannotator-managed-vibe-hooks (managed; do not edit) >>>
[[hooks]]
name = "plannotator-exit-plan-mode"
type = "pre_tool"
match = "exit_plan_mode"
command = "${PLANNOTATOR_BIN}"
timeout = 345600
description = "Plannotator plan review (managed)"
# <<< plannotator-managed-vibe-hooks <<<
VIBE_HOOKS_BLOCK_EOF
        } > "$VIBE_HOOKS.tmp" && mv "$VIBE_HOOKS.tmp" "$VIBE_HOOKS"
    }

    write_vibe_hooks_block
    echo "Installed Vibe plan-review hook at ${VIBE_HOOKS}"
fi

# The OpenCode section prints only when OpenCode was found, its stubs were
# already there, or the person opted out (the opt-out is reported honestly).
if [ "$opencode_available" -eq 1 ] || [ "$install_opencode_commands" -eq 1 ] || [ "$skip_opencode" -eq 1 ]; then
echo ""
echo "=========================================="
echo "  OPENCODE USERS"
echo "=========================================="
echo ""
if [ "$skip_opencode" -eq 1 ]; then
    echo "OpenCode: integration skipped (${skip_opencode_source})."
    echo "No command stubs were written and OpenCode's plugin cache was left alone."
    echo "Re-run without the opt-out to install the command stubs."
elif [ "$skip_skills" -eq 1 ]; then
    # The stubs ship in the skills checkout, so this run installed none.
    echo "Add the plugin to your opencode.json:"
    echo ""
    echo '  "plugin": ["@plannotator/opencode@latest"]'
    echo ""
    echo "Skills were skipped (${skip_skills_source}), so no /plannotator-* command"
    echo "stubs were installed. Re-run without the opt-out to add them."
else
    echo "Add the plugin to your opencode.json:"
    echo ""
    echo '  "plugin": ["@plannotator/opencode@latest"]'
    echo ""
    echo "Then restart OpenCode (OpenCode 2: run opencode2 reload). The /plannotator-review, /plannotator-annotate, and /plannotator-last commands are ready!"
fi
fi
# Agent-specific closing sections print only for agents this run detected,
# reusing the detection each integration block above already ran (Pi: `pi` on
# PATH, as update_pi_extension_if_present checks; Gemini: ~/.gemini; Codex:
# codex_available; Kiro: kiro_available; OpenCode: opencode_available; Claude
# Code: claude_available). A detected-but-skipped agent keeps its honest
# "detected, skipped" section. Output only: nothing here decides what installs.
pi_detected=0
if command -v pi >/dev/null 2>&1; then
    pi_detected=1
fi
if [ "$pi_detected" -eq 1 ]; then
    echo ""
    echo "=========================================="
    echo "  PI USERS"
    echo "=========================================="
    echo ""
    echo "Install the extension:"
    echo ""
    echo "  pi install npm:@plannotator/pi-extension"
    echo ""
    echo "Update it (pi install leaves an existing install as it is):"
    echo ""
    echo "  pi update npm:@plannotator/pi-extension"
fi
# Oh My Pi (OMP): the step above installed or updated the extension; the
# section says what it did, and the command only when it could not.
if command -v omp >/dev/null 2>&1; then
    echo ""
    echo "=========================================="
    echo "  OH MY PI (OMP) USERS"
    echo "=========================================="
    echo ""
    case "$omp_extension_state" in
        installed|updated)
            echo "The Plannotator extension is installed in OMP. Restart OMP (/restart in each open"
            echo "session) to load it." ;;
        current|pinned|behind)
            echo "The Plannotator extension is installed in OMP." ;;
        *)
            echo "Install the Plannotator extension in OMP:"
            echo ""
            echo "  ${omp_extension_manual}"
            echo ""
            echo "Then restart OMP." ;;
    esac
    echo ""
    echo "Open reviews with /plannotator-review, /plannotator-annotate and /plannotator-last."
    echo "Reviews opened that way can use Ask this session."
fi
if [ "$gemini_available" -eq 1 ]; then
    echo ""
    echo "=========================================="
    echo "  GEMINI CLI USERS"
    echo "=========================================="
    echo ""
    if [ "$skip_gemini" -eq 1 ]; then
        echo "Gemini was detected, but the integration was skipped (${skip_gemini_source})."
        echo "No files under ~/.gemini were written or removed. Re-run without the"
        echo "opt-out to configure plan mode."
    else
        echo "Enable plan mode in Gemini settings, then run:"
        echo ""
        echo "  gemini"
        echo "  /plan"
        echo ""
        echo "Plans will open in your browser for review."
        echo "If settings.json was not auto-configured, see:"
        echo "  ~/.gemini/settings.json (add BeforeTool hook)"
    fi
fi
if [ "$codex_available" -eq 1 ]; then
    echo ""
    echo "=========================================="
    echo "  CODEX USERS"
    echo "=========================================="
    echo ""
    if [ "$skip_codex" -eq 1 ]; then
        echo "Codex was detected, but the integration was skipped (${skip_codex_source})."
        echo "No files under ${CODEX_DIR} were written or removed. The shared agent"
        echo "skills in ~/.agents/skills serve multiple agents and are still installed."
        echo "Re-run without the opt-out to add the Stop hook."
    else
        echo "Restart Codex Desktop or CLI after installing."
        echo "Plan review is configured through the Codex Stop hook."
        echo ""
        if [ "$skip_skills" -eq 1 ]; then
            echo "Skills were skipped (${skip_skills_source}), so no core skills were"
            echo "installed to ~/.agents/skills/. The Stop hook works without them;"
            echo "re-run without the opt-out to add \$plannotator-review and friends."
        else
            echo "Core skills are installed to ~/.agents/skills/:"
            echo "  \$plannotator-review"
            echo "  \$plannotator-annotate <file|url|folder>"
            echo "  \$plannotator-last"
        fi
    fi
fi
if [ "$kiro_available" -eq 1 ]; then
    echo ""
    echo "=========================================="
    echo "  KIRO CLI USERS"
    echo "=========================================="
    echo ""
    if [ "$skip_kiro" -eq 1 ]; then
        echo "Kiro was detected, but the integration was skipped (${skip_kiro_source})."
        echo "No files under ~/.kiro were written or removed. Re-run without the"
        echo "opt-out to add Kiro skills."
    elif [ "$skip_skills" -eq 1 ]; then
        echo "Kiro was detected, but skills were skipped (${skip_skills_source}), so no"
        echo "Kiro skills or agent were installed. Re-run without the opt-out to add them."
    else
        echo "Kiro skills are installed to ~/.kiro/skills/"
        echo "The Plannotator agent is installed to ~/.kiro/agents/plannotator.json"
        echo "Launch it: kiro-cli chat --agent plannotator"
    fi
fi
# The Vibe section prints only when Vibe was detected; without a Vibe home
# the installer says nothing about Vibe at all.
if [ "$vibe_available" -eq 1 ]; then
    echo ""
    echo "=========================================="
    echo "  VIBE USERS"
    echo "=========================================="
    echo ""
    if [ "$skip_vibe" -eq 1 ]; then
        echo "Vibe was detected, but the integration was skipped (${skip_vibe_source})."
        echo "No files under ${VIBE_HOME} were written or removed. Re-run without the"
        echo "opt-out to add the plan-review hook and Vibe skills."
    elif [ "$skip_skills" -eq 1 ]; then
        echo "Vibe was detected, and the plan-review hook is installed at ${VIBE_HOME}/hooks.toml."
        echo "Skills were skipped (${skip_skills_source}), so no Vibe skills were installed."
        echo "Re-run without the opt-out to add them."
    else
        echo "Plan review is configured through the Vibe pre_tool hook on exit_plan_mode"
        echo "in ${VIBE_HOME}/hooks.toml (requires Vibe 2.25 or newer)."
        echo ""
        echo "Vibe skills are installed to ${VIBE_SKILLS_DIR}/"
        echo "Note: improve-context (plan-mode enrichment) is not wired for Vibe —"
        echo "only the plan-review gate runs."
    fi
fi
# The Qwen Code section prints only when Qwen Code was detected.
if [ "$qwen_available" -eq 1 ]; then
    echo ""
    echo "=========================================="
    echo "  QWEN CODE USERS"
    echo "=========================================="
    echo ""
    if [ "$skip_qwen" -eq 1 ]; then
        echo "Qwen Code was detected, but the integration was skipped (${skip_qwen_source})."
        echo "No extension was installed or removed, and no files under ${QWEN_DIR} were"
        echo "written. Re-run without the opt-out to add plan review and the skills."
    elif [ "$skip_skills" -eq 1 ]; then
        echo "Qwen Code was detected, but skills were skipped (${skip_skills_source}). The"
        echo "Qwen Code extension and skills come from the same download, so neither was"
        echo "installed or changed. Re-run without the opt-out to add them."
    elif [ "$qwen_too_old" -eq 1 ]; then
        echo "Qwen Code ${qwen_version} is older than ${QWEN_MIN_VERSION}, the first release that runs"
        echo "extension hooks, so nothing was installed for it. Update Qwen Code to use"
        echo "plan review, then re-run this installer."
    else
        case "$qwen_extension_state" in
            installed|updated|current)
                if [ "$qwen_extension_off" -eq 1 ]; then
                    echo "The plannotator extension is turned off in Qwen Code (in some or all"
                    echo "projects), and it stays off. Where it is off, plan review is off. To"
                    echo "turn it on: qwen extensions enable plannotator"
                else
                    echo "Plan review: when the agent calls exit_plan_mode, the plan opens in your"
                    echo "browser. After you approve it there, Qwen Code asks you to confirm the plan"
                    echo "once more in the terminal. Restart Qwen Code to load a new extension."
                fi
                ;;
            linked)
                echo "The plannotator extension is linked from a local folder (qwen extensions"
                echo "link), so this installer left it as it is."
                ;;
            foreign)
                echo "The plannotator extension was installed from ${qwen_extension_source},"
                echo "not by this installer, so it was left as it is. To let this installer"
                echo "manage it, run: qwen extensions uninstall plannotator"
                echo "and re-run this installer."
                ;;
            no-cli)
                echo "The qwen command was not found, so the plan-review extension was not"
                echo "installed. Put qwen on PATH and re-run this installer."
                ;;
            not-in-tag)
                echo "This release has no Qwen Code extension. Install a newer release for plan review."
                ;;
            *)
                echo "The plan-review extension could not be installed (see the message above)."
                echo "Re-run this installer to try again."
                ;;
        esac
        if [ "$qwen_skills_installed" -eq 1 ]; then
            echo ""
            echo "Skills are installed to ${QWEN_SKILLS_DIR}/:"
            echo "  /plannotator-review, /plannotator-annotate, /plannotator-last"
        fi
    fi
fi
# The Claude Code section prints only when Claude Code was found or its skills
# were already there. Otherwise one line says nothing was set up for it.
if [ "$claude_available" -eq 0 ] && [ "$install_claude_skills" -eq 0 ]; then
    echo ""
    echo "=========================================="
    echo "  PLANNOTATOR INSTALLED"
    echo "=========================================="
    echo ""
    echo "Install an app later? The next Plannotator update sets it up, or run this installer again."
else
echo ""
echo "=========================================="
if [ "$skip_skills" -eq 1 ]; then
    # Never claim the /plannotator-* commands are ready when nothing was
    # installed — that false banner is exactly what the skills-checkout guard
    # exists to prevent.
    echo "  CLAUDE CODE USERS: BINARY INSTALLED"
else
    echo "  CLAUDE CODE USERS: YOU'RE ALL SET!"
fi
echo "=========================================="
echo ""
case "$claude_plugin_state" in
    updated)
        echo "The Claude Code plugin was updated${claude_plugin_version:+ to ${claude_plugin_version}}. Restart Claude Code to load it."
        ;;
    current)
        echo "The Claude Code plugin is up to date${claude_plugin_version:+ (${claude_plugin_version})}."
        ;;
    no-marketplace)
        echo "Re-add the Claude Code plugin's marketplace: run these in a terminal, then restart Claude Code:"
        print_claude_plugin_marketplace_readd
        ;;
    skipped|failed|manual)
        echo "Update the Claude Code plugin: run these in a terminal, then restart Claude Code:"
        print_claude_plugin_manual_update
        ;;
    *)
        echo "Install the Claude Code plugin:"
        echo "  /plugin marketplace add backnotprop/plannotator"
        echo "  /plugin install plannotator@plannotator"
        echo ""
        echo "Updating the plugin? Run these in a terminal, then restart Claude Code:"
        print_claude_plugin_manual_update
        ;;
esac
echo ""
if [ "$skip_skills" -eq 1 ]; then
    echo "Skills were skipped (${skip_skills_source}), so the /plannotator-review,"
    echo "/plannotator-annotate, and /plannotator-last commands are NOT installed."
    echo "Re-run the installer without the opt-out to add them."
else
    echo "The /plannotator-review, /plannotator-annotate, and /plannotator-last commands are ready to use after you restart Claude Code!"
fi
fi

if [ "$skip_skills" -eq 0 ] && [ "$extras_choice" != "yes" ]; then
    echo ""
    echo "Optional skills (compound planning, setup-goal, visual explainer):"
    echo "  npx skills add backnotprop/plannotator/apps/skills/extra --global"
fi

# True when Claude Code settings file $1 has its own plan-review hook: a
# PermissionRequest entry whose matcher covers ExitPlanMode with a command whose
# program is plannotator (any folder, any arguments). A command that only names
# plannotator in a path or argument is someone else's hook. Missing, unreadable
# or malformed settings never match. install.ps1 (Test-ManualPlanHook) and
# install.cmd apply the same rule.
manual_plan_hook_present() {
    [ -f "$1" ] || return 1
    awk '
        BEGIN { SQ = "\047"; ENVRE = "^[A-Za-z_][A-Za-z0-9_]*=[^ \t\"\047]*[ \t]+" }
        function program_is_plannotator(s,   q, e, j) {
            sub(/^[ \t\r\n]+/, "", s)
            while (match(s, ENVRE)) s = substr(s, RLENGTH + 1)
            q = substr(s, 1, 1)
            if (q == "\"" || q == SQ) {
                e = index(substr(s, 2), q)
                if (e == 0) return 0
                s = substr(s, 2, e - 1)
            } else if (match(s, /[ \t\r\n;&|<>]/)) s = substr(s, 1, RSTART - 1)
            for (j = length(s); j > 0; j--) {
                q = substr(s, j, 1)
                if (q == "/" || q == "\\") { s = substr(s, j + 1); break }
            }
            s = tolower(s)
            return s == "plannotator" || s == "plannotator.exe"
        }
        function covers_exit_plan(m,   p, a, j) {
            if (m == "" || m == "*") return 1
            if (m ~ /^[A-Za-z0-9_|]+$/) {
                p = split(m, a, "|")
                for (j = 1; j <= p; j++) if (a[j] == "ExitPlanMode") return 1
                return 0
            }
            return "ExitPlanMode" ~ m
        }
        function in_entry() {
            return t[1] == "o" && k[1] == "hooks" && t[2] == "o" && k[2] == "PermissionRequest" && t[3] == "a" && t[4] == "o"
        }
        function string_value(s) {
            if (d == 4 && in_entry() && k[4] == "matcher") matcher[x[3]] = s
            if (d == 6 && in_entry() && k[4] == "hooks" && t[5] == "a" && t[6] == "o" && k[6] == "command" && program_is_plannotator(s)) runs[x[3]] = 1
        }
        { buf = buf $0 "\n" }
        END {
            n = length(buf); i = 1; d = 0; ok = 1; top = 0
            while (i <= n) {
                c = substr(buf, i, 1)
                if (c == " " || c == "\t" || c == "\n" || c == "\r") { i++; continue }
                if (top) { ok = 0; break }
                if (c == "{" || c == "[") {
                    if (d > 0 && t[d] == "o" && w[d]) { ok = 0; break }
                    d++; t[d] = (c == "{") ? "o" : "a"; w[d] = 1; x[d] = 0; k[d] = ""; i++; continue
                }
                if (c == "}" || c == "]") {
                    if (d == 0 || (c == "}" && t[d] != "o") || (c == "]" && t[d] != "a")) { ok = 0; break }
                    d--; if (d == 0) top = 1
                    i++; continue
                }
                if (c == ",") {
                    if (d == 0) { ok = 0; break }
                    if (t[d] == "a") x[d]++; else w[d] = 1
                    i++; continue
                }
                if (c == ":") {
                    if (d == 0 || t[d] != "o" || !w[d]) { ok = 0; break }
                    w[d] = 0; i++; continue
                }
                if (c == "\"") {
                    s = ""; i++
                    while (i <= n) {
                        c = substr(buf, i, 1)
                        if (c == "\"") break
                        if (c == "\\") {
                            i++; c = substr(buf, i, 1)
                            if (c == "n") c = "\n"; else if (c == "t") c = "\t"; else if (c == "r") c = "\r"; else if (c == "u") c = "\\u"
                        }
                        s = s c; i++
                    }
                    if (i > n) { ok = 0; break }
                    i++
                    if (d > 0 && t[d] == "o" && w[d]) k[d] = s
                    else { string_value(s); if (d == 0) top = 1 }
                    continue
                }
                if (d > 0 && t[d] == "o" && w[d]) { ok = 0; break }
                while (i <= n && index(" \t\r\n,]}", substr(buf, i, 1)) == 0) i++
                if (d == 0) top = 1
            }
            if (!ok || d != 0 || !top) exit 1
            for (e in runs) if (covers_exit_plan((e in matcher) ? matcher[e] : "")) exit 0
            exit 1
        }' "$1" 2>/dev/null
}

# Warn when the plugin's plan-review hook and a manual one in settings.json
# would both run on each plan review. Manual-only users have no overlap.
CLAUDE_SETTINGS="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/settings.json"
if [ -f "$PLUGIN_HOOKS" ] && manual_plan_hook_present "$CLAUDE_SETTINGS"; then
    echo ""
    echo "⚠️ ⚠️ ⚠️  WARNING: DUPLICATE HOOK DETECTED  ⚠️ ⚠️ ⚠️"
    echo ""
    echo "  plannotator was found in your settings.json hooks:"
    echo "  $CLAUDE_SETTINGS"
    echo ""
    echo "  This will cause plannotator to run TWICE on each plan review."
    echo "  Remove the plannotator hook from settings.json and rely on the"
    echo "  plugin instead (installed automatically via marketplace)."
    echo ""
    echo "⚠️ ⚠️ ⚠️ ⚠️ ⚠️ ⚠️ ⚠️ ⚠️ ⚠️ ⚠️ ⚠️ ⚠️ ⚠️ ⚠️ ⚠️ ⚠️ ⚠️"
fi

# The full install completed: remember its command-line flags for auto-update.
write_install_flags

# When Claude Code sessions that are open right now cannot load the plugin by
# themselves, tell the person the one thing to do, even when this ran in the
# background (Update now in the Inbox, auto-update): one operating-system
# notification, and the plugin-update page on plannotator.ai in the default
# browser, which says what happened and shows the commands to copy. Two cases:
# - updated, from a plugin older than 0.28.52, the first release whose mod
#   reloads itself after an update (#2356, auto-reload): open sessions run that
#   older mod, so /reload-plugins must be typed once in each (state=reload).
# - manual / failed / no-marketplace, while the installed plugin is older than
#   this release: the plugin could not be updated at all (state=manual).
# The page URL carries only the case and the two versions:
#   https://plannotator.ai/plugin-update?state=reload|manual[&from=X.Y.Z][&to=X.Y.Z]
# Never on a fresh install, an opted-out or pinned plugin (skipped), or a
# current one; never when no Claude Code session is open (no live pid among
# Claude Code's sessions/<pid>.json); never in CI, over SSH, without a desktop
# session or under the test sandbox (PLANNOTATOR_TEST_SANDBOX); once per run
# (it runs once, here). Opt out of both with PLANNOTATOR_INSTALL_NOTIFY=0;
# PLANNOTATOR_BROWSER is honored for the page as everywhere else (a "none"
# value opens no page, a path is run with the URL). Uses only what the system
# has (osascript and open on macOS, notify-send and xdg-open on Linux), each
# time-bounded, and never fails the install. install.ps1 / install.cmd carry
# the same rule.
CLAUDE_PLUGIN_SELF_RELOAD_VERSION="0.28.52"
CLAUDE_PLUGIN_UPDATE_PAGE="https://plannotator.ai/plugin-update"
claude_code_session_open() {
    _cs_dir="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/sessions"
    [ -d "$_cs_dir" ] || return 1
    for _cs_file in "$_cs_dir"/*.json; do
        [ -f "$_cs_file" ] || continue
        _cs_pid=$(basename "$_cs_file" .json)
        case "$_cs_pid" in ''|*[!0-9]*) continue ;; esac
        kill -0 "$_cs_pid" 2>/dev/null && return 0
    done
    return 1
}
# A plain X.Y.Z (a leading v dropped), or nothing: only versions go in the URL.
plain_version() {
    _pv="${1#v}"
    case "$_pv" in
        ''|*[!0123456789.]*|.*|*.|*..*|*.*.*.*) return 0 ;;
        *.*.*) printf '%s' "$_pv" ;;
    esac
}
notify_claude_plugin_reload() {
    case "${PLANNOTATOR_INSTALL_NOTIFY:-}" in
        0|false|no|off|disabled|FALSE|NO|OFF|False|No|Off) return 0 ;;
    esac
    [ -z "${PLANNOTATOR_TEST_SANDBOX:-}" ] || return 0
    [ -z "${CI:-}" ] || return 0
    [ -z "${SSH_CONNECTION:-}${SSH_CLIENT:-}${SSH_TTY:-}" ] || return 0
    _nt_from=$(plain_version "$claude_plugin_from_version")
    [ -n "$_nt_from" ] || return 0
    case "$claude_plugin_state" in
        updated)
            oc2_version_at_least "$_nt_from" "$CLAUDE_PLUGIN_SELF_RELOAD_VERSION" && return 0
            _nt_state="reload"
            _nt_to=$(plain_version "$claude_plugin_version")
            [ -n "$_nt_to" ] || _nt_to=$(plain_version "$latest_tag")
            _nt_title="Plannotator updated its Claude Code plugin"
            _nt_body="Type /reload-plugins in each open Claude Code session to load it."
            ;;
        manual|failed|no-marketplace)
            oc2_version_at_least "$_nt_from" "$latest_tag" && return 0
            _nt_state="manual"
            _nt_to=$(plain_version "$latest_tag")
            _nt_title="Plannotator could not update its Claude Code plugin"
            _nt_body="See Settings > Agents in the Plannotator Inbox for the two commands to run."
            ;;
        *) return 0 ;;
    esac
    claude_code_session_open || return 0
    _nt_url="${CLAUDE_PLUGIN_UPDATE_PAGE}?state=${_nt_state}&from=${_nt_from}${_nt_to:+&to=${_nt_to}}"
    _nt_browser="${PLANNOTATOR_BROWSER:-}"
    _nt_browser_trim=$(printf '%s' "$_nt_browser" | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]')
    case "$_nt_browser_trim" in
        none|false|0|off|no|true|1|:) _nt_page=0 ;;
        *) _nt_page=1 ;;
    esac
    _nt_tmp=$(mktemp -d "${TMPDIR:-/tmp}/plannotator-notify.XXXXXX" 2>/dev/null) || return 0
    case "$(uname -s)" in
        Darwin)
            if command -v osascript >/dev/null 2>&1; then
                # The words go in as arguments, never into the script text.
                run_with_time_limit 10 "$_nt_tmp/timed-out" osascript \
                    -e 'on run argv' \
                    -e 'display notification (item 2 of argv) with title (item 1 of argv)' \
                    -e 'end run' "$_nt_title" "$_nt_body" >/dev/null 2>&1 || true
            fi
            if [ "$_nt_page" -eq 1 ]; then
                case "$_nt_browser" in
                    '') run_with_time_limit 10 "$_nt_tmp/timed-out" open "$_nt_url" >/dev/null 2>&1 || true ;;
                    */*) run_with_time_limit 10 "$_nt_tmp/timed-out" "$_nt_browser" "$_nt_url" >/dev/null 2>&1 || true ;;
                    *) run_with_time_limit 10 "$_nt_tmp/timed-out" open -a "$_nt_browser" "$_nt_url" >/dev/null 2>&1 || true ;;
                esac
            fi
            ;;
        Linux)
            # A desktop session: a display (and, for the notification, a session bus).
            if [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then
                if command -v notify-send >/dev/null 2>&1; then
                    if [ -z "${DBUS_SESSION_BUS_ADDRESS:-}" ] && [ -n "${XDG_RUNTIME_DIR:-}" ] && [ -S "$XDG_RUNTIME_DIR/bus" ]; then
                        DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"
                        export DBUS_SESSION_BUS_ADDRESS
                    fi
                    if [ -n "${DBUS_SESSION_BUS_ADDRESS:-}" ]; then
                        run_with_time_limit 10 "$_nt_tmp/timed-out" notify-send -a Plannotator \
                            "$_nt_title" "$_nt_body" >/dev/null 2>&1 || true
                    fi
                fi
                if [ "$_nt_page" -eq 1 ]; then
                    _nt_opener="${_nt_browser:-xdg-open}"
                    if command -v "$_nt_opener" >/dev/null 2>&1; then
                        run_with_time_limit 10 "$_nt_tmp/timed-out" "$_nt_opener" "$_nt_url" >/dev/null 2>&1 || true
                    fi
                fi
            fi
            ;;
    esac
    rm -rf "$_nt_tmp" 2>/dev/null || true
    return 0
}
notify_claude_plugin_reload || true
