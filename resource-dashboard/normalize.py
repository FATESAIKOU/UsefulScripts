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
            if type(data) is not dict or not isinstance(data.get('sidecar_id'), str) or type(data.get('agents')) is not list:
                snapshot['sources'][-1].update(status='unknown', error_code='invalid')
                continue
            try:
                worker_id = data.get('worker_id')
                agents_to_add = []
                for a in data['agents']:
                    if type(a) is not dict:
                        raise TypeError('agent not dict')
                    issue = a.get('issue')
                    agents_to_add.append({'sidecar_id': data['sidecar_id'], 'worker_id': worker_id, 'id': a['id'], 'agent': a.get('agent'), 'role': a.get('role'), 'state': a['state'], 'issue': issue, 'issue_status': 'unknown' if 'issue' not in a else 'unassigned' if issue is None else 'known', 'source_id': sid})
            except (KeyError, TypeError, ValueError):
                snapshot['sources'][-1].update(status='unknown', error_code='invalid')
                continue
            if worker_id is not None:
                w = workers.setdefault(worker_id, {'worker_id': worker_id, 'ledger_present': None, 'observed_present': None, 'host_id': None, 'source_ids': []})
                w['observed_present'] = True
                if sid not in w['source_ids']:
                    w['source_ids'].append(sid)
            snapshot['agents'].extend(agents_to_add)
        elif kind in ('host','github','cost'):
            if type(data) is not list:
                snapshot['sources'][-1].update(status='unknown', error_code='invalid')
                continue
            fields = {'host': HOST_FIELDS, 'github': GITHUB_FIELDS, 'cost': COST_FIELDS}[kind]
            try:
                rows_to_add = []
                for row in data:
                    if type(row) is not dict:
                        raise TypeError('row not dict')
                    clean = {key: deepcopy(row[key]) for key in fields}
                    clean['source_id'] = sid
                    if kind == 'host':
                        # Never let upstream fresh quality survive stale source data.
                        for item in [clean] + clean['groups']:
                            for quality in item['metrics_quality'].values():
                                if q['status'] == 'stale' and quality['status'] == 'fresh': quality['status'] = 'stale'
                    rows_to_add.append(clean)
            except (KeyError, TypeError, ValueError, AttributeError):
                snapshot['sources'][-1].update(status='unknown', error_code='invalid')
                continue
            if kind == 'host':
                for clean in rows_to_add:
                    for g in clean['groups']:
                        if g.get('kind') == 'worker':
                            w = workers.setdefault(g['id'], {'worker_id': g['id'], 'ledger_present': None, 'observed_present': None, 'host_id': None, 'source_ids': []})
                            w['host_id'] = clean['host_id']
                            w['observed_present'] = True
                            if sid not in w['source_ids']:
                                w['source_ids'].append(sid)
            snapshot[{'host':'hosts', 'github':'github', 'cost':'costs'}[kind]].extend(rows_to_add)
    for alias, worker in workers.items():
        if ledgers and worker['ledger_present'] is None:
            worker['ledger_present'] = False
            worker['source_ids'].extend(sid for sid, _ in ledgers if sid not in worker['source_ids'])
    snapshot['workers'] = list(workers.values())
    return validate(snapshot)
