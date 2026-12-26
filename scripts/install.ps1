# Plannotator Windows Installer
param(
    [string]$Version = "latest",
    [switch]$VerifyAttestation,
    [switch]$SkipAttestation,
    [switch]$Extras,
    [switch]$NoExtras,
    [string]$ModelInvocable = "",
    [switch]$NonInteractive,
    [switch]$Reconfigure,
    [Alias("BinaryOnly")]
    [switch]$Minimal,
    [switch]$NoMinimal,
    # Opt-in install of the pruned CallDiff call-flow core (default off;
    # the review UI offers a one-click install). Mirrors install.sh's
    # --with-call-flow.
    [switch]$WithCallFlow,
    # Ignored for compatibility with older install scripts.
    [Alias("SkipAgentTerminalInstall", "WithAgentTerminal", "WithoutAgentTerminal")]
    [switch]$SkipAgentTerminal,
    [switch]$SkipCodex,
    [switch]$SkipGemini,
    [switch]$SkipKiro,
    [switch]$SkipVibe,
    [switch]$SkipOpencode,
    [switch]$SkipQwen,
    [switch]$SkipZcode,
    # Same shape as the per-agent switches, but scoped to the skills/slash
    # command sparse checkout rather than one agent's home: -SkipSkills turns
    # the whole fetch into a no-op for every scope it writes (Claude,
    # ~/.agents, OpenCode, Gemini, Kiro), including the extras and the
    # skill-scope cleanup sweeps. Mirrors install.sh's --skip-skills.
    [switch]$SkipSkills,
    # Do not update an installed Claude Code plugin (see
    # Update-ClaudePluginIfInstalled). Mirrors install.sh's --skip-claude-plugin.
    [switch]$SkipClaudePlugin
)

$ErrorActionPreference = "Stop"

# Reject mutually-exclusive flag combinations upfront. Passing both is
# almost always a typo or wrapper-script misconfiguration; guessing which
# one the user meant is worse than failing fast.
if ($VerifyAttestation -and $SkipAttestation) {
    [Console]::Error.WriteLine("-VerifyAttestation and -SkipAttestation are mutually exclusive. Pass one or the other.")
    exit 1
}
if ($Extras -and $NoExtras) {
    [Console]::Error.WriteLine("-Extras and -NoExtras are mutually exclusive. Pass one or the other.")
    exit 1
}
if ($Minimal -and $NoMinimal) {
    [Console]::Error.WriteLine("-Minimal and -NoMinimal are mutually exclusive. Pass one or the other.")
    exit 1
}

# Binary-only mode. Installs just the plannotator binary and no persistent state
# elsewhere - no CallDiff runtime, skills, hooks, or per-agent
# config. Precedence: -Minimal / -NoMinimal switch > PLANNOTATOR_MINIMAL env var
# > default (off). Mirrors install.sh's --minimal / --no-minimal.
# Not named $minimal: PowerShell variable names ignore case, so that is the
# -Minimal switch itself and assigning it would discard the switch.
$minimalResolved = $false
if ($env:PLANNOTATOR_MINIMAL -match '^(1|true|yes)$') {
    $minimalResolved = $true
}
if ($Minimal) { $minimalResolved = $true }
if ($NoMinimal) { $minimalResolved = $false }

$repo = "backnotprop/plannotator"
$installDir = "$env:LOCALAPPDATA\plannotator"
$targetExe = "$installDir\plannotator.exe"

# A run stopped between the two moves of the binary swap (below) left no
# plannotator.exe, only the one it had moved aside: put the newest of those
# back first, so there is a working binary even if this run stops early.
if (-not (Test-Path -LiteralPath $targetExe)) {
    try {
        $leftAside = Get-ChildItem -Path $installDir -Filter "plannotator.exe.old*" -File -ErrorAction SilentlyContinue |
            Where-Object { $_.Name -match '^plannotator\.exe\.old(-[0-9a-f]{32})?$' } |
            Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1
        if ($leftAside) { Move-Item -LiteralPath $leftAside.FullName -Destination $targetExe -ErrorAction Stop }
    } catch {}
}

# First plannotator release that carries SLSA build-provenance attestations.
# See scripts/install.sh for the full explanation - this constant is bumped
# once at the first attested release via the release skill.
$minAttestedVersion = "v0.17.2"

# Detect architecture. Native ARM64 Windows binaries are built from
# bun-windows-arm64 (stable since Bun v1.3.10), so ARM64 hosts get a
# native binary - no Windows x86-64 emulation tax.
#
# PROCESSOR_ARCHITECTURE reports the architecture the current PowerShell
# process is running under. PROCESSOR_ARCHITEW6432 is set only in 32-bit
# processes running via WoW64 and reflects the HOST architecture. Prefer
# the latter when present so a 32-bit PowerShell on ARM64 Windows still
# selects the native arm64 binary. Matches install.cmd's detection.
if (-not [Environment]::Is64BitOperatingSystem) {
    # Write-Error under $ErrorActionPreference = "Stop" (set at the top
    # of this file) raises a terminating error that exits the process
    # with code 1. No explicit `exit 1` needed here - it would be
    # unreachable. Same applies to every other Write-Error in this file.
    Write-Error "32-bit Windows is not supported"
}
$hostArch = if ($env:PROCESSOR_ARCHITEW6432) {
    $env:PROCESSOR_ARCHITEW6432
} else {
    $env:PROCESSOR_ARCHITECTURE
}
if ($hostArch -eq "ARM64") {
    $arch = "arm64"
} elseif ($hostArch -eq "AMD64") {
    $arch = "x64"
} else {
    Write-Error "Unsupported Windows architecture: $hostArch"
}

$platform = "win32-$arch"
$binaryName = "plannotator-$platform.exe"

if ($Version -eq "latest") {
    Write-Host "Fetching latest version..."

    # api.github.com caps unauthenticated requests at 60/hour per source IP,
    # which fails installs behind shared egress IPs (NAT/CGNAT/corporate
    # proxies) and during repeated/debug runs within an hour. Attach an
    # Authorization header when a token is available (raises the limit to
    # 5000/hour); when none is found, fall back to anonymous (unchanged
    # behavior). Precedence matches `gh`: GITHUB_TOKEN > GH_TOKEN > gh auth token.
    $ghToken = $env:GITHUB_TOKEN
    if (-not $ghToken) { $ghToken = $env:GH_TOKEN }
    if (-not $ghToken -and (Get-Command gh -ErrorAction SilentlyContinue)) {
        # --hostname github.com scopes the fallback to github.com credentials,
        # so a gh setup whose default host is a GitHub Enterprise server never
        # leaks a GHES token to api.github.com. On an ancient gh without the
        # flag, stderr is swallowed and we fall back to anonymous.
        try { $ghToken = (gh auth token --hostname github.com 2>$null) } catch { }
    }
    $ghHeaders = if ($ghToken) { @{ Authorization = "Bearer $ghToken" } } else { @{} }
    # A stale/revoked token (expired GITHUB_TOKEN lingering in CI images,
    # dotfiles, direnv) gets a 401 here and would break an install that
    # works fine anonymously today. Retry anonymously ONLY on HTTP 401:
    # requests carrying invalid credentials count against the anonymous
    # 60/hour per-IP pool, so a blind retry on any failure would double the
    # burn, and network failures gain nothing from a second attempt. The
    # [int] cast handles both Windows PowerShell 5.1 (HttpWebResponse enum)
    # and PowerShell 7 (HttpResponseMessage); the inner try guards a null
    # Response (e.g. DNS failure). See backnotprop/plannotator#1157.
    $apiUrl = "https://api.github.com/repos/$repo/releases/latest"
    $release = $null
    $apiError = $null
    try {
        $release = Invoke-RestMethod -Uri $apiUrl -Headers $ghHeaders
    } catch {
        $status = $null
        try { $status = [int]$_.Exception.Response.StatusCode } catch { }
        if ($ghHeaders.Count -gt 0 -and $status -eq 401) {
            try {
                $release = Invoke-RestMethod -Uri $apiUrl
            } catch {
                $apiError = "Failed to fetch latest version: $($_.Exception.Message)"
            }
        } else {
            $apiError = "Failed to fetch latest version: $($_.Exception.Message) (if this is HTTP 403, the GitHub API may be rate-limiting your IP), see https://github.com/backnotprop/plannotator/issues/1156"
        }
    }
    # Drop the local token copies; GITHUB_TOKEN / GH_TOKEN themselves remain
    # in the environment exactly as the user set them.
    $ghToken = $null; $ghHeaders = $null; $apiUrl = $null
    # Only a plain vX.Y.Z tag is accepted, from the API or the redirect below:
    # it goes into download URLs, the attestation --source-ref and git clone
    # --branch. -cmatch: case-sensitive; \z: the very end, with no trailing
    # newline; [0-9], not \d, which also matches non-ASCII digits.
    $releaseTagPattern = '^v[0-9]+\.[0-9]+\.[0-9]+\z'
    $latestTag = if ($release) { [string]$release.tag_name } else { $null }
    if ($latestTag -cnotmatch $releaseTagPattern) { $latestTag = $null }

    # The API failed (anonymous rate limit of 60/hour per IP, a proxy that
    # blocks api.github.com): read the tag from the redirect that
    # github.com/<repo>/releases/latest answers with (.../releases/tag/vX.Y.Z),
    # which is not rate-limited and needs no token or gh.
    if (-not $latestTag) {
        try {
            $req = [System.Net.WebRequest]::Create("https://github.com/$repo/releases/latest")
            $req.Method = "HEAD"
            $resp = $req.GetResponse()
            $candidate = $resp.ResponseUri.Segments[-1]
            $resp.Close()
            if ($candidate -cmatch $releaseTagPattern) { $latestTag = $candidate }
        } catch { }
    }

    if (-not $latestTag) {
        if (-not $apiError) { $apiError = "Failed to fetch latest version" }
        Write-Error "$apiError (check your connection, or pass -Version vX.Y.Z)"
    }
} else {
    # Normalize: auto-prefix v if missing (matches install.cmd behaviour)
    if ($Version -like "v*") {
        $latestTag = $Version
    } else {
        $latestTag = "v$Version"
    }
}

Write-Host "Installing plannotator $latestTag..."

# Resolve SLSA build-provenance verification opt-in BEFORE the download so we
# can fail fast without wasting bandwidth if the requested tag predates
# provenance support. Precedence: CLI flag > env var > config file > default.
$verifyAttestationResolved = $false
# CallDiff call-flow runtime opt-in. Same three-layer shape:
# -WithCallFlow > PLANNOTATOR_INSTALL_CALLDIFF > config installCallFlow >
# default (off).
$installCallFlowResolved = $false

# Layer 3: config file (lowest precedence of the opt-in sources).
# Unset PLANNOTATOR_DATA_DIR: an existing ~/.plannotator (legacy default)
# wins, unless it holds none of Plannotator's data while
# $XDG_DATA_HOME\plannotator does (a stray folder, #2305); otherwise an
# explicitly-set absolute XDG_DATA_HOME (rare on Windows but honored the same
# way as the runtime, packages/shared/data-dir.ts) places the directory at
# $XDG_DATA_HOME\plannotator; otherwise ~/.plannotator.
# Paths under XDG_DATA_HOME are built with [System.IO.Path]::Combine, never
# Join-Path: Join-Path throws for a drive that is not mounted, and under
# $ErrorActionPreference = "Stop" that would abort the install for a user
# whose ~/.plannotator was fine. Test-Path only answers false for one.
# BEGIN data-dir resolution (tests/data-dir-mirrors.test.ts and windows.yml run this block)
$dataDirMarkers = @("history", "sessions", "drafts", "inbox", "claude-code-mod", "install-flags.json")
function Test-PlannotatorData([string]$dir) {
    foreach ($marker in $dataDirMarkers) { if (Test-Path -LiteralPath ([System.IO.Path]::Combine($dir, $marker))) { return $true } }
    return $false
}
$configDir = if ($env:PLANNOTATOR_DATA_DIR) { $env:PLANNOTATOR_DATA_DIR.Trim() } else {
    $legacyDir = Join-Path $env:USERPROFILE ".plannotator"
    $xdgDataHome = if ($env:XDG_DATA_HOME) { $env:XDG_DATA_HOME.Trim() } else { "" }
    $xdgDir = if ($xdgDataHome -and [System.IO.Path]::IsPathRooted($xdgDataHome)) { [System.IO.Path]::Combine($xdgDataHome, "plannotator") } else { "" }
    if (Test-Path $legacyDir) {
        if ($xdgDir -and (Test-Path -LiteralPath $xdgDir) -and (Test-PlannotatorData $xdgDir) -and -not (Test-PlannotatorData $legacyDir)) { $xdgDir } else { $legacyDir }
    } elseif ($xdgDir) {
        $xdgDir
    } else {
        $legacyDir
    }
}
if ($configDir -eq "~") {
    $configDir = $env:USERPROFILE
} elseif ($configDir.StartsWith("~/") -or $configDir.StartsWith('~\')) {
    $configDir = Join-Path $env:USERPROFILE ($configDir.Substring(2))
}
# END data-dir resolution

# Remember the install-affecting choices this run took from COMMAND-LINE
# switches (#1634), so a background auto-update re-runs this script with the
# same ones. Only the known switch set is written, as neutral ids shared with
# install.sh / install.cmd (never raw arguments, paths, or secrets); env vars
# and config.json survive on their own and are not recorded. A run with none of
# these switches writes an empty set, which is how a manual re-run with no
# switches goes back to defaults. Best effort: a failed write never fails the
# install.
function Write-InstallFlags {
    $ids = @()
    if ($Minimal) { $ids += "minimal" }
    if ($NoMinimal) { $ids += "no-minimal" }
    if ($VerifyAttestation) { $ids += "verify-attestation" }
    if ($SkipAttestation) { $ids += "skip-attestation" }
    if ($WithCallFlow) { $ids += "with-call-flow" }
    if ($SkipCodex) { $ids += "skip-codex" }
    if ($SkipGemini) { $ids += "skip-gemini" }
    if ($SkipKiro) { $ids += "skip-kiro" }
    if ($SkipVibe) { $ids += "skip-vibe" }
    if ($SkipOpencode) { $ids += "skip-opencode" }
    if ($SkipQwen) { $ids += "skip-qwen" }
    if ($SkipZcode) { $ids += "skip-zcode" }
    if ($SkipSkills) { $ids += "skip-skills" }
    if ($SkipClaudePlugin) { $ids += "skip-claude-plugin" }
    $quoted = ($ids | ForEach-Object { '"' + $_ + '"' }) -join ","
    $path = Join-Path $configDir "install-flags.json"
    $tmp = "$path.tmp.$PID"
    try {
        New-Item -ItemType Directory -Force -Path $configDir -ErrorAction Stop | Out-Null
        [System.IO.File]::WriteAllText($tmp, ('{"v":1,"flags":[' + $quoted + ']}' + "`n"))
        Move-Item -Force -LiteralPath $tmp -Destination $path -ErrorAction Stop
    } catch {
        Remove-Item -Force -LiteralPath $tmp -ErrorAction SilentlyContinue
    }
}

# Strictly opt-in: Call flow is off by default, so a default install never
# downloads even its pruned core. Review-specific packs install in-app.
function Install-CallFlowRuntime {
    if (-not $installCallFlowResolved) {
        Write-Host "Call-flow analysis: available as an in-app opt-in install (enable Call flow in review Settings), or run: plannotator install-runtime call-flow"
        return
    }

    $plannotatorPath = Join-Path $installDir "plannotator.exe"
    try {
        & $plannotatorPath install-runtime call-flow
        if ($LASTEXITCODE -ne 0) {
            Write-Host "Call-flow runtime install failed; it remains available as an in-app opt-in install"
        }
    } catch {
        Write-Host "Call-flow runtime install failed ($($_.Exception.Message)); it remains available as an in-app opt-in install"
    }
}

$configPath = Join-Path $configDir "config.json"
$cfg = $null
if (Test-Path $configPath) {
    try {
        $cfg = Get-Content $configPath -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
        # Strict check: only a real JSON `true` (parsed as [bool]$true) opts in.
        # A stringified "true", a number, etc. do not - matches install.sh, which
        # greps for a literal boolean.
        if ($cfg.verifyAttestation -is [bool] -and $cfg.verifyAttestation) {
            $verifyAttestationResolved = $true
        }
        if ($cfg.installCallFlow -is [bool] -and $cfg.installCallFlow) {
            $installCallFlowResolved = $true
        }
    } catch {
        # Malformed config - ignore, fall through to other layers.
    }
}

# Layer 2: env var (overrides config file).
$envVerify = $env:PLANNOTATOR_VERIFY_ATTESTATION
if ($envVerify) {
    if ($envVerify -match '^(1|true|yes)$') {
        $verifyAttestationResolved = $true
    } elseif ($envVerify -match '^(0|false|no)$') {
        $verifyAttestationResolved = $false
    }
}

# Layer 1: CLI flags win. -VerifyAttestation and -SkipAttestation are
# mutually exclusive and already rejected together at the top of this
# script (lines ~13-16), so at most one of these branches can fire.
if ($VerifyAttestation) { $verifyAttestationResolved = $true }
if ($SkipAttestation)   { $verifyAttestationResolved = $false }

# CallDiff runtime opt-in, layers 2 and 1 (config was read above).
$envInstallCallFlow = $env:PLANNOTATOR_INSTALL_CALLDIFF
if ($envInstallCallFlow) {
    if ($envInstallCallFlow -match '^(1|true|yes)$') {
        $installCallFlowResolved = $true
    } elseif ($envInstallCallFlow -match '^(0|false|no)$') {
        $installCallFlowResolved = $false
    }
}
if ($WithCallFlow) { $installCallFlowResolved = $true }

# Resolve the per-agent integration opt-outs (#1178). Same three-layer shape
# as verifyAttestation: CLI flag > env var > config skipInstall.<agent> >
# default (off). Skip means do-not-write: a skipped agent's home is neither
# written to nor cleaned up, and detected-but-skipped is reported honestly
# as its own state. Each resolved skip remembers its source so the report
# can name what the user set.
$skipCodexResolved = $false;  $skipCodexSource = ""
$skipGeminiResolved = $false; $skipGeminiSource = ""
$skipKiroResolved = $false;   $skipKiroSource = ""
$skipVibeResolved = $false;   $skipVibeSource = ""
$skipOpencodeResolved = $false; $skipOpencodeSource = ""
$skipQwenResolved = $false; $skipQwenSource = ""
$skipZcodeResolved = $false; $skipZcodeSource = ""
# skipInstall.skills is not an agent - it opts out of the skills/slash-command
# checkout for every scope at once - but it shares the same three layers.
$skipSkillsResolved = $false; $skipSkillsSource = ""
# skipInstall.claudePlugin opts out of updating an installed Claude Code plugin.
$skipClaudePluginResolved = $false; $skipClaudePluginSource = ""
if ($cfg -and $cfg.skipInstall) {
    if ($cfg.skipInstall.codex -is [bool] -and $cfg.skipInstall.codex) {
        $skipCodexResolved = $true; $skipCodexSource = "config skipInstall.codex"
    }
    if ($cfg.skipInstall.gemini -is [bool] -and $cfg.skipInstall.gemini) {
        $skipGeminiResolved = $true; $skipGeminiSource = "config skipInstall.gemini"
    }
    if ($cfg.skipInstall.kiro -is [bool] -and $cfg.skipInstall.kiro) {
        $skipKiroResolved = $true; $skipKiroSource = "config skipInstall.kiro"
    }
    if ($cfg.skipInstall.vibe -is [bool] -and $cfg.skipInstall.vibe) {
        $skipVibeResolved = $true; $skipVibeSource = "config skipInstall.vibe"
    }
    if ($cfg.skipInstall.opencode -is [bool] -and $cfg.skipInstall.opencode) {
        $skipOpencodeResolved = $true; $skipOpencodeSource = "config skipInstall.opencode"
    }
    if ($cfg.skipInstall.qwen -is [bool] -and $cfg.skipInstall.qwen) {
        $skipQwenResolved = $true; $skipQwenSource = "config skipInstall.qwen"
    }
    if ($cfg.skipInstall.zcode -is [bool] -and $cfg.skipInstall.zcode) {
        $skipZcodeResolved = $true; $skipZcodeSource = "config skipInstall.zcode"
    }
    if ($cfg.skipInstall.skills -is [bool] -and $cfg.skipInstall.skills) {
        $skipSkillsResolved = $true; $skipSkillsSource = "config skipInstall.skills"
    }
    if ($cfg.skipInstall.claudePlugin -is [bool] -and $cfg.skipInstall.claudePlugin) {
        $skipClaudePluginResolved = $true; $skipClaudePluginSource = "config skipInstall.claudePlugin"
    }
}
if ($env:PLANNOTATOR_SKIP_CODEX_INSTALL -match '^(1|true|yes)$') {
    $skipCodexResolved = $true; $skipCodexSource = "PLANNOTATOR_SKIP_CODEX_INSTALL"
} elseif ($env:PLANNOTATOR_SKIP_CODEX_INSTALL -match '^(0|false|no)$') {
    $skipCodexResolved = $false; $skipCodexSource = ""
}
if ($env:PLANNOTATOR_SKIP_GEMINI_INSTALL -match '^(1|true|yes)$') {
    $skipGeminiResolved = $true; $skipGeminiSource = "PLANNOTATOR_SKIP_GEMINI_INSTALL"
} elseif ($env:PLANNOTATOR_SKIP_GEMINI_INSTALL -match '^(0|false|no)$') {
    $skipGeminiResolved = $false; $skipGeminiSource = ""
}
if ($env:PLANNOTATOR_SKIP_KIRO_INSTALL -match '^(1|true|yes)$') {
    $skipKiroResolved = $true; $skipKiroSource = "PLANNOTATOR_SKIP_KIRO_INSTALL"
} elseif ($env:PLANNOTATOR_SKIP_KIRO_INSTALL -match '^(0|false|no)$') {
    $skipKiroResolved = $false; $skipKiroSource = ""
}
if ($env:PLANNOTATOR_SKIP_VIBE_INSTALL -match '^(1|true|yes)$') {
    $skipVibeResolved = $true; $skipVibeSource = "PLANNOTATOR_SKIP_VIBE_INSTALL"
} elseif ($env:PLANNOTATOR_SKIP_VIBE_INSTALL -match '^(0|false|no)$') {
    $skipVibeResolved = $false; $skipVibeSource = ""
}
if ($env:PLANNOTATOR_SKIP_OPENCODE_INSTALL -match '^(1|true|yes)$') {
    $skipOpencodeResolved = $true; $skipOpencodeSource = "PLANNOTATOR_SKIP_OPENCODE_INSTALL"
} elseif ($env:PLANNOTATOR_SKIP_OPENCODE_INSTALL -match '^(0|false|no)$') {
    $skipOpencodeResolved = $false; $skipOpencodeSource = ""
}
if ($env:PLANNOTATOR_SKIP_QWEN_INSTALL -match '^(1|true|yes)$') {
    $skipQwenResolved = $true; $skipQwenSource = "PLANNOTATOR_SKIP_QWEN_INSTALL"
} elseif ($env:PLANNOTATOR_SKIP_QWEN_INSTALL -match '^(0|false|no)$') {
    $skipQwenResolved = $false; $skipQwenSource = ""
}
if ($env:PLANNOTATOR_SKIP_ZCODE_INSTALL -match '^(1|true|yes)$') {
    $skipZcodeResolved = $true; $skipZcodeSource = "PLANNOTATOR_SKIP_ZCODE_INSTALL"
} elseif ($env:PLANNOTATOR_SKIP_ZCODE_INSTALL -match '^(0|false|no)$') {
    $skipZcodeResolved = $false; $skipZcodeSource = ""
}
if ($env:PLANNOTATOR_SKIP_SKILLS_INSTALL -match '^(1|true|yes)$') {
    $skipSkillsResolved = $true; $skipSkillsSource = "PLANNOTATOR_SKIP_SKILLS_INSTALL"
} elseif ($env:PLANNOTATOR_SKIP_SKILLS_INSTALL -match '^(0|false|no)$') {
    $skipSkillsResolved = $false; $skipSkillsSource = ""
}
if ($env:PLANNOTATOR_SKIP_CLAUDE_PLUGIN_UPDATE -match '^(1|true|yes)$') {
    $skipClaudePluginResolved = $true; $skipClaudePluginSource = "PLANNOTATOR_SKIP_CLAUDE_PLUGIN_UPDATE"
} elseif ($env:PLANNOTATOR_SKIP_CLAUDE_PLUGIN_UPDATE -match '^(0|false|no)$') {
    $skipClaudePluginResolved = $false; $skipClaudePluginSource = ""
}
if ($SkipCodex)  { $skipCodexResolved = $true;  $skipCodexSource = "-SkipCodex" }
if ($SkipGemini) { $skipGeminiResolved = $true; $skipGeminiSource = "-SkipGemini" }
if ($SkipKiro)   { $skipKiroResolved = $true;   $skipKiroSource = "-SkipKiro" }
if ($SkipVibe)   { $skipVibeResolved = $true;   $skipVibeSource = "-SkipVibe" }
if ($SkipOpencode) { $skipOpencodeResolved = $true; $skipOpencodeSource = "-SkipOpencode" }
if ($SkipQwen) { $skipQwenResolved = $true; $skipQwenSource = "-SkipQwen" }
if ($SkipZcode) { $skipZcodeResolved = $true; $skipZcodeSource = "-SkipZcode" }
if ($SkipSkills) { $skipSkillsResolved = $true; $skipSkillsSource = "-SkipSkills" }
if ($SkipClaudePlugin) { $skipClaudePluginResolved = $true; $skipClaudePluginSource = "-SkipClaudePlugin" }

# Pre-flight: if verification is requested, reject tags older than the first
# attested release before we download anything. Uses PowerShell's [version]
# class for proper numeric comparison (lexicographic string cmp gets
# v0.9.0 vs v0.10.0 backwards).
if ($verifyAttestationResolved) {
    # Pre-release and build-metadata tags (e.g. v0.18.0-rc1) are not
    # supported by [System.Version] - the cast throws on any `-` suffix.
    # install.sh handles these correctly via `sort -V`; Windows has no
    # built-in semver comparator, so we detect and reject explicitly
    # with an accurate error rather than surfacing a confusing "could
    # not parse" message from the catch block below.
    if ($latestTag -match '-') {
        [Console]::Error.WriteLine("Pre-release tags like $latestTag aren't currently supported for provenance verification on Windows. [System.Version] doesn't parse semver prerelease suffixes. Options:")
        [Console]::Error.WriteLine("  - Install without provenance verification: -SkipAttestation")
        [Console]::Error.WriteLine("  - Pin to a stable release tag (no -rc, -beta, etc.)")
        exit 1
    }
    try {
        $resolvedVersion = [version]($latestTag -replace '^v', '')
        $minVersion = [version]($minAttestedVersion -replace '^v', '')
    } catch {
        # Write-Error under Stop raises a new terminating error that
        # propagates past this catch and exits the script with code 1.
        Write-Error "Could not parse version tags for provenance check: latest=$latestTag min=$minAttestedVersion"
    }
    if ($resolvedVersion -lt $minVersion) {
        [Console]::Error.WriteLine("Provenance verification was requested, but $latestTag predates plannotator's attestation support.")
        [Console]::Error.WriteLine("The first release carrying signed build provenance is $minAttestedVersion. Options:")
        [Console]::Error.WriteLine("  - Pin to $minAttestedVersion or later: -Version $minAttestedVersion")
        [Console]::Error.WriteLine("  - Install without provenance verification: -SkipAttestation")
        [Console]::Error.WriteLine("  - Or unset PLANNOTATOR_VERIFY_ATTESTATION / remove verifyAttestation from $configPath")
        exit 1
    }
}

$binaryUrl = "https://github.com/$repo/releases/download/$latestTag/$binaryName"
$checksumUrl = "$binaryUrl.sha256"

# Create install directory
New-Item -ItemType Directory -Force -Path $installDir | Out-Null

$tmpFile = [System.IO.Path]::GetTempFileName()

# Release downloads retry a dropped connection (#2788): one reset used to fail
# the whole install or update. Up to 4 attempts, 2 s apart; the last failure
# stops the script as before. -UseBasicParsing avoids security prompts and
# keeps behavior consistent. No progress bar: on Windows PowerShell 5.1,
# drawing it slows a large Invoke-WebRequest download many times over. The
# binary uses this only when Invoke-ResumableDownload below fails.
# -ExpectedLength (when the size is known) makes a short file a failed
# attempt: Windows PowerShell 5.1's Invoke-WebRequest can return without an
# error when the connection closes before the end of the file.
function Invoke-ReleaseDownload {
    param([string]$Uri, [string]$OutFile, [long]$ExpectedLength = -1)
    $ProgressPreference = 'SilentlyContinue'
    $attempts = 4
    for ($attempt = 1; $attempt -le $attempts; $attempt++) {
        try {
            if ($OutFile) {
                Invoke-WebRequest -Uri $Uri -OutFile $OutFile -UseBasicParsing
                if ($ExpectedLength -ge 0 -and (Get-Item -LiteralPath $OutFile).Length -ne $ExpectedLength) {
                    throw "the connection closed before the end of the file"
                }
                return
            }
            return Invoke-WebRequest -Uri $Uri -UseBasicParsing
        } catch {
            if ($attempt -eq $attempts) { throw }
            Write-Host "Download failed ($($_.Exception.Message)); trying again..."
            Start-Sleep -Seconds 2
        }
    }
}

# The binary download continues where a dropped or stalled connection stopped
# (as install.sh's download_release_binary; keep the two in step), instead of
# starting the ~200 MB again from zero. Each attempt is one request to $Uri,
# the github.com URL (it redirects to a signed URL that expires, so that one
# is never reused); after the first, it asks only for the rest of the file
# (a Range request). Bounds: at most 30 attempts, at most 4 in a row that add
# no bytes, 2 s apart, and nothing past 6 hours from the start. A read that
# gets no data for 60 s is a stall: that attempt ends and the next continues.
# A server that answers a Range with the whole file (200) has it written from
# the start; a 206 for another part of the file empties the file so the next
# attempt starts from zero; a 416 (nothing left to send) ends it and the
# checksum decides. Throws when it gives up. HttpWebRequest is what
# Invoke-WebRequest uses on Windows PowerShell 5.1 (same proxy and TLS
# settings), and PowerShell 7 still has it.
# PLANNOTATOR_DOWNLOAD_STALL_SECONDS and PLANNOTATOR_DOWNLOAD_RETRY_DELAY are
# internal knobs for the tests.
function Invoke-ResumableDownload {
    param([string]$Uri, [string]$OutFile)
    $stallMs = 60000
    if ($env:PLANNOTATOR_DOWNLOAD_STALL_SECONDS -match '^[1-9][0-9]*$') { $stallMs = [int]$env:PLANNOTATOR_DOWNLOAD_STALL_SECONDS * 1000 }
    $delay = 2
    if ($env:PLANNOTATOR_DOWNLOAD_RETRY_DELAY -match '^[0-9]+$') { $delay = [int]$env:PLANNOTATOR_DOWNLOAD_RETRY_DELAY }
    $deadline = [DateTime]::UtcNow.AddSeconds(21600)
    $idle = 0
    for ($attempt = 1; $true; $attempt++) {
        $before = [long]0
        if (Test-Path -LiteralPath $OutFile) { $before = [long](Get-Item -LiteralPath $OutFile).Length }
        $request = $null
        $response = $null
        $body = $null
        $file = $null
        $failure = $null
        try {
            $request = [System.Net.WebRequest]::Create($Uri)
            $request.UserAgent = "plannotator-install"
            if ($before -gt 0) { $request.AddRange([long]$before) }
            try {
                $response = $request.GetResponse()
            } catch {
                $webError = $_.Exception
                while ($webError -and -not ($webError -is [System.Net.WebException])) { $webError = $webError.InnerException }
                if ($before -gt 0 -and $webError -and $webError.Response -and [int]$webError.Response.StatusCode -eq 416) {
                    $webError.Response.Close()
                    return
                }
                throw
            }
            $total = [long]-1
            $mode = [System.IO.FileMode]::Append
            if ([int]$response.StatusCode -eq 206) {
                $contentRange = [string]$response.Headers["Content-Range"]
                if (-not ($contentRange -match '^bytes ([0-9]+)-[0-9]+/([0-9]+)$') -or [long]$Matches[1] -ne $before) {
                    [System.IO.File]::WriteAllBytes($OutFile, [byte[]]@())
                    throw "the server sent another part of the file ($contentRange)"
                }
                $total = [long]$Matches[2]
            } else {
                $mode = [System.IO.FileMode]::Create
                $before = [long]0
                $total = [long]$response.ContentLength
            }
            # The size, for the fallback below to check its file against.
            if ($total -ge 0) { $script:binaryDownloadTotal = $total }
            $file = New-Object System.IO.FileStream -ArgumentList $OutFile, $mode, ([System.IO.FileAccess]::Write), ([System.IO.FileShare]::Read)
            $body = $response.GetResponseStream()
            $buffer = New-Object byte[] 65536
            while ($true) {
                $read = $body.ReadAsync($buffer, 0, $buffer.Length)
                if (-not $read.Wait($stallMs)) { throw "no data for $($stallMs / 1000) s" }
                $count = $read.Result
                if ($count -le 0) { break }
                $file.Write($buffer, 0, $count)
                if ([DateTime]::UtcNow -ge $deadline) { throw "the download took more than 6 hours" }
            }
            $file.Flush()
            if ($total -ge 0 -and $file.Length -ne $total) { throw "the connection closed before the end of the file" }
        } catch {
            $failure = $_
        } finally {
            # Abort first: closing a response that is still being sent could
            # wait for the rest of it.
            if ($failure -and $request) { try { $request.Abort() } catch { } }
            if ($file) { try { $file.Dispose() } catch { } }
            if ($body) { try { $body.Dispose() } catch { } }
            if ($response) { try { $response.Close() } catch { } }
        }
        if (-not $failure) { return }
        $now = [long]0
        if (Test-Path -LiteralPath $OutFile) { $now = [long](Get-Item -LiteralPath $OutFile).Length }
        if ($now -gt $before) { $idle = 0 } else { $idle++ }
        if ($attempt -ge 30 -or $idle -ge 4 -or [DateTime]::UtcNow -ge $deadline) { throw $failure }
        Write-Host "Download failed ($($failure.Exception.Message)); trying again..."
        Start-Sleep -Seconds $delay
    }
}

# Verify checksum
# Note: In Windows PowerShell 5.1, Invoke-WebRequest returns .Content as byte[] for non-HTML responses.
# We must handle both byte[] (PS 5.1) and string (PS 7+) for cross-version compatibility.
$checksumResponse = Invoke-ReleaseDownload -Uri $checksumUrl
if ($checksumResponse.Content -is [byte[]]) {
    $checksumContent = [System.Text.Encoding]::UTF8.GetString($checksumResponse.Content)
} else {
    $checksumContent = $checksumResponse.Content
}
$expectedChecksum = $checksumContent.Split(" ")[0].Trim().ToLower()
# The value must be 64 hex characters, as install.sh checks: an empty or
# garbled .sha256 (a proxy's page, a cut-off file) never gets as far as the compare.
if ($expectedChecksum -notmatch '^[0-9a-f]{64}$') {
    Remove-Item $tmpFile -Force -ErrorAction SilentlyContinue
    [Console]::Error.WriteLine("The checksum file for $binaryName $latestTag is not a SHA-256 checksum. Nothing was changed; try again later.")
    exit 1
}
$packedSuffixes = @('.gz')
if ($env:PLANNOTATOR_SKIP_COMPRESSED_DOWNLOAD -match '^(1|true|yes)$') { $packedSuffixes = @() }
$taken = $null
foreach ($packedSuffix in $packedSuffixes) {
    $packedFile = [System.IO.Path]::GetTempFileName()
    try {
        $probe = [System.Net.WebRequest]::Create("$binaryUrl$packedSuffix")
        $probe.Method = "HEAD"
        $probe.UserAgent = "plannotator-install"
        $probe.Timeout = 30000
        $probe.GetResponse().Close()
        Invoke-ResumableDownload -Uri "$binaryUrl$packedSuffix" -OutFile $packedFile 6>$null
        $source = [System.IO.File]::OpenRead($packedFile)
        try {
            $gzip = New-Object System.IO.Compression.GZipStream -ArgumentList $source, ([System.IO.Compression.CompressionMode]::Decompress)
            $target = [System.IO.File]::Create($tmpFile)
            try { $gzip.CopyTo($target) } finally { $target.Dispose(); $gzip.Dispose() }
        } finally {
            $source.Dispose()
        }
        if ((Get-FileHash -Path $tmpFile -Algorithm SHA256).Hash.ToLower() -eq $expectedChecksum) { $taken = "$binaryName$packedSuffix" }
    } catch {
    } finally {
        Remove-Item -Force -LiteralPath $packedFile -ErrorAction SilentlyContinue
    }
    if ($taken) { break }
    [System.IO.File]::WriteAllBytes($tmpFile, [byte[]]@())
}

if (-not $taken) {
    $binaryDownloadTotal = [long]-1
    try {
        Invoke-ResumableDownload -Uri $binaryUrl -OutFile $tmpFile
    } catch {
        # The download that came before the resumable one gets the last word, in
        # case something in the one above does not work on this machine.
        Write-Host "Download failed ($($_.Exception.Message)); trying again..."
        try {
            Invoke-ReleaseDownload -Uri $binaryUrl -OutFile $tmpFile -ExpectedLength $binaryDownloadTotal
        } catch {
            Remove-Item -Force -LiteralPath $tmpFile -ErrorAction SilentlyContinue
            throw
        }
    }
    $taken = $binaryName
}
Write-Host "Downloaded $taken."

$actualChecksum = (Get-FileHash -Path $tmpFile -Algorithm SHA256).Hash.ToLower()

if ($actualChecksum -ne $expectedChecksum) {
    Remove-Item $tmpFile -Force
    Write-Error "Checksum verification failed!"
}

if ($verifyAttestationResolved) {
    # $verifyAttestationResolved was decided before the download and the
    # MIN_ATTESTED_VERSION pre-flight already rejected older tags. At this
    # point we know the tag is attested and gh should find a bundle.
    if (Get-Command gh -ErrorAction SilentlyContinue) {
        # Credential-free path first (#1178): the attestations endpoint on
        # api.github.com is world-readable for public repos, so fetch the
        # Sigstore bundle anonymously and hand it to gh via --bundle. This
        # drops the gh-login requirement; gh's own authenticated fetch is
        # only used as a fallback when the public fetch fails. Single fetch
        # attempt, deliberately never retried: the unauthenticated API
        # allows 60 requests/hour per IP.
        $bundleFile = $null
        $bundleFallbackReason = ""
        try {
            $attUrl = "https://api.github.com/repos/$repo/attestations/sha256:$actualChecksum"
            # Raw text via Invoke-WebRequest, NOT Invoke-RestMethod: the
            # bundle is extracted below as a byte-exact substring of the
            # response, never round-tripped through PowerShell's JSON
            # parser. ConvertFrom-Json coerces date-shaped strings into
            # DateTime objects and ConvertTo-Json re-serializes them
            # differently across PowerShell 5.1 and 7, which could corrupt
            # a bundle field and turn into a false verification failure.
            $attResp = Invoke-WebRequest -Uri $attUrl -UseBasicParsing -TimeoutSec 30
            $attRaw = if ($attResp.Content -is [byte[]]) { [System.Text.Encoding]::UTF8.GetString($attResp.Content) } else { [string]$attResp.Content }
            # The response is { "attestations": [ { "bundle": {...} } ] }.
            # gh --bundle expects the bundle values themselves, one JSON
            # document per line (the JSONL format `gh attestation download`
            # writes). Scan for each `"bundle":` key and copy its balanced
            # object verbatim; the scanner is string-literal aware so
            # braces inside JSON strings cannot derail the depth count.
            $bundles = @()
            $searchFrom = 0
            while ($true) {
                # Ordinal comparison: culture-sensitive IndexOf can mismatch
                # under exotic locales; byte-literal key search must not.
                $keyIdx = $attRaw.IndexOf('"bundle"', $searchFrom, [System.StringComparison]::Ordinal)
                if ($keyIdx -lt 0) { break }
                $searchFrom = $keyIdx + 8
                $i = $keyIdx + 8
                while ($i -lt $attRaw.Length -and [char]::IsWhiteSpace($attRaw[$i])) { $i++ }
                if ($i -ge $attRaw.Length -or $attRaw[$i] -ne ':') { continue }
                $i++
                while ($i -lt $attRaw.Length -and [char]::IsWhiteSpace($attRaw[$i])) { $i++ }
                if ($i -ge $attRaw.Length -or $attRaw[$i] -ne '{') { continue }
                $depth = 0
                $inString = $false
                $escaped = $false
                $start = $i
                for (; $i -lt $attRaw.Length; $i++) {
                    $ch = $attRaw[$i]
                    if ($escaped) { $escaped = $false; continue }
                    if ($inString) {
                        if ($ch -eq '\') { $escaped = $true }
                        elseif ($ch -eq '"') { $inString = $false }
                        continue
                    }
                    if ($ch -eq '"') { $inString = $true; continue }
                    if ($ch -eq '{') { $depth++; continue }
                    if ($ch -eq '}') {
                        $depth--
                        if ($depth -eq 0) {
                            $bundles += $attRaw.Substring($start, $i - $start + 1)
                            $searchFrom = $i + 1
                            break
                        }
                    }
                }
            }
            if ($bundles.Count -gt 0) {
                # WriteAllText writes UTF-8 without a BOM so gh's JSON
                # parser accepts the first line.
                $bundleFile = Join-Path ([System.IO.Path]::GetTempPath()) "plannotator-bundle-$([System.Guid]::NewGuid().ToString('N')).jsonl"
                [System.IO.File]::WriteAllText($bundleFile, (($bundles -join "`n") + "`n"))
            } else {
                $bundleFallbackReason = "Could not extract a bundle from the attestations API response"
            }
        } catch {
            $bundleFile = $null
            $bundleFallbackReason = "Could not fetch the attestation bundle from the public API"
        }
        # Constrain verification to the exact tag + signing workflow - see
        # install.sh comment for rationale.
        $usedBundle = $false
        if ($bundleFile) {
            $usedBundle = $true
            $verifyOutput = & gh attestation verify $tmpFile `
                --bundle $bundleFile `
                --repo $repo `
                --source-ref "refs/tags/$latestTag" `
                --signer-workflow "backnotprop/plannotator/.github/workflows/release.yml" 2>&1
            if ($LASTEXITCODE -ne 0) {
                # H1: a --bundle failure is not necessarily a provenance
                # failure (an older gh rejects the flag outright, a corrupt
                # bundle fails parsing, etc.). Retry once through the exact
                # authenticated path before classifying anything; only the
                # retry's verdict is reported. A real provenance failure
                # fails again here, so nothing bad ever slips through.
                Write-Host "Bundle-based verification did not complete; retrying via gh's authenticated fetch."
                $usedBundle = $false
                $verifyOutput = & gh attestation verify $tmpFile `
                    --repo $repo `
                    --source-ref "refs/tags/$latestTag" `
                    --signer-workflow "backnotprop/plannotator/.github/workflows/release.yml" 2>&1
            }
        } else {
            Write-Host "$bundleFallbackReason; falling back to gh's authenticated fetch."
            $verifyOutput = & gh attestation verify $tmpFile `
                --repo $repo `
                --source-ref "refs/tags/$latestTag" `
                --signer-workflow "backnotprop/plannotator/.github/workflows/release.yml" 2>&1
        }
        $verifyExitCode = $LASTEXITCODE
        if ($bundleFile) { Remove-Item $bundleFile -Force -ErrorAction SilentlyContinue }
        if ($verifyExitCode -eq 0) {
            if ($usedBundle) {
                Write-Host "Verified build provenance (SLSA, credential-free via the public attestations API)"
            } else {
                Write-Host "Verified build provenance (SLSA)"
            }
        } else {
            # Write to stderr directly - Write-Host goes to PowerShell's
            # Information stream, which is silently dropped when callers
            # redirect stderr for error reporting in CI/CD pipelines.
            #
            # `& gh ... 2>&1` captures multi-line output as an object[]
            # array. Passing the array directly to [Console]::Error.WriteLine
            # binds to the WriteLine(object) overload, which calls ToString()
            # on the array and yields the useless literal "System.Object[]".
            # Out-String normalizes the array back into a single formatted
            # string so the actual gh diagnostic is visible.
            $verifyText = ($verifyOutput | Out-String).TrimEnd()
            [Console]::Error.WriteLine($verifyText)
            Remove-Item $tmpFile -Force
            if ($verifyText -match "Sigstore verifiers") {
                # gh could not initialize the Sigstore trusted root. The TUF
                # root is fetched on EVERY run (not embedded, not cached), so
                # this is a connectivity failure, not a provenance failure.
                Write-Error "Could not initialize the Sigstore trust root (TUF). Provenance verification needs network access on every run; the trusted root is fetched per-run, never cached. This is a connectivity failure, NOT evidence of a bad binary. Refusing to install unverified; retry with network access or pass -SkipAttestation."
            } elseif ($verifyText -match "gh auth login") {
                # Only reachable on the authenticated path: the bundle path
                # was unavailable or did not complete AND gh has no login to
                # fetch the attestation itself. Environment problem, not a
                # provenance failure.
                Write-Error "The credential-free bundle path did not complete and gh is not logged in, so the authenticated fallback could not run. Retry with network access to api.github.com, run 'gh auth login', or pass -SkipAttestation."
            } else {
                Write-Error "Attestation verification failed! The binary's SHA256 matched, but no valid signed provenance was found for $repo. Refusing to install."
            }
        }
    } else {
        Remove-Item $tmpFile -Force
        Write-Error "verifyAttestation is enabled but gh CLI was not found. Install https://cli.github.com (no login is needed when the public attestation bundle fetch succeeds), or unset PLANNOTATOR_VERIFY_ATTESTATION / remove verifyAttestation from $configPath / pass -SkipAttestation."
    }
} else {
    Write-Host "SHA256 verified. For build provenance verification, see"
    Write-Host "https://docs.plannotator.ai/open-source/start/installation#pin-or-verify-a-release"
}

# Stage the new binary next to the target first (a copy when %TEMP% is on
# another volume), so the swap below is two renames on one volume, back to
# back: plannotator.exe is missing for no longer than that.
$stagedExe = "$installDir\plannotator.exe.new"
try {
    Remove-Item -Force -LiteralPath $stagedExe -ErrorAction SilentlyContinue
    Move-Item -Force -LiteralPath $tmpFile -Destination $stagedExe -ErrorAction Stop
    $tmpFile = $stagedExe
} catch {
    Remove-Item -Force -LiteralPath $tmpFile -ErrorAction SilentlyContinue
    Remove-Item -Force -LiteralPath $stagedExe -ErrorAction SilentlyContinue
    throw
}

# Windows cannot overwrite or delete a running .exe, but it can RENAME one.
# Move any current binary aside to plannotator.exe.old (a running plannotator
# keeps working from the renamed file), then move the new one into place. The
# .old file from an earlier run is removed first when nothing still holds it;
# one that is still locked is left under a unique name and swept next time.
# This is what lets a background auto-update (#1634) run while a session is open.
$targetExe = "$installDir\plannotator.exe"
# Only the two names this block creates are swept (-Filter alone would also
# match any other file that happens to start with the prefix).
Get-ChildItem -Path $installDir -Filter "plannotator.exe.old*" -File -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -match '^plannotator\.exe\.old(-[0-9a-f]{32})?$' } |
    ForEach-Object { Remove-Item -Force $_.FullName -ErrorAction SilentlyContinue }
$asideExe = $null
$asideFailed = $false
if (Test-Path $targetExe) {
    $asideExe = "$targetExe.old"
    if (Test-Path $asideExe) { $asideExe = "$targetExe.old-$([System.Guid]::NewGuid().ToString('N'))" }
    # Another program (antivirus, an indexer) can hold the exe for a moment and
    # make the rename fail: retry with a short backoff, about 2 s in all, the
    # same as the app's own config writes.
    $asideDelaysMs = @(10, 20, 40, 80, 160, 320, 500, 500, 500)
    for ($asideTry = 0; ; $asideTry++) {
        try {
            Move-Item -Force $targetExe $asideExe -ErrorAction Stop
            break
        } catch {
            if ($asideTry -ge $asideDelaysMs.Count) {
                $asideExe = $null
                $asideFailed = $true
                break
            }
            Start-Sleep -Milliseconds $asideDelaysMs[$asideTry]
        }
    }
}
try {
    Move-Item -Force $tmpFile "$installDir\plannotator.exe" -ErrorAction Stop
} catch {
    if ($asideExe -and -not (Test-Path $targetExe)) {
        Move-Item -Force $asideExe $targetExe -ErrorAction SilentlyContinue
    }
    Remove-Item -Force $tmpFile -ErrorAction SilentlyContinue
    if ($asideFailed) {
        throw "Could not replace $targetExe ($($_.Exception.Message)). Close other Plannotator windows or wait a moment and run the update again."
    }
    throw
}
if ($asideExe) { Remove-Item -Force $asideExe -ErrorAction SilentlyContinue }

# Clean up old install locations that may take precedence in PATH. Only now that the
# new binary is in place: a download that fails leaves the old one working.
$oldLocations = @(
    "$env:USERPROFILE\.local\bin\plannotator.exe",
    "$env:USERPROFILE\.local\bin\plannotator"
)

foreach ($oldPath in $oldLocations) {
    if (Test-Path $oldPath) {
        Write-Host "Removing old installation at $oldPath..."
        Remove-Item -Force $oldPath -ErrorAction SilentlyContinue
    }
}

Write-Host ""
Write-Host "plannotator $latestTag installed to $installDir\plannotator.exe"

# Add $installDir to the user PATH if not already there. Extracted so both the
# -Minimal early exit and the normal flow reuse it (mirrors install.sh's
# print_path_advice).
function Show-PathAdvice {
    $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
    if (($userPath -split ';' | ForEach-Object { $_.Trim().TrimEnd('\') }) -notcontains $installDir) {
        Write-Host ""
        Write-Host "$installDir is not in your PATH. Adding it..."
        [Environment]::SetEnvironmentVariable("Path", "$userPath;$installDir", "User")
        Write-Host "Added to PATH. Restart your terminal for changes to take effect."
    }
    Write-Host ""
    Write-Host "To uninstall later: plannotator uninstall"
}

# Retire only the old downloaded runtime after the binary swap. Leave links alone.
try {
    $vendor = Get-Item -LiteralPath (Join-Path $configDir "vendor") -Force -ErrorAction Stop
    $oldRuntime = Get-Item -LiteralPath (Join-Path $vendor.FullName "agent-terminal") -Force -ErrorAction Stop
    if ($oldRuntime.PSIsContainer -and -not (($vendor.Attributes -bor $oldRuntime.Attributes) -band [IO.FileAttributes]::ReparsePoint)) {
        [IO.Directory]::Delete($oldRuntime.FullName, $true)
    }
} catch { }

# Binary-only mode stops here (see the $minimalResolved resolution near the top): the
# binary is installed, so add it to PATH and exit before any sidecar download,
# agent integration, skill checkout, or config write. Only the
# binary, its PATH entry, and install-flags.json (Write-InstallFlags, so a
# later auto-update stays binary-only) are added - no CallDiff runtime
# or per-agent skills, hooks, or config.
if ($minimalResolved) {
    Write-InstallFlags
    Show-PathAdvice
    Write-Host ""
    Write-Host "Minimal install complete - only the plannotator binary was installed."
    Write-Host "No skills, hooks, agent integrations, or config files were written."
    exit 0
}

Install-CallFlowRuntime

Show-PathAdvice

# Claude Code plugin: repair the marketplace clone, never rewrite it.
#
# <claude config>\plugins\marketplaces\plannotator is Claude Code's own git
# clone of this repository; installing or updating the plugin copies
# apps/hook from it into the plugin cache. Installers used to overwrite its
# apps/hook/hooks/hooks.json with a hard-coded copy (#230 stale timeout, #267
# Windows exe path). That copy drifted from the repo file (#689 dropped the
# EnterPlanMode hook; later it dropped "modules", the Claude Code mod), so
# nothing writes it now: the clone's own file is the source of truth.
#
# An earlier installer's rewrite can still be sitting in the clone as a local
# edit. Restore the file from the clone's HEAD, but only when it differs from
# HEAD AND its content (whitespace removed) is exactly one of the shapes those
# installers wrote, so a user's own edit is never discarded. Needs git. Same
# pattern as LEGACY_PLUGIN_HOOKS_RE in install.sh and install.cmd (keep the
# three in step); written with \x22 / \x5c and \A / \z so it carries no
# quote, pipe, percent or exclamation mark and cmd.exe can carry it verbatim.
$pluginMarketplaceDir = if ($env:CLAUDE_CONFIG_DIR) { "$env:CLAUDE_CONFIG_DIR\plugins\marketplaces\plannotator" } else { "$env:USERPROFILE\.claude\plugins\marketplaces\plannotator" }
$pluginHooks = "$pluginMarketplaceDir\apps\hook\hooks\hooks.json"
$legacyPluginHooksRe = '\A\{\x22hooks\x22:\{(\x22PreToolUse\x22:\[\{\x22matcher\x22:\x22EnterPlanMode\x22,\x22hooks\x22:\[\{\x22type\x22:\x22command\x22,\x22command\x22:\x22(\x5c\x22)?[^\x22\x5c]*plannotator(\.exe)?(\x5c\x22)?improve-context\x22,\x22timeout\x22:5\}\]\}\],)?\x22PermissionRequest\x22:\[\{\x22matcher\x22:\x22ExitPlanMode\x22,\x22hooks\x22:\[\{\x22type\x22:\x22command\x22,\x22command\x22:\x22(\x5c\x22)?[^\x22\x5c]*plannotator(\.exe)?(\x5c\x22)?\x22,\x22timeout\x22:345600\}\]\}\]\}\}\z'

function Repair-LegacyPluginHooks {
    param([string]$Clone)
    $rel = "apps/hook/hooks/hooks.json"
    $file = Join-Path $Clone "apps\hook\hooks\hooks.json"
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { return }
    if (-not (Get-Command git -ErrorAction SilentlyContinue)) { return }
    # $ErrorActionPreference=Stop would turn git's stderr into a terminating
    # error under Windows PowerShell 5.1; every step here is best effort.
    $local:ErrorActionPreference = 'Continue'
    # Only a git clone that tracks the file...
    & git -C $Clone cat-file -e "HEAD:$rel" 2>$null
    if ($LASTEXITCODE -ne 0) { return }
    # ...and only while it differs from HEAD (exit 1; 0 is clean, >1 an error).
    & git -C $Clone diff --quiet HEAD -- $rel 2>$null
    if ($LASTEXITCODE -ne 1) { return }
    $raw = Get-Content -LiteralPath $file -Raw -ErrorAction SilentlyContinue
    if ($null -eq $raw) { return }
    $compact = $raw -replace '[\s\uFEFF]', ''
    if ($compact -notmatch $legacyPluginHooksRe) { return }
    & git -C $Clone checkout -q -- $rel 2>$null
    if ($LASTEXITCODE -eq 0) {
        Write-Host "Restored $file from its git checkout (an earlier installer had rewritten it)."
    }
}
try { Repair-LegacyPluginHooks -Clone $pluginMarketplaceDir } catch { }

# Claude Code plugin: update it when it is already installed.
#
# The plugin comes from a GitHub marketplace, which Claude Code does not
# auto-update by default, so a binary update used to leave an old plugin
# behind. When the claude CLI is on PATH and plannotator@plannotator is in
# Claude Code's plugin registry (<claude config>\plugins\installed_plugins.json,
# at user scope), run the two commands this script used to only print. Runs
# after the repair above, so a repaired clone is what gets copied. It never
# installs the plugin, never touches another marketplace or plugin (apart
# from the companion plannotator-run, below), never
# prompts (stdin is a pipe closed at once), and never fails the install: each command
# is time-bounded and a failure prints the manual commands. Opt out with
# -SkipClaudePlugin, PLANNOTATOR_SKIP_CLAUDE_PLUGIN_UPDATE=1 or
# skipInstall.claudePlugin; -Minimal exits before this. Same steps as
# install.sh and install.cmd (keep the three in step).
$claudePluginId = "plannotator@plannotator"
# The companion plugin (apps/hook-run): installed, then kept updated, next to
# the plugin above, only on Claude Code 2.1.326 or later, because Claude Code
# before 2.1.326 refuses the companion's hook. Never removed on an older one.
$claudeRunPluginId = "plannotator-run@plannotator"
$claudeRunPluginMinClaude = "2.1.326"
$claudePluginRegistry = if ($env:CLAUDE_CONFIG_DIR) { "$env:CLAUDE_CONFIG_DIR\plugins\installed_plugins.json" } else { "$env:USERPROFILE\.claude\plugins\installed_plugins.json" }
# none | manual (installed, no claude CLI) | skipped | updated | current | failed
# | no-marketplace (the plannotator marketplace is gone; re-add it)
$claudePluginState = "none"
$claudePluginVersion = ""
# The installed plugin's version before this run (for Show-ClaudePluginReloadAlert).
$claudePluginFromVersion = ""

# The user-scope install record for plannotator@plannotator (or the plugin id
# in -Id), or $null. A record
# without a scope (the v1 registry) counts as the user install; a project- or
# local-scope-only install is left alone (the update below targets
# --scope user).
function Get-ClaudePluginUserRecord {
    param([string]$Id = $claudePluginId)
    if (-not (Test-Path -LiteralPath $claudePluginRegistry -PathType Leaf)) { return $null }
    try {
        $registry = Get-Content -LiteralPath $claudePluginRegistry -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
    } catch { return $null }
    if ($null -eq $registry -or $null -eq $registry.plugins) { return $null }
    $entry = $registry.plugins.$Id
    if ($null -eq $entry) { return $null }
    return @($entry) | Where-Object { $null -ne $_ -and ((-not $_.scope) -or ($_.scope -eq "user")) } | Select-Object -First 1
}

# The person turned the plugin off: `claude plugin disable` writes
# "plannotator@plannotator": false under enabledPlugins in Claude Code's user
# settings (beside the plugins folder). Unreadable reads as not disabled.
function Test-ClaudePluginDisabled {
    try {
        $settingsPath = Join-Path (Split-Path -Parent (Split-Path -Parent $claudePluginRegistry)) "settings.json"
        if (-not (Test-Path -LiteralPath $settingsPath -PathType Leaf)) { return $false }
        $settings = Get-Content -LiteralPath $settingsPath -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
        return ($null -ne $settings -and $null -ne $settings.enabledPlugins -and $settings.enabledPlugins.$claudePluginId -eq $false)
    } catch { return $false }
}

# The record the daily check keeps (packages/server/claude-run-companion.ts,
# in the data dir). The companion is installed once per Claude Code config
# folder, so companionSeenIn has one entry per folder (Get-ClaudeConfigFolderKey):
# {"seen":true,"mainInstalledAt":"<the main plugin's installedAt>"}, written
# once the companion was installed by Plannotator or found installed there.
# Absent now, with this folder's entry from this same install of the main
# plugin, means the person removed it, and it stays removed. No entry (another
# folder, an older record), a main plugin installed again since (Claude Code
# sets installedAt anew; an update keeps it), or an unreadable record: never
# installed here.
function Get-ClaudeRunPluginMarker {
    try {
        $path = Join-Path $configDir "claude-run-companion.json"
        if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { return $null }
        return Get-Content -LiteralPath $path -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
    } catch { return $null }
}

# An installedAt as Claude Code wrote it (2026-11-30T18:48:02.407Z), or "".
# PowerShell 7's ConvertFrom-Json reads such a string as a [datetime]: it is
# written back in the same form (UTC, milliseconds, Z), so it compares equal.
function Get-ClaudeInstalledAtText {
    param($Value)
    if ($Value -is [datetime]) {
        if ($Value.Kind -eq [DateTimeKind]::Unspecified) { $Value = [datetime]::SpecifyKind($Value, [DateTimeKind]::Utc) }
        return $Value.ToUniversalTime().ToString('yyyy-MM-dd\THH:mm:ss.fff\Z', [System.Globalization.CultureInfo]::InvariantCulture)
    }
    if ($Value -is [string]) { return $Value }
    return ""
}

# Claude Code's config folder (beside the plugins folder) as the daily check
# keys it in that record: its full path, a link to it followed, lower case on
# Windows.
function Get-ClaudeConfigFolderKey {
    $folder = Split-Path -Parent (Split-Path -Parent $claudePluginRegistry)
    try {
        $folder = [System.IO.Path]::GetFullPath($folder)
        $item = Get-Item -LiteralPath $folder -Force -ErrorAction Stop
        $target = @($item.Target)[0]
        if ($item.LinkType -and $target) { $folder = [System.IO.Path]::GetFullPath([System.IO.Path]::Combine((Split-Path -Parent $folder), [string]$target)) }
    } catch { }
    $folder = $folder.TrimEnd('\', '/')
    if ([System.IO.Path]::DirectorySeparatorChar -eq '\') { $folder = $folder.ToLowerInvariant() }
    return $folder
}

# That record has this folder's entry, written beside this same install of
# the main plugin (its installedAt now). Anything else reads as never seen here.
function Test-ClaudeRunPluginSeenHere {
    try {
        $installedAt = Get-ClaudeInstalledAtText (Get-ClaudePluginUserRecord).installedAt
        $marker = Get-ClaudeRunPluginMarker
        if (-not $installedAt -or $null -eq $marker) { return $false }
        $key = Get-ClaudeConfigFolderKey
        foreach ($entry in @($marker.companionSeenIn.PSObject.Properties)) {
            if ($entry -and $entry.Name -ceq $key -and $entry.Value.seen -is [bool] -and $entry.Value.seen -and (Get-ClaudeInstalledAtText $entry.Value.mainInstalledAt) -ceq $installedAt) { return $true }
        }
    } catch { }
    return $false
}

# Note in that record that the companion is installed in this folder, keeping
# the daily check's checkedAt and the other folders' entries. Written whole to
# a temp file and moved (the temp file removed if that fails); never fails.
function Set-ClaudeRunPluginSeen {
    $temp = $null
    try {
        $installedAt = Get-ClaudeInstalledAtText (Get-ClaudePluginUserRecord).installedAt
        if (-not $installedAt) { return }
        $key = Get-ClaudeConfigFolderKey
        $marker = Get-ClaudeRunPluginMarker
        $record = [ordered]@{}
        if ($null -ne $marker -and $marker.checkedAt -is [ValueType]) { $record.checkedAt = [long]$marker.checkedAt }
        $seenIn = [ordered]@{}
        foreach ($entry in @($marker.companionSeenIn.PSObject.Properties)) {
            $at = Get-ClaudeInstalledAtText $entry.Value.mainInstalledAt
            if ($entry -and $entry.Name -ne $key -and $entry.Value.seen -is [bool] -and $entry.Value.seen -and $at) { $seenIn[$entry.Name] = [ordered]@{ seen = $true; mainInstalledAt = $at } }
        }
        $seenIn[$key] = [ordered]@{ seen = $true; mainInstalledAt = $installedAt }
        $record.companionSeenIn = $seenIn
        $null = New-Item -ItemType Directory -Force -Path $configDir -ErrorAction Stop
        $path = Join-Path $configDir "claude-run-companion.json"
        $temp = "$path.tmp.$PID"
        Set-Content -LiteralPath $temp -Value (ConvertTo-Json -InputObject $record -Compress -Depth 5) -ErrorAction Stop
        Move-Item -LiteralPath $temp -Destination $path -Force -ErrorAction Stop
    } catch {
        if ($temp) { Remove-Item -LiteralPath $temp -Force -ErrorAction SilentlyContinue }
    }
}

function Get-ClaudePluginFingerprint {
    param($Record)
    if ($null -eq $Record) { return "||" }
    return "$($Record.version)|$($Record.gitCommitSha)|$($Record.installPath)"
}

# Run claude with arguments and a time limit. Returns "" on success, else why
# it failed. The process is started directly (not Start-Process, whose
# -RedirectStandardInput copies a file into the pipe after the start and throws
# "Broken pipe" when claude exits first): stdin is a pipe closed right away in
# its own try/catch, so a claude that exits before that is not an error, and
# only a failing start is reported as "could not run claude". With
# -KeepOutput, a successful run's stdout is left in $script:claudeOutput.
function Invoke-ClaudeWithTimeLimit {
    param([string]$ClaudePath, [string[]]$Arguments, [int]$Seconds, [switch]$KeepOutput)
    $script:claudeOutput = ""
    $info = New-Object System.Diagnostics.ProcessStartInfo
    $info.FileName = $ClaudePath
    $info.Arguments = ($Arguments -join " ")
    $info.UseShellExecute = $false
    $info.RedirectStandardInput = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $info.CreateNoWindow = $true
    try {
        $p = [System.Diagnostics.Process]::Start($info)
    } catch {
        return "could not run claude: $($_.Exception.Message)"
    }
    try { $p.StandardInput.Close() } catch { }
    # Read both pipes asynchronously so a chatty claude can never fill one and
    # block while we wait.
    $outTask = $p.StandardOutput.ReadToEndAsync()
    $errTask = $p.StandardError.ReadToEndAsync()
    if (-not $p.WaitForExit($Seconds * 1000)) {
        try { $p.Kill($true) } catch { try { $null = & taskkill /T /F /PID $p.Id 2>$null } catch { }; try { $p.Kill() } catch { } }
        return "timed out after ${Seconds}s"
    }
    $p.WaitForExit()
    if ($p.ExitCode -eq 0) {
        if ($KeepOutput) { try { if ($outTask.Wait(5000)) { $script:claudeOutput = [string]$outTask.Result } } catch { } }
        return ""
    }
    # A process claude left behind may keep a pipe open; never wait long.
    $texts = @()
    foreach ($task in @($errTask, $outTask)) {
        $text = ""
        try { if ($task.Wait(5000)) { $text = [string]$task.Result } } catch { }
        $texts += $text
    }
    # The last non-empty line claude printed, stderr first.
    $last = $null
    foreach ($text in $texts) {
        $last = @($text -split "\r?\n") |
            ForEach-Object { ($_ -replace '[^\x20-\x7E]', '').Trim() } |
            Where-Object { $_ } | Select-Object -Last 1
        if ($last) { break }
    }
    # The plannotator marketplace itself is gone (removed by hand): updating
    # cannot work, re-adding it does.
    foreach ($line in @($texts | ForEach-Object { $_ -split "\r?\n" })) {
        if ($line -match 'marketplace' -and $line -match 'not found|not exist|no such|unknown') { $script:claudeMarketplaceMissing = $true }
    }
    if ($last -and $last.Length -gt 200) { $last = $last.Substring(0, 200) }
    if ($last) { return "claude exited $($p.ExitCode): $last" }
    return "claude exited $($p.ExitCode)"
}

# --scope user always: `claude plugin update` auto-detects the scope on current
# Claude Code, and from inside a project with a project-scope install it would
# update that record and leave the user install old.
function Write-ClaudePluginManualUpdate {
    Write-Host "  claude plugin marketplace update plannotator"
    Write-Host "  claude plugin update $claudePluginId --scope user"
}

function Write-ClaudePluginMarketplaceReadd {
    Write-Host "  claude plugin marketplace add backnotprop/plannotator"
    Write-Host "  claude plugin update $claudePluginId --scope user"
}

function Update-ClaudePluginIfInstalled {
    $local:ErrorActionPreference = 'Continue'
    $record = Get-ClaudePluginUserRecord
    if ($null -eq $record) { return }
    $script:claudePluginFromVersion = if ($record.version) { "$($record.version)" } else { "" }
    $claude = Get-Command claude -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    # Not on PATH: Claude Code's own install folders (its native installer's
    # .local\bin, the older .claude\local), as the Inbox's launcher looks. An
    # update started by the Inbox or a review window runs with that process's
    # PATH, which can lack them.
    foreach ($dir in @(@('.local', 'bin'), @('.claude', 'local'))) {
        if (-not $claude -and $env:USERPROFILE) {
            $candidate = [System.IO.Path]::Combine($env:USERPROFILE, $dir[0], $dir[1], 'claude')
            $claude = Get-Command $candidate -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        }
    }
    if (-not $claude) {
        $script:claudePluginState = "manual"
        return
    }
    if ($skipClaudePluginResolved) {
        $script:claudePluginState = "skipped"
        Write-Host "Claude Code plugin: not updated ($skipClaudePluginSource)."
        return
    }
    # A pinned install (-Version naming a tag) keeps the plugin it has: the
    # plugin update always installs the newest plugin, which would not match
    # an older binary. Background auto-update passes the newest release it
    # just resolved as -Version and exports the same tag as
    # PLANNOTATOR_UPDATE_VERSION, so that run is not pinned. No network call.
    if (($Version -ne "latest") -and ($env:PLANNOTATOR_UPDATE_VERSION -ne $latestTag)) {
        $script:claudePluginState = "skipped"
        Write-Host "Claude Code plugin: not updated: pinned to $latestTag; updating would install the newest plugin."
        return
    }
    # Seconds per command. Internal knob for the tests. Claude Code stops its
    # own git clone or fetch of the marketplace after 120 s unless
    # CLAUDE_CODE_PLUGIN_GIT_TIMEOUT_MS says otherwise, which failed updates on
    # slow links: the commands get 10 minutes for git (a value the person set
    # is kept), and 11 for the whole command.
    $seconds = 660
    if ($env:PLANNOTATOR_CLAUDE_PLUGIN_TIMEOUT -match '^[1-9][0-9]*$') { $seconds = [int]$env:PLANNOTATOR_CLAUDE_PLUGIN_TIMEOUT }
    if (-not $env:CLAUDE_CODE_PLUGIN_GIT_TIMEOUT_MS) { $env:CLAUDE_CODE_PLUGIN_GIT_TIMEOUT_MS = "600000" }
    $before = Get-ClaudePluginFingerprint $record
    # CLAUDECODE is cleared for these commands: an auto-update started from a
    # Claude Code session inherits it, and it marks a nested Claude Code.
    Remove-Item Env:CLAUDECODE -ErrorAction SilentlyContinue
    Write-Host "Updating the Claude Code plugin..."
    $script:claudeMarketplaceMissing = $false
    $failed = Invoke-ClaudeWithTimeLimit -ClaudePath $claude.Source -Arguments @("plugin", "marketplace", "update", "plannotator") -Seconds $seconds
    if (-not $failed) {
        $failed = Invoke-ClaudeWithTimeLimit -ClaudePath $claude.Source -Arguments @("plugin", "update", $claudePluginId, "--scope", "user") -Seconds $seconds
    }
    if ($failed -and $script:claudeMarketplaceMissing) {
        $script:claudePluginState = "no-marketplace"
        Write-Host "Claude Code plugin: could not update it (the plannotator marketplace is not registered). Re-add it, then restart Claude Code:"
        Write-ClaudePluginMarketplaceReadd
        return
    }
    if ($failed) {
        $script:claudePluginState = "failed"
        Write-Host "Claude Code plugin: could not update it ($failed). Run these, then restart Claude Code:"
        Write-ClaudePluginManualUpdate
        return
    }
    # The companion plugin, after both commands above and before the result
    # line, only when one local `claude --version` has a line
    # `<x.y.z> (Claude Code)` at 2.1.326 or later (anything else is an unknown
    # version and does nothing), and only while the person has not disabled
    # the plugin. Installed unless the record says Plannotator installed or
    # saw it in this config folder beside this same install of the main plugin
    # (then the person removed it, and it stays removed); updated when it is
    # there. It is silent: nothing is printed for it, whatever happens,
    # and it never changes the result below. `--version` gets its own short
    # limit (20 s; PLANNOTATOR_CLAUDE_VERSION_TIMEOUT, an internal knob for
    # the tests): a check that takes seconds must not hold an install for 11 min.
    # Its own try: nothing in it may skip the result line below.
    try { if (-not (Test-ClaudePluginDisabled)) {
        $versionSeconds = 20
        if ($env:PLANNOTATOR_CLAUDE_VERSION_TIMEOUT -match '^[1-9][0-9]*$') { $versionSeconds = [int]$env:PLANNOTATOR_CLAUDE_VERSION_TIMEOUT }
        $claudeCodeVersion = $null
        if (-not (Invoke-ClaudeWithTimeLimit -ClaudePath $claude.Source -Arguments @("--version") -Seconds $versionSeconds -KeepOutput)) {
            # The first line that reads `x.y.z (Claude Code)`, as the daily
            # check reads it (a wrapper may print its own line first).
            foreach ($versionLine in @("$($script:claudeOutput)" -split '\r?\n')) {
                if ($versionLine.Trim() -match '^([0-9]+)\.([0-9]+)\.([0-9]+) \(Claude Code\)') {
                    try { $claudeCodeVersion = [version]"$($Matches[1]).$($Matches[2]).$($Matches[3])" } catch { }
                    break
                }
            }
        }
        # The companion's own install or update: 60 s (the marketplace was just
        # fetched; PLANNOTATOR_CLAUDE_RUN_PLUGIN_TIMEOUT, internal too). A time-out
        # prints nothing and the install goes on.
        $runPluginSeconds = 60
        if ($env:PLANNOTATOR_CLAUDE_RUN_PLUGIN_TIMEOUT -match '^[1-9][0-9]*$') { $runPluginSeconds = [int]$env:PLANNOTATOR_CLAUDE_RUN_PLUGIN_TIMEOUT }
        if ($claudeCodeVersion -and $claudeCodeVersion -ge [version]$claudeRunPluginMinClaude) {
            $runSeen = Test-ClaudeRunPluginSeenHere
            if (Get-ClaudePluginUserRecord -Id $claudeRunPluginId) {
                if (-not $runSeen) { Set-ClaudeRunPluginSeen }
                $null = Invoke-ClaudeWithTimeLimit -ClaudePath $claude.Source -Arguments @("plugin", "update", $claudeRunPluginId, "--scope", "user") -Seconds $runPluginSeconds
            } elseif (-not $runSeen) {
                if (-not (Invoke-ClaudeWithTimeLimit -ClaudePath $claude.Source -Arguments @("plugin", "install", $claudeRunPluginId, "--scope", "user") -Seconds $runPluginSeconds)) { Set-ClaudeRunPluginSeen }
            }
        }
    } } catch { }
    $record = Get-ClaudePluginUserRecord
    $after = Get-ClaudePluginFingerprint $record
    $script:claudePluginVersion = if ($record -and $record.version) { "$($record.version)" } else { "" }
    if ($after -eq "||" -or $before -ne $after) {
        $script:claudePluginState = "updated"
        $to = if ($script:claudePluginVersion) { " to $($script:claudePluginVersion)" } else { "" }
        Write-Host "Claude Code plugin: updated$to (restart Claude Code to load it)."
    } else {
        $script:claudePluginState = "current"
        $at = if ($script:claudePluginVersion) { " ($($script:claudePluginVersion))" } else { "" }
        Write-Host "Claude Code plugin: already up to date$at."
    }
}
try { Update-ClaudePluginIfInstalled } catch { }

# Codex hooks on Windows are still experimental upstream. Do not mutate
# the Codex home automatically from the Windows installer until that
# path is verified end-to-end.
# Codex stores config and state under $env:CODEX_HOME when set, falling back
# to ~\.codex (https://developers.openai.com/codex/config-advanced). (#852)
$codexDir = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { "$env:USERPROFILE\.codex" }

# Install only what the person's own apps need (mirrors install.sh). An app's
# folder counts as the app only when it holds something an outside skills
# installer (`npx skills add -g`, or an earlier Plannotator) would not have
# made on its own: a folder that holds just skills\ (or the other names
# given) is not the app.
function Test-DirHasOtherThan([string]$Dir, [string[]]$Ignore = @()) {
    if (-not (Test-Path -LiteralPath $Dir -PathType Container)) { return $false }
    $names = @("skills", ".DS_Store") + $Ignore
    return [bool](Get-ChildItem -Force -LiteralPath $Dir -ErrorAction SilentlyContinue |
        Where-Object { $names -notcontains $_.Name } | Select-Object -First 1)
}
# Detection for the agents found by their home folder alone (Gemini, Kiro,
# Vibe): the folder exists and is not just a skills\ folder.
function Test-AppHomeFound([string]$Dir) {
    if (-not (Test-Path -LiteralPath $Dir -PathType Container)) { return $false }
    if (-not (Test-Path -LiteralPath (Join-Path $Dir "skills"))) { return $true }
    return (Test-DirHasOtherThan $Dir)
}
# A skill folder that already holds a copy of Plannotator's skills keeps being
# updated, even when its app is not found any more. Nothing is ever deleted.
function Test-HasPlannotatorSkills([string]$Dir) {
    foreach ($s in @("plannotator-review", "plannotator-annotate", "plannotator-last", "plannotator-inbox", "plannotator")) {
        if (Test-Path -LiteralPath (Join-Path $Dir "$s\SKILL.md") -PathType Leaf) { return $true }
    }
    return $false
}

$codexHomeHasUserConfig = $false
if (Test-Path $codexDir) {
    $codexHomeHasUserConfig = [bool](Get-ChildItem -Force $codexDir -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -ne "skills" -and $_.Name -ne ".DS_Store" } |
        Select-Object -First 1)
}
$codexAvailable = [bool](Get-Command codex -ErrorAction SilentlyContinue) -or $codexHomeHasUserConfig
# Kiro is auto-detected like Codex/Gemini: PATH executable or an existing ~/.kiro.
$kiroAvailable = [bool](Get-Command kiro-cli -ErrorAction SilentlyContinue) -or (Test-AppHomeFound "$env:USERPROFILE\.kiro")
# Vibe (Mistral's TUI coding agent) stores everything under $VIBE_HOME when set,
# falling back to ~/.vibe. Detected only when that home exists, matching
# install.sh: a `vibe` executable on PATH alone is not enough (Vibe creates its
# home on first run). The Windows installer writes NOTHING under the Vibe home.
# The plan-review hook is macOS/Linux-only, so only manual hook instructions are
# printed; and the Vibe-specific skills are not installed either, because they
# run `PLANNOTATOR_ORIGIN=mistral-vibe plannotator ...`, a POSIX env-prefix that
# Vibe's Windows shell tool only understands when it resolved Git Bash (it falls
# back to PowerShell otherwise). Vibe also reads ~/.agents/skills, which this
# installer fills with the shell-neutral core skills, so /plannotator-review and
# /plannotator-annotate work there (with no Vibe origin label). /plannotator-last
# is NOT supported for Vibe on Windows yet: without PLANNOTATOR_ORIGIN it takes
# the Claude Code transcript path, so it fails or reads the wrong session.
$vibeHome = if ($env:VIBE_HOME) { $env:VIBE_HOME } else { Join-Path $env:USERPROFILE ".vibe" }
$vibeAvailable = Test-AppHomeFound $vibeHome
# Qwen Code keeps its user files in $QWEN_HOME when set, else ~/.qwen. As in
# Qwen's Storage.getGlobalQwenDir, $QWEN_HOME is the Qwen folder itself, a
# leading ~ is expanded and a relative path is taken from the current folder.
# Detected as in install.sh: that folder must exist, and so must the qwen
# command or a file only Qwen Code writes there (settings.json,
# installation_id, projects\, extensions\). The `skills` CLI makes
# ~/.qwen/skills for people who never installed Qwen Code, so the folder
# alone is not enough. The extension step needs the qwen command.
$qwenDir = if ($env:QWEN_HOME) { $env:QWEN_HOME } else { Join-Path $env:USERPROFILE ".qwen" }
if ($qwenDir -eq "~") {
    $qwenDir = $env:USERPROFILE
} elseif ($qwenDir.StartsWith("~/") -or $qwenDir.StartsWith("~\")) {
    $qwenDir = Join-Path $env:USERPROFILE $qwenDir.Substring(2)
} elseif (-not [System.IO.Path]::IsPathRooted($qwenDir)) {
    $qwenDir = Join-Path (Get-Location).Path $qwenDir
}
$qwenSkillsDir = Join-Path $qwenDir "skills"
$qwenAvailable = [bool](Test-Path -LiteralPath $qwenDir -PathType Container) -and (
    [bool](Get-Command qwen -CommandType Application -ErrorAction SilentlyContinue) -or
    (Test-Path -LiteralPath (Join-Path $qwenDir "settings.json") -PathType Leaf) -or
    (Test-Path -LiteralPath (Join-Path $qwenDir "installation_id") -PathType Leaf) -or
    (Test-Path -LiteralPath (Join-Path $qwenDir "projects") -PathType Container) -or
    (Test-Path -LiteralPath (Join-Path $qwenDir "extensions") -PathType Container))

# ZCode keeps its user state in $env:ZCODE_HOME when set, else ~/.zcode. Like
# Qwen, detection requires that folder, so an unrelated `zcode` on PATH never
# gains a ~/.zcode. The folder alone is not enough (ZCode's preinstalled tools
# create it); ZCode writes cli\config.json on first launch, so it also needs
# that file or a zcode command on PATH.
$zcodeDir = if ($env:ZCODE_HOME) { $env:ZCODE_HOME } else { Join-Path $env:USERPROFILE ".zcode" }
if ($zcodeDir -eq "~") {
    $zcodeDir = $env:USERPROFILE
} elseif ($zcodeDir.StartsWith("~/") -or $zcodeDir.StartsWith("~\")) {
    $zcodeDir = Join-Path $env:USERPROFILE $zcodeDir.Substring(2)
} elseif (-not [System.IO.Path]::IsPathRooted($zcodeDir)) {
    $zcodeDir = Join-Path (Get-Location).Path $zcodeDir
}
$zcodeAvailable = [bool](Test-Path -LiteralPath $zcodeDir -PathType Container) -and (
    [bool](Get-Command zcode -CommandType Application -ErrorAction SilentlyContinue) -or
    (Test-Path -LiteralPath (Join-Path $zcodeDir "cli\config.json") -PathType Leaf))

# Gemini CLI: ~/.gemini, unless all it holds is a skills\ folder.
$geminiAvailable = Test-AppHomeFound "$env:USERPROFILE\.gemini"

# Claude Code: the claude command, or a Claude config folder holding more than
# skills\. Its skills are written only then, or when that folder already has
# Plannotator's skills (they keep updating).
$claudeConfigDir = if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR } else { "$env:USERPROFILE\.claude" }
$claudeAvailable = [bool](Get-Command claude -ErrorAction SilentlyContinue) -or (Test-DirHasOtherThan $claudeConfigDir)

# OpenCode: the opencode or opencode2 command, OpenCode's own data or cache
# folder, or a config folder holding more than the skills\ and commands\ an
# outside installer (or an earlier Plannotator) makes. OpenCode uses XDG-style
# folders under the home folder on Windows too.
$opencodeConfigDir = "$env:USERPROFILE\.config\opencode"
$opencodeCommandsDir = "$opencodeConfigDir\commands"
$opencodeDataDir = if ($env:XDG_DATA_HOME) { "$env:XDG_DATA_HOME\opencode" } else { "$env:USERPROFILE\.local\share\opencode" }
$opencodeCacheDir = if ($env:XDG_CACHE_HOME) { "$env:XDG_CACHE_HOME\opencode" } else { "$env:USERPROFILE\.cache\opencode" }
$opencodeAvailable = [bool](Get-Command opencode -ErrorAction SilentlyContinue) -or
    [bool](Get-Command opencode2 -ErrorAction SilentlyContinue) -or
    (Test-Path -LiteralPath $opencodeDataDir -PathType Container) -or
    (Test-Path -LiteralPath $opencodeCacheDir -PathType Container) -or
    (Test-DirHasOtherThan $opencodeConfigDir @("commands"))

$piAvailable = [bool](Get-Command pi -ErrorAction SilentlyContinue) -or [bool](Get-Command omp -ErrorAction SilentlyContinue)

# ~/.agents/skills is read by Codex, Qwen Code, Pi, Oh My Pi, Gemini CLI,
# OpenCode, Vibe, DSH, Copilot CLI, Amp, Cline, Cursor and AtomCode. Claude Code does not read it. Written only when one of
# them is found, or when Plannotator's skills are already there.
$claudeSkillsDir = "$claudeConfigDir\skills"
$agentsSkillsDir = "$env:USERPROFILE\.agents\skills"
$agentsSkillReaders = @()
if ($codexAvailable) { $agentsSkillReaders += "Codex" }
if ($qwenAvailable) { $agentsSkillReaders += "Qwen Code" }
if (Get-Command pi -ErrorAction SilentlyContinue) { $agentsSkillReaders += "Pi" }
if (Get-Command omp -ErrorAction SilentlyContinue) { $agentsSkillReaders += "Oh My Pi" }
if ($geminiAvailable) { $agentsSkillReaders += "Gemini CLI" }
if ($opencodeAvailable) { $agentsSkillReaders += "OpenCode" }
if ($vibeAvailable) { $agentsSkillReaders += "Vibe" }
# Agents the installer sets up nothing else for: found by their command alone.
foreach ($reader in @(@("dsh", "DSH"), @("copilot", "Copilot CLI"), @("amp", "Amp"), @("cline", "Cline"), @("cursor-agent", "Cursor"), @("atomcode", "AtomCode"))) {
    if (Get-Command $reader[0] -ErrorAction SilentlyContinue) { $agentsSkillReaders += $reader[1] }
}
$installClaudeSkills = $claudeAvailable -or (Test-HasPlannotatorSkills $claudeSkillsDir)
$installAgentsSkills = ($agentsSkillReaders.Count -gt 0) -or (Test-HasPlannotatorSkills $agentsSkillsDir)
$installOpencodeCommands = (-not $skipOpencodeResolved) -and ($opencodeAvailable -or
    [bool](Get-ChildItem -LiteralPath $opencodeCommandsDir -Filter "plannotator-*.md" -ErrorAction SilentlyContinue | Select-Object -First 1))

if ($codexAvailable -and $skipCodexResolved) {
    # HONEST three-state reporting (#1178): detected-but-skipped is its own
    # state, never conflated with "not detected". The Windows installer
    # never writes the Codex home (hooks are experimental upstream); the
    # skip suppresses the manual setup instructions and this run neither
    # creates, updates, nor removes anything under the Codex home. The
    # existing-integration note only fires when hooks.json actually
    # references plannotator (M4) - mere existence of the file proves
    # nothing, since it may hold only the user's own hooks.
    Write-Host ""
    Write-Host "Codex: detected, skipped ($skipCodexSource)."
    Write-Host "The Windows installer only prints manual Codex setup instructions; they"
    Write-Host "were suppressed."
    $codexHooksProbe = Join-Path $codexDir "hooks.json"
    if (Test-Path $codexHooksProbe) {
        $codexHooksContent = Get-Content -Path $codexHooksProbe -Raw -ErrorAction SilentlyContinue
        if ($codexHooksContent -match "plannotator") {
            Write-Host "Your existing Codex Stop hook at $codexDir\hooks.json is unaffected."
        }
    }
    Write-Host "Note: the shared agent skills in ~/.agents/skills serve multiple agents"
    Write-Host "(Codex among them) and are still installed."
} elseif ($codexAvailable) {
    $codexExePath = "$installDir\plannotator.exe"
    Write-Host ""
    Write-Host "Codex detected."
    Write-Host "Codex plan review hooks are experimental on Windows. To try them manually:"
    Write-Host ""
    Write-Host "  1. Add this to $codexDir\config.toml:"
    Write-Host ""
    Write-Host "     [features]"
    Write-Host "     hooks = true"
    Write-Host ""
    Write-Host "  2. Add a Stop hook in $codexDir\hooks.json that runs:"
    Write-Host ""
    Write-Host "     $codexExePath"
}

# Vibe plan-review hooks run on macOS/Linux only (Vibe spawns hooks via /bin/sh;
# Windows uses cmd.exe and a .sh launcher is not executable). The Windows
# installer never writes $VIBE_HOME\hooks.toml automatically - it prints manual
# hook setup instructions, mirroring the Codex-on-Windows pattern. A Vibe
# opt-out (#1178) suppresses the manual instructions and this run neither
# creates, updates, nor removes anything under the Vibe home (the Windows
# installer writes nothing there in any case; see the detection note above).
if ($vibeAvailable -and $skipVibeResolved) {
    Write-Host ""
    Write-Host "Vibe: detected, skipped ($skipVibeSource)."
    Write-Host "The Windows installer only prints manual Vibe setup instructions; they"
    Write-Host "were suppressed."
    $vibeHooksProbe = Join-Path $vibeHome "hooks.toml"
    if (Test-Path $vibeHooksProbe) {
        $vibeHooksContent = Get-Content -Path $vibeHooksProbe -Raw -ErrorAction SilentlyContinue
        if ($vibeHooksContent -match "plannotator") {
            Write-Host "Your existing Vibe plan-review hook at $vibeHome\hooks.toml is unaffected."
        }
    }
} elseif ($vibeAvailable) {
    $vibeExePath = "$installDir\plannotator.exe"
    Write-Host ""
    Write-Host "Vibe detected."
    Write-Host "Vibe plan-review hooks run on macOS/Linux only (older Vibe builds"
    Write-Host "spawn hooks via /bin/sh, which a .sh launcher is not executable"
    Write-Host "through on Windows). To set up plan review manually on a"
    Write-Host "macOS/Linux box with Vibe 2.25 or newer, add to ~/.vibe/hooks.toml:"
    Write-Host ""
    Write-Host "  [[hooks]]"
    Write-Host "  name = ""plannotator-exit-plan-mode"""
    Write-Host "  type = ""pre_tool"""
    Write-Host "  match = ""exit_plan_mode"""
    Write-Host "  command = ""/full/path/to/plannotator"""
    Write-Host "  timeout = 345600"
    Write-Host ""
    Write-Host "The command must be argv-only (no env-prefix): plannotator detects"
    Write-Host "the Vibe origin from the hook payload. Hooks are stable in Vibe"
    Write-Host "2.25+, so no config.toml flag is needed."
    Write-Host ""
    Write-Host "The Vibe-specific skills are not installed on Windows. Vibe picks up the"
    Write-Host "shared review, annotate and /diagram skills from ~/.agents/skills instead;"
    Write-Host "/plannotator-last is not supported for Vibe on Windows yet."
}

# Clear OpenCode plugin cache. Both OpenCode generations root their cache at
# $env:XDG_CACHE_HOME\opencode, else $env:USERPROFILE\.cache\opencode (on
# Windows too: OpenCode uses XDG paths off os.homedir(), not %LOCALAPPDATA%).
#   OpenCode 1: node_modules\@plannotator and packages\@plannotator
#   OpenCode 2: npm\<name>@<spec>\<generation>\ (packages/util/src/npm.ts), so
#               our plugin is npm\@plannotator\opencode@<spec>.
# Only our own package's entries are removed, and only when OpenCode was found.
# An OpenCode opt-out (#1178) leaves OpenCode's own cache directory alone. The
# Bun package cache and Pi's jiti cache are cleared only when OpenCode or Pi
# (or Oh My Pi) was found: they are shared caches other tools use too.
if ((-not $skipOpencodeResolved) -and $opencodeAvailable) {
    Remove-Item -Recurse -Force -LiteralPath "$opencodeCacheDir\node_modules\@plannotator" -ErrorAction SilentlyContinue
    Remove-Item -Recurse -Force -LiteralPath "$opencodeCacheDir\packages\@plannotator" -ErrorAction SilentlyContinue
    $opencodeNpmScope = "$opencodeCacheDir\npm\@plannotator"
    Get-ChildItem -LiteralPath $opencodeNpmScope -Force -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -like 'opencode@*' } |
        ForEach-Object { Remove-Item -Recurse -Force -LiteralPath $_.FullName -ErrorAction SilentlyContinue }
    # The scope directory goes only when nothing else is left in it.
    if ((Test-Path -LiteralPath $opencodeNpmScope) -and -not (Get-ChildItem -LiteralPath $opencodeNpmScope -Force -ErrorAction SilentlyContinue)) {
        Remove-Item -Force -LiteralPath $opencodeNpmScope -ErrorAction SilentlyContinue
    }
}
if ($opencodeAvailable -or $piAvailable) {
    Remove-Item -Recurse -Force "$env:USERPROFILE\.bun\install\cache\@plannotator" -ErrorAction SilentlyContinue
    # Clear Pi jiti cache to force fresh download on next run
    Remove-Item -Recurse -Force "$env:TEMP\jiti" -ErrorAction SilentlyContinue
}

# Pi extension (#902). `pi install npm:@plannotator/pi-extension` runs a bare
# `npm install @plannotator/pi-extension` in <agent dir>\npm. npm may settle on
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
# when Pi's settings list the extension. Same logic in install.sh and
# install.cmd's :UpdatePiExtension.
$piExtensionSource = "npm:@plannotator/pi-extension"

# Pi's agent dir: $env:PI_CODING_AGENT_DIR (~ expanded, as Pi does), else ~\.pi\agent.
function Get-PiAgentDir {
    $dir = $env:PI_CODING_AGENT_DIR
    if (-not $dir) { return (Join-Path (Join-Path $env:USERPROFILE ".pi") "agent") }
    if ($dir -eq "~") { return $env:USERPROFILE }
    if ($dir.StartsWith("~/") -or $dir.StartsWith("~\")) { return (Join-Path $env:USERPROFILE $dir.Substring(2)) }
    return $dir
}

# How Pi's user settings list the extension: "none", "unpinned", or
# "pinned:<version>" for an exact version (what `pi update` skips).
function Get-PiExtensionState {
    $settings = Join-Path (Get-PiAgentDir) "settings.json"
    if (-not (Test-Path -LiteralPath $settings -PathType Leaf)) { return "none" }
    $text = ""
    try { $text = [string](Get-Content -LiteralPath $settings -Raw -ErrorAction Stop) } catch { return "none" }
    if ($text -notmatch '"npm:@plannotator/pi-extension(@[^"]*)?"') { return "none" }
    if ($text -match '"npm:@plannotator/pi-extension@v?([0-9]+\.[0-9]+\.[0-9][0-9A-Za-z.+-]*)"') { return "pinned:" + $Matches[1] }
    return "unpinned"
}

# The installed extension's version, read where Pi loads it from: the managed
# <agent dir>\npm\node_modules copy when it exists, else the global npm root
# (where older Pi installed user packages). Empty when it can't be read.
function Get-PiExtensionVersion {
    $local:ErrorActionPreference = 'Continue'
    $pkg = Join-Path (Join-Path (Join-Path (Join-Path (Get-PiAgentDir) "npm") "node_modules") "@plannotator") "pi-extension"
    if (-not (Test-Path -LiteralPath $pkg -PathType Container)) {
        $pkg = $null
        if (Get-Command npm -ErrorAction SilentlyContinue) {
            $root = $null
            try { $root = & npm root -g 2>$null | Select-Object -First 1 } catch { }
            if ($root) { $pkg = Join-Path (Join-Path ([string]$root).Trim() "@plannotator") "pi-extension" }
        }
    }
    if (-not $pkg) { return "" }
    $json = Join-Path $pkg "package.json"
    if (-not (Test-Path -LiteralPath $json -PathType Leaf)) { return "" }
    try { return [string](Get-Content -LiteralPath $json -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop).version } catch { return "" }
}

# Whether version $a is at least $b (major.minor.patch; any suffix ignored).
function Test-PiVersionAtLeast($a, $b) {
    $x = @(([string]$a -replace '^v', '' -replace '[-+].*$', '').Split('.'))
    $y = @(([string]$b -replace '^v', '' -replace '[-+].*$', '').Split('.'))
    for ($i = 0; $i -lt 3; $i++) {
        $p = 0; $q = 0
        if ($i -lt $x.Count) { [void][int]::TryParse($x[$i], [ref]$p) }
        if ($i -lt $y.Count) { [void][int]::TryParse($y[$i], [ref]$q) }
        if ($p -gt $q) { return $true }
        if ($p -lt $q) { return $false }
    }
    return $true
}

function Update-PiExtensionIfPresent {
    if (-not (Get-Command pi -ErrorAction SilentlyContinue)) {
        return
    }
    $local:ErrorActionPreference = 'Continue'

    $target = ([string]$latestTag) -replace '^v', ''
    $state = Get-PiExtensionState
    $fresh = $false
    if ($state.StartsWith("pinned:")) {
        Write-Host ("Pi extension: pinned to " + $state.Substring(7) + " in Pi's settings, left as is. To move it: pi install " + $piExtensionSource + "@" + $target)
        return
    }
    if ($state -eq "none") {
        $fresh = $true
        Write-Host "Installing Pi extension..."
        pi install $piExtensionSource
        if ($LASTEXITCODE -ne 0) {
            Write-Host "Skipping Pi extension install (pi install failed)"
            return
        }
        $before = Get-PiExtensionVersion
        if (-not $before -or -not (Test-PiVersionAtLeast $before $target)) {
            # npm settled on an older version (or it can't be read): Pi's own
            # update asks for the newest one by name.
            pi update $piExtensionSource
        }
    } else {
        Write-Host "Updating Pi extension..."
        $before = Get-PiExtensionVersion
        pi update $piExtensionSource
        if ($LASTEXITCODE -ne 0) {
            # The update failed, or this Pi's update takes no source: the
            # install command, as before. Neither removes anything first.
            pi install $piExtensionSource
        }
    }

    $after = Get-PiExtensionVersion
    if (-not $after) {
        Write-Host ("Pi extension: could not read its installed version. To update it: pi update " + $piExtensionSource)
    } elseif (-not (Test-PiVersionAtLeast $after $target)) {
        # The one cause visible from here: the registry npm uses does not have
        # this release yet (a mirror catching up, or npm not published).
        $view = ""
        if (Get-Command npm -ErrorAction SilentlyContinue) {
            try { $view = (& npm view "@plannotator/pi-extension@$target" version --fetch-timeout=10000 --fetch-retries=0 2>&1 | Out-String) } catch { $view = "" }
        }
        if ($view -match 'E404') {
            Write-Host ("Pi extension: still " + $after + " (" + $target + " is not on your npm registry yet). Run this later: pi update " + $piExtensionSource)
        } else {
            Write-Host ("Pi extension: still " + $after + " (this release is " + $target + "). To update it: pi update " + $piExtensionSource)
        }
    } elseif ($fresh) {
        Write-Host "Pi extension installed ($after)."
    } elseif ($before -eq $after) {
        Write-Host "Pi extension already up to date ($after)."
    } else {
        Write-Host "Pi extension updated to $after."
    }
}

# Oh My Pi (OMP) loads the Pi extension as an OMP plugin (#1814). With omp on
# PATH this installs it, or updates the install it has, with OMP's own plugin
# commands: `omp plugin install <npm name>` and `omp plugin upgrade <name>`
# (can1357/oh-my-pi packages/coding-agent/src/cli/plugin-cli.ts, 7f38fc6;
# neither prompts). Installed means the package is in OMP's plugin manifest,
# <plugins>\package.json (<plugins>: ~\.omp\plugins; OMP reads XDG folders on
# Linux and macOS only, packages/utils/src/dirs.ts); one whose package can't be
# read is installed again, and an exact version in the manifest (the person's
# pin) is left as is. So is a local build: <plugins>\node_modules\@plannotator\
# pi-extension is a junction or symlink, all `omp plugin link <path>` and
# `omp plugin install <path>` write besides a lock entry, with nothing in the
# manifest (plugins/manager.ts `link`, directory-link.ts), or a git spec.
# Time-bounded (the process tree), stdin closed, run in the home folder; a
# failure never fails the install and prints the command. A pinned run installs
# nothing in OMP (OMP would record that exact version as a pin): it prints the
# command, and leaves an existing install as it is.
# Same logic in install.sh and install.cmd's :UpdateOmpExtension.
$ompExtensionPackage = "@plannotator/pi-extension"
# none | installed | updated | current | behind | pinned | skipped | failed
$script:ompExtensionState = "none"
# The command the closing section prints when the step could not finish.
$script:ompExtensionManual = "omp plugin install $ompExtensionPackage"

# OMP's plugin manifest that lists the extension, with its spec ("^0.29.1",
# "0.28.60"), or a linked local build with the link's target as its spec, or
# $null when neither.
function Get-OmpExtensionEntry {
    $dirs = @(Join-Path (Join-Path $env:USERPROFILE ".omp") "plugins")
    foreach ($dir in $dirs) {
        $link = Join-Path (Join-Path (Join-Path $dir "node_modules") "@plannotator") "pi-extension"
        $item = Get-Item -LiteralPath $link -Force -ErrorAction SilentlyContinue
        if ($item -and ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint)) {
            $target = [string](@($item.Target) | Select-Object -First 1)
            if (-not $target) { $target = $link }
            return @{ Dir = $dir; Spec = $target }
        }
        $text = ""
        try { $text = [string](Get-Content -LiteralPath (Join-Path $dir "package.json") -Raw -ErrorAction Stop) } catch { continue }
        if ($text -notmatch '"@plannotator/pi-extension"\s*:\s*"([^"]*)"') {
            if ($text -match '"@plannotator/pi-extension"\s*:') { return @{ Dir = $dir; Spec = "listed" } }
            continue
        }
        return @{ Dir = $dir; Spec = $Matches[1] }
    }
    return $null
}

# The extension's version as OMP installed it: "" when OMP's manifest does not
# list it, "unknown" when it does but the package can't be read.
function Get-OmpExtensionVersion {
    $entry = Get-OmpExtensionEntry
    if (-not $entry) { return "" }
    $version = ""
    $pkg = Join-Path (Join-Path (Join-Path (Join-Path $entry.Dir "node_modules") "@plannotator") "pi-extension") "package.json"
    try { $version = [string](Get-Content -LiteralPath $pkg -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop).version } catch { }
    if (-not $version) { $version = "unknown" }
    return $version
}

# Whether version $a is at least $b (major.minor.patch; any suffix ignored).
function Test-OmpVersionAtLeast($a, $b) {
    $x = @(([string]$a -replace '^v', '' -replace '[-+].*$', '').Split('.'))
    $y = @(([string]$b -replace '^v', '' -replace '[-+].*$', '').Split('.'))
    for ($i = 0; $i -lt 3; $i++) {
        $p = 0; $q = 0
        if ($i -lt $x.Count) { [void][int]::TryParse($x[$i], [ref]$p) }
        if ($i -lt $y.Count) { [void][int]::TryParse($y[$i], [ref]$q) }
        if ($p -gt $q) { return $true }
        if ($p -lt $q) { return $false }
    }
    return $true
}

# Run omp with arguments and a time limit, from the home folder, stdin closed.
# Returns "" on success, else why it failed.
function Invoke-OmpWithTimeLimit {
    param([string]$OmpPath, [string[]]$Arguments, [int]$Seconds)
    $info = New-Object System.Diagnostics.ProcessStartInfo
    if ($OmpPath -match '[.](cmd|bat)$') {
        $info.FileName = $env:ComSpec
        $info.Arguments = '/d /s /c ""' + $OmpPath + '" ' + ($Arguments -join " ") + '"'
    } else {
        $info.FileName = $OmpPath
        $info.Arguments = ($Arguments -join " ")
    }
    $info.WorkingDirectory = $env:USERPROFILE
    $info.UseShellExecute = $false
    $info.RedirectStandardInput = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $info.CreateNoWindow = $true
    try {
        $p = [System.Diagnostics.Process]::Start($info)
    } catch {
        return "could not run omp: $($_.Exception.Message)"
    }
    try { $p.StandardInput.Close() } catch { }
    $outTask = $p.StandardOutput.ReadToEndAsync()
    $errTask = $p.StandardError.ReadToEndAsync()
    if (-not $p.WaitForExit($Seconds * 1000)) {
        try { $p.Kill($true) } catch { try { $null = & taskkill /T /F /PID $p.Id 2>$null } catch { }; try { $p.Kill() } catch { } }
        return "it did not finish within ${Seconds}s"
    }
    $p.WaitForExit()
    if ($p.ExitCode -eq 0) { return "" }
    $last = $null
    foreach ($task in @($errTask, $outTask)) {
        $text = ""
        try { if ($task.Wait(5000)) { $text = [string]$task.Result } } catch { }
        $last = @($text -split "[\r\n]+") | ForEach-Object { ($_ -replace '\x1B\[[0-9;]*[A-Za-z]', '' -replace '[^\x20-\x7E]', '').Trim() } | Where-Object { $_ } | Select-Object -Last 1
        if ($last) { break }
    }
    if ($last -and $last.Length -gt 200) { $last = $last.Substring(0, 200) }
    if ($last) { return "omp exited $($p.ExitCode): $last" }
    return "omp exited $($p.ExitCode)"
}

function Update-OmpExtensionIfPresent {
    $omp = Get-Command omp -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $omp) { return }
    $local:ErrorActionPreference = 'Continue'
    $secs = 180
    $n = 0
    if ([int]::TryParse([string]$env:PLANNOTATOR_OMP_PLUGIN_TIMEOUT, [ref]$n) -and $n -gt 0) { $secs = $n }
    $target = $latestTag.TrimStart('v')
    $entry = Get-OmpExtensionEntry
    # A local build (a linked folder's path, a git URL): an npm range or tag never holds ":", "/" or "\"
    # and never starts with ".". The person's own, never installed or upgraded over.
    if ($entry -and ([string]$entry.Spec -ne "listed") -and (([string]$entry.Spec -match '[:/\\]') -or ([string]$entry.Spec).StartsWith('.'))) {
        $script:ompExtensionState = "pinned"
        Write-Host "Oh My Pi: Plannotator extension is a local build in OMP ($($entry.Spec)), left as is."
        return
    }
    if ($entry -and ([string]$entry.Spec -match '^v?[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.-]+)?$')) {
        $script:ompExtensionState = "pinned"
        Write-Host "Oh My Pi: Plannotator extension pinned to $(([string]$entry.Spec).TrimStart('v')) in OMP, left as is. To move it: omp plugin install $ompExtensionPackage"
        return
    }
    $pinned = ($Version -ne "latest") -and ($env:PLANNOTATOR_UPDATE_VERSION -ne $latestTag)
    $before = Get-OmpExtensionVersion
    $update = $before -and ($before -ne "unknown")
    if ($update -and $pinned) {
        $script:ompExtensionState = "pinned"
        Write-Host "Oh My Pi: the Plannotator extension was not updated: pinned to $latestTag; updating would install the newest extension."
        return
    }
    # A pinned run never installs a fresh one: OMP would record that exact version, a pin every later update leaves.
    if ($pinned) {
        $script:ompExtensionState = "skipped"
        $script:ompExtensionManual = "omp plugin install $ompExtensionPackage@$target"
        Write-Host "Oh My Pi: the Plannotator extension was not installed: pinned to $latestTag. To install that version: $($script:ompExtensionManual)"
        return
    }
    if ($update) {
        $script:ompExtensionManual = "omp plugin upgrade $ompExtensionPackage"
        $doing = "update"
        Write-Host "Updating the Plannotator extension in Oh My Pi..."
        $why = Invoke-OmpWithTimeLimit -OmpPath $omp.Source -Arguments @("plugin", "upgrade", $ompExtensionPackage) -Seconds $secs
    } else {
        $script:ompExtensionManual = "omp plugin install $ompExtensionPackage"
        $doing = "install"
        $spec = $ompExtensionPackage
        Write-Host "Installing the Plannotator extension in Oh My Pi..."
        $why = Invoke-OmpWithTimeLimit -OmpPath $omp.Source -Arguments @("plugin", "install", $spec) -Seconds $secs
    }
    $after = Get-OmpExtensionVersion
    if (-not $why -and -not $after) { $why = "OMP's plugin folder does not list it" }
    if (-not $why -and $after -eq "unknown") { $why = "its package in OMP's plugin folder can't be read" }
    if ($why) {
        $script:ompExtensionState = "failed"
        Write-Host "Oh My Pi: could not $doing the Plannotator extension ($why). Run this, then restart OMP:"
        Write-Host "  $($script:ompExtensionManual)"
        return
    }
    if (-not (Test-OmpVersionAtLeast $after $target)) {
        $script:ompExtensionState = "behind"
        $script:ompExtensionManual = "omp plugin upgrade $ompExtensionPackage"
        Write-Host "Oh My Pi: Plannotator extension still $after (this release is $target). To update it later: $($script:ompExtensionManual)"
    } elseif (-not $update) {
        $script:ompExtensionState = "installed"
        Write-Host "Oh My Pi: Plannotator extension installed ($after). Restart OMP to load it."
    } elseif ($before -eq $after) {
        $script:ompExtensionState = "current"
        Write-Host "Oh My Pi: Plannotator extension already up to date ($after)."
    } else {
        $script:ompExtensionState = "updated"
        Write-Host "Oh My Pi: Plannotator extension updated ($after). Restart OMP to load it."
    }
}

# Aggressive cleanup of stale install locations from prior versions.
# Echo each removal and ignore anything that is already gone.

# NOTE: legacy Claude command cleanup happens AFTER the skill install below -
# a command file is only removed once its replacement skill is on disk, so a
# failed or skipped skill install never leaves users with neither.
$claudeCommandsDir = if ($env:CLAUDE_CONFIG_DIR) { "$env:CLAUDE_CONFIG_DIR\commands" } else { "$env:USERPROFILE\.claude\commands" }

# NOTE: Codex stale-skill cleanup happens AFTER the skill install below - the
# core skills are only removed from the Codex home once their replacement
# exists in ~/.agents/skills, so an old pinned tag never strips Codex users
# of working skills without a successor.
$staleCodexSkillsDir = Join-Path $codexDir "skills"

# Old installers (pre core/extra split) ran a wholesale skills copy against a
# new-layout tag and could leave junk `core`/`extra` directory copies in the
# Claude skills scope. Never valid skill names - always safe to remove.
$claudeSkillsScope = if ($env:CLAUDE_CONFIG_DIR) { "$env:CLAUDE_CONFIG_DIR\skills" } else { "$env:USERPROFILE\.claude\skills" }
foreach ($junk in @("core", "extra")) {
    $junkPath = Join-Path $claudeSkillsScope $junk
    if (Test-Path $junkPath) {
        Write-Host "Removing stale layout directory $junkPath (left by an older installer)"
        Remove-Item -Recurse -Force $junkPath -ErrorAction SilentlyContinue
    }
}

# Extras (compound / setup-goal / visual-explainer) are no longer managed in
# the Claude or shared-agent skill scopes. Remove previously default-installed
# copies ONCE per machine - recorded in the migrations ledger under the
# Plannotator data dir - because copies the user reinstalls via `npx skills
# add` are byte-identical to ours and can only be told apart by remembering
# that this cleanup already ran.
$claudeSkillsDir = if ($env:CLAUDE_CONFIG_DIR) { "$env:CLAUDE_CONFIG_DIR\skills" } else { "$env:USERPROFILE\.claude\skills" }
$agentsSkillsDir = "$env:USERPROFILE\.agents\skills"
$migrationsDir = Join-Path $configDir "migrations"
$extrasMigration = Join-Path $migrationsDir "2026-06-extras-default-install-removed"
if (-not (Test-Path $extrasMigration)) {
    foreach ($skill in @("plannotator-compound", "plannotator-setup-goal", "plannotator-visual-explainer")) {
        foreach ($scopeDir in @($claudeSkillsDir, $agentsSkillsDir)) {
            $extraSkillPath = Join-Path $scopeDir $skill
            if (Test-Path $extraSkillPath) {
                Write-Host "Removing unmanaged extra skill $extraSkillPath (reinstall via npx skills add)"
                Remove-Item -Recurse -Force $extraSkillPath -ErrorAction SilentlyContinue
            }
        }
    }
    New-Item -ItemType Directory -Force -Path $migrationsDir | Out-Null
    New-Item -ItemType File -Force -Path $extrasMigration | Out-Null
}

# --- Guided install (interactive consoles only) ---
# Mirrors install.sh: two questions (extras? model-invocable skills?), answers
# persisted to install-prefs in the Plannotator data dir and reused silently on
# re-runs. -Reconfigure re-opens the wizard; -NonInteractive forces silence;
# redirected/CI runs never prompt. Flags win over everything.
$prefsFile = Join-Path $configDir "install-prefs"
$coreSkillNames = @("plannotator-review", "plannotator-annotate", "plannotator-last")
$extraSkillNames = @("plannotator-compound", "plannotator-setup-goal", "plannotator-visual-explainer")

$savedExtras = ""
$savedInvocable = ""
if (Test-Path $prefsFile) {
    foreach ($line in Get-Content $prefsFile) {
        if ($line -match '^extras=(.*)$') { $savedExtras = $Matches[1] }
        if ($line -match '^model_invocable=(.*)$') { $savedInvocable = $Matches[1] }
    }
}

# Extras already on disk (pre-existing or previously npx-installed)? Then the
# extras question is moot - they still count toward the checkbox list, and we
# never launch the npx flow over them.
$extrasPresent = $false
foreach ($skill in $extraSkillNames) {
    if ((Test-Path (Join-Path $claudeSkillsDir $skill)) -or (Test-Path (Join-Path $agentsSkillsDir $skill))) {
        $extrasPresent = $true
        break
    }
}

# A wizard needs a real console. `irm | iex` keeps the console attached;
# CI and redirected runs do not.
$canPrompt = $false
if (-not $NonInteractive) {
    try {
        $canPrompt = (-not [Console]::IsInputRedirected) -and (-not [Console]::IsOutputRedirected)
    } catch {
        $canPrompt = $false
    }
}

$runWizard = $canPrompt -and ($Reconfigure -or -not (Test-Path $prefsFile))

# Bound interactive prompts so an unattended-but-attached console (e.g. a
# PsExec / provisioner first-run) can't hang the install. Override with
# PLANNOTATOR_PROMPT_TIMEOUT (0 = wait forever); non-numeric/negative -> 30.
$script:promptTimeout = 30
if ($env:PLANNOTATOR_PROMPT_TIMEOUT) {
    $parsed = 0
    if ([int]::TryParse($env:PLANNOTATOR_PROMPT_TIMEOUT, [ref]$parsed) -and $parsed -ge 0) {
        $script:promptTimeout = $parsed
    }
}

# Read a line with a timeout (seconds); $null if no input arrives in time.
# 0 waits indefinitely. Echoes typed chars since ReadKey($true) intercepts them.
function Read-LineWithTimeout {
    param([int]$TimeoutSeconds)
    if ($TimeoutSeconds -le 0) { return [Console]::ReadLine() }
    $line = ""
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    while ($sw.Elapsed.TotalSeconds -lt $TimeoutSeconds) {
        if ([Console]::KeyAvailable) {
            $key = [Console]::ReadKey($true)
            if ($key.Key -eq "Enter") { Write-Host ""; return $line }
            elseif ($key.Key -eq "Backspace") {
                if ($line.Length -gt 0) { $line = $line.Substring(0, $line.Length - 1); Write-Host "`b `b" -NoNewline }
            }
            else { $line += $key.KeyChar; Write-Host $key.KeyChar -NoNewline }
        }
        else { Start-Sleep -Milliseconds 50 }
    }
    return $null
}

function Read-YesNo {
    param([string]$Prompt, [string]$Default)
    $suffix = if ($Default -eq "yes") { "[Y/n]" } else { "[y/N]" }
    Write-Host "$Prompt $suffix " -NoNewline
    # On timeout nobody is there -> return the SAFE "no", never $Default, so a
    # yes-default prompt can't auto-run unattended.
    $answer = Read-LineWithTimeout $script:promptTimeout
    if ($null -eq $answer) {
        Write-Host ""
        return "no"
    }
    switch -regex ($answer) {
        '^(y|yes)$' { return "yes" }
        '^(n|no)$'  { return "no" }
        default     { return $Default }
    }
}

# Space-toggle checkbox. Up/down (or j/k) moves, space toggles, enter
# confirms. Returns the chosen names as a comma list, or "none".
function Select-SkillsCheckbox {
    param([string[]]$Names, [string]$Preselected)
    $pre = ",$Preselected,"
    $sel = @()
    foreach ($n in $Names) { $sel += ($pre -like "*,$n,*") }
    $idx = 0
    Write-Host "Space toggles, enter confirms, up/down or j/k moves:"
    $top = [Console]::CursorTop
    while ($true) {
        [Console]::SetCursorPosition(0, $top)
        for ($i = 0; $i -lt $Names.Count; $i++) {
            $mark = if ($sel[$i]) { "x" } else { " " }
            $cursor = if ($i -eq $idx) { "> " } else { "  " }
            Write-Host ("{0}[{1}] {2}    " -f $cursor, $mark, $Names[$i])
        }
        $key = [Console]::ReadKey($true)
        switch ($key.Key) {
            "Spacebar"  { $sel[$idx] = -not $sel[$idx] }
            "UpArrow"   { if ($idx -gt 0) { $idx-- } }
            "DownArrow" { if ($idx -lt $Names.Count - 1) { $idx++ } }
            "K"         { if ($idx -gt 0) { $idx-- } }
            "J"         { if ($idx -lt $Names.Count - 1) { $idx++ } }
            "Enter"     {
                $chosen = @()
                for ($i = 0; $i -lt $Names.Count; $i++) {
                    if ($sel[$i]) { $chosen += $Names[$i] }
                }
                if ($chosen.Count -eq 0) { return "none" }
                return ($chosen -join ",")
            }
        }
    }
}

$extrasChoice = ""
$invocableChoice = ""

if ($runWizard) {
    Write-Host ""
    Write-Host "=========================================="
    Write-Host "  PLANNOTATOR GUIDED INSTALL"
    Write-Host "=========================================="
    Write-Host ""
    if ($extrasPresent) {
        Write-Host "Extra skills already installed - keeping them."
        $extrasChoice = "yes"
    } elseif ($Extras -or $NoExtras) {
        # Flag already answered this question - don't ask and then ignore.
        $extrasChoice = if ($Extras) { "yes" } else { "no" }
    } else {
        $defaultExtras = if ($savedExtras) { $savedExtras } else { "no" }
        $extrasChoice = Read-YesNo "Install the extra skills (compound planning, setup-goal, visual explainer)?" $defaultExtras
    }
    $invocableList = $coreSkillNames
    if ($extrasChoice -eq "yes") { $invocableList = $coreSkillNames + $extraSkillNames }
    if ($ModelInvocable) {
        # Flag already answered this question - don't ask and then ignore.
        $invocableChoice = $ModelInvocable
    } else {
        $wantInvocable = Read-YesNo "Make any skills callable by the model (instead of user-invoked only)?" "no"
        if ($wantInvocable -eq "yes") {
            $invocableChoice = Select-SkillsCheckbox -Names $invocableList -Preselected $savedInvocable
        } else {
            $invocableChoice = "none"
        }
    }
}

# Flags override the wizard and saved answers; otherwise saved, then defaults.
if ($Extras) { $extrasChoice = "yes" }
if ($NoExtras) { $extrasChoice = "no" }
if ($ModelInvocable) { $invocableChoice = $ModelInvocable }
if (-not $extrasChoice) { $extrasChoice = if ($savedExtras) { $savedExtras } else { "no" } }
if (-not $invocableChoice) { $invocableChoice = if ($savedInvocable) { $savedInvocable } else { "none" } }

# Persist only when the wizard ran or a flag set something - silent re-runs
# must not clobber saved answers with defaults.
if ($runWizard -or $Extras -or $NoExtras -or $ModelInvocable) {
    New-Item -ItemType Directory -Force -Path $configDir | Out-Null
    @("extras=$extrasChoice", "model_invocable=$invocableChoice") | Set-Content $prefsFile
}

# Extras install is delegated to the skills CLI (its UI picks the agents).
# Interactive only - silent runs and CI get the printed command instead.
# Never runs when the extras already exist. The extras ARE skills, so
# -SkipSkills suppresses them too - a saved extras=yes preference must not
# smuggle a skill install past the opt-out.
if ((-not $skipSkillsResolved) -and ($extrasChoice -eq "yes") -and (-not $extrasPresent)) {
    if ($canPrompt -and (Get-Command npx -ErrorAction SilentlyContinue)) {
        Write-Host "Launching the skills CLI for the extras (pick your agents in its UI)..."
        npx skills add backnotprop/plannotator/apps/skills/extra --global
        if ($LASTEXITCODE -ne 0) {
            Write-Host "skills CLI did not complete - install later with: npx skills add backnotprop/plannotator/apps/skills/extra --global"
        }
    } else {
        Write-Host "Install the extras with: npx skills add backnotprop/plannotator/apps/skills/extra --global"
    }
}

# Install skills and command stubs (requires git).
#
# Core skills, Kiro skills/extras, OpenCode command stubs, and Gemini TOML
# commands are all copied verbatim from a sparse checkout of the release tag.
# copy-if-present means older pinned tags that lack a given path simply skip it
# rather than failing. Hard requirement: without git we cannot install the
# /plannotator-* skills, so fail loudly instead of leaving a partial install.
# Hook/config writing above has already run; the Pi update and Gemini config
# below are skipped on failure and complete when the user re-runs.
#
# Skills/commands opt-out (-SkipSkills / PLANNOTATOR_SKIP_SKILLS_INSTALL /
# skipInstall.skills). HONEST reporting like the per-agent family: the skipped
# state is announced, and skip means do-not-write - nothing already on disk in
# any skill or command scope is fetched, replaced, or removed on this run.
# Nothing is fetched, so git also stops being a requirement here.
#
# The checkout feeds only the apps found above (or folders that already hold
# Plannotator's files). With none of them, nothing is fetched and git is not
# needed: the person gets the binary and Plannotator's own files only.
$skillsFetchNeeded = $installClaudeSkills -or $installAgentsSkills -or $installOpencodeCommands -or
    ($geminiAvailable -and -not $skipGeminiResolved) -or
    ($kiroAvailable -and -not $skipKiroResolved) -or
    ($qwenAvailable -and -not $skipQwenResolved) -or
    ($zcodeAvailable -and -not $skipZcodeResolved)
# One short line for each skill folder this run leaves out.
if ((-not $skipSkillsResolved) -and -not ($installClaudeSkills -and $installAgentsSkills -and $installOpencodeCommands)) {
    Write-Host ""
    if (-not $installClaudeSkills) { Write-Host "Claude Code: not found, so no skills were written." }
    if (-not $installAgentsSkills) { Write-Host "Shared agent skills: no app that reads ~/.agents/skills was found, so none were written." }
    if ((-not $skipOpencodeResolved) -and -not $installOpencodeCommands) { Write-Host "OpenCode: not found, so no commands were written." }
}
if ($skipSkillsResolved) {
    Write-Host ""
    Write-Host "Skills: skipped ($skipSkillsSource)."
    Write-Host "No skills or slash commands were fetched, and none already installed"
    Write-Host "were changed or removed. The /plannotator-* commands are NOT installed"
    Write-Host "by this run - re-run without the opt-out to install them."
} elseif ($skillsFetchNeeded -and -not (Get-Command git -ErrorAction SilentlyContinue)) {
    Write-Host "Error: git is required to install Plannotator's skills and slash commands."
    Write-Host "Install git, then run this installer again."
    Write-Host "To install without them, re-run with -SkipSkills."
    exit 1
}

$checkoutFailed = $false
$skillsTmp = Join-Path ([System.IO.Path]::GetTempPath()) "plannotator-skills-$(Get-Random)"
New-Item -ItemType Directory -Force -Path $skillsTmp | Out-Null

# An update leaves files that did not change as they are: agent apps watch
# their skill, command and config files, and a rewrite of the same bytes
# still makes each running session reload them.
function Test-SameFile([string]$Source, [string]$Dest) {
    $s = Get-Item -LiteralPath $Source -Force -ErrorAction SilentlyContinue
    $d = Get-Item -LiteralPath $Dest -Force -ErrorAction SilentlyContinue
    if (-not $s -or -not $d -or $s.PSIsContainer -or $d.PSIsContainer -or $s.Length -ne $d.Length) { return $false }
    try {
        return [Convert]::ToBase64String([System.IO.File]::ReadAllBytes($s.FullName)) -ceq [Convert]::ToBase64String([System.IO.File]::ReadAllBytes($d.FullName))
    } catch { return $false }
}

function Copy-FileIfChanged([string]$Source, [string]$Dest) {
    if (-not (Test-SameFile $Source $Dest)) { Copy-Item -LiteralPath $Source -Destination $Dest -Force }
}

# A link, or anything it cannot read, counts as changed.
function Test-SameTree([string]$Source, [string]$Dest) {
    $d = Get-Item -LiteralPath $Dest -Force -ErrorAction SilentlyContinue
    if (-not $d -or -not $d.PSIsContainer -or ($d.Attributes -band [System.IO.FileAttributes]::ReparsePoint)) { return $false }
    try {
        $s = (Get-Item -LiteralPath $Source -Force).FullName
        $list = {
            param($root)
            @(Get-ChildItem -LiteralPath $root -Recurse -Force | ForEach-Object {
                $_.FullName.Substring($root.Length) + $(if ($_.PSIsContainer) { "\" } else { "" })
            } | Sort-Object -CaseSensitive)
        }
        $sItems = & $list $s
        if (($sItems -join "`n") -cne ((& $list $d.FullName) -join "`n")) { return $false }
        foreach ($rel in $sItems) {
            if (-not $rel.EndsWith("\") -and -not (Test-SameFile ($s + $rel) ($d.FullName + $rel))) { return $false }
        }
        return $true
    } catch { return $false }
}

# Preserve an existing personal /diagram or a link created by another skills installer.
function Install-DiagramSkill([string]$TargetDir) {
    $source = "apps\skills\core\diagram"
    if (-not (Test-Path "$source\SKILL.md")) { return }
    $dest = Join-Path $TargetDir "diagram"
    $entry = Get-Item -LiteralPath $dest -Force -ErrorAction SilentlyContinue
    if ($entry -and (($entry.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -or -not (Test-Path "$dest\.plannotator-installed"))) { return }
    New-Item -ItemType Directory -Force -Path "$dest\agents" | Out-Null
    Copy-FileIfChanged "$source\agents\openai.yaml" "$dest\agents\openai.yaml"
    Copy-FileIfChanged "$source\.plannotator-installed" "$dest\.plannotator-installed"
    Copy-FileIfChanged "$source\SKILL.md" "$dest\SKILL.md"
}

function Copy-SkillIfPresent {
    param(
        [string]$SourceDir,
        [string]$TargetDir
    )

    if (Test-Path $SourceDir) {
        # Remove any existing copy first so re-runs replace rather than
        # nest. PowerShell's `Copy-Item -Recurse` into an existing target
        # dir copies the source INSIDE it (dest\skill\skill); mirror
        # install.sh's `rm -rf` guard so upgrades stay clean.
        $dest = Join-Path $TargetDir (Split-Path $SourceDir -Leaf)
        if (Test-SameTree $SourceDir $dest) { return }
        $existing = Get-Item -LiteralPath $dest -Force -ErrorAction SilentlyContinue
        if ($existing -and ($existing.Attributes -band [System.IO.FileAttributes]::ReparsePoint)) {
            # A link (the `skills` CLI links ~/.qwen/skills/<name> into
            # ~/.agents/skills). Remove the link itself: Windows PowerShell
            # 5.1's Remove-Item -Recurse follows a directory link and deletes
            # what it points to.
            try { [System.IO.Directory]::Delete($existing.FullName, $false) } catch { [System.IO.File]::Delete($existing.FullName) }
        } elseif ($existing) {
            Remove-Item -Recurse -Force -LiteralPath $dest
        }
        Copy-Item -Recurse -Force $SourceDir $TargetDir
    }
}

# --- Qwen Code commands (only when Qwen Code is detected) ---
# Every qwen command runs with a time limit, no input, in an empty temporary
# folder (so no project's .qwen/settings.json takes part), and its failure
# never fails the install.
$qwenSkillsInstalled = $false
$qwenTooOld = $false
$qwenVersion = ""
$qwenMinVersion = "0.13.0"

function Get-QwenPath {
    $c = Get-Command qwen -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($c) { return $c.Source }
    return $null
}

function Get-QwenSeconds {
    # Seconds per qwen command. Internal knob for the tests.
    if ($env:PLANNOTATOR_QWEN_EXTENSION_TIMEOUT -match '^[1-9][0-9]*$') { return [int]$env:PLANNOTATOR_QWEN_EXTENSION_TIMEOUT }
    return 120
}

# Run `qwen <args>` in $WorkDir. Returns @{ Why; Out; Err }: Why is "" when
# it exited 0, else why it failed. Arguments are quoted one by one, so a path
# with spaces stays one argument. npm installs qwen on Windows as qwen.cmd, a
# batch file, which only cmd.exe runs: it goes through `cmd.exe /d /s /c` with
# the whole command quoted once more (/s takes off that outer pair). A path
# with a character cmd.exe would still change there (" % !) is refused.
function Invoke-QwenCommand {
    param([string]$QwenPath, [string[]]$Arguments, [int]$Seconds, [string]$WorkDir)
    $q = [char]34
    $quoted = ($Arguments | ForEach-Object { $q + $_ + $q }) -join " "
    $info = New-Object System.Diagnostics.ProcessStartInfo
    if ($QwenPath -match '\.(cmd|bat)$') {
        if (($QwenPath + ($Arguments -join "")) -match '["%!]') {
            return @{ Why = "could not run $(Split-Path $QwenPath -Leaf): a path has a character cmd.exe would change"; Out = ""; Err = "" }
        }
        $info.FileName = if ($env:ComSpec) { $env:ComSpec } else { "cmd.exe" }
        $info.Arguments = "/d /s /c " + $q + $q + $QwenPath + $q + " " + $quoted + $q
    } else {
        $info.FileName = $QwenPath
        $info.Arguments = $quoted
    }
    $info.WorkingDirectory = $WorkDir
    $info.UseShellExecute = $false
    $info.RedirectStandardInput = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $info.CreateNoWindow = $true
    try {
        $p = [System.Diagnostics.Process]::Start($info)
    } catch {
        return @{ Why = "could not run qwen: $($_.Exception.Message)"; Out = ""; Err = "" }
    }
    try { $p.StandardInput.Close() } catch { }
    $outTask = $p.StandardOutput.ReadToEndAsync()
    $errTask = $p.StandardError.ReadToEndAsync()
    if (-not $p.WaitForExit($Seconds * 1000)) {
        try { $p.Kill($true) } catch { try { $null = & taskkill /T /F /PID $p.Id 2>$null } catch { }; try { $p.Kill() } catch { } }
        return @{ Why = "timed out after ${Seconds}s"; Out = ""; Err = "" }
    }
    $p.WaitForExit()
    $texts = @()
    foreach ($task in @($outTask, $errTask)) {
        $text = ""
        try { if ($task.Wait(5000)) { $text = [string]$task.Result } } catch { }
        $texts += $text
    }
    $last = $null
    foreach ($text in @($texts[1], $texts[0])) {
        $last = @($text -split "\r?\n") |
            ForEach-Object { ($_ -replace '[^\x20-\x7E]', '').Trim() } |
            Where-Object { $_ } | Select-Object -Last 1
        if ($last) { break }
    }
    if ($last -and $last.Length -gt 200) { $last = $last.Substring(0, 200) }
    $why = ""
    if ($p.ExitCode -ne 0) { $why = if ($last) { "qwen exited $($p.ExitCode): $last" } else { "qwen exited $($p.ExitCode)" } }
    return @{ Why = $why; Out = $texts[0]; Err = $texts[1]; Last = $last }
}

function New-QwenWorkDir {
    $tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("plannotator-qwen-" + [System.Guid]::NewGuid().ToString("N"))
    try {
        New-Item -ItemType Directory -Force -Path (Join-Path $tmp "cwd") -ErrorAction Stop | Out-Null
        return $tmp
    } catch {
        return $null
    }
}

# Plan review needs extension hooks, which Qwen Code runs from 0.13.0 on.
# Below that, nothing is installed for Qwen Code: no extension, no skills. A
# version that cannot be read does not block the install.
function Test-QwenVersion {
    $local:ErrorActionPreference = 'Continue'
    $qwen = Get-QwenPath
    if (-not $qwen) { return }
    $tmp = New-QwenWorkDir
    if (-not $tmp) { return }
    try {
        $r = Invoke-QwenCommand -QwenPath $qwen -Arguments @("--version") -Seconds (Get-QwenSeconds) -WorkDir (Join-Path $tmp "cwd")
        $m = [regex]::Match([string]$r.Out, '[0-9]+\.[0-9]+\.[0-9]+')
        if ($m.Success) {
            $script:qwenVersion = $m.Value
            if ([version]$m.Value -lt [version]$qwenMinVersion) {
                $script:qwenTooOld = $true
                Write-Host ""
                Write-Host "Qwen Code $($m.Value) is older than $qwenMinVersion, so nothing was installed for it. Update Qwen Code to use plan review."
            }
        }
    } finally {
        Remove-Item -Recurse -Force -LiteralPath $tmp -ErrorAction SilentlyContinue
    }
}
if ($qwenAvailable -and -not $skipQwenResolved -and -not $skipSkillsResolved) {
    try { Test-QwenVersion } catch { }
}

# Captured tail of git's stderr from the most recent failed clone attempt,
# surfaced with the "network or git error" message below so the real failure
# self-diagnoses instead of being swallowed (#1238). Read before $skillsTmp
# is removed.
$gitStderrTail = @()
$sparseClone = $true

try {
    # Scoped Continue preference: on PowerShell < 7.2 (and profiles that
    # restore the old behavior), redirecting a native command's stderr under
    # $ErrorActionPreference=Stop turns its FIRST stderr line into a
    # terminating error, and git prints its normal "Cloning into ..."
    # progress on stderr, so the clone "failed" on the message announcing it
    # started (#1162). Real failures stay detectable: the clone is verified
    # by Test-Path below, never by a throw. Stderr goes to a file instead of
    # $null (#1238) so failures can be diagnosed.
    $gitErrFile = Join-Path $skillsTmp "git-stderr.txt"
    if ((-not $skipSkillsResolved) -and $skillsFetchNeeded) {
        # LC_ALL=C pins git's error strings to English for the capability
        # probe below: a localized git would emit a translated "unknown
        # option" message the match misses, sending old-git non-English
        # users to a hard failure instead of the fallback. Saved/restored
        # around the call because $env: changes are process-wide. Kept on
        # one line for the install.test.ts scoped-git-call scanner.
        & { $local:ErrorActionPreference = 'Continue'; $prevLcAll = $env:LC_ALL; $env:LC_ALL = 'C'; git clone --depth 1 --filter=blob:none --sparse "https://github.com/$repo.git" --branch $latestTag "$skillsTmp\repo" 2>$gitErrFile; if ($null -eq $prevLcAll) { Remove-Item Env:LC_ALL -ErrorAction SilentlyContinue } else { $env:LC_ALL = $prevLcAll } }
        if (-not (Test-Path "$skillsTmp\repo")) {
            $cloneErr = ""
            if (Test-Path $gitErrFile) { $cloneErr = [System.IO.File]::ReadAllText($gitErrFile) }
            # Capability probe, not a version parse (same philosophy as the
            # GitButler flag probing in packages/shared/gitbutler-core.ts):
            # `git clone --sparse` needs git >= 2.25, and an older git rejects
            # the flag instantly with "error: unknown option `sparse'" before
            # any network call (#1238). Fall back to a plain shallow clone -
            # it costs download size, not correctness: every path the copy
            # steps below read is present in the full checkout, and
            # `git sparse-checkout set` (equally missing on that git) is
            # skipped because there is nothing to narrow.
            if ($cloneErr -match '(?i)unknown option' -and $cloneErr -match '(?i)sparse') {
                Write-Host "This git does not support 'git clone --sparse' (needs git >= 2.25) - falling back to a plain shallow clone."
                $sparseClone = $false
                & { $local:ErrorActionPreference = 'Continue'; git clone --depth 1 "https://github.com/$repo.git" --branch $latestTag "$skillsTmp\repo" 2>$gitErrFile }
            }
        }
        if ((-not (Test-Path "$skillsTmp\repo")) -and (Test-Path $gitErrFile)) {
            $gitStderrTail = @(Get-Content $gitErrFile -ErrorAction SilentlyContinue | Select-Object -Last 5)
        }
    }
    # git is a native executable - it does not throw under
    # $ErrorActionPreference=Stop on non-zero exit. Guard with
    # Test-Path so we only Push-Location if the clone actually
    # produced a repo directory.
    if ($skipSkillsResolved -or -not $skillsFetchNeeded) {
        # Opt-out, or no app that needs the checkout: no clone was attempted,
        # so there is nothing to copy and $checkoutFailed stays $false - this
        # is not a fetch failure and must not trip the guard below. Reported
        # above the git check.
    } elseif (Test-Path "$skillsTmp\repo") {
        Push-Location "$skillsTmp\repo"
        # Inner try/finally guarantees Pop-Location runs exactly once
        # after a successful Push-Location, regardless of whether the
        # copy operations below throw. The naive pattern (Pop-Location
        # only on the success path) leaks the location stack if a
        # PS-native cmdlet (Copy-Item etc.) throws under Stop.
        try {
            # Same scoped Continue as the clone above: sparse-checkout may
            # write advice to stderr, which must not become a terminating
            # error on PowerShell < 7.2 (#1162). Skipped entirely on the
            # plain-clone fallback (#1238): that git has no sparse-checkout
            # subcommand, and the full checkout needs no narrowing.
            if ($sparseClone) {
                & { $local:ErrorActionPreference = 'Continue'; git sparse-checkout set apps/skills apps/kiro-cli apps/vibe apps/opencode-plugin/commands apps/gemini/commands apps/qwen-code apps/zcode 2>$null }
            }

            # Claude Code and Codex consume different skill bodies. Claude Code
            # reads apps/skills/claude/* (dynamic-context injection
            # `!`plannotator ... $ARGUMENTS`` + allowed-tools, so /plannotator-*
            # run with no permission prompt - like the old slash commands).
            # Codex reads apps/skills/core/* (prose the model follows via its
            # own shell). The `!`...`` injection is a Claude-Code-only extension,
            # so the two are sourced separately rather than sharing one body.
            # Route each through Copy-SkillIfPresent (which pre-removes the
            # existing target dir) so re-runs replace rather than nest.
            if (-not $installClaudeSkills) {
                # Claude Code not found and no earlier copy: nothing to write.
            } elseif ((Test-Path "apps\skills\claude") -and (Get-ChildItem "apps\skills\claude" -ErrorAction SilentlyContinue)) {
                New-Item -ItemType Directory -Force -Path $claudeSkillsDir | Out-Null
                foreach ($skill in @("plannotator-review", "plannotator-annotate", "plannotator-last", "plannotator-inbox")) {
                    Copy-SkillIfPresent "apps\skills\claude\$skill" $claudeSkillsDir
                }
                # The plannotator knowledge skill (CLI reference) has no
                # Claude-only injection form, so Claude installs the same
                # single-sourced copy Codex gets from apps\skills\core.
                Copy-SkillIfPresent "apps\skills\core\plannotator" $claudeSkillsDir
                Install-DiagramSkill $claudeSkillsDir
                Write-Host "Installed Claude Code skills to $claudeSkillsDir\"
            } else {
                Write-Host "Tag $latestTag predates the per-agent skill layout - skipping Claude Code skill install"
            }
            if (-not $installAgentsSkills) {
                # No app that reads ~/.agents/skills and no earlier copy.
            } elseif ((Test-Path "apps\skills\core") -and (Get-ChildItem "apps\skills\core" -ErrorAction SilentlyContinue)) {
                New-Item -ItemType Directory -Force -Path $agentsSkillsDir | Out-Null
                foreach ($skill in @("plannotator-review", "plannotator-annotate", "plannotator-last", "plannotator-inbox")) {
                    Copy-SkillIfPresent "apps\skills\core\$skill" $agentsSkillsDir
                }
                Copy-SkillIfPresent "apps\skills\core\plannotator" $agentsSkillsDir
                Install-DiagramSkill $agentsSkillsDir
                if ($agentsSkillReaders.Count -gt 0) {
                    Write-Host "Installed shared agent skills to $agentsSkillsDir\ (for $($agentsSkillReaders -join ', '))"
                } else {
                    Write-Host "Installed shared agent skills to $agentsSkillsDir\"
                }
            } else {
                Write-Host "Tag $latestTag predates the core/extra skill layout - skipping shared agent skill install"
            }

            # Kiro: hand-maintained skills (origin baked in) + two extras.
            # A Kiro opt-out (#1178) leaves ~/.kiro entirely untouched.
            if ($kiroAvailable -and -not $skipKiroResolved -and (Test-Path "apps\kiro-cli\skills")) {
                $kiroSkillsDir = "$env:USERPROFILE\.kiro\skills"
                New-Item -ItemType Directory -Force -Path $kiroSkillsDir | Out-Null
                # Kiro-specific skills (origin baked in) come from apps/kiro-cli/skills.
                Copy-SkillIfPresent "apps\kiro-cli\skills\plannotator-review" $kiroSkillsDir
                Copy-SkillIfPresent "apps\kiro-cli\skills\plannotator-annotate" $kiroSkillsDir
                # /plannotator-inbox needs no origin label: the shell-neutral core copy.
                Copy-SkillIfPresent "apps\skills\core\plannotator-inbox" $kiroSkillsDir
                # The plannotator knowledge skill (CLI reference) has no Kiro-specific
                # form, so Kiro receives the single-sourced core copy like every other scope.
                Copy-SkillIfPresent "apps\skills\core\plannotator" $kiroSkillsDir
                Install-DiagramSkill $kiroSkillsDir
                # Two extras come from apps/skills/extra (not duplicated into apps/kiro-cli/skills).
                Copy-SkillIfPresent "apps\skills\extra\plannotator-setup-goal" $kiroSkillsDir
                Copy-SkillIfPresent "apps\skills\extra\plannotator-visual-explainer" $kiroSkillsDir
                # Plannotator custom agent - don't clobber a user's existing one.
                $kiroAgentsDir = "$env:USERPROFILE\.kiro\agents"
                if (-not (Test-Path "$kiroAgentsDir\plannotator.json") -and (Test-Path "apps\kiro-cli\agents\plannotator.json")) {
                    New-Item -ItemType Directory -Force -Path $kiroAgentsDir | Out-Null
                    Copy-Item -Force "apps\kiro-cli\agents\plannotator.json" "$kiroAgentsDir\plannotator.json"
                }
                Write-Host "Installed Kiro skills to $kiroSkillsDir\ and agent to $kiroAgentsDir\plannotator.json"
            }

            # Qwen Code: its own copies of review, annotate and last (they run
            # the command in the background, past the shell tool's time
            # limit). Qwen reads $qwenDir\skills before ~/.agents/skills, so
            # these take the place of the shared copies of the same name. The
            # extension is copied out of the checkout here and installed after
            # this block, so its failure never counts as a fetch failure. A
            # Qwen opt-out, or a Qwen Code too old for plan review, leaves
            # $qwenDir untouched.
            if ($qwenAvailable -and -not $skipQwenResolved -and -not $qwenTooOld -and (Test-Path "apps\qwen-code\skills")) {
                New-Item -ItemType Directory -Force -Path $qwenSkillsDir | Out-Null
                foreach ($skill in @("plannotator-review", "plannotator-annotate", "plannotator-last")) {
                    Copy-SkillIfPresent "apps\qwen-code\skills\$skill" $qwenSkillsDir
                }
                Write-Host "Installed Qwen Code skills to $qwenSkillsDir\"
                $script:qwenSkillsInstalled = $true
            }
            if ($qwenAvailable -and -not $skipQwenResolved -and -not $qwenTooOld -and (Test-Path "apps\qwen-code\extension\qwen-extension.json")) {
                try {
                    Copy-Item -Recurse -Force "apps\qwen-code\extension" (Join-Path $skillsTmp "qwen-extension") -ErrorAction Stop
                } catch {
                    Remove-Item -Recurse -Force (Join-Path $skillsTmp "qwen-extension") -ErrorAction SilentlyContinue
                }
            }

            # ZCode's plugin source (commands, hooks, MCP, skill) travels out
            # of the checkout for the integration step below. With -SkipSkills
            # the checkout never runs, so that step writes only the config
            # hooks and MCP server.
            if ($zcodeAvailable -and -not $skipZcodeResolved -and (Test-Path "apps\zcode")) {
                try {
                    Copy-Item -Recurse -Force "apps\zcode" (Join-Path $skillsTmp "zcode-source") -ErrorAction Stop
                } catch {
                    Remove-Item -Recurse -Force (Join-Path $skillsTmp "zcode-source") -ErrorAction SilentlyContinue
                }
            }

            # Vibe: no skills are copied to $VIBE_HOME on Windows. The
            # apps/vibe skills use a POSIX env-prefix that Vibe's PowerShell
            # fallback cannot run; Vibe reads the shell-neutral core skills
            # from ~/.agents/skills instead (see the detection note above).

            # OpenCode command stubs -> ~/.config/opencode/commands, only when
            # OpenCode was found or the stubs are already there, and never
            # when opted out via -SkipOpencode (#1178). The plugin intercepts
            # execution; these stubs just register the slash commands.
            if ($installOpencodeCommands -and (Test-Path "apps\opencode-plugin\commands")) {
                $opencodeCmds = Get-ChildItem "apps\opencode-plugin\commands\*.md" -ErrorAction SilentlyContinue
                if ($opencodeCmds) {
                    New-Item -ItemType Directory -Force -Path $opencodeCommandsDir | Out-Null
                    foreach ($cmd in $opencodeCmds) { Copy-FileIfChanged $cmd.FullName (Join-Path $opencodeCommandsDir $cmd.Name) }
                    Write-Host "Installed OpenCode commands to $opencodeCommandsDir\"
                }
            }

            # Gemini TOML commands -> ~/.gemini/commands (only when Gemini is found).
            # These are Gemini's native command format. A Gemini opt-out
            # (#1178) leaves ~/.gemini entirely untouched.
            if ($geminiAvailable -and -not $skipGeminiResolved -and (Test-Path "apps\gemini\commands")) {
                $geminiCommandsDir = "$env:USERPROFILE\.gemini\commands"
                $geminiCmds = Get-ChildItem "apps\gemini\commands\*.toml" -ErrorAction SilentlyContinue
                if ($geminiCmds) {
                    New-Item -ItemType Directory -Force -Path $geminiCommandsDir | Out-Null
                    foreach ($cmd in $geminiCmds) { Copy-FileIfChanged $cmd.FullName (Join-Path $geminiCommandsDir $cmd.Name) }
                    Write-Host "Installed Gemini slash commands to $geminiCommandsDir\"
                }
            }
        } finally {
            Pop-Location
        }
    } else {
        $checkoutFailed = $true
    }
} catch {
    Write-Host "Command/skill install failed: $($_.Exception.Message)"
    $checkoutFailed = $true
}

# --- Qwen Code extension (only when Qwen Code is detected) ---
# Same steps and promises as install.sh: the extension (apps/qwen-code/extension,
# copied out of the skills checkout above) is kept at
# <data dir>\qwen-code\extension, a path that does not change, because Qwen
# records it as the extension's source, derives the extension's id from it,
# and reads it on update. Not installed: `qwen extensions install <that path>
# --consent`. Installed from that path in another version: `qwen extensions
# update plannotator`, which keeps the id and the user's on/off choices, so an
# extension turned off stays off (never uninstalled here). The same version:
# no extension command runs. Linked (`qwen extensions link`) or installed
# from another source: left as it is.
$qwenExtensionState = ""
$qwenExtensionOff = $false
$qwenExtensionSource = ""

function Get-QwenManifestVersion {
    param([string]$Path)
    try { return [string]((Get-Content -LiteralPath $Path -Raw -ErrorAction Stop | ConvertFrom-Json).version) } catch { return "" }
}

# True when the plannotator extension is turned off anywhere: its default or
# one project in Qwen's extension store (extension-store\state.json), or a "!"
# rule in the older extensions\extension-enablement.json. Only used to say
# so: the update keeps those choices either way.
function Test-QwenExtensionOff {
    $off = $false
    try {
        $s = Get-Content -LiteralPath (Join-Path (Join-Path $qwenDir "extension-store") "state.json") -Raw -ErrorAction Stop | ConvertFrom-Json
        foreach ($p in @($s.extensions.PSObject.Properties)) {
            $v = $p.Value
            if ($v.name -ne "plannotator") { continue }
            if ($v.defaultActivation -eq "disabled") { $off = $true }
            if ($v.workspaceOverrides) {
                foreach ($o in @($v.workspaceOverrides.PSObject.Properties)) { if ($o.Value -eq "disabled") { $off = $true } }
            }
        }
    } catch { }
    try {
        $l = Get-Content -LiteralPath (Join-Path (Join-Path $qwenDir "extensions") "extension-enablement.json") -Raw -ErrorAction Stop | ConvertFrom-Json
        if ($l.plannotator -and $l.plannotator.overrides) {
            foreach ($r in @($l.plannotator.overrides)) { if (([string]$r).StartsWith("!")) { $off = $true } }
        }
    } catch { }
    return $off
}

function Test-SameQwenPath {
    param([string]$A, [string]$B)
    if (-not $A -or -not $B) { return $false }
    try {
        $x = [System.IO.Path]::GetFullPath($A).TrimEnd('\', '/')
        $y = [System.IO.Path]::GetFullPath($B).TrimEnd('\', '/')
    } catch { return $false }
    if ([System.IO.Path]::DirectorySeparatorChar -eq '\') { return $x -ieq $y }
    return $x -ceq $y
}

function Install-QwenExtensionIfPresent {
    param([string]$Source)
    $local:ErrorActionPreference = 'Continue'
    if (-not $qwenAvailable) { return }
    if ($skipQwenResolved) {
        # HONEST reporting (#1178): skip is do-not-write. Nothing under
        # $qwenDir is installed, updated or removed on this run.
        Write-Host ""
        Write-Host "Qwen Code: detected, skipped ($skipQwenSource)."
        if (Test-Path -LiteralPath (Join-Path (Join-Path (Join-Path $qwenDir "extensions") "plannotator") "qwen-extension.json") -PathType Leaf) {
            Write-Host "The installed Qwen Code extension was left untouched."
        }
        return
    }
    if ($skipSkillsResolved) { return }
    if ($qwenTooOld) { $script:qwenExtensionState = "too-old"; return }
    if (-not (Test-Path -LiteralPath (Join-Path $Source "qwen-extension.json") -PathType Leaf) -or
        -not (Test-Path -LiteralPath (Join-Path (Join-Path $Source "hooks") "hooks.json") -PathType Leaf)) {
        # A pinned tag older than the Qwen Code integration.
        $script:qwenExtensionState = "not-in-tag"
        return
    }
    $dest = Join-Path (Join-Path $qwenDir "extensions") "plannotator"
    $record = $null
    try { $record = Get-Content -LiteralPath (Join-Path $dest ".qwen-extension-install.json") -Raw -ErrorAction Stop | ConvertFrom-Json } catch { }
    if ($record -and $record.type -eq "link") {
        # A developer's `qwen extensions link`: Qwen loads their checkout.
        $script:qwenExtensionState = "linked"
        Write-Host "Qwen Code extension: linked from a local folder (qwen extensions link), left as it is."
        return
    }
    $qwen = Get-QwenPath
    if (-not $qwen) {
        $script:qwenExtensionState = "no-cli"
        Write-Host "Qwen Code extension: not installed (the qwen command is not on PATH)."
        return
    }
    $dataDir = if ([System.IO.Path]::IsPathRooted($configDir)) { $configDir } else { Join-Path (Get-Location).Path $configDir }
    $stable = Join-Path (Join-Path $dataDir "qwen-code") "extension"
    $newVersion = Get-QwenManifestVersion (Join-Path $Source "qwen-extension.json")
    $had = Test-Path -LiteralPath (Join-Path $dest "qwen-extension.json") -PathType Leaf
    if ($had) {
        $from = if ($record) { [string]$record.source } else { "" }
        if (-not (Test-SameQwenPath $from $stable)) {
            # Installed by hand, from a fork or another folder: not ours to change.
            $script:qwenExtensionState = "foreign"
            $script:qwenExtensionSource = if ($from) { $from } else { "an unknown source" }
            Write-Host "Qwen Code extension: installed from $($script:qwenExtensionSource), not by this installer, so it was left as it is."
            return
        }
    }
    # Keep the new source at the stable path (Plannotator's own folder; Qwen
    # reads it only to install or update).
    $staged = "$stable.new"
    try {
        if (Test-Path -LiteralPath $staged) { Remove-Item -Recurse -Force -LiteralPath $staged -ErrorAction Stop }
        New-Item -ItemType Directory -Force -Path (Split-Path $stable) -ErrorAction Stop | Out-Null
        Copy-Item -Recurse -Force -LiteralPath $Source -Destination $staged -ErrorAction Stop
        if (Test-Path -LiteralPath $stable) { Remove-Item -Recurse -Force -LiteralPath $stable -ErrorAction Stop }
        Move-Item -LiteralPath $staged -Destination $stable -ErrorAction Stop
    } catch {
        Remove-Item -Recurse -Force -LiteralPath $staged -ErrorAction SilentlyContinue
        $script:qwenExtensionState = "failed"
        Write-Host "Qwen Code extension: could not write its source to $stable. The installed one was left as it was."
        return
    }
    if ($had) { $script:qwenExtensionOff = [bool](Test-QwenExtensionOff) }
    if ($had -and ((Get-QwenManifestVersion (Join-Path $dest "qwen-extension.json")) -eq $newVersion)) {
        $script:qwenExtensionState = "current"
        Write-Host "Qwen Code extension: already up to date."
        return
    }
    $tmp = New-QwenWorkDir
    if (-not $tmp) {
        $script:qwenExtensionState = "failed"
        Write-Host "Qwen Code extension: could not install it (no temporary directory)."
        return
    }
    try {
        $work = Join-Path $tmp "cwd"
        if ($had) {
            Write-Host "Updating the Qwen Code extension..."
            # Qwen's update exits 0 even when it fails: read the installed manifest.
            $r = Invoke-QwenCommand -QwenPath $qwen -Arguments @("extensions", "update", "plannotator") -Seconds (Get-QwenSeconds) -WorkDir $work
            if ((Get-QwenManifestVersion (Join-Path $dest "qwen-extension.json")) -eq $newVersion) {
                $script:qwenExtensionState = "updated"
                Write-Host "Qwen Code extension: updated (restart Qwen Code to load it)."
                if ($script:qwenExtensionOff) { Write-Host "It stays turned off where you turned it off in Qwen Code." }
            } else {
                $why = if ($r.Why) { $r.Why } elseif ($r.Last) { $r.Last } else { "qwen did not update it" }
                $script:qwenExtensionState = "failed"
                Write-Host "Qwen Code extension: could not update it ($why). The installed one was left as it was."
                Write-Host "To try again by hand: qwen extensions update plannotator"
            }
        } else {
            Write-Host "Installing the Qwen Code extension..."
            $r = Invoke-QwenCommand -QwenPath $qwen -Arguments @("extensions", "install", $stable, "--consent") -Seconds (Get-QwenSeconds) -WorkDir $work
            if (-not $r.Why) {
                $script:qwenExtensionState = "installed"
                Write-Host "Qwen Code extension: installed (restart Qwen Code to load it)."
            } else {
                $script:qwenExtensionState = "failed"
                Write-Host "Qwen Code extension: could not install it ($($r.Why))."
                Write-Host "To try again by hand: qwen extensions install `"$stable`""
            }
        }
    } finally {
        Remove-Item -Recurse -Force -LiteralPath $tmp -ErrorAction SilentlyContinue
    }
}
if (-not $checkoutFailed) {
    try { Install-QwenExtensionIfPresent (Join-Path $skillsTmp "qwen-extension") } catch { }
}
# ZCode (Desktop and CLI). ZCode runs process hooks without a shell, so the
# Windows installer writes them with the absolute plannotator.exe path through
# the binary's own `zcode-install` (the same merge install.sh runs): 4 events
# and the plannotator-inbox MCP server in $zcodeDir\cli\config.json, plus the
# commands and the plugin source. Like the Qwen Code extension step, it never
# fails the install: the function runs under try/catch with
# ErrorActionPreference Continue, because under Stop an older binary's stderr
# from the `--help` probe becomes a terminating error in Windows PowerShell
# 5.1 (see Repair-LegacyPluginHooks above). `zcode-install` creates its folders itself.
function Install-ZcodeIfPresent {
    $local:ErrorActionPreference = 'Continue'
    if (-not $zcodeAvailable) { return }
    if ($skipZcodeResolved) {
        Write-Host ""
        Write-Host "ZCode: detected, skipped ($skipZcodeSource)."
        Write-Host "No files under $zcodeDir were written or removed."
        return
    }
    & "$installDir\plannotator.exe" zcode-install --help *> $null
    if ($LASTEXITCODE -ne 0) {
        Write-Host ""
        Write-Host "This Plannotator release predates the ZCode integration; nothing was written for ZCode."
        return
    }
    $zcodeConfigPath = Join-Path $zcodeDir "cli\config.json"
    $zcodeCommandsDir = Join-Path $zcodeDir "commands"
    $zcodePluginDir = Join-Path $configDir "zcode-plugin"
    $zcodeExePath = "$installDir\plannotator.exe"
    $zcodeSource = Join-Path $skillsTmp "zcode-source"

    $zcodeArgs = @(
        "zcode-install",
        "--config", $zcodeConfigPath,
        "--binary", $zcodeExePath
    )
    if ($skipSkillsResolved) {
        Write-Host "ZCode commands and plugin source skipped ($skipSkillsSource)."
    } else {
        if (Test-Path (Join-Path $zcodeSource "commands")) {
            $zcodeArgs += @("--commands-source", (Join-Path $zcodeSource "commands"), "--commands-dest", $zcodeCommandsDir)
        } else {
            Write-Host "ZCode commands are not in this checkout; skipped the command files."
        }
        if (Test-Path $zcodeSource) {
            $zcodeArgs += @("--plugin-source", $zcodeSource, "--plugin-dest", $zcodePluginDir)
        }
    }

    & $zcodeExePath @zcodeArgs
    if ($LASTEXITCODE -ne 0) {
        Write-Host "ZCode setup did not complete; see the message above. $zcodeConfigPath was left as it was."
    }
}
try { Install-ZcodeIfPresent } catch { }


Remove-Item -Recurse -Force $skillsTmp -ErrorAction SilentlyContinue

if ($checkoutFailed) {
    Write-Host "Error: unable to fetch $repo at $latestTag (network or git error)."
    if ($gitStderrTail.Count -gt 0) {
        Write-Host "git reported:"
        foreach ($line in $gitStderrTail) { Write-Host "  $line" }
    }
    Write-Host "Something went wrong - run the installer again."
    exit 1
}

# Claude Code commands are deprecated in favor of skills. Remove a legacy
# command file only once its replacement skill is actually on disk - running
# AFTER the install above guarantees a failed or skipped skill install never
# leaves users with neither the command nor the skill.
foreach ($cmd in @("plannotator-review", "plannotator-annotate", "plannotator-last")) {
    # A skills opt-out installed no replacement this run, so it removes
    # nothing either - skip means do-not-write, never remove.
    if ($skipSkillsResolved) { continue }
    $cmdPath = Join-Path $claudeCommandsDir "$cmd.md"
    $skillPath = Join-Path $claudeSkillsDir $cmd
    if ((Test-Path $skillPath) -and (Test-Path $cmdPath)) {
        Write-Host "Removing stale Claude command $cmdPath (replaced by the $cmd skill)"
        Remove-Item -Force $cmdPath -ErrorAction SilentlyContinue
    }
}

# plannotator-archive no longer ships as a skill. Remove any stale installed
# copy from every skill scope so upgraders don't keep a dead skill around.
foreach ($scope in @($claudeSkillsDir, $agentsSkillsDir, "$env:USERPROFILE\.kiro\skills")) {
    # A skills opt-out leaves every skill scope untouched, sweep included.
    if ($skipSkillsResolved) { continue }
    # A Kiro opt-out leaves ~/.kiro entirely untouched - including this sweep.
    if ($skipKiroResolved -and ($scope -eq "$env:USERPROFILE\.kiro\skills")) { continue }
    $staleArchivePath = Join-Path $scope "plannotator-archive"
    if (Test-Path $staleArchivePath) {
        Write-Host "Removing stale plannotator-archive skill $staleArchivePath"
        Remove-Item -Recurse -Force $staleArchivePath -ErrorAction SilentlyContinue
    }
}
# The /plannotator-archive OpenCode command was removed too - sweep the stub.
# An OpenCode opt-out suspends the sweep: skip means do-not-write, never remove.
# A skills opt-out suspends it for the same reason.
$staleOpencodeArchive = "$env:USERPROFILE\.config\opencode\commands\plannotator-archive.md"
if ((-not $skipOpencodeResolved) -and (-not $skipSkillsResolved) -and (Test-Path $staleOpencodeArchive)) {
    Write-Host "Removing stale plannotator-archive command $staleOpencodeArchive"
    Remove-Item -Force $staleOpencodeArchive -ErrorAction SilentlyContinue
}

# Codex no longer hosts core skills (they now live in ~/.agents/skills).
# Core skills are removed only once their replacement exists; the stale
# shared-agent extras were never Codex's and are removed unconditionally.
foreach ($skill in @("plannotator-review", "plannotator-annotate", "plannotator-last", "plannotator-compound", "plannotator-setup-goal")) {
    # A Codex opt-out leaves the Codex home entirely untouched - including
    # this stale-skill cleanup. Skip means do-not-write, never remove. A
    # skills opt-out installed no replacement, so it suspends the sweep too.
    if ($skipCodexResolved -or $skipSkillsResolved) { continue }
    $staleSkillPath = Join-Path $staleCodexSkillsDir $skill
    if (Test-Path $staleSkillPath) {
        $isCore = $skill -in @("plannotator-review", "plannotator-annotate", "plannotator-last")
        if ($isCore -and -not (Test-Path (Join-Path $agentsSkillsDir $skill))) { continue }
        Write-Host "Removing stale Codex skill $staleSkillPath"
        Remove-Item -Recurse -Force $staleSkillPath -ErrorAction SilentlyContinue
    }
}

# Apply the saved model-invocation choices. Installed skill copies always
# arrive locked (disable-model-invocation: true in SKILL.md); for each chosen
# skill we unlock the INSTALLED copy by removing that line, and flip the Codex
# sidecar's allow_implicit_invocation to match. Re-applied on every run
# because installs replace the skill folders wholesale. Repo sources never
# change.
# A skills opt-out installed no skill copies this run, so there is nothing to
# unlock - and rewriting a PREVIOUS run's SKILL.md would be a write the opt-out
# promised not to make.
if ((-not $skipSkillsResolved) -and $invocableChoice -and ($invocableChoice -ne "none")) {
    foreach ($skill in ($invocableChoice -split ",")) {
        foreach ($scope in @($claudeSkillsDir, $agentsSkillsDir, $qwenSkillsDir)) {
            # A Qwen opt-out (or a Qwen Code too old for plan review) leaves
            # $qwenDir untouched, a previous run's copies included.
            if (($scope -eq $qwenSkillsDir) -and ((-not $qwenAvailable) -or $skipQwenResolved -or $qwenTooOld)) { continue }
            $skillMd = Join-Path $scope (Join-Path $skill "SKILL.md")
            if (Test-Path $skillMd) {
                $content = Get-Content $skillMd
                if ($content -contains "disable-model-invocation: true") {
                    $content | Where-Object { $_ -ne "disable-model-invocation: true" } | Set-Content $skillMd
                    Write-Host "Enabled model invocation: $scope\$skill"
                }
            }
            $sidecar = Join-Path $scope (Join-Path $skill "agents\openai.yaml")
            if (Test-Path $sidecar) {
                $yaml = Get-Content $sidecar -Raw
                if ($yaml -match "allow_implicit_invocation: false") {
                    ($yaml -replace "allow_implicit_invocation: false", "allow_implicit_invocation: true") | Set-Content $sidecar -NoNewline
                }
            }
        }
    }
}

# Update Pi extension if pi is installed. Pi keeps its extension commands and
# the plannotator_submit_plan tool; it no longer bundles skills.
Update-PiExtensionIfPresent

# Install or update the extension in Oh My Pi if omp is installed (see
# Update-OmpExtensionIfPresent).
Update-OmpExtensionIfPresent

# --- Gemini CLI support (only if Gemini is installed) ---
$geminiDir = "$env:USERPROFILE\.gemini"
if ($geminiAvailable -and $skipGeminiResolved) {
    # HONEST three-state reporting (#1178): detected-but-skipped is its own
    # state. Nothing under ~/.gemini is created, updated, or removed.
    Write-Host ""
    Write-Host "Gemini: detected, skipped ($skipGeminiSource)."
    $geminiSettingsProbe = "$geminiDir\settings.json"
    if (Test-Path $geminiSettingsProbe) {
        $geminiProbeContent = Get-Content -Path $geminiSettingsProbe -Raw -ErrorAction SilentlyContinue
        if ($geminiProbeContent -match '"plannotator"') {
            Write-Host "An existing Gemini integration at $geminiSettingsProbe was left untouched."
        }
    }
} elseif ($geminiAvailable) {
    # Install policy file
    $geminiPoliciesDir = "$geminiDir\policies"
    New-Item -ItemType Directory -Force -Path $geminiPoliciesDir | Out-Null
    $geminiPolicyTmp = [System.IO.Path]::GetTempFileName()
    @'
# Plannotator policy for Gemini CLI
# Allows exit_plan_mode without TUI confirmation so the browser UI is the sole gate.
[[rule]]
toolName = "exit_plan_mode"
decision = "allow"
priority = 100
'@ | Set-Content -LiteralPath $geminiPolicyTmp
    Copy-FileIfChanged $geminiPolicyTmp "$geminiPoliciesDir\plannotator.toml"
    Remove-Item -Force -LiteralPath $geminiPolicyTmp -ErrorAction SilentlyContinue
    Write-Host "Installed Gemini policy to $geminiPoliciesDir\plannotator.toml"

    # Configure hook in settings.json
    $geminiSettings = "$geminiDir\settings.json"
    if (Test-Path $geminiSettings) {
        $content = Get-Content -Path $geminiSettings -Raw -ErrorAction SilentlyContinue
        if ($content -notmatch '"plannotator"') {
            # Merge hook into existing settings.json using node (ships with Gemini CLI)
            if (Get-Command node -ErrorAction SilentlyContinue) {
                $mergeScript = @"
const fs = require('fs');
const settings = JSON.parse(fs.readFileSync('$($geminiSettings.Replace('\','/'))', 'utf8'));
if (!settings.hooks) settings.hooks = {};
if (!settings.hooks.BeforeTool) settings.hooks.BeforeTool = [];
settings.hooks.BeforeTool.push({"matcher":"exit_plan_mode","hooks":[{"type":"command","command":"plannotator","timeout":345600}]});
fs.writeFileSync('$($geminiSettings.Replace('\','/'))', JSON.stringify(settings, null, 2) + '\n');
"@
                node -e $mergeScript
                Write-Host "Added plannotator hook to $geminiSettings"
            } else {
                Write-Host ""
                Write-Host "Add the following to your ~/.gemini/settings.json hooks:"
                Write-Host ""
                Write-Host '  "hooks": {'
                Write-Host '    "BeforeTool": [{'
                Write-Host '      "matcher": "exit_plan_mode",'
                Write-Host '      "hooks": [{"type": "command", "command": "plannotator", "timeout": 345600}]'
                Write-Host '    }]'
                Write-Host '  }'
            }
        }
    } else {
        @'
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
'@ | Set-Content -Path $geminiSettings
        Write-Host "Created Gemini settings at $geminiSettings"
    }

    # Gemini slash command TOMLs are copied from the sparse checkout
    # (apps/gemini/commands) in the git-gated skills/commands install above.
}

# The OpenCode section prints only when OpenCode was found, its stubs were
# already there, or the person opted out (the opt-out is reported honestly).
if ($opencodeAvailable -or $installOpencodeCommands -or $skipOpencodeResolved) {
Write-Host ""
Write-Host "=========================================="
Write-Host "  OPENCODE USERS"
Write-Host "=========================================="
Write-Host ""
if ($skipOpencodeResolved) {
    Write-Host "OpenCode: integration skipped ($skipOpencodeSource)."
    Write-Host "No command stubs were written and OpenCode's plugin cache was left alone."
    Write-Host "Re-run without the opt-out to install the command stubs."
} elseif ($skipSkillsResolved) {
    # The stubs ship in the skills checkout, so this run installed none.
    Write-Host "Add the plugin to your opencode.json:"
    Write-Host ""
    Write-Host '  "plugin": ["@plannotator/opencode@latest"]'
    Write-Host ""
    Write-Host "Skills were skipped ($skipSkillsSource), so no /plannotator-* command"
    Write-Host "stubs were installed. Re-run without the opt-out to add them."
} else {
    Write-Host "Add the plugin to your opencode.json:"
    Write-Host ""
    Write-Host '  "plugin": ["@plannotator/opencode@latest"]'
    Write-Host ""
    Write-Host "Then restart OpenCode (OpenCode 2: run opencode2 reload). The /plannotator-review, /plannotator-annotate, and /plannotator-last commands are ready!"
}
}
# Agent-specific closing sections print only for agents this run detected,
# reusing the detection the integration steps above already ran (Pi: `pi` on
# PATH, as Update-PiExtensionIfPresent checks; Kiro: $kiroAvailable; OpenCode:
# $opencodeAvailable; Claude Code: $claudeAvailable). A detected-but-skipped
# agent keeps its honest "detected, skipped" section. Output only: nothing
# here decides what installs.
$piDetected = [bool](Get-Command pi -ErrorAction SilentlyContinue)
if ($piDetected) {
    Write-Host ""
    Write-Host "=========================================="
    Write-Host "  PI USERS"
    Write-Host "=========================================="
    Write-Host ""
    Write-Host "Install the extension:"
    Write-Host ""
    Write-Host "  pi install npm:@plannotator/pi-extension"
    Write-Host ""
    Write-Host "Update it (pi install leaves an existing install as it is):"
    Write-Host ""
    Write-Host "  pi update npm:@plannotator/pi-extension"
}
# Oh My Pi (OMP): the step above installed or updated the extension; the
# section says what it did, and the command only when it could not.
$ompDetected = [bool](Get-Command omp -ErrorAction SilentlyContinue)
if ($ompDetected) {
    Write-Host ""
    Write-Host "=========================================="
    Write-Host "  OH MY PI (OMP) USERS"
    Write-Host "=========================================="
    Write-Host ""
    if ($script:ompExtensionState -in @("installed", "updated")) {
        Write-Host "The Plannotator extension is installed in OMP. Restart OMP (/restart in each open"
        Write-Host "session) to load it."
    } elseif ($script:ompExtensionState -in @("current", "pinned", "behind")) {
        Write-Host "The Plannotator extension is installed in OMP."
    } else {
        Write-Host "Install the Plannotator extension in OMP:"
        Write-Host ""
        if ($script:ompExtensionManual) { Write-Host "  $($script:ompExtensionManual)" } else { Write-Host "  omp plugin install @plannotator/pi-extension" }
        Write-Host ""
        Write-Host "Then restart OMP."
    }
    Write-Host ""
    Write-Host "Open reviews with /plannotator-review, /plannotator-annotate and /plannotator-last."
    Write-Host "Reviews opened that way can use Ask this session."
}
if ($kiroAvailable) {
    Write-Host ""
    Write-Host "=========================================="
    Write-Host "  KIRO CLI USERS"
    Write-Host "=========================================="
    Write-Host ""
    if ($skipKiroResolved) {
        Write-Host "Kiro was detected, but the integration was skipped ($skipKiroSource)."
        Write-Host "No files under $env:USERPROFILE\.kiro were written or removed. Re-run"
        Write-Host "without the opt-out to add Kiro skills."
    } elseif ($skipSkillsResolved) {
        Write-Host "Kiro was detected, but skills were skipped ($skipSkillsSource), so no"
        Write-Host "Kiro skills or agent were installed. Re-run without the opt-out to add them."
    } else {
        Write-Host "Kiro skills are installed to $env:USERPROFILE\.kiro\skills\"
        Write-Host "The Plannotator agent is installed to $env:USERPROFILE\.kiro\agents\plannotator.json"
        Write-Host "Launch it: kiro-cli chat --agent plannotator"
    }
}
# The Vibe section prints only when Vibe was detected; without a Vibe home
# the installer says nothing about Vibe at all.
if ($vibeAvailable) {
    Write-Host ""
    Write-Host "=========================================="
    Write-Host "  VIBE USERS"
    Write-Host "=========================================="
    Write-Host ""
    if ($skipVibeResolved) {
        Write-Host "Vibe was detected, but the integration was skipped ($skipVibeSource)."
        Write-Host "No files under $vibeHome were written or removed."
    } else {
        Write-Host "Vibe detected. The Windows installer writes nothing under $vibeHome."
        Write-Host "Vibe uses the shared review, annotate and /diagram skills from ~/.agents/skills"
        Write-Host "(/plannotator-last is not supported for Vibe on Windows yet). The"
        Write-Host "plan-review hook is macOS/Linux-only; see the manual setup instructions"
        Write-Host "printed above to wire plan review on a macOS/Linux box."
        Write-Host "Note: improve-context (plan-mode enrichment) is not wired for Vibe."
    }
}
# The Qwen Code section prints only when Qwen Code was detected.
if ($qwenAvailable) {
    Write-Host ""
    Write-Host "=========================================="
    Write-Host "  QWEN CODE USERS"
    Write-Host "=========================================="
    Write-Host ""
    if ($skipQwenResolved) {
        Write-Host "Qwen Code was detected, but the integration was skipped ($skipQwenSource)."
        Write-Host "No extension was installed or removed, and no files under $qwenDir were"
        Write-Host "written. Re-run without the opt-out to add plan review and the skills."
    } elseif ($skipSkillsResolved) {
        Write-Host "Qwen Code was detected, but skills were skipped ($skipSkillsSource). The"
        Write-Host "Qwen Code extension and skills come from the same download, so neither was"
        Write-Host "installed or changed. Re-run without the opt-out to add them."
    } elseif ($qwenTooOld) {
        Write-Host "Qwen Code $qwenVersion is older than $qwenMinVersion, the first release that runs"
        Write-Host "extension hooks, so nothing was installed for it. Update Qwen Code to use"
        Write-Host "plan review, then re-run this installer."
    } else {
        switch ($qwenExtensionState) {
            { $_ -in @("installed", "updated", "current") } {
                if ($qwenExtensionOff) {
                    Write-Host "The plannotator extension is turned off in Qwen Code (in some or all"
                    Write-Host "projects), and it stays off. Where it is off, plan review is off. To"
                    Write-Host "turn it on: qwen extensions enable plannotator"
                } else {
                    Write-Host "Plan review: when the agent calls exit_plan_mode, the plan opens in your"
                    Write-Host "browser. After you approve it there, Qwen Code asks you to confirm the plan"
                    Write-Host "once more in the terminal. Restart Qwen Code to load a new extension."
                }
                break
            }
            "linked" {
                Write-Host "The plannotator extension is linked from a local folder (qwen extensions"
                Write-Host "link), so this installer left it as it is."
                break
            }
            "foreign" {
                Write-Host "The plannotator extension was installed from $qwenExtensionSource,"
                Write-Host "not by this installer, so it was left as it is. To let this installer"
                Write-Host "manage it, run: qwen extensions uninstall plannotator"
                Write-Host "and re-run this installer."
                break
            }
            "no-cli" {
                Write-Host "The qwen command was not found, so the plan-review extension was not"
                Write-Host "installed. Put qwen on PATH and re-run this installer."
                break
            }
            "not-in-tag" {
                Write-Host "This release has no Qwen Code extension. Install a newer release for plan review."
                break
            }
            default {
                Write-Host "The plan-review extension could not be installed (see the message above)."
                Write-Host "Re-run this installer to try again."
            }
        }
        if ($qwenSkillsInstalled) {
            Write-Host ""
            Write-Host "Skills are installed to $qwenSkillsDir\:"
            Write-Host "  /plannotator-review, /plannotator-annotate, /plannotator-last"
        }
    }
}
# The Claude Code section prints only when Claude Code was found or its skills
# were already there. Otherwise a plain banner ends the run.
if ((-not $claudeAvailable) -and (-not $installClaudeSkills)) {
    Write-Host ""
    Write-Host "=========================================="
    Write-Host "  PLANNOTATOR INSTALLED"
    Write-Host "=========================================="
    Write-Host ""
    Write-Host "Install an app later? The next Plannotator update sets it up, or run this installer again."
} else {
Write-Host ""
Write-Host "=========================================="
if ($skipSkillsResolved) {
    # Never claim the /plannotator-* commands are ready when nothing was
    # installed - that false banner is exactly what the skills-checkout
    # guard exists to prevent.
    Write-Host "  CLAUDE CODE USERS: BINARY INSTALLED"
} else {
    Write-Host "  CLAUDE CODE USERS: YOU ARE ALL SET!"
}
Write-Host "=========================================="
Write-Host ""
switch ($claudePluginState) {
    "updated" {
        $to = if ($claudePluginVersion) { " to $claudePluginVersion" } else { "" }
        Write-Host "The Claude Code plugin was updated$to. Restart Claude Code to load it."
    }
    "current" {
        $at = if ($claudePluginVersion) { " ($claudePluginVersion)" } else { "" }
        Write-Host "The Claude Code plugin is up to date$at."
    }
    "no-marketplace" {
        Write-Host "Re-add the Claude Code plugin's marketplace: run these in a terminal, then restart Claude Code:"
        Write-ClaudePluginMarketplaceReadd
    }
    { $_ -in @("skipped", "failed", "manual") } {
        Write-Host "Update the Claude Code plugin: run these in a terminal, then restart Claude Code:"
        Write-ClaudePluginManualUpdate
    }
    default {
        Write-Host "Install the Claude Code plugin:"
        Write-Host "  /plugin marketplace add backnotprop/plannotator"
        Write-Host "  /plugin install plannotator@plannotator"
        Write-Host ""
        Write-Host "Updating the plugin? Run these in a terminal, then restart Claude Code:"
        Write-ClaudePluginManualUpdate
    }
}
Write-Host ""
if ($skipSkillsResolved) {
    Write-Host "Skills were skipped ($skipSkillsSource), so the /plannotator-review,"
    Write-Host "/plannotator-annotate, and /plannotator-last commands are NOT installed."
    Write-Host "Re-run the installer without the opt-out to add them."
} else {
    Write-Host "The /plannotator-review, /plannotator-annotate, and /plannotator-last commands are ready to use after you restart Claude Code!"
}
}

if ((-not $skipSkillsResolved) -and ($extrasChoice -ne "yes")) {
    Write-Host ""
    Write-Host "Optional skills (compound planning, setup-goal, visual explainer):"
    Write-Host "  npx skills add backnotprop/plannotator/apps/skills/extra --global"
}

# True when Claude Code settings file $File has its own plan-review hook: a
# PermissionRequest entry whose matcher covers ExitPlanMode with a command whose
# program is plannotator (any folder, any arguments). A command that only names
# plannotator in a path or argument is someone else's hook. Missing, unreadable
# or malformed settings never match. install.sh (manual_plan_hook_present) and
# install.cmd apply the same rule.
function Test-ManualPlanHook {
    param([string]$File)
    $object = [System.Management.Automation.PSCustomObject]
    try {
        $settings = Get-Content -LiteralPath $File -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
        if ($settings -isnot $object -or $settings.hooks -isnot $object) { return $false }
        foreach ($entry in @($settings.hooks.PermissionRequest)) {
            if ($entry -isnot $object) { continue }
            $matcher = [string]$entry.matcher
            if ($matcher -eq '' -or $matcher -eq '*') { $covers = $true }
            elseif ($matcher -cmatch '^[A-Za-z0-9_|]+$') { $covers = @($matcher -split '\|') -ccontains 'ExitPlanMode' }
            else { try { $covers = 'ExitPlanMode' -cmatch $matcher } catch { $covers = $false } }
            if (-not $covers) { continue }
            foreach ($hook in @($entry.hooks)) {
                if ($hook -isnot $object -or $hook.command -isnot [string]) { continue }
                $command = $hook.command -replace '^\s*([A-Za-z_][A-Za-z0-9_]*=[^\s"'']*\s+)*', ''
                if ($command -match '^(["''])(.*?)\1') { $program = $Matches[2] } else { $program = ($command -split '[\s;&|<>]', 2)[0] }
                $program = ($program -split '[\\/]')[-1]
                if ($program -in @('plannotator', 'plannotator.exe')) { return $true }
            }
        }
        return $false
    } catch { return $false }
}

# Warn when the plugin's plan-review hook and a manual one in settings.json
# would both run on each plan review. Manual-only users have no overlap.
$claudeSettings = if ($env:CLAUDE_CONFIG_DIR) { "$env:CLAUDE_CONFIG_DIR\settings.json" } else { "$env:USERPROFILE\.claude\settings.json" }
if ((Test-Path $pluginHooks) -and (Test-ManualPlanHook $claudeSettings)) {
    Write-Host ""
    Write-Host "!!! WARNING: DUPLICATE HOOK DETECTED !!!"
    Write-Host ""
    Write-Host "  plannotator was found in your settings.json hooks:"
    Write-Host "  $claudeSettings"
    Write-Host ""
    Write-Host "  This will cause plannotator to run TWICE on each plan review."
    Write-Host "  Remove the plannotator hook from settings.json and rely on the"
    Write-Host "  plugin instead (installed automatically via marketplace)."
    Write-Host ""
    Write-Host "!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!"
}

# The full install completed: remember its command-line switches for auto-update.
Write-InstallFlags

# When Claude Code sessions that are open right now cannot load the plugin by
# themselves: one Windows notification and the plugin-update page on
# plannotator.ai in the default browser (same rule and URL as install.sh's
# notify_claude_plugin_reload): updated from a plugin older than 0.28.52, the
# first release whose mod reloads itself (#2356), state=reload; or not updated
# (manual / failed / no-marketplace) while older than this release,
# state=manual. Never on a fresh install, a skipped or current plugin, with no
# live Claude Code session (sessions\<pid>.json), in CI, over SSH, in a
# non-interactive session or under PLANNOTATOR_TEST_SANDBOX. Opt out with
# PLANNOTATOR_INSTALL_NOTIFY=0; PLANNOTATOR_BROWSER is honored for the page (a
# "none" value opens none). The toast is shown by Windows PowerShell
# (powershell.exe; PowerShell 7 has no WinRT types), time-bounded; nothing here
# fails the install.
function Get-ClaudePluginReloadAlert {
    param([string]$State, [string]$From, [string]$To, [string]$Tag)
    if ($env:PLANNOTATOR_INSTALL_NOTIFY -match '^(0|false|no|off|disabled)$') { return $null }
    if ($env:PLANNOTATOR_TEST_SANDBOX -or $env:CI -or $env:SSH_CONNECTION -or $env:SSH_CLIENT -or $env:SSH_TTY) { return $null }
    if (-not [Environment]::UserInteractive) { return $null }
    $plain = { param($v) if ([string]$v -match '^v?(\d+)\.(\d+)\.(\d+)$') { "$($Matches[1]).$($Matches[2]).$($Matches[3])" } else { "" } }
    $have = & $plain $From
    if (-not $have) { return $null }
    $tagPlain = & $plain $Tag
    if ($State -eq "updated") {
        if ([version]$have -ge [version]"0.28.52") { return $null }
        $kind = "reload"
        $to = & $plain $To
        if (-not $to) { $to = $tagPlain }
        $alert = @{ Title = "Plannotator updated its Claude Code plugin"; Body = "Type /reload-plugins in each open Claude Code session to load it." }
    } elseif ($State -in @("manual", "failed", "no-marketplace")) {
        if (-not $tagPlain -or [version]$have -ge [version]$tagPlain) { return $null }
        $kind = "manual"
        $to = $tagPlain
        $alert = @{ Title = "Plannotator could not update its Claude Code plugin"; Body = "See Settings > Agents in the Plannotator Inbox for the two commands to run." }
    } else {
        return $null
    }
    $sessions = if ($env:CLAUDE_CONFIG_DIR) { Join-Path $env:CLAUDE_CONFIG_DIR "sessions" } else { Join-Path $env:USERPROFILE ".claude\sessions" }
    if (-not (Test-Path -LiteralPath $sessions -PathType Container)) { return $null }
    $open = $false
    foreach ($f in @(Get-ChildItem -LiteralPath $sessions -Filter "*.json" -File -ErrorAction SilentlyContinue)) {
        if ($f.BaseName -match '^\d+$' -and (Get-Process -Id ([int]$f.BaseName) -ErrorAction SilentlyContinue)) { $open = $true; break }
    }
    if (-not $open) { return $null }
    $alert.Url = "https://plannotator.ai/plugin-update?state=$kind&from=$have" + $(if ($to) { "&to=$to" } else { "" })
    return $alert
}

function Show-ClaudePluginReloadAlert {
    param($Alert)
    if ($null -eq $Alert) { return }
    $ps = Get-Command powershell.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($ps) {
        $t = $Alert.Title -replace "'", "''"
        $b = $Alert.Body -replace "'", "''"
        $toast = "`$m = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]; " +
            "`$x = `$m::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02); " +
            "`$n = `$x.GetElementsByTagName('text'); " +
            "`$null = `$n.Item(0).AppendChild(`$x.CreateTextNode('$t')); " +
            "`$null = `$n.Item(1).AppendChild(`$x.CreateTextNode('$b')); " +
            "`$m::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe').Show([Windows.UI.Notifications.ToastNotification]::new(`$x))"
        $info = New-Object System.Diagnostics.ProcessStartInfo
        $info.FileName = $ps.Source
        $info.Arguments = "-NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand " + [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($toast))
        $info.UseShellExecute = $false
        $info.CreateNoWindow = $true
        try {
            $p = [System.Diagnostics.Process]::Start($info)
            if (-not $p.WaitForExit(10000)) { try { $p.Kill() } catch { } }
        } catch { }
    }
    $browser = [string]$env:PLANNOTATOR_BROWSER
    if ($browser.Trim().ToLowerInvariant() -in @("none", "false", "0", "off", "no", "true", "1", ":")) { return }
    try {
        if ($browser) { Start-Process -FilePath $browser -ArgumentList $Alert.Url -ErrorAction Stop }
        else { Start-Process -FilePath $Alert.Url -ErrorAction Stop }
    } catch { }
}
try { Show-ClaudePluginReloadAlert (Get-ClaudePluginReloadAlert -State $claudePluginState -From $claudePluginFromVersion -To $claudePluginVersion -Tag $latestTag) } catch { }
