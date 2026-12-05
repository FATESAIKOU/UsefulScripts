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
from .transport import default_run_gh, default_run_ssh


def _utc_now():
    return datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def collect_once(config, state=None, now=None, run_gh=default_run_gh, run_ssh=default_run_ssh, sleep_fn=time.sleep, now_fn=time.time):
    """Run configured collectors once, isolate failures, and return (snapshot, updated_state)."""
    now = now or _utc_now()
    state = dict(state or {})
    records = []

    for src in config.get('sources', []):
        sid = src['source_id']
        kind = src['kind']
        prev = state.get(sid, {'last_success_at': None, 'data': None})

        try:
            if kind == 'ledger':
                res = collect_ledger(src, run_gh=run_gh, now=now)
            elif kind == 'sidecar':
                res = collect_sidecar(src, run_ssh=run_ssh, now=now)
            elif kind == 'host':
                res = collect_host(src, run_ssh=run_ssh, now=now)
            elif kind == 'github':
                res = collect_github(src, run_gh=run_gh, sleep_fn=sleep_fn, now_fn=now_fn, now=now)
            else:
                res = {'source_id': sid, 'kind': kind, 'ok': False, 'error_code': 'unsupported', 'data': None}
        except Exception:
            res = {'source_id': sid, 'kind': kind, 'ok': False, 'error_code': 'unavailable', 'data': None}

        if res.get('ok'):
            state[sid] = {'last_success_at': now, 'data': res['data']}
            records.append({
                'source_id': sid,
                'kind': kind,
                'last_success_at': now,
                'error_code': None,
                'data': res['data'],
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
