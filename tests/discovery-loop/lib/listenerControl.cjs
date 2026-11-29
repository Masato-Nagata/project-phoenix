'use strict';
// Control listeners of the listener measurement (task 4.12 (a), M4-2C1). Plan-only artefact until the approved measurement session.
// It runs in a short-lived control container on the lab network and holds KNOWN listeners, so the TCP and UDP checks can be shown to
// see a listener (positive controls). It reads PHOENIX_CONTROL_PLAN = {"tcpPort":n,"udpEchoPort":n,"udpSilentPort":n,"durationMs":n} and:
//   tcpPort        TCP listener that accepts and closes the connection         -> TCP control: `connected`
//   udpEchoPort    UDP listener that answers every datagram                    -> UDP control: `response`
//   udpSilentPort  UDP socket that is bound and never answers                  -> UDP class `no_response` (it is bound, so no ICMP)
// Every other UDP port of this container is closed, so a probe sees `icmp_unreachable` there (the ICMP control). It writes nothing to disk
// and exits after durationMs (at most 10 minutes). The ports must be distinct, in 1..65535.
const net = require('net');
const dgram = require('dgram');
const plan = JSON.parse(process.env.PHOENIX_CONTROL_PLAN || '{}');
const ports = [plan.tcpPort, plan.udpEchoPort, plan.udpSilentPort];
const okPort = (p) => Number.isInteger(p) && p >= 1 && p <= 65535;
const udpPorts = [plan.udpEchoPort, plan.udpSilentPort];
if (!ports.every(okPort) || udpPorts[0] === udpPorts[1] || !Number.isInteger(plan.durationMs) || plan.durationMs < 1000 || plan.durationMs > 600000) {
  process.stdout.write('PHX_CONTROL_ERROR bad_plan\n');
  process.exit(2);
}
const tcp = net.createServer((c) => { c.on('error', () => {}); c.end(); });
const echo = dgram.createSocket('udp4');
const silent = dgram.createSocket('udp4');
echo.on('message', (msg, rinfo) => { echo.send(msg, rinfo.port, rinfo.address); });
echo.on('error', () => {});
silent.on('message', () => {});
silent.on('error', () => {});
let ready = 0;
const up = () => {
  if (++ready === 3) { process.stdout.write('PHX_CONTROL_READY ' + JSON.stringify({ tcpPort: plan.tcpPort, udpEchoPort: plan.udpEchoPort, udpSilentPort: plan.udpSilentPort }) + '\n'); }
};
tcp.once('error', () => { process.stdout.write('PHX_CONTROL_ERROR tcp_listen\n'); process.exit(3); });
echo.once('error', () => { process.stdout.write('PHX_CONTROL_ERROR udp_echo_bind\n'); process.exit(3); });
silent.once('error', () => { process.stdout.write('PHX_CONTROL_ERROR udp_silent_bind\n'); process.exit(3); });
tcp.listen(plan.tcpPort, '0.0.0.0', up);
echo.bind(plan.udpEchoPort, '0.0.0.0', up);
silent.bind(plan.udpSilentPort, '0.0.0.0', up);
setTimeout(() => process.exit(0), plan.durationMs);
