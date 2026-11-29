'use strict';
// Network probe of the Discovery_Override isolation test (task 4.15, brought forward before 2.19). It runs inside a short-lived
// container started with the runtime's network flags (or, for the positive control, on a legacy network). It only opens TCP
// connections, sends fixed HTTP requests to the given targets, and runs DNS lookups; it writes nothing but one result line to stdout.
// Classification: connect -> "connected"; ECONNREFUSED -> "closed"; timeout -> "blocked"; EHOSTUNREACH/ENETUNREACH/EACCES/EPERM ->
// "unreachable"; ENOTFOUND/EAI_AGAIN (name targets only) -> "dns_unresolved"; anything else -> "error:<code>".
// UDP (task 4.12 (a), M4-2C1): plan keys `udp` (single targets) and `udpScan` (one host, many ports). A UDP socket is CONNECTED to the target and
// one datagram is sent. Result classes (never `closed`/`blocked`, which are TCP words):
//   response          a datagram came back: something listens on that port.
//   icmp_unreachable  the kernel reported ECONNREFUSED on the connected socket. On Linux that errno comes only from ICMP destination unreachable,
//                     code 3 (port unreachable), whose embedded header matched this socket's 4-tuple. The ICMP type and code are NOT captured
//                     by this probe (no IP_RECVERR); they are inferred from that errno mapping, and the ICMP sender address is not read.
//   no_response       nothing came back within the time limit. This is NOT closure: a listener that stays silent, a filtered path, a lost
//                     datagram and a rate-limited ICMP reply (net.ipv4.icmp_ratelimit) all look the same.
//   error:<code>      the measurement failed or another ICMP unreachable kind (EHOSTUNREACH, ENETUNREACH, EMSGSIZE, ...). Never closure evidence.
// `udpScan.paceMs` spaces the starts of the datagrams (ICMP replies are rate limited by the target kernel); `udpScan.timeoutMs` is the wait per port.
const net = require('net');
const dgram = require('dgram');
const fs = require('fs');
const dns = require('dns').promises;

const plan = JSON.parse(process.env.PHOENIX_PROBE_PLAN || '{}');

function classify(err) {
  const c = (err && err.code) || 'unknown';
  if (c === 'ECONNREFUSED') return 'closed';
  if (c === 'ETIMEDOUT') return 'blocked';
  if (c === 'EHOSTUNREACH' || c === 'ENETUNREACH' || c === 'EACCES' || c === 'EPERM') return 'unreachable';
  if (c === 'ENOTFOUND' || c === 'EAI_AGAIN' || c === 'EAI_NODATA') return 'dns_unresolved';
  return 'error:' + c;
}

function tcp(host, port, timeoutMs) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port, family: 4 });
    let done = false;
    const end = (r) => { if (!done) { done = true; s.destroy(); resolve(r); } };
    s.setTimeout(timeoutMs, () => end('blocked'));
    s.once('connect', () => end('connected'));
    s.once('error', (e) => end(classify(e)));
  });
}

function classifyUdp(err) {
  const c = (err && err.code) || 'unknown';
  return c === 'ECONNREFUSED' ? 'icmp_unreachable' : 'error:' + c;
}
function udp(host, port, timeoutMs) {
  return new Promise((resolve) => {
    let s;
    try { s = dgram.createSocket('udp4'); } catch (e) { resolve(classifyUdp(e)); return; }
    let done = false;
    const end = (r) => { if (!done) { done = true; clearTimeout(timer); try { s.close(); } catch (e) { /* already closed */ } resolve(r); } };
    const timer = setTimeout(() => end('no_response'), timeoutMs);
    s.once('error', (e) => end(classifyUdp(e)));
    s.once('message', () => end('response'));
    s.once('connect', () => { s.send(Buffer.from('PHX-UDP-PROBE'), (e) => { if (e) end(classifyUdp(e)); }); });
    try { s.connect(port, host); } catch (e) { end(classifyUdp(e)); }
  });
}
function readSysctl(name) { try { return fs.readFileSync('/proc/sys/net/ipv4/' + name, 'utf8').trim(); } catch (e) { return 'error:' + ((e && e.code) || 'unknown'); } }
function http(host, port, request, timeoutMs) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port, family: 4 });
    let buf = '';
    let done = false;
    const end = (r) => { if (!done) { done = true; s.destroy(); resolve(r); } };
    s.setTimeout(timeoutMs, () => end({ result: buf ? 'partial' : 'blocked', status: 0, appJson: false, nginxDefault: false, bytes: buf.length }));
    s.once('connect', () => s.write(request));
    s.on('data', (d) => { buf += d.toString('utf8'); if (buf.length > 4096) s.end(); });
    s.once('error', (e) => end({ result: classify(e), status: 0, appJson: false, nginxDefault: false, bytes: buf.length }));
    s.once('end', () => {
      const m = /^HTTP\/\d\.\d (\d{3})/.exec(buf);
      end({ result: 'response', status: m ? Number(m[1]) : 0, appJson: /"success"\s*:\s*(true|false)/.test(buf), dbOk: /"db"\s*:\s*"ok"/.test(buf), nginxDefault: /Welcome to nginx/.test(buf), bytes: buf.length });
    });
  });
}

async function lookup(name, timeoutMs) {
  const t = new Promise((r) => setTimeout(() => r({ result: 'blocked', addresses: [] }), timeoutMs));
  const q = dns.lookup(name, { all: true, family: 4 }).then(
    (a) => ({ result: 'resolved', addresses: a.map((x) => x.address) }),
    (e) => ({ result: classify(e), addresses: [] }),
  );
  return Promise.race([t, q]);
}

async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]); } }));
  return out;
}

async function main() {
  if (plan.startDelayMs) await new Promise((r) => setTimeout(r, plan.startDelayMs));
  const result = { tcp: {}, dns: {}, http: {}, scan: null, udp: {}, udpScan: null };
  for (const t of plan.tcp || []) result.tcp[t.id] = await tcp(t.host, t.port, t.timeoutMs || 3000);
  for (const d of plan.dns || []) result.dns[d.id] = await lookup(d.name, d.timeoutMs || 3000);
  for (const h of plan.http || []) result.http[h.id] = await http(h.host, h.port, h.request, h.timeoutMs || 5000);
  if (plan.scan) {
    const r = await pool(plan.scan.ports, plan.scan.concurrency || 32, (p) => tcp(plan.scan.host, p, plan.scan.timeoutMs || 1500));
    const open = []; const counts = {}; const results = {};
    plan.scan.ports.forEach((p, k) => { counts[r[k]] = (counts[r[k]] || 0) + 1; results[String(p)] = r[k]; if (r[k] === 'connected') open.push(p); });
    result.scan = { host: plan.scan.host, scanned: plan.scan.ports.length, open, counts, results };
  }
  for (const t of plan.udp || []) result.udp[t.id] = await udp(t.host, t.port, t.timeoutMs || 2000);
  if (plan.udpScan) {
    const u = plan.udpScan; const pace = u.paceMs || 0; let nextAt = Date.now();
    const r = await pool(u.ports, u.concurrency || 1, async (p) => {
      if (pace > 0) { const at = Math.max(nextAt, Date.now()); nextAt = at + pace; await new Promise((x) => setTimeout(x, at - Date.now())); }
      return udp(u.host, p, u.timeoutMs || 2000);
    });
    const counts = {}; const results = {};
    u.ports.forEach((p, k) => { counts[r[k]] = (counts[r[k]] || 0) + 1; results[String(p)] = r[k]; });
    // The ICMP limits of the namespace the probe runs in (the sender side of the replies is the target; these are context only).
    result.udpScan = { host: u.host, scanned: u.ports.length, counts, results, paceMs: pace, timeoutMs: u.timeoutMs || 2000, context: { icmpRatelimit: readSysctl('icmp_ratelimit'), icmpRatemask: readSysctl('icmp_ratemask') } };
  }
  process.stdout.write('PROBE-RESULT ' + JSON.stringify(result) + '\n');
}

main().then(() => { process.exitCode = 0; }, (e) => { process.stdout.write('PROBE-ERROR ' + String(e && e.message) + '\n'); process.exitCode = 1; });