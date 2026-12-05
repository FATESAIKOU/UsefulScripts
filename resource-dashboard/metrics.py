"""Pure metrics; values carry quality independently."""
from freshness import parse_time

def quality(status='unknown', observed_at=None, error_code=None):
    return {'status': status, 'observed_at': observed_at, 'error_code': error_code}

def metric(value=None, status='unknown', observed_at=None, error_code=None):
    return {'value': value, 'quality': quality(status, observed_at, error_code)}

def derived(inputs, compute):
    if any(x['value'] is None or x['quality']['status'] == 'unknown' for x in inputs):
        return metric()
    try:
        value = compute(*(x['value'] for x in inputs))
        if value is None or value < 0:
            return metric()
    except (ValueError, ZeroDivisionError, TypeError, OverflowError):
        return metric()
    times = [x['quality']['observed_at'] for x in inputs]
    if any(t is None for t in times):
        return metric()
    return metric(value, 'stale' if any(x['quality']['status'] == 'stale' for x in inputs) else 'fresh', min(times, key=parse_time))

def host_cpu(previous, current):
    if not previous or not current or previous['boot_id'] != current['boot_id'] or previous['cpus'] != current['cpus'] or current['cpus'] <= 0 or current['monotonic_us'] <= previous['monotonic_us']:
        return metric()
    a, b = previous['counters'], current['counters']
    if len(a) != len(b) or len(a) < 4 or any(y < x for x, y in zip(a, b)):
        return metric()
    # Linux guest counters are already included in user/nice.
    diffs = [y-x for x, y in zip(a[:8], b[:8])]
    total = sum(diffs)
    idle = diffs[3] + (diffs[4] if len(diffs) > 4 else 0)
    if total <= 0:
        return metric()
    return derived([previous['sample_quality'], current['sample_quality']], lambda _a, _b: 100 * (total-idle)/total)

def group_cpu(previous, current):
    if not previous or not current or previous['boot_id'] != current['boot_id'] or previous['cpus'] != current['cpus'] or current['cpus'] <= 0:
        return metric()
    elapsed = current['monotonic_us'] - previous['monotonic_us']
    delta = current['usage_usec'] - previous['usage_usec']
    if elapsed <= 0 or delta < 0:
        return metric()
    return derived([previous['sample_quality'], current['sample_quality']], lambda _a, _b: 100 * delta / (elapsed * current['cpus']))

def host_memory(total, available):
    used = derived([total, available], lambda t, a: t-a if t > 0 and 0 <= a <= t else None)
    return used, percent(used, total)

def percent(part, total):
    return derived([part, total], lambda p, t: 100*p/t if t > 0 and p >= 0 else None)

def coverage(samples, expected_count, overlap=False):
    known = len(samples)
    if expected_count is not None and (type(expected_count) is not int or expected_count < 0):
        raise ValueError('invalid expected count')
    if not samples:
        return {'status': 'unknown', 'known_count': 0, 'expected_count': expected_count}
    hosts = {s['host_id'] for s in samples}
    starts = [s['start_us'] for s in samples]
    ends = [s['end_us'] for s in samples]
    valid = all(s.get('valid', False) and s['start_us'] < s['end_us'] for s in samples)
    complete = (expected_count is not None and known == expected_count and not overlap and len(hosts) == 1 and valid and max(starts) < min(ends) and max(ends)-min(ends) <= 5_000_000 and len({s['id'] for s in samples}) == known)
    return {'status': 'complete' if complete else 'partial', 'known_count': known, 'expected_count': expected_count}
