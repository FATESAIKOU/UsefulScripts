#!/bin/sh
# Read-only host sampler: never writes files, never uses sudo, outputs JSON to stdout.
set -eu

PROC_ROOT="${PROC_ROOT:-/proc}"
SYS_CGROUP_ROOT="${SYS_CGROUP_ROOT:-/sys/fs/cgroup}"
INTERVAL_SEC="${INTERVAL_SEC:-1}"
WORKER_CONTAINERS="${WORKER_CONTAINERS:-}"

read_proc_stat() {
    awk '
        /^cpu / {
            total = 0
            for (i = 2; i <= NF; i++) total += $i
            idle = $5 + ($6 + 0)
            printf "%s %s\n", total, idle
        }
    ' "$PROC_ROOT/stat"
}

count_logical_cpus() {
    awk '/^cpu[0-9]+ / { c++ } END { print c + 0 }' "$PROC_ROOT/stat"
}

read_meminfo() {
    awk '
        /^MemTotal:/ { total = $2 * 1024 }
        /^MemAvailable:/ { avail = $2 * 1024 }
        END { printf "%s %s\n", total + 0, avail + 0 }
    ' "$PROC_ROOT/meminfo"
}

resolve_cgroup_dir() {
    pid="$1"
    cg_file="$PROC_ROOT/$pid/cgroup"
    [ -r "$cg_file" ] || return 1
    rel=$(awk -F: '$1 == "0" { print $3; exit }' "$cg_file")
    [ -n "$rel" ] || return 1
    case "$rel" in
        /) echo "$SYS_CGROUP_ROOT" ;;
        *) echo "$SYS_CGROUP_ROOT$rel" ;;
    esac
}

read_cgroup_metrics() {
    cg_dir="$1"
    [ -r "$cg_dir/cpu.stat" ] && [ -r "$cg_dir/memory.current" ] || return 1
    usage=$(awk '$1 == "usage_usec" { print $2; exit }' "$cg_dir/cpu.stat")
    mem=$(awk 'NR == 1 { print $1; exit }' "$cg_dir/memory.current")
    [ -n "$usage" ] && [ -n "$mem" ] || return 1
    printf "%s %s\n" "$usage" "$mem"
}

inspect_container() {
    name="$1"
    docker inspect --format '{{.Id}} {{.State.Pid}}' "$name" 2>/dev/null
}

discover_ci_runners() {
    docker ps --filter "label=mlp.ghrunner=1" --format '{{.Names}}\t{{.Label "mlp.ghrunner.set"}}' 2>/dev/null | awk -F'\t' 'tolower($2) == "ci" { print $1 }'
}

# Check docker access if any container discovery is needed
if command -v docker >/dev/null 2>&1; then
    if ! docker_err=$(docker ps -q 2>&1 >/dev/null); then
        case "$docker_err" in
            *"permission denied"*|*"Permission denied"*)
                printf '{"error":"unauthorized"}\n'
                exit 0
                ;;
        esac
    fi
fi

stat1=$(read_proc_stat)
cpus1=$(count_logical_cpus)
mem1=$(read_meminfo)

ci_names=""
if command -v docker >/dev/null 2>&1; then
    ci_names=$(discover_ci_runners || true)
fi

# Sample 1 for groups (workers + CI)
s1_lines=""
for name in $WORKER_CONTAINERS; do
    info=$(inspect_container "$name" || true)
    if [ -n "$info" ]; then
        cid=$(echo "$info" | awk '{print $1}')
        pid=$(echo "$info" | awk '{print $2}')
        cg_dir=$(resolve_cgroup_dir "$pid" || true)
        if [ -n "$cg_dir" ]; then
            m=$(read_cgroup_metrics "$cg_dir" || true)
            info_after=$(inspect_container "$name" || true)
            cid_after=$(echo "$info_after" | awk '{print $1}')
            if [ -n "$m" ] && [ "$cid" = "$cid_after" ]; then
                s1_lines="${s1_lines}worker|${name}|${cid}|${pid}|${m}\n"
            fi
        fi
    fi
done

for name in $ci_names; do
    info=$(inspect_container "$name" || true)
    if [ -n "$info" ]; then
        cid=$(echo "$info" | awk '{print $1}')
        pid=$(echo "$info" | awk '{print $2}')
        cg_dir=$(resolve_cgroup_dir "$pid" || true)
        if [ -n "$cg_dir" ]; then
            m=$(read_cgroup_metrics "$cg_dir" || true)
            info_after=$(inspect_container "$name" || true)
            cid_after=$(echo "$info_after" | awk '{print $1}')
            if [ -n "$m" ] && [ "$cid" = "$cid_after" ]; then
                s1_lines="${s1_lines}ci|${name}|${cid}|${pid}|${m}\n"
            fi
        fi
    fi
done

sleep "$INTERVAL_SEC"

stat2=$(read_proc_stat)
cpus2=$(count_logical_cpus)
mem2=$(read_meminfo)

total1=$(echo "$stat1" | awk '{print $1}')
idle1=$(echo "$stat1" | awk '{print $2}')
total2=$(echo "$stat2" | awk '{print $1}')
idle2=$(echo "$stat2" | awk '{print $2}')
mem_total=$(echo "$mem2" | awk '{print $1}')
mem_avail=$(echo "$mem2" | awk '{print $2}')

groups_json=""
first=1
printf "%b" "$s1_lines" | while IFS='|' read -r kind name cid1 m1; do
    [ -n "$name" ] || continue
    u1=$(echo "$m1" | awk '{print $1}')
    info2=$(inspect_container "$name" || true)
    disappeared="false"
    u2="null"
    mem_cur="null"
    if [ -z "$info2" ]; then
        disappeared="true"
    else
        cid2=$(echo "$info2" | awk '{print $1}')
        pid2=$(echo "$info2" | awk '{print $2}')
        if [ "$cid1" != "$cid2" ]; then
            disappeared="true"
        else
            cg_dir2=$(resolve_cgroup_dir "$pid2" || true)
            if [ -n "$cg_dir2" ]; then
                m2=$(read_cgroup_metrics "$cg_dir2" || true)
                info2_after=$(inspect_container "$name" || true)
                cid2_after=$(echo "$info2_after" | awk '{print $1}')
                if [ -n "$m2" ] && [ "$cid2" = "$cid2_after" ]; then
                    u2=$(echo "$m2" | awk '{print $1}')
                    mem_cur=$(echo "$m2" | awk '{print $2}')
                else
                    disappeared="true"
                fi
            else
                disappeared="true"
            fi
        fi
    fi
    if [ "$first" -eq 0 ]; then printf ','; fi
    first=0
    printf '{"kind":"%s","id":"%s","usage_usec_1":%s,"usage_usec_2":%s,"mem_current_bytes":%s,"disappeared":%s}' \
        "$kind" "$name" "$u1" "$u2" "$mem_cur" "$disappeared"
done > /dev/null 2>&1 || true

# Emit JSON without subshell variable loss
groups_json=$(printf "%b" "$s1_lines" | awk -v first=1 'BEGIN { ORS="" } { print $0 "\n" }' | while IFS='|' read -r kind name cid1 pid1 m1; do
    [ -n "$name" ] || continue
    u1=$(echo "$m1" | awk '{print $1}')
    info2=$(inspect_container "$name" || true)
    disappeared="false"
    u2="null"
    mem_cur="null"
    if [ -z "$info2" ]; then
        disappeared="true"
    else
        cid2=$(echo "$info2" | awk '{print $1}')
        pid2=$(echo "$info2" | awk '{print $2}')
        if [ "$cid1" != "$cid2" ] || [ "$pid1" != "$pid2" ]; then
            disappeared="true"
        else
            cg_dir2=$(resolve_cgroup_dir "$pid2" || true)
            if [ -n "$cg_dir2" ]; then
                m2=$(read_cgroup_metrics "$cg_dir2" || true)
                info2_after=$(inspect_container "$name" || true)
                cid2_after=$(echo "$info2_after" | awk '{print $1}')
                if [ -n "$m2" ] && [ "$cid2" = "$cid2_after" ]; then
                    u2=$(echo "$m2" | awk '{print $1}')
                    mem_cur=$(echo "$m2" | awk '{print $2}')
                else
                    disappeared="true"
                fi
            else
                disappeared="true"
            fi
        fi
    fi
    if [ "$first" -eq 0 ]; then printf ','; fi
    first=0
    printf '{"kind":"%s","id":"%s","usage_usec_1":%s,"usage_usec_2":%s,"mem_current_bytes":%s,"disappeared":%s}' \
        "$kind" "$name" "$u1" "$u2" "$mem_cur" "$disappeared"
done)

printf '{"logical_cpus_1":%s,"logical_cpus_2":%s,"cpu_total_1":%s,"cpu_idle_1":%s,"cpu_total_2":%s,"cpu_idle_2":%s,"mem_total_bytes":%s,"mem_avail_bytes":%s,"interval_usec":%s,"groups":[%s]}\n' \
    "$cpus1" "$cpus2" "$total1" "$idle1" "$total2" "$idle2" "$mem_total" "$mem_avail" "$((INTERVAL_SEC * 1000000))" "$groups_json"
