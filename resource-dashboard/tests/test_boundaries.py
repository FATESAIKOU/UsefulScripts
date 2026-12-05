"""Independent offline contract cases. Each test identifies its acceptance criterion."""
import copy
import json
import pathlib
import tempfile
import unittest
from unittest.mock import patch

from test_contract import NOW, at, records, sample
from freshness import classify, LIMITS, ERRORS
from metrics import metric, host_cpu, group_cpu, host_memory, percent, coverage
from normalize import normalize
from schema import validate, SchemaError
from snapshot import write_snapshot


def source(kind, data=None, last=NOW, error=None):
    return {'source_id': kind+'-a', 'kind': kind, 'last_success_at': last, 'error_code': error, 'data': data}

def cost(amount):
    return {'period_start': NOW, 'period_end': at(100), 'currency':'USD', 'amount_decimal':amount, 'estimated':False, 'coverage':'complete'}

def group_samples(end=15_000_000):
    return [{'id':'worker-1','host_id':'host-a','start_us':0,'end_us':10_000_000,'valid':True}, {'id':'worker-2','host_id':'host-a','start_us':0,'end_us':end,'valid':True}]

def host_row():
    q={'status':'fresh','observed_at':NOW,'error_code':None}
    names=('logical_cpus','cpu_percent','mem_used_bytes','mem_total_bytes','mem_percent')
    gn=('cpu_percent','mem_bytes','mem_percent')
    return {'host_id':'host-a','logical_cpus':2,'cpu_percent':20,'mem_used_bytes':50,'mem_total_bytes':100,'mem_percent':50,'groups':[{'kind':'worker','id':'worker-1','cpu_percent':10,'mem_bytes':20,'mem_percent':20,'coverage':{'status':'complete','known_count':1,'expected_count':1},'metrics_quality':{n:dict(q) for n in gn}}], 'metrics_quality':{n:dict(q) for n in names},'source_id':'host-a'}

class BoundaryTests(unittest.TestCase):
    def test_c1_403(self):
        """C1: a forbidden ledger with no successful cache is unknown."""
        out=normalize([source('ledger',last=None,error='unauthorized')],NOW)
        self.assertEqual((out['sources'][0]['status'],out['workers']),('unknown',[]))

    def test_c1_ambiguous_404(self):
        """C1: ambiguous not found does not establish an empty ledger."""
        out=normalize([source('ledger',last=None,error='unavailable')],NOW)
        self.assertEqual(out['sources'][0]['status'],'unknown')

    def test_c1_malformed(self):
        """C1: malformed ledger input is unknown."""
        out=normalize([source('ledger',{'bad':'data'})],NOW)
        self.assertEqual((out['sources'][0]['status'],out['sources'][0]['error_code']),('unknown','invalid'))

    def test_c1_explicit_empty(self):
        """C1: explicit empty ledger is a successful empty collection."""
        out=normalize([source('ledger',[])],NOW)
        self.assertEqual((out['sources'][0]['status'],out['workers']),('fresh',[]))

    def test_c1_duplicate_conflict(self):
        """C1: duplicate ledger IDs become conflict, not merged workers."""
        out=normalize([source('ledger',['worker-1','worker-1'])],NOW)
        self.assertEqual((out['sources'][0]['status'],out['sources'][0]['error_code'],out['workers']),('unknown','conflict',[]))

    def test_c2_success_empty(self):
        """C2: an empty successful sidecar yields zero known agents."""
        out=normalize([source('sidecar',{'sidecar_id':'sidecar-a','agents':[]})],NOW)
        self.assertEqual((out['sources'][0]['status'],out['agents']),('fresh',[]))

    def test_c2_failure_not_zero(self):
        """C2: failed sidecar collection has unknown status."""
        out=normalize([source('sidecar',last=None,error='timeout')],NOW)
        self.assertEqual(out['sources'][0]['status'],'unknown')

    def test_c2_duplicate_names(self):
        """C2: identical IDs on different sidecars remain distinct."""
        self.assertEqual(len([a for a in normalize(records(),NOW)['agents'] if a['id']=='agent-1']),2)

    def test_c2_issue_absent(self):
        """C2: absent issue is unknown."""
        self.assertEqual(normalize(records(),NOW)['agents'][0]['issue_status'],'unknown')

    def test_c2_issue_null(self):
        """C2: explicit null issue means unassigned."""
        self.assertEqual(normalize(records(),NOW)['agents'][1]['issue_status'],'unassigned')

    def test_c2_issue_value(self):
        """C2: supplied issue means known."""
        self.assertEqual(normalize(records(),NOW)['agents'][2]['issue_status'],'known')

    def test_c3_future_29(self):
        """C3: a source 29 seconds in the future remains fresh."""
        self.assertEqual(classify('ledger',at(29),NOW)['status'],'fresh')

    def test_c3_future_31(self):
        """C3: a source 31 seconds in the future is clock unknown."""
        q=classify('ledger',at(31),NOW)
        self.assertEqual((q['status'],q['error_code']),('unknown','clock'))

    def test_c3_never_success(self):
        """C3: never successful sources remain unknown."""
        self.assertEqual(classify('ledger',None,NOW,'timeout')['status'],'unknown')

    def test_c3_failure_cached_stale(self):
        """C3: a failed source keeps stale cached data."""
        out=normalize([source('ledger',['worker-1'],error='timeout')],at(181))
        self.assertEqual((out['sources'][0]['status'],out['workers'][0]['worker_id']),('stale','worker-1'))

    def test_c3_expired_cache(self):
        """C3: expiration removes values but retains last success."""
        out=normalize([source('ledger',['worker-1'],error='timeout')],at(601))
        self.assertEqual((out['workers'],out['sources'][0]['last_success_at']),([],NOW))

    def test_c3_recovery(self):
        """C3: a new success restores fresh status."""
        out=normalize([source('ledger',['worker-1'],last=at(601))],at(601))
        self.assertEqual(out['sources'][0]['status'],'fresh')

    def test_c3_fault_isolation(self):
        """C3: a failed source does not clear another source."""
        out=normalize([source('ledger',last=None,error='timeout'),source('sidecar',{'sidecar_id':'sidecar-a','agents':[]})],NOW)
        self.assertEqual([s['status'] for s in out['sources']],['unknown','fresh'])

    def assert_bad_cpu(self, a, b):
        self.assertIsNone(host_cpu(a,b)['value'])
        self.assertIsNone(group_cpu(a,b)['value'])

    def test_c4_restart(self):
        """C4: reboot invalidates both CPU deltas."""
        self.assert_bad_cpu(sample(),sample(boot_id='boot-b',monotonic_us=2_000_000))

    def test_c4_cpu_count_change(self):
        """C4: changing online CPU count invalidates both deltas."""
        self.assert_bad_cpu(sample(),sample(cpus=3,monotonic_us=2_000_000))

    def test_c4_counter_regression(self):
        """C4: counter regression invalidates both CPU deltas."""
        self.assert_bad_cpu(sample(),sample(monotonic_us=2_000_000,usage_usec=0,counters=[0]*8))

    def test_c4_zero_time(self):
        """C4: zero elapsed time invalidates both CPU deltas."""
        self.assert_bad_cpu(sample(),sample())

    def test_c4_one_sample(self):
        """C4: one sample cannot produce a CPU delta."""
        self.assert_bad_cpu(None,sample())

    def test_c4_zero_denominator(self):
        """C4: zero or negative memory denominator is unknown."""
        for total in (0,-1):
            with self.subTest(total=total): self.assertIsNone(percent(metric(1,'fresh',NOW),metric(total,'fresh',NOW))['value'])

    def test_c4_stale_propagation(self):
        """C4: stale input produces stale derived memory."""
        _,p=host_memory(metric(100,'fresh',NOW),metric(25,'stale',NOW))
        self.assertEqual(p['quality']['status'],'stale')

    def test_c4_earlier_observation(self):
        """C4: derived observation uses the earlier input time."""
        _,p=host_memory(metric(100,'fresh',at(5)),metric(25,'fresh',NOW))
        self.assertEqual(p['quality']['observed_at'],NOW)

    def test_c5_overlap(self):
        """C5: overlapping groups are partial."""
        self.assertEqual(coverage(group_samples(),2,overlap=True)['status'],'partial')

    def test_c5_missing_member(self):
        """C5: a missing expected member is partial."""
        self.assertEqual(coverage(group_samples(),3)['status'],'partial')

    def test_c5_five_seconds(self):
        """C5: five seconds of end skew remains complete."""
        self.assertEqual(coverage(group_samples(),2)['status'],'complete')

    def test_c5_six_seconds(self):
        """C5: six seconds of end skew is partial."""
        self.assertEqual(coverage(group_samples(16_000_000),2)['status'],'partial')

    def test_c5_short_lived_runner(self):
        """C5: missed short-lived runner makes coverage partial."""
        self.assertEqual(coverage(group_samples(),3)['status'],'partial')

    def test_c5_nullable_counts(self):
        """C5: unknown expected count cannot claim complete; both counts may be null in schema."""
        self.assertEqual(coverage(group_samples(),None)['status'],'partial')
        out=normalize(records(),NOW); out['hosts']=[host_row()]
        out['hosts'][0]['groups'][0]['coverage']={'status':'unknown','known_count':None,'expected_count':None}
        validate(out)

    def test_c6_distinct_subjects(self):
        """C6: quotas for separate subjects are never summed."""
        self.assertEqual([x['remaining'] for x in normalize(records(),NOW)['github']],[80,50])

    def test_c6_distinct_buckets(self):
        """C6: quotas in distinct buckets remain separate."""
        rows=[{'quota_id':'quota-a','bucket':b,'limit':100,'used':0,'remaining':100,'reset_at':None} for b in ('core','search')]
        self.assertEqual(len(normalize([source('github',rows)],NOW)['github']),2)

    def test_c6_cost_unconnected(self):
        """C6: unconnected cost is unknown unsupported without a row."""
        out=normalize([source('cost',last=None,error='unsupported')],NOW)
        self.assertEqual((out['sources'][0]['error_code'],out['costs']),('unsupported',[]))

    def test_c6_cost_no_data(self):
        """C6: successful no-data cost is fresh and empty."""
        out=normalize([source('cost',[])],NOW)
        self.assertEqual((out['sources'][0]['status'],out['costs']),('fresh',[]))

    def test_c6_cost_zero(self):
        """C6: explicit zero cost has a zero decimal row."""
        self.assertEqual(normalize([source('cost',[cost('0')])],NOW)['costs'][0]['amount_decimal'],'0')

    def test_c6_cost_delayed(self):
        """C6: a delayed cached cost row has stale source status."""
        out=normalize([source('cost',[cost('1.25')],error='timeout')],at(901))
        self.assertEqual((out['sources'][0]['status'],out['costs'][0]['amount_decimal']),('stale','1.25'))

    def test_c7_rename_failure(self):
        """C7: failed atomic rename preserves the old bytes and removes the temporary file."""
        with tempfile.TemporaryDirectory() as d:
            path=pathlib.Path(d)/'snapshot.json'; out=normalize(records(),NOW)
            write_snapshot(path,out); before=path.read_bytes()
            with patch('snapshot.os.replace',side_effect=OSError('simulated')):
                with self.assertRaises(OSError): write_snapshot(path,out)
            self.assertEqual(path.read_bytes(),before)
            self.assertEqual([p.name for p in pathlib.Path(d).iterdir()],['snapshot.json'])

    def test_c7_closed_error_codes(self):
        """C7: every allowed error is accepted and an arbitrary error rejected."""
        out=normalize(records(),NOW)
        for value in ERRORS | {None}:
            with self.subTest(value=value):
                out['sources'][0]['error_code']=value; validate(out)
        out['sources'][0]['error_code']='private raw message'
        with self.assertRaises(SchemaError): validate(out)

    def test_c7_sensitive_inputs(self):
        """C7: upstream tokens and addresses are not copied to snapshots."""
        data=records(); data[0]['token']='fake-token'; data[1]['data']['address']='fake-address'; data[1]['data']['agents'][0]['token']='fake-token'
        output=json.dumps(normalize(data,NOW))
        self.assertNotIn('fake-token',output); self.assertNotIn('fake-address',output)

    def test_c8_sources_include_failed_unconnected(self):
        """C8: configured failed and disconnected sources remain visible."""
        out=normalize([source('ledger',last=None,error='timeout'),source('cost',last=None,error='unsupported')],NOW)
        self.assertEqual([(s['kind'],s['status']) for s in out['sources']],[('ledger','unknown'),('cost','unknown')])

# Each generated method is a separate unittest case, rather than a loop whose
# first failure prevents subsequent boundary checks from running.
def freshness_case(kind, delta, expected):
    def test(self):
        """C3: independently verify one source freshness boundary."""
        self.assertEqual(classify(kind,NOW,at(delta))['status'],expected)
    return test

for _kind, (_fresh, _expiry) in LIMITS.items():
    for _label, _delta, _expected in [('fresh_end',_fresh,'fresh'),('stale_start',_fresh+1,'stale'),('stale_end',_expiry,'stale'),('unknown_start',_expiry+1,'unknown')]:
        setattr(BoundaryTests, f'test_c3_{_kind}_{_label}', freshness_case(_kind,_delta,_expected))

def invalid_snapshot_case(change):
    def test(self):
        """C7: invalid input cannot overwrite an already valid snapshot."""
        out=normalize(records(),NOW); bad=copy.deepcopy(out); change(bad)
        with tempfile.TemporaryDirectory() as d:
            path=pathlib.Path(d)/'snapshot.json'; write_snapshot(path,out); old=path.read_bytes()
            with self.assertRaises(SchemaError): write_snapshot(path,bad)
            self.assertEqual(path.read_bytes(),old)
    return test

def duplicate_worker(x): x['workers'].append(copy.deepcopy(x['workers'][0]))
def missing_field(x): del x['workers'][0]['ledger_present']
def bad_enum(x): x['sources'][0]['status']='broken'
def long_string(x): x['workers'][0]['worker_id']='x'*129

def bad_version(x): x['schema_version']=2
for _name,_change in [('unknown_version',bad_version),('duplicate_id',duplicate_worker),('missing_required',missing_field),('invalid_enum',bad_enum),('long_string',long_string)]:
    setattr(BoundaryTests,'test_c7_'+_name,invalid_snapshot_case(_change))

def quality_case(group, name, field):
    def test(self):
        """C8: every host and group metric requires each quality field."""
        out=normalize(records(),NOW); out['hosts']=[host_row()]
        entry=out['hosts'][0]['groups'][0] if group else out['hosts'][0]
        del entry['metrics_quality'][name][field]
        with self.assertRaises(SchemaError): validate(out)
    return test

for _group,_names in [(False,('logical_cpus','cpu_percent','mem_used_bytes','mem_total_bytes','mem_percent')),(True,('cpu_percent','mem_bytes','mem_percent'))]:
    for _name in _names:
        for _field in ('status','observed_at','error_code'):
            setattr(BoundaryTests, f'test_c8_{"group" if _group else "host"}_{_name}_{_field}',quality_case(_group,_name,_field))

def populated_snapshot():
    out=normalize(records(),NOW)
    out['hosts']=[host_row()]
    out['costs']=[{**cost('0'), 'source_id':'cost-a'}]
    return out

def field_case(path, field, replacement, remove):
    def test(self):
        """C7: required fields and their types are checked recursively."""
        snapshot=populated_snapshot()
        target=snapshot
        for component in path: target=target[component]
        if remove: del target[field]
        else: target[field]=replacement
        with self.assertRaises(SchemaError): validate(snapshot)
    return test

# One test per required field and one invalid type per field, including nested
# quality and coverage. Arrays are already populated by the synthetic fixture.
_example=populated_snapshot()
_paths=[(),('sources',0),('workers',0),('agents',0),('hosts',0),('hosts',0,'groups',0),('hosts',0,'groups',0,'coverage'),('hosts',0,'metrics_quality','cpu_percent'),('hosts',0,'groups',0,'metrics_quality','cpu_percent'),('github',0),('costs',0)]
for _path in _paths:
    _obj=_example
    for _component in _path: _obj=_obj[_component]
    for _field,_value in _obj.items():
        _prefix='_'.join(str(x) for x in _path) or 'root'
        setattr(BoundaryTests,f'test_c7_missing_{_prefix}_{_field}',field_case(_path,_field,None,True))
        _wrong = {} if not isinstance(_value,dict) else []
        setattr(BoundaryTests,f'test_c7_type_{_prefix}_{_field}',field_case(_path,_field,_wrong,False))

def duplicate_case(section):
    def test(self):
        """C7: duplicate identities are rejected before replacing a snapshot."""
        out=populated_snapshot()
        bad=copy.deepcopy(out); bad[section].append(copy.deepcopy(bad[section][0]))
        with tempfile.TemporaryDirectory() as d:
            path=pathlib.Path(d)/'snapshot.json'; write_snapshot(path,out); old=path.read_bytes()
            with self.assertRaises(SchemaError): write_snapshot(path,bad)
            self.assertEqual(path.read_bytes(),old)
    return test

for _section in ('sources','workers','agents','hosts','github'):
    setattr(BoundaryTests,'test_c7_duplicate_'+_section,duplicate_case(_section))

def enum_case(path, field):
    def test(self):
        """C7: each enum rejects an unknown value."""
        out=populated_snapshot(); target=out
        for component in path: target=target[component]
        target[field]='not-an-enum'
        with self.assertRaises(SchemaError): validate(out)
    return test

for _path,_field in [(('sources',0),'kind'),(('sources',0),'status'),(('sources',0),'error_code'),(('agents',0),'issue_status'),(('hosts',0,'groups',0),'kind'),(('hosts',0,'groups',0,'coverage'),'status'),(('hosts',0,'metrics_quality','cpu_percent'),'status'),(('hosts',0,'metrics_quality','cpu_percent'),'error_code'),(('costs',0),'coverage')]:
    setattr(BoundaryTests,'test_c7_enum_'+'_'.join(map(str,_path))+'_'+_field,enum_case(_path,_field))
