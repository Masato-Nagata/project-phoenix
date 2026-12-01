# Shared helpers for probe-static.sh (P1) and probe-mounts.sh (P2). Sourced, not executed. POSIX sh.
# phx_run runs one probe command, prints its exit code and remembers a failure in phx_fail.
phx_fail=0
phx_run() {
  echo "== $*"
  "$@"
  phx_rc=$?
  echo "RC $phx_rc :: $*"
  if [ "$phx_rc" -ne 0 ]; then phx_fail=1; fi
}
# Phoenix-specific names. In the image no hit is allowed anywhere on the root file system (base-derived files included, because
# the base has no such names). The search is by name only and never opens a file.
phx_find_names() {
  find "$1" -xdev \( -iname 'ground-truth*' -o -iname 'migration-decisions*' -o -iname 'approvals*' -o -name '.kiro' -o -name 'evaluation' -o -name 'ai-client' -o -name 'discovery-loop' -o -name 'verifier' -o -name 'analyzer' -o -name '.env' -o -name '.env.*' \) -print 2>/dev/null
}
