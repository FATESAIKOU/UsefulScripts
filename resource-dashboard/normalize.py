"""Normalize configured source records without copying upstream extra fields.

Each record has source_id, kind, last_success_at, error_code and data. Data is
its last successful value, or None if never successful. Ledger data is a list
of worker aliases; sidecar data has sidecar_id, optional worker_id and agents;
host/github data are lists of schema-shaped rows. A failed attempt retains the
last successful data until the source expires.
"""
from freshness import classify
from schema import validate, SchemaError
from copy import deepcopy

HOST_FIELDS = ('host_id','logical_cpus','cpu_percent','mem_used_bytes','mem_total_bytes','mem_percent','groups','metrics_quality')
GITHUB_FIELDS = ('quota_id','bucket','limit','used','remaining','reset_at')
COST_FIELDS = ('period_start','period_end','currency','amount_decimal','estimated','coverage')

def normalize(records, now):
    snapshot = {'schema_version': 1, 'generated_at': now, 'sources': [], 'workers': [], 'agents': [], 'hosts': [], 'github': [], 'costs': []}
    workers = {}
    ledgers = []
    for record in records:
        sid, kind = record['source_id'], record['kind']
        q = classify(kind, record.get('last_success_at'), now, record.get('error_code'))
        snapshot['sources'].append({'source_id': sid, 'kind': kind, **q})
        data = record.get('data')
        if q['status'] == 'unknown':
            continue
        if data is None:
            snapshot['sources'][-1].update(status='unknown', error_code=q['error_code'] or 'invalid')
            continue
        if kind == 'ledger':
            if type(data) is not list or any(not isinstance(x, str) or not x or len(x) > 128 for x in data):
                snapshot['sources'][-1].update(status='unknown', error_code='invalid')
                continue
            if len(set(data)) != len(data):
                snapshot['sources'][-1].update(status='unknown', error_code='conflict')
                continue
            ledgers.append((sid, set(data)))
            for alias in data:
                w = workers.setdefault(alias, {'worker_id': alias, 'ledger_present': None, 'observed_present': None, 'host_id': None, 'source_ids': []})
                w['ledger_present'] = True
                w['source_ids'].append(sid)
        elif kind == 'sidecar':
            if type(data) is not dict or type(data.get('agents')) is not list:
                raise SchemaError('invalid sidecar')
            worker_id = data.get('worker_id')
            if worker_id is not None:
                w = workers.setdefault(worker_id, {'worker_id': worker_id, 'ledger_present': None, 'observed_present': None, 'host_id': None, 'source_ids': []})
                w['observed_present'] = True
                w['source_ids'].append(sid)
            for a in data['agents']:
                issue = a.get('issue')
                snapshot['agents'].append({'sidecar_id': data['sidecar_id'], 'worker_id': worker_id, 'id': a['id'], 'agent': a.get('agent'), 'role': a.get('role'), 'state': a['state'], 'issue': issue, 'issue_status': 'unknown' if 'issue' not in a else 'unassigned' if issue is None else 'known', 'source_id': sid})
        elif kind in ('host','github','cost'):
            if type(data) is not list: raise SchemaError('invalid source data')
            fields = {'host': HOST_FIELDS, 'github': GITHUB_FIELDS, 'cost': COST_FIELDS}[kind]
            for row in data:
                clean = {key: deepcopy(row[key]) for key in fields}
                clean['source_id'] = sid
                if kind == 'host':
                    # Never let upstream fresh quality survive stale source data.
                    for item in [clean] + clean['groups']:
                        for quality in item['metrics_quality'].values():
                            if q['status'] == 'stale' and quality['status'] == 'fresh': quality['status'] = 'stale'
                snapshot[{'host':'hosts', 'github':'github', 'cost':'costs'}[kind]].append(clean)
    for alias, worker in workers.items():
        if ledgers and worker['ledger_present'] is None:
            worker['ledger_present'] = False
            worker['source_ids'].extend(sid for sid, _ in ledgers if sid not in worker['source_ids'])
    snapshot['workers'] = list(workers.values())
    return validate(snapshot)
