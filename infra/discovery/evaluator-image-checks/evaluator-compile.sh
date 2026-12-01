set -u
# M5-4C compile script (candidate, NOT run). Runs inside the existing toolchain image (--network none, read-only root).
# Compiles ONLY evaluation/spec-restoration-evaluator/src with a throw-away tsconfig that does not inherit the evaluator
# tsconfig (so tsBuildInfoFile / composite / test files cannot leak in), and writes the synthetic fixture world.
# Mounts: /src/evaluator (ro), /src/tsconfig.base.json (ro), /ci/* (ro), /out-dist (rw, empty), /out-fixture (rw, empty).
echo "== id"; id; node --version; uname -m
echo "== node_modules read-only"; if touch /work/node_modules/.phx-write-probe 2>/dev/null; then echo WRITABLE; exit 4; else echo read-only-confirmed; fi
echo "== src read-only"; if touch /src/evaluator/.phx-write-probe 2>/dev/null; then echo SRC_WRITABLE; exit 5; else echo src-read-only-confirmed; fi
echo "== output directories empty and writable"
for d in /out-dist /out-fixture; do
  if [ -n "$(ls -A "$d")" ]; then echo "OUT_NOT_EMPTY $d"; exit 20; fi
  : > "$d/.phx-write-probe" || { echo "OUT_NOT_WRITABLE $d"; exit 21; }
  rm "$d/.phx-write-probe" || { echo "OUT_PROBE_NOT_REMOVED $d"; exit 22; }
  echo "out-writable-and-empty $d"
done
echo "== network"; node -e "require('net').connect({host:'1.1.1.1',port:53,timeout:2000}).on('connect',()=>{console.log('NET_REACHABLE');process.exit(1)}).on('error',e=>{console.log('net-blocked',e.code);process.exit(0)}).on('timeout',()=>{console.log('net-blocked timeout');process.exit(0)})" || { echo NETWORK_NOT_BLOCKED; exit 7; }

E=/work/evaluation/spec-restoration-evaluator
mkdir -p "$E/src" "$E/test" /work/out
echo "== non-.ts files under src (must be none)"
if [ -n "$(find /src/evaluator/src -type f ! -name '*.ts')" ]; then echo "NON_TS_IN_SRC"; find /src/evaluator/src -type f ! -name '*.ts'; exit 23; fi
cp -R /src/evaluator/src/. "$E/src/" && cp /src/evaluator/package.json /src/evaluator/tsconfig.json "$E/" \
 && cp /src/evaluator/test/cliWorld.ts /src/evaluator/test/helpers.ts "$E/test/" && cp /src/tsconfig.base.json /work/ || { echo COPY_FAIL; exit 90; }
echo "src .ts files: $(find "$E/src" -type f -name '*.ts' | wc -l)"
echo "symlinks under /work/evaluation: $(find /work/evaluation -type l | wc -l)"
TSC="node --max-old-space-size=2500 /work/node_modules/typescript/bin/tsc"
cd "$E"

# Throw-away build config. It extends ONLY the base config, never the evaluator tsconfig.json, so no tsBuildInfoFile is inherited.
cat > tsconfig.build.json <<'EOF'
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "composite": false,
    "incremental": false,
    "declaration": false,
    "declarationMap": false,
    "sourceMap": false,
    "rootDir": "src",
    "outDir": "/work/out/dist",
    "types": ["node"]
  },
  "include": ["src/**/*.ts"]
}
EOF
echo "=== showConfig (build)"
$TSC -p tsconfig.build.json --showConfig > /tmp/showconfig-build.json || { echo SHOWCONFIG_FAIL; exit 30; }
cat /tmp/showconfig-build.json
for k in '"composite": false' '"incremental": false' '"declaration": false' '"declarationMap": false' '"sourceMap": false'; do
  grep -q "$k" /tmp/showconfig-build.json || { echo "SHOWCONFIG_MISSING $k"; exit 30; }
done
if grep -q 'tsBuildInfoFile' /tmp/showconfig-build.json; then echo "SHOWCONFIG_HAS_tsBuildInfoFile"; exit 30; fi
if grep -q '"test/' /tmp/showconfig-build.json; then echo "SHOWCONFIG_HAS_TEST_FILES"; exit 30; fi
echo "=== TSC BUILD"; $TSC -p tsconfig.build.json; B=$?; echo "TSC_BUILD_EXIT $B"
if [ "$B" -ne 0 ]; then echo STOP_AFTER_TSC; exit 31; fi

echo "=== src to dist relative path correspondence"
( cd "$E/src" && find . -type f -name '*.ts' | sed 's/\.ts$//' | sort ) > /tmp/src.list
( cd /work/out/dist && find . -type f | sed 's/\.js$//' | sort ) > /tmp/dist.list
echo "src=$(wc -l < /tmp/src.list) dist=$(wc -l < /tmp/dist.list)"
diff /tmp/src.list /tmp/dist.list || { echo CORRESPONDENCE_MISMATCH; exit 41; }
if [ -n "$(find /work/out/dist -type f ! -name '*.js')" ]; then echo NON_JS_IN_DIST; exit 41; fi
if [ ! -f /work/out/dist/cli/main.js ]; then echo NO_ENTRYPOINT; exit 41; fi
echo "correspondence-ok"

echo "=== detector positive control"
mkdir -p /tmp/ctl
node /ci/probe.mjs scan-control /tmp/ctl || { echo DETECTOR_CONTROL_FAILED; exit 43; }
echo "=== static scan of dist"
node /ci/probe.mjs scan /work/out/dist || { echo STATIC_SCAN_FAILED; exit 42; }

echo "=== copy to /out-dist"
cp -R /work/out/dist/. /out-dist/ || { echo COPY_OUT_FAIL; exit 44; }
diff -r /work/out/dist /out-dist || { echo COPY_OUT_DIFF; exit 44; }
( cd /out-dist && find . -type f | sort | while read -r f; do echo "SHA256 $(sha256sum "$f" | cut -d' ' -f1) $f"; done )

echo "=== fixture world"
cat > tsconfig.fixture.json <<'EOF'
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "composite": false,
    "incremental": false,
    "declaration": false,
    "declarationMap": false,
    "sourceMap": false,
    "rootDir": ".",
    "outDir": "/work/fixgen",
    "types": ["node"]
  },
  "include": ["src/**/*.ts", "test/cliWorld.ts", "test/helpers.ts"]
}
EOF
$TSC -p tsconfig.fixture.json --showConfig > /tmp/showconfig-fixture.json || { echo SHOWCONFIG_FIXTURE_FAIL; exit 50; }
if grep -q 'tsBuildInfoFile' /tmp/showconfig-fixture.json; then echo "FIXTURE_CONFIG_HAS_tsBuildInfoFile"; exit 50; fi
$TSC -p tsconfig.fixture.json || { echo FIXTURE_TSC_FAIL; exit 50; }
printf '{"type":"module"}\n' > /work/fixgen/package.json
node /ci/gen-synthetic-world.mjs /work/fixgen /out-fixture || { echo FIXTURE_GEN_FAIL; exit 51; }
echo COMPILE_DONE
