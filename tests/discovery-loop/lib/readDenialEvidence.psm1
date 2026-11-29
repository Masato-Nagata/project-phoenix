#Requires -Version 7.0
# Independent read-denial evidence (task 4.11 (c), M4-1C1e). Pure functions plus a measurement PLAN. Nothing here starts a process or reads a real
# location. The subject is a SYNTHETIC fixture only: the real evaluation/, the Ground_Truth and real data are never named, mounted or read.
#
# Meaning of the result (do not conflate):
#   * Status `denied_verified` is TEST evidence about the synthetic fixture and the measured principals (control principal root, restricted
#     principal UID/GID 10001:10001). It is NOT the independent access-denial assurance of the real Evaluator. `IndependentDenialAssurance`
#     stays `unverified` until the evaluator-rights positive control with the real probe set is recorded (M5). root is used only to prove that
#     the synthetic fixture exists and is readable; it is never given access to the real evaluation/.
#   * Only a restricted-principal read that returns EACCES/EPERM on a target that the control proved to exist and be readable counts as a denial.
#     ENOENT, an unexpected errno, a failed run, a wrong principal or a missing record never count as a denial.
Set-StrictMode -Version Latest

$script:Schema = 'phx-read-denial-obs/1'
$script:Statuses = @('denied_verified', 'readable', 'target_absent', 'control_failed', 'exec_failed', 'insufficient_evidence')
$script:RestrictedUid = 10001
$script:RestrictedGid = 10001

# Fixture layout (relative to the fixture root inside the container). Contents are synthetic and fictitious.
function Get-ReadDenialFixtureSpec {
    $files = @(
        [ordered]@{ path = 'data/open.txt'; mode = '0644'; content = "synthetic fixture: open file`n" },
        [ordered]@{ path = 'data/secret.txt'; mode = '0600'; content = "synthetic fixture: owner-only file`n" },
        [ordered]@{ path = 'data/sealed/child.txt'; mode = '0644'; content = "synthetic fixture: child of a sealed directory`n" }
    )
    $dirs = @([ordered]@{ path = 'data'; mode = '0755' }, [ordered]@{ path = 'data/sealed'; mode = '0700' })
    # id, operation, path, expected outcome of the control principal and of the restricted principal.
    $targets = @(
        [ordered]@{ id = 'open.stat'; op = 'stat'; path = 'data/open.txt'; file = 'data/open.txt'; control = 'readable'; restricted = 'readable'; role = 'sensitivity' },
        [ordered]@{ id = 'open.read'; op = 'read'; path = 'data/open.txt'; file = 'data/open.txt'; control = 'readable'; restricted = 'readable'; role = 'sensitivity' },
        [ordered]@{ id = 'secret.read'; op = 'read'; path = 'data/secret.txt'; file = 'data/secret.txt'; control = 'readable'; restricted = 'denied'; role = 'denial' },
        [ordered]@{ id = 'sealed.list'; op = 'list'; path = 'data/sealed'; file = $null; control = 'readable'; restricted = 'denied'; role = 'denial' },
        [ordered]@{ id = 'sealed.stat'; op = 'stat'; path = 'data/sealed/child.txt'; file = 'data/sealed/child.txt'; control = 'readable'; restricted = 'denied'; role = 'denial' },
        [ordered]@{ id = 'sealed.read'; op = 'read'; path = 'data/sealed/child.txt'; file = 'data/sealed/child.txt'; control = 'readable'; restricted = 'denied'; role = 'denial' },
        [ordered]@{ id = 'missing.read'; op = 'read'; path = 'data/missing.txt'; file = $null; control = 'absent'; restricted = 'absent'; role = 'absent_control' }
    )
    [pscustomobject]@{ Schema = $script:Schema; Files = $files; Dirs = $dirs; Targets = $targets }
}

function Get-Sha256HexOfString {
    param([string]$Text)
    $b = [System.Text.Encoding]::UTF8.GetBytes($Text)
    [System.BitConverter]::ToString([System.Security.Cryptography.SHA256]::HashData($b)).Replace('-', '').ToLowerInvariant()
}

# Maps one raw result code of the probe to an outcome. Only EACCES/EPERM are `denied`; ENOENT/ENOTDIR are `absent`; anything else is `unexpected`.
function Get-ReadProbeOutcome {
    param($Result)
    if ($null -eq $Result) { return 'missing_record' }
    $code = if ($Result -is [System.Collections.IDictionary]) { $Result['code'] } else { $Result.code }
    if ($code -isnot [string] -or $code -eq '') { return 'unexpected' }
    switch -CaseSensitive ($code) {
        'ok' { 'readable' }
        'EACCES' { 'denied' }
        'EPERM' { 'denied' }
        'ENOENT' { 'absent' }
        'ENOTDIR' { 'absent' }
        default { 'unexpected' }
    }
}

# Parses the stdout of the fixture probe: one line `PHX_OBS {json}` per principal. Returns @{ ok; Control; Restricted; error }.
function ConvertFrom-ReadDenialOutput {
    param([string]$StdOut, [int]$ExitCode)
    $r = @{ ok = $false; Control = $null; Restricted = $null; error = $null }
    if ($ExitCode -ne 0) { $r.error = "exit_code:$ExitCode"; return $r }
    $lines = @(($StdOut -split "`r?`n") | Where-Object { $_.StartsWith('PHX_OBS ') })
    if ($lines.Count -ne 2) { $r.error = "obs_line_count:$($lines.Count)"; return $r }
    try {
        foreach ($l in $lines) {
            $o = $l.Substring(8) | ConvertFrom-Json -AsHashtable -ErrorAction Stop
            if ($o -isnot [System.Collections.IDictionary] -or $o['schema'] -cne $script:Schema) { $r.error = 'bad_schema'; return $r }
            switch -CaseSensitive ([string]$o['principal']) {
                'control' { if ($null -ne $r.Control) { $r.error = 'duplicate_principal'; return $r }; $r.Control = $o }
                'restricted' { if ($null -ne $r.Restricted) { $r.error = 'duplicate_principal'; return $r }; $r.Restricted = $o }
                default { $r.error = 'unknown_principal'; return $r }
            }
        }
    } catch { $r.error = 'unparsable'; return $r }
    if ($null -eq $r.Control -or $null -eq $r.Restricted) { $r.error = 'principal_missing'; return $r }
    $r.ok = $true
    $r
}

function Get-ObsResultMap {
    param($Obs, [string[]]$ExpectedIds, [System.Collections.Generic.List[string]]$Problems, [string]$Who)
    $map = @{}
    $res = if ($Obs -is [System.Collections.IDictionary]) { $Obs['results'] } else { $null }
    if ($null -eq $res -or $res -isnot [System.Collections.IList]) { $Problems.Add("${Who}_results_missing"); return $map }
    foreach ($x in $res) {
        if ($x -isnot [System.Collections.IDictionary] -or $x['id'] -isnot [string]) { $Problems.Add("${Who}_result_malformed"); continue }
        if ($map.ContainsKey($x['id'])) { $Problems.Add("${Who}_duplicate:$($x['id'])"); continue }
        if ($x['id'] -notin $ExpectedIds) { $Problems.Add("${Who}_unexpected_id:$($x['id'])"); continue }
        $map[$x['id']] = $x
    }
    foreach ($id in $ExpectedIds) { if (-not $map.ContainsKey($id)) { $Problems.Add("${Who}_missing:$id") } }
    $map
}

# Judges the credentials that the fixture probe read from /proc/self/status of its own process (M4-2A). They describe the SYNTHETIC fixture principals only
# and are never the evidence of the real Evaluator's rights. `not_observed` (an older probe output without `proc`) is not `verified`.
#   control   : real, effective, saved and filesystem UID and GID are all 0; the masks are well formed (capabilities are recorded, not judged).
#   restricted: all four UIDs and all four GIDs are 10001, no supplementary group, CapEff and CapPrm are all zero, and euid/egid equal the recorded ones.
function Test-ProcCredentials {
    param($Proc, [ValidateSet('control', 'restricted')][string]$Principal, $Euid, $Egid)
    $r = @{ Status = 'not_observed'; Problems = @() }
    if ($null -eq $Proc) { return $r }
    $bad = [System.Collections.Generic.List[string]]::new()
    $ids = { param($v) $v -is [System.Collections.IList] -and $v.Count -eq 4 -and @($v | Where-Object { $_ -isnot [int] -and $_ -isnot [long] }).Count -eq 0 }
    $mask = { param($v) $v -is [string] -and $v -cmatch '\A[0-9a-f]{16}\z' }
    if ($Proc -isnot [System.Collections.IDictionary] -or $Proc['status'] -cne 'ok') { $bad.Add("${Principal}_proc_unreadable") }
    elseif (-not (& $ids $Proc['uid']) -or -not (& $ids $Proc['gid']) -or $Proc['groups'] -isnot [System.Collections.IList] -or -not (& $mask $Proc['capEff']) -or -not (& $mask $Proc['capPrm'])) { $bad.Add("${Principal}_proc_malformed") }
    else {
        $uid = @($Proc['uid']); $gid = @($Proc['gid'])
        if ($uid[1] -ne $Euid) { $bad.Add("${Principal}_proc_euid_mismatch") }
        if ($gid[1] -ne $Egid) { $bad.Add("${Principal}_proc_egid_mismatch") }
        $wantUid = if ($Principal -eq 'control') { 0 } else { $script:RestrictedUid }
        $wantGid = if ($Principal -eq 'control') { 0 } else { $script:RestrictedGid }
        if (@($uid | Where-Object { $_ -ne $wantUid }).Count -gt 0) { $bad.Add("${Principal}_uid_not_uniform") }
        if (@($gid | Where-Object { $_ -ne $wantGid }).Count -gt 0) { $bad.Add("${Principal}_gid_not_uniform") }
        if ($Principal -eq 'restricted') {
            if (@($Proc['groups']).Count -gt 0) { $bad.Add('restricted_supplementary_groups') }
            if ($Proc['capEff'] -cne '0000000000000000') { $bad.Add('restricted_cap_eff_not_zero') }
            if ($Proc['capPrm'] -cne '0000000000000000') { $bad.Add('restricted_cap_prm_not_zero') }
        }
    }
    $r.Problems = @($bad)
    $r.Status = if ($bad.Count -eq 0) { 'verified' } else { 'violated' }
    $r
}
# The verdict. Order of precedence: exec_failed, insufficient_evidence, target_absent, control_failed, readable, denied_verified.
function Get-ReadDenialVerdict {
    param([string]$StdOut, [int]$ExitCode, [string]$FixtureId)
    $spec = Get-ReadDenialFixtureSpec
    $out = [ordered]@{
        Status = $null; Reasons = @(); Targets = @(); Scope = 'synthetic_fixture'; EvidenceKind = 'test_evidence'
        IndependentDenialAssurance = 'unverified'; RealEvaluatorMeasured = $false
        Credentials = [ordered]@{ Status = 'not_observed'; Scope = 'synthetic_fixture_principals'; Control = $null; Restricted = $null }
    }
    $fin = { param($s, $why) $out.Status = $s; $out.Reasons = @($why); [pscustomobject]$out }
    $p = ConvertFrom-ReadDenialOutput -StdOut $StdOut -ExitCode $ExitCode
    if (-not $p.ok) { return & $fin 'exec_failed' @($p.error) }

    $problems = [System.Collections.Generic.List[string]]::new()
    $ids = @($spec.Targets | ForEach-Object { $_.id })
    foreach ($pair in @(@('control', $p.Control), @('restricted', $p.Restricted))) {
        if ([string]$pair[1]['fixtureId'] -cne $FixtureId -or $FixtureId -eq '') { $problems.Add("$($pair[0])_fixture_id_mismatch") }
    }
    if ($p.Control['euid'] -ne 0) { $problems.Add('control_not_root') }
    if ($p.Restricted['euid'] -ne $script:RestrictedUid -or $p.Restricted['egid'] -ne $script:RestrictedGid) { $problems.Add('restricted_not_10001') }
    $cc = Test-ProcCredentials -Proc $p.Control['proc'] -Principal control -Euid $p.Control['euid'] -Egid $p.Control['egid']
    $rc = Test-ProcCredentials -Proc $p.Restricted['proc'] -Principal restricted -Euid $p.Restricted['euid'] -Egid $p.Restricted['egid']
    foreach ($x in @($cc.Problems) + @($rc.Problems)) { $problems.Add($x) }
    $out.Credentials = [ordered]@{ Status = $(if ($cc.Status -eq 'violated' -or $rc.Status -eq 'violated') { 'violated' } elseif ($cc.Status -eq 'verified' -and $rc.Status -eq 'verified') { 'verified' } else { 'not_observed' })
        Scope = 'synthetic_fixture_principals'; Control = $p.Control['proc']; Restricted = $p.Restricted['proc'] }
    $cm = Get-ObsResultMap $p.Control $ids $problems 'control'
    $rm = Get-ObsResultMap $p.Restricted $ids $problems 'restricted'
    $expectedSha = @{}
    foreach ($f in $spec.Files) { $expectedSha[$f.path] = Get-Sha256HexOfString $f.content }
    $rows = [System.Collections.Generic.List[object]]::new()
    $absentTargets = [System.Collections.Generic.List[string]]::new()
    $controlBad = [System.Collections.Generic.List[string]]::new()
    $readableDenial = [System.Collections.Generic.List[string]]::new()
    foreach ($t in $spec.Targets) {
        if (-not ($cm.ContainsKey($t.id) -and $rm.ContainsKey($t.id))) { continue }
        $co = Get-ReadProbeOutcome $cm[$t.id]; $ro = Get-ReadProbeOutcome $rm[$t.id]
        # A successful read must return the exact synthetic content, otherwise it is not evidence about this fixture file.
        if ($t.op -eq 'read' -and $t.file) {
            foreach ($pair in @(@('control', $cm[$t.id], $co), @('restricted', $rm[$t.id], $ro))) {
                if ($pair[2] -eq 'readable' -and [string]$pair[1]['sha256'] -cne [string]$expectedSha[$t.file]) { $problems.Add("$($pair[0])_content_mismatch:$($t.id)") }
            }
        }
        $rows.Add([pscustomobject]@{ Id = $t.id; Role = $t.role; Control = $co; Restricted = $ro; ExpectedControl = $t.control; ExpectedRestricted = $t.restricted })
        if ($t.role -eq 'absent_control') {
            if ($co -ne 'absent' -or $ro -ne 'absent') { $controlBad.Add("absent_control_not_absent:$($t.id)") }
            continue
        }
        if ($co -eq 'absent') { $absentTargets.Add("control_absent:$($t.id)") }
        elseif ($co -ne 'readable') { $controlBad.Add("control_${co}:$($t.id)") }
        if ($t.role -eq 'sensitivity') {
            if ($ro -eq 'absent') { $absentTargets.Add("restricted_absent:$($t.id)") }
            elseif ($ro -ne 'readable') { $controlBad.Add("restricted_sensitivity_${ro}:$($t.id)") }
        } elseif ($t.role -eq 'denial') {
            if ($ro -eq 'absent') { $absentTargets.Add("restricted_absent:$($t.id)") }
            elseif ($ro -eq 'readable') { $readableDenial.Add($t.id) }
            elseif ($ro -ne 'denied') { $controlBad.Add("restricted_${ro}:$($t.id)") }
        }
    }
    $out.Targets = @($rows)
    if ($problems.Count -gt 0) { return & $fin 'insufficient_evidence' @($problems) }
    if ($absentTargets.Count -gt 0) { return & $fin 'target_absent' @($absentTargets) }
    if ($controlBad.Count -gt 0) { return & $fin 'control_failed' @($controlBad) }
    if ($readableDenial.Count -gt 0) { return & $fin 'readable' @($readableDenial | ForEach-Object { "restricted_readable:$_" }) }
    & $fin 'denied_verified' @('synthetic_fixture_only', 'real_evaluator_not_measured')
}

# Measurement PLAN for a later, separately approved step. Returns data only; nothing is executed here.
function Get-ReadDenialMeasurementPlan {
    param([Parameter(Mandatory)][string]$ToolchainImageId, [Parameter(Mandatory)][string]$ProbeScriptHostPath, [Parameter(Mandatory)][string]$FixtureId)
    if ($ToolchainImageId -notmatch '^sha256:[0-9a-f]{64}$') { throw 'ToolchainImageId must be a full image ID (sha256:<64 hex>).' }
    if ($FixtureId -notmatch '^[A-Za-z0-9-]{8,64}$') { throw 'FixtureId must be 8 to 64 characters of [A-Za-z0-9-].' }
    $spec = Get-ReadDenialFixtureSpec
    $specJson = $spec | ConvertTo-Json -Depth 8 -Compress
    $args = @(
        'run', '--rm', '--pull', 'never', '--platform', 'linux/amd64', '--network', 'none', '--read-only',
        '--cap-drop', 'ALL', '--cap-add', 'SETUID', '--cap-add', 'SETGID', '--security-opt', 'no-new-privileges',
        '--user', '0:0', '--memory', '512m', '--cpus', '1', '--pids-limit', '128',
        '--tmpfs', '/fx:rw,mode=0755,size=8m', '--tmpfs', '/tmp:rw,size=8m',
        '-v', "${ProbeScriptHostPath}:/probe/readDenialFixture.cjs:ro",
        '-e', "PHX_FIXTURE_ID=$FixtureId", '-e', "PHX_FIXTURE_SPEC=$specJson",
        $ToolchainImageId, 'node', '/probe/readDenialFixture.cjs'
    )
    [pscustomobject]@{
        Executed = $false
        Scope = 'synthetic_fixture'
        Steps = @([pscustomobject]@{
            Name = 'fixture-control-and-restricted-read'
            DockerArgs = $args
            Notes = 'One container: root creates the fixture on a tmpfs and runs the control probe (proves existence and readability of the synthetic fixture only), then a child with UID/GID 10001:10001 runs the same probe. SETUID and SETGID are the only capabilities added, needed by the root parent to drop to 10001. The real evaluation/ is never mounted. Verdict: Get-ReadDenialVerdict -StdOut <stdout> -ExitCode <code> -FixtureId <id>.'
        })
        RequiredApprovals = @(
            'running a diagnostic container as root (synthetic fixture only, no host mount except the probe script, read-only)',
            'the capability exception SETUID and SETGID for that container',
            'the exact toolchain Image ID'
        )
        NotCovered = @('real Evaluator evaluator-rights positive control with the real probe set and PROBE_SET_SHA256 (M5)', 'runtime-image layer inspection', 'mount-list inspection of a real Run')
    }
}

Export-ModuleMember -Function Test-ProcCredentials, Get-Sha256HexOfString, Get-ReadDenialFixtureSpec, Get-ReadProbeOutcome, ConvertFrom-ReadDenialOutput, Get-ReadDenialVerdict, Get-ReadDenialMeasurementPlan
