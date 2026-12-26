# Runs install.ps1 or install.cmd end to end on Windows through the scenarios
# that decide which files the installers write, and checks the file tree after
# each run. windows.yml's install-scenarios-windows job runs it, once per
# installer:
#   pwsh -File scripts/windows-install-scenarios.ps1 -Installer install.ps1
#   pwsh -File scripts/windows-install-scenarios.ps1 -Installer install.cmd
#
# Every run gets a profile of its own under a temporary folder (USERPROFILE,
# HOME, LOCALAPPDATA, APPDATA, TEMP) and a PATH of system folders only, plus
# git (except in the no-git scenario) and a folder of stub app commands, so the
# runner's own profile and tools take no part. The binary is the pinned release
# asset, downloaded by the installer as in windows.yml's other installer jobs.
# The skills checkout comes from this commit: git's url.<local>.insteadOf sends
# the installers' `git clone https://github.com/backnotprop/plannotator.git` to
# a local repository holding this commit's apps/ folders, tagged with the
# pinned version, and GIT_ALLOW_PROTOCOL=file keeps git off the network.
#
# The installers write the user PATH (HKCU\Environment) when their folder is
# not on it; this script puts the user PATH back as it was when it ends.
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet("install.ps1", "install.cmd")]
    [string]$Installer,
    [string]$Version = "v0.17.1"
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
$PSNativeCommandUseErrorActionPreference = $false

$repoRoot = Split-Path -Parent $PSScriptRoot
$installerPath = Join-Path $PSScriptRoot $Installer
$tempBase = if ($env:RUNNER_TEMP) { $env:RUNNER_TEMP } else { [System.IO.Path]::GetTempPath() }
$work = Join-Path $tempBase ("pln-install-scenarios-" + [System.Guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Force -Path $work | Out-Null

$git = (Get-Command git.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$gitDir = Split-Path -Parent $git
$pwshExe = (Get-Process -Id $PID).Path
$cmdExe = Join-Path $env:SystemRoot "System32\cmd.exe"
$baseDirs = @(
    (Join-Path $env:SystemRoot "System32"),
    $env:SystemRoot,
    (Join-Path $env:SystemRoot "System32\Wbem"),
    (Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0")
)
# Every command an installer looks for to detect an app (install.ps1 1418-1518,
# install.cmd 1146-1299). None may be on the sandbox PATH unless a scenario
# puts a stub there.
$appCommands = @("claude", "codex", "kiro-cli", "qwen", "zcode", "opencode", "opencode2", "pi", "omp",
    "gemini", "vibe", "dsh", "copilot", "amp", "cline", "cursor-agent", "atomcode")
# Files PowerShell itself writes under LOCALAPPDATA / APPDATA when it starts
# (module analysis cache, startup profile data): not the installer's.
$hostNoise = @("AppData\Local\Microsoft\", "AppData\Roaming\Microsoft\")
$ownPrefixes = if ($Installer -eq "install.ps1") {
    @("AppData\Local\plannotator\", ".plannotator\")
} else {
    @(".local\bin\plannotator.exe", ".plannotator\")
}
$binaryRel = if ($Installer -eq "install.ps1") { "AppData\Local\plannotator\plannotator.exe" } else { ".local\bin\plannotator.exe" }
$skillNames = @("plannotator-review", "plannotator-annotate", "plannotator-last", "plannotator-inbox", "plannotator", "diagram")
$failures = New-Object System.Collections.Generic.List[string]

function Invoke-Checked {
    param([string]$Exe, [string[]]$Arguments)
    # git reports progress on stderr: only the exit code decides.
    $ErrorActionPreference = "Continue"
    $out = & $Exe @Arguments 2>&1 | ForEach-Object { "$_" }
    if ($LASTEXITCODE -ne 0) {
        throw "$Exe $($Arguments -join ' ') exited $LASTEXITCODE`n$($out -join "`n")"
    }
}

# This commit's skill and command sources, committed to a local repository and
# tagged $Version, so the installers' clone of that tag gets them.
function New-SkillsFixture {
    $dir = Join-Path $work "skills-fixture"
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    foreach ($rel in @("apps\skills", "apps\kiro-cli", "apps\vibe", "apps\opencode-plugin\commands", "apps\gemini\commands", "apps\qwen-code", "apps\zcode")) {
        $src = Join-Path $repoRoot $rel
        if (-not (Test-Path -LiteralPath $src)) { throw "skills fixture: $src is missing" }
        $dest = Join-Path $dir $rel
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $dest) | Out-Null
        Copy-Item -Recurse -Force -LiteralPath $src -Destination $dest
    }
    Invoke-Checked $git @("-C", $dir, "init", "-q")
    Invoke-Checked $git @("-C", $dir, "config", "uploadpack.allowFilter", "true")
    Invoke-Checked $git @("-C", $dir, "add", "-A")
    Invoke-Checked $git @("-C", $dir, "-c", "user.name=CI", "-c", "user.email=ci@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "skills fixture")
    Invoke-Checked $git @("-C", $dir, "tag", $Version)
    return $dir
}

function New-Sandbox([string]$Name) {
    $root = Join-Path $work ($Installer.Replace(".", "-") + "-" + $Name)
    $s = [pscustomobject]@{
        Name = $Name
        Home = Join-Path $root "home"
        Tmp  = Join-Path $root "tmp"
        Bin  = Join-Path $root "bin"
        Cwd  = Join-Path $root "cwd"
    }
    foreach ($d in @($s.Home, (Join-Path $s.Home "AppData\Local"), (Join-Path $s.Home "AppData\Roaming"), $s.Tmp, $s.Bin, $s.Cwd)) {
        New-Item -ItemType Directory -Force -Path $d | Out-Null
    }
    return $s
}

function Set-HomeFile($Sandbox, [string]$Rel, [string]$Text) {
    $p = Join-Path $Sandbox.Home $Rel
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $p) | Out-Null
    [System.IO.File]::WriteAllText($p, $Text)
}

function Get-SandboxPath($Sandbox, [switch]$NoGit) {
    $dirs = @($Sandbox.Bin) + $baseDirs
    if (-not $NoGit) { $dirs += $gitDir }
    return $dirs
}

# A command found in one of $Dirs the way cmd.exe's `where` or PowerShell's
# Get-Command would find it, or $null.
function Find-Command([string[]]$Dirs, [string]$Name) {
    foreach ($d in $Dirs) {
        foreach ($ext in @("", ".exe", ".cmd", ".bat", ".com", ".ps1")) {
            $p = Join-Path $d ($Name + $ext)
            if (Test-Path -LiteralPath $p -PathType Leaf) { return $p }
        }
    }
    return $null
}

# Runs the installer in the sandbox. Returns @{ Code; Output }.
function Invoke-Installer($Sandbox, [string[]]$Extra = @(), [switch]$NoGit) {
    $dirs = Get-SandboxPath $Sandbox -NoGit:$NoGit
    $vars = @{
        USERPROFILE = $Sandbox.Home
        HOME = $Sandbox.Home
        LOCALAPPDATA = Join-Path $Sandbox.Home "AppData\Local"
        APPDATA = Join-Path $Sandbox.Home "AppData\Roaming"
        TEMP = $Sandbox.Tmp
        TMP = $Sandbox.Tmp
        PATH = $dirs -join ";"
        PLANNOTATOR_TEST_SANDBOX = "1"
        PLANNOTATOR_BROWSER = "$env:SystemRoot\System32\whoami.exe"
        PLANNOTATOR_INSTALL_NOTIFY = "0"
        GIT_CONFIG_COUNT = "1"
        GIT_CONFIG_KEY_0 = "url.$script:fixtureUrl.insteadOf"
        GIT_CONFIG_VALUE_0 = "https://github.com/backnotprop/plannotator.git"
        GIT_ALLOW_PROTOCOL = "file"
        GIT_TERMINAL_PROMPT = "0"
    }
    $clear = @("CLAUDE_CONFIG_DIR", "CODEX_HOME", "VIBE_HOME", "QWEN_HOME", "ZCODE_HOME", "XDG_DATA_HOME",
        "XDG_CACHE_HOME", "XDG_CONFIG_HOME", "GITHUB_TOKEN", "GH_TOKEN") +
        @(Get-ChildItem env: | Where-Object { $_.Name -like "PLANNOTATOR_*" -and -not $vars.ContainsKey($_.Name) } | ForEach-Object { $_.Name })
    foreach ($n in $clear) { $vars[$n] = $null }

    $saved = @{}
    foreach ($n in $vars.Keys) { $saved[$n] = [Environment]::GetEnvironmentVariable($n) }
    Push-Location -LiteralPath $Sandbox.Cwd
    try {
        foreach ($n in $vars.Keys) { [Environment]::SetEnvironmentVariable($n, $vars[$n]) }
        # Only the exit code decides: the installers print to stderr too.
        $ErrorActionPreference = "Continue"
        if ($Installer -eq "install.ps1") {
            $out = & $pwshExe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $installerPath $Version -SkipAttestation @Extra 2>&1 | ForEach-Object { "$_" }
        } else {
            $out = & $cmdExe /d /c $installerPath $Version --skip-attestation @Extra 2>&1 | ForEach-Object { "$_" }
        }
        $code = $LASTEXITCODE
    } finally {
        foreach ($n in $saved.Keys) { [Environment]::SetEnvironmentVariable($n, $saved[$n]) }
        Pop-Location
    }
    return @{ Code = $code; Output = @($out) }
}

# Every file and folder under the sandbox profile, relative, folders ending in \.
function Get-Tree($Sandbox) {
    $root = $Sandbox.Home
    return @(Get-ChildItem -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue | ForEach-Object {
        $rel = $_.FullName.Substring($root.Length + 1)
        if ($_.PSIsContainer) { "$rel\" } else { $rel }
    } | Where-Object {
        $e = $_
        -not ($hostNoise | Where-Object { $e.StartsWith($_, [System.StringComparison]::OrdinalIgnoreCase) })
    } | Sort-Object)
}

function Read-Normalized([string]$Path) {
    return ([System.IO.File]::ReadAllText($Path)) -replace "`r`n", "`n"
}

# One scenario: its checks run in $Body with $ctx (installer/scenario), $sb (the
# sandbox) and $run (the installer's result, once run). A failed check throws;
# the failure, the installer's output and the tree are printed, and the other
# scenarios still run.
function Invoke-Scenario([string]$Title, [scriptblock]$Body) {
    $script:ctx = "[$Installer] $Title"
    $script:sb = $null
    $script:run = $null
    Write-Host "::group::$script:ctx"
    try {
        & $Body
        Write-Host "PASS $script:ctx"
    } catch {
        $msg = "FAIL $script:ctx`: $($_.Exception.Message)"
        $failures.Add($msg)
        Write-Host $msg
        if ($script:sb) { Write-Host "--- tree of $($script:sb.Home) ---"; Get-Tree $script:sb | ForEach-Object { Write-Host "  $_" } }
    } finally {
        Write-Host "::endgroup::"
    }
}

function Start-Run([string[]]$Extra = @(), [switch]$NoGit) {
    $script:run = Invoke-Installer $script:sb -Extra $Extra -NoGit:$NoGit
    Write-Host ($script:run.Output -join "`n")
    Write-Host "--- exit $($script:run.Code); tree:"
    Get-Tree $script:sb | ForEach-Object { Write-Host "  $_" }
}

function Assert-Exit0 {
    if ($script:run.Code -ne 0) { throw "the installer exited $($script:run.Code), expected 0" }
}

function Assert-Exists([string]$Rel) {
    if (-not (Test-Path -LiteralPath (Join-Path $script:sb.Home $Rel))) { throw "missing: $Rel" }
}

function Assert-Missing([string]$Rel) {
    if (Test-Path -LiteralPath (Join-Path $script:sb.Home $Rel)) { throw "unexpected: $Rel exists" }
}

function Assert-Text([string]$Rel, [string]$Expected) {
    Assert-Exists $Rel
    $got = Read-Normalized (Join-Path $script:sb.Home $Rel)
    if ($got -cne ($Expected -replace "`r`n", "`n")) { throw "$Rel changed: expected '$Expected', found '$got'" }
}

function Assert-SameAsFixture([string]$Rel, [string]$FixtureRel) {
    Assert-Exists $Rel
    if ((Read-Normalized (Join-Path $script:sb.Home $Rel)) -cne (Read-Normalized (Join-Path $script:fixture $FixtureRel))) {
        throw "$Rel is not this commit's $FixtureRel"
    }
}

# Nothing outside Plannotator's own files and $Also (path prefixes; a folder
# prefix ends in \). The pre-made AppData folders and the folders on the way to
# an allowed path are allowed.
function Assert-OnlyUnder([string[]]$Also = @()) {
    $allowed = $ownPrefixes + $Also
    $premade = @("AppData\", "AppData\Local\", "AppData\Roaming\")
    $bad = @(Get-Tree $script:sb | Where-Object {
        $e = $_
        if ($premade -contains $e) { return $false }
        foreach ($p in $allowed) {
            if ($e.StartsWith($p, [System.StringComparison]::OrdinalIgnoreCase)) { return $false }
            if ($e.EndsWith("\") -and $p.StartsWith($e, [System.StringComparison]::OrdinalIgnoreCase)) { return $false }
        }
        return $true
    })
    if ($bad.Count -gt 0) { throw "unexpected paths outside $($allowed -join ', '):`n  $($bad -join "`n  ")" }
}

function Assert-Binary {
    Assert-Exists $binaryRel
    $len = (Get-Item -LiteralPath (Join-Path $script:sb.Home $binaryRel)).Length
    if ($len -lt 1MB) { throw "$binaryRel is $len bytes: not the downloaded release binary" }
}

function Get-InstallFlags {
    $p = Join-Path $script:sb.Home ".plannotator\install-flags.json"
    if (-not (Test-Path -LiteralPath $p)) { throw "missing: .plannotator\install-flags.json" }
    return (@((Get-Content -Raw -LiteralPath $p | ConvertFrom-Json).flags) -join ",")
}

function Assert-Skills([string]$Dir) {
    foreach ($s in $skillNames) { Assert-Exists "$Dir\$s\SKILL.md" }
}

$savedUserPath = [Environment]::GetEnvironmentVariable("Path", "User")
try {
    $script:fixture = New-SkillsFixture
    $script:fixtureUrl = "file:///" + ($script:fixture -replace "\\", "/")

    # The sandbox PATH must not already detect an app, or hold git when a
    # scenario says there is none; and the redirected clone must work.
    $plainDirs = @($baseDirs) + $gitDir
    foreach ($name in $appCommands) {
        $found = Find-Command $plainDirs $name
        if ($found) { throw "the sandbox PATH already has $name ($found): an app would be detected in every scenario" }
    }
    $noGitFound = Find-Command $baseDirs "git"
    if ($noGitFound) { throw "the no-git PATH still has git ($noGitFound)" }
    $probe = New-Sandbox "clone-probe"
    $saved = @{}
    $probeVars = @{ GIT_CONFIG_COUNT = "1"; GIT_CONFIG_KEY_0 = "url.$script:fixtureUrl.insteadOf"; GIT_CONFIG_VALUE_0 = "https://github.com/backnotprop/plannotator.git"; GIT_ALLOW_PROTOCOL = "file"; GIT_TERMINAL_PROMPT = "0" }
    foreach ($n in $probeVars.Keys) { $saved[$n] = [Environment]::GetEnvironmentVariable($n); [Environment]::SetEnvironmentVariable($n, $probeVars[$n]) }
    try {
        Invoke-Checked $git @("clone", "-q", "--depth", "1", "--filter=blob:none", "--sparse", "https://github.com/backnotprop/plannotator.git", "--branch", $Version, (Join-Path $probe.Tmp "repo"))
    } finally {
        foreach ($n in $saved.Keys) { [Environment]::SetEnvironmentVariable($n, $saved[$n]) }
    }

    # 1. Fresh install, no app: the binary and Plannotator's own files only.
    $freshTree = $null
    $freshFlags = $null
    Invoke-Scenario "1 fresh install" {
        $script:sb = New-Sandbox "fresh"
        Start-Run
        Assert-Exit0
        Assert-Binary
        Assert-OnlyUnder
        $flags = Get-InstallFlags
        if ($flags -ne "skip-attestation") { throw "install-flags.json flags are [$flags], expected [skip-attestation]" }
        $script:freshTree = @(Get-Tree $script:sb)
        $script:freshFlags = $flags
    }

    # 2. Update over an install with vendor\agent-terminal: only that folder goes.
    Invoke-Scenario "2 update removes only vendor\agent-terminal" {
        $script:sb = New-Sandbox "update"
        $keep = [ordered]@{
            ".plannotator\vendor\keep-me\file.txt" = "keep"
            ".plannotator\config.json" = "{}"
            ".plannotator\history\project\plan.md" = "# an old plan"
            ".plannotator\sessions\1234.json" = "{}"
            ".plannotator\install-prefs" = "extras=no`nmodel_invocable=none`n"
            ".plannotator\migrations\2026-06-extras-default-install-removed" = ""
        }
        foreach ($k in $keep.Keys) { Set-HomeFile $script:sb $k $keep[$k] }
        Set-HomeFile $script:sb ".plannotator\install-flags.json" '{"v":1,"flags":[]}'
        Set-HomeFile $script:sb $binaryRel "old binary"
        Set-HomeFile $script:sb ".plannotator\vendor\agent-terminal\agent-terminal.exe" "old runtime"
        Set-HomeFile $script:sb ".plannotator\vendor\agent-terminal\lib\index.js" "old runtime"
        Start-Run
        Assert-Exit0
        Assert-Missing ".plannotator\vendor\agent-terminal"
        Assert-Exists ".plannotator\vendor\"
        foreach ($k in $keep.Keys) { Assert-Text $k $keep[$k] }
        Assert-Exists ".plannotator\install-flags.json"
        Assert-Binary
        Assert-OnlyUnder
    }

    # 3. The old agent-terminal flags are accepted and change nothing.
    $oldFlags = if ($Installer -eq "install.ps1") { @("-SkipAgentTerminal") } else { @("--skip-agent-terminal", "--skip-agent-terminal-install", "--with-agent-terminal", "--without-agent-terminal") }
    Invoke-Scenario "3 old flag $($oldFlags -join ' ')" {
        $script:sb = New-Sandbox "old-flag"
        Start-Run -Extra $oldFlags
        Assert-Exit0
        Assert-Binary
        if ($null -eq $script:freshTree) { throw "scenario 1 did not finish, so there is no result to compare with" }
        $diff = @(Compare-Object -ReferenceObject $script:freshTree -DifferenceObject @(Get-Tree $script:sb) | ForEach-Object {
            if ($_.SideIndicator -eq "=>") { "only with the flag: $($_.InputObject)" } else { "only without it: $($_.InputObject)" }
        })
        if ($diff.Count -gt 0) { throw "the tree differs from scenario 1:`n  $($diff -join "`n  ")" }
        $flags = Get-InstallFlags
        if ($flags -ne $script:freshFlags) { throw "install-flags.json flags are [$flags], scenario 1 wrote [$($script:freshFlags)]" }
    }

    # 4. No app and no git: still succeeds, nothing but Plannotator's own files.
    Invoke-Scenario "4 no app, no git" {
        $script:sb = New-Sandbox "no-git"
        Start-Run -NoGit
        Assert-Exit0
        Assert-Binary
        Assert-OnlyUnder
        Assert-Exists ".plannotator\install-flags.json"
    }

    # 5. Only Claude Code (its config folder holds more than skills\: install.ps1
    # Test-DirHasOtherThan at 1484, install.cmd :DirHasOtherThan at 1246).
    Invoke-Scenario "5 only Claude Code" {
        $script:sb = New-Sandbox "claude-only"
        Set-HomeFile $script:sb ".claude\settings.json" "{}"
        Start-Run
        Assert-Exit0
        Assert-Binary
        Assert-Skills ".claude\skills"
        Assert-SameAsFixture ".claude\skills\plannotator-review\SKILL.md" "apps\skills\claude\plannotator-review\SKILL.md"
        Assert-SameAsFixture ".claude\skills\plannotator\SKILL.md" "apps\skills\core\plannotator\SKILL.md"
        foreach ($p in @(".agents", ".config\opencode", ".local\share\opencode", ".cache\opencode")) { Assert-Missing $p }
        Assert-OnlyUnder @(".claude\")
    }

    # 6. Apps found by their command alone: a stub <name>.cmd on PATH (install.ps1
    # 1516-1518, install.cmd 1294-1299), each name on its own.
    foreach ($app in @(@("dsh", "DSH"), @("copilot", "Copilot CLI"), @("amp", "Amp"), @("cline", "Cline"), @("cursor-agent", "Cursor"), @("atomcode", "AtomCode"))) {
        $name = $app[0]
        $label = $app[1]
        Invoke-Scenario "6 only $name.cmd on PATH" {
            $script:sb = New-Sandbox "cmd-$name"
            [System.IO.File]::WriteAllText((Join-Path $script:sb.Bin "$name.cmd"), "@echo off`r`nexit /b 0`r`n")
            Start-Run
            Assert-Exit0
            Assert-Binary
            Assert-Skills ".agents\skills"
            Assert-SameAsFixture ".agents\skills\plannotator-review\SKILL.md" "apps\skills\core\plannotator-review\SKILL.md"
            if (-not ($script:run.Output | Where-Object { $_ -like "*Installed shared agent skills to*(for $label)*" })) {
                throw "the output does not say the shared skills were installed for $label"
            }
            foreach ($p in @(".claude", ".config\opencode", ".local\share\opencode", ".cache\opencode")) { Assert-Missing $p }
            Assert-OnlyUnder @(".agents\")
        }
    }

    # 7. An old install whose apps are gone: Plannotator's copies are updated,
    # everything else is kept. Only folders the installers keep updating are
    # seeded (Claude's and ~/.agents skills, OpenCode's commands); a leftover
    # ~/.gemini or ~/.kiro is the app itself to the installers.
    Invoke-Scenario "7 old install, apps gone" {
        $script:sb = New-Sandbox "apps-gone"
        $mine = [ordered]@{
            ".claude\skills\my-own-skill\SKILL.md" = "mine"
            ".agents\skills\my-agents-skill\SKILL.md" = "mine"
            ".config\opencode\commands\my-command.md" = "mine"
            ".plannotator\history\project\plan.md" = "# an old plan"
        }
        foreach ($k in $mine.Keys) { Set-HomeFile $script:sb $k $mine[$k] }
        Set-HomeFile $script:sb ".claude\skills\plannotator-review\SKILL.md" "old copy"
        Set-HomeFile $script:sb ".agents\skills\plannotator-annotate\SKILL.md" "old copy"
        Set-HomeFile $script:sb ".config\opencode\commands\plannotator-review.md" "old copy"
        Start-Run
        Assert-Exit0
        Assert-Binary
        foreach ($k in $mine.Keys) { Assert-Text $k $mine[$k] }
        Assert-SameAsFixture ".claude\skills\plannotator-review\SKILL.md" "apps\skills\claude\plannotator-review\SKILL.md"
        Assert-SameAsFixture ".agents\skills\plannotator-annotate\SKILL.md" "apps\skills\core\plannotator-annotate\SKILL.md"
        Assert-SameAsFixture ".config\opencode\commands\plannotator-review.md" "apps\opencode-plugin\commands\plannotator-review.md"
        Assert-Skills ".claude\skills"
        Assert-Skills ".agents\skills"
        Assert-Exists ".config\opencode\commands\plannotator-annotate.md"
        Assert-OnlyUnder @(".claude\", ".agents\", ".config\opencode\")
    }

    # 8. install.ps1 over a copy install.cmd put in .local\bin: the old copy goes
    # only once the new binary is in place, so a failed download leaves it working.
    if ($Installer -eq "install.ps1") {
        $oldCopy = ".local\bin\plannotator.exe"
        Invoke-Scenario "8 a failed download keeps the copy in .local\bin" {
            $script:sb = New-Sandbox "old-copy-kept"
            Set-HomeFile $script:sb $oldCopy "old binary"
            $realVersion = $script:Version
            try {
                $script:Version = "v0.0.1-no-such-release"
                Start-Run
            } finally {
                $script:Version = $realVersion
            }
            if ($script:run.Code -eq 0) { throw "the installer exited 0 for a release that does not exist" }
            Assert-Text $oldCopy "old binary"
        }
        Invoke-Scenario "8 an install that works removes the copy in .local\bin" {
            $script:sb = New-Sandbox "old-copy-gone"
            Set-HomeFile $script:sb $oldCopy "old binary"
            Start-Run
            Assert-Exit0
            Assert-Binary
            Assert-Missing $oldCopy
        }
    }
} finally {
    [Environment]::SetEnvironmentVariable("Path", $savedUserPath, "User")
}

Write-Host ""
if ($failures.Count -gt 0) {
    Write-Host "$($failures.Count) scenario(s) failed for ${Installer}:"
    $failures | ForEach-Object { Write-Host "  $_" }
    exit 1
}
Write-Host "Every scenario passed for $Installer."
