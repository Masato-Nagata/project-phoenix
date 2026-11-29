#Requires -Version 7.0
<#
.SYNOPSIS
  Formal isolation measurement of task 4.16 with the real runtime (M4-2C1). REQUIRES the human approval of the M4-2C1 session for every step
  after the precheck: it runs the read-denial diagnostic container, the probes of Invoke-LabIsolation, and ONE Run through the Launcher.
.DESCRIPTION
  Order (stops at the first failure; a stop never repairs, retries, or removes anything the existing contracts keep):
    0 precheck (read-only): evidence directory, no formal record yet, Docker, the Image ID the Launcher would use equals -ExpectedImageId,
      the toolchain Image ID, the lab network, no runtime or probe container, the inputs, the inventory "before".   (-PrecheckOnly stops here)
    1 read denial: Get-ReadDenialMeasurementPlan (root parent with SETUID/SETGID only, synthetic fixture, network none), Get-ReadDenialVerdict.
    2 groups A, B, C, F: Invoke-LabIsolation -Mode Applied, record written into the evidence directory (never discovery/config/lab-isolation-applied.json).
    3 watcher (read-only, 250 ms): the new runtime container of this Run; reduced inspect kept, the raw inspect never written.
    4 one Run: Invoke-DiscoveryStart -Profile run -AuditConfig fixture (the entry of Start-DiscoveryRun.ps1) with a synthetic canary in the
      process environment; the gate reads the Approval_Store itself; a refusal stops.
    5 identity (container ID, Run id, Image ID against the Launcher record and the independent expectation), group D (Test-RuntimeRights -Profile run).
    6 canary scan of the Run outputs with positive controls; 7 bundle hash of the runtime report against -ExpectedBundleSha256 (compared, not accepted).
    8 formal record (Join-FormalChecks, New-FormalIsolationRecord) written once, CreateNew, to discovery/config/lab-isolation-applied-formal.json
      and to the evidence directory; Get-FormalAcceptance on the record read back. 9 inventory "after".
  The 4.12 (a) listener measurement of the real runtime is NOT part of this script and is recorded NOT MEASURED.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$EvidenceDir,
    [string]$ExpectedImageId = 'sha256:bb512ab4a2d975e4edef4882488d51c5f741882bbeba091620443e2c71d356be',
    [string]$ToolchainImageId = 'sha256:e90d4e6d1d809ad127ca9619b500da6b22c0891ce6a6204233f642bff1922e1d',
    [string]$ExpectedBundleSha256 = 'b943adc9cd55fbf411b75f3c8cefbb517eb15144b7bd440c87c72dfebdb36486',
    [switch]$PrecheckOnly,
    # writes discovery/config/lab-isolation-applied-formal.json in addition to the evidence copy; only after the human decision on scriptSha256
    # (4.16: "the SHA-256 ... of the script" = the script of 4.15; this runner calls the same Invoke-LabIsolation but is not that script)
    [switch]$WriteFormalRecord,
    # M4-2C1b: the canary Run only. Skips read denial and groups A, B, C, F (measured and accepted in session m4-2c1-20261129T085610Z-aa49ce) and writes
    # no record. The precheck, the gate, the identity, the end-of-Run contract, the canary and the bundle comparison are the same code as the full path.
    [switch]$CanaryOnly
)
$ErrorActionPreference = 'Stop'
$repo = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$tools = Join-Path $repo 'discovery/tools'
Import-Module (Join-Path $tools 'DiscoveryCommon.psm1') -DisableNameChecking
Import-Module (Join-Path $tools 'DiscoveryLauncher.psm1') -DisableNameChecking
Import-Module (Join-Path $PSScriptRoot 'lib/labIsolation.psm1') -DisableNameChecking
Import-Module (Join-Path $PSScriptRoot 'lib/readDenialEvidence.psm1') -DisableNameChecking
Import-Module (Join-Path $PSScriptRoot 'lib/formalIsolationRun.psm1') -DisableNameChecking
$utc = [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssZ')
$session = "m4-2c1-$utc-" + [Convert]::ToHexString([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(3)).ToLowerInvariant()
$formalPath = Join-Path $repo 'discovery/config/lab-isolation-applied-formal.json'
$S = [ordered]@{ kind = 'm4-2c1-formal-isolation-session'; sessionId = $session; startedAt = [DateTimeOffset]::UtcNow.ToString('o'); status = 'running'; stopCode = $null
    listener4_12a = 'NOT MEASURED'; m4Acceptance = 'not_complete'; steps = [ordered]@{} }
function Save-Session { $p = Join-Path $EvidenceDir "40-session-$session.json"; [System.IO.File]::WriteAllText($p, (ConvertTo-Json -InputObject $S -Depth 16) + "`n") }
function Stop-Session { param([string]$Code) $S.status = 'stopped'; $S.stopCode = $Code; $S.endedAt = [DateTimeOffset]::UtcNow.ToString('o'); Save-Session; Write-Host "STOP: $Code" -ForegroundColor Red; exit 2 }
function Get-Inventory {
    [ordered]@{
        containers = @((Invoke-DockerCli -Arguments @('ps', '-a', '--format', '{{.Names}}')).Output -split "`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ } | Sort-Object)
        volumes = @((Invoke-DockerCli -Arguments @('volume', 'ls', '--format', '{{.Name}}')).Output -split "`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ } | Sort-Object)
        networks = @((Invoke-DockerCli -Arguments @('network', 'ls', '--format', '{{.Name}}')).Output -split "`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ } | Sort-Object)
    }
}
function Get-ImageIdOf { param([string]$Ref) $r = Invoke-DockerCli -Arguments @('image', 'inspect', '--format', '{{.Id}}', $Ref); if ($r.ExitCode -ne 0) { return $null }; $r.Output.Trim() }
function Write-NewFile { param([string]$Path, [string]$Text) $fs = [System.IO.File]::Open($Path, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write); try { $b = [System.Text.UTF8Encoding]::new($false).GetBytes($Text); $fs.Write($b, 0, $b.Length) } finally { $fs.Dispose() } }

# ---- 0 precheck (read-only)
if (-not (Test-Path -LiteralPath $EvidenceDir -PathType Container)) { throw 'the evidence directory must exist' }
$EvidenceDir = [System.IO.Path]::GetFullPath($EvidenceDir)
$pre = [ordered]@{}; $S.steps['precheck'] = $pre
$evFormal = Join-Path $EvidenceDir 'lab-isolation-applied-formal.json'
$pre['formalRecordAbsent'] = -not (Test-Path -LiteralPath $formalPath) -and -not (Test-Path -LiteralPath $evFormal)
$dv = Invoke-DockerCli -Arguments @('version', '--format', '{{.Server.Version}}')
$pre['dockerServerVersion'] = $dv.Output.Trim()
$lc = Get-LauncherConstants
$pre['launcherRuntimeImageRef'] = $lc.RuntimeImage
$pre['launcherRuntimeImageId'] = Get-ImageIdOf $lc.RuntimeImage
$pre['expectedImageId'] = $ExpectedImageId
$pre['launcherImageMatchesExpected'] = ($pre['launcherRuntimeImageId'] -ceq $ExpectedImageId)
$pre['toolchainImageRef'] = $lc.ProbeImage
$pre['toolchainImageId'] = Get-ImageIdOf $lc.ProbeImage
$pre['toolchainImageMatchesExpected'] = ($pre['toolchainImageId'] -ceq $ToolchainImageId)
$net = Invoke-DockerCli -Arguments @('network', 'inspect', '--format', '{{.Internal}}|{{.EnableIPv6}}', 'phoenix-discovery-lab')
$pre['labNetwork'] = $(if ($net.ExitCode -eq 0) { $net.Output.Trim() } else { 'absent' })
$pre['runtimeContainers'] = @((Invoke-DockerCli -Arguments @('ps', '-a', '-q', '--filter', 'label=phoenix.discovery.role=runtime')).Output -split "`n" | Where-Object { $_.Trim() }).Count
$pre['probeContainers'] = @((Invoke-DockerCli -Arguments @('ps', '-a', '-q', '--filter', 'label=phoenix.discovery.role=isolation-probe')).Output -split "`n" | Where-Object { $_.Trim() }).Count
$pre['runConfigSha256'] = (Get-FileHash -LiteralPath (Join-Path $repo 'discovery/config/run-config.json') -Algorithm SHA256).Hash.ToLowerInvariant()
$pre['auditConfigFixtureSha256'] = (Get-FileHash -LiteralPath (Join-Path $repo 'discovery/config/audit-config.mock.json') -Algorithm SHA256).Hash.ToLowerInvariant()
$pre['scriptSha256'] = [ordered]@{ runner = (Get-FileHash -LiteralPath $PSCommandPath -Algorithm SHA256).Hash.ToLowerInvariant()
    labIsolation = (Get-FileHash -LiteralPath (Join-Path $PSScriptRoot 'lib/labIsolation.psm1') -Algorithm SHA256).Hash.ToLowerInvariant()
    formalIsolationRun = (Get-FileHash -LiteralPath (Join-Path $PSScriptRoot 'lib/formalIsolationRun.psm1') -Algorithm SHA256).Hash.ToLowerInvariant() }
$S['scripts'] = @(foreach ($rel in 'tests/discovery-loop/run_m4_formal_isolation.ps1', 'tests/discovery-loop/lib/formalIsolationRun.psm1', 'tests/discovery-loop/lib/labIsolation.psm1', 'tests/discovery-loop/lib/labProbe.cjs',
        'tests/discovery-loop/lib/readDenialEvidence.psm1', 'tests/discovery-loop/lib/readDenialFixture.cjs', 'discovery/tools/DiscoveryLauncher.psm1', 'discovery/tools/DiscoveryCommon.psm1', 'discovery/tools/Start-DiscoveryRun.ps1',
        'tests/discovery-loop/test_discovery_network_isolation.ps1') {
    [ordered]@{ path = $rel; sha256 = (Get-FileHash -LiteralPath (Join-Path $repo $rel) -Algorithm SHA256).Hash.ToLowerInvariant(); executed = ($rel -cnotlike '*Start-DiscoveryRun.ps1' -and $rel -cnotlike '*test_discovery_network_isolation.ps1') } })
$S['inventoryBefore'] = Get-Inventory
Save-Session
if ($dv.ExitCode -ne 0) { Stop-Session 'docker_unavailable' }
if (-not $CanaryOnly -and -not $pre['formalRecordAbsent']) { Stop-Session 'formal_record_exists' }   # a canary-only session writes no record
if (-not $pre['launcherImageMatchesExpected']) { Stop-Session 'launcher_runtime_image_mismatch' }
if (-not $pre['toolchainImageMatchesExpected']) { Stop-Session 'toolchain_image_mismatch' }
if ($pre['labNetwork'] -cne 'true|false') { Stop-Session 'lab_network_not_as_expected' }
if ($pre['runtimeContainers'] -ne 0 -or $pre['probeContainers'] -ne 0) { Stop-Session 'leftover_containers' }
if ($PrecheckOnly) { $S.status = 'precheck_passed'; Save-Session; Write-Host 'precheck passed'; exit 0 }

$S['mode'] = $(if ($CanaryOnly) { 'canary_only' } else { 'full' })
$lab = $null
if (-not $CanaryOnly) {
# ---- 1 read denial (independent diagnostic container; synthetic fixture only)
$fxId = 'm42c1-' + [Convert]::ToHexString([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(6)).ToLowerInvariant()
$rdPlan = Get-ReadDenialMeasurementPlan -ToolchainImageId $ToolchainImageId -ProbeScriptHostPath (Join-Path $PSScriptRoot 'lib/readDenialFixture.cjs') -FixtureId $fxId
$rdRun = Invoke-DockerCli -Arguments $rdPlan.Steps[0].DockerArgs
$rd = Get-ReadDenialVerdict -StdOut $rdRun.Output -ExitCode $rdRun.ExitCode -FixtureId $fxId
[System.IO.File]::WriteAllText((Join-Path $EvidenceDir "50-read-denial-$session.json"), (ConvertTo-Json -InputObject ([ordered]@{ sessionId = $session; fixtureId = $fxId; toolchainImageId = $ToolchainImageId; dockerArgs = @($rdPlan.Steps[0].DockerArgs | Where-Object { $_ -notlike 'PHX_FIXTURE_SPEC=*' }); exitCode = $rdRun.ExitCode; verdict = $rd; notCovered = $rdPlan.NotCovered }) -Depth 16) + "`n")
$S.steps['readDenial'] = [ordered]@{ fixtureId = $fxId; status = $rd.Status; credentials = $rd.Credentials.Status }
if ($rd.Status -cne 'denied_verified' -or $rd.Credentials.Status -cne 'verified') { Stop-Session "read_denial_$($rd.Status)" }
Save-Session

# ---- 2 groups A, B, C, F (the probe-profile group D of this call is dropped later)
$labLog = [System.Collections.Generic.List[string]]::new()
$labPath = Join-Path $EvidenceDir "51-lab-applied-probe-$session.json"
$lab = Invoke-LabIsolation -Mode Applied -RepoRoot $repo -RecordPath $labPath -Log { param($m) $labLog.Add([string]$m); Write-Host $m }
[System.IO.File]::WriteAllLines((Join-Path $EvidenceDir "51-lab-applied-probe-$session.log"), $labLog)
$S.steps['lab'] = [ordered]@{ exitCode = $lab.ExitCode; code = $lab.Code; record = $labPath; failed = @($lab.Checks | Where-Object { $_['status'] -ceq 'FAIL' } | ForEach-Object { $_['id'] }) }
if ($lab.ExitCode -ne 0) { Stop-Session "lab_$($lab.Code)" }
Save-Session
}

# ---- 3 watcher (read-only)
$beforeIds = @((Invoke-DockerCli -Arguments @('ps', '-a', '-q', '--no-trunc')).Output -split "`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ })
$canaryName = 'PHOENIX_M4_2C1_SYNTHETIC_CANARY_API_KEY'
$canaryValue = 'PHXM42C1' + [guid]::NewGuid().ToString('N')
if (Test-Path -LiteralPath "env:$canaryName") { Stop-Session 'canary_name_preset' }
$sync = [hashtable]::Synchronized(@{ Ready = $false; Stop = $false; Finished = $false; Seen = [System.Collections.ArrayList]::new(); Error = $null })
$job = Start-ThreadJob -ArgumentList $sync, $beforeIds, $PSScriptRoot, $tools, @($canaryValue, $canaryName) -ScriptBlock {
    param($sync, $beforeIds, $here, $tools, $needles)
    try {
        Import-Module (Join-Path $tools 'DiscoveryCommon.psm1') -DisableNameChecking
        Import-Module (Join-Path $here 'lib/formalIsolationRun.psm1') -DisableNameChecking
        $done = @{}; $sw = [System.Diagnostics.Stopwatch]::StartNew()
        while (-not $sync.Stop -and $sw.Elapsed.TotalSeconds -lt 900) {
            $ids = @((& docker ps -a -q --no-trunc --filter 'label=phoenix.discovery.role=runtime' 2>$null) | ForEach-Object { "$_".Trim() } | Where-Object { $_ })
            $sync.Ready = $true
            foreach ($id in $ids) {
                if ($beforeIds -contains $id -or $done.ContainsKey($id)) { continue }
                $raw = (& docker inspect $id --format '{{json .}}' 2>$null) -join "`n"
                if (-not $raw) { continue }
                $j = ConvertFrom-JsonStrict -Text $raw
                if ($j['State']['Running'] -ne $true -and $j['State']['Status'] -ceq 'created') { continue }   # wait for the started container (next tick)
                $red = ConvertTo-ReducedRuntimeInspect -Inspect $j
                $part = New-CanaryTextPart 'inspect' $raw
                $scan = Find-CanaryLeak -Parts @($part) -Needles $needles -RequiredLabels @('inspect')
                $ctl = Test-CanaryControls -Parts @($part) -Needle $needles[0] -RequiredLabels @('inspect')
                $raw = $null; $j = $null; $part = $null
                # docker logs --follow of exactly this container ID, read into memory only (never written); it ends when the container stops.
                $lp = [System.Diagnostics.Process]::new(); $lp.StartInfo.FileName = 'docker'; foreach ($x in 'logs', '--follow', $id) { $lp.StartInfo.ArgumentList.Add($x) }
                $lp.StartInfo.RedirectStandardOutput = $true; $lp.StartInfo.RedirectStandardError = $true; $lp.StartInfo.UseShellExecute = $false
                $lo = [System.IO.MemoryStream]::new(); $le = [System.IO.MemoryStream]::new(); $lstarted = $false
                try { $lstarted = $lp.Start() } catch { $lstarted = $false }
                if ($lstarted) { $t1 = $lp.StandardOutput.BaseStream.CopyToAsync($lo); $t2 = $lp.StandardError.BaseStream.CopyToAsync($le) }
                [void]$sync.Seen.Add([pscustomobject]@{ Id = $id; At = [DateTimeOffset]::UtcNow.ToString('o'); Ok = $red.Ok; Problems = $red.Problems; Reduced = $red.Reduced; InspectCanary = $scan.Status; InspectCanaryControls = $ctl.Ok
                        Logs = [pscustomobject]@{ Started = $lstarted; Proc = $lp; Out = $lo; Err = $le; T1 = $(if ($lstarted) { $t1 } else { $null }); T2 = $(if ($lstarted) { $t2 } else { $null }) } })
                $done[$id] = $true
            }
            Start-Sleep -Milliseconds 250
        }
    } catch { $sync.Error = $_.Exception.Message; $sync.Ready = $true }
    # finish the log readers: wait for their natural end (the container stopped), at most 60 s; a reader still running then is killed and is a failure
    foreach ($s in @($sync.Seen)) {
        $L = $s.Logs; $st = 'not_started'; $code = $null; $ob = 0; $eb = 0; $scanS = $null; $ctlOk = $false
        if ($L.Started) {
            $ended = $L.Proc.WaitForExit(60000)
            if (-not $ended) { try { $L.Proc.Kill() } catch { }; [void]$L.Proc.WaitForExit(5000) }
            try { [void][System.Threading.Tasks.Task]::WaitAll(@($L.T1, $L.T2), 10000) } catch { }
            $code = $(if ($L.Proc.HasExited) { $L.Proc.ExitCode } else { $null })
            $ob = $L.Out.Length; $eb = $L.Err.Length
            $st = if (-not $ended) { 'failed_timeout' } elseif ($code -ne 0) { 'failed_exit' } elseif ($ob + $eb -eq 0) { 'empty' } else { 'complete' }
            $parts = @([pscustomobject]@{ Label = 'runtime-stdout'; Bytes = $L.Out.ToArray() }, [pscustomobject]@{ Label = 'runtime-stderr'; Bytes = $L.Err.ToArray() })
            $scanS = (Find-CanaryLeak -Parts $parts -Needles $needles -RequiredLabels @('runtime-stdout', 'runtime-stderr')).Status
            $ctlOk = (Test-CanaryControls -Parts $parts -Needle $needles[0] -RequiredLabels @('runtime-stdout', 'runtime-stderr')).Ok
            $parts = $null; $L.Out.Dispose(); $L.Err.Dispose(); $L.Proc.Dispose()
        }
        $s | Add-Member -NotePropertyName LogResult -NotePropertyValue ([pscustomobject]@{ Status = $st; ExitCode = $code; StdoutBytes = $ob; StderrBytes = $eb; Canary = $scanS; CanaryControlsOk = $ctlOk })
        $s.Logs = $null
    }
    $sync.Finished = $true
}
$w = [System.Diagnostics.Stopwatch]::StartNew(); while (-not $sync.Ready -and $w.Elapsed.TotalSeconds -lt 30) { Start-Sleep -Milliseconds 100 }
if (-not $sync.Ready -or $sync.Error) { $sync.Stop = $true; Stop-Session 'watcher_not_ready' }

# ---- 4 one Run through the Launcher (the gate reads the Approval_Store itself; nothing of it is printed here)
$runLog = [System.Collections.Generic.List[string]]::new(); $all = @()
try {
    [Environment]::SetEnvironmentVariable($canaryName, $canaryValue, 'Process')
    $all = @(Invoke-DiscoveryStart -RepoRoot $repo -Profile run -MutexName 'Local\ProjectPhoenixGroundTruthEvaluation' -LockPath (Join-Path $repo 'discovery/locks/discovery-run.lock') -AuditConfig 'fixture' -Log { param($m) $runLog.Add([string]$m) } *>&1)
} finally { [Environment]::SetEnvironmentVariable($canaryName, [NullString]::Value, 'Process') }
Start-Sleep -Milliseconds 600; $sync.Stop = $true; [void](Wait-Job $job -Timeout 120); $jobState = [string]$job.State; Remove-Job $job -Force
$res = @($all | Where-Object { $_ -is [pscustomobject] -and $_.PSObject.Properties.Name -contains 'Code' })
$streams = @($all | Where-Object { -not ($_ -is [pscustomobject] -and $_.PSObject.Properties.Name -contains 'Code') } | ForEach-Object { [string]$_ })
[System.IO.File]::WriteAllLines((Join-Path $EvidenceDir "52-launcher-$session.log"), $runLog)
$S.steps['run'] = [ordered]@{ canaryVariableRemoved = -not (Test-Path -LiteralPath "env:$canaryName"); results = $res.Count; code = $(if ($res.Count -eq 1) { $res[0].Code } else { $null }); exitCode = $(if ($res.Count -eq 1) { $res[0].ExitCode } else { $null }); runId = $(if ($res.Count -eq 1 -and $res[0].PSObject.Properties.Name -contains 'RunId') { $res[0].RunId } else { $null }) }
Save-Session
if ($res.Count -ne 1 -or $res[0].Code -cne 'complete') { Stop-Session "run_$($S.steps['run'].code)" }
$runId = [string]$res[0].RunId
$paths = Get-RunPaths -RepoRoot $repo -RunId $runId
$recPath = Join-Path $paths.Runs "$runId.launcher.json"
$lrec = ConvertFrom-JsonStrict -Text ([System.IO.File]::ReadAllText($recPath))
# the end of the Run by the existing contract: stop confirmed, export complete, container removed, Run_Volume removed after the verified export
$S.steps['runEnd'] = [ordered]@{ containerStopConfirmed = $lrec['containerStopConfirmed']; export = $lrec['export']['outcome']; containerRemoval = $lrec['containerRemoval']['outcome']; volumeDisposition = $lrec['volumeDisposition']; completeMarker = (Test-Path -LiteralPath (Join-Path $paths.Final 'COMPLETE')) }
Save-Session
if ($lrec['containerStopConfirmed'] -ne $true -or [string]$lrec['export']['outcome'] -cne 'complete' -or -not $S.steps['runEnd']['completeMarker']) { Stop-Session 'run_end_not_as_contract' }

# ---- 5 identity and group D
$seen = @($sync.Seen)
$S.steps['inspect'] = [ordered]@{ newRuntimeContainers = $seen.Count; watcherError = $sync.Error; watcherFinished = $sync.Finished; watcherJobState = $jobState }
if ($seen.Count -ne 1) { Stop-Session 'inspect_not_obtained' }
$w0 = $seen[0]
$cid = [string]$lrec['containerId']
$gateId = [string]$lrec['runtimeImage']['gateImageId']; $createdId = [string]$lrec['runtimeImage']['createdContainerImageId']
$idd = Get-RuntimeIdentityDecision -ReduceOk ([bool]$w0.Ok) -Reduced $w0.Reduced -WatchedId ([string]$w0.Id) -ContainerId $cid -RunId $runId -ImageId $ExpectedImageId -GateImageId $gateId -CreatedImageId $createdId
$idp = $idd.Problems
$S.steps['inspect'] += [ordered]@{ containerId = $cid; runId = $runId; gateImageId = $gateId; createdContainerImageId = $createdId; watchedAt = $w0.At; reduceProblems = $w0.Problems; identityProblems = $idp; identityProceed = $idd.Proceed }
if ($w0.Ok) { [System.IO.File]::WriteAllText((Join-Path $EvidenceDir "53-runtime-inspect-reduced-$session.json"), (ConvertTo-CanonicalJson -Value (ConvertFrom-JsonStrict -Text (ConvertTo-Json -InputObject $w0.Reduced -Depth 32 -Compress))) + "`n") }
Save-Session
if (-not $idd.Proceed) { Stop-Session 'runtime_identity_mismatch' }
$exp = New-RunExpectation -ImageId $ExpectedImageId -RunId $runId
$d = Test-RuntimeRights -ProbeJson $w0.Reduced -Profile run -RunExpect $exp
$S.steps['groupD'] = [ordered]@{ results = @($d | ForEach-Object { "$($_['id'])=$($_['status'])" }) }

# ---- 6 canary
$parts = [System.Collections.Generic.List[object]]::new()
$runDir = if (Test-Path -LiteralPath $paths.Final) { $paths.Final } else { $paths.Export }
foreach ($f in @(Get-ChildItem -LiteralPath $runDir -Recurse -File -Force -ErrorAction SilentlyContinue)) { $parts.Add((New-CanaryFilePart -Label ('file:run/' + [IO.Path]::GetRelativePath($runDir, $f.FullName).Replace('\', '/')) -Path $f.FullName)) }
$parts.Add((New-CanaryFilePart -Label 'file:launcher-record' -Path $recPath))
foreach ($f in @(Get-ChildItem -LiteralPath $paths.Lease -Recurse -File -Force -ErrorAction SilentlyContinue)) { $parts.Add((New-CanaryFilePart -Label ('file:lease/' + [IO.Path]::GetRelativePath($paths.Lease, $f.FullName).Replace('\', '/')) -Path $f.FullName)) }
$parts.Add((New-CanaryTextPart 'log' ($runLog -join "`n"))); $parts.Add((New-CanaryTextPart 'streams' ($streams -join "`n"))); $parts.Add((New-CanaryTextPart 'result' (ConvertTo-Json -InputObject $res[0] -Depth 8)))
$reqL = @('log', 'streams', 'result', 'file:launcher-record'); $reqP = @('file:run/', 'file:lease/')
$scan = Find-CanaryLeak -Parts $parts.ToArray() -Needles @($canaryValue, $canaryName) -RequiredLabels $reqL -RequiredPrefixes $reqP
$ctl = Test-CanaryControls -Parts $parts.ToArray() -Needle $canaryValue -RequiredLabels $reqL -RequiredPrefixes $reqP
$lr = $w0.LogResult; $cap = $lrec['runtimeReport']['capture']
$logsMatchLauncher = ($null -ne $lr -and $lr.StdoutBytes -eq [long]$cap['stdoutBytes'] -and $lr.StderrBytes -eq [long]$cap['stderrBytes'])
$S.steps['runtimeLogs'] = [ordered]@{ status = $lr.Status; exitCode = $lr.ExitCode; stdoutBytes = $lr.StdoutBytes; stderrBytes = $lr.StderrBytes; launcherCaptureStdoutBytes = $cap['stdoutBytes']; launcherCaptureStderrBytes = $cap['stderrBytes']
    sizesEqualLauncherCapture = $logsMatchLauncher; canary = $lr.Canary; canaryControlsOk = $lr.CanaryControlsOk; persisted = $false }
$S.steps['canary'] = [ordered]@{ variableName = 'synthetic (name not recorded)'; parts = $parts.Count; partLabels = @($parts | ForEach-Object { $_.Label }); status = $scan.Status; hits = $scan.Hits
    controls = $ctl.Controls; controlsOk = $ctl.Ok; controlFailures = $ctl.Failures; runtimeInspect = $w0.InspectCanary; runtimeInspectControlOk = $w0.InspectCanaryControls
    runtimeLogs = $lr.Status; runtimeLogsCanary = $lr.Canary; notScanned = @('Docker daemon state and daemon logs') }
$canaryName = $null; $canaryValue = $null
Save-Session
if (@($scan.Status, $w0.InspectCanary, $lr.Canary) -ccontains 'leak') { Stop-Session 'canary_leak_detected' }
$S.steps['canary']['pass4_13'] = ($scan.Status -ceq 'clean' -and $ctl.Ok -and $w0.InspectCanary -ceq 'clean' -and $w0.InspectCanaryControls -and $lr.Status -ceq 'complete' -and $lr.Canary -ceq 'clean' -and $lr.CanaryControlsOk -and $logsMatchLauncher)
Save-Session   # an incomplete scan is not a leak: it is recorded (pass4_13 false) and the independent isolation steps continue

# ---- 7 bundle hash reported by the runtime, against the independent expectation (comparison only)
$man = ConvertFrom-JsonStrict -Text ([System.IO.File]::ReadAllText((Join-Path $runDir 'manifest.json')))
$ia = @($man['isolationChecks'] | Where-Object { $_['id'] -ceq 'import_analysis' })
$rb = if ($ia.Count -eq 1) { [string]$ia[0]['measured']['bundleSha256'] } else { $null }
$S.steps['bundle'] = [ordered]@{ reported = $rb; filesTotal = $(if ($ia.Count -eq 1) { $ia[0]['measured']['filesTotal'] } else { $null }); expected = $ExpectedBundleSha256; equal = ($rb -ceq $ExpectedBundleSha256); note = 'compared only; not the formal verification of 4.14' }
Save-Session
if ($rb -cne $ExpectedBundleSha256) { Stop-Session 'bundle_hash_mismatch' }
if ($CanaryOnly) { $S['inventoryAfter'] = Get-Inventory; $S.status = $(if ($S.steps['canary']['pass4_13']) { 'canary_completed_pass' } else { 'canary_completed_not_pass' }); $S.endedAt = [DateTimeOffset]::UtcNow.ToString('o'); Save-Session; Write-Host "session $session : canary pass4_13=$($S.steps['canary']['pass4_13'])"; exit $(if ($S.steps['canary']['pass4_13']) { 0 } else { 1 }) }

# ---- 8 formal record
$jn = Join-FormalChecks -LabChecks $lab.Checks -RunDChecks $d
if (-not $jn.Ok) { $S.steps['record'] = [ordered]@{ joinProblems = $jn.Problems }; Stop-Session 'join_failed' }
$ev = New-IsolationEvidence -DockerVersion $pre['dockerServerVersion'] -RuntimeImageId $ExpectedImageId `
    -ComposeBaseSha256 (Get-FileHash -LiteralPath (Join-Path $repo 'infra/docker-compose.yml') -Algorithm SHA256).Hash.ToLowerInvariant() `
    -ComposeOverrideSha256 (Get-FileHash -LiteralPath (Join-Path $repo 'infra/docker-compose.discovery.yml') -Algorithm SHA256).Hash.ToLowerInvariant() `
    -ScriptSha256 $pre['scriptSha256']['runner']
$rec = New-FormalIsolationRecord -Checks $jn.Checks -Evidence $ev
$text = (ConvertTo-CanonicalJson -Value (ConvertFrom-JsonStrict -Text (ConvertTo-Json -InputObject $rec -Depth 32 -Compress))) + "`n"
Write-NewFile -Path $evFormal -Text $text
if ($WriteFormalRecord) { Write-NewFile -Path $formalPath -Text $text }
$back = ConvertFrom-JsonStrict -Text ([System.IO.File]::ReadAllText($evFormal))
$acc = Get-FormalAcceptance -Record $back -Inspect $w0.Reduced -RunExpect $exp
$S.steps['record'] = [ordered]@{ path = $(if ($WriteFormalRecord) { $formalPath } else { 'not written (scriptSha256 decision pending)' }); evidenceCopy = $evFormal; scriptSha256Source = 'runner (tests/discovery-loop/run_m4_formal_isolation.ps1)'; sha256 = (Get-FileHash -LiteralPath $evFormal -Algorithm SHA256).Hash.ToLowerInvariant(); checks = @($jn.Checks).Count
    structureValid = $acc.StructureValid; structureProblems = $acc.StructureProblems; accepted = $acc.Accepted; failures = $acc.Failures; residual = $acc.Residual; notMeasured = $acc.NotMeasured }

# ---- 9 inventory after
$S['inventoryAfter'] = Get-Inventory
$S.status = $(if ($acc.Accepted) { 'completed_accepted' } else { 'completed_not_accepted' }); $S.endedAt = [DateTimeOffset]::UtcNow.ToString('o')
Save-Session
Write-Host "session $session : structureValid=$($acc.StructureValid) accepted=$($acc.Accepted) listener=NOT MEASURED"
exit $(if ($acc.Accepted) { 0 } else { 1 })
