# P2: container with the evaluator mount list (read-only inputs, one read-write /out, read-only /probe).
# Entry: sh /probe/probe-mounts.sh. The only writes are inside /out. Exit 0 only when every probe passed.
set -u
. /probe/probe-lib.sh

phx_run node /probe/probe.mjs identity
phx_run node /probe/probe.mjs writes mounts
# Positive control for the read probes: the same fixed probe set, now with the inputs mounted, must be readable.
phx_run node /probe/probe.mjs reads readable
# Positive control for the static detector: decoys written into /out must be reported, the clean tree must not.
phx_run node /probe/probe.mjs scan-control /out/ctl

# Positive control for the name search: decoy names under /out/ctl-names must be found by the same function used in P1.
mkdir -p /out/ctl-names/sub
: > /out/ctl-names/sub/ground-truth.json
: > /out/ctl-names/approvals.jsonl
echo "== names-control"
phx_ctl=$(phx_find_names /out/ctl-names)
echo "$phx_ctl"
case "$phx_ctl" in
  *ground-truth.json*approvals.jsonl*|*approvals.jsonl*ground-truth.json*) echo "names-control-detected" ;;
  *) echo "NAMES_CONTROL_FAILED"; phx_fail=1 ;;
esac

echo "== MOUNTS (informational)"
cat /proc/self/mountinfo

echo "P2_RESULT fail=$phx_fail"
exit "$phx_fail"
