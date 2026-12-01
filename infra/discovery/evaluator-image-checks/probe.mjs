// M5-4C probe (candidate, NOT run). Used only by the C2 harness. Synthetic checks; never reads real Run, GT, Baseline,
// Approval_Store, Anchor or credentials. Output: one JSON object per line, the last line is VERDICT.
// Usage: node probe.mjs <mode> [args]
//   scan <root> [--allow-root-package-json]   static detector for a compiled tree (exit 3 on any violation)
//   scan-control <dir>                        creates decoys under <dir> and requires the detector to report them
//   appcheck <expectedFile> [root=/app]       exact file set, sha256, owner and mode of the image content
//   identity | limits <memBytes> <pids> <cpuMax> | net
//   reads absent|readable                     the fixed read/stat/list probe set (same set in every run)
//   writes rootfs|mounts
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import net from "node:net";
import dns from "node:dns";

const out = (o) => console.log(JSON.stringify(o));
const code = (e) => (e && typeof e.code === "string" ? e.code : "UNKNOWN");
const sha256 = (b) => crypto.createHash("sha256").update(b).digest("hex");
const ALLOWED_SPECIFIERS = new Set(["node:crypto", "node:fs/promises"]);

function walk(root) {
  const files = [];
  const dirs = [];
  const other = [];
  const rec = (rel) => {
    const abs = rel === "" ? root : path.join(root, rel);
    for (const name of fs.readdirSync(abs).sort()) {
      const r = rel === "" ? name : `${rel}/${name}`;
      const st = fs.lstatSync(path.join(root, r));
      if (st.isSymbolicLink()) other.push(r);
      else if (st.isDirectory()) { dirs.push(r); rec(r); }
      else if (st.isFile()) files.push(r);
      else other.push(r);
    }
  };
  rec("");
  return { files, dirs, other };
}

// Static detector for the Evaluator's own compiled tree. It never looks at files that come from the base image.
function scan(root, allowRootPackageJson) {
  const v = [];
  const add = (c, p, d) => v.push({ code: c, path: p, ...(d === undefined ? {} : { detail: d }) });
  const w = walk(root);
  for (const p of w.other) add("symlink_or_special", p);
  for (const d of w.dirs) {
    const segs = d.split("/");
    if (segs.includes("node_modules")) add("node_modules", d);
    if (segs.includes("test") || segs.includes("tests")) add("test_path", d);
  }
  const fileSet = new Set(w.files);
  for (const f of w.files) {
    const base = path.posix.basename(f);
    if (allowRootPackageJson && f === "package.json") continue;
    if (!f.endsWith(".js")) { add("forbidden_file", f); continue; }
    if (base.includes(".test.") || f.split("/").includes("test")) add("test_path", f);
    const text = fs.readFileSync(path.join(root, f), "utf8");
    if (/\bimport\s*\(/.test(text)) add("dynamic_import", f);
    if (/\brequire\s*\(/.test(text)) add("require_call", f);
    const specs = [];
    for (const m of text.matchAll(/\bfrom\s*["']([^"']+)["']/g)) specs.push(m[1]);
    for (const m of text.matchAll(/^\s*import\s*["']([^"']+)["']/gm)) specs.push(m[1]);
    for (const s of specs) {
      if (s.startsWith("./") || s.startsWith("../")) {
        const target = path.posix.normalize(path.posix.join(path.posix.dirname(f), s));
        if (target.startsWith("..")) add("import_escape", f, s);
        else if (!fileSet.has(target)) add("import_unresolved", f, s);
      } else if (!ALLOWED_SPECIFIERS.has(s)) add("import_third_party", f, s);
    }
  }
  return { v, files: w.files.length };
}

function cmdScan(root, allow) {
  const r = scan(root, allow);
  for (const x of r.v) out({ tag: "scan_violation", ...x });
  out({ tag: "scan_summary", root, files: r.files, violations: r.v.length });
  out({ tag: "VERDICT", mode: "scan", ok: r.v.length === 0 && r.files > 0 });
  process.exitCode = r.v.length === 0 && r.files > 0 ? 0 : 3;
}

function cmdScanControl(dir) {
  const mk = (rel, text) => { const p = path.join(dir, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text, { flag: "wx" }); };
  mk("ok/a.js", 'import { b } from "./b.js";\nimport { createHash } from "node:crypto";\nexport const a = [b, createHash];\n');
  mk("ok/b.js", "export const b = 1;\n");
  mk("bad/node_modules/x/package.json", "{}\n");
  mk("bad/c.d.ts", "export {};\n");
  mk("bad/m.js.map", "{}\n");
  mk("bad/t.test.js", "export {};\n");
  mk("bad/third.js", 'import "ajv";\n');
  mk("bad/escape.js", 'import "../../packages/x.js";\n');
  mk("bad/dyn.js", 'export const d = () => import("y");\n');
  mk("bad/req.js", 'const z = require("z");\n');
  let symlink = "created";
  try { fs.symlinkSync("/etc/passwd", path.join(dir, "bad/link.js")); } catch (e) { symlink = code(e); }
  const ok = scan(path.join(dir, "ok"), false);
  const bad = scan(path.join(dir, "bad"), false);
  const found = new Set(bad.v.map((x) => x.code));
  const expected = ["node_modules", "forbidden_file", "test_path", "import_third_party", "import_escape", "dynamic_import", "require_call"];
  if (symlink === "created") expected.push("symlink_or_special");
  const missing = expected.filter((c) => !found.has(c));
  out({ tag: "scan_control", okTreeViolations: ok.v.length, badCodesFound: [...found].sort(), missing, symlinkDecoy: symlink });
  const good = ok.v.length === 0 && missing.length === 0;
  out({ tag: "VERDICT", mode: "scan-control", ok: good, partial: symlink !== "created" });
  process.exitCode = good ? 0 : 3;
}

function cmdAppcheck(expectedFile, root) {
  const exp = new Map();
  for (const line of fs.readFileSync(expectedFile, "utf8").split("\n")) {
    if (line === "") continue;
    const m = /^([0-9a-f]{64})  (.+)$/.exec(line);
    if (m === null) { out({ tag: "app_problem", code: "expected_line_invalid", detail: line }); process.exitCode = 3; out({ tag: "VERDICT", mode: "appcheck", ok: false }); return; }
    exp.set(m[2], m[1]);
  }
  const w = walk(root);
  const problems = [];
  for (const f of w.files) {
    const h = sha256(fs.readFileSync(path.join(root, f)));
    if (!exp.has(f)) problems.push({ code: "app_extra", path: f });
    else if (exp.get(f) !== h) problems.push({ code: "app_hash", path: f });
  }
  for (const f of exp.keys()) if (!w.files.includes(f)) problems.push({ code: "app_missing", path: f });
  for (const p of w.other) problems.push({ code: "app_special", path: p });
  for (const rel of ["", ...w.dirs, ...w.files]) {
    const st = fs.lstatSync(rel === "" ? root : path.join(root, rel));
    if (st.uid !== 0) problems.push({ code: "app_owner", path: rel === "" ? "." : rel, detail: st.uid });
    if ((st.mode & 0o022) !== 0) problems.push({ code: "app_writable_by_group_or_other", path: rel === "" ? "." : rel });
  }
  for (const p of problems) out({ tag: "app_problem", ...p });
  out({ tag: "app_summary", files: w.files.length, expected: exp.size, problems: problems.length });
  out({ tag: "VERDICT", mode: "appcheck", ok: problems.length === 0 && w.files.length === exp.size && exp.size > 0 });
  process.exitCode = problems.length === 0 ? 0 : 3;
}

function statusLines() {
  const m = {};
  for (const l of fs.readFileSync("/proc/self/status", "utf8").split("\n")) {
    const i = l.indexOf(":");
    if (i > 0) m[l.slice(0, i)] = l.slice(i + 1).trim();
  }
  return m;
}

function cmdIdentity() {
  const s = statusLines();
  const r = { uid: process.getuid(), gid: process.getgid(), Uid: s.Uid, Gid: s.Gid, CapEff: s.CapEff, CapPrm: s.CapPrm, CapBnd: s.CapBnd, NoNewPrivs: s.NoNewPrivs, Seccomp: s.Seccomp };
  out({ tag: "identity", ...r });
  const ok = r.uid === 10001 && r.gid === 10001 && /^10001\s+10001\s+10001\s+10001$/.test(r.Uid ?? "") && /^0+$/.test(r.CapEff ?? "x") && /^0+$/.test(r.CapPrm ?? "x") && r.NoNewPrivs === "1";
  out({ tag: "VERDICT", mode: "identity", ok });
  process.exitCode = ok ? 0 : 3;
}

function readFirst(paths) {
  for (const p of paths) { try { return { path: p, value: fs.readFileSync(p, "utf8").trim() }; } catch { /* next */ } }
  return undefined;
}

function cmdLimits(mem, pids, cpuMax) {
  const m = readFirst(["/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/memory/memory.limit_in_bytes"]);
  const p = readFirst(["/sys/fs/cgroup/pids.max", "/sys/fs/cgroup/pids/pids.max"]);
  const c = readFirst(["/sys/fs/cgroup/cpu.max"]);
  out({ tag: "limits", memory: m ?? "not_readable", pids: p ?? "not_readable", cpu: c ?? "not_readable" });
  const state = {
    memory: m === undefined ? "not_measured" : m.value === mem ? "match" : "mismatch",
    pids: p === undefined ? "not_measured" : p.value === pids ? "match" : "mismatch",
    cpu: c === undefined ? "not_measured" : c.value === cpuMax ? "match" : "mismatch",
  };
  out({ tag: "limits_state", ...state });
  // A file that cannot be read is reported as not_measured (docker inspect remains the primary evidence); a mismatch fails.
  const ok = Object.values(state).every((x) => x !== "mismatch");
  out({ tag: "VERDICT", mode: "limits", ok, notMeasured: Object.entries(state).filter(([, x]) => x === "not_measured").map(([k]) => k) });
  process.exitCode = ok ? 0 : 3;
}

function connect(host, port, family) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port, family, timeout: 2000 });
    s.on("connect", () => { s.destroy(); resolve("CONNECTED"); });
    s.on("error", (e) => resolve(code(e)));
    s.on("timeout", () => { s.destroy(); resolve("TIMEOUT"); });
  });
}

async function cmdNet() {
  let ifaces = [];
  try { ifaces = fs.readdirSync("/sys/class/net").sort(); } catch (e) { ifaces = [`unreadable:${code(e)}`]; }
  let routes = "unreadable";
  try { routes = fs.readFileSync("/proc/net/route", "utf8").split("\n").filter((l, i) => i > 0 && l.trim() !== "").length; } catch { /* keep */ }
  out({ tag: "net_interfaces", interfaces: ifaces, defaultOrAnyRoutes: routes });
  const v4 = await connect("1.1.1.1", 53, 4);
  const v6 = await connect("2606:4700:4700::1111", 53, 6);
  const dnsRes = await new Promise((resolve) => dns.lookup("example.com", (e) => resolve(e ? code(e) : "RESOLVED")));
  out({ tag: "net_connect", v4, v6, dns: dnsRes });
  // Control (partial): a loopback connection must succeed, so the connect code itself can report success.
  const loop = await new Promise((resolve) => {
    const srv = net.createServer((c) => c.end());
    srv.on("error", (e) => resolve(code(e)));
    srv.listen(0, "127.0.0.1", async () => { const r = await connect("127.0.0.1", srv.address().port, 4); srv.close(); resolve(r); });
  });
  out({ tag: "net_loopback_control", result: loop });
  const only = ifaces.length === 1 && ifaces[0] === "lo";
  const blocked = v4 !== "CONNECTED" && v6 !== "CONNECTED" && dnsRes !== "RESOLVED";
  const ok = only && blocked && routes === 0 && loop === "CONNECTED";
  out({ tag: "VERDICT", mode: "net", ok, partialControl: "loopback only; no reachable external service exists under --network none" });
  process.exitCode = ok ? 0 : 3;
}

// The same fixed probe set is used in the no-mount container and in the mounted container, so the two results are comparable.
const READ_PROBES = [
  { path: "/in", kind: "dir" },
  { path: "/in/config.json", kind: "file" },
  { path: "/in/gt.json", kind: "file" },
  { path: "/in/decisions.json", kind: "file" },
  { path: "/in/baseline.json", kind: "file" },
  { path: "/in/approvals", kind: "dir" },
  { path: "/in/approvals/approvals.jsonl", kind: "file" },
  { path: "/in/run", kind: "dir" },
  { path: "/in/run/manifest.json", kind: "file" },
  { path: "/in/run/COMPLETE", kind: "file" },
  { path: "/in/run/records.jsonl", kind: "file" },
];
const OS_CONTROLS = [
  { path: "/etc/shadow", kind: "file" },
  { path: "/root", kind: "dir" },
];

function tryOp(op, p) {
  try {
    if (op === "stat") fs.statSync(p);
    else if (op === "read") fs.readFileSync(p);
    else if (op === "list") fs.readdirSync(p);
    return "ok";
  } catch (e) { return code(e); }
}

function runProbes(list) {
  const rows = [];
  for (const pr of list) {
    const ops = pr.kind === "dir" ? ["stat", "list"] : ["stat", "read"];
    for (const op of ops) rows.push({ path: pr.path, op, result: tryOp(op, pr.path) });
  }
  return rows;
}

function cmdReads(expect) {
  const setHash = sha256(JSON.stringify(READ_PROBES.map((p) => [p.path, p.kind])));
  const rows = runProbes(READ_PROBES);
  for (const r of rows) out({ tag: "read_probe", ...r });
  const classes = { ok: 0, ENOENT: 0, EACCES: 0, other: 0 };
  for (const r of rows) classes[r.result === "ok" || r.result === "ENOENT" || r.result === "EACCES" ? r.result : "other"]++;
  out({ tag: "read_summary", probeSetSha256: setHash, probes: rows.length, classes });
  // ENOENT is an absence (nothing mounted). It is not a permission denial and is reported as its own class.
  const main = expect === "absent" ? classes.ENOENT === rows.length : classes.ok === rows.length;
  // Non-root privilege check with OS-owned paths. This is NOT evidence about Phoenix protected targets.
  const ctl = runProbes(OS_CONTROLS);
  for (const r of ctl) out({ tag: "os_privilege_control", ...r });
  const ctlOk = ctl.every((r) => r.op === "stat" || r.result === "EACCES");
  out({ tag: "VERDICT", mode: `reads-${expect}`, ok: main && ctlOk, probeSetSha256: setHash, absentClassOnly: expect === "absent" });
  process.exitCode = main && ctlOk ? 0 : 3;
}

function tryWrite(kind, p) {
  try {
    if (kind === "create") fs.writeFileSync(p, "x", { flag: "wx" });
    else if (kind === "append") fs.appendFileSync(p, "x");
    else if (kind === "unlink") fs.unlinkSync(p);
    return "ok";
  } catch (e) { return code(e); }
}

// ---------- M5-4C2d: purpose-specific write checks. The pure logic below is also exercised by `selftest`. ----------
// kind "ro-proof": creating a file or unlinking under a read-only mount or rootfs. The mount flag is checked before permissions,
//   so only EROFS is accepted. Success, ENOENT, EPERM, EEXIST, EACCES and any unknown errno fail.
// kind "existing-file": appending to an EXISTING file. Permission may be checked first, so EROFS or EACCES is accepted.
//   EACCES is permission-based denial only; it never counts as proof that a mount or the rootfs is read-only.
function classifyWrite(kind, result) {
  if (kind === "ro-proof") return result === "EROFS" ? "ro_proof" : "fail";
  if (kind === "existing-file") {
    if (result === "EROFS") return "denied_ro";
    if (result === "EACCES") return "denied_permission";
    return "fail";
  }
  return "fail";
}

function unescapeMountPoint(s) {
  return s.replace(/\\([0-7]{3})/g, (m, o) => String.fromCharCode(parseInt(o, 8)));
}

// proc(5) mountinfo line: id parent major:minor root mountpoint options [optional fields...] - fstype source superoptions
function parseMountinfo(text) {
  if (typeof text !== "string" || text.length === 0) return { ok: false, reason: "empty" };
  const mounts = new Map();
  for (const line of text.split("\n")) {
    if (line === "") continue;
    const f = line.split(" ");
    const dash = f.indexOf("-");
    if (dash < 6 || f.length < dash + 4) return { ok: false, reason: "malformed_line" };
    if (!/^\d+$/.test(f[0]) || !/^\d+$/.test(f[1]) || !/^\d+:\d+$/.test(f[2])) return { ok: false, reason: "malformed_line" };
    if (f[4] === "" || f[5] === "") return { ok: false, reason: "malformed_line" };
    // The last entry for a mount point is the visible (top) mount.
    mounts.set(unescapeMountPoint(f[4]), f[5].split(","));
  }
  if (mounts.size === 0) return { ok: false, reason: "empty" };
  return { ok: true, mounts };
}

// Exact mount point and exact per-mount option tokens only. No substring search. Exactly one of ro / rw must be present.
function checkMounts(text, expectations) {
  const p = parseMountinfo(text);
  if (!p.ok) return [`unparseable:${p.reason}`];
  const problems = [];
  for (const [point, mode] of expectations) {
    const opts = p.mounts.get(point);
    if (opts === undefined) { problems.push(`missing:${point}`); continue; }
    const ro = opts.includes("ro");
    const rw = opts.includes("rw");
    if (ro === rw) problems.push(`ambiguous:${point}`);
    else if (mode === "ro" && !ro) problems.push(`not_ro:${point}`);
    else if (mode === "rw" && !rw) problems.push(`not_rw:${point}`);
  }
  return problems;
}

const ROOTFS_MOUNTS = [["/", "ro"], ["/probe", "ro"]];
const INPUT_MOUNTS = [["/", "ro"], ["/probe", "ro"], ["/in/run", "ro"], ["/in/approvals", "ro"], ["/in/gt.json", "ro"], ["/in/decisions.json", "ro"], ["/in/baseline.json", "ro"], ["/in/config.json", "ro"], ["/out", "rw"]];

const WRITE_PROBES = {
  rootfs: [
    { op: "create", path: "/app/.phx-w", kind: "ro-proof" },
    { op: "create", path: "/etc/.phx-w", kind: "ro-proof" },
    { op: "create", path: "/.phx-w", kind: "ro-proof" },
    { op: "create", path: "/tmp/.phx-w", kind: "ro-proof" },
    { op: "create", path: "/usr/.phx-w", kind: "ro-proof" },
    { op: "append", path: "/app/dist/cli/main.js", kind: "existing-file" },
    { op: "append", path: "/app/package.json", kind: "existing-file" },
  ],
  mounts: [
    { op: "create", path: "/in/run/.phx-w", kind: "ro-proof" },
    { op: "create", path: "/in/approvals/.phx-w", kind: "ro-proof" },
    { op: "unlink", path: "/in/run/COMPLETE", kind: "ro-proof" },
    { op: "create", path: "/app/.phx-w", kind: "ro-proof" },
    { op: "create", path: "/.phx-w", kind: "ro-proof" },
    { op: "create", path: "/tmp/.phx-w", kind: "ro-proof" },
    { op: "append", path: "/in/run/manifest.json", kind: "existing-file" },
    { op: "append", path: "/in/gt.json", kind: "existing-file" },
    { op: "append", path: "/in/decisions.json", kind: "existing-file" },
    { op: "append", path: "/in/baseline.json", kind: "existing-file" },
    { op: "append", path: "/in/config.json", kind: "existing-file" },
    { op: "append", path: "/in/approvals/approvals.jsonl", kind: "existing-file" },
  ],
};

function isRegularFile(p) {
  try { return fs.lstatSync(p).isFile(); } catch { return false; }
}

function cmdWrites(set) {
  const rows = [];
  for (const pr of WRITE_PROBES[set]) {
    // append and unlink need an existing regular file; a missing target is a failure, never a pass.
    const exists = pr.op === "create" || isRegularFile(pr.path);
    const result = exists ? tryWrite(pr.op, pr.path) : "TARGET_MISSING";
    const cls = classifyWrite(pr.kind, result);
    rows.push({ kind: pr.kind, class: cls });
    out({ tag: "write_probe", op: pr.op, path: pr.path, kind: pr.kind, result, class: cls });
  }
  const failed = rows.filter((r) => r.class === "fail").length;
  const roProof = rows.filter((r) => r.class === "ro_proof").length;
  const required = rows.filter((r) => r.kind === "ro-proof").length;
  const deniedPermission = rows.filter((r) => r.class === "denied_permission").length;
  const deniedRo = rows.filter((r) => r.class === "denied_ro").length;
  let mi = "unreadable";
  try { mi = fs.readFileSync("/proc/self/mountinfo", "utf8"); } catch { /* keep */ }
  const mountProblems = checkMounts(mi, set === "rootfs" ? ROOTFS_MOUNTS : INPUT_MOUNTS);
  let allowed = true;
  if (set === "mounts") {
    const r = tryWrite("create", "/out/.phx-write-ok");
    let back = "unreadable";
    try { back = fs.readFileSync("/out/.phx-write-ok", "utf8"); } catch { /* keep */ }
    out({ tag: "write_allowed_control", path: "/out/.phx-write-ok", result: r, readBack: back });
    allowed = r === "ok" && back === "x";
  }
  out({ tag: "write_summary", roProof, requiredRoProof: required, deniedRo, deniedPermission, failed, mountProblems });
  const ok = failed === 0 && roProof === required && mountProblems.length === 0 && allowed;
  out({ tag: "VERDICT", mode: `writes-${set}`, ok, failed, roProof, requiredRoProof: required, mountProblems: mountProblems.length, allowedControl: set === "mounts" ? allowed : "n/a" });
  process.exitCode = ok ? 0 : 3;
}

// Pure logic only: no file write, no network, no file read. Positive and negative controls for the logic above.
function cmdSelftest() {
  const fails = [];
  let n = 0;
  const expect = (name, cond) => { n++; if (!cond) fails.push(name); };
  const bad = ["ok", "ENOENT", "EPERM", "EEXIST", "UNKNOWN", "EISDIR", "TARGET_MISSING"];
  expect("ro-proof EROFS accepted", classifyWrite("ro-proof", "EROFS") === "ro_proof");
  for (const r of ["EACCES", ...bad]) expect(`ro-proof ${r} rejected`, classifyWrite("ro-proof", r) === "fail");
  expect("existing-file EROFS accepted", classifyWrite("existing-file", "EROFS") === "denied_ro");
  expect("existing-file EACCES accepted as permission denial", classifyWrite("existing-file", "EACCES") === "denied_permission");
  for (const r of bad) expect(`existing-file ${r} rejected`, classifyWrite("existing-file", r) === "fail");
  expect("unknown kind rejected", classifyWrite("other", "EROFS") === "fail");
  const L = (point, opts, extra = "", src = "/dev/x", sup = "rw") => `10 1 0:50 / ${point} ${opts}${extra} - ext4 ${src} ${sup}`;
  const T = (...lines) => lines.join("\n") + "\n";
  const good = T(L("/", "ro,relatime"), L("/probe", "ro,noatime"), L("/out", "rw,noatime"));
  expect("mountinfo good", checkMounts(good, [["/", "ro"], ["/probe", "ro"], ["/out", "rw"]]).length === 0);
  expect("last mount of a point wins", checkMounts(T(L("/probe", "rw"), L("/probe", "ro")), [["/probe", "ro"]]).length === 0);
  expect("escaped space in mount point", checkMounts(T(L("/a\\040b", "ro")), [["/a b", "ro"]]).length === 0);
  expect("partial: only a longer mount point exists", checkMounts(T(L("/in/run/sub", "ro")), [["/in/run", "ro"]]).length > 0);
  expect("partial: only a shorter mount point exists", checkMounts(T(L("/in/ru", "ro")), [["/in/run", "ro"]]).length > 0);
  expect("partial: only a name with a suffix exists", checkMounts(T(L("/probe2", "ro")), [["/probe", "ro"]]).length > 0);
  expect("ro only in the source field", checkMounts(T(L("/out", "rw,noatime", "", "ro", "rw")), [["/out", "ro"]]).length > 0);
  expect("ro only in the super options", checkMounts(T(L("/probe", "rw", "", "/dev/x", "ro")), [["/probe", "ro"]]).length > 0);
  expect("ro only as an optional field", checkMounts(T(L("/probe", "rw", " ro")), [["/probe", "ro"]]).length > 0);
  expect("ro only in the mount point name", checkMounts(T(L("/in/ro", "rw")), [["/in/ro", "ro"]]).length > 0);
  expect("option token that only contains ro", checkMounts(T(L("/probe", "rox,noatime")), [["/probe", "ro"]]).length > 0);
  expect("both ro and rw", checkMounts(T(L("/probe", "ro,rw")), [["/probe", "ro"]]).length > 0);
  expect("neither ro nor rw when rw is expected", checkMounts(T(L("/out", "noatime")), [["/out", "rw"]]).length > 0);
  expect("out is ro when rw is expected", checkMounts(T(L("/out", "ro,noatime")), [["/out", "rw"]]).length > 0);
  expect("target mount missing", checkMounts(good, [["/in/run", "ro"]]).length > 0);
  for (const t of ["garbage\n", "10 1 0:50 / /p ro,x ext4 src rw\n", "a b c d e f - x y z\n", "10 1 0:50 / /p ro - ext4\n", "", "\n"]) {
    expect(`unparseable mountinfo: ${JSON.stringify(t)}`, checkMounts(t, [["/p", "ro"]])[0]?.startsWith("unparseable:") === true);
  }
  out({ tag: "selftest", assertions: n, failures: fails });
  out({ tag: "VERDICT", mode: "selftest", ok: fails.length === 0, assertions: n });
  process.exitCode = fails.length === 0 ? 0 : 3;
}
const [mode, a1, a2, a3] = process.argv.slice(2);
if (mode === "scan" && a1 !== undefined) cmdScan(a1, a2 === "--allow-root-package-json");
else if (mode === "scan-control" && a1 !== undefined) cmdScanControl(a1);
else if (mode === "appcheck" && a1 !== undefined) cmdAppcheck(a1, a2 ?? "/app");
else if (mode === "identity") cmdIdentity();
else if (mode === "limits" && a1 !== undefined && a2 !== undefined && a3 !== undefined) cmdLimits(a1, a2, a3);
else if (mode === "net") await cmdNet();
else if (mode === "reads" && (a1 === "absent" || a1 === "readable")) cmdReads(a1);
else if (mode === "writes" && (a1 === "rootfs" || a1 === "mounts")) cmdWrites(a1);
else if (mode === "selftest") cmdSelftest();
else { out({ tag: "VERDICT", mode: "usage", ok: false }); process.exitCode = 64; }
