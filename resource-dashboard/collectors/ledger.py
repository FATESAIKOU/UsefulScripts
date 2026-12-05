"""Ledger collector: reads POOL_WORKERS GitHub Actions variable via gh."""
import json
import re
from .transport import classify_rc_error, default_run_gh


def _is_404(stderr, stdout):
    low = f'{stderr or ""}\n{stdout or ""}'.lower()
    if '403' in low or '401' in low or 'forbidden' in low or 'unauthorized' in low:
        return False
    return bool(re.search(r'(?:\bhttp\s*404\b|\(http\s*404\))', low))


def collect_ledger(source_cfg, run_gh=default_run_gh, now=None):
    """Collect worker container aliases from POOL_WORKERS.

    Contract (STATE_CONTRACT):
    - HTTP 404 => empty list [] (success).
    - 403 / 401 => unauthorized.
    - timeout => timeout.
    - invalid JSON / non-list => invalid.
    - duplicate container => conflict.
    """
    repo = source_cfg.get('repo', '')
    timeout = source_cfg.get('timeout_sec', 10)
    if not repo or '/' not in repo:
        return {'source_id': source_cfg['source_id'], 'kind': 'ledger', 'ok': False, 'error_code': 'invalid', 'data': None}

    rc, stdout, stderr = run_gh(['api', f'repos/{repo}/actions/variables/POOL_WORKERS'], timeout=timeout)
    if rc != 0:
        if _is_404(stderr, stdout):
            return {'source_id': source_cfg['source_id'], 'kind': 'ledger', 'ok': True, 'error_code': None, 'data': [], 'observed_at': now}
        return {'source_id': source_cfg['source_id'], 'kind': 'ledger', 'ok': False, 'error_code': classify_rc_error(rc, stderr), 'data': None}

    try:
        payload = json.loads(stdout)
        raw_value = payload['value'] if isinstance(payload, dict) and 'value' in payload else payload
        if isinstance(raw_value, str):
            raw_value = json.loads(raw_value)
    except (ValueError, TypeError):
        return {'source_id': source_cfg['source_id'], 'kind': 'ledger', 'ok': False, 'error_code': 'invalid', 'data': None}

    if not isinstance(raw_value, list):
        return {'source_id': source_cfg['source_id'], 'kind': 'ledger', 'ok': False, 'error_code': 'invalid', 'data': None}

    aliases = []
    seen = set()
    for item in raw_value:
        if not isinstance(item, dict):
            return {'source_id': source_cfg['source_id'], 'kind': 'ledger', 'ok': False, 'error_code': 'invalid', 'data': None}
        container = item.get('container')
        if not isinstance(container, str) or not container or len(container) > 128:
            return {'source_id': source_cfg['source_id'], 'kind': 'ledger', 'ok': False, 'error_code': 'invalid', 'data': None}
        if container in seen:
            return {'source_id': source_cfg['source_id'], 'kind': 'ledger', 'ok': False, 'error_code': 'conflict', 'data': None}
        seen.add(container)
        _provider = item.get('provider')
        aliases.append(container)

    return {'source_id': source_cfg['source_id'], 'kind': 'ledger', 'ok': True, 'error_code': None, 'data': aliases, 'observed_at': now}
