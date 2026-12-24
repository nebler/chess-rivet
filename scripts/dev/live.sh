#!/bin/bash
# Keeps the owner's own app running: notes in the log how it stopped and starts it again.
#   scripts/dev/live.sh start | stop | status
set -u
cd "$(dirname "$0")/../.." || exit 1
log=.data/live-server.log
pidfile=.data/live-keeper.pid

running() { [ -f "$pidfile" ] && ps -o command= -p "$(cat "$pidfile")" 2>/dev/null | grep -q "live.sh keep"; }

case "${1:-status}" in
  start)
    running && { echo "already running"; exit 0; }
    # Two forks and a new session, so closing the terminal or chat that started it doesn't end it.
    perl -MPOSIX -e 'exit if fork; POSIX::setsid(); exit if fork; open STDIN,"<","/dev/null"; open STDOUT,">>",$ARGV[1]; open STDERR,">&",\*STDOUT; exec "/bin/bash",$ARGV[0],"keep"' "$PWD/scripts/dev/live.sh" "$log"
    ;;
  keep)
    echo $$ > "$pidfile"
    child=
    trap 'trap - TERM; [ -n "$child" ] && kill -TERM "$child" && wait "$child"; rm -f "$pidfile"; exit 0' TERM INT
    quick=0
    while [ "$quick" -lt 5 ]; do
      began=$(date +%s)
      ./node_modules/.bin/tsx src/server/main.ts & child=$!
      wait "$child"; code=$?
      # Above 128 means a signal: 137 is a forced kill, 143 a polite one, 130 an interrupt.
      echo "{\"event\":\"chess-rivet.exited\",\"code\":$code,\"at\":\"$(date -u +%FT%TZ)\"}"
      if [ $(( $(date +%s) - began )) -lt 60 ]; then quick=$((quick + 1)); else quick=0; fi
      sleep $((quick * 5 + 2))
    done
    echo '{"event":"chess-rivet.gave-up","why":"stopped five times within a minute of starting"}'
    rm -f "$pidfile"
    ;;
  stop)
    running || { echo "not running"; exit 0; }
    kill -TERM "$(cat "$pidfile")"
    # Come back once it is down, so a start right after this one works.
    for _ in $(seq 60); do running || { echo stopped; exit 0; }; sleep 0.5; done
    echo "still stopping"; exit 1 ;;
  status)
    running && echo "keeper: running" || echo "keeper: not running"
    curl -s -o /dev/null -m 5 -w 'app: HTTP %{http_code}\n' http://localhost:3001/ ;;
  *) echo "usage: live.sh start | stop | status"; exit 2 ;;
esac
