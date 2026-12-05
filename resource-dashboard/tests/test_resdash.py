"""Offline tests: ssh_config auto-discovery, POOL_WORKERS, and resdash CLI parsing."""
import importlib.machinery
import importlib.util
import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from collectors.collect import collect_once
from collectors.discover import build_auto_config, fetch_pool_workers, parse_ssh_host_aliases

_loader = importlib.machinery.SourceFileLoader('resdash_cli', str(ROOT / 'resdash'))
_spec = importlib.util.spec_from_loader('resdash_cli', _loader)
resdash = importlib.util.module_from_spec(_spec)
_loader.exec_module(resdash)

FAKE_SSH_CONFIG = """# fake
Host mlp-alpha
    HostName 192.0.2.1
    IdentityFile /nonexistent/SECRET_KEY_PATH
Host fake-host-1 mlp-beta
    User nobody
Host *
    ServerAliveInterval 30
Host !bad mlp-wild*
Host mlp-delta short
"""
FAKE_WORKERS = [
    {'container': 'alpha', 'provider': 'fake-host-1'},
    {'container': 'beta', 'provider': 'fake-host-1'},
    {'container': 'gamma', 'provider': 'fake-host-2'},
    {'container': 'mlp-delta', 'provider': 'fake-host-1'},
]


def fake_gh(workers, rc=0, stderr=''):
    def run(args, timeout=10):
        if rc:
            return rc, '', stderr
        return 0, json.dumps({'name': 'POOL_WORKERS', 'value': json.dumps(workers)}), ''
    return run


class DiscoverTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.cfg_path = Path(self.tmp.name) / 'ssh_config'
        self.cfg_path.write_text(FAKE_SSH_CONFIG)

    def tearDown(self):
        self.tmp.cleanup()

    def test_only_host_lines_parsed(self):
        aliases = parse_ssh_host_aliases(self.cfg_path)
        self.assertEqual(aliases, {'mlp-alpha', 'fake-host-1', 'mlp-beta', 'mlp-delta', 'short'})
        self.assertNotIn('/nonexistent/SECRET_KEY_PATH', aliases)

    def test_missing_ssh_config_is_empty(self):
        self.assertEqual(parse_ssh_host_aliases(Path(self.tmp.name) / 'none'), set())

    def test_pool_workers_404_is_empty(self):
        self.assertEqual(fetch_pool_workers(run_gh=fake_gh([], rc=1, stderr='HTTP 404: Not Found')), [])

    def test_auto_config_derivation(self):
        cfg = build_auto_config(self.cfg_path, run_gh=fake_gh(FAKE_WORKERS))
        by = {s['source_id']: s for s in cfg['sources']}
        self.assertEqual(by['sidecar:alpha']['ssh_target'], 'mlp-alpha')
        self.assertEqual(by['sidecar:beta']['ssh_target'], 'mlp-beta')
        self.assertEqual(by['sidecar:gamma']['ssh_target'], '')
        self.assertEqual(by['host:fake-host-1']['ssh_target'], 'fake-host-1')
        self.assertEqual(by['host:fake-host-1']['workers'], ['alpha', 'beta', 'mlp-delta'])
        self.assertEqual(by['sidecar:mlp-delta']['ssh_target'], 'mlp-delta')
        self.assertEqual(by['host:fake-host-2']['ssh_target'], '')
        self.assertEqual(by['github:default']['quota_id'], 'default')
        self.assertIn('ledger', by)

    def test_overrides_merge(self):
        cfg = build_auto_config(self.cfg_path, run_gh=fake_gh(FAKE_WORKERS),
                                overrides={'sources': [{'source_id': 'sidecar:gamma', 'ssh_target': 'custom'}],
                                           'snapshot_path': '/x'})
        by = {s['source_id']: s for s in cfg['sources']}
        self.assertEqual(by['sidecar:gamma']['ssh_target'], 'custom')
        self.assertEqual(cfg['snapshot_path'], '/x')

    def test_unmapped_targets_become_unknown_offline(self):
        cfg = build_auto_config(self.cfg_path, run_gh=fake_gh(FAKE_WORKERS))
        calls = []

        def run_ssh(host, argv, stdin='', timeout=15, ssh_config=None):
            calls.append(host)
            return 1, '', 'unavailable'

        def run_gh(args, timeout=10):
            return 1, '', 'unavailable'

        snap, _ = collect_once(cfg, run_gh=run_gh, run_ssh=run_ssh, sleep_fn=lambda s: None)
        self.assertNotIn('', calls)
        self.assertNotIn('gamma', calls)
        status = {s['source_id']: s['status'] for s in snap['sources']}
        self.assertEqual(status['sidecar:gamma'], 'unknown')
        self.assertEqual(status['host:fake-host-2'], 'unknown')


class CliTest(unittest.TestCase):
    def test_defaults(self):
        a = resdash.parse_args([])
        self.assertIsNone(a.watch)
        self.assertFalse(a.serve)
        self.assertFalse(a.json)
        self.assertEqual(a.port, 8765)

    def test_watch_default_and_value(self):
        self.assertEqual(resdash.parse_args(['--watch']).watch, 60)
        self.assertEqual(resdash.parse_args(['--watch', '5']).watch, 5)

    def test_serve_json_combo(self):
        a = resdash.parse_args(['--serve', '--watch', '30', '--json'])
        self.assertTrue(a.serve and a.json)
        self.assertEqual(a.watch, 30)

    def test_bad_args_exit(self):
        for argv in (['--watch', '0'], ['--watch', 'x'], ['--bogus']):
            with self.assertRaises(SystemExit):
                resdash.parse_args(argv)

    def test_summary_and_snapshot_path(self):
        snap = {'generated_at': 'T', 'sources': [{'source_id': 's', 'status': 'fresh'}],
                'workers': [{}], 'agents': [{}, {}],
                'hosts': [{'host_id': 'h', 'cpu_percent': 12.5, 'mem_used_bytes': 1048576 * 5, 'mem_total_bytes': 1048576 * 10}],
                'github': [{'quota_id': 'default', 'bucket': 'core', 'remaining': 4000, 'limit': 5000}]}
        out = resdash.format_summary(snap)
        for needle in ('s:fresh', 'Workers: 1 | Agents: 2', 'CPU 12.5%', '5/10 MiB', '4000/5000'):
            self.assertIn(needle, out)
        self.assertTrue(str(resdash.DEFAULT_SNAPSHOT_PATH).endswith('.cache/resdash/snapshot.json'))
        self.assertTrue(resdash.WEB_DIR.is_dir())


class HostQuotingTest(unittest.TestCase):
    def test_multi_worker_env_value_is_quoted_for_remote_shell(self):
        import shlex
        from collectors.host import collect_host
        seen = {}

        def run_ssh(host, argv, stdin='', timeout=15, ssh_config=None):
            seen['argv'] = argv
            return 1, '', 'x'

        collect_host({'source_id': 'host:h', 'host_id': 'h', 'ssh_target': 't', 'workers': ['a-1', 'b-2', 'c-3']}, run_ssh=run_ssh)
        # ssh joins argv with spaces; the remote shell must see one env assignment.
        remote = shlex.split(' '.join(seen['argv']))
        self.assertIn('WORKER_CONTAINERS=a-1 b-2 c-3', remote)
        self.assertEqual(remote[-2:], ['sh', '-s'])


class FirstRunTest(unittest.TestCase):
    def test_creates_missing_cache_dir_with_0700(self):
        import os
        import stat
        from unittest import mock
        with tempfile.TemporaryDirectory() as home:
            gh = fake_gh([])
            with mock.patch.dict(os.environ, {'HOME': home}), \
                 mock.patch.object(resdash, 'collect_once', lambda cfg, state=None: collect_once(
                     cfg, state=state, run_gh=lambda a, timeout=10: (1, '', 'unavailable'),
                     run_ssh=lambda *a, **k: (1, '', 'unavailable'), sleep_fn=lambda s: None)), \
                 mock.patch.object(resdash, 'build_auto_config', lambda overrides=None: build_auto_config(
                     Path(home) / 'none', run_gh=gh, overrides=overrides)):
                d = Path(home) / '.cache' / 'resdash'
                self.assertFalse(d.exists())
                snap, _, out = resdash.run_collection()
                self.assertEqual(out, d / 'snapshot.json')
                self.assertTrue(out.is_file())
                self.assertEqual(stat.S_IMODE(d.stat().st_mode), 0o700)


if __name__ == '__main__':
    unittest.main()
