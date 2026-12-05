"""Orchestrate all four collectors, normalize, and atomically write snapshot."""
import argparse
import json
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

from normalize import normalize
from snapshot import write_snapshot
from .ledger import collect_ledger
from .sidecar import collect_sidecar
from .host import collect_host
from .github import collect_github
from .transport import default_run_gh, default_run_ssh, run_with_retry


def _utc_now():
    return datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def _wrap_result(res):
    if res.get('ok'):
        return True, res, None
    return False, None, res.get('error_code') or 'unavailable'


def collect_once(config, state=None, now=None, run_gh=default_run_gh, run_ssh=default_run_ssh, sleep_fn=time.sleep, now_fn=time.time):
    """Run configured collectors once, isolate failures, and return (snapshot, updated_state)."""
    now = now or _utc_now()
    state = dict(state or {})
    records = []

    for src in config.get('sources', []):
        sid = src['source_id']
        kind = src['kind']
        prev = state.get(sid, {'last_success_at': None, 'data': None})

        retries = min(5, max(0, src.get('retries', 1) if isinstance(src.get('retries', 1), int) else 1))
        try:
            if kind == 'ledger':
                _, res, err = run_with_retry(
                    lambda: _wrap_result(collect_ledger(src, run_gh=run_gh, now=now)),
                    retries=retries, sleep_fn=sleep_fn,
                )
                if res is None:
                    res = {'source_id': sid, 'kind': kind, 'ok': False, 'error_code': err, 'data': None}
            elif kind == 'sidecar':
                _, res, err = run_with_retry(
                    lambda: _wrap_result(collect_sidecar(src, run_ssh=run_ssh, now=now)),
                    retries=retries, sleep_fn=sleep_fn,
                )
                if res is None:
                    res = {'source_id': sid, 'kind': kind, 'ok': False, 'error_code': err, 'data': None}
            elif kind == 'host':
                _, res, err = run_with_retry(
                    lambda: _wrap_result(collect_host(src, run_ssh=run_ssh, now=now)),
                    retries=retries, sleep_fn=sleep_fn,
                )
                if res is None:
                    res = {'source_id': sid, 'kind': kind, 'ok': False, 'error_code': err, 'data': None}
            elif kind == 'github':
                res = collect_github(src, run_gh=run_gh, sleep_fn=sleep_fn, now_fn=now_fn, now=now)
            else:
                res = {'source_id': sid, 'kind': kind, 'ok': False, 'error_code': 'unsupported', 'data': None}
        except Exception:
            res = {'source_id': sid, 'kind': kind, 'ok': False, 'error_code': 'unavailable', 'data': None}

        if res.get('ok'):
            data = res['data']
            aliases = config.get('worker_aliases') or {}
            if kind == 'ledger' and aliases:
                data = [aliases.get(a, a) for a in data]
            elif kind == 'host' and aliases:
                for h in data:
                    for g in h.get('groups', []):
                        if g.get('kind') == 'worker' and g.get('id') in aliases:
                            g['id'] = aliases[g['id']]
            state[sid] = {'last_success_at': now, 'data': data}
            records.append({
                'source_id': sid,
                'kind': kind,
                'last_success_at': now,
                'error_code': None,
                'data': data,
            })
        else:
            records.append({
                'source_id': sid,
                'kind': kind,
                'last_success_at': prev.get('last_success_at'),
                'error_code': res.get('error_code') or 'unavailable',
                'data': prev.get('data'),
            })

    snap = normalize(records, now)
    return snap, state


def main(argv=None):
    parser = argparse.ArgumentParser(description='Collect resource dashboard snapshot.')
    parser.add_argument('--config', required=True, help='Path to collector config JSON (not in repo).')
    parser.add_argument('--output', required=True, help='Path to write atomic snapshot JSON.')
    args = parser.parse_args(argv)

    config = json.loads(Path(args.config).read_text(encoding='utf-8'))
    snap, _ = collect_once(config)
    write_snapshot(args.output, snap)
    return 0


if __name__ == '__main__':
    sys.exit(main())
