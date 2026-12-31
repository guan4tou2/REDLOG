# RedLog PowerShell Shell Hook
# Captures every command executed in PowerShell and sends to RedLog.
# Works with PowerShell 5.1+ and PowerShell 7+ (pwsh).
#
# Usage — add to your $PROFILE:
#   . "C:\path\to\redlog\hooks\shell-hook.ps1"
#
# For STRUCTURED stdout/stderr capture (v0.6.94+), prefix a command with
# `Redlog-Run`, e.g.:
#   Redlog-Run nmap -sV target.com
# The default prompt hook only reports command metadata (exit code,
# duration) — PowerShell can't cleanly split stdout/stderr from a
# post-command hook. `Redlog-Run` runs the command with the two streams
# captured into separate files, truncated at 100 KB each, and sends them
# alongside the standard command_end event. Binary output renders as
# UTF-8 replacement characters.

# A host that runs a script is not a terminal, and nothing here loads in one
# (owner, 2026-12-27). `pwsh -Command`, `-File`, `-EncodedCommand` and
# `-CommandWithArgs` read their profile too, so a profile line reached every
# script and every tool that starts PowerShell to run one command.
#
# Read from the host's own command line, because nothing else tells these
# apart: `[Environment]::UserInteractive` is true for `pwsh -Command`, and can
# be false for an interactive shell reached through the OpenSSH service, so it
# is not read at all. `-NoExit` keeps such a shell at a prompt afterwards,
# which is how terminal apps start theirs (`-NoExit -Command "<setup>"`, #886),
# so it counts as interactive; `-NonInteractive` never does. A bare argument
# (`pwsh script.ps1`) is not read as a script: telling it from the value of a
# parameter such as `-ExecutionPolicy Bypass` needs the whole parameter list,
# and a guess that is wrong would leave a terminal unrecorded. A host other
# than the console (an editor's PowerShell terminal, which is started with
# `-NonInteractive` and runs its own prompt) is interactive unless it has no UI
# at all ('Default Host'). `REDLOG_HOOK_NONINTERACTIVE=1` loads it anyway.
# The built-in pane is `powershell.exe -ExecutionPolicy Bypass -NoLogo` on a
# PTY, with the hook typed in: interactive.
function _RedLogHostInteractive {
    if ($env:REDLOG_HOOK_NONINTERACTIVE -eq '1') { return $true }
    if ($Host.Name -eq 'Default Host') { return $false }
    if ($Host.Name -ne 'ConsoleHost') { return $true }
    $windows = [System.IO.Path]::DirectorySeparatorChar -eq '\'
    $noExit = $false
    $runs = $false
    $argv = [Environment]::GetCommandLineArgs()
    for ($i = 1; $i -lt $argv.Count; $i++) {
        $a = "$($argv[$i])"
        if ($a.StartsWith('-')) { $n = $a.TrimStart('-') }
        elseif ($windows -and $a.StartsWith('/')) { $n = $a.Substring(1) }
        else { continue }
        $n = $n.Split(':')[0].ToLowerInvariant()
        if ($n -eq '') { continue }
        if ($n.Length -ge 4 -and 'noninteractive'.StartsWith($n)) { return $false }
        if ($n.Length -ge 3 -and 'noexit'.StartsWith($n)) { $noExit = $true; continue }
        # Everything after these is the command and its arguments, not the
        # host's: a `-NoExit` there is the command's.
        if ($n -eq 'cwa' -or ($n.Length -ge 8 -and 'commandwithargs'.StartsWith($n)) -or
            'command'.StartsWith($n) -or 'file'.StartsWith($n) -or
            $n -eq 'ec' -or 'encodedcommand'.StartsWith($n)) { $runs = $true; break }
    }
    return (-not $runs) -or $noExit
}
if (-not (_RedLogHostInteractive)) { return }

$script:_RedLogDir       = Join-Path $env:USERPROFILE '.redlog'
$script:_RedLogPortFile  = Join-Path $script:_RedLogDir  'api-port'
$script:_RedLogTokenFile = Join-Path $script:_RedLogDir  'api-token'
$script:_RedLogSpoolDir  = Join-Path $script:_RedLogDir  'pending'
# The history id last reported, `$null` until this shell has drawn a prompt with
# the hook loaded (see `prompt`). Left alone when the file is loaded a second
# time: a profile reloaded at a prompt is not a new shell.
if (-not (Test-Path variable:script:_RedLogLastId)) { $script:_RedLogLastId = $null }
$script:_RedLogMaxBytes  = 102400   # 100 KB per stream (parity with bash hook)
$script:_RedLogSpoolCap  = 5000     # protects against a runaway loop while RedLog is offline
# This shell's source session, minted here as the POSIX adapters do
# (_REDLOG_SESSION_ID). Without it, and without a per-command id below, the
# app could not pair a command's start with its end and listed every
# PowerShell command twice. A built-in pane keeps the id the app gave it.
$script:_RedLogSessionId = if ($env:REDLOG_TERMINAL_ID) { $env:REDLOG_TERMINAL_ID } else { "ps-$PID-$([guid]::NewGuid().ToString('N'))" }
# Which tmux pane this shell is in (#176): pwsh on Linux or macOS can run
# inside tmux. Asked once, here, and never per command, as the POSIX adapters
# do (shell-common.sh, `_redlog_tmux_pin`): `tmux_pane` is tmux's own pane id,
# `tmux_target` the pane's `session:window.pane` when the shell started.
$script:_RedLogTmuxPane = ''
$script:_RedLogTmuxTarget = ''
if ($env:TMUX -and $env:TMUX_PANE -match '^%[0-9]+$') {
    $script:_RedLogTmuxPane = $env:TMUX_PANE
    # The shell's own exit code is the operator's; asking tmux must not change it.
    $savedExit = $global:LASTEXITCODE
    try {
        $t = & tmux display-message -p -t $env:TMUX_PANE '#{session_name}:#{window_index}.#{pane_index}' 2>$null
        if ($LASTEXITCODE -eq 0 -and "$t" -match '^[^\x00-\x1f]+:[0-9]+\.[0-9]+$') { $script:_RedLogTmuxTarget = "$t" }
    } catch { }
    $global:LASTEXITCODE = $savedExit
}

# Set once the rest of this file has loaded. `redlog status` is defined before
# the early return below, so it can tell a terminal whose hook never loaded.
$script:_RedLogHookLoaded = $false

function _RedLogNewCommandId { [guid]::NewGuid().ToString('N') }

function _RedLogTerminalAllowed {
    $file = Join-Path $script:_RedLogDir 'terminal-app'
    if (-not (Test-Path $file)) { return $true }
    try { $wanted = [System.IO.File]::ReadAllText($file).Trim() } catch { return $false }
    # No verified Windows host-origin resolver yet. WT_SESSION and inherited
    # flags must not silently turn an unsupported restriction into capture-all.
    return $wanted -ceq 'all'
}

# `redlog status`: is this terminal being recorded? Asked of the running RedLog
# (`/api/health`, then `/api/recording`), here and nowhere else: nothing on the
# per-command path asks. Same lines as the POSIX adapters
# (specs/052-terminal-auto-capture/contracts/shell-commands.md); PowerShell has
# no per-terminal switch and no mode, so the line carries the project an event
# sent now would go to, and this terminal's id.
function _RedLogStatus {
    $sep = " $([char]0x00B7) "
    $project = '(none)'
    try {
        $ident = Get-Content (Join-Path $script:_RedLogDir 'active-identity.json') -Raw -ErrorAction Stop | ConvertFrom-Json
        if ($ident.engagementId) { $project = [string]$ident.engagementId }
    } catch { }
    $tail = "${sep}project ${project}${sep}terminal $($script:_RedLogSessionId)"
    $dash = [char]0x2014

    # Nothing is asked of RedLog for a terminal it is set not to record.
    if (-not $script:_RedLogHookLoaded -or -not (_RedLogTerminalAllowed)) {
        $wanted = ''
        try { $wanted = [System.IO.File]::ReadAllText((Join-Path $script:_RedLogDir 'terminal-app')).Trim() } catch { }
        if (-not $wanted -or $wanted -ceq 'all') {
            # The setting changed after this shell opened: the hook did not load.
            return @{ Recording = $false; Line = "this terminal is not recorded $dash RedLog was set to record only another terminal app when it opened; open a new terminal$tail" }
        }
        return @{ Recording = $false; Line = "this terminal is not recorded $dash RedLog is set to record only in $wanted$tail" }
    }

    $app = 'unreachable'
    if ((Test-Path $script:_RedLogPortFile) -and (Test-Path $script:_RedLogTokenFile)) {
        $port = ''
        $token = ''
        $health = $null
        $answered = $false
        # Only a failure of this request, or of reading the two files, is
        # "not reachable". What follows reads an answer RedLog gave.
        try {
            $port  = (Get-Content $script:_RedLogPortFile  -Raw).Trim()
            $token = (Get-Content $script:_RedLogTokenFile -Raw).Trim()
            $health = Invoke-RestMethod -Uri "http://127.0.0.1:${port}/api/health" -Method Get -TimeoutSec 2 -ErrorAction Stop
            $answered = $true
        } catch { }
        if ($answered) {
            # Only an answer that says so is read as recording or paused;
            # anything else is "could not be read".
            $app = 'unread'
            $open = $null
            try { $open = $health.projectOpen } catch { }
            if ($open -is [bool] -and -not $open) {
                $app = 'no-project'
            } elseif ($open -is [bool] -and $open) {
                # The token is only sent where there is a project to ask about.
                try {
                    $state = Invoke-RestMethod -Uri "http://127.0.0.1:${port}/api/recording" -Method Get -Headers @{ 'Authorization' = "Bearer $token" } -TimeoutSec 2 -ErrorAction Stop
                    $rec = $null
                    try { $rec = $state.recording } catch { }
                    if ($rec -is [bool]) { $app = if ($rec) { 'recording' } else { 'paused' } }
                } catch { }
            }
        }
    }
    switch ($app) {
        'recording'   { return @{ Recording = $true;  Line = "recording enabled$tail" } }
        'paused'      { return @{ Recording = $false; Line = "recording paused$tail" } }
        'no-project'  { return @{ Recording = $false; Line = "RedLog running, no project open$tail" } }
        'unreachable' {
            # With a project known, each command is spooled, and RedLog takes
            # the spool in every 30 s while that project is open (#101).
            $ident = Join-Path $script:_RedLogDir 'active-identity.json'
            $kept = (Test-Path $ident) -and (Select-String -Path $ident -Pattern '"engagementId"' -Quiet)
            if ($kept) { return @{ Recording = $false; Line = "RedLog not reachable; commands are kept and taken in within a minute while the project is open, their output is not$tail" } }
            return @{ Recording = $false; Line = "RedLog not reachable$tail" }
        }
        default       { return @{ Recording = $false; Line = "RedLog running, recording state could not be read$tail" } }
    }
}

# `redlog attach <file>...`: copy each named file into the open project as
# evidence (POST /api/artifact). Typing the command is the pick (ruling 91), so
# nothing asks first, and it runs whatever this terminal's recording state is:
# attaching is an explicit act, and no other event is sent. Same rules and the
# same lines as the POSIX adapters. Returns 0 only when every file was attached.
function _RedLogAttach {
    param([string[]]$Files)
    $dot = [char]0x00B7
    if (-not $Files -or $Files.Count -eq 0) {
        Write-Host 'usage: redlog attach <file>...'
        return 2
    }
    $port = ''
    $token = ''
    if ((Test-Path $script:_RedLogPortFile) -and (Test-Path $script:_RedLogTokenFile)) {
        try {
            $port  = (Get-Content $script:_RedLogPortFile  -Raw).Trim()
            $token = (Get-Content $script:_RedLogTokenFile -Raw).Trim()
        } catch { $port = ''; $token = '' }
    }
    # PowerShell hands a function its wildcards as they were typed: `redlog
    # attach scan.*` arrives as one word. A word that names something as it
    # stands is left alone; any other is tried as a pattern over files.
    $named = @()
    foreach ($word in $Files) {
        $hits = @()
        if (-not (Test-Path -LiteralPath $word)) {
            try { $hits = @(Get-Item -Path $word -ErrorAction Stop | Where-Object { -not $_.PSIsContainer } | ForEach-Object { $_.FullName }) } catch { $hits = @() }
        }
        if ($hits.Count -gt 0) { $named += $hits } else { $named += $word }
    }
    $failed = 0
    foreach ($typed in $named) {
        $full = $null
        try { $full = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($typed) } catch { }
        if (-not $full -or -not (Test-Path -LiteralPath $full -PathType Leaf)) {
            Write-Host "[redlog] attach: not a file: $typed"; $failed = 1; continue
        }
        $length = -1
        try { $length = (Get-Item -LiteralPath $full -ErrorAction Stop).Length } catch { }
        if ($length -lt 0) { Write-Host "[redlog] attach: cannot be read: $typed"; $failed = 1; continue }
        if ($length -eq 0) { Write-Host "[redlog] attach: empty file: $typed"; $failed = 1; continue }
        if (-not $port -or -not $token) {
            Write-Host '[redlog] attach: RedLog is not reachable; nothing was attached'
            return 1
        }
        # UTF-8 bytes: Windows PowerShell 5.1 would send a string body as Latin-1.
        $body = [System.Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -Compress -InputObject @{ path = $full; terminal_id = $script:_RedLogSessionId }))
        $result = $null
        $code = 0
        $reason = ''
        try {
            $result = Invoke-RestMethod -Uri "http://127.0.0.1:${port}/api/artifact" -Method Post `
                -Headers @{ 'Authorization' = "Bearer $token" } -ContentType 'application/json' -Body $body -TimeoutSec 60 -ErrorAction Stop
            $code = 201
        } catch {
            # Kept by name: a nested catch below has its own $_.
            $err = $_
            $response = $null
            try { $p = $err.Exception.PSObject.Properties['Response']; if ($p) { $response = $p.Value } } catch { }
            if ($response) {
                try { $code = [int]$response.StatusCode } catch { $code = 0 }
                # The answer's own sentence: PowerShell 7 puts the body in
                # ErrorDetails, Windows PowerShell 5.1 in the response stream.
                $text = ''
                try { if ($err.ErrorDetails -and $err.ErrorDetails.Message) { $text = [string]$err.ErrorDetails.Message } } catch { }
                if (-not $text) {
                    try {
                        $reader = New-Object System.IO.StreamReader($response.GetResponseStream())
                        $text = $reader.ReadToEnd()
                    } catch { }
                }
                try { $parsed = $text | ConvertFrom-Json -ErrorAction Stop; if ($parsed.error) { $reason = [string]$parsed.error } } catch { }
            } else {
                $code = 0
            }
        }
        if ($code -eq 201) {
            $hash = ''
            $size = ''
            $dup = $false
            try { $hash = [string]$result.sha256; $size = [string]$result.size; $dup = ($result.duplicate -eq $true) } catch { }
            if ($hash.Length -gt 12) { $hash = $hash.Substring(0, 12) }
            $line = "[redlog] attached $(Split-Path -Leaf $full) $dot sha256 $hash $dot $size bytes"
            if ($dup) { $line += ' (already in the project)' }
            Write-Host $line
        } elseif ($code -eq 503) {
            Write-Host '[redlog] attach: no project is open in RedLog; nothing was attached'
            return 1
        } elseif ($code -eq 0) {
            Write-Host '[redlog] attach: RedLog is not reachable; nothing was attached'
            return 1
        } else {
            if (-not $reason) { $reason = "RedLog answered $code" }
            Write-Host "[redlog] attach: ${reason}: $typed"
            $failed = 1
        }
    }
    return $failed
}

# A function's answer for the line it ran on (#95). A function that only sets
# $LASTEXITCODE leaves `$?` true, and the prompt reads `$?` first: a partly
# failed `redlog attach` was recorded as exit 0. Keyed by the line's history id
# so that it answers for that line and no other.
$script:_RedLogOwnExit = $null
function _RedLogSetOwnExit {
    param([long]$HistoryId, [int]$Code)
    $global:LASTEXITCODE = $Code
    $script:_RedLogOwnExit = @{ Id = $HistoryId; Code = $Code }
}

# A line Redlog-Run already reported, with its own start, end and exit code.
# The prompt does not report it a second time (#95).
$script:_RedLogWrappedId = -1

# One name, as in the POSIX adapters. PowerShell has no exit status for a
# function, so the answer is in $LASTEXITCODE: for `status`, 0 only while this
# terminal's commands are being recorded; for `attach`, 0 only when every file
# was attached. stop, start, mode and class belong to the bash and zsh adapters.
function redlog {
    param([string]$Sub = 'status', [Parameter(ValueFromRemainingArguments = $true)][string[]]$Rest)
    if ($Sub -eq 'attach') {
        # The last thing it returns is the status; it writes its lines with Write-Host.
        $done = @(_RedLogAttach -Files $Rest)
        _RedLogSetOwnExit $MyInvocation.HistoryId ([int]$done[$done.Count - 1])
        return
    }
    if ($Sub -ne 'status') {
        # A typo is not silently a no-op.
        Write-Host 'usage: redlog status|attach <file>...'
        _RedLogSetOwnExit $MyInvocation.HistoryId 2
        return
    }
    $answer = _RedLogStatus
    Write-Output $answer.Line
    _RedLogSetOwnExit $MyInvocation.HistoryId $(if ($answer.Recording) { 0 } else { 1 })
}

if (-not (_RedLogTerminalAllowed)) { return }
# The rest of this file only loads in a terminal that is recorded.
$script:_RedLogHookLoaded = $true

function _RedLogIsRunning {
    (Test-Path $script:_RedLogPortFile) -and (Test-Path $script:_RedLogTokenFile)
}

# Why the last event was neither delivered nor kept: 'unreachable' (nothing
# answered) or 'no-project' (RedLog answered with an HTTP error, which with no
# identity on disk is the 503 it gives while no project is open). Empty when it
# was delivered or spooled. The prompt says it once per reason.
$script:_RedLogUnsaved    = ''
$script:_RedLogToldReason = ''
# True once RedLog has taken one of this shell's events: delivered, not kept in
# the spool; or from load, when RedLog was running with a project open (below).
# Until then this terminal was never recording, and is never told it
# stopped (owner, 2026-12-27): RedLog not started, or no project open, says
# nothing. Kept when the file is loaded again in the same shell.
if (-not (Test-Path variable:script:_RedLogRecorded)) { $script:_RedLogRecorded = $false }
# Set by `_RedLogDeliver` when the POST it made was answered with success; the
# sender reads it per event.
$script:_RedLogDelivered = $false

function _RedLogHasProject {
    $identFile = Join-Path $script:_RedLogDir 'active-identity.json'
    (Test-Path $identFile) -and (Select-String -Path $identFile -Pattern '"engagementId"' -Quiet)
}

# Loaded while RedLog is running with a project open (port and token files and
# a project identity all there): recording from the start, so a loss before the
# first delivered command is said (coordinator decision, 2026-12-27). Files
# only; nothing is asked of RedLog.
if (-not $script:_RedLogRecorded -and (_RedLogIsRunning) -and (_RedLogHasProject)) { $script:_RedLogRecorded = $true }

# A POST that waited and got no answer means the port file is stale: RedLog
# crashed or was uninstalled, and both leave it behind. Windows does not refuse
# a closed localhost port quickly, so every further POST waited out its timeout,
# two per command, about 4.3 s in front of each prompt (#25). Remembered for
# this shell: until the port file is written again (RedLog started) or this long
# has passed, events go straight to the spool, where a failed POST puts them
# anyway. A failure that came back at once cost nothing, and is asked again.
$script:_RedLogRetryAfterSec = 30
$script:_RedLogSlowFailureMs = 1000
$script:_RedLogDeadPort  = ''
$script:_RedLogDeadUntil = [DateTime]::MinValue

# The far end took the connection and then closed it: something holds the
# port, so it is not the stale port above, however long the attempt took. The
# first request of a shell also loads the web stack, which on a busy Windows
# machine took 0.7-1.3 s by itself, past the threshold (#196). Windows and macOS
# report the close as a reset or an abort; Linux, and macOS at times, as a
# response that ended early. A POST that ran out its timeout ends in
# OperationAborted, which is neither.
#
# Linux and macOS can report our own deadline the same way: cancelling the
# request aborts the socket, and the chain then holds a ConnectionAborted or a
# ResponseEnded under the cancellation. A chain that holds the cancellation is
# the deadline, so it is a wait and never a drop; without this a port that
# never answers was asked again on every command, the stale port of #25.
function _RedLogPeerDropped {
    param($Exception)
    $e = $Exception
    while ($null -ne $e) {
        if ($e -is [System.OperationCanceledException] -or $e -is [System.TimeoutException]) { return $false }
        $e = $e.InnerException
    }
    $e = $Exception
    while ($null -ne $e) {
        if ($e -is [System.Net.Sockets.SocketException] -and
            ($e.SocketErrorCode -eq [System.Net.Sockets.SocketError]::ConnectionReset -or
             $e.SocketErrorCode -eq [System.Net.Sockets.SocketError]::ConnectionAborted)) { return $true }
        $kind = $e.PSObject.Properties['HttpRequestError']
        if ($null -ne $kind -and "$($kind.Value)" -eq 'ResponseEnded') { return $true }
        $e = $e.InnerException
    }
    $false
}

function _RedLogPortStamp {
    try {
        $f = Get-Item -LiteralPath $script:_RedLogPortFile -ErrorAction Stop
        "$($f.LastWriteTimeUtc.Ticks):$($f.Length)"
    } catch { '' }
}

function _RedLogNoteUndelivered {
    param([string]$Reason)
    if (_RedLogHasProject) {
        # Spooled for replay: not lost, nothing to say.
        $script:_RedLogUnsaved = ''; $script:_RedLogToldReason = ''
    } else {
        $script:_RedLogUnsaved = $Reason
    }
}

function _RedLogWarnUnsaved {
    $reason = $script:_RedLogUnsaved
    if (-not $reason) { return }
    $script:_RedLogUnsaved = ''
    # Never recorded: nothing was lost and nothing is said, nor marked as said,
    # so the first loss after recording starts is still told.
    if (-not $script:_RedLogRecorded) { return }
    # Once per reason: the same reason again is not said, a different one is.
    if ($reason -eq $script:_RedLogToldReason) { return }
    $script:_RedLogToldReason = $reason
    if ($reason -eq 'no-project') {
        Write-Host '[redlog] no project is open in RedLog; this terminal is not being recorded' -ForegroundColor DarkGray
    } else {
        Write-Host '[redlog] RedLog is not reachable; this terminal is not being recorded' -ForegroundColor DarkGray
    }
}

# Build a 19-digit padded timestamp (nanoseconds since Unix epoch, approximated
# from millisecond precision × 1e6) so spool filenames sort in creation order
# even when a bash-hook writer (`date +%s%N`) and a PowerShell writer land in
# the same ~/.redlog/pending/ directory. Main-process drain uses .sort() over
# the directory listing.
# Strictly increasing in a runspace: two events kept in the same millisecond
# were otherwise ordered by their random suffix, and a command's end could be
# replayed before its start.
function _RedLogTimestamp {
    $ns = [int64][DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() * 1000000
    if ((Test-Path variable:script:_RedLogLastStamp) -and $ns -le $script:_RedLogLastStamp) { $ns = $script:_RedLogLastStamp + 1 }
    $script:_RedLogLastStamp = $ns
    $ns.ToString('D19')
}

# v0.6.94 A: spool the payload to disk when RedLog is unreachable so events
# don't silently vanish. Matches the POSIX transport in hooks/shell-common.sh.
# behaviour. main/index.ts:441-469 drains this directory on next project open
# (glob-matches *.json, agnostic to bash vs PowerShell writer).
function _RedLogSpoolPayload {
    param([string]$Json)
    try {
        # No open project means nobody to attribute this to; the replay would
        # only park it as *.unattributed. Same rule as shell-common.sh.
        $identFile = Join-Path $script:_RedLogDir 'active-identity.json'
        if (-not (Test-Path $identFile) -or -not (Select-String -Path $identFile -Pattern '"engagementId"' -Quiet)) { return }
        if (-not (Test-Path $script:_RedLogSpoolDir)) {
            New-Item -ItemType Directory -Path $script:_RedLogSpoolDir -Force | Out-Null
        }
        # Cap the spool so a machine offline for weeks doesn't fill the disk.
        $count = @(Get-ChildItem -Path $script:_RedLogSpoolDir -Filter '*.json' -ErrorAction SilentlyContinue).Count
        if ($count -ge $script:_RedLogSpoolCap) { return }
        # The clock is only millisecond-resolution. Two events in one process
        # can share it; a unique suffix must preserve both offline payloads.
        $name = "$(_RedLogTimestamp).$PID.$([guid]::NewGuid().ToString('N')).json"
        $path = Join-Path $script:_RedLogSpoolDir $name
        # UTF-8 without BOM — the drain in main/index.ts uses JSON.parse which
        # rejects a leading BOM on some Node versions.
        [System.IO.File]::WriteAllText($path, $Json, [System.Text.UTF8Encoding]::new($false))
    } catch {
        # Best-effort. If the spool write fails, the event is lost — same
        # posture the bash hook takes.
    }
}

function _RedLogBuildPayload {
    param(
        [string]$Subtype,
        [string]$Command,
        [hashtable]$Extra = @{}
    )
    $data = @{
        subtype = $Subtype
        command = $Command
        shell   = 'powershell'
        pid     = $PID
    }
    if ($env:REDLOG_TERMINAL -eq '1') { $data['source'] = 'builtin-terminal' }
    $data['terminalId'] = $script:_RedLogSessionId
    if ($script:_RedLogTmuxPane) { $data['tmux_pane'] = $script:_RedLogTmuxPane }
    if ($script:_RedLogTmuxTarget) { $data['tmux_target'] = $script:_RedLogTmuxTarget }
    foreach ($k in $Extra.Keys) { $data[$k] = $Extra[$k] }
    $payload = @{ agent_type = 'shell'; data = $data }
    # Embed active project identity for spool attribution.
    $identPath = Join-Path $script:_RedLogDir 'active-identity.json'
    if (Test-Path $identPath) {
        try {
            $ident = Get-Content $identPath -Raw | ConvertFrom-Json
            if ($ident.engagementId) { $payload['_identity'] = @{ engagementId = $ident.engagementId; operatorId = $ident.operatorId } }
        } catch { }
    }
    $payload | ConvertTo-Json -Depth 6 -Compress
}

function _RedLogSendEvent {
    param(
        [string]$Subtype,
        [string]$Command,
        [hashtable]$Extra = @{}
    )
    if (-not (_RedLogTerminalAllowed)) { return }
    # Built-in panes survive at the picker; that interval must not be spooled.
    if ($env:REDLOG_TERMINAL -eq '1' -and -not (Test-Path (Join-Path $script:_RedLogDir 'active-identity.json'))) { return }
    $body = _RedLogBuildPayload -Subtype $Subtype -Command $Command -Extra $Extra
    # The prompt only writes (#25): the sender, in a runspace of this shell,
    # does the rest. Without one, it is done here, as before.
    if (_RedLogOutboxPut $body) { return }
    _RedLogDeliver -Body $body
}

# Delivers one event, or keeps it in the spool, or says why not: what every
# event went through on the prompt before #25, and what the outbox sender runs
# for each event now. Its outcome is in `_RedLogUnsaved` / `_RedLogToldReason`.
function _RedLogDeliver {
    param([string]$Body)
    $body = $Body

    if (-not (_RedLogIsRunning)) {
        # No port/token → RedLog is closed. Spool for later drain.
        _RedLogNoteUndelivered 'unreachable'
        _RedLogSpoolPayload -Json $body
        return
    }

    $stamp = _RedLogPortStamp
    if ($script:_RedLogDeadPort -and $script:_RedLogDeadPort -eq $stamp -and [DateTime]::UtcNow -lt $script:_RedLogDeadUntil) {
        # Nothing answered on this port a moment ago. Not asked again yet.
        _RedLogNoteUndelivered 'unreachable'
        _RedLogSpoolPayload -Json $body
        return
    }

    $asked = [System.Diagnostics.Stopwatch]::StartNew()
    try {
        $port  = (Get-Content $script:_RedLogPortFile  -Raw).Trim()
        $token = (Get-Content $script:_RedLogTokenFile -Raw).Trim()
        $uri     = "http://127.0.0.1:${port}/api/events"
        $headers = @{
            'Authorization' = "Bearer $token"
            'Content-Type'  = 'application/json'
        }
        # Foreground POST with short deadline — matches bash's curl 2s cap.
        # When RedLog IS listening this returns in ~10-50ms; the perceptible
        # cost only shows up when the port is stale, which is exactly the
        # case we want to spool for.
        Invoke-RestMethod -Uri $uri -Method Post -Headers $headers -Body $body -TimeoutSec 2 -ErrorAction Stop | Out-Null
        $script:_RedLogUnsaved = ''; $script:_RedLogToldReason = ''
        $script:_RedLogDelivered = $true; $script:_RedLogRecorded = $true
        $script:_RedLogDeadPort = ''
    } catch {
        # POST failed (RedLog stopped, port stale, network hiccup) → spool.
        # An HTTP status means RedLog answered; no response at all means it did not.
        $answered = $false
        try { $p = $_.Exception.PSObject.Properties['Response']; $answered = ($null -ne $p) -and ($null -ne $p.Value) } catch { }
        # A drop is seen before the 2 s deadline; at the deadline it is the wait.
        $dropped = ($asked.ElapsedMilliseconds -lt 1900) -and (_RedLogPeerDropped $_.Exception)
        if ($answered -or $dropped -or $asked.ElapsedMilliseconds -lt $script:_RedLogSlowFailureMs) {
            $script:_RedLogDeadPort = ''
        } else {
            $script:_RedLogDeadPort  = $stamp
            $script:_RedLogDeadUntil = [DateTime]::UtcNow.AddSeconds($script:_RedLogRetryAfterSec)
        }
        _RedLogNoteUndelivered $(if ($answered) { 'no-project' } else { 'unreachable' })
        _RedLogSpoolPayload -Json $body
    }
}

# --- The outbox (#25, ARCHITECTURE §4, hot path and cold path) ---
#
# Each event is written to `outbox/ps.<pid>.<seq>.<guid>.json` (UTF-8, no BOM)
# and its path handed to a sender: a runspace of this shell that runs
# `_RedLogDeliver` on each, in order, then removes the file. The prompt no
# longer waits for two POSTs, nor out their 2 s timeouts. The file is there so
# that an event this shell had not sent when it died is not lost: the next
# PowerShell to load the hook moves what a dead shell left into `pending/`,
# for RedLog's own drain, or removes it when no project was open to keep it
# for, which is what `_RedLogSpoolPayload` does.
#
# What a send leads to is told to the prompt in order, one outcome per event:
# 'live' (delivered), '' (kept in the spool) or the reason it was neither. The
# prompt waits up to 5 ms for this command's events; a later answer is said at
# the next prompt.
# REDLOG_SENDER=off, or a runspace that cannot be made, sends on the prompt.
$script:_RedLogOutboxDir = Join-Path $script:_RedLogDir 'outbox'
if (-not (Test-Path variable:script:_RedLogSender)) { $script:_RedLogSender = $null }
$script:_RedLogOutboxSeq = 0

# A sender's own copy of what `_RedLogDeliver` reads and keeps.
function _RedLogSenderScript {
    $names = '_RedLogIsRunning', '_RedLogHasProject', '_RedLogPeerDropped', '_RedLogPortStamp',
        '_RedLogNoteUndelivered', '_RedLogTimestamp', '_RedLogSpoolPayload', '_RedLogDeliver'
    $defs = foreach ($n in $names) { "function $n {`n$((Get-Item "function:$n").ScriptBlock.ToString())`n}" }
    $defs -join "`n"
}

function _RedLogOutboxStart {
    if ($env:REDLOG_SENDER -eq 'off') { return }
    if ($script:_RedLogSender) { return }
    try {
        if (-not (Test-Path $script:_RedLogOutboxDir)) {
            New-Item -ItemType Directory -Path $script:_RedLogOutboxDir -Force | Out-Null
        }
        $state = [hashtable]::Synchronized(@{
            Queue    = [System.Collections.Concurrent.BlockingCollection[string]]::new()
            Outcomes = [System.Collections.Concurrent.ConcurrentQueue[string]]::new()
            Posted   = 0
            Done     = 0
            Signal   = [System.Threading.AutoResetEvent]::new($false)
            Current  = ''
            # Set at exit: what is left is kept in `pending/`, not sent.
            Stop     = $false
            # Tests only, 0 otherwise: how long the sender holds an event it
            # has taken before it marks it `Current`.
            TakePauseMs = 0
            # How long the exit waits past the sender's last answer.
            ExitIdleMs = 2500
            # `_RedLogSlowFailureMs` for the sender, read on every send: the
            # sender is started when this file is loaded, so a value set after
            # that (a profile, a test) reaches it only here.
            SlowFailureMs = $script:_RedLogSlowFailureMs
        })
        $vars = @{
            _RedLogDir = $script:_RedLogDir; _RedLogPortFile = $script:_RedLogPortFile
            _RedLogTokenFile = $script:_RedLogTokenFile; _RedLogSpoolDir = $script:_RedLogSpoolDir
            _RedLogSpoolCap = $script:_RedLogSpoolCap; _RedLogRetryAfterSec = $script:_RedLogRetryAfterSec
        }
        $runspace = [runspacefactory]::CreateRunspace()
        $runspace.Open()
        $ps = [powershell]::Create()
        $ps.Runspace = $runspace
        [void]$ps.AddScript({
            param($Defs, $Vars, $State)
            foreach ($k in $Vars.Keys) { Set-Variable -Scope Script -Name $k -Value $Vars[$k] }
            $script:_RedLogDeadPort = ''
            $script:_RedLogDeadUntil = [DateTime]::MinValue
            $script:_RedLogUnsaved = ''; $script:_RedLogToldReason = ''
            . ([scriptblock]::Create($Defs))
            # TryTake with a timeout, not GetConsumingEnumerable: a thread
            # blocked in the latter kept the process from exiting even after
            # CompleteAdding (measured, pwsh 7.7 on macOS).
            $file = $null
            while (-not $State.Queue.IsCompleted) {
                if (-not $State.Queue.TryTake([ref]$file, 200)) { continue }
                if ($State.TakePauseMs -gt 0) { Start-Sleep -Milliseconds $State.TakePauseMs }
                $outcome = ''
                $State.Current = $file
                try {
                    $body = [System.IO.File]::ReadAllText($file)
                    $script:_RedLogUnsaved = ''
                    $script:_RedLogDelivered = $false
                    if ($State.Stop) {
                        # The shell is exiting: kept as a failed POST keeps it.
                        _RedLogSpoolPayload -Json $body
                    } else {
                        $script:_RedLogSlowFailureMs = $State.SlowFailureMs
                        _RedLogDeliver -Body $body
                        $outcome = $script:_RedLogUnsaved
                        # Delivered, as against kept: what makes the shell a
                        # recording one (`_RedLogRecorded`).
                        if (-not $outcome -and $script:_RedLogDelivered) { $outcome = 'live' }
                    }
                } catch { }
                try { [System.IO.File]::Delete($file) } catch { }
                $State.Current = ''
                $State.Outcomes.Enqueue($outcome)
                $State.Done++
                [void]$State.Signal.Set()
            }
        }).AddArgument((_RedLogSenderScript)).AddArgument($vars).AddArgument($state)
        $handle = $ps.BeginInvoke()
        $script:_RedLogSender = @{ State = $state; PowerShell = $ps; Handle = $handle }
        # At exit, the sender is given time to finish: up to 10 s, for as long
        # as it is sending an event, and 2.5 s past its last answer otherwise.
        # The send it is in is waited for, not timed: the first POST of a
        # shell also loads the web stack, and on a loaded Windows runner that
        # POST outlived the 2.5 s, so the process ended under it and the row
        # was left in the outbox for some later shell's sweep. Then the sender
        # is told to stop sending, and keeps what it has not reached in
        # `pending/` itself, as a failed POST would have put it there.
        #
        # The sender is the only one that touches a file it may have taken.
        # The exit once swept this shell's outbox while the sender ran, and a
        # file the sender had taken but not yet marked as `Current` was kept
        # twice, by the sweep and by the sender, or out of order. Only what
        # the exit takes out of the queue itself, which the sender can no
        # longer take, is moved here: that is left only when a send is still
        # running at 10 s, and that send is left to the sender, or to the next
        # shell's sweep.
        #
        # The state is read from a global: an Exiting action gets no
        # `$Event.MessageData` (measured, pwsh 7.7), and does not see this
        # file's script scope when the file was loaded from a profile.
        $global:_RedLogSenderState = $state
        Register-EngineEvent -SourceIdentifier PowerShell.Exiting -Action {
            $s = $global:_RedLogSenderState
            if (-not $s) { return }
            $all = [System.Diagnostics.Stopwatch]::StartNew()
            $idle = [System.Diagnostics.Stopwatch]::StartNew()
            $seen = $s.Done
            while ($s.Done -lt $s.Posted -and $all.ElapsedMilliseconds -lt 10000 -and ($s.Current -or $idle.ElapsedMilliseconds -lt $s.ExitIdleMs)) {
                [void]$s.Signal.WaitOne(20)
                if ($s.Done -ne $seen) { $seen = $s.Done; $idle.Restart() }
            }
            $s.Stop = $true
            while ($s.Done -lt $s.Posted -and $all.ElapsedMilliseconds -lt 10000) { [void]$s.Signal.WaitOne(20) }
            # Ends the sender's loop, which would otherwise keep the process
            # from exiting, and takes back what it has not started.
            try { $s.Queue.CompleteAdding() } catch { }
            $left = $null
            while ($s.Queue.TryTake([ref]$left)) { _RedLogOutboxKeep $left }
        } | Out-Null
    } catch {
        $script:_RedLogSender = $null
    }
}

# One event into the outbox. False, having written nothing the sender will
# see, when there is no sender or the file cannot be written: the caller then
# sends it on the prompt.
function _RedLogOutboxPut {
    param([string]$Json)
    $sender = $script:_RedLogSender
    if (-not $sender) { return $false }
    if ($sender.PowerShell.InvocationStateInfo.State -ne 'Running') { $script:_RedLogSender = $null; return $false }
    try {
        $script:_RedLogOutboxSeq++
        $name = "ps.$PID.$($script:_RedLogOutboxSeq.ToString('D10')).$([guid]::NewGuid().ToString('N')).json"
        $path = Join-Path $script:_RedLogOutboxDir $name
        [System.IO.File]::WriteAllText($path, $Json, [System.Text.UTF8Encoding]::new($false))
        $sender.State.Posted++
        $sender.State.Queue.Add($path)
        return $true
    } catch {
        return $false
    }
}

# The outcomes the sender has reached since the last prompt, applied in order
# to what `_RedLogWarnUnsaved` reads, as each send on the prompt applied its
# own. Up to `$WaitMs` for all of this shell's events to be answered.
function _RedLogOutboxTake {
    param([int]$WaitMs = 5)
    $sender = $script:_RedLogSender
    if (-not $sender) { return }
    $s = $sender.State
    if ($env:REDLOG_OUTBOX_SYNC -eq '1') { $WaitMs = 5000 }
    if ($s.Done -lt $s.Posted -and $WaitMs -gt 0) {
        $wait = [System.Diagnostics.Stopwatch]::StartNew()
        while ($s.Done -lt $s.Posted -and $wait.ElapsedMilliseconds -lt $WaitMs) { [void]$s.Signal.WaitOne(1) }
    }
    $outcome = $null
    while ($s.Outcomes.TryDequeue([ref]$outcome)) {
        if ($outcome -eq 'live') { $script:_RedLogRecorded = $true; $script:_RedLogUnsaved = ''; $script:_RedLogToldReason = '' }
        elseif ($outcome) { $script:_RedLogUnsaved = $outcome }
        else { $script:_RedLogUnsaved = ''; $script:_RedLogToldReason = '' }
    }
}

# One outbox file of `$Owner`, kept in `pending/` when it names a project, as
# `_RedLogSpoolPayload` would have kept it, and removed otherwise.
function _RedLogOutboxKeep {
    param([string]$Path, [int]$Owner = $PID)
    try {
        $json = [System.IO.File]::ReadAllText($Path)
        if ($json -match '"_identity"\s*:\s*\{[^}]*"engagementId"') {
            if (-not (Test-Path $script:_RedLogSpoolDir)) { New-Item -ItemType Directory -Path $script:_RedLogSpoolDir -Force | Out-Null }
            $count = @(Get-ChildItem -Path $script:_RedLogSpoolDir -Filter '*.json' -ErrorAction SilentlyContinue).Count
            if ($count -lt $script:_RedLogSpoolCap) {
                $dest = Join-Path $script:_RedLogSpoolDir "$(_RedLogTimestamp).$Owner.$([guid]::NewGuid().ToString('N')).json"
                [System.IO.File]::Move($Path, $dest)
                return
            }
        }
        [System.IO.File]::Delete($Path)
    } catch { }
}

# What a shell that has gone left in the outbox, kept or removed by
# `_RedLogOutboxKeep`. RedLog replays `pending/`; nothing is sent from here.
function _RedLogOutboxSweep {
    try {
        if (-not (Test-Path $script:_RedLogOutboxDir)) { return }
        foreach ($f in @(Get-ChildItem -Path $script:_RedLogOutboxDir -Filter 'ps.*.json' -ErrorAction SilentlyContinue)) {
            $parts = $f.Name.Split('.')
            $owner = 0
            if ($parts.Count -lt 5 -or -not [int]::TryParse($parts[1], [ref]$owner)) { continue }
            if ($owner -eq $PID) { continue }
            if (Get-Process -Id $owner -ErrorAction SilentlyContinue) { continue }
            _RedLogOutboxKeep -Path $f.FullName -Owner $owner
        }
    } catch { }
}

# Save the original prompt so we can chain
if (-not $script:_RedLogOriginalPrompt) {
    $script:_RedLogOriginalPrompt = (Get-Item function:prompt).ScriptBlock
}

# What the previous prompt saw, so the next one can tell whether its command
# set `$LASTEXITCODE` or only inherited it.
$script:_RedLogPrevExit  = $global:LASTEXITCODE
$script:_RedLogPrevError = if ($global:Error.Count) { $global:Error[0] } else { $null }

function prompt {
    # `$?` first: it reports only the previous statement, so any statement
    # before it — even `$lastExit = $LASTEXITCODE` — makes it true and every
    # failed command would be recorded as exit 0.
    $success = $?
    $lastExit = $LASTEXITCODE

    # A failing cmdlet sets `$?` but leaves `$LASTEXITCODE` holding the last
    # native command's code, so `cmd /c exit 3` and then a failed Get-Item was
    # recorded as 3. The code is this command's only if it changed since the
    # previous prompt, or if it did not and the command left no new error (the
    # same native code twice). `$Error[0]` by reference, not `$Error.Count`,
    # which stops growing at $MaximumErrorCount.
    $newError = $global:Error.Count -gt 0 -and -not [object]::ReferenceEquals($global:Error[0], $script:_RedLogPrevError)
    $nativeExit = $lastExit -and ($lastExit -ne $script:_RedLogPrevExit -or -not $newError)

    $entry = Get-History -Count 1 -ErrorAction SilentlyContinue
    if ($null -eq $script:_RedLogLastId) {
        # This shell's first prompt. The host draws a prompt before it reads a
        # line, so nothing in history yet was typed at one: it is what started
        # the shell handed over. A terminal app's integration starts PowerShell
        # as `-NoExit -Command "<its setup>"`, and that string is in history like
        # any line -- two apps' setup lines were being delivered to clients as
        # commands the operator ran (#886). So is the line that loaded this file
        # into a shell already running.
        # Recording starts after it. Told apart by where it came from, never by
        # what it says: every app writes its own line, and changes it.
        $script:_RedLogLastId = if ($entry) { $entry.Id } else { 0 }
    } elseif ($entry -and $entry.Id -ne $script:_RedLogLastId) {
        $cmd = $entry.CommandLine
        $duration = [int]($entry.EndExecutionTime - $entry.StartExecutionTime).TotalSeconds
        $exitCode = if ($success) { 0 } elseif ($nativeExit) { $lastExit } else { 1 }
        $own = $script:_RedLogOwnExit
        if ($own -and $own.Id -eq $entry.Id -and $own.Code -ne 0 -and $exitCode -eq 0) { $exitCode = $own.Code }

        # WHEN each thing happened, not when this prompt drew. Both rows are
        # sent here, after the command finished, so without the history's own
        # times a 30-minute scan had its start row stamped at its end, and a
        # command spooled while RedLog was closed replayed at the moment the
        # project was opened. The POSIX adapters send `source_timestamp` for
        # the same reason (shell-common.sh).
        $startedAt = ([DateTimeOffset]$entry.StartExecutionTime).ToUnixTimeMilliseconds()
        $endedAt   = ([DateTimeOffset]$entry.EndExecutionTime).ToUnixTimeMilliseconds()
        if ($entry.Id -ne $script:_RedLogWrappedId) {
            $commandId = _RedLogNewCommandId
            _RedLogSendEvent -Subtype 'command_start' -Command $cmd -Extra @{
                cwd = (Get-Location).Path
                source_timestamp = $startedAt
                command_id = $commandId
            }
            _RedLogSendEvent -Subtype 'command_end' -Command $cmd -Extra @{
                exit_code = $exitCode
                duration_sec = $duration
                source_timestamp = $endedAt
                command_id = $commandId
            }
        }
        # Said once per reason, after the command's own output.
        _RedLogOutboxTake
        _RedLogWarnUnsaved
        $script:_RedLogLastId = $entry.Id
    }

    # Restore LASTEXITCODE so we don't pollute the user's session
    $global:LASTEXITCODE = $lastExit
    # Chain to the original prompt
    $rendered = & $script:_RedLogOriginalPrompt
    # Taken last: a failed send is caught but still lands in `$Error`, and
    # must not read as the next command's error.
    $script:_RedLogPrevExit  = $lastExit
    $script:_RedLogPrevError = if ($global:Error.Count) { $global:Error[0] } else { $null }
    $rendered
}

# v0.6.94 B: Opt-in structured capture wrapper — parity with the bash
# `redlog-run` function. Runs the given command with stdout and stderr
# captured into separate temp files (each truncated at 100 KB), emits
# command_start / command_end with structured stdout/stderr/*_bytes/
# *_truncated fields, and passes the output through to the terminal so
# nothing looks different from running the command bare.
#
# The prompt hook does not report the line again: it was one command, and a
# second row for it said exit 0 beside the wrapper's real code (#95). A wrapper
# that ran bare, sending nothing, leaves the line to the prompt.
#
# Usage:
#   Redlog-Run nmap -sV target.com
#   Redlog-Run -Command 'Get-Process | Select-Object -First 5'
function Redlog-Run {
    # Deliberately NO [CmdletBinding()] + $Command parameter here — a user
    # invocation like `Redlog-Run nmap -sV target.com` would otherwise trigger
    # PowerShell's parameter binder on `-sV` and fail. Using $args means every
    # token after `Redlog-Run` reaches us verbatim, matching bash `redlog-run`.
    if ($args.Count -eq 0) {
        Write-Error 'Redlog-Run: expected a command'
        return
    }
    if (-not (_RedLogTerminalAllowed)) {
        $program = $args[0]
        $programArgs = @($args | Select-Object -Skip 1)
        & $program @programArgs
        return
    }
    $Command = @($args)
    $cmdString = ($Command -join ' ')
    $startTs   = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    # Milliseconds, as the prompt path sends them: a spooled event is placed,
    # and judged against a recorded pause, by when it happened.
    $startMs   = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()

    # If RedLog isn't reachable we still run the command transparently — the
    # wrapper's hook is dormant, so a wrapper that fails would just annoy
    # the user. We DO still spool a metadata event via the standard path so
    # the timeline eventually shows the command.
    $stdoutFile = $null
    $stderrFile = $null
    try {
        $stdoutFile = [System.IO.Path]::GetTempFileName()
        $stderrFile = [System.IO.Path]::GetTempFileName()
    } catch {
        # tempfile failed — just run the command bare and let the prompt
        # hook pick it up.
        $exe0 = $Command[0]
        if ($Command.Count -gt 1) { & $exe0 @($Command[1..($Command.Count - 1)]) }
        else { & $exe0 }
        return
    }

    # Emit command_start so the timeline shows the row entering flight.
    $commandId = _RedLogNewCommandId
    _RedLogSendEvent -Subtype 'command_start' -Command $cmdString -Extra @{
        cwd              = (Get-Location).Path
        captured_by      = 'redlog-run'
        command_id       = $commandId
        source_timestamp = $startMs
    }

    # Run the command with stream splitting. PowerShell doesn't have a clean
    # "run this argv with distinct stdout/stderr redirection" builtin the
    # way bash does — Start-Process with -RedirectStandardOutput/Error is
    # the closest match. It requires an executable path + args, so we use
    # Start-Process for external commands and fall back to an in-process
    # invocation with `2>&1 | Tee-Object` split-heuristic for cmdlets.
    $exitCode = 0
    $exe     = $Command[0]
    $exeArgs = if ($Command.Count -gt 1) { $Command[1..($Command.Count - 1)] } else { @() }

    # Detect whether $exe resolves to an external executable. Get-Command
    # returns an ApplicationInfo for external binaries, a CommandInfo of
    # other types for cmdlets/functions/aliases.
    $cmdInfo = Get-Command -Name $exe -ErrorAction SilentlyContinue
    $isExternal = $cmdInfo -and ($cmdInfo.CommandType -eq 'Application')

    try {
        if ($isExternal) {
            $sp = @{
                FilePath                = $cmdInfo.Path
                RedirectStandardOutput  = $stdoutFile
                RedirectStandardError   = $stderrFile
                NoNewWindow             = $true
                Wait                    = $true
                PassThru                = $true
            }
            if ($exeArgs.Count -gt 0) { $sp['ArgumentList'] = $exeArgs }
            $proc = Start-Process @sp
            $exitCode = $proc.ExitCode
        } else {
            # Cmdlet / function / alias — invoke in-process. PowerShell's own
            # streams don't map cleanly to two OS pipes, but redirecting the
            # error stream via `2>` and success via `>` gets close enough.
            & $exe @exeArgs 1>$stdoutFile 2>$stderrFile
            $exitCode = if ($null -ne $LASTEXITCODE) { $LASTEXITCODE } else { 0 }
        }
    } catch {
        $exitCode = 1
        # Best-effort — write the exception text into the stderr file so the
        # timeline reflects why the wrapper failed.
        try { Add-Content -Path $stderrFile -Value $_.Exception.Message } catch {}
    }

    $endTs    = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    $endMs    = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $duration = [int]($endTs - $startTs)

    # Read + truncate the captured streams. UTF-8 decode with replacement
    # fallback so invalid bytes (binary output like hexdump) do not throw.
    function _RedLogReadCapped {
        param([string]$Path, [int]$Cap)
        if (-not (Test-Path $Path)) { return @{ Text=''; Bytes=0; Truncated=$false } }
        $raw = [System.IO.File]::ReadAllBytes($Path)
        $bytes = $raw.Length
        $trunc = $bytes -gt $Cap
        if ($trunc) { $raw = $raw[0..($Cap - 1)] }
        $enc = [System.Text.Encoding]::UTF8   # default fallback = U+FFFD
        $text = $enc.GetString($raw)
        @{ Text=$text; Bytes=$bytes; Truncated=$trunc }
    }
    $so = _RedLogReadCapped -Path $stdoutFile -Cap $script:_RedLogMaxBytes
    $se = _RedLogReadCapped -Path $stderrFile -Cap $script:_RedLogMaxBytes

    # Pass output through to the terminal so the shell feels normal even if
    # the send is slow. Write-Host is intentional here (we want the visible
    # bytes, not a pipeline object).
    if ($so.Text.Length -gt 0) { Write-Host -NoNewline $so.Text }
    if ($se.Text.Length -gt 0) { [Console]::Error.Write($se.Text) }

    _RedLogSendEvent -Subtype 'command_end' -Command $cmdString -Extra @{
        exit_code        = $exitCode
        duration_sec     = $duration
        cwd              = (Get-Location).Path
        stdout           = $so.Text
        stderr           = $se.Text
        stdout_bytes     = $so.Bytes
        stderr_bytes     = $se.Bytes
        stdout_truncated = $so.Truncated
        stderr_truncated = $se.Truncated
        captured_by      = 'redlog-run'
        command_id       = $commandId
        source_timestamp = $endMs
        # The output is read only once the command has finished, so the
        # earliest it can have begun is the command's start.
        output_started_at = $startMs
    }
    $script:_RedLogWrappedId = $MyInvocation.HistoryId

    try { Remove-Item -Path $stdoutFile -Force -ErrorAction SilentlyContinue } catch {}
    try { Remove-Item -Path $stderrFile -Force -ErrorAction SilentlyContinue } catch {}

    # Propagate exit code so callers can act on it.
    $global:LASTEXITCODE = $exitCode
}

_RedLogOutboxSweep
_RedLogOutboxStart

Write-Host '[redlog] PowerShell hook active - commands will be logged to RedLog timeline' -ForegroundColor DarkGray
Write-Host '[redlog] tip: prefix a command with "Redlog-Run" for full stdout/stderr capture' -ForegroundColor DarkGray
