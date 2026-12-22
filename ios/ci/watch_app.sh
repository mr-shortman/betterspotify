#!/usr/bin/env bash
# Runs next to the UI tests on macOS and answers one question when a test hangs: is it the app or a slow Mac?
# Writes the CPU use of the app and the load of the Mac every 10 s; when the app is busy for 40 s, also what it does.
log=${1:?log file}
busy=0 samples=0
while sleep 10; do
  read -r pid cpu < <(ps -Ao pid=,pcpu=,command= | awk '/betterspotify\.app\/betterspotify/ && !/awk/ {print $1, $2; exit}')
  echo "$(date +%T) app ${cpu:-off} load $(sysctl -n vm.loadavg)" >> "$log"
  if [ -n "$pid" ] && [ "${cpu%.*}" -ge 80 ]; then busy=$((busy + 1)); else busy=0; fi
  if [ $busy -ge 4 ] && [ $samples -lt 2 ]; then
    sample "$pid" 3 -file "$log.$samples" > /dev/null 2>&1
    samples=$((samples + 1)) busy=0
  fi
done
