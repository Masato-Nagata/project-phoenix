#Requires -Version 7.0
# Abnormal-path and cleanup tests of the Launcher (task 4.18, host-side part; M4-1D). Fake Docker only: no daemon, no container, no network.
# It adds only what test_launcher.ps1 does not already test:
#   - stop -> kill escalation and the kill-failure decision (Stop-ContainerConfirmed and the whole Run), with the order of kill, lease revocation,
#     export copy, volume removal, and the locks;
#   - Remove-RunVolume called directly: a stopped container that still references the volume (real refusal semantics of the fake), wrong or missing
#     labels, another Run's volume, every removal condition on its own with no volume call at all, a failing or throwing `volume rm`, no force and no retry;
#   - tampered exports: the Run_Volume and the copied evidence are kept, the Reason_File names the step, no COMPLETE, and the next-start recovery keeps it.
# The 10-second requirement of R24.12 and the real kill-to-stop time are NOT measured here (fake time and fake order only); see
# tests/discovery-loop/plans/m4-1d-real-docker-abnormal-plan.md.
. (Join-Path $PSScriptRoot 'lib/testlib.ps1')
. (Join-Path $PSScriptRoot 'lib/fakeDocker.ps1')
Import-Module (Join-Path $script:ToolsDir 'DiscoveryCommon.psm1') -Force -DisableNameChecking
Import-Module (Join-Path $script:ToolsDir 'LeaseTiming.psm1') -Force -DisableNameChecking
Import-Module (Join-Path $script:ToolsDir 'ApprovalStore.psm1') -Force -DisableNameChecking
Import-Module (Join-Path $script:ToolsDir 'InputFileGuard.psm1') -Force -DisableNameChecking
Import-Module (Join-Path $script:ToolsDir 'RuntimeReport.psm1') -Force -DisableNameChecking
Import-Module (Join-Path $script:ToolsDir 'DiscoveryLauncher.psm1') -Force -DisableNameChecking

$utf8 = [System.Text.UTF8Encoding]::new($false)
function New-TestMutexName { 'Local\PhoenixTest-LauncherAbnormal-' + [guid]::NewGuid().ToString('N') }

# ---- helpers (the same fixtures as test_launcher.ps1; kept small because that file runs its tests at load time)
function New-TestRepo {
    $root = New-TempDir
    [void][IO.Directory]::CreateDirectory((Join-Path $root 'discovery/approvals'))
    [void][IO.Directory]::CreateDirectory((Join-Path $root 'discovery/config'))
    [void][IO.Directory]::CreateDirectory((Join-Path $root 'packages'))
    foreach ($row in (Get-InputFileTable)) {
        $fp = Join-Path $root ($row.RelPath -replace '/', '\'); [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($fp))
        [IO.File]::WriteAllText($fp, $(if ($row.Label -ceq 'run-config') { '{"schemaVersion":1,"limits":{"runSeconds":1800}}' + "`n" } else { "synthetic test input for $($row.Label)`n" }), $utf8)
    }
    $c = [ordered]@{ approver = 'Test Approver'; timestamp = '2026-01-01T00:00:00.000+09:00'; target = [ordered]@{ kind = 'gate'; gate_id = 'override-apply' }; decision = 'approved'; rationale = 'Test only.'; recorded_by = 'human' }
    $r = Invoke-ApprovalStoreRequest -StorePath (Join-Path $root 'discovery/approvals/approvals.jsonl') -Request ([ordered]@{ operation = 'append'; candidate = $c }) -MutexName (New-TestMutexName)
    if ($r.Outcome -ne 'stored') { throw "test approval not stored: $($r.Outcome)" }
    $D = 100; $settings = Get-LeaseSettings
    $rt = [long[]]@(1..300 | ForEach-Object { if ($_ -eq 1) { $D } else { [Math]::Min($D, 10) } })
    $rec = New-LeaseTimingRecord -Settings $settings -MeasuredAt '2026-01-01T00:00:00.000+09:00' -Docker ([pscustomobject]@{ serverVersion = '29.0.0-test'; os = 'test'; osType = 'linux'; kernelVersion = 'test'; architecture = 'amd64' }) `
        -ProbeImageDigest ('sha256:' + ('1' * 64)) -LeaseMount 'bind' -RoundTripsMs $rt -GapsMs @(1000) -HealthyTrials 10 -HealthyPassed 10 -StoppedTrials 5 -StoppedRefused 5 -StoppedRequests 0 -KillSamplesMs ([long[]](@(5000) * 10))
    [IO.File]::WriteAllText((Join-Path $root 'discovery/config/lease-timing.json'), (ConvertTo-CanonicalJson -Value $rec) + "`n", $utf8)
    $root
}
function Install-Fake {
    param([string]$Root)
    $fake = New-FakeDocker -Root $Root
    Set-DockerCliInvoker -Invoker $fake.Invoker
    $script:CurrentInvoker = $null
    $script:fakeNow = 0L
    Set-LauncherTimeHooks -NowMs { $script:fakeNow } -SleepMs { param($ms) $script:fakeNow += $ms }
    $fake
}
function Get-C2Record { param([string]$Root, [string]$RunId) foreach ($pth in @((Join-Path $Root "discovery/runs/$RunId.launcher.json"), (Join-Path $Root "discovery/runs/.incoming/$RunId.launcher.json"))) { if (Test-Path -LiteralPath $pth) { return [pscustomobject]@{ Text = [IO.File]::ReadAllText($pth); Rec = (ConvertFrom-JsonStrict -Text ([IO.File]::ReadAllText($pth))) } } }; $null }
function Get-CallIndex { param($Fake, [string]$Pattern) [Array]::FindIndex([string[]]@($Fake.State.Calls), [Predicate[string]]{ param($c) $c -like $Pattern }) }
function Get-CallsLike { param($Fake, [string]$Pattern) , @($Fake.State.Calls | Where-Object { $_ -like $Pattern }) }
function Test-RunLockHeld { param([string]$Root) $ls = Enter-RunLock -LockPath (Join-Path $Root 'discovery/locks/discovery-run.lock'); if ($null -eq $ls) { return $true }; $ls.Dispose(); $false }
function Test-InputsHeld { param([string]$Root) foreach ($row in (Get-InputFileTable)) { $fp = Join-Path $Root ($row.RelPath -replace '/', '\'); try { $s = [IO.File]::Open($fp, 'Open', 'Write', 'ReadWrite'); $s.Dispose(); return $false } catch { } }; $true }
function Get-TreeHash {
    param([string]$Dir)
    $base = (Resolve-Path -LiteralPath $Dir).Path.TrimEnd('\')
    (@(Get-ChildItem -LiteralPath $Dir -Recurse -File -Force | Sort-Object FullName | ForEach-Object { $_.FullName.Substring($base.Length) + ':' + (Get-Sha256HexOfFile -Path $_.FullName) }) -join "`n")
}
function Test-NoForce { param($Calls) @($Calls | Where-Object { $_ -match '(^| )-f( |$)' -or $_ -match '--force' -or $_ -like 'volume prune*' -or $_ -like 'system prune*' }).Count -eq 0 }

# A fault layer in front of the fake: `stop` and `kill` can be made to do nothing (ignored: exit 0, container keeps running) or to fail (error: exit 1).
function Set-StopKillFaults {
    param($Fake, [ValidateSet('normal', 'ignored', 'error')][string]$Stop = 'normal', [ValidateSet('normal', 'ignored', 'error')][string]$Kill = 'normal')
    $inner = $Fake.Invoker; $st = $Fake.State
    $inv = {
        param([string[]]$Arguments, $Capture)
        $mode = switch ($Arguments[0]) { 'stop' { $Stop } 'kill' { $Kill } default { 'normal' } }
        if ($mode -eq 'normal') { return (& $inner $Arguments $Capture) }
        [void]$st.Calls.Add(($Arguments -join ' '))
        if ($null -ne $st.OnCall) { & $st.OnCall ($Arguments -join ' ') $st }
        if ($mode -eq 'error') { return [pscustomobject]@{ ExitCode = 1; Output = ''; Error = 'error' } }
        [pscustomobject]@{ ExitCode = 0; Output = ''; Error = '' }
    }.GetNewClosure()
    $script:CurrentInvoker = $inv
    Set-DockerCliInvoker -Invoker $inv
}
# (M4-1D1) A fault layer for the state inspect (inspect --format {{.State.Running}}): the answer is replaced by a daemon failure (exit1), an exception (throw),
# an empty or an invalid answer, or an absence message (absent: for the asked container; absent_other: for another name). It starts after a call that matches
# -AfterCall (default: at once) and, with -First, only for that many inspect calls. It wraps the layer installed last (composes with Set-StopKillFaults).
function Set-InspectFault {
    param($Fake, [ValidateSet('exit1', 'throw', 'empty', 'garbage', 'absent', 'absent_other')][string]$Mode, [string]$AfterCall = '', [int]$First = 0)
    $inner = $(if ($null -ne $script:CurrentInvoker) { $script:CurrentInvoker } else { $Fake.Invoker })
    $ctl = @{ Armed = ($AfterCall -eq ''); Left = $First }
    $inv = {
        param([string[]]$Arguments, $Capture)
        $r = & $inner $Arguments $Capture
        if ($AfterCall -ne '' -and ($Arguments -join ' ') -like $AfterCall) { $ctl.Armed = $true }
        if ($Arguments[0] -eq 'inspect' -and $Arguments -contains '{{.State.Running}}' -and $ctl.Armed) {
            if ($First -gt 0) { if ($ctl.Left -le 0) { return $r }; $ctl.Left-- }
            switch ($Mode) {
                'exit1' { return [pscustomobject]@{ ExitCode = 1; Output = ''; Error = 'error during connect: Cannot connect to the Docker daemon. Is the docker daemon running?' } }
                'throw' { throw 'fake: docker call timed out' }
                'empty' { return [pscustomobject]@{ ExitCode = 0; Output = ''; Error = '' } }
                'garbage' { return [pscustomobject]@{ ExitCode = 0; Output = 'maybe'; Error = '' } }
                'absent' { return [pscustomobject]@{ ExitCode = 1; Output = ''; Error = ('Error: No such object: ' + $Arguments[-1]) } }
                'absent_other' { return [pscustomobject]@{ ExitCode = 1; Output = ''; Error = 'Error: No such object: someone-else' } }
            }
        }
        $r
    }.GetNewClosure()
    $script:CurrentInvoker = $inv
    Set-DockerCliInvoker -Invoker $inv
}
function New-RunningContainer {
    param($Fake, [string]$Name = 'phx-abnormal-c1')
    $Fake.State.Containers[$Name] = @{ Running = $true; ExitCode = '0'; Labels = @{}; Mounts = @(); Networks = @(); Polls = $null }
    $Name
}
# A whole Run with a container that never ends by itself (it ends at the Run time limit, with the fake clock), a sealed Run_Volume, and the stop/kill faults.
function Invoke-AbnormalRun {
    param([string]$Stop = 'normal', [string]$Kill = 'normal', [scriptblock]$OnCall, [string]$InspectMode = '', [string]$InspectAfter = '', [int]$InspectFirst = 0, [int]$Polls = 0)
    $root = New-TestRepo; $fake = Install-Fake $root; $script:abRoot = $root
    $fake.State.OnStart = { param($name, $s) $c = $s.Containers[$name]; $c.Polls = $(if ($script:abPolls -gt 0) { $script:abPolls } else { $null }); $vol = ($c.Mounts | Where-Object { $_.Destination -eq '/run/out' }).Source; [void](New-TestSealedRun -Dir $s.Volumes[$vol]) }
    $script:abSeen = @{}; $script:abPolls = $Polls
    $fake.State.OnCall = { param($call, $s)
        $ld = @(Get-ChildItem -LiteralPath (Join-Path $script:abRoot 'discovery/leases') -Directory -ErrorAction SilentlyContinue)
        $revoked = ($ld.Count -eq 1) -and (Test-Path -LiteralPath (Join-Path $ld[0].FullName 'revoked'))
        $hb = ($ld.Count -eq 1) -and (Test-Path -LiteralPath (Join-Path $ld[0].FullName 'heartbeat'))
        if ($call -like 'kill *' -and -not $script:abSeen.ContainsKey('kill')) { $script:abSeen['kill'] = @{ Revoked = $revoked; Heartbeat = $hb; LockHeld = (Test-RunLockHeld $script:abRoot); InputsHeld = (Test-InputsHeld $script:abRoot) } }
        if ($call -like 'run --rm*export-helper*' -and -not $script:abSeen.ContainsKey('copy')) { $script:abSeen['copy'] = @{ Revoked = $revoked; Heartbeat = $hb; LockHeld = (Test-RunLockHeld $script:abRoot) } }
    }
    Set-StopKillFaults -Fake $fake -Stop $Stop -Kill $Kill
    if ($InspectMode) { Set-InspectFault -Fake $fake -Mode $InspectMode -AfterCall $InspectAfter -First $InspectFirst }
    $res = Invoke-DiscoveryStart -RepoRoot $root -Profile 'run' -MutexName (New-TestMutexName) -LockPath (Join-Path $root 'discovery/locks/discovery-run.lock') -Log { param($m) } -AuditConfig 'fixture'
    $pp = Get-RunPaths -RepoRoot $root -RunId $res.RunId
    $ld = @(Get-ChildItem -LiteralPath (Join-Path $root 'discovery/leases') -Directory -ErrorAction SilentlyContinue)
    [pscustomobject]@{ Root = $root; Fake = $fake; Res = $res; P = $pp; Rr = (Get-C2Record $root $res.RunId); Lease = $(if ($ld.Count -eq 1) { $ld[0].FullName } else { $null }); Seen = $script:abSeen }
}

Invoke-TestMain {
    # ================================================================ stop -> kill, Stop-ContainerConfirmed directly (fake order only)
    $root = New-TempDir
    $f = Install-Fake $root; $n = New-RunningContainer $f
    $r = Stop-ContainerConfirmed -Container $n
    Test-Case 'stop (positive control): a container that obeys the stop is confirmed stopped, `stop --time 10` is called once, and kill is never called' ($r -eq $true -and -not $f.State.Containers[$n].Running -and (Get-CallsLike $f "stop --time 10 $n").Count -eq 1 -and (Get-CallsLike $f 'kill*').Count -eq 0)
    $f = Install-Fake $root; $n = New-RunningContainer $f; $f.State.Containers[$n].Running = $false
    $r = Stop-ContainerConfirmed -Container $n
    Test-Case 'stop: a container that is not running needs neither stop nor kill' ($r -eq $true -and (Get-CallsLike $f 'stop*').Count -eq 0 -and (Get-CallsLike $f 'kill*').Count -eq 0)
    $f = Install-Fake $root; $n = New-RunningContainer $f; Set-StopKillFaults -Fake $f -Stop 'ignored'
    $r = Stop-ContainerConfirmed -Container $n
    $iS = Get-CallIndex $f 'stop --time 10 *'; $iK = Get-CallIndex $f 'kill *'
    Test-Case 'stop ignored (SIGTERM-ignoring container): kill follows the stop, once, and the container is confirmed stopped' ($r -eq $true -and $iS -ge 0 -and $iK -gt $iS -and (Get-CallsLike $f 'kill*').Count -eq 1 -and -not $f.State.Containers[$n].Running -and (Test-NoForce $f.State.Calls))
    $f = Install-Fake $root; $n = New-RunningContainer $f; Set-StopKillFaults -Fake $f -Stop 'error'
    $r = Stop-ContainerConfirmed -Container $n
    Test-Case 'stop fails (exit 1) and the container still runs: kill is called and the container is confirmed stopped' ($r -eq $true -and (Get-CallsLike $f 'kill*').Count -eq 1 -and -not $f.State.Containers[$n].Running)
    $f = Install-Fake $root; $n = New-RunningContainer $f; Set-StopKillFaults -Fake $f -Stop 'ignored' -Kill 'error'
    $r = Stop-ContainerConfirmed -Container $n
    Test-Case 'kill fails too (negative): the stop is NOT confirmed (false), kill was tried once, the container still runs, and nothing else was called (no rm, no retry loop)' ($r -eq $false -and (Get-CallsLike $f 'kill*').Count -eq 1 -and (Get-CallsLike $f 'stop*').Count -eq 1 -and $f.State.Containers[$n].Running -and (Get-CallsLike $f 'rm*').Count -eq 0)
    $f = Install-Fake $root; $n = New-RunningContainer $f; Set-StopKillFaults -Fake $f -Stop 'ignored' -Kill 'ignored'
    $r = Stop-ContainerConfirmed -Container $n
    Test-Case 'kill ignored with exit 0 (negative): an exit code is not a confirmation; the container is still running, so the result is false' ($r -eq $false -and $f.State.Containers[$n].Running)
    $f = Install-Fake $root; $n = New-RunningContainer $f; $f.State.StopFails = $true
    $r = Stop-ContainerConfirmed -Container $n
    Test-Case 'the fake StopFails setting (the existing fault) is live: the same false result, so the cases above compare against a real fault' ($r -eq $false -and $f.State.Containers[$n].Running)
    # a leftover runtime container that cannot be stopped refuses the recovery (the existing test uses StopFails; here through the kill failure)
    $f = Install-Fake $root; $n = New-RunningContainer $f; $f.State.Containers[$n].Labels = @{ 'phoenix.discovery.role' = 'runtime' }; Set-StopKillFaults -Fake $f -Stop 'ignored' -Kill 'error'
    $threw = $false; try { [void](Stop-LeftoverRuntimeContainers) } catch { $threw = $true }
    Test-Case 'recovery: a leftover runtime container whose kill fails makes the recovery throw (the start is refused), not report it stopped' ($threw -and $f.State.Containers[$n].Running)

    # ================================================================ whole Run: stop ignored, kill works (fake order)
    $g = Invoke-AbnormalRun -Stop 'ignored'
    $iStop = Get-CallIndex $g.Fake 'stop --time 10 *'; $iKill = Get-CallIndex $g.Fake 'kill *'; $iCopy = Get-CallIndex $g.Fake 'run --rm*export-helper*'
    $k = $g.Seen['kill']; $c = $g.Seen['copy']
    Test-Case 'Run, stop ignored then kill: order stop, kill, export copy; the lease is not yet revoked at the kill and is revoked at the copy; both locks and the input handles are still held at the kill' ($iStop -ge 0 -and $iKill -gt $iStop -and $iCopy -gt $iKill -and $null -ne $k -and -not $k.Revoked -and $k.LockHeld -and $k.InputsHeld -and $null -ne $c -and $c.Revoked -and -not $c.Heartbeat -and $c.LockHeld) "$iStop $iKill $iCopy"
    Test-Case 'Run, stop ignored then kill: the stop is confirmed in the record, the lease ends revoked without a heartbeat, the Run ends non-zero (it was cut at the time limit), and the evidence is exported' ($null -ne $g.Rr -and $g.Rr.Rec['containerStopConfirmed'] -eq $true -and (Test-Path -LiteralPath (Join-Path $g.Lease 'revoked')) -and -not (Test-Path -LiteralPath (Join-Path $g.Lease 'heartbeat')) -and $g.Res.ExitCode -ne 0 -and $g.Rr.Rec['export']['outcome'] -ceq 'complete') "exit=$($g.Res.ExitCode) code=$($g.Res.Code)"
    Test-Case 'Run, stop ignored then kill: a Run cut at the time limit is not a normal end, so the volume is kept (run_not_normal) with no volume rm and no force option, and the locks are released after the record' ($g.Rr.Rec['volumeDisposition'] -ceq 'kept_for_diagnosis' -and $g.Rr.Rec['volumeCleanup']['reason'] -ceq 'run_not_normal' -and $g.Fake.State.Volumes.ContainsKey($g.P.Volume) -and (Get-CallsLike $g.Fake 'volume rm*').Count -eq 0 -and (Test-NoForce $g.Fake.State.Calls) -and -not (Test-RunLockHeld $g.Root))

    # ================================================================ whole Run: kill fails (stop not confirmed)
    $g = Invoke-AbnormalRun -Stop 'ignored' -Kill 'error'
    $cn = Get-ContainerName -RunId $g.Res.RunId
    $iKill = Get-CallIndex $g.Fake 'kill *'
    Test-Case 'Run, kill fails: the kill was tried once, the container is still running and still exists, it is not removed, and the record says the stop is NOT confirmed' ($iKill -ge 0 -and (Get-CallsLike $g.Fake 'kill*').Count -eq 1 -and $g.Fake.State.Containers.ContainsKey($cn) -and $g.Fake.State.Containers[$cn].Running -and (Get-CallsLike $g.Fake 'rm *').Count -eq 0 -and $null -ne $g.Rr -and $g.Rr.Rec['containerStopConfirmed'] -eq $false)
    Test-Case 'Run, kill fails: the lease is revoked (the writer is cut off) without a heartbeat even though the stop is unconfirmed, and no export copy, volume inspect, or volume rm is made' ((Test-Path -LiteralPath (Join-Path $g.Lease 'revoked')) -and -not (Test-Path -LiteralPath (Join-Path $g.Lease 'heartbeat')) -and (Get-CallsLike $g.Fake 'run --rm*export-helper*').Count -eq 0 -and (Get-CallsLike $g.Fake 'volume inspect --format*').Count -eq 0 -and (Get-CallsLike $g.Fake 'volume rm*').Count -eq 0)
    Test-Case 'Run, kill fails: the volume is kept with stop_not_confirmed and the record does not say removed; the exit is non-zero' ($g.Res.ExitCode -ne 0 -and $g.Rr.Rec['volumeDisposition'] -ceq 'kept_for_diagnosis' -and $g.Rr.Rec['volumeCleanup']['outcome'] -ceq 'kept' -and $g.Rr.Rec['volumeCleanup']['reason'] -ceq 'stop_not_confirmed' -and $g.Fake.State.Volumes.ContainsKey($g.P.Volume) -and -not $g.Rr.Text.Contains('"outcome":"removed"')) "exit=$($g.Res.ExitCode) code=$($g.Res.Code)"
    Test-Case 'Run, kill fails: the Run lock and the input file handles stay held (retained) and no COMPLETE exists in the export or final location' ((Test-UnstoppedRunRetained -RunId $g.Res.RunId) -and (Test-RunLockHeld $g.Root) -and (Test-InputsHeld $g.Root) -and -not (Test-Path -LiteralPath (Join-Path $g.P.Final 'COMPLETE')) -and -not (Test-Path -LiteralPath (Join-Path $g.P.Export 'COMPLETE')))

    # ================================================================ Remove-RunVolume called directly
    function New-VolCase {
        $root = New-TempDir; $fake = Install-Fake $root
        $id = New-DiscoveryRunId; $p = Get-RunPaths -RepoRoot $root -RunId $id
        $vol = New-TempDir; $fake.State.Volumes[$p.Volume] = $vol; [void](New-TestSealedRun -Dir $vol)
        $fake.State.VolumeLabels[$p.Volume] = @{ 'phoenix.discovery.role' = 'run-volume'; 'phoenix.discovery.run-id' = $id; 'phoenix.discovery.volume-kind' = 'run' }
        $ex = Invoke-RunExport -RepoRoot $root -RunId $id
        [pscustomobject]@{ Root = $root; Fake = $fake; Id = $id; P = $p; Export = $ex }
    }
    function Invoke-Rv {
        param($V, [hashtable]$Over = @{})
        $a = @{ RunId = $V.Id; Volume = $V.P.Volume; IsRun = $true; StopConfirmed = $true; Export = $V.Export; FinalPath = $V.P.Final; Normal = $true; RecordSaved = $true; ContainerOutcome = 'removed' }
        foreach ($k in $Over.Keys) { $a[$k] = $Over[$k] }
        Remove-RunVolume @a
    }
    $v = New-VolCase
    $r = Invoke-Rv $v
    Test-Case 'volume (positive control): with every condition true and the right labels the volume is removed by exactly one plain `volume rm <name>` after one identity check' ($v.Export.Outcome -ceq 'complete' -and $r.Outcome -ceq 'removed' -and $null -eq $r.Reason -and -not $v.Fake.State.Volumes.ContainsKey($v.P.Volume) -and (Get-CallsLike $v.Fake 'volume rm*').Count -eq 1 -and $v.Fake.State.Calls -contains "volume rm $($v.P.Volume)" -and (Get-CallsLike $v.Fake 'volume inspect --format*').Count -eq 1 -and (Test-NoForce $v.Fake.State.Calls))

    $v = New-VolCase
    $v.Fake.State.Containers['phoenix-discovery-stopped'] = @{ Running = $false; ExitCode = '0'; Labels = @{}; Mounts = @([ordered]@{ Type = 'volume'; Source = $v.P.Volume; Destination = '/run/out'; RW = $true }); Networks = @(); Polls = $null }
    $r = Invoke-Rv $v
    $last = $v.Fake.State.Calls[$v.Fake.State.Calls.Count - 1]
    Test-Case 'volume referenced by a STOPPED container (the caller wrongly reports the container removed): the removal is refused, the result is kept/rm_failed (not removed), the volume and its files remain, and the container is untouched' ($r.Outcome -ceq 'kept' -and $r.Reason -ceq 'rm_failed' -and $v.Fake.State.Volumes.ContainsKey($v.P.Volume) -and (Test-Path -LiteralPath (Join-Path $v.Fake.State.Volumes[$v.P.Volume] 'manifest.json')) -and $v.Fake.State.Containers.ContainsKey('phoenix-discovery-stopped'))
    Test-Case 'volume referenced by a stopped container: exactly one volume rm, no force option, no escalation (the last Docker call is that volume rm; no rm, no prune, no kill, no second attempt)' ((Get-CallsLike $v.Fake 'volume rm*').Count -eq 1 -and $last -ceq "volume rm $($v.P.Volume)" -and (Get-CallsLike $v.Fake 'rm*').Count -eq 0 -and (Test-NoForce $v.Fake.State.Calls) -and (Get-CallsLike $v.Fake 'kill*').Count -eq 0)

    $labelCases = @(
        @{ Name = 'no labels at all'; Set = { param($v) $v.Fake.State.VolumeLabels[$v.P.Volume] = @{} } },
        @{ Name = 'a wrong role label'; Set = { param($v) $v.Fake.State.VolumeLabels[$v.P.Volume]['phoenix.discovery.role'] = 'probe-volume' } },
        @{ Name = 'a missing run-id label'; Set = { param($v) $v.Fake.State.VolumeLabels[$v.P.Volume].Remove('phoenix.discovery.run-id') } },
        @{ Name = 'a missing volume-kind label'; Set = { param($v) $v.Fake.State.VolumeLabels[$v.P.Volume].Remove('phoenix.discovery.volume-kind') } },
        @{ Name = 'a label value that only differs in case (run-id upper-cased)'; Set = { param($v) $v.Fake.State.VolumeLabels[$v.P.Volume]['phoenix.discovery.run-id'] = $v.Id.ToUpperInvariant() } }
    )
    foreach ($lc in $labelCases) {
        $v = New-VolCase; & $lc.Set $v
        $r = Invoke-Rv $v
        Test-Case "volume identity: $($lc.Name) keeps the volume (volume_kind_mismatch) with no volume rm" ($r.Outcome -ceq 'kept' -and $r.Reason -ceq 'volume_kind_mismatch' -and $v.Fake.State.Volumes.ContainsKey($v.P.Volume) -and (Get-CallsLike $v.Fake 'volume rm*').Count -eq 0)
    }
    $v = New-VolCase; $other = New-DiscoveryRunId
    $r = Invoke-Rv $v @{ RunId = $other }
    Test-Case 'volume identity: another Run identifier as the target (the volume carries the labels of the first Run) is refused with no volume rm' ($r.Outcome -ceq 'kept' -and $r.Reason -ceq 'volume_kind_mismatch' -and $v.Fake.State.Volumes.ContainsKey($v.P.Volume) -and (Get-CallsLike $v.Fake 'volume rm*').Count -eq 0)
    $v = New-VolCase
    $r = Invoke-Rv $v @{ Volume = 'phoenix-run-not-this-one' }
    Test-Case 'volume identity: a volume name that does not exist is never reported removed (volume_kind_mismatch), no volume rm, and the real volume is untouched' ($r.Outcome -ceq 'kept' -and $r.Reason -ceq 'volume_kind_mismatch' -and (Get-CallsLike $v.Fake 'volume rm*').Count -eq 0 -and $v.Fake.State.Volumes.ContainsKey($v.P.Volume))

    # every removal condition on its own: kept with its reason and NO volume call (not even an identity check)
    $v = New-VolCase
    $guards = @(
        @{ Name = 'not a run profile'; Over = @{ IsRun = $false }; Reason = 'profile_probe' },
        @{ Name = 'stop not confirmed'; Over = @{ StopConfirmed = $false }; Reason = 'stop_not_confirmed' },
        @{ Name = 'no export result'; Over = @{ Export = $null }; Reason = 'export_incomplete' },
        @{ Name = 'export incomplete'; Over = @{ Export = [pscustomobject]@{ Outcome = 'incomplete'; Location = $v.P.Final } }; Reason = 'export_incomplete' },
        @{ Name = 'not a normal end'; Over = @{ Normal = $false }; Reason = 'run_not_normal' },
        @{ Name = 'provisional record not saved'; Over = @{ RecordSaved = $false }; Reason = 'record_not_saved' },
        @{ Name = 'container kept'; Over = @{ ContainerOutcome = 'kept' }; Reason = 'container_not_removed' },
        @{ Name = 'container outcome unknown'; Over = @{ ContainerOutcome = $null }; Reason = 'container_not_removed' }
    )
    foreach ($gd in $guards) {
        $r = Invoke-Rv $v $gd.Over
        Test-Case "volume condition: $($gd.Name) keeps the volume ($($gd.Reason)) and makes no volume call" ($r.Outcome -ceq 'kept' -and $r.Reason -ceq $gd.Reason -and (Get-CallsLike $v.Fake 'volume *').Count -eq 0 -and $v.Fake.State.Volumes.ContainsKey($v.P.Volume)) "reason=$($r.Reason)"
    }
    $v = New-VolCase
    [IO.File]::WriteAllText((Join-Path $v.P.Final 'extra.txt'), 'x')
    $r = Invoke-Rv $v
    Test-Case 'volume condition: a final location that no longer verifies (an unlisted file) keeps the volume (final_not_verified), no volume call, and the final location is left as found' ($r.Outcome -ceq 'kept' -and $r.Reason -ceq 'final_not_verified' -and (Get-CallsLike $v.Fake 'volume *').Count -eq 0 -and (Test-Path -LiteralPath (Join-Path $v.P.Final 'extra.txt')) -and (Test-Path -LiteralPath (Join-Path $v.P.Final 'COMPLETE')))
    $v = New-VolCase
    $v.Fake.State.FailVolumeRm = $true
    $r = Invoke-Rv $v
    Test-Case 'volume removal fails (exit 1): kept/rm_failed, the volume remains, exactly one attempt, no force option, no retry' ($r.Outcome -ceq 'kept' -and $r.Reason -ceq 'rm_failed' -and $v.Fake.State.Volumes.ContainsKey($v.P.Volume) -and (Get-CallsLike $v.Fake 'volume rm*').Count -eq 1 -and (Test-NoForce $v.Fake.State.Calls))
    $v = New-VolCase
    $v.Fake.State.ThrowOn = 'volume rm*'
    $r = Invoke-Rv $v
    Test-Case 'volume removal throws: kept/rm_failed (never removed), the volume remains, exactly one attempt' ($r.Outcome -ceq 'kept' -and $r.Reason -ceq 'rm_failed' -and $v.Fake.State.Volumes.ContainsKey($v.P.Volume) -and (Get-CallsLike $v.Fake 'volume rm*').Count -eq 1)

    # ================================================================ tampered exports: the evidence is kept (the Run_Volume and the copy), the Reason_File names the step, and recovery keeps it
    $damages = @(
        @{ Name = 'one modified file'; Mism = $true; Damage = { param($d) [IO.File]::WriteAllText((Join-Path $d 'records.jsonl'), ([IO.File]::ReadAllText((Join-Path $d 'records.jsonl'))).Replace('"n":1', '"n":7')) } },
        @{ Name = 'one unlisted file'; Mism = $true; Damage = { param($d) [IO.File]::WriteAllText((Join-Path $d 'extra.txt'), 'x') } },
        @{ Name = 'one missing listed file'; Mism = $true; Damage = { param($d) Remove-Item -LiteralPath (Get-ChildItem -LiteralPath (Join-Path $d 'blobs') | Select-Object -First 1).FullName } },
        @{ Name = 'a truncated manifest'; Mism = $false; Damage = { param($d) $mp = Join-Path $d 'manifest.json'; $t = [IO.File]::ReadAllText($mp); [IO.File]::WriteAllText($mp, $t.Substring(0, [int]($t.Length / 2))) } }
    )
    foreach ($dm in $damages) {
        $root = New-TempDir; $fake = Install-Fake $root
        $id = New-DiscoveryRunId; $p = Get-RunPaths -RepoRoot $root -RunId $id
        $vol = New-TempDir; $fake.State.Volumes[$p.Volume] = $vol; [void](New-TestSealedRun -Dir $vol); & $dm.Damage $vol
        $before = Get-TreeHash $vol
        $r = Invoke-RunExport -RepoRoot $root -RunId $id
        $reasonPath = Join-Path $r.Location 'REASON.json'
        $reason = if (Test-Path -LiteralPath $reasonPath) { ConvertFrom-JsonStrict -Text ([IO.File]::ReadAllText($reasonPath)) } else { $null }
        $copy = Get-TreeHash $p.Export
        $copyOk = ($copy -split "`n" | Where-Object { $_ -notlike '\REASON.json:*' }) -join "`n"
        Test-Case "tampered export ($($dm.Name)): incomplete at verify, kept_for_diagnosis, no COMPLETE anywhere, not accepted, and no final location" ($r.Outcome -ceq 'incomplete' -and $r.Step -ceq 'verify' -and $r.Disposition -ceq 'kept_for_diagnosis' -and -not (Test-Path -LiteralPath (Join-Path $p.Export 'COMPLETE')) -and -not (Test-Path -LiteralPath $p.Final) -and -not (Test-CompletedRun -Path $p.Export)) "outcome=$($r.Outcome) step=$($r.Step)"
        Test-Case "tampered export ($($dm.Name)): the Run_Volume content is byte-identical to before and still registered, and the incoming copy of the evidence is kept (equal to the volume) beside the Reason_File" ((Get-TreeHash $vol) -ceq $before -and $fake.State.Volumes.ContainsKey($p.Volume) -and $copyOk -ceq $before -and (Get-CallsLike $fake 'volume rm*').Count -eq 0)
        Test-Case "tampered export ($($dm.Name)): the Reason_File names the step verify, says incomplete$(if ($dm.Mism) { ', and lists at least one mismatch' })" ($null -ne $reason -and $reason['step'] -ceq 'verify' -and $reason['status'] -ceq 'incomplete' -and $reason['runId'] -ceq $id -and (-not $dm.Mism -or @($reason['mismatches']).Count -ge 1))
        $reasonBytes = [IO.File]::ReadAllBytes($reasonPath)
        [void](Set-InterruptedRuns -RepoRoot $root)
        Test-Case "tampered export ($($dm.Name)): the next start (Set-InterruptedRuns) keeps the Reason_File byte-identical, the copy, and the volume, and still accepts no Run" ((Test-BytesEqual ([IO.File]::ReadAllBytes($reasonPath)) $reasonBytes) -and $copyOk -ceq (((Get-TreeHash $p.Export) -split "`n" | Where-Object { $_ -notlike '\REASON.json:*' }) -join "`n") -and $fake.State.Volumes.ContainsKey($p.Volume) -and -not (Test-CompletedRun -Path $p.Export))
    }

    # ================================================================ M4-1D1: a failed or unclear inspect is never a confirmed stop (fake only)
    # Before the fix `Test-ContainerRunning` answered "not running" for every non-zero inspect exit, so a daemon failure confirmed a stop.
    $root = New-TempDir
    foreach ($m in @(@('exit1', 'the daemon fails (exit 1)'), @('throw', 'the call throws (timeout)'), @('empty', 'the answer is empty'), @('garbage', 'the answer is not true or false'), @('absent_other', 'an absence message names another container'))) {
        $f = Install-Fake $root; $n = New-RunningContainer $f; $f.State.Containers[$n].Running = $false   # really stopped, but nobody can tell
        Set-InspectFault -Fake $f -Mode $m[0]
        $r = Stop-ContainerConfirmed -Container $n
        Test-Case "inspect unclear ($($m[1])): the stop is NOT confirmed even though the container is stopped; stop and kill were tried, and nothing was removed" ($r -eq $false -and (Get-CallsLike $f 'stop*').Count -eq 1 -and (Get-CallsLike $f 'kill*').Count -eq 1 -and (Get-CallsLike $f 'rm*').Count -eq 0)
    }
    $f = Install-Fake $root; $n = New-RunningContainer $f
    Set-InspectFault -Fake $f -Mode 'exit1' -AfterCall 'stop *'
    $r = Stop-ContainerConfirmed -Container $n
    Test-Case 'stop succeeded but the inspect after it fails: not confirmed, and kill is called (the stop could not be verified)' ($r -eq $false -and (Get-CallsLike $f 'kill*').Count -eq 1)
    $f = Install-Fake $root; $n = New-RunningContainer $f
    Set-StopKillFaults -Fake $f -Stop 'ignored'
    Set-InspectFault -Fake $f -Mode 'exit1' -AfterCall 'kill *'
    $r = Stop-ContainerConfirmed -Container $n
    Test-Case 'kill succeeded but the inspect after it fails: not confirmed (false), kill once, no rm' ($r -eq $false -and (Get-CallsLike $f 'kill*').Count -eq 1 -and -not $f.State.Containers[$n].Running -and (Get-CallsLike $f 'rm*').Count -eq 0)
    $f = Install-Fake $root; $n = New-RunningContainer $f
    $r = Stop-ContainerConfirmed -Container $n
    Test-Case 'positive control (no fault): the same container is confirmed stopped, one stop, no kill' ($r -eq $true -and (Get-CallsLike $f 'stop*').Count -eq 1 -and (Get-CallsLike $f 'kill*').Count -eq 0)
    $f = Install-Fake $root; $n = 'phx-abnormal-gone'
    $r = Stop-ContainerConfirmed -Container $n
    Test-Case 'a container that is certainly absent (the fake says: No such object: <this name>) is confirmed, with neither stop nor kill' ($r -eq $true -and (Get-CallsLike $f 'stop*').Count -eq 0 -and (Get-CallsLike $f 'kill*').Count -eq 0)
    $f = Install-Fake $root; $n = New-RunningContainer $f; $f.State.Containers.Remove($n)
    Set-InspectFault -Fake $f -Mode 'absent'
    $r = Stop-ContainerConfirmed -Container $n
    Test-Case 'an absence message for the asked container is a confirmed absence (true), with neither stop nor kill' ($r -eq $true -and (Get-CallsLike $f 'stop*').Count -eq 0 -and (Get-CallsLike $f 'kill*').Count -eq 0)
    # recovery of leftovers
    $f = Install-Fake $root; $n = New-RunningContainer $f; $f.State.Containers[$n].Labels = @{ 'phoenix.discovery.role' = 'runtime' }
    Set-InspectFault -Fake $f -Mode 'exit1' -AfterCall 'stop *'
    $threw = $false; try { [void](Stop-LeftoverRuntimeContainers) } catch { $threw = $true }
    Test-Case 'recovery: a leftover whose state cannot be inspected after the stop makes the recovery throw (the start is refused)' $threw

    # ---- the whole Run
    $g = Invoke-AbnormalRun -InspectMode 'exit1' -InspectAfter 'stop *'
    $cn = Get-ContainerName -RunId $g.Res.RunId
    Test-Case 'Run, the state cannot be inspected after the stop: kill was tried, the record says the stop is NOT confirmed, and no export copy, volume inspect, volume rm, or container rm follows' ($null -ne $g.Rr -and $g.Rr.Rec['containerStopConfirmed'] -eq $false -and (Get-CallsLike $g.Fake 'kill*').Count -eq 1 -and (Get-CallsLike $g.Fake 'run --rm*export-helper*').Count -eq 0 -and (Get-CallsLike $g.Fake 'volume inspect --format*').Count -eq 0 -and (Get-CallsLike $g.Fake 'volume rm*').Count -eq 0 -and (Get-CallsLike $g.Fake 'rm *').Count -eq 0 -and $g.Fake.State.Containers.ContainsKey($cn))
    Test-Case 'Run, the state cannot be inspected after the stop: the lease is revoked, the volume is kept (stop_not_confirmed), the exit is non-zero, no COMPLETE, and the Run lock and the input handles stay held' ((Test-Path -LiteralPath (Join-Path $g.Lease 'revoked')) -and -not (Test-Path -LiteralPath (Join-Path $g.Lease 'heartbeat')) -and $g.Rr.Rec['volumeCleanup']['reason'] -ceq 'stop_not_confirmed' -and $g.Fake.State.Volumes.ContainsKey($g.P.Volume) -and $g.Res.ExitCode -ne 0 -and -not (Test-Path -LiteralPath (Join-Path $g.P.Export 'COMPLETE')) -and (Test-UnstoppedRunRetained -RunId $g.Res.RunId) -and (Test-RunLockHeld $g.Root) -and (Test-InputsHeld $g.Root)) "exit=$($g.Res.ExitCode) code=$($g.Res.Code)"
    # the heartbeat loop: a failing inspect is not "the container has ended"
    $g = Invoke-AbnormalRun -InspectMode 'exit1' -InspectFirst 5 -Polls 1
    Test-Case 'Run, five failing inspects while the container is already over: the wait does not end on a failure (at least 5 beats and then container_stopped), and the Run still ends complete with the volume removed (positive end)' ($null -ne $g.Rr -and $g.Rr.Rec['ended'] -ceq 'container_stopped' -and [long]$g.Rr.Rec['heartbeats'] -ge 5 -and $g.Res.Code -ceq 'complete' -and $g.Res.ExitCode -eq 0 -and -not $g.Fake.State.Volumes.ContainsKey($g.P.Volume)) "ended=$($g.Rr.Rec['ended']) beats=$($g.Rr.Rec['heartbeats']) code=$($g.Res.Code)"
    $g = Invoke-AbnormalRun -Polls 1
    Test-Case 'Run, positive control without a fault: container_stopped at the first beat, complete, the volume removed' ($g.Rr.Rec['ended'] -ceq 'container_stopped' -and [long]$g.Rr.Rec['heartbeats'] -eq 1 -and $g.Res.Code -ceq 'complete' -and -not $g.Fake.State.Volumes.ContainsKey($g.P.Volume)) "beats=$($g.Rr.Rec['heartbeats']) code=$($g.Res.Code)"

    # ---- Get-ContainerState and Test-ContainerRunning (the decision table)
    $f = Install-Fake $root; $n = New-RunningContainer $f
    $sRun = Get-ContainerState -Container $n
    $f.State.Containers[$n].Running = $false
    $sStop = Get-ContainerState -Container $n
    $sAbs = Get-ContainerState -Container 'phx-abnormal-nobody'
    Test-Case 'state: running, stopped, and certainly absent are told apart' ($sRun -ceq 'running' -and $sStop -ceq 'stopped' -and $sAbs -ceq 'absent') "$sRun $sStop $sAbs"
    $states = foreach ($m in 'exit1', 'throw', 'empty', 'garbage', 'absent_other') { $f = Install-Fake $root; $n = New-RunningContainer $f; Set-InspectFault -Fake $f -Mode $m; "$m=$(Get-ContainerState -Container $n)/$(Test-ContainerRunning -Container $n)" }
    Test-Case 'state: a daemon failure, an exception, an empty or invalid answer, and an absence message for another name are all unknown, and Test-ContainerRunning then does not say "stopped" (true)' (($states -join ',') -ceq 'exit1=unknown/True,throw=unknown/True,empty=unknown/True,garbage=unknown/True,absent_other=unknown/True') ($states -join ',')
    $f = Install-Fake $root; $n = New-RunningContainer $f
    $tRun = Test-ContainerRunning -Container $n
    $f.State.Containers[$n].Running = $false
    $tStop = Test-ContainerRunning -Container $n
    $tAbs = Test-ContainerRunning -Container 'phx-abnormal-nobody'
    Test-Case 'Test-ContainerRunning keeps its answers for a clear state: running true, stopped false, absent false' ($tRun -eq $true -and $tStop -eq $false -and $tAbs -eq $false)
    # the answer is read case-sensitively: only `true` and `false` count; TRUE, FALSE, True, False are unknown (never a stop)
    $caseRows = foreach ($w in 'TRUE', 'FALSE', 'True', 'False') {
        $ww = $w; Set-DockerCliInvoker -Invoker ({ param($a, $cap) [pscustomobject]@{ ExitCode = 0; Output = $ww; Error = '' } }.GetNewClosure())
        "$w=$(Get-ContainerState -Container 'phx-abnormal-case')/$(Test-ContainerRunning -Container 'phx-abnormal-case')"
    }
    Test-Case 'state: TRUE, FALSE, True, and False are all unknown (and Test-ContainerRunning stays true)' (($caseRows -join ',') -ceq 'TRUE=unknown/True,FALSE=unknown/True,True=unknown/True,False=unknown/True') ($caseRows -join ',')
    $stopRows = foreach ($w in 'FALSE', 'False') {
        $ww = $w; $calls = [System.Collections.Generic.List[string]]::new()
        Set-DockerCliInvoker -Invoker ({ param($a, $cap) [void]$calls.Add(($a -join ' ')); [pscustomobject]@{ ExitCode = 0; Output = $(if ($a[0] -eq 'inspect') { $ww } else { '' }); Error = '' } }.GetNewClosure())
        "$w=$(Stop-ContainerConfirmed -Container 'phx-abnormal-case')/stop=$(@($calls | Where-Object { $_ -like 'stop*' }).Count)/kill=$(@($calls | Where-Object { $_ -like 'kill*' }).Count)"
    }
    Test-Case 'a FALSE or False answer never confirms a stop: Stop-ContainerConfirmed is false, and stop and kill were both tried' (($stopRows -join ',') -ceq 'FALSE=False/stop=1/kill=1,False=False/stop=1/kill=1') ($stopRows -join ',')
    $f = Install-Fake $root; $n = New-RunningContainer $f
    $sT = Get-ContainerState -Container $n; $f.State.Containers[$n].Running = $false; $sF = Get-ContainerState -Container $n
    Test-Case 'lowercase true and false keep their meaning (running, stopped) after the case-sensitive reading' ($sT -ceq 'running' -and $sF -ceq 'stopped')
    # ---- (M4-2C3b1) the absence message of real Docker 29.9.2 is lowercase: `error: no such object: <name>`. Only the phrase is read case-insensitively; the name stays exact and case-sensitive.
    $absName = 'phx-abnormal-Case1'; $absId = ('0' * 52) + 'ee978b65853f'
    $absRows = @(
        @{ L = 'real lowercase object (no trailing newline)'; Asked = $absName; Err = "error: no such object: $absName"; Want = 'absent' },
        @{ L = 'real lowercase object (trailing newline)'; Asked = $absName; Err = "error: no such object: $absName`n"; Want = 'absent' },
        @{ L = 'existing capitalized object'; Asked = $absName; Err = "Error: No such object: $absName"; Want = 'absent' },
        @{ L = 'capitalized container'; Asked = $absName; Err = "Error: No such container: $absName"; Want = 'absent' },
        @{ L = 'lowercase container'; Asked = $absName; Err = "error: no such container: $absName"; Want = 'absent' },
        @{ L = 'exact ID'; Asked = $absId; Err = "error: no such object: $absId"; Want = 'absent' },
        @{ L = 'another name'; Asked = $absName; Err = 'error: no such object: someone-else'; Want = 'unknown' },
        @{ L = 'name with an extra suffix'; Asked = $absName; Err = "error: no such object: ${absName}x"; Want = 'unknown' },
        @{ L = 'name with an extra prefix'; Asked = $absName; Err = "error: no such object: x$absName"; Want = 'unknown' },
        @{ L = 'name differing only in case'; Asked = $absName; Err = 'error: no such object: phx-abnormal-case1'; Want = 'unknown' },
        @{ L = 'ID differing only in case'; Asked = $absId; Err = ('error: no such object: ' + $absId.ToUpperInvariant()); Want = 'unknown' },
        @{ L = 'daemon failure'; Asked = $absName; Err = 'error during connect: Cannot connect to the Docker daemon. Is the docker daemon running?'; Want = 'unknown' },
        @{ L = 'ambiguous text'; Asked = $absName; Err = "error: something about $absName"; Want = 'unknown' }
    )
    $absGot = foreach ($row in $absRows) {
        $e = $row.Err
        Set-DockerCliInvoker -Invoker ({ param($a, $cap) [pscustomobject]@{ ExitCode = 1; Output = ''; Error = $e } }.GetNewClosure())
        "$($row.L)=$(Get-ContainerState -Container $row.Asked)"
    }
    $absWant = foreach ($row in $absRows) { "$($row.L)=$($row.Want)" }
    Test-Case 'absence reading (real Docker 29.9.2 text): the phrase is case-insensitive; the exact name or ID gives absent; another name, a prefix or suffix, a case-only difference, a daemon failure, and ambiguous text stay unknown' (($absGot -join '|') -ceq ($absWant -join '|')) (($absGot | Where-Object { $absWant -cnotcontains $_ }) -join '; ')
    # a zero exit code with the absence text is not an absence (the non-zero exit condition stays)
    Set-DockerCliInvoker -Invoker ({ param($a, $cap) [pscustomobject]@{ ExitCode = 0; Output = ''; Error = "error: no such object: $absName" } }.GetNewClosure())
    Test-Case 'absence text with exit code 0 is not absent (empty answer is unknown)' ((Get-ContainerState -Container $absName) -ceq 'unknown')
    # the real lowercase text confirms an absent container for Stop-ContainerConfirmed with neither stop nor kill; a different name keeps the safe side (stop and kill tried, not confirmed)
    $absRes = foreach ($case in @(@{ L = 'real'; Err = "error: no such object: $absName" }, @{ L = 'other'; Err = 'error: no such object: someone-else' })) {
        $e = $case.Err; $calls = [System.Collections.Generic.List[string]]::new()
        Set-DockerCliInvoker -Invoker ({ param($a, $cap) [void]$calls.Add(($a -join ' ')); if ($a[0] -eq 'inspect') { [pscustomobject]@{ ExitCode = 1; Output = ''; Error = $e } } else { [pscustomobject]@{ ExitCode = 0; Output = ''; Error = '' } } }.GetNewClosure())
        "$($case.L)=$(Stop-ContainerConfirmed -Container $absName)/stop=$(@($calls | Where-Object { $_ -like 'stop*' }).Count)/kill=$(@($calls | Where-Object { $_ -like 'kill*' }).Count)"
    }
    Test-Case 'Stop-ContainerConfirmed: the real lowercase absence text is a confirmed stop with no stop and no kill; an absence text for another name is not confirmed (stop and kill tried)' (($absRes -join ',') -ceq 'real=True/stop=0/kill=0,other=False/stop=1/kill=1') ($absRes -join ',')
    Write-Host 'NOT MEASURED: the 10-second stop of R24.12, the real `docker stop` / `docker kill` time, and the refusal of a real `docker volume rm` are real-Docker measurements (task 4.18, 2.27, 4.19). The cases above prove the order and the decisions with the fake only.' -ForegroundColor Yellow
}
