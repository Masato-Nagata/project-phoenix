# P1: container with NO input mounts (runtime-profile view) and a read-only /probe. Static content, hardening, network, absence probes.
# Entry: sh /probe/probe-static.sh. Writes nothing. Exit 0 only when every probe passed.
set -u
. /probe/probe-lib.sh

phx_run node /probe/probe.mjs identity
phx_run node /probe/probe.mjs limits 536870912 128 "100000 100000"
phx_run node /probe/probe.mjs net
phx_run node /probe/probe.mjs writes rootfs

# Evaluator-owned content under /app: exact file set, hashes, owner root, no group/other write.
phx_run node /probe/probe.mjs appcheck /probe/expected-app.sha256 /app
# Evaluator-owned content: no third-party import, no node_modules, no test file, no source or map file, no link.
phx_run node /probe/probe.mjs scan /app --allow-root-package-json

# Phoenix-specific names anywhere on the root file system (name search only). Any hit fails.
echo "== phoenix-names (whole root file system)"
phx_hits=$(phx_find_names /)
if [ -n "$phx_hits" ]; then echo "PHOENIX_NAME_HITS:"; echo "$phx_hits"; phx_fail=1; else echo "no-hits"; fi

# Reads of the fixed probe set with nothing mounted: every probe must be ENOENT (absence, not a permission denial),
# and the OS privilege control (/etc/shadow, /root) must be EACCES.
phx_run node /probe/probe.mjs reads absent

# Informational only. These files come from the base image. They are NOT Evaluator dependencies, are not scanned by the
# Evaluator checks above and never weaken them.
echo "== BASE_INFO (base-derived, informational)"
ls -ld /usr/local/lib/node_modules /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn 2>&1
echo "== MOUNTS (informational)"
cat /proc/self/mountinfo

echo "P1_RESULT fail=$phx_fail"
exit "$phx_fail"
