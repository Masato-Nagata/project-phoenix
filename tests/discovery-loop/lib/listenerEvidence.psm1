#Requires -Version 7.0
# Independent listener evidence (task 4.12 (a) and (b), M4-1C1e). Pure functions plus a measurement PLAN. Nothing here starts a process.
#
# Method: the socket tables /proc/net/tcp, tcp6, udp and udp6 of the TARGET network namespace are read by a probe that joins that namespace.
# A listener is a TCP socket in state 0A (LISTEN) or an unconnected UDP socket in state 07 (bound). That is a direct observation of listeners.
# It does not depend on a connection attempt, so "could not connect" is never read as "no listener". The existing labProbe.cjs TCP connect scan
# (reverse-proxy reachability) stays what it is and is not replaced.
#
# Status meanings:
#   no_listener_verified  every one of tcp, tcp6, udp, udp6 was read and parsed, none lists a listener, the target is the REAL runtime process,
#                         and the same method detected a known TCP listener and a known UDP listener (positive controls).
#   listener_present      at least one listener was observed in a table that was read.
#   inspection_failed     a table was requested but could not be read or parsed.
#   scope_insufficient    a table was not measured at all. That protocol is reported as `NOT MEASURED` and is never assumed free of listeners.
#   target_stopped        the target is not running; no statement about listeners is made.
#   diagnostic_only       the target runs something other than the real runtime entrypoint (for example `sleep`). At best auxiliary evidence.
#   control_failed        a positive control did not detect its known listener, so the method is blind.
# A remote UDP port scan is NOT MEASURED by this module (UDP gives no connection-refused signal that proves absence).
#
# Connected sockets (state 01) are NOT listeners, but they are not discarded: a connected UDP socket still holds a local port and receives
# datagrams from its peer. They are kept as `Connected` (parser) and `ConnectedSockets` (verdict). The procfs verdict is never the formal PASS of
# task 4.12 (a) by itself (`FormalPass` is always false there); Get-ListenerFormalDecision joins it with the real TCP port check, the identity of
# the runtime (Image ID) and of the network, and treats a UDP "no response" as inconclusive, never as closure.
Set-StrictMode -Version Latest

$script:Tables = @('tcp', 'tcp6', 'udp', 'udp6')
$script:Schema = 'phx-listener-obs/1'

# Parses the text of one /proc/net table. Returns @{ ok; Listeners = @(@{ port; address }) }. A table without the standard header is not ok.
function ConvertFrom-ProcNetTable {
    param([string]$Text, [ValidateSet('tcp', 'tcp6', 'udp', 'udp6')][string]$Table)
    $r = @{ ok = $false; Listeners = @(); Connected = @(); entries = 0 }
    if ([string]::IsNullOrWhiteSpace($Text)) { return $r }
    $lines = @($Text -split "`r?`n" | Where-Object { $_.Trim() -ne '' })
    if ($lines.Count -lt 1 -or $lines[0] -notmatch '^\s*sl\s+local_address\s+rem_address\s+st\b') { return $r }
    $want = if ($Table.StartsWith('tcp')) { '0A' } else { '07' }
    $found = [System.Collections.Generic.List[object]]::new()
    $conn = [System.Collections.Generic.List[object]]::new()
    foreach ($l in $lines | Select-Object -Skip 1) {
        $f = @($l.Trim() -split '\s+')
        if ($f.Count -lt 4 -or $f[0] -notmatch '^\d+:$' -or $f[1] -notmatch '^[0-9A-Fa-f]{8}(?:[0-9A-Fa-f]{24})?:[0-9A-Fa-f]{4}$' -or $f[3] -notmatch '^[0-9A-Fa-f]{2}$') { return $r }
        $r.entries++
        if ($f[3].ToUpperInvariant() -eq $want) {
            $parts = $f[1] -split ':'
            $found.Add(@{ port = [Convert]::ToInt32($parts[1], 16); address = $parts[0] })
        } elseif ($f[3] -eq '01') {
            # ESTABLISHED (TCP) or connected (UDP): kept with the local port and the peer; not a listener
            $parts = $f[1] -split ':'
            $conn.Add(@{ port = [Convert]::ToInt32($parts[1], 16); address = $parts[0]; remote = $f[2] })
        }
    }
    $r.Listeners = @($found); $r.Connected = @($conn); $r.ok = $true
    $r
}

# Parses the stdout of listenerProbe.cjs. Returns the observation (hashtable) or $null when the run failed or the output is not the expected single line.
function ConvertFrom-ListenerOutput {
    param([string]$StdOut, [int]$ExitCode)
    if ($ExitCode -ne 0) { return $null }
    $lines = @(($StdOut -split "`r?`n") | Where-Object { $_.StartsWith('PHX_LISTENER_OBS ') })
    if ($lines.Count -ne 1) { return $null }
    try { $o = $lines[0].Substring(17) | ConvertFrom-Json -AsHashtable -ErrorAction Stop } catch { return $null }
    if ($o -isnot [System.Collections.IDictionary] -or $o['schema'] -cne $script:Schema) { return $null }
    $o
}

# Reduces one observation to a per-table result: listener_present | none_observed | inspection_failed | NOT MEASURED.
function Get-TableResults {
    param($Observation)
    $res = [ordered]@{}
    $tables = if ($Observation -is [System.Collections.IDictionary]) { $Observation['tables'] } else { $null }
    foreach ($t in $script:Tables) {
        if ($tables -isnot [System.Collections.IDictionary] -or -not $tables.Contains($t)) { $res[$t] = @{ result = 'NOT MEASURED'; listeners = @(); connected = @() }; continue }
        $e = $tables[$t]
        if ($e -isnot [System.Collections.IDictionary] -or $e['status'] -cne 'ok' -or $e['text'] -isnot [string]) { $res[$t] = @{ result = 'inspection_failed'; listeners = @(); connected = @() }; continue }
        $p = ConvertFrom-ProcNetTable -Text $e['text'] -Table $t
        if (-not $p.ok) { $res[$t] = @{ result = 'inspection_failed'; listeners = @(); connected = @() }; continue }
        $res[$t] = @{ result = $(if ($p.Listeners.Count -gt 0) { 'listener_present' } else { 'none_observed' }); listeners = @($p.Listeners); connected = @($p.Connected) }
    }
    $res
}

# Classifies the target from `docker inspect` data, never from the probe. Expected = the exact entrypoint+cmd array of the real runtime image.
function Get-ListenerTargetKind {
    param($Inspect, [string[]]$ExpectedCommand)
    if ($null -eq $Inspect -or $Inspect -isnot [System.Collections.IDictionary]) { return 'unknown' }
    $state = $Inspect['State']
    if ($state -isnot [System.Collections.IDictionary] -or $state['Running'] -ne $true) { return 'stopped' }
    $cmd = @(@($Inspect['Path']) + @($Inspect['Args'] | Where-Object { $null -ne $_ }))
    if ($ExpectedCommand.Count -gt 0 -and $cmd.Count -eq $ExpectedCommand.Count) {
        $same = $true
        for ($i = 0; $i -lt $cmd.Count; $i++) { if ([string]$cmd[$i] -cne $ExpectedCommand[$i]) { $same = $false } }
        if ($same) { return 'real_runtime' }
    }
    'diagnostic'
}

function Test-ControlDetects {
    param($ControlObservation, [int]$TcpPort, [int]$UdpPort)
    $c = Get-TableResults $ControlObservation
    $tcp = @($c['tcp'].listeners) + @($c['tcp6'].listeners) | Where-Object { $_.port -eq $TcpPort }
    $udp = @($c['udp'].listeners) + @($c['udp6'].listeners) | Where-Object { $_.port -eq $UdpPort }
    [pscustomobject]@{ Tcp = (@($tcp).Count -gt 0); Udp = (@($udp).Count -gt 0) }
}

function Get-ListenerVerdict {
    param(
        $Observation, [ValidateSet('real_runtime', 'diagnostic', 'stopped', 'unknown')][string]$TargetKind,
        $ControlObservation = $null, [int]$ControlTcpPort = 0, [int]$ControlUdpPort = 0
    )
    $tables = Get-TableResults $Observation
    $per = [ordered]@{}
    foreach ($t in $script:Tables) { $per[$t] = $tables[$t].result }
    $out = [ordered]@{ Status = $null; Reasons = @(); PerTable = $per; Listeners = @(); ConnectedSockets = @(); RemoteUdpScan = 'NOT MEASURED'; EvidenceKind = 'listener_observation'; TargetKind = $TargetKind
        FormalPass = $false; FormalNote = 'procfs observation only; it is not the formal PASS of task 4.12 (a) without Get-ListenerFormalDecision' }
    $fin = { param($s, $why) $out.Status = $s; $out.Reasons = @($why); [pscustomobject]$out }
    $found = foreach ($t in $script:Tables) { foreach ($l in $tables[$t].listeners) { "${t}:$($l.port)" } }
    $out.Listeners = @($found)
    $out.ConnectedSockets = @(foreach ($t in $script:Tables) { foreach ($k in $tables[$t].connected) { "${t}:$($k.port)->$($k.remote)" } })
    if ($TargetKind -eq 'stopped') { return & $fin 'target_stopped' @('target_not_running') }
    if ($null -eq $Observation) { return & $fin 'inspection_failed' @('observation_missing') }
    if ($TargetKind -eq 'unknown') { return & $fin 'inspection_failed' @('target_kind_unknown') }
    if (@($found).Count -gt 0) { return & $fin 'listener_present' @($found) }
    $failed = @($script:Tables | Where-Object { $tables[$_].result -eq 'inspection_failed' })
    if ($failed.Count -gt 0) { return & $fin 'inspection_failed' @($failed | ForEach-Object { "table_unreadable:$_" }) }
    $nm = @($script:Tables | Where-Object { $tables[$_].result -eq 'NOT MEASURED' })
    if ($nm.Count -gt 0) { return & $fin 'scope_insufficient' @($nm | ForEach-Object { "not_measured:$_" }) }
    if ($null -eq $ControlObservation -or $ControlTcpPort -le 0 -or $ControlUdpPort -le 0) { return & $fin 'control_failed' @('control_not_supplied') }
    $cd = Test-ControlDetects $ControlObservation $ControlTcpPort $ControlUdpPort
    $why = @()
    if (-not $cd.Tcp) { $why += 'tcp_control_not_detected' }
    if (-not $cd.Udp) { $why += 'udp_control_not_detected' }
    if ($why.Count -gt 0) { return & $fin 'control_failed' $why }
    if ($TargetKind -eq 'diagnostic') { return & $fin 'diagnostic_only' @('target_is_not_the_real_runtime_entrypoint') }
    & $fin 'no_listener_verified' @('all_four_tables_read', 'positive_controls_detected', 'real_runtime_target')
}

# The formal decision of task 4.12 (a). The procfs verdict is one input of several; it is never enough alone. All of the following must hold:
#   * the procfs verdict is no_listener_verified for the REAL runtime (four tables, positive controls) and no connected UDP socket was observed;
#   * the measured container is the expected one: full Image IDs, equal; and it was on the expected network (names, equal and non-empty);
#   * a real TCP port check was made: its positive control connected, every expected port was refused (`closed`), none connected;
#   * a real UDP port check was made (task 4.12 (a) and design "Lab network (M4)" require a TCP and UDP port scan; procfs cannot replace it): every expected
#     port has a result. A datagram `response` is a listener; `icmp_unreachable` is closure evidence for that port; `no_response` is inconclusive and NEVER
#     counts as closure (it is listed in UdpInconclusivePorts). The UDP closure claim rests on the procfs tables with their positive control PLUS the UDP
#     check having been performed. A missing UDP check, or an expected port without a result, is not a formal PASS.
# The inputs are measurements supplied by the caller; nothing is measured or completed here.
$script:RuntimeDirection = 'reverse_proxy_to_runtime'
function Get-ListenerFormalDecision {
    param(
        $Verdict, [string]$ActualImageId, [string]$ExpectedImageId, [string]$ObservedNetwork, [string]$ExpectedNetwork,
        $TcpPortCheck = $null, $UdpPortCheck = $null
    )
    $why = [System.Collections.Generic.List[string]]::new()
    $imgOk = { param($s) $s -is [string] -and $s -cmatch '\Asha256:[0-9a-f]{64}\z' -and $s -cne ('sha256:' + ('0' * 64)) }
    if ($null -eq $Verdict -or $Verdict.PSObject.Properties['Status'] -eq $null) { $why.Add('procfs_verdict_missing') }
    else {
        if ($Verdict.Status -cne 'no_listener_verified') { $why.Add("procfs_not_verified:$($Verdict.Status)") }
        if ($Verdict.TargetKind -cne 'real_runtime') { $why.Add("target_not_real_runtime:$($Verdict.TargetKind)") }
        if (@(@($Verdict.ConnectedSockets) | Where-Object { $_ -like 'udp*' }).Count -gt 0) { $why.Add('connected_socket_observed') }   # a connected UDP socket still receives from its peer; an ESTABLISHED TCP socket stays an observation
    }
    if (-not (& $imgOk $ExpectedImageId) -or -not (& $imgOk $ActualImageId)) { $why.Add('image_id_invalid') }
    elseif ($ActualImageId -cne $ExpectedImageId) { $why.Add('image_id_mismatch') }
    if ([string]::IsNullOrEmpty($ExpectedNetwork) -or [string]::IsNullOrEmpty($ObservedNetwork)) { $why.Add('network_unidentified') }
    elseif ($ObservedNetwork -cne $ExpectedNetwork) { $why.Add('network_mismatch') }
    $tcpOk = $false
    if ($TcpPortCheck -isnot [System.Collections.IDictionary] -or $TcpPortCheck['Results'] -isnot [System.Collections.IDictionary] -or @($TcpPortCheck['ExpectedPorts']).Count -eq 0) { $why.Add('tcp_port_check_missing') }
    else {
        $tcpOk = $true
        # M4-2C1: the control value must be a real boolean true; missing, null, a string or a number is refused (never coerced).
        $tc = $TcpPortCheck['ControlConnected']
        if ($tc -isnot [bool]) { $why.Add('tcp_control_missing_or_invalid'); $tcpOk = $false } elseif (-not $tc) { $why.Add('tcp_control_not_connected'); $tcpOk = $false }
        # the decision is about listeners of the RUNTIME: the check must be the reverse-proxy -> runtime scan (the scan against reverse-proxy, with its expected open 8080, is group B of 4.15)
        if ($TcpPortCheck['Direction'] -isnot [string] -or $TcpPortCheck['Direction'] -cne $script:RuntimeDirection) { $why.Add('tcp_direction_not_runtime'); $tcpOk = $false }
        foreach ($port in @($TcpPortCheck['ExpectedPorts'])) {
            $res = $TcpPortCheck['Results']["$port"]
            if ($res -ceq 'closed') { continue }
            $tcpOk = $false
            if ($res -ceq 'connected') { $why.Add("tcp_port_open:$port") } else { $why.Add("tcp_port_inconclusive:$port") }
        }
    }
    $udpInconclusive = @(); $udpIcmp = @(); $udpPerformed = $false
    if ($UdpPortCheck -isnot [System.Collections.IDictionary] -or $UdpPortCheck['Results'] -isnot [System.Collections.IDictionary] -or @($UdpPortCheck['ExpectedPorts']).Count -eq 0) { $why.Add('udp_port_check_missing') }
    else {
        $udpPerformed = $true
        # M4-2C1: the UDP positive controls (ConvertTo-UdpPortCheck) are REQUIRED: a missing, null or non-boolean value is refused, false is a failed control.
        $uc = if ($UdpPortCheck.Contains('ControlResponded')) { $UdpPortCheck['ControlResponded'] } else { $null }
        if ($uc -isnot [bool]) { $why.Add('udp_control_missing_or_invalid') } elseif (-not $uc) { $why.Add('udp_control_failed') }
        if ($UdpPortCheck['Direction'] -isnot [string] -or $UdpPortCheck['Direction'] -cne $script:RuntimeDirection) { $why.Add('udp_direction_not_runtime') }
        if (@($UdpPortCheck['MeasurementFailures']).Where({ $null -ne $_ }).Count -gt 0) { $why.Add('udp_measurement_failed') }
        foreach ($port in @($UdpPortCheck['ExpectedPorts'])) {
            $res = $UdpPortCheck['Results']["$port"]
            if ($null -eq $res) { $why.Add("udp_port_not_measured:$port"); $udpPerformed = $false }
            elseif ($res -ceq 'response') { $why.Add("udp_port_responded:$port") }
            elseif ($res -ceq 'no_response') { $udpInconclusive += "$port" }
            elseif ($res -ceq 'icmp_unreachable') { $udpIcmp += "$port" }
            else { $why.Add("udp_result_unknown:$port") }
        }
    }
    [pscustomobject]@{
        FormalPass = ($why.Count -eq 0); Reasons = $why.ToArray(); TcpPortCheck = $tcpOk
        UdpClosureBasis = 'procfs_tables_with_positive_control_and_performed_udp_check'; UdpNoResponseCountedAsClosure = $false; UdpInconclusivePorts = $udpInconclusive; UdpIcmpUnreachablePorts = $udpIcmp; RemoteUdpScan = $(if ($udpPerformed) { 'performed' } else { 'NOT MEASURED' })
        # M4-2C1 (decision of 2026-11-29): a formal PASS is an acceptance on COMPOSITE evidence (procfs of the real runtime with controls, identity, the
        # performed scans with controls). It never states that every UDP port was proven closed: no_response is not closure, and icmp_unreachable is
        # inferred from the Linux errno (ICMP type and code are not captured).
        UdpScanPerformed = $udpPerformed; UdpFullClosureProven = $false; UdpIcmpEvidence = 'errno_inferred_not_captured'
        UdpNoResponseCount = @($udpInconclusive).Count; UdpIcmpUnreachableCount = @($udpIcmp).Count
        AcceptanceBasis = $(if ($why.Count -eq 0) { 'composite_evidence' } else { $null })
    }
}
# Network-none verdict for the Evaluator and the Audit_Config_Builder (4.12 (b)). The configuration check and the measured isolation are separate.
# Observation: @{ dev = @{ status; text }; route = @{ status; text } } read inside the container; Control: the same read in a container with a network.
function Get-InterfaceNames {
    param($Entry)
    if ($Entry -isnot [System.Collections.IDictionary] -or $Entry['status'] -cne 'ok' -or $Entry['text'] -isnot [string]) { return $null }
    $lines = @($Entry['text'] -split "`r?`n" | Where-Object { $_.Trim() -ne '' })
    if ($lines.Count -lt 3 -or $lines[0] -notmatch '^Inter-\|') { return $null }
    @($lines | Select-Object -Skip 2 | ForEach-Object { ($_ -split ':', 2)[0].Trim() })
}
function Get-NetworkNoneVerdict {
    param($Inspect, $Observation = $null, $ControlObservation = $null)
    $mode = if ($Inspect -is [System.Collections.IDictionary] -and $Inspect['HostConfig'] -is [System.Collections.IDictionary]) { [string]$Inspect['HostConfig']['NetworkMode'] } else { '' }
    $config = if ($mode -ceq 'none') { 'config_none' } else { 'config_not_none' }
    $o = [ordered]@{ Status = $null; Reasons = @(); ConfigCheck = $config; MeasuredIsolation = 'NOT MEASURED' }
    $fin = { param($s, $why) $o.Status = $s; $o.Reasons = @($why); [pscustomobject]$o }
    if ($config -ne 'config_none') { return & $fin 'config_failed' @("network_mode:$mode") }
    if ($null -eq $Observation) { return & $fin 'config_only' @('measured_isolation_not_measured') }
    $names = Get-InterfaceNames $Observation['dev']
    if ($null -eq $names) { $o.MeasuredIsolation = 'inspection_failed'; return & $fin 'inspection_failed' @('dev_table_unreadable') }
    $extra = @($names | Where-Object { $_ -ne 'lo' })
    if ($extra.Count -gt 0) { $o.MeasuredIsolation = 'network_present'; return & $fin 'not_isolated' @($extra | ForEach-Object { "interface:$_" }) }
    $cn = if ($null -ne $ControlObservation) { Get-InterfaceNames $ControlObservation['dev'] } else { $null }
    if ($null -eq $cn -or @($cn | Where-Object { $_ -ne 'lo' }).Count -eq 0) { $o.MeasuredIsolation = 'isolated_observed'; return & $fin 'control_failed' @('control_does_not_show_a_non_loopback_interface') }
    $o.MeasuredIsolation = 'isolated_observed'
    & $fin 'isolated_verified' @('config_none', 'only_loopback_observed', 'positive_control_saw_network')
}

# ---------------------------------------------------------------------------------------------------------------------
# M4-2C1: conversion of the measured probe results (labProbe.cjs scan, listenerControl.cjs controls) into the port-check inputs of
# Get-ListenerFormalDecision. Nothing is measured or completed here: a port without a recognised result stays absent (-> not measured).
# The probe classes are kept apart: procfs (listenerProbe.cjs), the network scan (labProbe.cjs) and the target identity (the decision inputs).
$script:UdpClasses = @('response', 'icmp_unreachable', 'no_response')
$script:IcmpBasis = 'ECONNREFUSED on a UDP socket connected to the target: Linux maps only ICMP destination unreachable code 3 (port unreachable), matched by the kernel to this socket 4-tuple, to that errno. ICMP type and code are not captured and the ICMP sender is not read. Other unreachable kinds (host, network, fragmentation) are measurement errors, not closure.'
# TCP: Scan = the `scan` object of labProbe (results per port), ControlResult = the labProbe class of the connection to the TCP control listener.
function ConvertTo-TcpPortCheck {
    param([Parameter(Mandatory)][int[]]$ExpectedPorts, $Scan, [string]$ControlResult, [string]$Direction = '')
    $res = @{}
    if ($Scan -is [System.Collections.IDictionary] -and $Scan['results'] -is [System.Collections.IDictionary]) {
        foreach ($p in $ExpectedPorts) { $v = $Scan['results']["$p"]; if ($v -is [string] -and $v -cmatch '^[a-z_]+$|^error:[A-Za-z0-9_]+$') { $res["$p"] = $v } }
    }
    @{ ExpectedPorts = @($ExpectedPorts); Results = $res; ControlConnected = ($ControlResult -ceq 'connected'); Direction = $Direction }
}
# UDP: Scan = the `udpScan` object of labProbe; Control = @{ Echo; Closed; Silent } (labProbe UDP classes against listenerControl.cjs).
# ControlResponded requires the echo listener to answer (receive path) AND a closed control port to give icmp_unreachable (ICMP path of the same vantage).
# The silent listener is recorded (it must read no_response) but does not gate the check.
function ConvertTo-UdpPortCheck {
    param([Parameter(Mandatory)][int[]]$ExpectedPorts, $Scan, $Control, [string]$Direction = '')
    $res = @{}; $failed = [System.Collections.Generic.List[string]]::new()
    if ($Scan -is [System.Collections.IDictionary] -and $Scan['results'] -is [System.Collections.IDictionary]) {
        foreach ($p in $ExpectedPorts) {
            $v = $Scan['results']["$p"]
            if ($v -is [string] -and $script:UdpClasses -ccontains $v) { $res["$p"] = $v } elseif ($null -ne $v) { $failed.Add("${p}:$v") }
        }
    }
    $ctl = if ($Control -is [System.Collections.IDictionary]) { $Control } else { @{} }
    $responded = ($ctl['Echo'] -ceq 'response' -and $ctl['Closed'] -ceq 'icmp_unreachable')
    @{
        ExpectedPorts = @($ExpectedPorts); Results = $res; ControlResponded = $responded; Direction = $Direction
        Control = @{ Echo = $ctl['Echo']; Closed = $ctl['Closed']; Silent = $ctl['Silent']; SilentIsNoResponse = ($ctl['Silent'] -ceq 'no_response') }
        MeasurementFailures = $failed.ToArray(); IcmpBasis = $script:IcmpBasis
    }
}
# Measurement PLAN for a later, separately approved step. Data only; nothing is executed here.
function Get-ListenerMeasurementPlan {
    param(
        [Parameter(Mandatory)][string]$ToolchainImageId, [Parameter(Mandatory)][string]$ProbeScriptHostPath, [Parameter(Mandatory)][string]$RuntimeContainerId, [Parameter(Mandatory)][string]$ControlContainerId,
        # M4-2C1 (all optional; without them the plan is the procfs-only plan of M4-1C1e). Together they add the bidirectional TCP and UDP scan and the controls.
        [string]$LabProbeScriptHostPath, [string]$ControlScriptHostPath, [string]$ReverseProxyContainerId, [int[]]$ScanPorts,
        [string]$LabNetwork = 'phoenix-discovery-lab', [string]$ProxyHost = 'reverse-proxy', [string]$RuntimeHost, [string]$ControlHost,
        [int]$ControlTcpPort = 9101, [int]$ControlUdpEchoPort = 9102, [int]$ControlUdpSilentPort = 9103, [int]$ControlClosedUdpPort = 9104,
        [int]$UdpTimeoutMs = 2000, [int]$UdpPaceMs = 0, [int]$ControlDurationMs = 600000
    )
    if ($ToolchainImageId -notmatch '^sha256:[0-9a-f]{64}$') { throw 'ToolchainImageId must be a full image ID (sha256:<64 hex>).' }
    foreach ($c in @($RuntimeContainerId, $ControlContainerId)) { if ($c -notmatch '^[0-9a-f]{12,64}$') { throw 'Container IDs must be hexadecimal container IDs.' } }
    $mk = { param($target) @('run', '--rm', '--pull', 'never', '--platform', 'linux/amd64', '--network', "container:$target", '--read-only', '--cap-drop', 'ALL',
            '--security-opt', 'no-new-privileges', '--user', '10001:10001', '--memory', '128m', '--cpus', '1', '--pids-limit', '64', '--tmpfs', '/tmp:rw,size=8m',
            '-v', "${ProbeScriptHostPath}:/probe/listenerProbe.cjs:ro", $ToolchainImageId, 'node', '/probe/listenerProbe.cjs') }
    $steps = [System.Collections.Generic.List[object]]::new()
    $steps.Add([pscustomobject]@{ Name = 'inspect-runtime'; DockerArgs = @('inspect', $RuntimeContainerId, '--format', '{{json .}}'); Notes = 'Read-only. Feed to Get-ListenerTargetKind with the exact real entrypoint+cmd; a sleep container is `diagnostic`.' })
    $steps.Add([pscustomobject]@{ Name = 'control-listeners'; Notes = 'Needs a separately approved control container (same toolchain image) that holds one known TCP and one known UDP listener on the lab network. Its ports are the ControlTcpPort and ControlUdpPort of the verdict.'; DockerArgs = @() })
    $steps.Add([pscustomobject]@{ Name = 'observe-runtime'; DockerArgs = (& $mk $RuntimeContainerId); Notes = 'Joins the network namespace of the RUNNING real runtime and reads its four socket tables. Must run while the real runtime process is running.' })
    $steps.Add([pscustomobject]@{ Name = 'observe-control'; DockerArgs = (& $mk $ControlContainerId); Notes = 'Same probe against the control container (positive control).' })
    $notMeasured = @('remote UDP port scan against reverse-proxy and from it', 'ICMP and IPv6 paths')
    $net = $PSBoundParameters.ContainsKey('ScanPorts')
    if ($net) {
        foreach ($k in 'LabProbeScriptHostPath', 'ControlScriptHostPath', 'ReverseProxyContainerId', 'RuntimeHost', 'ControlHost') { if ([string]::IsNullOrEmpty((Get-Variable $k -ValueOnly))) { throw "$k is required with ScanPorts." } }
        if ($ReverseProxyContainerId -notmatch '^[0-9a-f]{12,64}$') { throw 'Container IDs must be hexadecimal container IDs.' }
        if (@($ScanPorts).Count -eq 0) { throw 'ScanPorts must not be empty (the port set comes from the lab plan, New-LabPlan).' }
        $cp = @($ControlTcpPort, $ControlUdpEchoPort, $ControlUdpSilentPort, $ControlClosedUdpPort)
        if (@($cp | Select-Object -Unique).Count -ne 4 -or @($cp | Where-Object { $_ -in $ScanPorts }).Count -gt 0) { throw 'Control ports must be distinct and outside ScanPorts.' }
        $ports = @($ScanPorts)
        $probeCreate = { param($net, $planObj, $role) @('create', '--pull', 'never', '--platform', 'linux/amd64', '--network', $net, '--label', "phoenix.m4-2c1=$role", '--read-only', '--cap-drop', 'ALL',
                '--security-opt', 'no-new-privileges:true', '--user', '10001:10001', '--memory', '256m', '--cpus', '0.5', '--pids-limit', '64', '--tmpfs', '/tmp:rw,size=16m',
                '--env', ('PHOENIX_PROBE_PLAN=' + ($planObj | ConvertTo-Json -Depth 8 -Compress)), '-v', "${LabProbeScriptHostPath}:/probe/labProbe.cjs:ro", $ToolchainImageId, 'node', '/probe/labProbe.cjs') }
        $scan = { param($h) @{ host = $h; ports = $ports; timeoutMs = 1500; concurrency = 64 } }
        $uscan = { param($h) @{ host = $h; ports = $ports; timeoutMs = $UdpTimeoutMs; concurrency = $(if ($UdpPaceMs -gt 0) { 1 } else { 64 }); paceMs = $UdpPaceMs } }
        $ctlPlan = @{ tcp = @(@{ id = 'control-tcp'; host = $ControlHost; port = $ControlTcpPort }); udp = @(@{ id = 'control-udp-echo'; host = $ControlHost; port = $ControlUdpEchoPort }, @{ id = 'control-udp-silent'; host = $ControlHost; port = $ControlUdpSilentPort }, @{ id = 'control-udp-closed'; host = $ControlHost; port = $ControlClosedUdpPort }) }
        $steps.Add([pscustomobject]@{ Name = 'start-control-listeners'; Notes = "Control container on the lab network with known listeners (TCP $ControlTcpPort, UDP echo $ControlUdpEchoPort, UDP silent $ControlUdpSilentPort; UDP $ControlClosedUdpPort is closed). Its network alias is the ControlHost."
                DockerArgs = @('create', '--pull', 'never', '--platform', 'linux/amd64', '--network', $LabNetwork, '--network-alias', $ControlHost, '--label', 'phoenix.m4-2c1=control', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true', '--user', '10001:10001',
                    '--memory', '128m', '--cpus', '0.5', '--pids-limit', '64', '--tmpfs', '/tmp:rw,size=8m', '--env', ('PHOENIX_CONTROL_PLAN=' + (@{ tcpPort = $ControlTcpPort; udpEchoPort = $ControlUdpEchoPort; udpSilentPort = $ControlUdpSilentPort; durationMs = $ControlDurationMs } | ConvertTo-Json -Compress)),
                    '-v', "${ControlScriptHostPath}:/probe/listenerControl.cjs:ro", $ToolchainImageId, 'node', '/probe/listenerControl.cjs') })
        $steps.Add([pscustomobject]@{ Name = 'scan-lab-to-proxy'; Direction = 'lab_to_reverse_proxy'; Notes = 'Runtime-equivalent vantage (lab network only). TCP scan and UDP scan of the reverse-proxy over the whole ScanPorts set; the TCP positive control is reverse-proxy:8080 (connected).'
                DockerArgs = (& $probeCreate $LabNetwork @{ scan = (& $scan $ProxyHost); udpScan = (& $uscan $ProxyHost); tcp = @(@{ id = 'proxy-8080'; host = $ProxyHost; port = 8080 }); startDelayMs = 2000 } 'scan-lab-to-proxy') })
        $steps.Add([pscustomobject]@{ Name = 'scan-proxy-to-runtime'; Direction = 'reverse_proxy_to_runtime'; Notes = 'Vantage of the reverse-proxy: joins its network namespace (read-only use; it opens only the probe sockets) and scans the runtime over the same ScanPorts set, TCP and UDP.'
                DockerArgs = (& $probeCreate "container:$ReverseProxyContainerId" @{ scan = (& $scan $RuntimeHost); udpScan = (& $uscan $RuntimeHost); startDelayMs = 2000 } 'scan-proxy-to-runtime') })
        $steps.Add([pscustomobject]@{ Name = 'control-lab'; Direction = 'lab_controls'; Notes = 'Positive controls from the lab vantage: TCP connect to the control listener (connected), UDP echo (response), the silent UDP port (no_response), a closed UDP port (icmp_unreachable). Run immediately before and after each UDP scan.'
                DockerArgs = (& $probeCreate $LabNetwork $ctlPlan 'control-lab') })
        $steps.Add([pscustomobject]@{ Name = 'control-proxy'; Direction = 'proxy_controls'; Notes = 'The same controls from the reverse-proxy vantage (container:<reverse-proxy>), so the second direction has its own positive control.'
                DockerArgs = (& $probeCreate "container:$ReverseProxyContainerId" $ctlPlan 'control-proxy') })
        $notMeasured = @('ICMP and IPv6 paths')
    }
    [pscustomobject]@{
        Executed = $false
        Steps = $steps.ToArray()
        RequiredApprovals = @('starting the real runtime for the measurement (4.16 session)', 'starting the probe containers (network container: join)', 'starting the control container with known listeners', 'the exact toolchain Image ID')
        NotMeasured = $notMeasured
    }
}
Export-ModuleMember -Function ConvertFrom-ProcNetTable, ConvertFrom-ListenerOutput, Get-ListenerTargetKind, Get-ListenerVerdict, Get-ListenerFormalDecision, Get-NetworkNoneVerdict, Get-ListenerMeasurementPlan, ConvertTo-TcpPortCheck, ConvertTo-UdpPortCheck
