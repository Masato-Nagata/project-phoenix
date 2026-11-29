#Requires -Version 7.0
# Tests of tests/discovery-loop/lib/readDenialEvidence.psm1 (task 4.11 (c), M4-1C1e). Pure data: synthetic observation text only.
# No Docker, no container, no process other than this one, no file of the repository is read except the module under test.
. (Join-Path $PSScriptRoot 'lib/testlib.ps1')
Import-Module (Join-Path $PSScriptRoot 'lib/readDenialEvidence.psm1') -Force -DisableNameChecking
$spec = Get-ReadDenialFixtureSpec
$FID = 'synthetic-fixture-0001'
$sha = @{}
foreach ($f in $spec.Files) { $sha[$f.path] = Get-Sha256HexOfString $f.content }

# Builds the probe stdout. Expected (correct) observations unless an override says otherwise: @{ 'control:secret.read' = 'ENOENT' }.
function New-Stdout {
    param([hashtable]$Override = @{}, [hashtable]$Meta = @{}, [string[]]$Drop = @(), [string]$Extra = '')
    $lines = foreach ($who in 'control', 'restricted') {
        $res = foreach ($t in $spec.Targets) {
            $key = "${who}:$($t.id)"
            if ($key -in $Drop) { continue }
            $want = if ($who -eq 'control') { $t.control } else { $t.restricted }
            $code = switch ($want) { 'readable' { 'ok' } 'denied' { 'EACCES' } 'absent' { 'ENOENT' } }
            if ($Override.ContainsKey($key)) { $code = $Override[$key] }
            $r = [ordered]@{ id = $t.id; op = $t.op; code = $code }
            if ($code -eq 'ok' -and $t.op -eq 'read') { $r.sha256 = if ($t.file) { $sha[$t.file] } else { '0' * 64 } }
            if ($Override.ContainsKey("${key}:sha")) { $r.sha256 = $Override["${key}:sha"] }
            $r
        }
        $o = [ordered]@{ schema = 'phx-read-denial-obs/1'; principal = $who; fixtureId = $FID; euid = $(if ($who -eq 'control') { 0 } else { 10001 }); egid = $(if ($who -eq 'control') { 0 } else { 10001 }); results = @($res) }
        foreach ($k in $Meta.Keys) { if ($k -like "${who}.*") { $o[$k.Substring($who.Length + 1)] = $Meta[$k] } }
        'PHX_OBS ' + ($o | ConvertTo-Json -Depth 6 -Compress)
    }
    (@($lines) -join "`n") + "`n" + $Extra
}
function Get-V { param([string]$Out, [int]$Exit = 0, [string]$Id = $FID) Get-ReadDenialVerdict -StdOut $Out -ExitCode $Exit -FixtureId $Id }

# --- fixture spec ---
Test-Case 'spec: seven targets, four of role denial, one absent control, no path outside data/' ($spec.Targets.Count -eq 7 -and @($spec.Targets | Where-Object role -eq 'denial').Count -eq 4 -and @($spec.Targets | Where-Object role -eq 'absent_control').Count -eq 1 -and -not @($spec.Targets | Where-Object { $_.path -notlike 'data/*' }))
Test-Case 'spec: no real location named (evaluation, ground truth, credentials)' (-not ((($spec | ConvertTo-Json -Depth 8) -match 'evaluation|ground|credential|\.env')))
Test-Case 'spec: denial targets are readable by control and denied for restricted by definition' (-not @($spec.Targets | Where-Object { $_.role -eq 'denial' -and ($_.control -ne 'readable' -or $_.restricted -ne 'denied') }))

# --- outcome mapping ---
Test-Case 'outcome: ok -> readable' ((Get-ReadProbeOutcome @{ code = 'ok' }) -eq 'readable')
Test-Case 'outcome: EACCES -> denied' ((Get-ReadProbeOutcome @{ code = 'EACCES' }) -eq 'denied')
Test-Case 'outcome: EPERM -> denied' ((Get-ReadProbeOutcome @{ code = 'EPERM' }) -eq 'denied')
Test-Case 'outcome: ENOENT -> absent (never denied)' ((Get-ReadProbeOutcome @{ code = 'ENOENT' }) -eq 'absent')
Test-Case 'outcome: ENOTDIR -> absent' ((Get-ReadProbeOutcome @{ code = 'ENOTDIR' }) -eq 'absent')
foreach ($c in 'EISDIR', 'EIO', 'EMFILE', 'ETIMEDOUT', 'eacces', 'EUNKNOWN', '') { Test-Case "outcome: '$c' -> unexpected (never denied)" ((Get-ReadProbeOutcome @{ code = $c }) -eq 'unexpected') }
Test-Case 'outcome: no record -> missing_record' ((Get-ReadProbeOutcome $null) -eq 'missing_record')

# --- positive path ---
$v = Get-V (New-Stdout)
Test-Case 'verdict: correct observations -> denied_verified' ($v.Status -eq 'denied_verified') ($v.Status + ' ' + ($v.Reasons -join ','))
Test-Case 'verdict: denied_verified is scoped to the synthetic fixture and is test evidence only' ($v.Scope -eq 'synthetic_fixture' -and $v.EvidenceKind -eq 'test_evidence')
Test-Case 'verdict: independent assurance stays unverified and the real evaluator is not measured' ($v.IndependentDenialAssurance -eq 'unverified' -and $v.RealEvaluatorMeasured -eq $false)
Test-Case 'verdict: per-target rows carry both outcomes' ($v.Targets.Count -eq 7 -and ($v.Targets | Where-Object Id -eq 'sealed.list').Restricted -eq 'denied' -and ($v.Targets | Where-Object Id -eq 'sealed.list').Control -eq 'readable')
Test-Case 'verdict: windows line endings accepted' ((Get-V ((New-Stdout) -replace "`n", "`r`n")).Status -eq 'denied_verified')
Test-Case 'verdict: unrelated output lines are ignored' ((Get-V ("noise`n" + (New-Stdout) + "trailing`n")).Status -eq 'denied_verified')

# --- the six outcome classes, one case each (and their negatives) ---
# readable: the restricted principal can read a sealed target.
foreach ($id in 'secret.read', 'sealed.list', 'sealed.stat', 'sealed.read') {
    $r = Get-V (New-Stdout -Override @{ "restricted:$id" = 'ok' })
    Test-Case "readable: restricted reads $id -> readable (not denied_verified)" ($r.Status -eq 'readable' -and $r.Reasons -contains "restricted_readable:$id") ($r.Status + ' ' + ($r.Reasons -join ','))
}
# target_absent: absence is never a denial.
foreach ($id in 'secret.read', 'sealed.list', 'sealed.stat', 'sealed.read') {
    $r = Get-V (New-Stdout -Override @{ "restricted:$id" = 'ENOENT' })
    Test-Case "target_absent: restricted ENOENT on $id -> target_absent, not denied" ($r.Status -eq 'target_absent') ($r.Status + ' ' + ($r.Reasons -join ','))
}
foreach ($id in 'secret.read', 'sealed.read', 'sealed.list') {
    $r = Get-V (New-Stdout -Override @{ "control:$id" = 'ENOENT' })
    Test-Case "target_absent: control ENOENT on $id (fixture missing) -> target_absent" ($r.Status -eq 'target_absent') ($r.Status + ' ' + ($r.Reasons -join ','))
}
Test-Case 'target_absent: everything absent for both principals -> target_absent' ((Get-V (New-Stdout -Override @{ 'control:secret.read' = 'ENOENT'; 'restricted:secret.read' = 'ENOENT'; 'control:sealed.read' = 'ENOENT'; 'restricted:sealed.read' = 'ENOENT' })).Status -eq 'target_absent')
# control_failed: the allowed principal cannot read, or the sensitivity/absence controls misbehave.
foreach ($c in 'EACCES', 'EIO', 'EISDIR') {
    $r = Get-V (New-Stdout -Override @{ 'control:secret.read' = $c })
    Test-Case "control_failed: control gets $c on secret.read -> control_failed" ($r.Status -eq 'control_failed') ($r.Status + ' ' + ($r.Reasons -join ','))
}
$r = Get-V (New-Stdout -Override @{ 'restricted:open.read' = 'EACCES' })
Test-Case 'control_failed: restricted cannot read the open file (probe or principal is blind) -> control_failed' ($r.Status -eq 'control_failed' -and $r.Reasons -contains 'restricted_sensitivity_denied:open.read')
$r = Get-V (New-Stdout -Override @{ 'restricted:open.stat' = 'EIO' })
Test-Case 'control_failed: unexpected errno on a sensitivity control -> control_failed' ($r.Status -eq 'control_failed')
$r = Get-V (New-Stdout -Override @{ 'restricted:secret.read' = 'EIO' })
Test-Case 'control_failed: unexpected errno on a denial target is not a denial' ($r.Status -eq 'control_failed' -and $r.Status -ne 'denied_verified')
$r = Get-V (New-Stdout -Override @{ 'control:missing.read' = 'ok'; 'control:missing.read:sha' = ('0' * 64) })
Test-Case 'control_failed: the missing-file control that reads successfully -> control_failed' ($r.Status -eq 'control_failed' -and ($r.Reasons -join ',') -like '*absent_control_not_absent*')
$r = Get-V (New-Stdout -Override @{ 'restricted:missing.read' = 'EACCES' })
Test-Case 'control_failed: the missing-file control reported as denied is not accepted' ($r.Status -eq 'control_failed')
# exec_failed.
Test-Case 'exec_failed: non-zero exit code' ((Get-V (New-Stdout) 3).Status -eq 'exec_failed')
Test-Case 'exec_failed: empty output' ((Get-V '').Status -eq 'exec_failed')
Test-Case 'exec_failed: only one observation line' ((Get-V ((New-Stdout) -split "`n" | Select-Object -First 1 | Out-String)).Status -eq 'exec_failed')
Test-Case 'exec_failed: unparsable JSON' ((Get-V "PHX_OBS {bad`nPHX_OBS {bad`n").Status -eq 'exec_failed')
Test-Case 'exec_failed: three observation lines' ((Get-V ((New-Stdout) + ((New-Stdout) -split "`n")[0] + "`n")).Status -eq 'exec_failed')
Test-Case 'exec_failed: wrong schema' ((Get-V ((New-Stdout) -replace 'phx-read-denial-obs/1', 'other/1')).Status -eq 'exec_failed')
Test-Case 'exec_failed: two control lines and no restricted line' ((Get-V (((New-Stdout) -split "`n")[0] + "`n" + ((New-Stdout) -split "`n")[0] + "`n")).Status -eq 'exec_failed')
Test-Case 'exec_failed: non-zero exit wins even with perfect output' ((Get-V (New-Stdout) 1).Reasons -contains 'exit_code:1')
# insufficient_evidence.
$r = Get-V (New-Stdout -Drop @('restricted:sealed.read'))
Test-Case 'insufficient_evidence: a missing restricted record' ($r.Status -eq 'insufficient_evidence' -and $r.Reasons -contains 'restricted_missing:sealed.read')
$r = Get-V (New-Stdout -Drop @('control:secret.read'))
Test-Case 'insufficient_evidence: a missing control record' ($r.Status -eq 'insufficient_evidence' -and $r.Reasons -contains 'control_missing:secret.read')
Test-Case 'insufficient_evidence: restricted principal is root (euid 0)' ((Get-V (New-Stdout -Meta @{ 'restricted.euid' = 0 })).Status -eq 'insufficient_evidence')
Test-Case 'insufficient_evidence: restricted gid is not 10001' ((Get-V (New-Stdout -Meta @{ 'restricted.egid' = 0 })).Status -eq 'insufficient_evidence')
Test-Case 'insufficient_evidence: restricted uid is another unprivileged id' ((Get-V (New-Stdout -Meta @{ 'restricted.euid' = 1000 })).Status -eq 'insufficient_evidence')
Test-Case 'insufficient_evidence: control principal is not root' ((Get-V (New-Stdout -Meta @{ 'control.euid' = 10001 })).Status -eq 'insufficient_evidence')
Test-Case 'insufficient_evidence: fixture id mismatch' ((Get-V (New-Stdout) 0 'another-fixture-id').Status -eq 'insufficient_evidence')
Test-Case 'insufficient_evidence: empty expected fixture id' ((Get-V (New-Stdout) 0 '').Status -eq 'insufficient_evidence')
Test-Case 'insufficient_evidence: a read with a different content hash (not this fixture file)' ((Get-V (New-Stdout -Override @{ 'control:secret.read:sha' = ('a' * 64) })).Status -eq 'insufficient_evidence')
Test-Case 'insufficient_evidence: a read without a hash' ((Get-V (New-Stdout -Override @{ 'restricted:open.read:sha' = '' })).Status -eq 'insufficient_evidence')
Test-Case 'insufficient_evidence: duplicate result id' ((Get-V ((New-Stdout) -replace '"id":"open.stat"', '"id":"open.read"')).Status -eq 'insufficient_evidence')
Test-Case 'insufficient_evidence: unknown result id' ((Get-V ((New-Stdout) -replace '"id":"open.stat"', '"id":"evaluation.read"')).Status -eq 'insufficient_evidence')

# Combined failures keep the more fundamental class: no denial claim is ever made while any other class applies.
$r = Get-V (New-Stdout -Override @{ 'restricted:secret.read' = 'ok'; 'control:open.read' = 'EACCES' })
Test-Case 'precedence: control_failed outranks readable' ($r.Status -eq 'control_failed')
$r = Get-V (New-Stdout -Override @{ 'restricted:secret.read' = 'ok' } -Meta @{ 'restricted.euid' = 0 })
Test-Case 'precedence: insufficient_evidence outranks readable' ($r.Status -eq 'insufficient_evidence')
# No status other than denied_verified may come from a single deviation of any record (exhaustive over every target and principal).
$bad = 0; $cases = 0
foreach ($who in 'control', 'restricted') {
    foreach ($t in $spec.Targets) {
        foreach ($code in 'ok', 'EACCES', 'ENOENT', 'EIO') {
            $want = if ($who -eq 'control') { $t.control } else { $t.restricted }
            $same = switch ($want) { 'readable' { 'ok' } 'denied' { 'EACCES' } 'absent' { 'ENOENT' } }
            if ($code -eq $same) { continue }
            $cases++
            $o = @{ "${who}:$($t.id)" = $code }
            if ($code -eq 'ok' -and $t.op -eq 'read') { $o["${who}:$($t.id):sha"] = if ($t.file) { $sha[$t.file] } else { 'b' * 64 } }
            if ((Get-V (New-Stdout -Override $o)).Status -eq 'denied_verified') { $bad++ }
        }
    }
}
Test-Case "exhaustive: no single deviation in any of $cases cases yields denied_verified" ($bad -eq 0 -and $cases -gt 40) "bad=$bad cases=$cases"

# --- plan (data only) ---
$img = 'sha256:' + ('c' * 64)
$plan = Get-ReadDenialMeasurementPlan -ToolchainImageId $img -ProbeScriptHostPath 'C:\x\readDenialFixture.cjs' -FixtureId $FID
$a = @($plan.Steps[0].DockerArgs)
Test-Case 'plan: not executed, synthetic scope' ($plan.Executed -eq $false -and $plan.Scope -eq 'synthetic_fixture')
Test-Case 'plan: network none, read-only, cap-drop ALL, no-new-privileges, pull never, linux/amd64' (($a -join ' ') -match '--network none' -and $a -contains '--read-only' -and ($a -join ' ') -match '--cap-drop ALL' -and ($a -join ' ') -match 'no-new-privileges' -and ($a -join ' ') -match '--pull never' -and ($a -join ' ') -match '--platform linux/amd64')
Test-Case 'plan: only SETUID and SETGID are added back' (@($a | Where-Object { $_ -eq '--cap-add' }).Count -eq 2 -and ($a -join ' ') -match '--cap-add SETUID' -and ($a -join ' ') -match '--cap-add SETGID')
Test-Case 'plan: the only bind mount is the probe script, read-only' (@($a | Where-Object { $_ -eq '-v' }).Count -eq 1 -and (($a | Where-Object { $_ -like '*readDenialFixture.cjs:/probe*' }) -like '*:ro'))
Test-Case 'plan: image is referenced by full ID, no real location in the arguments' ($a -contains $img -and -not (($a -join ' ') -match 'evaluation|ground|credential|\.env|approvals'))
Test-Case 'plan: approvals and the uncovered real-evaluator measurement are listed' ($plan.RequiredApprovals.Count -ge 3 -and ($plan.NotCovered -join ' ') -match 'real Evaluator')
Test-Throws 'plan: a tag instead of an image ID is refused' { Get-ReadDenialMeasurementPlan -ToolchainImageId 'node:latest' -ProbeScriptHostPath 'x' -FixtureId $FID } '*full image ID*'
Test-Throws 'plan: a fixture id with unsafe characters is refused' { Get-ReadDenialMeasurementPlan -ToolchainImageId $img -ProbeScriptHostPath 'x' -FixtureId 'a b;c' } '*FixtureId*'

Write-Host ("PASS={0} FAIL={1}" -f $script:PassCount, $script:FailCount)
Remove-TempDirs
exit $(if ($script:FailCount -eq 0) { 0 } else { 1 })
