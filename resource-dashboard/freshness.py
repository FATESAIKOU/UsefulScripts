"""Source freshness; all timestamps are timezone-aware UTC."""
from datetime import datetime, timezone

LIMITS = {'ledger': (180, 600), 'sidecar': (45, 120), 'host': (30, 90), 'github': (180, 600), 'cost': (900, 3600)}
ERRORS = {'timeout', 'unauthorized', 'unavailable', 'invalid', 'unsupported', 'clock', 'conflict'}

def parse_time(value):
    if not isinstance(value, str) or not value.endswith('Z'):
        raise ValueError('invalid UTC timestamp')
    dt = datetime.fromisoformat(value[:-1] + '+00:00')
    return dt.astimezone(timezone.utc)

def classify(kind, last_success_at, now, error_code=None):
    if kind not in LIMITS or error_code not in ERRORS | {None}:
        raise ValueError('invalid source')
    if last_success_at is None:
        return {'status': 'unknown', 'observed_at': None, 'last_success_at': None, 'error_code': error_code}
    age = (parse_time(now) - parse_time(last_success_at)).total_seconds()
    status = 'unknown' if age < -30 or age > LIMITS[kind][1] else 'fresh' if age <= LIMITS[kind][0] else 'stale'
    return {'status': status, 'observed_at': last_success_at, 'last_success_at': last_success_at, 'error_code': 'clock' if age < -30 else error_code}
