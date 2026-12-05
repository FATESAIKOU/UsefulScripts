import copy
import json
import pathlib
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from freshness import classify, LIMITS
from metrics import metric, host_cpu, group_cpu, host_memory, percent, coverage
from normalize import normalize
from schema import validate, SchemaError
from snapshot import write_snapshot

NOW = '2026-01-01T00:00:00Z'
FIXTURE = pathlib.Path(__file__).parent / 'fixtures' / 'sources.json'

def records():
    return json.loads(FIXTURE.read_text())

def at(seconds):
    return (datetime(2026,1,1,tzinfo=timezone.utc)+timedelta(seconds=seconds)).isoformat().replace('+00:00','Z')

def sample(**kwargs):
    return {'boot_id':'boot-a','cpus':2,'monotonic_us':1_000_000,'usage_usec':100,'counters':[100,0,50,100,0,0,0,0], 'sample_quality':metric(1,'fresh',NOW), **kwargs}

class ContractTests(unittest.TestCase):
    def test_c1_ledger_and_observation_independent(self):
        """C1: failure is not empty; explicit ledger differs from observation."""
        data=records(); data[0]['last_success_at']=None; data[0]['error_code']='timeout'
        out=normalize(data,NOW)
        self.assertIsNone(out['workers'][0]['ledger_present'])
        self.assertTrue(out['workers'][0]['observed_present'])
        data[0]['last_success_at']=NOW; data[0]['data']=[]
        self.assertEqual(normalize(data,NOW)['sources'][0]['status'],'fresh')
        self.assertFalse(normalize(data,NOW)['workers'][0]['ledger_present'])
        data[0]['data']=['worker-1','worker-1']
        self.assertEqual(normalize(data,NOW)['sources'][0]['error_code'], 'conflict')

    def test_c2_sidecar_identity_issue_and_empty(self):
        """C2: sidecar identity and issue presence are independent."""
        out=normalize(records(),NOW)
        self.assertEqual([a['issue_status'] for a in out['agents']],['unknown','unassigned','known'])
        self.assertEqual(len([a for a in out['agents'] if a['id']=='agent-1']),2)
        data=records(); data[1]['data']['agents']=[]
        self.assertEqual(len(normalize(data,NOW)['agents']),1)

    def test_c3_all_freshness_boundaries_and_recovery(self):
        """C3: boundaries, future clocks, never-success, failure and recovery."""
        for kind,(fresh,expiry) in LIMITS.items():
            for seconds,status in [(fresh,'fresh'),(fresh+1,'stale'),(expiry,'stale'),(expiry+1,'unknown'),(-30,'fresh'),(-31,'unknown')]:
                self.assertEqual(classify(kind,NOW,at(seconds))['status'],status,(kind,seconds))
            self.assertEqual(classify(kind,None,NOW)['status'],'unknown')
        data=records(); data[0]['error_code']='timeout'
        self.assertEqual(normalize(data,at(181))['sources'][0]['status'],'stale')
        self.assertEqual(normalize(data,at(601))['sources'][0]['last_success_at'],NOW)
        data[0]['last_success_at']=at(601); data[0]['error_code']=None
        self.assertEqual(normalize(data,at(601))['sources'][0]['status'],'fresh')
        self.assertEqual(normalize(records(),at(46))['sources'][0]['status'],'fresh')
        self.assertEqual(normalize(records(),at(46))['sources'][1]['status'],'stale')

    def test_c4_cpu_and_memory(self):
        """C4: CPU deltas, invalid samples and memory quality propagation."""
        a=sample(); b=sample(monotonic_us=2_000_000,usage_usec=1_000_100,counters=[150,0,100,200,0,0,0,0])
        self.assertEqual(host_cpu(a,b)['value'],50)
        self.assertEqual(group_cpu(a,b)['value'],50)
        for bad in [None, sample(boot_id='boot-b'),sample(cpus=3),sample(monotonic_us=1_000_000),sample(usage_usec=0)]:
            self.assertIsNone(group_cpu(a,bad)['value'])
        self.assertIsNone(host_cpu(a,sample(monotonic_us=2_000_000,counters=[0,0,0,0,0,0,0,0]))['value'])
        total=metric(100,'fresh',at(1)); available=metric(40,'stale',NOW)
        used,pct=host_memory(total,available)
        self.assertEqual((used['value'],pct['value']),(60,60))
        self.assertEqual(pct['quality']['status'],'stale')
        self.assertEqual(pct['quality']['observed_at'],NOW)
        self.assertIsNone(percent(used,metric(0,'fresh',NOW))['value'])

    def test_c5_coverage(self):
        """C5: gaps, overlap, different hosts and asynchronous samples are partial."""
        a={'id':'worker-1','host_id':'host-a','start_us':0,'end_us':10_000_000,'valid':True}
        b={**a,'id':'worker-2','end_us':15_000_000}
        self.assertEqual(coverage([a,b],2)['status'],'complete')
        self.assertEqual(coverage([a,b],3)['status'],'partial')
        self.assertEqual(coverage([a,b],2,overlap=True)['status'],'partial')
        self.assertEqual(coverage([a,{**b,'end_us':15_000_001}],2)['status'],'partial')
        self.assertEqual(coverage([a,{**b,'host_id':'host-b'}],2)['status'],'partial')
        self.assertEqual(coverage([],None)['status'],'unknown')

    def test_c6_quotas_and_unconnected_cost(self):
        """C6: quota subjects stay separate and unconnected cost has no row."""
        out=normalize(records(),NOW)
        self.assertEqual([q['remaining'] for q in out['github']],[80,50])
        self.assertEqual(out['costs'],[])
        self.assertEqual(out['sources'][-1]['status'],'unknown')

    def test_c7_schema_and_atomic_write(self):
        """C7: invalid schema never replaces a valid snapshot or leaks fields."""
        data=records(); data[1]['data']['agents'][0]['secret']='fake-secret'
        out=normalize(data,NOW)
        self.assertNotIn('fake-secret',json.dumps(out))
        with tempfile.TemporaryDirectory() as directory:
            path=pathlib.Path(directory)/'snapshot.json'; write_snapshot(path,out)
            before=path.read_bytes()
            for mutate in ('version','duplicate','extra','error'):
                bad=copy.deepcopy(out)
                if mutate=='version': bad['schema_version']=2
                elif mutate=='duplicate': bad['workers'].append(copy.deepcopy(bad['workers'][0]))
                elif mutate=='extra': bad['sources'][0]['secret']='fake-secret'
                else: bad['sources'][0]['error_code']='raw error'
                with self.assertRaises(SchemaError): write_snapshot(path,bad)
                self.assertEqual(path.read_bytes(),before)

    def test_c8_quality_required(self):
        """C8: sources and each numeric host metric must carry valid quality."""
        out=normalize(records(),NOW)
        q={'status':'fresh','observed_at':NOW,'error_code':None}
        host={'host_id':'host-a','logical_cpus':2,'cpu_percent':20,'mem_used_bytes':50,'mem_total_bytes':100,'mem_percent':50,'groups':[],'metrics_quality':{n:dict(q) for n in ('logical_cpus','cpu_percent','mem_used_bytes','mem_total_bytes','mem_percent')},'source_id':'host-a'}
        out['hosts']=[host]; validate(out)
        del host['metrics_quality']['cpu_percent']
        with self.assertRaises(SchemaError): validate(out)

if __name__=='__main__': unittest.main()
