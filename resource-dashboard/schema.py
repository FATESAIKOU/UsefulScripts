"""Strict schema v1 validator. Rejects unlisted fields to prevent data leaks."""
import math
import re
from decimal import Decimal, InvalidOperation
from freshness import parse_time, ERRORS

class SchemaError(ValueError):
    pass

def fail():
    raise SchemaError('invalid snapshot')

def obj(value, fields):
    if type(value) is not dict or set(value) != set(fields): fail()
    for name, check in fields.items(): check(value[name])

def string(v):
    if not isinstance(v, str) or not 1 <= len(v) <= 128 or any(ord(c) < 32 for c in v): fail()
def nullable(check):
    return lambda v: None if v is None else check(v)
def enum(*values):
    return lambda v: None if isinstance(v, str) and v in values else fail()
def number(v):
    if type(v) not in (int, float) or not math.isfinite(v) or v < 0: fail()
def integer(v):
    if type(v) is not int or v < 0: fail()
def positive_integer(v):
    if type(v) is not int or v <= 0: fail()
def boolean(v):
    if type(v) is not bool: fail()
def timestamp(v):
    try: parse_time(v)
    except (ValueError, TypeError, OverflowError): fail()
def array(v, check):
    if type(v) is not list or len(v) > 10000: fail()
    for item in v: check(item)
def error(v):
    if v is not None and (not isinstance(v, str) or v not in ERRORS): fail()
status = enum('fresh','stale','unknown')
coverage_status = enum('complete','partial','unknown')
def quality(v):
    obj(v, {'status': status, 'observed_at': nullable(timestamp), 'error_code': error})
def metrics(v, names, values):
    obj(v, {name: quality for name in names})
    for name in names:
        if (v[name]['status'] == 'unknown') != (values[name] is None): fail()
        if v[name]['status'] != 'unknown' and v[name]['observed_at'] is None: fail()
def coverage(v):
    obj(v, {'status': coverage_status, 'known_count': nullable(integer), 'expected_count': nullable(integer)})
    if v['status'] == 'complete' and (v['known_count'] is None or v['known_count'] != v['expected_count']): fail()
def group(v):
    names = ['cpu_percent','mem_bytes','mem_percent']
    obj(v, {'kind': enum('worker','ci'), 'id': string, **{n: nullable(integer if n == 'mem_bytes' else number) for n in names}, 'coverage': coverage, 'metrics_quality': lambda q: metrics(q,names,v)})
def host(v):
    names = ['logical_cpus','cpu_percent','mem_used_bytes','mem_total_bytes','mem_percent']
    obj(v, {'host_id': string, 'logical_cpus': nullable(positive_integer), **{n: nullable(integer if n in ('mem_used_bytes','mem_total_bytes') else number) for n in names[1:]}, 'groups': lambda x: array(x,group), 'metrics_quality': lambda q: metrics(q,names,v), 'source_id': string})
    unique(v['groups'], lambda g: (g['kind'],g['id']))
def source(v):
    obj(v, {'source_id': string, 'kind': enum('ledger','sidecar','host','github','cost'), 'status': status, 'observed_at': nullable(timestamp), 'last_success_at': nullable(timestamp), 'error_code': error})
    if v['status'] != 'unknown' and (v['observed_at'] is None or v['last_success_at'] is None): fail()
def worker(v):
    obj(v, {'worker_id': string, 'ledger_present': nullable(boolean), 'observed_present': nullable(boolean), 'host_id': nullable(string), 'source_ids': lambda x: array(x,string)})
def agent(v):
    obj(v, {'sidecar_id': string, 'worker_id': nullable(string), 'id': string, 'agent': nullable(string), 'role': nullable(string), 'state': string, 'issue': nullable(string), 'issue_status': enum('known','unassigned','unknown'), 'source_id': string})
    if (v['issue_status'] == 'known') != (v['issue'] is not None): fail()
def github(v):
    obj(v, {'quota_id': string, 'bucket': string, 'limit': nullable(integer), 'used': nullable(integer), 'remaining': nullable(integer), 'reset_at': nullable(timestamp), 'source_id': string})
def cost(v):
    obj(v, {'period_start': timestamp, 'period_end': timestamp, 'currency': string, 'amount_decimal': nullable(string), 'estimated': nullable(boolean), 'coverage': coverage_status, 'source_id': string})
    if not re.fullmatch('[A-Z]{3}', v['currency']) or parse_time(v['period_start']) >= parse_time(v['period_end']): fail()
    if v['amount_decimal'] is not None:
        try:
            if not re.fullmatch(r'\d+(?:\.\d+)?',v['amount_decimal']) or not Decimal(v['amount_decimal']).is_finite(): fail()
        except InvalidOperation: fail()
def unique(items, key):
    keys = [key(x) for x in items]
    if len(keys) != len(set(keys)): fail()
def validate(snapshot):
    obj(snapshot, {'schema_version': lambda v: None if type(v) is int and v == 1 else fail(), 'generated_at': timestamp, **{k: (lambda v, c=c: array(v,c)) for k,c in [('sources',source),('workers',worker),('agents',agent),('hosts',host),('github',github),('costs',cost)]}})
    for name, key in [('sources',lambda x:x['source_id']),('workers',lambda x:x['worker_id']),('agents',lambda x:(x['sidecar_id'],x['id'])),('hosts',lambda x:x['host_id']),('github',lambda x:(x['quota_id'],x['bucket']))]: unique(snapshot[name],key)
    ids = {s['source_id'] for s in snapshot['sources']}
    for section in ('agents','hosts','github','costs'):
        if any(x['source_id'] not in ids for x in snapshot[section]): fail()
    if any(not set(w['source_ids']) <= ids for w in snapshot['workers']): fail()
    return snapshot
