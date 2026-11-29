#Requires -Version 7.0
# Formal isolation measurement of task 4.16 (M4-2C1): pure helpers of tests/discovery-loop/run_m4_formal_isolation.ps1. Nothing here starts a
# process or calls Docker. The checks themselves stay in labIsolation.psm1 (Invoke-LabIsolation, Test-RuntimeRights -Profile run,
# New-FormalIsolationRecord, Get-FormalAcceptance); this module only
#   * reduces the `docker inspect` of the REAL runtime container to the fields the run-profile check reads (environment NAMES only),
#   * checks that the reduced inspect belongs to this Run (container ID, Run id, Image ID),
#   * joins groups A, B, C and F of Invoke-LabIsolation with the run-profile group D (the probe-profile group D is dropped, never used),
#   * scans the outputs of the Launcher Run for a synthetic canary (the method of C1d in test_launcher.ps1).
# Nothing missing is completed: an absent field, check or part is reported, never filled from an expectation.
Set-StrictMode -Version Latest
Import-Module (Join-Path $PSScriptRoot 'labIsolation.psm1') -DisableNameChecking

$script:ImageIdPattern = '\Asha256:[0-9a-f]{64}\z'
$script:RunIdPattern = '\Arun-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{12}\z'
$script:ContainerIdPattern = '\A[0-9a-f]{64}\z'
$script:RunDIds = @('D1', 'D2', 'D3', 'D-C1', 'D-C2')
$script:KeptLabels = @('phoenix.discovery.role', 'phoenix.discovery.run-id', 'phoenix.discovery.start')
$script:HostConfigKeys = @('NetworkMode', 'Privileged', 'CapDrop', 'CapAdd', 'PortBindings', 'PublishAllPorts', 'Memory', 'NanoCpus', 'PidsLimit', 'ReadonlyRootfs', 'SecurityOpt', 'Tmpfs')
$script:MountKeys = @('Type', 'Name', 'Source', 'Destination', 'RW')

function Test-Dict { param($V) $V -is [System.Collections.IDictionary] }
function Copy-Plain {
    # a deep copy of plain JSON data (dictionaries, lists, scalars); nothing is added
    param($V)
    if ($null -eq $V) { return $null }
    if (Test-Dict $V) { $o = [ordered]@{}; foreach ($k in $V.Keys) { $o[[string]$k] = Copy-Plain $V[$k] }; return $o }
    if ($V -is [string]) { return $V }
    if ($V -is [System.Collections.IEnumerable]) { return , @(foreach ($x in $V) { Copy-Plain $x }) }
    $V
}

# The reduced inspect. Input: the parsed `docker inspect <id> --format '{{json .}}'` (dictionaries). Result: Ok, Problems (field paths only, never a
# value), Reduced. Every kept key must be PRESENT in the input (a null value is kept as null; the check judges it); an absent key is a problem.
# Kept: Id, Image, State.Running, State.StartedAt, Config.User, Config.Env as names (the part from the first '=' on is dropped), the three
# runtime labels (only those that exist), the HostConfig keys of the rights check, Mounts (Type, Name, Source, Destination, RW, as present),
# the names of NetworkSettings.Networks (each with an empty object).
function ConvertTo-ReducedRuntimeInspect {
    param($Inspect)
    $p = [System.Collections.Generic.List[string]]::new()
    $fail = { [pscustomobject]@{ Ok = $false; Problems = @($p | Select-Object -Unique); Reduced = $null } }
    if (-not (Test-Dict $Inspect)) { $p.Add('inspect_missing'); return (& $fail) }
    $need = { param($d, [string]$k, [string]$path) if (-not (Test-Dict $d) -or -not $d.Contains($k)) { $p.Add("field_missing:$path"); return $false }; $true }
    $r = [ordered]@{}
    foreach ($k in 'Id', 'Image') { if (& $need $Inspect $k $k) { $r[$k] = $Inspect[$k] } }
    $st = $null; if (& $need $Inspect 'State' 'State') { $st = $Inspect['State'] }
    $r['State'] = [ordered]@{}
    foreach ($k in 'Running', 'StartedAt') { if (& $need $st $k "State.$k") { $r['State'][$k] = $st[$k] } }
    $cfg = $null; if (& $need $Inspect 'Config' 'Config') { $cfg = $Inspect['Config'] }
    $r['Config'] = [ordered]@{}
    if (& $need $cfg 'User' 'Config.User') { $r['Config']['User'] = $cfg['User'] }
    if (& $need $cfg 'Env' 'Config.Env') {
        $names = [System.Collections.Generic.List[string]]::new()
        foreach ($e in @($cfg['Env'])) {
            if ($e -isnot [string]) { $p.Add('field_invalid:Config.Env'); continue }
            $i = $e.IndexOf('='); $names.Add($(if ($i -ge 0) { $e.Substring(0, $i) } else { $e }))
        }
        $r['Config']['Env'] = $names.ToArray()
    }
    if (& $need $cfg 'Labels' 'Config.Labels') {
        $lab = $cfg['Labels']; $kept = [ordered]@{}
        if ($null -ne $lab -and -not (Test-Dict $lab)) { $p.Add('field_invalid:Config.Labels') }
        elseif ($null -ne $lab) { foreach ($k in $script:KeptLabels) { if ($lab.Contains($k)) { $kept[$k] = $lab[$k] } } }
        $r['Config']['Labels'] = $kept
    }
    $h = $null; if (& $need $Inspect 'HostConfig' 'HostConfig') { $h = $Inspect['HostConfig'] }
    $r['HostConfig'] = [ordered]@{}
    foreach ($k in $script:HostConfigKeys) { if (& $need $h $k "HostConfig.$k") { $r['HostConfig'][$k] = Copy-Plain $h[$k] } }
    if (& $need $Inspect 'Mounts' 'Mounts') {
        $ms = [System.Collections.Generic.List[object]]::new()
        foreach ($m in @($Inspect['Mounts'])) {
            if (-not (Test-Dict $m)) { $p.Add('field_invalid:Mounts'); continue }
            $o = [ordered]@{}; foreach ($k in $script:MountKeys) { if ($m.Contains($k)) { $o[$k] = $m[$k] } }
            foreach ($k in 'Type', 'Destination', 'RW') { if (-not $m.Contains($k)) { $p.Add("field_missing:Mounts.$k") } }
            $ms.Add($o)
        }
        $r['Mounts'] = $ms.ToArray()
    }
    $ns = $null; if (& $need $Inspect 'NetworkSettings' 'NetworkSettings') { $ns = $Inspect['NetworkSettings'] }
    if (& $need $ns 'Networks' 'NetworkSettings.Networks') {
        $nets = [ordered]@{}
        if (Test-Dict $ns['Networks']) { foreach ($k in $ns['Networks'].Keys) { $nets[[string]$k] = [ordered]@{} } } else { $p.Add('field_invalid:NetworkSettings.Networks') }
        $r['NetworkSettings'] = [ordered]@{ Networks = $nets }
    }
    if ($p.Count -gt 0) { return (& $fail) }
    [pscustomobject]@{ Ok = $true; Problems = @(); Reduced = $r }
}

# The reduced inspect belongs to THIS Run: full container ID returned by the Launcher, the Run id label, the runtime role and start labels, and the
# exact Image ID. Each expected value comes from outside the inspect (the Launcher result and record, the independent expected Image ID).
function Test-RuntimeIdentity {
    param($Reduced, [string]$ContainerId, [string]$RunId, [string]$ImageId)
    $p = [System.Collections.Generic.List[string]]::new()
    if ($ContainerId -cnotmatch $script:ContainerIdPattern) { $p.Add('expected_container_id_invalid') }
    if ($RunId -cnotmatch $script:RunIdPattern) { $p.Add('expected_run_id_invalid') }
    if ($ImageId -cnotmatch $script:ImageIdPattern) { $p.Add('expected_image_id_invalid') }
    if (-not (Test-Dict $Reduced)) { $p.Add('inspect_missing'); return , $p.ToArray() }
    if ([string]$Reduced['Id'] -cne $ContainerId) { $p.Add('container_id_mismatch') }
    if ([string]$Reduced['Image'] -cne $ImageId) { $p.Add('image_id_mismatch') }
    $lab = $Reduced['Config']['Labels']
    if (-not (Test-Dict $lab) -or [string]$lab['phoenix.discovery.run-id'] -cne $RunId) { $p.Add('run_id_mismatch') }
    if (-not (Test-Dict $lab) -or [string]$lab['phoenix.discovery.role'] -cne 'runtime' -or [string]$lab['phoenix.discovery.start'] -cne 'run') { $p.Add('role_mismatch') }
    , $p.ToArray()
}

# The identity decision of the runner (M4-2C1b): one OBJECT (never a bare list, so no caller can wrap or unroll it wrongly). Proceed is true only
# when the reduced inspect exists and Test-RuntimeIdentity, the watcher-versus-Launcher container check and the gate/created Image IDs report no problem.
function Get-RuntimeIdentityDecision {
    param([bool]$ReduceOk, $Reduced, [string]$WatchedId, [string]$ContainerId, [string]$RunId, [string]$ImageId, [string]$GateImageId, [string]$CreatedImageId)
    $p = [System.Collections.Generic.List[string]]::new()
    if (-not $ReduceOk) { $p.Add('reduce_failed') }
    else { foreach ($x in (Test-RuntimeIdentity -Reduced $Reduced -ContainerId $ContainerId -RunId $RunId -ImageId $ImageId)) { if ($null -ne $x -and "$x" -ne '') { $p.Add([string]$x) } } }
    if ($WatchedId -cne $ContainerId) { $p.Add('watcher_container_not_launcher_container') }
    if ($GateImageId -cne $ImageId -or $CreatedImageId -cne $ImageId) { $p.Add('launcher_image_not_expected') }
    [pscustomobject]@{ Proceed = ($p.Count -eq 0); Problems = $p.ToArray() }
}

# The 41 check IDs that Get-FormalAcceptance requires, read from that function itself (an empty record reports each as required_missing),
# so this module keeps no second copy of the list.
function Get-FormalRequiredIds {
    $acc = Get-FormalAcceptance -Record ([ordered]@{ checks = @(); kind = 'lab-isolation'; mode = 'Applied' }) -Inspect $null -RunExpect $null
    , @($acc.Failures | Where-Object { $_ -like 'required_missing:*' } | ForEach-Object { $_.Substring('required_missing:'.Length) })
}

# Joins the checks of Invoke-LabIsolation (groups A, B, C, F; its group D is the probe profile and is DROPPED) with the run-profile group D
# (Test-RuntimeRights -Profile run). Refused: a D set that is not exactly D1, D2, D3, D-C1, D-C2 once each; a D set of the probe profile (no D3,
# or a D1 that is not the run-profile check); a lab set with a duplicate ID, an unknown group, or a missing required A/B/C check.
function Join-FormalChecks {
    param([object[]]$LabChecks, [object[]]$RunDChecks)
    $p = [System.Collections.Generic.List[string]]::new()
    $lab = @($LabChecks | Where-Object { $null -ne $_ })
    $d = @($RunDChecks | Where-Object { $null -ne $_ })
    $keep = @($lab | Where-Object { [string]$_['group'] -cne 'D' })
    foreach ($c in $keep) { if (@('A', 'B', 'C', 'F') -cnotcontains [string]$c['group']) { $p.Add("lab_group_unexpected:$($c['id'])") } }
    foreach ($g in @($keep | Group-Object { [string]$_['id'] } | Where-Object { $_.Count -gt 1 })) { $p.Add("lab_check_duplicate:$($g.Name)") }
    $required = Get-FormalRequiredIds
    foreach ($id in @($required | Where-Object { $script:RunDIds -cnotcontains $_ })) { if (@($keep | Where-Object { [string]$_['id'] -ceq $id }).Count -eq 0) { $p.Add("lab_check_missing:$id") } }
    foreach ($c in $d) { if ([string]$c['group'] -cne 'D') { $p.Add("d_group_unexpected:$($c['id'])") } }
    foreach ($id in $script:RunDIds) {
        $n = @($d | Where-Object { [string]$_['id'] -ceq $id }).Count
        if ($n -eq 0) { $p.Add("d_check_missing:$id") } elseif ($n -gt 1) { $p.Add("d_check_duplicate:$id") }
    }
    foreach ($c in $d) { if ($script:RunDIds -cnotcontains [string]$c['id']) { $p.Add("d_check_unexpected:$($c['id'])") } }
    $d1 = @($d | Where-Object { [string]$_['id'] -ceq 'D1' })
    if ($d1.Count -eq 1 -and [string]$d1[0]['name'] -notlike 'runtime container (run profile)*') { $p.Add('d_not_run_profile') }
    $d3 = @($d | Where-Object { [string]$_['id'] -ceq 'D3' })
    if ($d3.Count -eq 1 -and -not (Test-Dict $d3[0]['observed'] -and $d3[0]['observed'].Contains('expectedImageId') -and $d3[0]['observed'].Contains('actualImageId'))) { $p.Add('d_not_run_profile') }
    if ($p.Count -gt 0) { return [pscustomobject]@{ Ok = $false; Problems = @($p | Select-Object -Unique); Checks = $null } }
    [pscustomobject]@{ Ok = $true; Problems = @(); Checks = @($keep + $d) }
}

# ---------------------------------------------------------------------------------------------------------------- canary (C1d method)
# A part is @{ Label; Bytes } (Bytes $null = read failure). The scan is clean only when every required label is present exactly once, at least
# one part has each required prefix, no part failed to read, and no needle occurs (UTF-8 or UTF-16LE). Empty or incomplete is never clean.
# Only labels are returned, never a needle or a part of the content.
function New-CanaryFilePart {
    param([Parameter(Mandatory)][string]$Label, [Parameter(Mandatory)][string]$Path)
    $b = $null; try { $b = [System.IO.File]::ReadAllBytes($Path) } catch { $b = $null }
    [pscustomobject]@{ Label = $Label; Bytes = $b }
}
function New-CanaryTextPart {
    param([Parameter(Mandatory)][string]$Label, [AllowNull()][string]$Text)
    [byte[]]$b = $null; if ($null -ne $Text) { $b = [System.Text.UTF8Encoding]::new($false).GetBytes($Text) }   # assigned, never through $( ) (that would unroll the bytes)
    [pscustomobject]@{ Label = $Label; Bytes = $b }
}
function Find-CanaryLeak {
    param([object[]]$Parts, [string[]]$Needles, [string[]]$RequiredLabels = @(), [string[]]$RequiredPrefixes = @())
    $res = { param($s, $h) [pscustomobject]@{ Status = $s; Hits = @($h) } }
    if (@($Needles | Where-Object { -not [string]::IsNullOrEmpty($_) }).Count -eq 0) { return (& $res 'no_needle' @()) }
    $parts = @($Parts | Where-Object { $null -ne $_ })
    if ($parts.Count -eq 0) { return (& $res 'empty' @()) }
    foreach ($req in $RequiredLabels) { if (@($parts | Where-Object { $_.Label -ceq $req }).Count -ne 1) { return (& $res 'incomplete' @($req)) } }
    foreach ($pre in $RequiredPrefixes) { if (@($parts | Where-Object { $_.Label.StartsWith($pre, [StringComparison]::Ordinal) }).Count -eq 0) { return (& $res 'incomplete' @($pre)) } }
    $bad = @($parts | Where-Object { $null -eq $_.Bytes } | ForEach-Object { $_.Label })
    if ($bad.Count -gt 0) { return (& $res 'incomplete' $bad) }
    $l1 = [System.Text.Encoding]::Latin1; $u8 = [System.Text.UTF8Encoding]::new($false)
    $forms = @(foreach ($n in $Needles) { if ($n) { $l1.GetString($u8.GetBytes($n)); $l1.GetString([System.Text.Encoding]::Unicode.GetBytes($n)) } })
    $hits = @(foreach ($pt in $parts) { $s = $l1.GetString([byte[]]$pt.Bytes); if (@($forms | Where-Object { $s.Contains($_, [StringComparison]::Ordinal) }).Count -gt 0) { $pt.Label } })
    & $res $(if ($hits.Count -gt 0) { 'leak' } else { 'clean' }) $hits
}
# Positive controls on the REAL corpus: for every part, a copy with the needle planted (UTF-8, and UTF-16LE for one part) must be reported as a leak
# at exactly that label; the corpus without one required label, and with one part unreadable, must not be clean.
function Test-CanaryControls {
    param([object[]]$Parts, [string]$Needle, [string[]]$RequiredLabels = @(), [string[]]$RequiredPrefixes = @())
    $u8 = [System.Text.UTF8Encoding]::new($false)
    $fails = [System.Collections.Generic.List[string]]::new(); $n = 0
    $all = @($Parts)
    for ($i = 0; $i -lt $all.Count; $i++) {
        if ($null -eq $all[$i].Bytes) { $fails.Add("unreadable:$($all[$i].Label)"); continue }
        $enc = if ($i -eq 0) { [System.Text.Encoding]::Unicode } else { $u8 }
        $copy = @(for ($j = 0; $j -lt $all.Count; $j++) { if ($j -eq $i) { $ms = [System.IO.MemoryStream]::new(); $ms.Write([byte[]]$all[$j].Bytes, 0, $all[$j].Bytes.Length); $nb = $enc.GetBytes("x$Needle"); $ms.Write($nb, 0, $nb.Length); [pscustomobject]@{ Label = $all[$j].Label; Bytes = $ms.ToArray() } } else { $all[$j] } })
        $r = Find-CanaryLeak -Parts $copy -Needles @($Needle) -RequiredLabels $RequiredLabels -RequiredPrefixes $RequiredPrefixes
        $n++
        if ($r.Status -cne 'leak' -or @($r.Hits).Count -ne 1 -or $r.Hits[0] -cne $all[$i].Label) { $fails.Add("not_detected:$($all[$i].Label)") }
    }
    if ($RequiredLabels.Count -gt 0) {
        $drop = @($all | Where-Object { $_.Label -cne $RequiredLabels[0] }); $n++
        if ((Find-CanaryLeak -Parts $drop -Needles @($Needle) -RequiredLabels $RequiredLabels -RequiredPrefixes $RequiredPrefixes).Status -ceq 'clean') { $fails.Add('missing_part_accepted') }
    }
    if ($all.Count -gt 0) {
        $unr = @([pscustomobject]@{ Label = $all[0].Label; Bytes = $null }) + @($all | Select-Object -Skip 1); $n++
        if ((Find-CanaryLeak -Parts $unr -Needles @($Needle) -RequiredLabels $RequiredLabels -RequiredPrefixes $RequiredPrefixes).Status -ceq 'clean') { $fails.Add('unreadable_part_accepted') }
    }
    [pscustomobject]@{ Ok = ($fails.Count -eq 0 -and $n -gt 0); Controls = $n; Failures = $fails.ToArray() }
}
Export-ModuleMember -Function ConvertTo-ReducedRuntimeInspect, Test-RuntimeIdentity, Get-RuntimeIdentityDecision, Get-FormalRequiredIds, Join-FormalChecks, New-CanaryFilePart, New-CanaryTextPart, Find-CanaryLeak, Test-CanaryControls
