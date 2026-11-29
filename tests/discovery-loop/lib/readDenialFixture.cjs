'use strict';
// Synthetic read-denial fixture probe (task 4.11 (c), M4-1C1e). Plan-only artefact: it has NOT been run by the author of this change.
// It runs in one container started as root with a tmpfs at /fx. It creates the synthetic fixture described by PHX_FIXTURE_SPEC (written by
// readDenialEvidence.psm1), runs the control probe as root, then re-runs the same probe in a child process with UID/GID 10001:10001.
// It prints exactly two lines `PHX_OBS {json}` and never reads any path outside /fx, except /proc/self/status (the credentials of its own process,
// see procCredentials). It has no access to evaluation/ or any real data.
// The credentials recorded here are those of the SYNTHETIC fixture principals (root control, UID/GID 10001 child). They are not the credentials of the
// real Evaluator or of a real Run; the real principals are measured separately (M5).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const cp = require('child_process');
const ROOT = '/fx';
const SCHEMA = 'phx-read-denial-obs/1';
const spec = JSON.parse(process.env.PHX_FIXTURE_SPEC || '{}');
const fixtureId = process.env.PHX_FIXTURE_ID || '';

function inside(rel) {
  const full = path.resolve(ROOT, rel);
  if (full !== ROOT && !full.startsWith(ROOT + '/')) throw new Error('path outside fixture root: ' + rel);
  return full;
}
function observe(target) {
  const full = inside(target.path);
  try {
    if (target.op === 'stat') { fs.statSync(full); return { id: target.id, op: target.op, code: 'ok' }; }
    if (target.op === 'list') { fs.readdirSync(full); return { id: target.id, op: target.op, code: 'ok' }; }
    if (target.op === 'read') {
      const buf = fs.readFileSync(full);
      return { id: target.id, op: target.op, code: 'ok', sha256: crypto.createHash('sha256').update(buf).digest('hex') };
    }
    return { id: target.id, op: target.op, code: 'EUNSUPPORTED' };
  } catch (e) {
    return { id: target.id, op: target.op, code: (e && e.code) || 'EUNKNOWN' };
  }
}
// Credentials of this process from /proc/self/status: real, effective, saved and filesystem UID/GID, supplementary groups, effective and permitted
// capabilities. Fields are copied as text (decimal ids, 16-digit hex masks); a missing or unparsable field is reported as an error, never defaulted.
function procCredentials() {
  try {
    const t = fs.readFileSync('/proc/self/status', 'utf8');
    const line = (k) => { const m = new RegExp('^' + k + ':[ \t]*(.*)$', 'm').exec(t); return m ? m[1].trim() : null; };
    const ids = (k) => { const v = line(k); const a = v === null ? [] : v.split(/\s+/); return a.length === 4 && a.every((x) => /^[0-9]+$/.test(x)) ? a.map(Number) : null; };
    const groups = line('Groups');
    const cap = (k) => { const v = line(k); return v !== null && /^[0-9a-f]{16}$/.test(v) ? v : null; };
    const o = { status: 'ok', uid: ids('Uid'), gid: ids('Gid'), groups: groups === null ? null : (groups === '' ? [] : groups.split(/\s+/).map(Number)), capEff: cap('CapEff'), capPrm: cap('CapPrm') };
    if (o.uid === null || o.gid === null || o.groups === null || o.capEff === null || o.capPrm === null || o.groups.some((g) => !Number.isInteger(g))) return { status: 'error:unparsable' };
    return o;
  } catch (e) { return { status: 'error:' + ((e && e.code) || 'unknown') }; }
}
function observeAll(principal) {
  return {
    schema: SCHEMA, principal, fixtureId, euid: process.geteuid(), egid: process.getegid(), proc: procCredentials(),
    results: spec.Targets.map(observe),
  };
}
function build() {
  for (const d of spec.Dirs) fs.mkdirSync(inside(d.path), { recursive: true, mode: parseInt(d.mode, 8) });
  for (const f of spec.Files) fs.writeFileSync(inside(f.path), f.content, { mode: parseInt(f.mode, 8) });
  // mkdir/writeFile honour the umask; set the modes explicitly. The sealed directory is made last so the files inside it can be written first.
  for (const f of spec.Files) fs.chmodSync(inside(f.path), parseInt(f.mode, 8));
  for (const d of spec.Dirs) fs.chmodSync(inside(d.path), parseInt(d.mode, 8));
}
if (process.argv[2] === 'child') {
  process.stdout.write('PHX_OBS ' + JSON.stringify(observeAll('restricted')) + '\n');
} else {
  if (process.geteuid() !== 0) { process.stderr.write('must start as root\n'); process.exit(2); }
  build();
  const control = observeAll('control');
  const r = cp.spawnSync(process.execPath, [__filename, 'child'], { uid: 10001, gid: 10001, env: process.env, encoding: 'utf8' });
  if (r.error || r.status !== 0) { process.stderr.write('child failed: ' + (r.error ? r.error.code : r.status) + '\n'); process.exit(3); }
  process.stdout.write('PHX_OBS ' + JSON.stringify(control) + '\n' + r.stdout);
}
