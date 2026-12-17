#!/usr/bin/env bash
set -euo pipefail
umask 077

cd -- "$(dirname -- "$0")"
set -o noclobber
date -u +%FT%TZ
hostname
node --version
sha256sum -c SHA256SUMS
node --test candidate.test.mjs

port=19596
state=$(mktemp -d)
pid=''
stop_server() {
  if [[ -n "$pid" ]]; then
    kill -TERM "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
    pid=''
  fi
}
cleanup() {
  stop_server
  rm -f -- "$state/candidate.sqlite" "$state/candidate.sqlite-wal" "$state/candidate.sqlite-shm" "$state/server.log"
  rmdir -- "$state"
}
trap cleanup EXIT
[[ -z "$(ss -H -ltn "sport = :$port")" ]]
META_SEND=false TRACKER_CANDIDATE_STATE="$state" TRACKER_CANDIDATE_CONFIG="$PWD/config.disabled.json" \
  TRACKER_CANDIDATE_PORT="$port" node server.mjs >"$state/server.log" 2>&1 &
pid=$!
for ((check=0; check<50; check++)); do
  kill -0 "$pid"
  [[ -n "$(ss -H -ltn "sport = :$port")" ]] && break
  sleep 0.1
done
binding=$(ss -H -ltn "sport = :$port" | awk '{print $4}')
[[ "$binding" == "127.0.0.1:$port" ]]
printf 'bind=%s\n' "$binding"
health=$(curl --max-time 3 -fsS "http://127.0.0.1:$port/healthz")
[[ "$health" == '{"ok":true,"stage":"isolated-candidate","metaSend":false,"routes":0}' ]]
printf 'GET /healthz %s\n' "$health"
status=$(curl --max-time 3 -sS -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/webhooks/cakto/alpha")
[[ "$status" == 404 ]]
printf 'GET /webhooks/cakto/alpha %s\n' "$status"
stop_server
[[ -z "$(ss -H -ltn "sport = :$port")" ]]
printf 'porta_de_teste_encerrada=%s\n' "$port"
