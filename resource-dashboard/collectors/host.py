"""Host collector: sends read-only sampler script over SSH stdin and computes metrics."""
import json
import re
from pathlib import Path
from .transport import classify_rc_error, default_run_ssh

_SAMPLER_PATH = Path(__file__).with_name('host_sampler.sh')
_SAFE_NAME_RE = re.compile(r'^[A-Za-z0-9_.-]+$')


def _q(status, observed_at, error_code=None):
    return {'status': status, 'observed_at': observed_at if status != 'unknown' else None, 'error_code': error_code}


def collect_host(source_cfg, run_ssh=default_run_ssh, now=None):
    """Collect host CPU, memory, and worker/CI cgroup v2 metrics via SSH stdin."""
    host_id = source_cfg.get('host_id') or source_cfg['source_id']
    ssh_target = source_cfg.get('ssh_target') or host_id
    interval_sec = source_cfg.get('interval_sec', 1)
    timeout = source_cfg.get('timeout_sec', 15)
    workers = source_cfg.get('workers', [])

    if not isinstance(interval_sec, int) or interval_sec <= 0:
        return {'source_id': source_cfg['source_id'], 'kind': 'host', 'ok': False, 'error_code': 'invalid', 'data': None}
    if any(not isinstance(w, str) or not _SAFE_NAME_RE.fullmatch(w) for w in workers):
        return {'source_id': source_cfg['source_id'], 'kind': 'host', 'ok': False, 'error_code': 'invalid', 'data': None}

    mode = source_cfg.get('mode', 'entry')
    if mode == 'stdin':
        script = _SAMPLER_PATH.read_text(encoding='utf-8')
        env_argv = ['env', f'INTERVAL_SEC={interval_sec}', f'WORKER_CONTAINERS={" ".join(workers)}', 'sh', '-s']
        rc, stdout, stderr = run_ssh(ssh_target, env_argv, script, timeout=timeout)
    else:
        cmd_parts = [f'INTERVAL_SEC={interval_sec}']
        if workers:
            cmd_parts.append(f'WORKER_CONTAINERS={",".join(workers)}')
        rc, stdout, stderr = run_ssh(ssh_target, [' '.join(cmd_parts)], '', timeout=timeout)
    if rc != 0:
        return {'source_id': source_cfg['source_id'], 'kind': 'host', 'ok': False, 'error_code': classify_rc_error(rc, stderr), 'data': None}

    try:
        raw = json.loads(stdout)
    except (ValueError, TypeError):
        return {'source_id': source_cfg['source_id'], 'kind': 'host', 'ok': False, 'error_code': 'invalid', 'data': None}

    if not isinstance(raw, dict):
        return {'source_id': source_cfg['source_id'], 'kind': 'host', 'ok': False, 'error_code': 'invalid', 'data': None}
    if 'error' in raw:
        err = raw['error'] if raw['error'] in ('unauthorized', 'unavailable', 'invalid', 'unsupported', 'timeout', 'clock', 'conflict') else 'unavailable'
        return {'source_id': source_cfg['source_id'], 'kind': 'host', 'ok': False, 'error_code': err, 'data': None}

    try:
        cpus1 = raw['logical_cpus_1']
        cpus2 = raw['logical_cpus_2']
        logical_cpus = cpus2 if cpus1 == cpus2 and isinstance(cpus2, int) and cpus2 > 0 else None
        t1, i1 = raw['cpu_total_1'], raw['cpu_idle_1']
        t2, i2 = raw['cpu_total_2'], raw['cpu_idle_2']
        dt, di = t2 - t1, i2 - i1
        if logical_cpus is None or dt <= 0 or di < 0 or di > dt:
            cpu_pct, cpu_err = None, 'invalid'
        else:
            cpu_pct, cpu_err = 100.0 * (dt - di) / dt, None
        mem_total = raw['mem_total_bytes']
        mem_avail = raw['mem_avail_bytes']
        if not isinstance(mem_total, int) or not isinstance(mem_avail, int) or mem_total <= 0 or mem_avail < 0 or mem_avail > mem_total:
            mem_used, mem_pct, mem_err = None, None, 'invalid'
        else:
            mem_used = mem_total - mem_avail
            mem_pct, mem_err = 100.0 * mem_used / mem_total, None
        interval_usec = raw['interval_usec']
    except (KeyError, TypeError, ValueError):
        return {'source_id': source_cfg['source_id'], 'kind': 'host', 'ok': False, 'error_code': 'invalid', 'data': None}

    groups = []
    for g in raw.get('groups', []):
        if g.get('disappeared'):
            groups.append({
                'kind': g['kind'],
                'id': g['id'],
                'cpu_percent': None,
                'mem_bytes': None,
                'mem_percent': None,
                'coverage': {'status': 'partial', 'known_count': 0, 'expected_count': 1},
                'metrics_quality': {
                    'cpu_percent': _q('unknown', now, 'unavailable'),
                    'mem_bytes': _q('unknown', now, 'unavailable'),
                    'mem_percent': _q('unknown', now, 'unavailable'),
                },
            })
            continue

        u1, u2 = g.get('usage_usec_1'), g.get('usage_usec_2')
        g_interval = g.get('interval_usec') or interval_usec
        if logical_cpus and isinstance(u1, int) and isinstance(u2, int) and u2 >= u1 and isinstance(g_interval, int) and g_interval > 0:
            g_cpu, g_cpu_err = 100.0 * (u2 - u1) / (g_interval * logical_cpus), None
        else:
            g_cpu, g_cpu_err = None, 'invalid'
        m_cur = g.get('mem_current_bytes')
        if isinstance(m_cur, int) and m_cur >= 0 and isinstance(mem_total, int) and mem_total > 0:
            g_mem_bytes, g_mem_pct, g_mem_err = m_cur, 100.0 * m_cur / mem_total, None
        else:
            g_mem_bytes, g_mem_pct, g_mem_err = None, None, 'invalid'
        groups.append({
            'kind': g['kind'],
            'id': g['id'],
            'cpu_percent': g_cpu,
            'mem_bytes': g_mem_bytes,
            'mem_percent': g_mem_pct,
            'coverage': {'status': 'complete', 'known_count': 1, 'expected_count': 1},
            'metrics_quality': {
                'cpu_percent': _q('fresh' if g_cpu is not None else 'unknown', now, g_cpu_err),
                'mem_bytes': _q('fresh' if g_mem_bytes is not None else 'unknown', now, g_mem_err),
                'mem_percent': _q('fresh' if g_mem_pct is not None else 'unknown', now, g_mem_err),
            },
        })

    host_row = {
        'host_id': host_id,
        'logical_cpus': logical_cpus,
        'cpu_percent': cpu_pct,
        'mem_used_bytes': mem_used,
        'mem_total_bytes': mem_total,
        'mem_percent': mem_pct,
        'groups': groups,
        'metrics_quality': {
            'logical_cpus': _q('fresh' if logical_cpus is not None else 'unknown', now, None if logical_cpus is not None else 'invalid'),
            'cpu_percent': _q('fresh' if cpu_pct is not None else 'unknown', now, cpu_err),
            'mem_used_bytes': _q('fresh' if mem_used is not None else 'unknown', now, mem_err),
            'mem_total_bytes': _q('fresh' if mem_total is not None else 'unknown', now, mem_err),
            'mem_percent': _q('fresh' if mem_pct is not None else 'unknown', now, mem_err),
        },
    }
    return {'source_id': source_cfg['source_id'], 'kind': 'host', 'ok': True, 'error_code': None, 'data': [host_row], 'observed_at': now}
