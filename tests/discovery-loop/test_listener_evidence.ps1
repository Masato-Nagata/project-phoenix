#Requires -Version 7.0
# Tests of tests/discovery-loop/lib/listenerEvidence.psm1 (task 4.12, M4-1C1e). Pure data: synthetic /proc/net text and fake `docker inspect` data.
# No Docker, no socket, no network, no process other than this one.
. (Join-Path $PSScriptRoot 'lib/testlib.ps1')
Import-Module (Join-Path $PSScriptRoot 'lib/listenerEvidence.psm1') -Force -DisableNameChecking

$HDR_TCP = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode`n"
$HDR_UDP = "   sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode ref pointer drops`n"
function Row { param([int]$N, [string]$Local, [string]$St) "   ${N}: $Local 00000000:0000 $St 00000000:00000000 00:00000000 00000000     0        0 12345 1 0000000000000000 100 0 0 10 0`n" }
function Port4 { param([int]$p) '00000000:' + $p.ToString('X4') }
function Port6 { param([int]$p) ('0' * 32) + ':' + $p.ToString('X4') }
function Tbl { param([string]$Kind, [string[]]$Rows = @()) $h = if ($Kind -like 'udp*') { $HDR_UDP } else { $HDR_TCP }; $h + ($Rows -join '') }
function Ok { param([string]$Text) @{ status = 'ok'; text = $Text } }
# An observation with no listener anywhere (closed sockets only).
function New-Obs {
    param([hashtable]$Replace = @{}, [string[]]$Omit = @())
    $t = @{
        tcp = Ok (Tbl 'tcp' @((Row 0 '0100007F:1F90' '01')))     # an ESTABLISHED socket is not a listener
        tcp6 = Ok (Tbl 'tcp6')
        udp = Ok (Tbl 'udp' @((Row 0 '0100007F:0035' '01')))     # a connected UDP socket (state 01) is not a bound listener
        udp6 = Ok (Tbl 'udp6')
    }
    foreach ($k in $Replace.Keys) { $t[$k] = $Replace[$k] }
    foreach ($k in $Omit) { $t.Remove($k) }
    @{ schema = 'phx-listener-obs/1'; tables = $t; dev = Ok "Inter-|   Receive                                                |  Transmit`n face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed`n    lo:       0       0    0    0    0     0          0         0        0       0    0    0    0     0       0          0`n" }
}
$CTL_TCP = 18080; $CTL_UDP = 18053
$control = New-Obs -Replace @{ tcp = Ok (Tbl 'tcp' @((Row 0 (Port4 $CTL_TCP) '0A'))); udp = Ok (Tbl 'udp' @((Row 0 (Port4 $CTL_UDP) '07'))) }
function Get-V { param($Obs, [string]$Kind = 'real_runtime', $Ctl = $control) Get-ListenerVerdict -Observation $Obs -TargetKind $Kind -ControlObservation $Ctl -ControlTcpPort $CTL_TCP -ControlUdpPort $CTL_UDP }

# --- table parser ---
$p = ConvertFrom-ProcNetTable -Text (Tbl 'tcp' @((Row 0 (Port4 8080) '0A'), (Row 1 (Port4 9) '01'))) -Table tcp
Test-Case 'parser: TCP state 0A is a listener, state 01 is not' ($p.ok -and $p.Listeners.Count -eq 1 -and $p.Listeners[0].port -eq 8080 -and $p.entries -eq 2)
$p = ConvertFrom-ProcNetTable -Text (Tbl 'udp' @((Row 0 (Port4 53) '07'), (Row 1 (Port4 54) '01'))) -Table udp
Test-Case 'parser: UDP state 07 is a bound socket, state 01 is not' ($p.ok -and $p.Listeners.Count -eq 1 -and $p.Listeners[0].port -eq 53)
$p = ConvertFrom-ProcNetTable -Text (Tbl 'tcp6' @((Row 0 (Port6 443) '0A'))) -Table tcp6
Test-Case 'parser: IPv6 table with a 32-digit address' ($p.ok -and $p.Listeners.Count -eq 1 -and $p.Listeners[0].port -eq 443)
Test-Case 'parser: header only is ok with no listener' ((ConvertFrom-ProcNetTable -Text (Tbl 'tcp') -Table tcp).ok)
Test-Case 'parser: UDP 0A is not a listener (state map differs by protocol)' ((ConvertFrom-ProcNetTable -Text (Tbl 'udp' @((Row 0 (Port4 53) '0A'))) -Table udp).Listeners.Count -eq 0)
Test-Case 'parser: TCP 07 is not a listener' ((ConvertFrom-ProcNetTable -Text (Tbl 'tcp' @((Row 0 (Port4 53) '07'))) -Table tcp).Listeners.Count -eq 0)
foreach ($bad in '', "   `n", 'garbage', "no header`n 0: 00000000:1F90 00000000:0000 0A", ((Tbl 'tcp') + "   0: not-a-row`n")) {
    Test-Case "parser: not ok for '$($bad.Substring(0,[Math]::Min(14,$bad.Length)).Trim())'" (-not (ConvertFrom-ProcNetTable -Text $bad -Table tcp).ok)
}

# --- verdict: the seven classes ---
$v = Get-V (New-Obs)
Test-Case 'no_listener_verified: four tables read, no listener, controls detected, real runtime' ($v.Status -eq 'no_listener_verified') ($v.Status + ' ' + ($v.Reasons -join ','))
Test-Case 'no_listener_verified: remote UDP scan is still NOT MEASURED' ($v.RemoteUdpScan -eq 'NOT MEASURED')
Test-Case 'no_listener_verified: every table is none_observed' (@($v.PerTable.Values | Where-Object { $_ -ne 'none_observed' }).Count -eq 0)
foreach ($c in @(@('tcp', (Port4 8080), '0A'), @('tcp6', (Port6 8080), '0A'), @('udp', (Port4 5353), '07'), @('udp6', (Port6 5353), '07'))) {
    $r = Get-V (New-Obs -Replace @{ $c[0] = Ok (Tbl $c[0] @((Row 0 $c[1] $c[2]))) })
    Test-Case "listener_present: a listener in $($c[0]) is reported" ($r.Status -eq 'listener_present' -and $r.PerTable[$c[0]] -eq 'listener_present') ($r.Status)
}
Test-Case 'listener_present: reported even for a diagnostic target' ((Get-V (New-Obs -Replace @{ tcp = Ok (Tbl 'tcp' @((Row 0 (Port4 8080) '0A'))) }) 'diagnostic').Status -eq 'listener_present')
Test-Case 'listener_present: reported even when the controls are missing' ((Get-V (New-Obs -Replace @{ tcp = Ok (Tbl 'tcp' @((Row 0 (Port4 8080) '0A'))) }) 'real_runtime' $null).Status -eq 'listener_present')
Test-Case 'listener_present: lists the observed ports' ((Get-V (New-Obs -Replace @{ tcp = Ok (Tbl 'tcp' @((Row 0 (Port4 8080) '0A'))) })).Listeners -contains 'tcp:8080')
# inspection_failed
foreach ($t in 'tcp', 'tcp6', 'udp', 'udp6') {
    $r = Get-V (New-Obs -Replace @{ $t = @{ status = 'error:EACCES'; text = '' } })
    Test-Case "inspection_failed: $t unreadable -> inspection_failed, not no_listener" ($r.Status -eq 'inspection_failed' -and $r.PerTable[$t] -eq 'inspection_failed') $r.Status
    $r = Get-V (New-Obs -Replace @{ $t = Ok 'garbage' })
    Test-Case "inspection_failed: $t unparsable -> inspection_failed" ($r.Status -eq 'inspection_failed')
}
Test-Case 'inspection_failed: no observation at all' ((Get-ListenerVerdict -Observation $null -TargetKind real_runtime).Status -eq 'inspection_failed')
Test-Case 'inspection_failed: unknown target kind' ((Get-V (New-Obs) 'unknown').Status -eq 'inspection_failed')
# scope_insufficient
foreach ($t in 'tcp', 'tcp6', 'udp', 'udp6') {
    $r = Get-V (New-Obs -Omit @($t))
    Test-Case "scope_insufficient: $t not measured -> scope_insufficient with NOT MEASURED" ($r.Status -eq 'scope_insufficient' -and $r.PerTable[$t] -eq 'NOT MEASURED') ($r.Status)
}
$r = Get-V (New-Obs -Omit @('udp', 'udp6'))
Test-Case 'scope_insufficient: TCP only never claims that UDP has no listener' ($r.Status -eq 'scope_insufficient' -and $r.PerTable['tcp'] -eq 'none_observed' -and $r.PerTable['udp'] -eq 'NOT MEASURED' -and $r.PerTable['udp6'] -eq 'NOT MEASURED' -and $r.Status -ne 'no_listener_verified')
# target_stopped
$r = Get-V (New-Obs) 'stopped'
Test-Case 'target_stopped: a stopped target is not "no listener"' ($r.Status -eq 'target_stopped')
Test-Case 'target_stopped: wins over a missing observation' ((Get-ListenerVerdict -Observation $null -TargetKind stopped).Status -eq 'target_stopped')
# diagnostic_only
$r = Get-V (New-Obs) 'diagnostic'
Test-Case 'diagnostic_only: a sleep/diagnostic target never yields no_listener_verified' ($r.Status -eq 'diagnostic_only')
# control_failed
Test-Case 'control_failed: no control supplied' ((Get-V (New-Obs) 'real_runtime' $null).Status -eq 'control_failed')
Test-Case 'control_failed: control without a listener (blind method)' ((Get-V (New-Obs) 'real_runtime' (New-Obs)).Status -eq 'control_failed')
$r = Get-V (New-Obs) 'real_runtime' (New-Obs -Replace @{ tcp = Ok (Tbl 'tcp' @((Row 0 (Port4 $CTL_TCP) '0A'))) })
Test-Case 'control_failed: TCP control only, UDP control missing' ($r.Status -eq 'control_failed' -and $r.Reasons -contains 'udp_control_not_detected')
$r = Get-V (New-Obs) 'real_runtime' (New-Obs -Replace @{ udp = Ok (Tbl 'udp' @((Row 0 (Port4 $CTL_UDP) '07'))) })
Test-Case 'control_failed: UDP control only, TCP control missing' ($r.Status -eq 'control_failed' -and $r.Reasons -contains 'tcp_control_not_detected')
$r = Get-V (New-Obs) 'real_runtime' (New-Obs -Replace @{ tcp = Ok (Tbl 'tcp' @((Row 0 (Port4 9999) '0A'))); udp = Ok (Tbl 'udp' @((Row 0 (Port4 9998) '07'))) })
Test-Case 'control_failed: control listeners on the wrong ports' ($r.Status -eq 'control_failed')
Test-Case 'control_failed: control observation unreadable' ((Get-V (New-Obs) 'real_runtime' (New-Obs -Replace @{ tcp = @{ status = 'error:EACCES'; text = '' } })).Status -eq 'control_failed')
Test-Case 'control_failed: control ports not given' ((Get-ListenerVerdict -Observation (New-Obs) -TargetKind real_runtime -ControlObservation $control).Status -eq 'control_failed')

# --- exhaustive: the only way to no_listener_verified is the full set ---
$ok = 0
foreach ($kind in 'real_runtime', 'diagnostic', 'stopped', 'unknown') { if ((Get-V (New-Obs) $kind).Status -eq 'no_listener_verified') { $ok++ } }
Test-Case 'exhaustive: of four target kinds only real_runtime can reach no_listener_verified' ($ok -eq 1)

# --- output parsing ---
$line = 'PHX_LISTENER_OBS ' + ((New-Obs) | ConvertTo-Json -Depth 8 -Compress)
Test-Case 'output: a valid line parses' ($null -ne (ConvertFrom-ListenerOutput -StdOut $line -ExitCode 0))
Test-Case 'output: a non-zero exit code is a failed run' ($null -eq (ConvertFrom-ListenerOutput -StdOut $line -ExitCode 1))
Test-Case 'output: two lines are refused' ($null -eq (ConvertFrom-ListenerOutput -StdOut ($line + "`n" + $line) -ExitCode 0))
Test-Case 'output: no line is refused' ($null -eq (ConvertFrom-ListenerOutput -StdOut 'nothing' -ExitCode 0))
Test-Case 'output: bad JSON is refused' ($null -eq (ConvertFrom-ListenerOutput -StdOut 'PHX_LISTENER_OBS {bad' -ExitCode 0))
Test-Case 'output: wrong schema is refused' ($null -eq (ConvertFrom-ListenerOutput -StdOut ($line -replace 'phx-listener-obs/1', 'x/1') -ExitCode 0))
$parsed = ConvertFrom-ListenerOutput -StdOut $line -ExitCode 0
Test-Case 'output: a parsed observation reaches no_listener_verified through the verdict' ((Get-V $parsed).Status -eq 'no_listener_verified')
Test-Case 'output: a failed run reaches inspection_failed, not no_listener' ((Get-V (ConvertFrom-ListenerOutput -StdOut $line -ExitCode 7)).Status -eq 'inspection_failed')

# --- target kind from `docker inspect` data ---
$expected = @('/usr/local/bin/node', 'dist/main.js')
function Insp { param([bool]$Running, [string]$Path, [string[]]$A) @{ State = @{ Running = $Running }; Path = $Path; Args = $A } }
Test-Case 'kind: running with the exact runtime command -> real_runtime' ((Get-ListenerTargetKind (Insp $true '/usr/local/bin/node' @('dist/main.js')) $expected) -eq 'real_runtime')
Test-Case 'kind: running sleep -> diagnostic' ((Get-ListenerTargetKind (Insp $true 'sleep' @('3600')) $expected) -eq 'diagnostic')
Test-Case 'kind: same binary, other args -> diagnostic' ((Get-ListenerTargetKind (Insp $true '/usr/local/bin/node' @('-e', 'setTimeout(()=>{},1e9)')) $expected) -eq 'diagnostic')
Test-Case 'kind: not running -> stopped' ((Get-ListenerTargetKind (Insp $false '/usr/local/bin/node' @('dist/main.js')) $expected) -eq 'stopped')
Test-Case 'kind: no inspect data -> unknown' ((Get-ListenerTargetKind $null $expected) -eq 'unknown')
Test-Case 'kind: no expected command is never real_runtime' ((Get-ListenerTargetKind (Insp $true 'sleep' @('1')) @()) -eq 'diagnostic')

# --- Builder / Evaluator network none: configuration and measurement are separate ---
$dev = @{ status = 'ok'; text = (New-Obs).dev.text }
$devNet = @{ status = 'ok'; text = ((New-Obs).dev.text + "  eth0: 100 1 0 0 0 0 0 0 100 1 0 0 0 0 0 0`n") }
$none = @{ HostConfig = @{ NetworkMode = 'none' } }
$bridge = @{ HostConfig = @{ NetworkMode = 'bridge' } }
Test-Case 'network: config none without a measurement is config_only, isolation NOT MEASURED' ((Get-NetworkNoneVerdict -Inspect $none).Status -eq 'config_only' -and (Get-NetworkNoneVerdict -Inspect $none).MeasuredIsolation -eq 'NOT MEASURED')
Test-Case 'network: config not none -> config_failed' ((Get-NetworkNoneVerdict -Inspect $bridge -Observation @{ dev = $dev }).Status -eq 'config_failed')
Test-Case 'network: missing inspect data -> config_failed' ((Get-NetworkNoneVerdict -Inspect $null).Status -eq 'config_failed')
Test-Case 'network: only lo plus a control that sees eth0 -> isolated_verified' ((Get-NetworkNoneVerdict -Inspect $none -Observation @{ dev = $dev } -ControlObservation @{ dev = $devNet }).Status -eq 'isolated_verified')
Test-Case 'network: only lo without a control -> control_failed' ((Get-NetworkNoneVerdict -Inspect $none -Observation @{ dev = $dev }).Status -eq 'control_failed')
Test-Case 'network: a control that also shows only lo -> control_failed' ((Get-NetworkNoneVerdict -Inspect $none -Observation @{ dev = $dev } -ControlObservation @{ dev = $dev }).Status -eq 'control_failed')
Test-Case 'network: config none but eth0 observed -> not_isolated' ((Get-NetworkNoneVerdict -Inspect $none -Observation @{ dev = $devNet } -ControlObservation @{ dev = $devNet }).Status -eq 'not_isolated')
Test-Case 'network: unreadable dev table -> inspection_failed' ((Get-NetworkNoneVerdict -Inspect $none -Observation @{ dev = @{ status = 'error:EACCES'; text = '' } }).Status -eq 'inspection_failed')
Test-Case 'network: unparsable dev table -> inspection_failed' ((Get-NetworkNoneVerdict -Inspect $none -Observation @{ dev = (Ok 'garbage') }).Status -eq 'inspection_failed')

# --- plan (data only) ---
$img = 'sha256:' + ('d' * 64)
$plan = Get-ListenerMeasurementPlan -ToolchainImageId $img -ProbeScriptHostPath 'C:\x\listenerProbe.cjs' -RuntimeContainerId 'abcdef123456' -ControlContainerId '123456abcdef'
$obs = @($plan.Steps | Where-Object { $_.Name -like 'observe-*' })
Test-Case 'plan: not executed; steps for inspect, control, runtime and control observation' ($plan.Executed -eq $false -and $plan.Steps.Count -eq 4 -and $obs.Count -eq 2)
foreach ($s in $obs) {
    $a = $s.DockerArgs -join ' '
    Test-Case "plan: $($s.Name) joins a container namespace, read-only, cap-drop ALL, 10001:10001, pull never" ($a -match '--network container:[0-9a-f]+' -and $a -match '--read-only' -and $a -match '--cap-drop ALL' -and $a -match '--user 10001:10001' -and $a -match '--pull never' -and $a -match 'no-new-privileges')
    Test-Case "plan: $($s.Name) has one read-only script mount and no other mount" (@($s.DockerArgs | Where-Object { $_ -eq '-v' }).Count -eq 1 -and $a -match 'listenerProbe\.cjs:/probe/listenerProbe\.cjs:ro')
}
Test-Case 'plan: the plan lists approvals and the unmeasured paths' ($plan.RequiredApprovals.Count -ge 3 -and ($plan.NotMeasured -join ' ') -match 'remote UDP')
Test-Throws 'plan: a tag instead of an image ID is refused' { Get-ListenerMeasurementPlan -ToolchainImageId 'node:latest' -ProbeScriptHostPath 'x' -RuntimeContainerId 'abcdef123456' -ControlContainerId '123456abcdef' } '*full image ID*'
Test-Throws 'plan: a container name instead of an ID is refused' { Get-ListenerMeasurementPlan -ToolchainImageId $img -ProbeScriptHostPath 'x' -RuntimeContainerId 'phoenix-runtime' -ControlContainerId '123456abcdef' } '*Container IDs*'

# --- M4-2A: connected sockets are kept, and the procfs verdict is never the formal PASS ---
function RowR { param([int]$N, [string]$Local, [string]$Remote, [string]$St) "   ${N}: $Local $Remote $St 00000000:00000000 00:00000000 00000000     0        0 12345 1 0000000000000000 100 0 0 10 0`n" }
$pc = ConvertFrom-ProcNetTable -Text (Tbl 'udp' @((RowR 0 (Port4 53) '0A000002:0035' '01'), (RowR 1 (Port4 5353) '00000000:0000' '07'))) -Table udp
Test-Case 'connected UDP: the state 01 socket is kept with its local port and peer, apart from the bound listener' ($pc.ok -and $pc.Listeners.Count -eq 1 -and $pc.Listeners[0].port -eq 5353 -and $pc.Connected.Count -eq 1 -and $pc.Connected[0].port -eq 53 -and $pc.Connected[0].remote -ceq '0A000002:0035')
Test-Case 'connected UDP: a connected socket is not counted as a listener (the existing state 07 judgement is unchanged)' ((ConvertFrom-ProcNetTable -Text (Tbl 'udp' @((RowR 0 (Port4 53) '0A000002:0035' '01'))) -Table udp).Listeners.Count -eq 0)
$vc = Get-V (New-Obs -Replace @{ udp = Ok (Tbl 'udp' @((RowR 0 (Port4 53) '0A000002:0035' '01'))) })
Test-Case 'connected UDP: the verdict keeps the observation in ConnectedSockets and the status stays no_listener_verified' ($vc.Status -eq 'no_listener_verified' -and (@($vc.ConnectedSockets) -contains 'udp:53->0A000002:0035') -and @($vc.Listeners).Count -eq 0)
Test-Case 'verdict: FormalPass is always false; the procfs verdict alone is not the formal PASS of 4.12 (a)' ((Get-V (New-Obs)).FormalPass -eq $false -and (Get-V (New-Obs)).Status -eq 'no_listener_verified' -and (Get-V (New-Obs)).FormalNote -match 'not the formal PASS')
Test-Case 'verdict: the target kind is part of the verdict' ((Get-V (New-Obs)).TargetKind -ceq 'real_runtime' -and (Get-V (New-Obs) 'diagnostic').TargetKind -ceq 'diagnostic')
$IMGL = 'sha256:' + ('a' * 64); $NETL = 'phoenix-discovery-lab'
$tcpOk = @{ ControlConnected = $true; ExpectedPorts = @(8080, 3306); Results = @{ '8080' = 'closed'; '3306' = 'closed' } }
$cleanObs = New-Obs -Replace @{ tcp = Ok (Tbl 'tcp'); udp = Ok (Tbl 'udp') }
$udpOk = @{ ExpectedPorts = @(53, 5353); Results = @{ '53' = 'no_response'; '5353' = 'icmp_unreachable' } }
function Get-F { param($V = (Get-V $cleanObs), $Actual = $IMGL, $Expected = $IMGL, $Net = $NETL, $ExpNet = $NETL, $Tcp = $tcpOk, $Udp = $udpOk) Get-ListenerFormalDecision -Verdict $V -ActualImageId $Actual -ExpectedImageId $Expected -ObservedNetwork $Net -ExpectedNetwork $ExpNet -TcpPortCheck $Tcp -UdpPortCheck $Udp }
$f0 = Get-F
Test-Case 'formal: procfs no_listener_verified + real runtime + exact Image ID + expected network + TCP refusals with a connected control -> FormalPass' ($f0.FormalPass -and $f0.Reasons.Count -eq 0) ($f0.Reasons -join ',')
Test-Case 'formal: UDP closure rests on procfs with control; a performed UDP check is required; no-response is never counted as closure' ($f0.UdpClosureBasis -ceq 'procfs_tables_with_positive_control_and_performed_udp_check' -and $f0.RemoteUdpScan -ceq 'performed' -and $f0.UdpNoResponseCountedAsClosure -eq $false)
function Test-F { param([string]$Name, $F, [string]$Code) Test-Case $Name (-not $F.FormalPass -and ($F.Reasons -join ',') -like "*$Code*") ($F.Reasons -join ',') }
Test-F 'formal: the procfs verdict of a diagnostic target (for example sleep) is refused' (Get-F -V (Get-V (New-Obs) 'diagnostic')) 'procfs_not_verified:diagnostic_only'
Test-F 'formal: a listener_present verdict is refused' (Get-F -V (Get-V (New-Obs -Replace @{ tcp = Ok (Tbl 'tcp' @((Row 0 (Port4 8080) '0A'))) }))) 'procfs_not_verified:listener_present'
Test-F 'formal: a missing verdict is refused' (Get-F -V $null) 'procfs_verdict_missing'
Test-F 'formal: a connected UDP socket is not silently accepted' (Get-F -V $vc)
Test-Case 'formal: an ESTABLISHED TCP socket stays an observation and does not block' ((Get-F -V (Get-V (New-Obs -Replace @{ udp = Ok (Tbl 'udp') }))).FormalPass) 'connected_socket_observed'
Test-F 'formal: without the TCP port check the procfs verdict is not enough' (Get-F -Tcp $null) 'tcp_port_check_missing'
Test-F 'formal: a TCP control that did not connect makes the check blind' (Get-F -Tcp @{ ControlConnected = $false; ExpectedPorts = @(8080); Results = @{ '8080' = 'closed' } }) 'tcp_control_not_connected'
Test-F 'formal: a TCP port that connected is open' (Get-F -Tcp @{ ControlConnected = $true; ExpectedPorts = @(8080); Results = @{ '8080' = 'connected' } }) 'tcp_port_open:8080'
Test-F 'formal: a TCP port that timed out (blocked) is inconclusive, not closed' (Get-F -Tcp @{ ControlConnected = $true; ExpectedPorts = @(8080); Results = @{ '8080' = 'blocked' } }) 'tcp_port_inconclusive:8080'
Test-F 'formal: an expected TCP port without a result is inconclusive' (Get-F -Tcp @{ ControlConnected = $true; ExpectedPorts = @(8080, 9); Results = @{ '8080' = 'closed' } }) 'tcp_port_inconclusive:9'
Test-F 'formal: another Image ID than the expected one is refused' (Get-F -Actual ('sha256:' + ('b' * 64))) 'image_id_mismatch'
Test-F 'formal: a tag in place of an Image ID is refused' (Get-F -Actual 'phoenix/discovery-runtime:m4') 'image_id_invalid'
Test-F 'formal: another network than the expected one is refused' (Get-F -Net 'bridge') 'network_mismatch'
Test-F 'formal: an unidentified network is refused' (Get-F -Net '') 'network_unidentified'
Test-F 'formal: a UDP datagram response is a listener' (Get-F -Udp @{ ExpectedPorts = @(53); Results = @{ '53' = 'response' } }) 'udp_port_responded:53'
$fn = Get-F -Udp @{ ExpectedPorts = @(53, 5353); Results = @{ '53' = 'no_response'; '5353' = 'icmp_unreachable' } }
Test-Case 'formal: UDP no-response is inconclusive: kept as such, not a failure and not a proof; icmp_unreachable is accepted' ($fn.FormalPass -and (@($fn.UdpInconclusivePorts) -join ',') -ceq '53')
Test-F 'formal: without a UDP port check procfs alone is NOT a formal PASS (task 4.12 (a) requires a TCP and UDP port scan)' (Get-F -Udp $null) 'udp_port_check_missing'
Test-F 'formal: an empty UDP check (no expected ports) is not a performed scan' (Get-F -Udp @{ ExpectedPorts = @(); Results = @{} }) 'udp_port_check_missing'
Test-F 'formal: an expected UDP port without a result was not measured' (Get-F -Udp @{ ExpectedPorts = @(53, 5353); Results = @{ '53' = 'no_response' } }) 'udp_port_not_measured:5353'
Test-Case 'formal: a performed UDP check with only no_response passes the check but never counts no-response as closure' ((Get-F -Udp @{ ExpectedPorts = @(53); Results = @{ '53' = 'no_response' } }).UdpNoResponseCountedAsClosure -eq $false -and (Get-F -Udp @{ ExpectedPorts = @(53); Results = @{ '53' = 'no_response' } }).RemoteUdpScan -ceq 'performed')
Test-Case 'formal: the UDP scan is reported NOT MEASURED when it was not performed' ((Get-F -Udp $null).RemoteUdpScan -ceq 'NOT MEASURED')
Test-F 'formal: an unknown UDP result class is refused' (Get-F -Udp @{ ExpectedPorts = @(53); Results = @{ '53' = 'closed' } }) 'udp_result_unknown:53'
Write-Host ("PASS={0} FAIL={1}" -f $script:PassCount, $script:FailCount)
Remove-TempDirs
exit $(if ($script:FailCount -eq 0) { 0 } else { 1 })
