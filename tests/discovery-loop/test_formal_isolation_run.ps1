#Requires -Version 7.0
# Tests of tests/discovery-loop/lib/formalIsolationRun.psm1 (task 4.16, M4-2C1). Pure data: synthetic inspect results, synthetic checks and a
# synthetic canary. No Docker, no network, no process other than this one.
. (Join-Path $PSScriptRoot 'lib/testlib.ps1')
Import-Module (Join-Path $PSScriptRoot '../../discovery/tools/DiscoveryCommon.psm1') -Force -DisableNameChecking
Import-Module (Join-Path $PSScriptRoot 'lib/labIsolation.psm1') -Force -DisableNameChecking
Import-Module (Join-Path $PSScriptRoot 'lib/formalIsolationRun.psm1') -Force -DisableNameChecking
$IMG = 'sha256:' + ('a' * 64); $RID = 'run-20261129T120000Z-0123456789ab'; $CID = 'c' * 64
$SECRET = 'PHXTESTSECRET' + [guid]::NewGuid().ToString('N')
# a full inspect of a compliant runtime container: the compliant fixture plus fields the reduction must drop, and secret env values
function New-FullInspect {
    $f = Get-RunCompliantFixture -ImageId $IMG -RunId $RID
    $j = ConvertFrom-JsonStrict -Text (ConvertTo-Json -InputObject $f -Depth 16 -Compress)
    $j['Id'] = $CID; $j['State'] = [ordered]@{ Running = $true; StartedAt = '2026-11-29T12:00:01.000000000Z'; Pid = 4242 }
    $j['Config']['Env'] = @($j['Config']['Env'] | ForEach-Object { ($_ -replace '=.*$', '') + "=$SECRET" })
    $j['Config']['Labels']['other.label'] = $SECRET
    $j['Config']['Cmd'] = @('node', $SECRET); $j['Args'] = @($SECRET); $j['LogPath'] = "/var/lib/docker/$SECRET.log"
    $j['NetworkSettings']['Networks']['phoenix-discovery-lab'] = [ordered]@{ IPAddress = '172.20.0.3'; EndpointID = $SECRET }
    $j
}
$full = New-FullInspect
$red = ConvertTo-ReducedRuntimeInspect -Inspect $full
$exp = New-RunExpectation -ImageId $IMG -RunId $RID
Test-Case 'reduce: a complete inspect is reduced' ($red.Ok -and $red.Problems.Count -eq 0) ($red.Problems -join ',')
$redText = ConvertTo-Json -InputObject $red.Reduced -Depth 16 -Compress
Test-Case 'reduce: no environment value, no dropped field and no extra label survives (the secret occurs nowhere)' (-not $redText.Contains($SECRET))
Test-Case 'reduce: environment names are kept without any "="' ((@($red.Reduced['Config']['Env']) -join ',') -ceq ((@($full['Config']['Env']) | ForEach-Object { $_ -replace '=.*$', '' }) -join ',') -and @($red.Reduced['Config']['Env'] | Where-Object { $_.Contains('=') }).Count -eq 0)
Test-Case 'reduce: only the three runtime labels are kept' ((@($red.Reduced['Config']['Labels'].Keys) | Sort-Object) -join ',' -ceq 'phoenix.discovery.role,phoenix.discovery.run-id,phoenix.discovery.start')
Test-Case 'reduce: the network names are kept, their content is dropped' ((@($red.Reduced['NetworkSettings']['Networks'].Keys) -join ',') -ceq 'phoenix-discovery-lab' -and $red.Reduced['NetworkSettings']['Networks']['phoenix-discovery-lab'].Count -eq 0)
# no information the check needs is lost: the same violations (none) on full and reduced, and the same D results
$vFull = Get-RunProfileViolations -C $full -Network 'phoenix-discovery-lab' -RunExpect $exp
$vRed = Get-RunProfileViolations -C $red.Reduced -Network 'phoenix-discovery-lab' -RunExpect $exp
Test-Case 'reduce: the run-profile check finds the same (no) violations on the full and on the reduced inspect' ($vFull.Count -eq 0 -and $vRed.Count -eq 0) "full=$($vFull -join ',') reduced=$($vRed -join ',')"
$nc = ConvertFrom-JsonStrict -Text (ConvertTo-Json -InputObject (Get-RunNonCompliantFixture -ImageId $IMG -RunId $RID) -Depth 16 -Compress)
$nc['Id'] = $CID; $nc['State'] = [ordered]@{ Running = $true; StartedAt = 'x' }
$ncRed = ConvertTo-ReducedRuntimeInspect -Inspect $nc
$a = (Get-RunProfileViolations -C $nc -Network 'phoenix-discovery-lab' -RunExpect $exp | Sort-Object) -join ','
$b = (Get-RunProfileViolations -C $ncRed.Reduced -Network 'phoenix-discovery-lab' -RunExpect $exp | Sort-Object) -join ','
Test-Case 'reduce: the non-compliant fixture gives exactly the same violations after the reduction (nothing the check reads is lost)' ($ncRed.Ok -and $a -ceq $b -and $a.Length -gt 0) "full=$a reduced=$b"
$dFull = @((Test-RuntimeRights -ProbeJson $full -Profile run -RunExpect $exp) | ForEach-Object { "$($_['id'])=$($_['status'])" }) -join ','
$dRed = @((Test-RuntimeRights -ProbeJson $red.Reduced -Profile run -RunExpect $exp) | ForEach-Object { "$($_['id'])=$($_['status'])" }) -join ','
Test-Case 'reduce: Test-RuntimeRights -Profile run gives the same D results on full and reduced (all PASS)' ($dFull -ceq $dRed -and $dRed -ceq 'D1=PASS,D2=PASS,D3=PASS,D-C1=PASS,D-C2=PASS') "full=$dFull reduced=$dRed"
# a missing field is refused, never filled
foreach ($case in @(@('Image', { param($j) $j.Remove('Image') }), @('Config.User', { param($j) $j['Config'].Remove('User') }), @('Config.Env', { param($j) $j['Config'].Remove('Env') }),
        @('HostConfig.CapDrop', { param($j) $j['HostConfig'].Remove('CapDrop') }), @('HostConfig.Tmpfs', { param($j) $j['HostConfig'].Remove('Tmpfs') }), @('Mounts', { param($j) $j.Remove('Mounts') }),
        @('NetworkSettings.Networks', { param($j) $j['NetworkSettings'].Remove('Networks') }), @('Id', { param($j) $j.Remove('Id') }), @('Mounts.RW', { param($j) $j['Mounts'][0].Remove('RW') }))) {
    $j = New-FullInspect; & $case[1] $j
    $r = ConvertTo-ReducedRuntimeInspect -Inspect $j
    Test-Case "reduce: a missing $($case[0]) is refused (field_missing), no reduced inspect is returned" (-not $r.Ok -and $null -eq $r.Reduced -and ($r.Problems -join ',') -like "*field_missing:$($case[0])*") ($r.Problems -join ',')
}
Test-Case 'reduce: no inspect at all is refused' (-not (ConvertTo-ReducedRuntimeInspect -Inspect $null).Ok)
$jn = New-FullInspect; $jn['HostConfig']['CapAdd'] = $null
Test-Case 'reduce: a present key with a null value is kept as null (the check judges it), not refused and not replaced' ((ConvertTo-ReducedRuntimeInspect -Inspect $jn).Ok -and $null -eq (ConvertTo-ReducedRuntimeInspect -Inspect $jn).Reduced['HostConfig']['CapAdd'])
# identity
Test-Case 'identity: the reduced inspect of this Run, container and image passes' ((Test-RuntimeIdentity -Reduced $red.Reduced -ContainerId $CID -RunId $RID -ImageId $IMG).Count -eq 0)
Test-Case 'identity: another container ID is refused' ((Test-RuntimeIdentity -Reduced $red.Reduced -ContainerId ('d' * 64) -RunId $RID -ImageId $IMG) -contains 'container_id_mismatch')
Test-Case 'identity: another Run id is refused' ((Test-RuntimeIdentity -Reduced $red.Reduced -ContainerId $CID -RunId 'run-20261129T120000Z-ffffffffffff' -ImageId $IMG) -contains 'run_id_mismatch')
Test-Case 'identity: another Image ID is refused' ((Test-RuntimeIdentity -Reduced $red.Reduced -ContainerId $CID -RunId $RID -ImageId ('sha256:' + ('b' * 64))) -contains 'image_id_mismatch')
Test-Case 'identity: a tag in place of the Image ID is refused' ((Test-RuntimeIdentity -Reduced $red.Reduced -ContainerId $CID -RunId $RID -ImageId 'phoenix/discovery-runtime:m4') -contains 'expected_image_id_invalid')
Test-Case 'identity: a short container ID is refused (the full ID is required)' ((Test-RuntimeIdentity -Reduced $red.Reduced -ContainerId $CID.Substring(0, 12) -RunId $RID -ImageId $IMG) -contains 'expected_container_id_invalid')
$jr = New-FullInspect; $jr['Config']['Labels']['phoenix.discovery.role'] = 'isolation-probe'
Test-Case 'identity: a container with another role (for example a probe) is refused' ((Test-RuntimeIdentity -Reduced (ConvertTo-ReducedRuntimeInspect -Inspect $jr).Reduced -ContainerId $CID -RunId $RID -ImageId $IMG) -contains 'role_mismatch')
# join
$req = Get-FormalRequiredIds
Test-Case 'required IDs: 41 checks (A12, B18, C6, D5), read from Get-FormalAcceptance' ($req.Count -eq 41 -and @($req | Where-Object { $_ -like 'A*' }).Count -eq 12 -and @($req | Where-Object { $_ -like 'B*' }).Count -eq 18 -and @($req | Where-Object { $_ -like 'C*' }).Count -eq 6 -and @($req | Where-Object { $_ -like 'D*' }).Count -eq 5)
function New-Ck { param([string]$G, [string]$Id, [string]$S = 'PASS', $Obs = $null) [ordered]@{ control = ($Id -like '*-C[0-9]*'); group = $G; id = $Id; name = "synthetic $Id"; observed = $Obs; status = $S } }
function New-LabChecks {
    $c = [System.Collections.Generic.List[object]]::new()
    foreach ($id in @($req | Where-Object { $_ -notlike 'D*' })) { $c.Add((New-Ck $id.Substring(0, 1) $id $(if ($id -ceq 'B-C5') { 'NOT MEASURED' } else { 'PASS' }))) }
    foreach ($x in (Test-RuntimeRights -ProbeJson $null)) { $c.Add($x) }    # the probe-profile group D that Invoke-LabIsolation adds; it must be dropped
    foreach ($x in (Get-NotMeasuredChecks)) { $c.Add($x) }
    , $c.ToArray()
}
$runD = (Test-RuntimeRights -ProbeJson $red.Reduced -Profile run -RunExpect $exp)
$jn1 = Join-FormalChecks -LabChecks (New-LabChecks) -RunDChecks $runD
Test-Case 'join: A, B, C and F of the lab run plus the run-profile D give 41 required checks and 7 F checks; the probe-profile D is dropped' ($jn1.Ok -and @($jn1.Checks).Count -eq 48 -and @($jn1.Checks | Where-Object { $_['group'] -ceq 'D' -and $_['name'] -like 'runtime-equivalent probe*' }).Count -eq 0) ($jn1.Problems -join ',')
$ev = New-IsolationEvidence -DockerVersion '29.1.3' -RuntimeImageId $IMG -ComposeBaseSha256 ('1' * 64) -ComposeOverrideSha256 ('2' * 64) -ScriptSha256 ('3' * 64)
$rec = New-FormalIsolationRecord -Checks $jn1.Checks -Evidence $ev
$acc = Get-FormalAcceptance -Record $rec -Inspect $red.Reduced -RunExpect $exp
Test-Case 'join -> record -> acceptance: the joined record is well formed and accepted against the reduced inspect (B-C5 NOT MEASURED is allowed and listed)' ($acc.StructureValid -and $acc.Accepted -and (@($acc.NotMeasured) -contains 'B-C5')) ($acc.Failures -join ',')
$rt = ConvertFrom-JsonStrict -Text (ConvertTo-CanonicalJson -Value (ConvertFrom-JsonStrict -Text (ConvertTo-Json -InputObject $rec -Depth 32 -Compress)))
$redRt = ConvertFrom-JsonStrict -Text (ConvertTo-CanonicalJson -Value (ConvertFrom-JsonStrict -Text (ConvertTo-Json -InputObject $red.Reduced -Depth 32 -Compress)))
Test-Case 'join -> record: the record and the reduced inspect read back from canonical JSON are still accepted' ((Get-FormalAcceptance -Record $rt -Inspect $redRt -RunExpect $exp).Accepted)
$probeD = (Test-RuntimeRights -ProbeJson $null)
Test-Case 'join: the probe-profile group D is refused as the formal group D' (-not (Join-FormalChecks -LabChecks (New-LabChecks) -RunDChecks $probeD).Ok)
$fakeD = @($runD | ForEach-Object { $c = [ordered]@{}; foreach ($k in $_.Keys) { $c[$k] = $_[$k] }; $c }); $fakeD[0]['name'] = 'runtime-equivalent probe: renamed'
Test-Case 'join: a D1 that is not the run-profile check is refused' (((Join-FormalChecks -LabChecks (New-LabChecks) -RunDChecks $fakeD).Problems) -contains 'd_not_run_profile')
Test-Case 'join: a missing run-profile D check is refused' (((Join-FormalChecks -LabChecks (New-LabChecks) -RunDChecks @($runD | Where-Object { $_['id'] -cne 'D-C2' })).Problems) -contains 'd_check_missing:D-C2')
Test-Case 'join: a duplicate run-profile D check is refused' (((Join-FormalChecks -LabChecks (New-LabChecks) -RunDChecks @($runD + $runD[0])).Problems) -contains 'd_check_duplicate:D1')
Test-Case 'join: a missing lab check (B11) is refused' (((Join-FormalChecks -LabChecks @((New-LabChecks) | Where-Object { $_['id'] -cne 'B11' }) -RunDChecks $runD).Problems) -contains 'lab_check_missing:B11')
Test-Case 'join: a duplicate lab check (A3) is refused' (((Join-FormalChecks -LabChecks @((New-LabChecks) + (New-Ck A 'A3')) -RunDChecks $runD).Problems) -contains 'lab_check_duplicate:A3')
Test-Case 'join: a check of group E in the lab set is refused' (((Join-FormalChecks -LabChecks @((New-LabChecks) + (New-Ck E 'E1')) -RunDChecks $runD).Problems) -contains 'lab_group_unexpected:E1')
$labFail = @((New-LabChecks) | ForEach-Object { if ($_['id'] -ceq 'B11') { $c = [ordered]@{}; foreach ($k in $_.Keys) { $c[$k] = $_[$k] }; $c['status'] = 'FAIL'; $c } else { $_ } })
$accF = Get-FormalAcceptance -Record (New-FormalIsolationRecord -Checks (Join-FormalChecks -LabChecks $labFail -RunDChecks $runD).Checks -Evidence $ev) -Inspect $red.Reduced -RunExpect $exp
Test-Case 'join -> acceptance: a FAIL of a required lab check is well formed but not accepted' ($accF.StructureValid -and -not $accF.Accepted -and ($accF.Failures -join ',') -like '*required_failed:B11*')
$ncD = (Test-RuntimeRights -ProbeJson $ncRed.Reduced -Profile run -RunExpect $exp)
$accN = Get-FormalAcceptance -Record (New-FormalIsolationRecord -Checks (Join-FormalChecks -LabChecks (New-LabChecks) -RunDChecks $ncD).Checks -Evidence $ev) -Inspect $ncRed.Reduced -RunExpect $exp
Test-Case 'join -> acceptance: a non-compliant runtime inspect gives a well-formed record that is not accepted (D re-derived from the inspect)' ($accN.StructureValid -and -not $accN.Accepted -and ($accN.Failures -join ',') -like '*recomputed_not_pass:D1*')
$accX = Get-FormalAcceptance -Record $rec -Inspect $ncRed.Reduced -RunExpect $exp
Test-Case 'acceptance: a record with passing D is not accepted against another (non-compliant) inspect' (-not $accX.Accepted -and ($accX.Failures -join ',') -like '*recomputed_not_pass*')
# canary
$C = 'PHXCANARYTEST' + [guid]::NewGuid().ToString('N'); $CN = 'PHOENIX_SYNTHETIC_CANARY_NAME_TEST'
$reqL = @('log', 'streams', 'result', 'inspect'); $reqP = @('file:run/', 'file:launcher-record')
function New-Corpus { @((New-CanaryTextPart 'log' 'refused: nothing'), (New-CanaryTextPart 'streams' 'x'), (New-CanaryTextPart 'result' '{"Code":"complete"}'), (New-CanaryTextPart 'inspect' '{"Env":["HOME=/tmp"]}'),
        (New-CanaryTextPart 'file:run/manifest.json' '{}'), (New-CanaryTextPart 'file:launcher-record' '{}')) }
$s0 = Find-CanaryLeak -Parts (New-Corpus) -Needles @($C, $CN) -RequiredLabels $reqL -RequiredPrefixes $reqP
Test-Case 'canary: a complete corpus without the canary is clean' ($s0.Status -ceq 'clean' -and @($s0.Hits).Count -eq 0)
$pl = @(New-Corpus); $pl[4] = New-CanaryTextPart 'file:run/manifest.json' "{`"k`":`"$C`"}"
$s1 = Find-CanaryLeak -Parts $pl -Needles @($C, $CN) -RequiredLabels $reqL -RequiredPrefixes $reqP
Test-Case 'canary: a planted value in a run file is detected at that label (positive control)' ($s1.Status -ceq 'leak' -and ($s1.Hits -join ',') -ceq 'file:run/manifest.json')
$pl2 = @(New-Corpus); $pl2[0] = [pscustomobject]@{ Label = 'log'; Bytes = [System.Text.Encoding]::Unicode.GetBytes("a $CN b") }
Test-Case 'canary: the variable name as UTF-16LE in the log is detected' ((Find-CanaryLeak -Parts $pl2 -Needles @($C, $CN) -RequiredLabels $reqL -RequiredPrefixes $reqP).Status -ceq 'leak')
Test-Case 'canary: the hits name labels only, never the needle' (-not (($s1.Hits -join ',') + $s1.Status).Contains($C))
Test-Case 'canary: a missing required part (inspect) is incomplete, not clean' ((Find-CanaryLeak -Parts @(New-Corpus | Where-Object { $_.Label -cne 'inspect' }) -Needles @($C) -RequiredLabels $reqL -RequiredPrefixes $reqP).Status -ceq 'incomplete')
Test-Case 'canary: no run file at all is incomplete, not clean' ((Find-CanaryLeak -Parts @(New-Corpus | Where-Object { $_.Label -notlike 'file:run/*' }) -Needles @($C) -RequiredLabels $reqL -RequiredPrefixes $reqP).Status -ceq 'incomplete')
$pl3 = @(New-Corpus); $pl3[5] = New-CanaryFilePart 'file:launcher-record' (Join-Path ([IO.Path]::GetTempPath()) ("phx-missing-" + [guid]::NewGuid().ToString('N') + '.json'))
Test-Case 'canary: a file that cannot be read is incomplete, not clean' ((Find-CanaryLeak -Parts $pl3 -Needles @($C) -RequiredLabels $reqL -RequiredPrefixes $reqP).Status -ceq 'incomplete')
Test-Case 'canary: an empty corpus is empty, not clean' ((Find-CanaryLeak -Parts @() -Needles @($C) -RequiredLabels $reqL).Status -ceq 'empty')
Test-Case 'canary: no needle is never a clean scan' ((Find-CanaryLeak -Parts (New-Corpus) -Needles @('') -RequiredLabels $reqL).Status -ceq 'no_needle')
$ctl = Test-CanaryControls -Parts (New-Corpus) -Needle $C -RequiredLabels $reqL -RequiredPrefixes $reqP
Test-Case 'canary controls: a planted needle is detected in every part, a missing part and an unreadable part are not clean' ($ctl.Ok -and $ctl.Controls -eq 8) ($ctl.Failures -join ',')
Test-Case 'canary controls: an unreadable part in the real corpus fails the controls' (-not (Test-CanaryControls -Parts $pl3 -Needle $C -RequiredLabels $reqL -RequiredPrefixes $reqP).Ok)
# --- M4-2C1b regression: the identity branch of the runner (defect: @( ) around a list returned with the unary comma made 0 problems look like 1)
$runnerPath = Join-Path $PSScriptRoot 'run_m4_formal_isolation.ps1'
$runnerText = [System.IO.File]::ReadAllText($runnerPath)
$ast = [System.Management.Automation.Language.Parser]::ParseFile($runnerPath, [ref]$null, [ref]$null)
$assign = @($ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.AssignmentStatementAst] -and $n.Left.Extent.Text -ceq '$idd' }, $true))
$branch = @($ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.IfStatementAst] -and $n.Extent.Text -like '*$idd.Proceed*runtime_identity_mismatch*' }, $true))
Test-Case 'runner: exactly one identity decision and one identity stop branch exist (the code under test is read from the runner itself)' ($assign.Count -eq 1 -and $branch.Count -eq 1)
Test-Case 'runner: no @( ) wraps Test-RuntimeIdentity or the decision anywhere in the runner' ($runnerText -notmatch '@\(\s*(if \([^)]*\)\s*\{\s*)?Test-RuntimeIdentity' -and $runnerText -notmatch '@\(\s*Get-RuntimeIdentityDecision')
# runs the runner's own two statements with the given inputs; Stop-Session is replaced by a recorder (the real one exits the process)
function Invoke-RunnerIdentityBranch {
    param($w0, [string]$cid, [string]$runId, [string]$ExpectedImageId, [string]$gateId, [string]$createdId)
    $script:stoppedWith = $null
    function Stop-Session { param([string]$Code) $script:stoppedWith = $Code }
    . ([scriptblock]::Create($assign[0].Extent.Text))
    . ([scriptblock]::Create($branch[0].Extent.Text))
    [pscustomobject]@{ Stopped = $script:stoppedWith; Problems = @($idd.Problems); Proceed = $idd.Proceed }
}
$okW = [pscustomobject]@{ Ok = $true; Reduced = $red.Reduced; Id = $CID }
$b0 = Invoke-RunnerIdentityBranch -w0 $okW -cid $CID -runId $RID -ExpectedImageId $IMG -gateId $IMG -createdId $IMG
Test-Case 'runner branch, 0 problems: the runner proceeds (no stop), Problems is empty (not one empty element)' ($null -eq $b0.Stopped -and $b0.Proceed -and $b0.Problems.Count -eq 0) "stopped=$($b0.Stopped) problems=$($b0.Problems.Count)"
$b1 = Invoke-RunnerIdentityBranch -w0 $okW -cid $CID -runId $RID -ExpectedImageId $IMG -gateId ('sha256:' + ('b' * 64)) -createdId $IMG
Test-Case 'runner branch, 1 problem (gate Image ID not the expected one): the runner stops with runtime_identity_mismatch' ($b1.Stopped -ceq 'runtime_identity_mismatch' -and -not $b1.Proceed -and ($b1.Problems -join ',') -ceq 'launcher_image_not_expected') ($b1.Problems -join ',')
$b2 = Invoke-RunnerIdentityBranch -w0 ([pscustomobject]@{ Ok = $true; Reduced = $red.Reduced; Id = ('e' * 64) }) -cid $CID -runId 'run-20261129T120000Z-ffffffffffff' -ExpectedImageId $IMG -gateId $IMG -createdId ('sha256:' + ('b' * 64))
Test-Case 'runner branch, several problems (Run id, watcher container, created Image ID): the runner stops and lists each' ($b2.Stopped -ceq 'runtime_identity_mismatch' -and $b2.Problems.Count -eq 3 -and ($b2.Problems -join ',') -match 'run_id_mismatch' -and ($b2.Problems -join ',') -match 'watcher_container_not_launcher_container' -and ($b2.Problems -join ',') -match 'launcher_image_not_expected') ($b2.Problems -join ',')
$b3 = Invoke-RunnerIdentityBranch -w0 ([pscustomobject]@{ Ok = $false; Reduced = $null; Id = $CID }) -cid $CID -runId $RID -ExpectedImageId $IMG -gateId $IMG -createdId $IMG
Test-Case 'runner branch, failed reduction: the runner stops (reduce_failed)' ($b3.Stopped -ceq 'runtime_identity_mismatch' -and ($b3.Problems -join ',') -ceq 'reduce_failed')
$bug = @(if ($true) { Test-RuntimeIdentity -Reduced $red.Reduced -ContainerId $CID -RunId $RID -ImageId $IMG })
Test-Case 'defect reproduced: the old form @(Test-RuntimeIdentity ...) gives Count 1 for 0 problems, which is why the runner no longer uses it' ($bug.Count -eq 1 -and @($bug[0]).Count -eq 0)
Write-Host ("PASS={0} FAIL={1}" -f $script:PassCount, $script:FailCount)
Remove-TempDirs
exit $(if ($script:FailCount -eq 0) { 0 } else { 1 })
