#!/bin/sh
# Tests include/CheckUpdates.php under PHP-FPM, spoken to over FastCGI as nginx
# does, with stand-ins for the stock code it calls (tests/php/fake). Runs in
# the php:8.3-fpm-alpine image, from the repository root:
#
#   docker run --rm -v "$PWD:/repo:ro" php:8.3-fpm-alpine sh /repo/tests/php/check-endpoint.sh
set -u
apk add -q fcgi procps >/dev/null 2>&1 || { echo "apk add failed"; exit 1; }
R=/usr/local/emhttp
P=/repo/src/usr/local/emhttp/plugins/docker.batch.update
mkdir -p $R/plugins/dynamix.docker.manager/include $R/plugins/dynamix.docker.manager/scripts $R/plugins/docker.batch.update/include /tmp/fake
cp /repo/tests/php/fake/DockerClient.php /repo/tests/php/fake/DockerUpdate.php $R/plugins/dynamix.docker.manager/include/
cp /repo/tests/php/fake/dockerupdate $R/plugins/dynamix.docker.manager/scripts/
chmod +x $R/plugins/dynamix.docker.manager/scripts/dockerupdate
cp $P/include/CheckUpdates.php $P/include/LastCheck.php $R/plugins/docker.batch.update/include/
chmod 777 /tmp/fake    # php-fpm runs as www-data here (as root on Unraid)
php-fpm -D -d error_log=/dev/null >/dev/null 2>&1
sleep 1
S=$R/plugins/docker.batch.update/include/CheckUpdates.php

req() {   # METHOD -> the response, headers included
  env -i SCRIPT_FILENAME=$S REQUEST_METHOD=$1 DOCUMENT_ROOT=$R CONTENT_LENGTH=0 \
    cgi-fcgi -bind -connect 127.0.0.1:9000 </dev/null 2>/dev/null
}
body() { req "$1" | sed '1,/^\r*$/d'; }
pass=0; fail=0
expect() {   # name, value, pattern
  if printf '%s' "$2" | grep -q "$3"; then pass=$((pass+1)); echo "ok   $1"
  else fail=$((fail+1)); echo "FAIL $1: $2"; fi
}

echo 3 > /tmp/fake/secs
expect "GET before any check: none" "$(body GET)" '"state":"none"'
t0=$(date +%s); out=$(body POST); t1=$(date +%s)
expect "POST answers that the check runs" "$out" '"state":"running","source":"page","started_at":[0-9]*,"now"'
expect "POST answers at once" "$((t1-t0))" '^[01]$'
expect "GET while it runs" "$(body GET)" '"state":"running","source":"page"'
expect "a second POST joins it" "$(body POST)" '"state":"running"'
sleep 4
out=$(body GET)
expect "GET after it: done" "$out" '"state":"done"'
expect "  online" "$out" '"online":true'
expect "  changed" "$out" '"changed":true'
expect "  checked_at is the status file's time" "$out" "\"checked_at\":$(stat -c %Y /tmp/fake/status.json)"
expect "one check ran, not two" "$(cat /tmp/fake/runs)" '^1$'

touch /tmp/fake/offline
body POST >/dev/null; sleep 4
out=$(body GET)
expect "offline: online false" "$out" '"online":false'
expect "offline: changed false" "$out" '"changed":false'
rm /tmp/fake/offline

echo 1 > /tmp/fake/secs; touch /tmp/fake/fatal
body POST >/dev/null; sleep 2
expect "a fatal error: failed" "$(body GET)" '"state":"failed"'
rm /tmp/fake/fatal

echo 30 > /tmp/fake/secs
body POST >/dev/null; sleep 1
expect "a long check runs" "$(body GET)" '"state":"running"'
pkill -9 -f 'php-fpm: pool'; sleep 1
expect "its process killed: failed, not running" "$(body GET)" '"state":"failed"'
expect "a new check can start after that" "$(body POST)" '"state":"running"'
pkill -9 -f 'php-fpm: pool'; sleep 1

$R/plugins/dynamix.docker.manager/scripts/dockerupdate 4 check &
sleep 1
runs=$(cat /tmp/fake/runs)
expect "the scheduled check is seen" "$(body GET)" '"state":"running","source":"scheduled"'
expect "a POST joins the scheduled check" "$(body POST)" '"source":"scheduled"'
expect "  without starting another" "$(cat /tmp/fake/runs)" "^$runs\$"
wait
expect "after it, the last record again" "$(body GET)" '"state":"failed"'

# Status requests hold a shared lock for a moment: never taken for a check.
echo 2 > /tmp/fake/secs
( for i in $(seq 1 200); do req GET >/dev/null; done ) &
( for i in $(seq 1 200); do req GET >/dev/null; done ) &
sleep 0.3
expect "a POST starts a check amid status requests" "$(body POST)" '"state":"running","source":"page"'
wait; sleep 3
expect "  which finishes" "$(body GET)" '"state":"done"'

expect "PUT refused" "$(req PUT | head -1)" '405'

# Without PHP-FPM (here the CLI) the answer waits for the check.
echo 1 > /tmp/fake/secs
out=$(REQUEST_METHOD=POST DOCUMENT_ROOT=$R php $S)
expect "without PHP-FPM: answers done" "$out" '"state":"done"'
expect "  with the stock output swallowed" "$out" '^{'

echo "passed $pass, failed $fail"
[ $fail = 0 ]
