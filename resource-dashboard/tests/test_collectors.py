"""Offline unit tests for collectors, #33 fixes, and host_sampler.sh."""
import json
import os
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from collectors.ledger import collect_ledger
from collectors.sidecar import collect_sidecar
from collectors.host import collect_host
from collectors.github import collect_github
from collectors.collect import collect_once
from collectors.transport import run_with_retry
from normalize import normalize
from schema import SchemaError, validate


NOW = '2026-12-05T12:00:00Z'


class TestLedgerC1(unittest.TestCase):
    def test_404_is_empty_list(self):
        def fake_gh(args, timeout=10):
            return 1, '', 'gh: Not Found (HTTP 404)'
        res = collect_ledger({'source_id': 'ledger-main', 'kind': 'ledger', 'repo': 'org/pool'}, run_gh=fake_gh, now=NOW)
        self.assertTrue(res['ok'])
        self.assertEqual(res['data'], [])

    def test_403_is_failure_not_empty(self):
        def fake_gh(args, timeout=10):
            return 1, '', 'gh: Forbidden (HTTP 403)'
        res = collect_ledger({'source_id': 'ledger-main', 'kind': 'ledger', 'repo': 'org/pool'}, run_gh=fake_gh, now=NOW)
        self.assertFalse(res['ok'])
        self.assertEqual(res['error_code'], 'unauthorized')
        self.assertIsNone(res['data'])

    def test_403_with_404_substring_is_unauthorized_not_empty(self):
        def fake_gh(args, timeout=10):
            return 1, '', 'HTTP 403: Forbidden (request 9A404BC1)'
        res = collect_ledger({'source_id': 'ledger-main', 'kind': 'ledger', 'repo': 'org/pool'}, run_gh=fake_gh, now=NOW)
        self.assertFalse(res['ok'])
        self.assertEqual(res['error_code'], 'unauthorized')
        self.assertIsNone(res['data'])

    def test_bad_json_is_invalid(self):
        def fake_gh(args, timeout=10):
            return 0, '{not-json', ''
        res = collect_ledger({'source_id': 'ledger-main', 'kind': 'ledger', 'repo': 'org/pool'}, run_gh=fake_gh, now=NOW)
        self.assertFalse(res['ok'])
        self.assertEqual(res['error_code'], 'invalid')

    def test_duplicate_container_is_conflict(self):
        payload = json.dumps({'value': json.dumps([{'container': 'worker-1', 'provider': 'p1'}, {'container': 'worker-1', 'provider': 'p2'}])})
        res = collect_ledger({'source_id': 'ledger-main', 'kind': 'ledger', 'repo': 'org/pool'}, run_gh=lambda a, timeout=10: (0, payload, ''), now=NOW)
        self.assertFalse(res['ok'])
        self.assertEqual(res['error_code'], 'conflict')


class TestSidecarC2(unittest.TestCase):
    def test_empty_array_is_zero(self):
        res = collect_sidecar(
            {'source_id': 'sc-1', 'kind': 'sidecar', 'sidecar_id': 'sc-1', 'worker_id': 'worker-1'},
            run_ssh=lambda h, argv, stdin, timeout=10: (0, '{"agents":[]}', ''),
            now=NOW,
        )
        self.assertTrue(res['ok'])
        self.assertEqual(res['data']['agents'], [])

    def test_cross_sidecar_not_merged(self):
        def fake_ssh(host, argv, stdin, timeout=10):
            return 0, json.dumps({'agents': [{'id': 'a1', 'state': 'working', 'issue': 'org/repo#1'}]}), ''
        cfg = {'sources': [
            {'source_id': 'sc-1', 'kind': 'sidecar', 'sidecar_id': 'sc-1', 'worker_id': 'worker-1'},
            {'source_id': 'sc-2', 'kind': 'sidecar', 'sidecar_id': 'sc-2', 'worker_id': 'worker-2'},
        ]}
        snap, _ = collect_once(cfg, now=NOW, run_ssh=fake_ssh)
        self.assertEqual(len(snap['agents']), 2)
        self.assertEqual({a['sidecar_id'] for a in snap['agents']}, {'sc-1', 'sc-2'})

    def test_ssh_http_and_bad_json_are_failures_not_zero(self):
        for rc, out, err, expected in [
            (255, '', 'ssh: connect to host worker-1: Connection refused', 'unavailable'),
            (22, '', 'curl: (22) The requested URL returned error: 500', 'unavailable'),
            (0, '{bad-json', '', 'invalid'),
        ]:
            res = collect_sidecar(
                {'source_id': 'sc-1', 'kind': 'sidecar', 'sidecar_id': 'sc-1', 'worker_id': 'worker-1'},
                run_ssh=lambda h, argv, stdin, timeout=10, _r=(rc, out, err): _r,
                now=NOW,
            )
            self.assertFalse(res['ok'])
            self.assertEqual(res['error_code'], expected)
            self.assertIsNone(res['data'])


class TestIsolationAndRecoveryC3(unittest.TestCase):
    def test_single_source_failure_isolated_and_recovers(self):
        cfg = {'sources': [
            {'source_id': 'ledger-main', 'kind': 'ledger', 'repo': 'org/pool'},
            {'source_id': 'sc-1', 'kind': 'sidecar', 'sidecar_id': 'sc-1', 'worker_id': 'worker-1'},
        ]}
        state = {}
        snap1, state = collect_once(
            cfg, state=state, now=NOW,
            run_gh=lambda a, timeout=10: (0, json.dumps({'value': json.dumps([{'container': 'worker-1'}])}), ''),
            run_ssh=lambda h, argv, stdin, timeout=10: (1, '', 'Connection timed out'),
        )
        src_map = {s['source_id']: s for s in snap1['sources']}
        self.assertEqual(src_map['ledger-main']['status'], 'fresh')
        self.assertEqual(src_map['sc-1']['status'], 'unknown')
        self.assertEqual(src_map['sc-1']['error_code'], 'timeout')

        snap2, state = collect_once(
            cfg, state=state, now='2026-12-05T12:00:10Z',
            run_gh=lambda a, timeout=10: (0, json.dumps({'value': json.dumps([{'container': 'worker-1'}])}), ''),
            run_ssh=lambda h, argv, stdin, timeout=10: (0, '{"agents":[{"id":"a1","state":"idle"}]}', ''),
        )
        src_map2 = {s['source_id']: s for s in snap2['sources']}
        self.assertEqual(src_map2['sc-1']['status'], 'fresh')
        self.assertEqual(len(snap2['agents']), 1)

    def test_collect_once_retries_transient_failure_for_ledger_sidecar_host(self):
        gh_calls = {'n': 0}
        ssh_calls = {'n': 0}
        slept = []

        def fake_gh(args, timeout=10):
            gh_calls['n'] += 1
            if gh_calls['n'] == 1:
                return 124, '', 'timeout'
            return 0, json.dumps({'value': json.dumps([{'container': 'worker-1'}])}), ''

        def fake_ssh(host, argv, stdin, timeout=10):
            ssh_calls['n'] += 1
            if ssh_calls['n'] in (1, 3):
                return 124, '', 'timeout'
            if 'curl' in argv or argv == ['agents']:
                return 0, '{"agents":[]}', ''
            return 0, json.dumps({
                'logical_cpus_1': 2, 'logical_cpus_2': 2,
                'cpu_total_1': 100, 'cpu_idle_1': 50, 'cpu_total_2': 200, 'cpu_idle_2': 100,
                'mem_total_bytes': 1000, 'mem_avail_bytes': 500, 'interval_usec': 1000000, 'groups': [],
            }), ''

        cfg = {'sources': [
            {'source_id': 'ledger-main', 'kind': 'ledger', 'repo': 'org/pool', 'retries': 1},
            {'source_id': 'sc-1', 'kind': 'sidecar', 'sidecar_id': 'sc-1', 'worker_id': 'worker-1', 'retries': 1},
            {'source_id': 'host-a', 'kind': 'host', 'host_id': 'host-a', 'retries': 1},
        ]}
        snap, _ = collect_once(cfg, now=NOW, run_gh=fake_gh, run_ssh=fake_ssh, sleep_fn=slept.append)
        self.assertTrue(all(s['status'] == 'fresh' for s in snap['sources']))
        self.assertEqual(len(slept), 3)

    def test_worker_aliases_unify_ledger_host_sidecar_identity(self):
        cfg = {
            'worker_aliases': {'mlp-w1': 'worker-1'},
            'sources': [
                {'source_id': 'ledger-main', 'kind': 'ledger', 'repo': 'org/pool'},
                {'source_id': 'sc-1', 'kind': 'sidecar', 'sidecar_id': 'sc-1', 'worker_id': 'worker-1'},
            ],
        }
        snap, _ = collect_once(
            cfg, now=NOW,
            run_gh=lambda a, timeout=10: (0, json.dumps({'value': json.dumps([{'container': 'mlp-w1'}])}), ''),
            run_ssh=lambda h, argv, stdin, timeout=10: (0, '{"agents":[]}', ''),
        )
        self.assertEqual(len(snap['workers']), 1)
        self.assertEqual(snap['workers'][0]['worker_id'], 'worker-1')
        self.assertTrue(snap['workers'][0]['ledger_present'])
        self.assertTrue(snap['workers'][0]['observed_present'])

    def test_unmatched_observed_worker_has_unknown_ledger_present(self):
        cfg = {'sources': [
            {'source_id': 'ledger-main', 'kind': 'ledger', 'repo': 'org/pool'},
            {'source_id': 'sc-1', 'kind': 'sidecar', 'sidecar_id': 'sc-1', 'worker_id': 'worker-unmatched'},
        ]}
        snap, _ = collect_once(
            cfg, now=NOW,
            run_gh=lambda a, timeout=10: (0, json.dumps({'value': json.dumps([{'container': 'mlp-w1'}])}), ''),
            run_ssh=lambda h, argv, stdin, timeout=10: (0, '{"agents":[]}', ''),
        )
        workers = {w['worker_id']: w for w in snap['workers']}
        self.assertIsNone(workers['worker-unmatched']['ledger_present'])


class TestHostC5AndSampler(unittest.TestCase):
    def test_runner_disappeared_marked_partial(self):
        raw = {
            'logical_cpus_1': 4, 'logical_cpus_2': 4,
            'cpu_total_1': 1000, 'cpu_idle_1': 800,
            'cpu_total_2': 1400, 'cpu_idle_2': 1000,
            'mem_total_bytes': 8000, 'mem_avail_bytes': 4000,
            'interval_usec': 1000000,
            'groups': [
                {'kind': 'worker', 'id': 'worker-1', 'usage_usec_1': 100000, 'usage_usec_2': 300000, 'mem_current_bytes': 1000, 'disappeared': False},
                {'kind': 'ci', 'id': 'ghr-1', 'usage_usec_1': 100000, 'usage_usec_2': None, 'mem_current_bytes': None, 'disappeared': True},
            ],
        }
        res = collect_host(
            {'source_id': 'host-a', 'kind': 'host', 'host_id': 'host-a', 'workers': ['worker-1']},
            run_ssh=lambda h, argv, stdin, timeout=15: (0, json.dumps(raw), ''),
            now=NOW,
        )
        self.assertTrue(res['ok'])
        groups = {g['id']: g for g in res['data'][0]['groups']}
        self.assertEqual(groups['worker-1']['coverage']['status'], 'complete')
        self.assertEqual(groups['ghr-1']['coverage']['status'], 'partial')

    def test_host_sampler_script_on_fake_proc_and_cgroup_tree(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            proc = root / 'proc'
            cg = root / 'cgroup'
            bin_dir = root / 'bin'
            (proc / '101').mkdir(parents=True)
            (cg / 'custom.slice' / 'w1').mkdir(parents=True)
            bin_dir.mkdir()

            (proc / 'stat').write_text('cpu  100 0 100 800 0 0 0 0 0 0\ncpu0 50 0 50 400 0 0 0 0 0 0\ncpu1 50 0 50 400 0 0 0 0 0 0\n')
            (proc / 'meminfo').write_text('MemTotal:       1000 kB\nMemAvailable:    400 kB\n')
            (proc / '101' / 'cgroup').write_text('0::/custom.slice/w1\n')
            (cg / 'custom.slice' / 'w1' / 'cpu.stat').write_text('usage_usec 250000\n')
            (cg / 'custom.slice' / 'w1' / 'memory.current').write_text('1048576\n')

            fake_docker = bin_dir / 'docker'
            fake_docker.write_text(
                '#!/bin/sh\n'
                'if [ "$1" = "ps" ]; then\n'
                '  if echo "$*" | grep -q "mlp.ghrunner=1"; then exit 0; fi\n'
                '  exit 0\n'
                'fi\n'
                'if [ "$1" = "inspect" ]; then\n'
                '  echo "cid-101 101"\n'
                '  exit 0\n'
                'fi\n'
            )
            fake_docker.chmod(fake_docker.stat().st_mode | stat.S_IEXEC)

            env = os.environ.copy()
            env['PATH'] = f'{bin_dir}:{env["PATH"]}'
            env['PROC_ROOT'] = str(proc)
            env['SYS_CGROUP_ROOT'] = str(cg)
            env['INTERVAL_SEC'] = '0'
            env['WORKER_CONTAINERS'] = 'worker-1'

            sampler = ROOT / 'collectors' / 'host_sampler.sh'
            out = subprocess.check_output(['sh', str(sampler)], env=env, text=True)
            data = json.loads(out)
            self.assertEqual(data['logical_cpus_1'], 2)
            self.assertEqual(len(data['groups']), 1)
            self.assertEqual(data['groups'][0]['id'], 'worker-1')
            self.assertEqual(data['groups'][0]['mem_current_bytes'], 1048576)

    def test_container_instance_swapped_between_samples_marked_partial(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            proc, cg, bin_dir = root / 'proc', root / 'cgroup', root / 'bin'
            (proc / '101').mkdir(parents=True)
            (proc / '202').mkdir(parents=True)
            (cg / 'w1').mkdir(parents=True)
            bin_dir.mkdir()
            (proc / 'stat').write_text('cpu  100 0 100 800 0 0 0 0 0 0\ncpu0 100 0 100 800 0 0 0 0 0 0\n')
            (proc / 'meminfo').write_text('MemTotal:       1000 kB\nMemAvailable:    400 kB\n')
            (proc / '101' / 'cgroup').write_text('0::/w1\n')
            (proc / '202' / 'cgroup').write_text('0::/w1\n')
            (cg / 'w1' / 'cpu.stat').write_text('usage_usec 250000\n')
            (cg / 'w1' / 'memory.current').write_text('1048576\n')

            count_file = root / 'inspect_count'
            count_file.write_text('0')
            fake_docker = bin_dir / 'docker'
            fake_docker.write_text(
                f'#!/bin/sh\n'
                f'if [ "$1" = "ps" ]; then exit 0; fi\n'
                f'if [ "$1" = "inspect" ]; then\n'
                f'  n=$(cat "{count_file}")\n'
                f'  echo $((n + 1)) > "{count_file}"\n'
                f'  if [ "$n" -lt 2 ]; then echo "cid-old 101"; else echo "cid-new 202"; fi\n'
                f'fi\n'
            )
            fake_docker.chmod(fake_docker.stat().st_mode | stat.S_IEXEC)
            env = {**os.environ, 'PATH': f'{bin_dir}:{os.environ["PATH"]}', 'PROC_ROOT': str(proc), 'SYS_CGROUP_ROOT': str(cg), 'INTERVAL_SEC': '0', 'WORKER_CONTAINERS': 'worker-1'}
            out = subprocess.check_output(['sh', str(ROOT / 'collectors' / 'host_sampler.sh')], env=env, text=True)
            data = json.loads(out)
            self.assertTrue(data['groups'][0]['disappeared'])
            res = collect_host({'source_id': 'host-a', 'kind': 'host', 'host_id': 'host-a'}, run_ssh=lambda h, a, s, timeout=15: (0, out, ''), now=NOW)
            self.assertEqual(res['data'][0]['groups'][0]['coverage']['status'], 'partial')
            self.assertIsNone(res['data'][0]['groups'][0]['cpu_percent'])

    def test_ci_runner_set_filtering_excludes_ops_light_and_unlabeled(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            proc, cg, bin_dir = root / 'proc', root / 'cgroup', root / 'bin'
            (proc / '101').mkdir(parents=True)
            (cg / 'ci1').mkdir(parents=True)
            bin_dir.mkdir()
            (proc / 'stat').write_text('cpu  100 0 100 800 0 0 0 0 0 0\ncpu0 100 0 100 800 0 0 0 0 0 0\n')
            (proc / 'meminfo').write_text('MemTotal:       1000 kB\nMemAvailable:    400 kB\n')
            (proc / '101' / 'cgroup').write_text('0::/ci1\n')
            (cg / 'ci1' / 'cpu.stat').write_text('usage_usec 250000\n')
            (cg / 'ci1' / 'memory.current').write_text('1048576\n')

            fake_docker = bin_dir / 'docker'
            fake_docker.write_text(
                '#!/bin/sh\n'
                'if [ "$1" = "ps" ]; then\n'
                '  if echo "$*" | grep -q "mlp.ghrunner=1"; then\n'
                '    printf "ghr-ci-1\\tci\\nghr-ops-1\\tops\\nghr-light-1\\tlight\\n"\n'
                '  fi\n'
                '  exit 0\n'
                'fi\n'
                'if [ "$1" = "inspect" ]; then echo "cid-ci 101"; fi\n'
            )
            fake_docker.chmod(fake_docker.stat().st_mode | stat.S_IEXEC)
            env = {**os.environ, 'PATH': f'{bin_dir}:{os.environ["PATH"]}', 'PROC_ROOT': str(proc), 'SYS_CGROUP_ROOT': str(cg), 'INTERVAL_SEC': '0'}
            out = subprocess.check_output(['sh', str(ROOT / 'collectors' / 'host_sampler.sh')], env=env, text=True)
            data = json.loads(out)
            self.assertEqual([g['id'] for g in data['groups']], ['ghr-ci-1'])

    def test_docker_permission_denied_returns_unauthorized_json(self):
        with tempfile.TemporaryDirectory() as tmp:
            bin_dir = Path(tmp) / 'bin'
            bin_dir.mkdir()
            fake_docker = bin_dir / 'docker'
            fake_docker.write_text('#!/bin/sh\necho "permission denied" >&2\nexit 1\n')
            fake_docker.chmod(fake_docker.stat().st_mode | stat.S_IEXEC)
            env = {**os.environ, 'PATH': f'{bin_dir}:{os.environ["PATH"]}'}
            out = subprocess.check_output(['sh', str(ROOT / 'collectors' / 'host_sampler.sh')], env=env, text=True)
            self.assertEqual(json.loads(out), {'error': 'unauthorized'})
            res = collect_host({'source_id': 'host-a', 'kind': 'host', 'host_id': 'host-a'}, run_ssh=lambda h, a, s, timeout=15: (0, out, ''), now=NOW)
            self.assertFalse(res['ok'])
            self.assertEqual(res['error_code'], 'unauthorized')

    def test_missing_worker_in_sample_1_marked_partial(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            proc, cg, bin_dir = root / 'proc', root / 'cgroup', root / 'bin'
            proc.mkdir()
            cg.mkdir()
            bin_dir.mkdir()
            (proc / 'stat').write_text('cpu  100 0 100 800 0 0 0 0 0 0\ncpu0 100 0 100 800 0 0 0 0 0 0\n')
            (proc / 'meminfo').write_text('MemTotal:       1000 kB\nMemAvailable:    400 kB\n')
            fake_docker = bin_dir / 'docker'
            fake_docker.write_text('#!/bin/sh\nexit 1\n')
            fake_docker.chmod(fake_docker.stat().st_mode | stat.S_IEXEC)
            env = {**os.environ, 'PATH': f'{bin_dir}:{os.environ["PATH"]}', 'PROC_ROOT': str(proc), 'SYS_CGROUP_ROOT': str(cg), 'INTERVAL_SEC': '0', 'WORKER_CONTAINERS': 'worker-missing'}
            out = subprocess.check_output(['sh', str(ROOT / 'collectors' / 'host_sampler.sh')], env=env, text=True)
            data = json.loads(out)
            self.assertEqual(len(data['groups']), 1)
            self.assertEqual(data['groups'][0]['id'], 'worker-missing')
            self.assertTrue(data['groups'][0]['disappeared'])

    def test_actual_elapsed_time_used_for_group_cpu(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            proc, cg, bin_dir = root / 'proc', root / 'cgroup', root / 'bin'
            (proc / '101').mkdir(parents=True)
            (cg / 'w1').mkdir(parents=True)
            bin_dir.mkdir()
            (proc / 'stat').write_text('cpu  100 0 100 800 0 0 0 0 0 0\ncpu0 100 0 100 800 0 0 0 0 0 0\n')
            (proc / 'meminfo').write_text('MemTotal:       1000 kB\nMemAvailable:    400 kB\n')
            (proc / '101' / 'cgroup').write_text('0::/w1\n')
            (cg / 'w1' / 'cpu.stat').write_text('usage_usec 250000\n')
            (cg / 'w1' / 'memory.current').write_text('1048576\n')
            uptime_file = proc / 'uptime'
            uptime_file.write_text('100.00 0.00\n')

            fake_docker = bin_dir / 'docker'
            fake_docker.write_text('#!/bin/sh\nif [ "$1" = "inspect" ]; then echo "cid-1 101"; fi\n')
            fake_docker.chmod(fake_docker.stat().st_mode | stat.S_IEXEC)
            fake_sleep = bin_dir / 'sleep'
            fake_sleep.write_text(f'#!/bin/sh\necho "102.50 0.00" > "{uptime_file}"\n')
            fake_sleep.chmod(fake_sleep.stat().st_mode | stat.S_IEXEC)

            env = {**os.environ, 'PATH': f'{bin_dir}:{os.environ["PATH"]}', 'PROC_ROOT': str(proc), 'SYS_CGROUP_ROOT': str(cg), 'INTERVAL_SEC': '1', 'WORKER_CONTAINERS': 'worker-1'}
            out = subprocess.check_output(['sh', str(ROOT / 'collectors' / 'host_sampler.sh')], env=env, text=True)
            data = json.loads(out)
            self.assertEqual(data['interval_usec'], 2500000)

    def test_per_container_cgroup_window_when_docker_inspect_slow(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            proc, cg, bin_dir = root / 'proc', root / 'cgroup', root / 'bin'
            (proc / '101').mkdir(parents=True)
            (cg / 'w1').mkdir(parents=True)
            bin_dir.mkdir()
            (proc / 'stat').write_text('cpu  100 0 100 800 0 0 0 0 0 0\ncpu0 100 0 100 800 0 0 0 0 0 0\n')
            (proc / 'meminfo').write_text('MemTotal:       1000 kB\nMemAvailable:    400 kB\n')
            (proc / '101' / 'cgroup').write_text('0::/w1\n')
            (cg / 'w1' / 'cpu.stat').write_text('usage_usec 250000\n')
            (cg / 'w1' / 'memory.current').write_text('1048576\n')
            uptime_file = proc / 'uptime'
            uptime_file.write_text('100.00 0.00\n')

            count_file = root / 'n'
            count_file.write_text('0')
            fake_docker = bin_dir / 'docker'
            fake_docker.write_text(
                f'#!/bin/sh\n'
                f'if [ "$1" = "inspect" ]; then\n'
                f'  n=$(cat "{count_file}")\n'
                f'  echo $((n + 1)) > "{count_file}"\n'
                f'  if [ "$n" -eq 2 ]; then echo "103.00 0.00" > "{uptime_file}"; fi\n'
                f'  echo "cid-1 101"\n'
                f'fi\n'
            )
            fake_docker.chmod(fake_docker.stat().st_mode | stat.S_IEXEC)
            fake_sleep = bin_dir / 'sleep'
            fake_sleep.write_text('#!/bin/sh\nexit 0\n')
            fake_sleep.chmod(fake_sleep.stat().st_mode | stat.S_IEXEC)

            env = {**os.environ, 'PATH': f'{bin_dir}:{os.environ["PATH"]}', 'PROC_ROOT': str(proc), 'SYS_CGROUP_ROOT': str(cg), 'INTERVAL_SEC': '1', 'WORKER_CONTAINERS': 'worker-1'}
            out = subprocess.check_output(['sh', str(ROOT / 'collectors' / 'host_sampler.sh')], env=env, text=True)
            data = json.loads(out)
            self.assertEqual(data['groups'][0]['interval_usec'], 3000000)


class TestGitHubC6AndSecretsC7(unittest.TestCase):
    def test_429_backoff_without_sleeping_and_buckets_separate(self):
        calls = {'n': 0}
        slept = []

        def fake_gh(args, timeout=10):
            calls['n'] += 1
            if calls['n'] == 1:
                return 1, '', 'HTTP 429 Too Many Requests\nRetry-After: 7'
            return 0, json.dumps({'resources': {
                'core': {'limit': 5000, 'used': 10, 'remaining': 4990, 'reset': 1796472000},
                'search': {'limit': 30, 'used': 1, 'remaining': 29, 'reset': 1796472000},
            }}), ''

        res = collect_github(
            {'source_id': 'quota-main', 'kind': 'github', 'quota_id': 'quota-main', 'retries': 2},
            run_gh=fake_gh, sleep_fn=slept.append, now_fn=lambda: 1796471000, now=NOW,
        )
        self.assertTrue(res['ok'])
        self.assertEqual(slept, [7.0])
        self.assertEqual({r['bucket'] for r in res['data']}, {'core', 'search'})

    def test_sensitive_fields_not_in_snapshot(self):
        cfg = {'sources': [{'source_id': 'sc-1', 'kind': 'sidecar', 'sidecar_id': 'sc-1', 'worker_id': 'worker-1', 'ssh_target': '10.99.88.77'}]}
        snap, _ = collect_once(
            cfg, now=NOW,
            run_ssh=lambda h, argv, stdin, timeout=10: (0, json.dumps({'agents': [{'id': 'a1', 'state': 'idle', 'secret_token': 'ghp_SECRET'}]}), ''),
        )
        dumped = json.dumps(snap)
        self.assertNotIn('ghp_SECRET', dumped)
        self.assertNotIn('10.99.88.77', dumped)

    def test_github_401_403_unauthorized_not_zero(self):
        for err in ('HTTP 401 Unauthorized', 'HTTP 403 Forbidden'):
            res = collect_github(
                {'source_id': 'quota-main', 'kind': 'github', 'quota_id': 'quota-main'},
                run_gh=lambda a, timeout=10, _e=err: (1, '', _e),
                now=NOW,
            )
            self.assertFalse(res['ok'])
            self.assertEqual(res['error_code'], 'unauthorized')
            self.assertIsNone(res['data'])

    def test_bounded_retry_on_timeout(self):
        calls = {'n': 0}
        slept = []

        def always_timeout():
            calls['n'] += 1
            return False, None, 'timeout'

        ok, res, err = run_with_retry(always_timeout, retries=2, backoff_base=0.5, sleep_fn=slept.append)
        self.assertFalse(ok)
        self.assertIsNone(res)
        self.assertEqual(err, 'timeout')
        self.assertEqual(calls['n'], 3)
        self.assertEqual(slept, [0.5, 1.0])

    def test_github_retries_capped_at_5(self):
        calls = {'n': 0}

        def fake_gh(args, timeout=10):
            calls['n'] += 1
            return 1, '', 'HTTP 429 Too Many Requests\nRetry-After: 1'

        res = collect_github(
            {'source_id': 'quota-main', 'kind': 'github', 'quota_id': 'quota-main', 'retries': 50},
            run_gh=fake_gh, sleep_fn=lambda _: None, now_fn=lambda: 1796471000, now=NOW,
        )
        self.assertFalse(res['ok'])
        self.assertEqual(calls['n'], 6)


class TestReview33Fixes(unittest.TestCase):
    def test_malformed_sidecar_only_marks_that_source_unknown(self):
        snap = normalize([
            {'source_id': 'ledger-main', 'kind': 'ledger', 'last_success_at': NOW, 'error_code': None, 'data': ['worker-1']},
            {'source_id': 'sc-bad', 'kind': 'sidecar', 'last_success_at': NOW, 'error_code': None, 'data': {'agents': 'not-a-list'}},
        ], NOW)
        srcs = {s['source_id']: s for s in snap['sources']}
        self.assertEqual(srcs['ledger-main']['status'], 'fresh')
        self.assertEqual(srcs['sc-bad']['status'], 'unknown')
        self.assertEqual(srcs['sc-bad']['error_code'], 'invalid')

    def test_workers_host_id_linked_from_hosts(self):
        raw_host = {
            'logical_cpus_1': 2, 'logical_cpus_2': 2,
            'cpu_total_1': 100, 'cpu_idle_1': 50, 'cpu_total_2': 200, 'cpu_idle_2': 100,
            'mem_total_bytes': 1000, 'mem_avail_bytes': 500, 'interval_usec': 1000000,
            'groups': [{'kind': 'worker', 'id': 'worker-1', 'usage_usec_1': 100, 'usage_usec_2': 200, 'mem_current_bytes': 100, 'disappeared': False}],
        }
        host_res = collect_host({'source_id': 'host-a', 'kind': 'host', 'host_id': 'host-a'}, run_ssh=lambda h, a, s, timeout=15: (0, json.dumps(raw_host), ''), now=NOW)
        snap = normalize([{'source_id': 'host-a', 'kind': 'host', 'last_success_at': NOW, 'error_code': None, 'data': host_res['data']}], NOW)
        self.assertEqual(snap['workers'][0]['worker_id'], 'worker-1')
        self.assertEqual(snap['workers'][0]['host_id'], 'host-a')

    def test_logical_cpus_must_be_positive(self):
        with self.assertRaises(SchemaError):
            validate({
                'schema_version': 1, 'generated_at': NOW,
                'sources': [{'source_id': 'host-a', 'kind': 'host', 'status': 'fresh', 'observed_at': NOW, 'last_success_at': NOW, 'error_code': None}],
                'workers': [], 'agents': [], 'github': [], 'costs': [],
                'hosts': [{
                    'host_id': 'host-a', 'logical_cpus': 0, 'cpu_percent': 10.0, 'mem_used_bytes': 100, 'mem_total_bytes': 200, 'mem_percent': 50.0,
                    'groups': [], 'source_id': 'host-a',
                    'metrics_quality': {k: {'status': 'fresh', 'observed_at': NOW, 'error_code': None} for k in ('logical_cpus', 'cpu_percent', 'mem_used_bytes', 'mem_total_bytes', 'mem_percent')},
                }],
            })


if __name__ == '__main__':
    unittest.main()
