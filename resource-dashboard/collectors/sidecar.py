"""Sidecar collector: SSH into worker and GET http://127.0.0.1:<port>/agents."""
import json
from .transport import classify_rc_error, default_run_ssh


def collect_sidecar(source_cfg, run_ssh=default_run_ssh, now=None):
    """Collect agent states from a worker's local sidecar listener via SSH."""
    ssh_target = source_cfg.get('ssh_target') or source_cfg.get('worker_id')
    sidecar_id = source_cfg.get('sidecar_id') or source_cfg['source_id']
    worker_id = source_cfg.get('worker_id')
    port = source_cfg.get('port', 8471)
    timeout = source_cfg.get('timeout_sec', 10)

    if not ssh_target or not isinstance(port, int) or port <= 0 or port > 65535:
        return {'source_id': source_cfg['source_id'], 'kind': 'sidecar', 'ok': False, 'error_code': 'invalid', 'data': None}

    mode = source_cfg.get('mode', 'entry')
    if mode == 'entry':
        rc, stdout, stderr = run_ssh(ssh_target, ['agents'], '', timeout=timeout)
    else:
        url = f'http://127.0.0.1:{port}/agents'
        rc, stdout, stderr = run_ssh(ssh_target, ['curl', '-fsS', url], '', timeout=timeout)
    if rc != 0:
        return {'source_id': source_cfg['source_id'], 'kind': 'sidecar', 'ok': False, 'error_code': classify_rc_error(rc, stderr), 'data': None}

    try:
        payload = json.loads(stdout)
    except (ValueError, TypeError):
        return {'source_id': source_cfg['source_id'], 'kind': 'sidecar', 'ok': False, 'error_code': 'invalid', 'data': None}

    if isinstance(payload, dict):
        agents_raw = payload.get('agents')
    elif isinstance(payload, list):
        agents_raw = payload
    else:
        return {'source_id': source_cfg['source_id'], 'kind': 'sidecar', 'ok': False, 'error_code': 'invalid', 'data': None}

    if not isinstance(agents_raw, list):
        return {'source_id': source_cfg['source_id'], 'kind': 'sidecar', 'ok': False, 'error_code': 'invalid', 'data': None}

    agents = []
    for item in agents_raw:
        if not isinstance(item, dict) or not isinstance(item.get('id'), str) or not isinstance(item.get('state'), str):
            return {'source_id': source_cfg['source_id'], 'kind': 'sidecar', 'ok': False, 'error_code': 'invalid', 'data': None}
        entry = {
            'id': item['id'],
            'agent': item.get('agent'),
            'role': item.get('role'),
            'state': item['state'],
        }
        if 'issue' in item:
            entry['issue'] = item['issue']
        agents.append(entry)

    return {
        'source_id': source_cfg['source_id'],
        'kind': 'sidecar',
        'ok': True,
        'error_code': None,
        'data': {'sidecar_id': sidecar_id, 'worker_id': worker_id, 'agents': agents},
        'observed_at': now,
    }
