#!/usr/bin/env bash
# Unit test for decide_stop (the recording stop policy) in do_record.sh.
# Extracts the function from the remote payload and checks the table below.
# usage: bash test_decide_stop.sh   (no network, no worker)
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
eval "$(awk '/^decide_stop\(\) \{/,/^}/' "$HERE/do_record.sh")"
declare -F decide_stop >/dev/null || { echo "decide_stop not found in do_record.sh"; exit 1; }
ALONE_SEC=300; GONE_HITS=3; fail=0
t() { local want="$1"; shift; local got; got="$(decide_stop "$@")"
      if [[ "$got" == "$want"* ]]; then echo "ok   $want <- $*"; else echo "FAIL want=$want got=$got <- $*"; fail=1; fi; }
#   elapsed max ff wmiss gone alone
t CONTINUE            100 3600 1 0 0 0
t CONTINUE            100 3600 1 0 0 295
t ENDED:only          100 3600 1 0 0 300     # alone ALONE_SEC -> stop, whether or not anyone came
t ENDED:only          100 3600 1 0 0 900
t ENDED:meeting\ page 100 3600 1 0 3 0
t CONTINUE            100 3600 1 0 2 0
t ENDED:browser       100 3600 1 3 0 0
t ENDED:max           3600 3600 1 0 0 0
t ABNORMAL:ffmpeg     100 3600 0 0 0 0
t ABNORMAL:ffmpeg     3600 3600 0 3 3 900    # ffmpeg death wins: never report a broken file as ENDED
exit $fail
