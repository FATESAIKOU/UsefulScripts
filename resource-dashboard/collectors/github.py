"""GitHub rate_limit collector with per-bucket separation and 429 backoff."""
import json
import re
import time
from datetime import datetime, timezone
from .transport import classify_rc_error, default_run_gh


def _utc_iso(epoch_sec):
    return datetime.fromtimestamp(int(epoch_sec), tz=timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def _parse_429_delay(stderr, stdout, now_epoch, attempt, base_backoff=1.0, max_backoff=60.0):
    text = f'{stderr or ""}\n{stdout or ""}'
    m_retry = re.search(r'(?i)retry-after:\s*(\d+)', text)
    if m_retry:
        return min(max_backoff, max(0.0, float(int(m_retry.group(1)))))
    m_reset = re.search(r'(?i)x-ratelimit-reset:\s*(\d+)', text)
    if m_reset:
        return min(max_backoff, max(0.0, float(int(m_reset.group(1)) - now_epoch)))
    return min(max_backoff, base_backoff * (2 ** attempt))


def _is_429(stderr, stdout):
    low = f'{stderr or ""}\n{stdout or ""}'.lower()
    return '429' in low or 'rate limit' in low or 'too many requests' in low


def collect_github(source_cfg, run_gh=default_run_gh, sleep_fn=time.sleep, now_fn=time.time, now=None):
    """Collect GitHub /rate_limit for a configured quota alias."""
    quota_id = source_cfg.get('quota_id') or source_cfg['source_id']
    timeout = source_cfg.get('timeout_sec', 10)
    raw_retries = source_cfg.get('retries', 2)
    retries = min(5, max(0, raw_retries if isinstance(raw_retries, int) else 2))
    base_backoff = source_cfg.get('backoff_base_sec', 1.0)
    max_backoff = source_cfg.get('backoff_max_sec', 60.0)

    args = ['api', 'rate_limit']
    if source_cfg.get('hostname'):
        args = ['api', '--hostname', source_cfg['hostname'], 'rate_limit']

    rc, stdout, stderr = 1, '', ''
    for attempt in range(max(1, retries + 1)):
        rc, stdout, stderr = run_gh(args, timeout=timeout)
        if rc == 0:
            break
        if _is_429(stderr, stdout) and attempt < retries:
            delay = _parse_429_delay(stderr, stdout, now_fn(), attempt, base_backoff, max_backoff)
            sleep_fn(delay)
            continue
        return {'source_id': source_cfg['source_id'], 'kind': 'github', 'ok': False, 'error_code': classify_rc_error(rc, stderr), 'data': None}

    try:
        payload = json.loads(stdout)
        resources = payload.get('resources') if isinstance(payload, dict) else None
    except (ValueError, TypeError):
        return {'source_id': source_cfg['source_id'], 'kind': 'github', 'ok': False, 'error_code': 'invalid', 'data': None}

    if not isinstance(resources, dict):
        return {'source_id': source_cfg['source_id'], 'kind': 'github', 'ok': False, 'error_code': 'invalid', 'data': None}

    rows = []
    for bucket, info in sorted(resources.items()):
        if not isinstance(info, dict):
            continue
        reset_val = info.get('reset')
        reset_at = _utc_iso(reset_val) if isinstance(reset_val, (int, float)) and reset_val >= 0 else None
        rows.append({
            'quota_id': quota_id,
            'bucket': str(bucket),
            'limit': info.get('limit') if isinstance(info.get('limit'), int) else None,
            'used': info.get('used') if isinstance(info.get('used'), int) else None,
            'remaining': info.get('remaining') if isinstance(info.get('remaining'), int) else None,
            'reset_at': reset_at,
        })

    return {'source_id': source_cfg['source_id'], 'kind': 'github', 'ok': True, 'error_code': None, 'data': rows, 'observed_at': now}
