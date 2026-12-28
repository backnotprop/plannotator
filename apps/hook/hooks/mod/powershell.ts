/**
 * Windows PowerShell 5.1 as the mod's shell on Windows. It ships with every
 * Windows 10 and 11, so the mod needs nothing else installed. Each POSIX script
 * has a PowerShell twin here with the same arguments, output and exit codes.
 *
 * - The script travels as `-EncodedCommand` (UTF-16, base64): nothing is ever
 *   parsed off a command line, and the execution policy does not apply.
 * - Each argument travels inside it as base64 too, decoded into `$argv`.
 *   Base64 holds no quote, so no argument can end a string early; escaping
 *   `'` would not be enough, since PowerShell also reads `‘ ’ ‚ ‛` as single
 *   quotes.
 * - Output lines end in `\n` alone (`Write-Line`), as the POSIX scripts' do:
 *   the readers split on `\n` and match whole lines.
 * - A pid is a Windows pid, which `Get-Process` and `Stop-Process` take.
 *
 * The scripts are terse on purpose. Each one travels whole on every call, as
 * UTF-16 in base64, so each character costs about 2.7 on the command line,
 * which Windows caps at 32,767 characters. The launch script alone is about
 * 3,000 characters, or 8,000 encoded. So the explanations live in these
 * TypeScript comments, and none sit inside the PowerShell text.
 *
 * The names below (`settled`, `feedback.md`, the debug log's size cap) are
 * launch.ts's; this file imports nothing from it, and powershell.test.ts
 * keeps the two in step.
 */

import type { ModShell, ShellScriptId } from './shell'

/** Runs before every script: stop on errors, UTF-8 output, and the helpers the scripts share. */
const PRELUDE = String.raw`$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
function Write-Line([string]$text) { [Console]::Out.Write($text + [char]10) }
function Join-Child([string]$dir, [string]$name) { [IO.Path]::Combine($dir, $name) }
function Read-Argument([string]$encoded) { [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($encoded)) }
`

const SCRIPTS: Record<ShellScriptId, string> = {
  /** Polls every 100 ms, up to `argv[0]` times, for any of the other paths; exit 0 when one appears, 1 on timeout. */
  wait: String.raw`$tries = [int]$argv[0]
$paths = @($argv | Select-Object -Skip 1)
for ($i = 0; $i -lt $tries; $i++) {
  foreach ($path in $paths) {
    if (Test-Path -LiteralPath $path) { exit 0 }
  }
  Start-Sleep -Milliseconds 100
}
exit 1`,

  /**
   * Starts the CLI detached and returns at once. The CLI runs under a hidden
   * watcher process (`Start-Process`), which puts its streams on the launch
   * directory's files, writes its pid, waits for it, and writes its exit code
   * (127 when it never started) through `exit.tmp` so the `exit` file appears
   * whole. A bare CLI name is looked up as an .exe on `PATH` only: given a
   * bare name, `Process.Start` would also search the session's folder first,
   * so a `plannotator.exe` in a cloned repository would run.
   * `Quote-Argument` quotes each CLI argument the way the Windows
   * command-line parser reads it back; `Write-Value` writes each of the
   * watcher's inputs into its script as base64, decoded where it is read.
   */
  launch: String.raw`function Quote-Argument([string]$text) {
  if ($text -ne '' -and $text -notmatch '[\s"]') { return $text }
  $quoted = '"'
  $slashes = 0
  foreach ($char in $text.ToCharArray()) {
    if ($char -eq '\') {
      $slashes++
      continue
    }
    if ($char -eq '"') {
      $quoted += ('\' * ($slashes * 2 + 1)) + '"'
      $slashes = 0
      continue
    }
    $quoted += ('\' * $slashes) + $char
    $slashes = 0
  }
  $quoted + ('\' * ($slashes * 2)) + '"'
}
function Write-Value([string]$text) { "[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('" + [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($text)) + "'))" }
$dir = $argv[0]
$exe = $argv[1]
$line = (@($argv | Select-Object -Skip 2) | ForEach-Object { Quote-Argument $_ }) -join ' '
$watcher = '$dir = ' + (Write-Value $dir) + '; $exe = ' + (Write-Value $exe) + '; $line = ' + (Write-Value $line) + [char]10 + @'
$ErrorActionPreference = 'Stop'
$out = [IO.File]::Open([IO.Path]::Combine($dir, 'stdout'), 'Create', 'Write', 'Read')
$err = [IO.File]::Open([IO.Path]::Combine($dir, 'stderr'), 'Create', 'Write', 'Read')
try {
  if (-not [IO.Path]::IsPathRooted($exe)) { $exe = (Get-Command -CommandType Application -Name ([IO.Path]::ChangeExtension($exe, 'exe')) -TotalCount 1).Path }
  $start = New-Object System.Diagnostics.ProcessStartInfo
  $start.FileName = $exe
  $start.Arguments = $line
  $start.UseShellExecute = $false
  $start.CreateNoWindow = $true
  $start.RedirectStandardInput = $true
  $start.RedirectStandardOutput = $true
  $start.RedirectStandardError = $true
  $cli = [System.Diagnostics.Process]::Start($start)
  [IO.File]::WriteAllText([IO.Path]::Combine($dir, 'pid'), [string]$cli.Id)
  $copyOut = $cli.StandardOutput.BaseStream.CopyToAsync($out)
  $copyErr = $cli.StandardError.BaseStream.CopyToAsync($err)
  $stdin = [IO.File]::OpenRead([IO.Path]::Combine($dir, 'stdin'))
  $stdin.CopyTo($cli.StandardInput.BaseStream)
  $stdin.Close()
  $cli.StandardInput.Close()
  $cli.WaitForExit()
  $copyOut.Wait()
  $copyErr.Wait()
  $code = $cli.ExitCode
} catch {
  $bytes = [Text.Encoding]::UTF8.GetBytes([string]$_ + [char]10)
  $err.Write($bytes, 0, $bytes.Length)
  $code = 127
}
$out.Close()
$err.Close()
[IO.File]::WriteAllText([IO.Path]::Combine($dir, 'exit.tmp'), [string]$code)
Move-Item -Force -LiteralPath ([IO.Path]::Combine($dir, 'exit.tmp')) -Destination ([IO.Path]::Combine($dir, 'exit'))
'@
$encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($watcher))
$null = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -WindowStyle Hidden -ArgumentList '-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', $encoded
exit 0`,

  /** Creates the directory `argv[0]` (with its parents) and prints the folder the script runs in, as a Windows path. */
  mkdir: String.raw`$null = [IO.Directory]::CreateDirectory($argv[0])
Write-Line (Get-Location).ProviderPath`,

  /**
   * Removes the named files from the launch directory `argv[0]`. Unless a
   * `feedback.md` is left for the agent to read, it also removes the settled
   * markers and the directory itself.
   */
  cleanup: String.raw`$dir = $argv[0]
foreach ($name in @($argv | Select-Object -Skip 1)) {
  Remove-Item -LiteralPath (Join-Child $dir $name) -Force -ErrorAction SilentlyContinue
}
if (-not (Test-Path -LiteralPath (Join-Child $dir 'feedback.md'))) {
  foreach ($name in 'settled\by', 'settled\delivered', 'settled\reported') {
    Remove-Item -LiteralPath (Join-Child $dir $name) -Force -ErrorAction SilentlyContinue
  }
  foreach ($folder in (Join-Child $dir 'settled'), $dir) {
    try { [IO.Directory]::Delete($folder) } catch {}
  }
}
exit 0`,

  /**
   * Claims launch `argv[0]` for claimant `argv[1]`: exit 0 when this claimant
   * holds it, 3 when another does or the launch is gone, 4 on an error. The
   * claim is the `settled\by` file, made with CreateNew so exactly one process
   * wins, where the POSIX script's claim is the mkdir of `settled/`.
   */
  claim: String.raw`$dir = $argv[0]
$me = $argv[1]
$settled = Join-Child $dir 'settled'
$by = Join-Child $settled 'by'
try {
  if (-not [IO.Directory]::Exists($dir)) { exit 3 }
  $null = [IO.Directory]::CreateDirectory($settled)
  $won = $false
  try {
    $file = [IO.File]::Open($by, 'CreateNew', 'Write', 'None')
    $won = $true
  } catch [IO.IOException] {}
  if ($won) {
    $bytes = [Text.Encoding]::UTF8.GetBytes($me)
    $file.Write($bytes, 0, $bytes.Length)
    $file.Close()
    if (Test-Path -LiteralPath (Join-Child $dir 'stdin')) { exit 0 }
    exit 3
  }
  $holder = try { [IO.File]::ReadAllText($by) } catch { '' }
  if ($holder -eq $me) { exit 0 }
  if ([IO.Directory]::Exists($settled)) { exit 3 }
  exit 4
} catch { exit 4 }`,

  /**
   * Prints each launch directory that can go. `--cleaned`, `--dead` and
   * `--expired` set the mode for the directories after them: a directory with
   * no `stdin` always goes; a settled one goes once delivered, reported or
   * undecided (and in `expired` mode, when its CLI is gone); otherwise
   * `dead` and `expired` take the ones whose CLI is no longer running.
   */
  prune: String.raw`$mode = 'cleaned'
foreach ($dir in $argv) {
  if ($dir -eq '--cleaned' -or $dir -eq '--dead' -or $dir -eq '--expired') {
    $mode = $dir.Substring(2)
    continue
  }
  if (-not (Test-Path -LiteralPath (Join-Child $dir 'stdin'))) {
    Write-Line $dir
    continue
  }
  $settled = Join-Child $dir 'settled'
  if (Test-Path -LiteralPath $settled) {
    $decided = (Test-Path -LiteralPath (Join-Child $dir 'result.json')) -or (Test-Path -LiteralPath (Join-Child $dir 'exit'))
    if ((Test-Path -LiteralPath (Join-Child $settled 'delivered')) -or (Test-Path -LiteralPath (Join-Child $settled 'reported')) -or -not $decided) {
      Write-Line $dir
      continue
    }
    if ($mode -ne 'expired') { continue }
  }
  if ($mode -eq 'cleaned') { continue }
  $pidText = try { [IO.File]::ReadAllText((Join-Child $dir 'pid')).Trim() } catch { '' }
  if ($pidText -eq '') { $alive = $false }
  elseif ($pidText -notmatch '^\d+$') { $alive = $true }
  else { $alive = [bool](Get-Process -Id ([int]$pidText) -ErrorAction SilentlyContinue) }
  if ($alive) { continue }
  if ($mode -eq 'dead' -and ((Test-Path -LiteralPath (Join-Child $dir 'result.json')) -or (Test-Path -LiteralPath (Join-Child $dir 'exit')))) { continue }
  Write-Line $dir
}
exit 0`,

  /**
   * Appends stdin to the debug log `argv[0]`, first rotating a log over
   * 1 MiB to `.1`. It copies stdin as bytes: `[Console]::In` would decode it
   * in the system code page, since a process Claude Code starts has no
   * console.
   */
  'debug-append': String.raw`$log = $argv[0]
$null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($log))
if ((Test-Path -LiteralPath $log) -and (Get-Item -LiteralPath $log).Length -gt 1048576) {
  try { Move-Item -Force -LiteralPath $log -Destination ($log + '.1') } catch {}
}
$stdin = [Console]::OpenStandardInput()
$buffer = New-Object System.IO.MemoryStream
$stdin.CopyTo($buffer)
$file = [IO.File]::Open($log, 'Append', 'Write', 'ReadWrite')
$buffer.WriteTo($file)
$file.Close()
exit 0`,

  /** Prints the pid of the process that started this PowerShell (the Claude Code process). */
  'host-pid': String.raw`$self = Get-CimInstance Win32_Process -Filter "ProcessId=$PID" -ErrorAction SilentlyContinue
if ($self) { Write-Line ([string]$self.ParentProcessId) }
exit 0`,

  /** Exit 0 when process `argv[0]` runs, 1 when it does not. */
  alive: String.raw`if (Get-Process -Id ([int]$argv[0]) -ErrorAction SilentlyContinue) { exit 0 }
exit 1`,

  /**
   * Ends the CLI `argv[0]`: exit 3 when one of the other paths exists (the
   * session already settled), 4 when that pid is not a plannotator process,
   * 5 when it cannot be stopped, 6 when its command line cannot be read.
   * Windows has no TERM, so the CLI is ended outright, which also leaves no
   * decision and keeps its draft.
   */
  stop: String.raw`$id = 0L
if (-not [long]::TryParse($argv[0], [ref]$id)) { exit 4 }
foreach ($path in @($argv | Select-Object -Skip 1)) {
  if (Test-Path -LiteralPath $path) { exit 3 }
}
try { $process = Get-CimInstance Win32_Process -Filter ('ProcessId = ' + $id) } catch { exit 6 }
if (-not $process -or [string]$process.CommandLine -cnotmatch 'plannotator') { exit 4 }
try { Stop-Process -Id $id -Force } catch { exit 5 }
exit 0`,

  /** Prints `ok`, through a .NET call like the other scripts make, so a locked-down PowerShell fails it. */
  probe: String.raw`$null = [IO.File]::Exists([IO.Path]::Combine('probe', 'ok'))
Write-Line 'ok'`,

  /** Removes the file `argv[0]`, if it is there. */
  rm: String.raw`Remove-Item -LiteralPath $argv[0] -Force -ErrorAction SilentlyContinue
exit 0`,

  /**
   * Reads `argv[2]` bytes of the transcript `argv[1]` from byte `argv[0]` (1
   * based), prints its last 19 custom-title lines (each cut to 4,096
   * characters), then `end:<offset>:<last line's length>`, or `end::` when the
   * file cannot be read. The POSIX script also prints the file's inode
   * (`id:<n>`) so a rewrite under the same name is noticed; NTFS's file id
   * needs a compiled call per read, so here a rewrite is noticed only when the
   * file shrank.
   */
  'transcript-title': String.raw`$start = [int64]$argv[0] - 1
$path = $argv[1]
$length = [int]$argv[2]
try {
  $file = [IO.File]::Open($path, 'Open', 'Read', 'ReadWrite, Delete')
  $null = $file.Seek($start, 'Begin')
  $buffer = New-Object byte[] $length
  $got = 0
  while ($got -lt $length) {
    $read = $file.Read($buffer, $got, $length - $got)
    if ($read -le 0) { break }
    $got += $read
  }
  $file.Close()
} catch {
  Write-Line 'end::'
  exit 0
}
$titles = New-Object System.Collections.Generic.List[string]
$offset = 0
$last = ''
$i = 0
while ($i -lt $got) {
  $newline = [Array]::IndexOf($buffer, [byte]10, $i, $got - $i)
  if ($newline -lt 0) { $newline = $got }
  $size = $newline - $i
  $offset += $size + 1
  $last = $size
  $line = [Text.Encoding]::UTF8.GetString($buffer, $i, $size)
  if ($line.Contains('"type":"custom-title"')) { $titles.Add($line.Substring(0, [Math]::Min($line.Length, 4096))) }
  $i = $newline + 1
}
foreach ($title in @($titles | Select-Object -Last 19)) { Write-Line $title }
Write-Line ('end:' + $offset + ':' + $last)
exit 0`,

  /**
   * Prints the first `"forkedFrom":{"sessionId":"<id>"` in the first `argv[1]`
   * bytes of the transcript `argv[0]`, or nothing (no such row, no file).
   */
  'transcript-forked-from': String.raw`$path = $argv[0]
$length = [int]$argv[1]
try {
  $file = [IO.File]::Open($path, 'Open', 'Read', 'ReadWrite, Delete')
  $buffer = New-Object byte[] $length
  $got = 0
  while ($got -lt $length) {
    $read = $file.Read($buffer, $got, $length - $got)
    if ($read -le 0) { break }
    $got += $read
  }
  $file.Close()
} catch {
  exit 0
}
$text = [Text.Encoding]::UTF8.GetString($buffer, 0, $got)
$found = [regex]::Match($text, '"forkedFrom":\{"sessionId":"[A-Za-z0-9._-]*"')
if ($found.Success) { Write-Line $found.Value }
exit 0`,

  /**
   * The POSIX script's protocol (TRANSCRIPT_CONTINUED_IN_SCRIPT): the folder
   * `argv[0]`'s `argv[2]` most recently written transcripts, each compared with
   * the line stdin has for it (`<file> <id> <size> <time> <next> <mode>`; the id
   * is the creation time, the time the last write's, both in ticks): `same`
   * when unchanged, else a `file` block for the bytes from where the last read
   * stopped (grown under the same id) or of its last `argv[1]` bytes, with its
   * last 4 records (`rec <offset> <line>`), its last real turn (`turn`) and
   * where the next read starts (`next`), or `later` once `argv[3]` bytes or
   * `argv[4]` seconds are spent; then `spent`. Read as Latin-1, one character a
   * byte, with no byte order mark taken for another encoding, and split at
   * each `\n` only (`ReadLine` would also eat a `\r` and count it nowhere), so
   * offsets are byte offsets, CRLF files included; a last line with no newline
   * that ends at the file's end is read as well, as the POSIX script does. A
   * chunk at a time, never a file held whole.
   */
  'transcript-continued-in': String.raw`$w = [int64]$argv[1]
$budget = [int64]$argv[3]
$end = [DateTime]::UtcNow.AddSeconds([int]$argv[4])
$known = @{}
foreach ($k in [Console]::In.ReadToEnd().Split([char]10)) {
  $f = $k.Trim().Split(' ')
  if ($f.Count -eq 7) { $known[$f[0]] = $f }
}
$sha = [Security.Cryptography.SHA256]::Create()
function Get-Check($file, [int64]$at) {
  $from = [Math]::Max([int64]0, $at - 64)
  $buf = New-Object byte[] ([int]($at - $from))
  $null = $file.Seek($from, 'Begin')
  $got = 0
  while ($got -lt $buf.Length) {
    $r = $file.Read($buf, $got, $buf.Length - $got)
    if ($r -le 0) { break }
    $got += $r
  }
  ([BitConverter]::ToString($sha.ComputeHash($buf, 0, $got)) -replace '-', '') + "-$got"
}
try {
  $files = @([IO.Directory]::GetFiles($argv[0], '*.jsonl') | ForEach-Object { New-Object IO.FileInfo $_ } | Where-Object { $_.Name -cmatch '^[A-Za-z0-9][A-Za-z0-9._-]*[.]jsonl$' } | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First ([int]$argv[2]))
} catch { exit 0 }
$latin = [Text.Encoding]::GetEncoding(28591)
$spent = [int64]0
foreach ($fi in $files) {
  $name = $fi.Name
  $id = [string]$fi.CreationTimeUtc.Ticks
  $size = [int64]$fi.Length
  $time = [string]$fi.LastWriteTimeUtc.Ticks
  $k = $known[$name]
  if ($k -and $k[1] -eq $id -and [int64]$k[2] -eq $size -and $k[3] -eq $time) { Write-Line "same $name"; continue }
  try {
    $file = [IO.File]::Open($fi.FullName, 'Open', 'Read', 'ReadWrite, Delete')
  } catch { continue }
  $s = [Math]::Max([int64]0, $size - $w)
  $how = 'fresh'
  $recs = New-Object 'System.Collections.Generic.List[string]'
  $turn = [int64]-1
  $next = $null
  try {
    if ($k -and $k[1] -eq $id -and $size -gt [int64]$k[2] -and (Get-Check $file ([int64]$k[4])) -eq $k[6]) { $s = [Math]::Max($s, [int64]$k[4]); $how = 'more' }
    if ($spent -gt 0 -and (($spent + $size - $s) -gt $budget -or [DateTime]::UtcNow -ge $end)) { Write-Line "later $name"; continue }
    $spent += $size - $s
    $null = $file.Seek($s, 'Begin')
    $reader = New-Object IO.StreamReader($file, $latin, $false)
    $chunk = New-Object char[] 65536
    $part = New-Object Text.StringBuilder
    $o = $s
    $done = $false
    while (-not $done) {
      $lines = New-Object 'System.Collections.Generic.List[string]'
      $got = $reader.Read($chunk, 0, $chunk.Length)
      if ($got -le 0) {
        $done = $true
        if ($part.Length -gt 0) { $lines.Add($part.ToString()) }
      }
      $at = 0
      while ($at -lt $got) {
        $nl = [Array]::IndexOf($chunk, [char]10, $at, $got - $at)
        if ($nl -lt 0) { $null = $part.Append($chunk, $at, $got - $at); break }
        $null = $part.Append($chunk, $at, $nl - $at)
        $lines.Add($part.ToString())
        $null = $part.Clear()
        $at = $nl + 1
      }
      foreach ($line in $lines) {
        $st = $o
        $o += $line.Length + 1
        if ($o -gt $size -and $null -eq $next) { $next = $st }
        if ($o -gt $size + 1) { $done = $true; break }
        if ($line.Contains('"type":"continued-in"')) {
          $recs.Add("rec $st " + $line.Substring(0, [Math]::Min($line.Length, 1024)))
          if ($recs.Count -gt 4) { $recs.RemoveAt(0) }
        } elseif ($line.Contains('"type":"user"') -or $line.Contains('"type":"assistant"')) { $turn = $st }
      }
    }
    if ($null -eq $next) { $next = [Math]::Min($o, $size) }
    $check = Get-Check $file $next
  } finally {
    $file.Close()
  }
  Write-Line "file $name $id $size $time $how"
  foreach ($r in $recs) { Write-Line $r }
  if ($turn -ge 0) { Write-Line "turn $turn" }
  Write-Line "next $next"
  Write-Line "fp $check"
}
Write-Line "spent $spent"
exit 0`,

  /**
   * One transcript `argv[0]`, read from byte N on when `argv[1]` is `+N`, else
   * its last `argv[1]` bytes: prints `turn-seen` when a `user` or `assistant`
   * row is anywhere there, `turn-after` when one follows the last
   * `continued-in` line there, then that line (cut to 1,024 characters);
   * nothing for a file that is not there. Read a line at a time.
   */
  'transcript-handed-watch': String.raw`$from = [string]$argv[1]
try {
  $file = [IO.File]::Open($argv[0], 'Open', 'Read', 'ReadWrite, Delete')
} catch { exit 0 }
$record = $null
$after = $false
$seen = $false
try {
  if ($from.StartsWith('+')) {
    $null = $file.Seek([Math]::Min([int64]$from.Substring(1) - 1, $file.Length), 'Begin')
  } else {
    $null = $file.Seek(-[Math]::Min([int64]$from, $file.Length), 'End')
  }
  $reader = New-Object IO.StreamReader($file, [Text.Encoding]::UTF8)
  while ($null -ne ($line = $reader.ReadLine())) {
    if ($line.Contains('"type":"continued-in"')) {
      $record = $line.Substring(0, [Math]::Min($line.Length, 1024))
      $after = $false
    } elseif ($line.Contains('"type":"user"') -or $line.Contains('"type":"assistant"')) {
      $after = $true
      $seen = $true
    }
  }
} finally {
  $file.Close()
}
if ($seen) { Write-Line 'turn-seen' }
if ($null -ne $record) {
  if ($after) { Write-Line 'turn-after' }
  Write-Line $record
}
exit 0`,

  /**
   * Claims the Inbox message directory `argv[0]` for claimant `argv[1]`, with
   * the same exit codes and the same CreateNew claim on its `by` file as
   * `claim` above.
   */
  'inbox-claim': String.raw`$dir = $argv[0]
$me = $argv[1]
$by = Join-Child $dir 'by'
try {
  $null = [IO.Directory]::CreateDirectory($dir)
  $won = $false
  try {
    $file = [IO.File]::Open($by, 'CreateNew', 'Write', 'None')
    $won = $true
  } catch [IO.IOException] {}
  if ($won) {
    $bytes = [Text.Encoding]::UTF8.GetBytes($me)
    $file.Write($bytes, 0, $bytes.Length)
    $file.Close()
    exit 0
  }
  $holder = try { [IO.File]::ReadAllText($by) } catch { '' }
  if ($holder -eq $me) { exit 0 }
  if ([IO.Directory]::Exists($dir)) { exit 3 }
  exit 4
} catch { exit 4 }`,

  /** Gives back claimant `argv[1]`'s claim on `argv[0]` by removing it, unless the message was already delivered or reported. */
  'inbox-release': String.raw`$dir = $argv[0]
$me = $argv[1]
$holder = try { [IO.File]::ReadAllText((Join-Child $dir 'by')) } catch { '' }
if ($holder -ne $me) { exit 0 }
if ((Test-Path -LiteralPath (Join-Child $dir 'delivered')) -or (Test-Path -LiteralPath (Join-Child $dir 'reported'))) { exit 0 }
Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue
exit 0`,

  /** `INBOX_TAKE_OVER_SCRIPT`, with the same exit codes: the claim `argv[0]` of the process `argv[1]`, for `argv[2]` or given up. */
  'inbox-take-over': String.raw`$dir = $argv[0]
$owner = $argv[1]
$mine = $argv[2]
$over = Join-Child $dir 'over'
$turn = Join-Child $dir 'in_turn'
try { [IO.File]::Open($over, 'CreateNew', 'Write', 'None').Close() } catch { exit 3 }
$now = try { [IO.File]::ReadAllText($turn).Split([char]10)[0].Trim() } catch { '' }
if (($now -ne $owner) -or (Test-Path -LiteralPath (Join-Child $dir 'delivered')) -or (Test-Path -LiteralPath (Join-Child $dir 'reported'))) {
  Remove-Item -LiteralPath $over -Force -ErrorAction SilentlyContinue
  exit 3
}
try {
  if ($mine) {
    [IO.File]::WriteAllText($turn, $mine + [char]10)
    Remove-Item -LiteralPath $over -Force
    exit 0
  }
  $aside = "$dir.over-$PID"
  [IO.Directory]::Move($dir, $aside)
  Remove-Item -LiteralPath $aside -Recurse -Force -ErrorAction SilentlyContinue
  exit 0
} catch {
  Remove-Item -LiteralPath $over -Force -ErrorAction SilentlyContinue
  exit 4
}`,
}

/** `text` as PowerShell's `-EncodedCommand` wants it: UTF-16LE, base64. Built by hand: a hooks module has no Buffer. */
export function encodePowerShell(text: string): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  const bytes: number[] = []
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i)
    bytes.push(unit & 0xff, unit >> 8)
  }
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const [b0, b1 = 0, b2 = 0] = [bytes[i] as number, bytes[i + 1], bytes[i + 2]]
    const chunk = (b0 << 16) | (b1 << 8) | b2
    out += alphabet[(chunk >> 18) & 63]! + alphabet[(chunk >> 12) & 63]!
    out += i + 1 < bytes.length ? alphabet[(chunk >> 6) & 63]! : '='
    out += i + 2 < bytes.length ? alphabet[chunk & 63]! : '='
  }
  return out
}

/** The full script for `id` with `args`: the prelude, the arguments as `$argv`, then the script. */
export function powerShellScript(id: ShellScriptId, args: readonly string[]): string {
  const encoded = args.map((arg) => `(Read-Argument '${encodePowerShell(arg)}')`).join(', ')
  return `${PRELUDE}$argv = @(${encoded})\n${SCRIPTS[id]}\n`
}

/** Runs each script's PowerShell twin in `powershell` (powershell.exe). */
export function powerShellShell(powershell: string): ModShell {
  return {
    argv: (id, _posix, _tag, args) => [powershell, '-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShell(powerShellScript(id, args))],
    windows: true,
    name: 'powershell',
  }
}
