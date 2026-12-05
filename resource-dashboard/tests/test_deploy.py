"""Offline tests for forced-command entries, collector modes, and deploy scripts."""
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

DASH_DIR = Path(__file__).resolve().parents[1]
DEPLOY_DIR = DASH_DIR / 'deploy'
if str(DASH_DIR) not in sys.path:
    sys.path.insert(0, str(DASH_DIR))

from collectors.host import collect_host
from collectors.sidecar import collect_sidecar


class TestHostEntry(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.entry = self.tmp / 'resdash-host-entry'
        shutil.copy(DEPLOY_DIR / 'resdash-host-entry', self.entry)
        self.entry.chmod(0o755)
        self.fake_sampler = self.tmp / 'host_sampler.sh'
        self.fake_sampler.write_text(
            '#!/bin/sh\nprintf "WORKERS=%s|INTERVAL=%s\\n" "$WORKER_CONTAINERS" "$INTERVAL_SEC"\n',
            encoding='utf-8',
        )
        self.fake_sampler.chmod(0o755)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def _run_entry(self, orig_cmd=None, stdin_data=''):
        env = {'PATH': os.environ.get('PATH', '/usr/bin:/bin')}
        if orig_cmd is not None:
            env['SSH_ORIGINAL_COMMAND'] = orig_cmd
        return subprocess.run(
            [str(self.entry)],
            input=stdin_data,
            capture_output=True,
            text=True,
            env=env,
            check=False,
        )

    def test_valid_commands(self):
        res = self._run_entry(None)
        self.assertEqual(res.returncode, 0)
        self.assertEqual(res.stdout.strip(), 'WORKERS=|INTERVAL=1')

        res = self._run_entry('WORKER_CONTAINERS=w-1,w_2.a INTERVAL_SEC=3')
        self.assertEqual(res.returncode, 0)
        self.assertEqual(res.stdout.strip(), 'WORKERS=w-1 w_2.a|INTERVAL=3')

        res = self._run_entry('INTERVAL_SEC=5 WORKER_CONTAINERS=alpha')
        self.assertEqual(res.returncode, 0)
        self.assertEqual(res.stdout.strip(), 'WORKERS=alpha|INTERVAL=5')

    def test_rejects_injections_and_invalid_args(self):
        bad_cmds = [
            'WORKER_CONTAINERS=a;id',
            'WORKER_CONTAINERS=$(id)',
            'WORKER_CONTAINERS=`id`',
            'WORKER_CONTAINERS=a|cat',
            'WORKER_CONTAINERS=a\nINTERVAL_SEC=1',
            ' WORKER_CONTAINERS=a',
            'WORKER_CONTAINERS=a ',
            'WORKER_CONTAINERS=a  INTERVAL_SEC=1',
            'WORKER_CONTAINERS=' + ('a' * 65),
            'WORKER_CONTAINERS=' + ','.join(f'w{i}' for i in range(65)),
            'INTERVAL_SEC=0',
            'INTERVAL_SEC=6',
            'INTERVAL_SEC=abc',
            'FOO=bar',
            'INTERVAL_SEC=1 INTERVAL_SEC=2',
            'WORKER_CONTAINERS=a,',
            'WORKER_CONTAINERS=,a',
            'WORKER_CONTAINERS=-f',
            'WORKER_CONTAINERS=--help',
            'WORKER_CONTAINERS=.hidden',
            'WORKER_CONTAINERS=..',
            'WORKER_CONTAINERS=a*',
        ]
        for cmd in bad_cmds:
            with self.subTest(cmd=cmd):
                res = self._run_entry(cmd)
                self.assertEqual(res.returncode, 2)
                self.assertEqual(res.stdout.strip(), '{"error":"invalid"}')


class TestSidecarEntry(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.entry = self.tmp / 'resdash-sidecar-entry'
        shutil.copy(DEPLOY_DIR / 'resdash-sidecar-entry', self.entry)
        self.entry.chmod(0o755)
        self.bin_dir = self.tmp / 'bin'
        self.bin_dir.mkdir()
        self.fake_curl = self.bin_dir / 'curl'
        self.fake_curl.write_text('#!/bin/sh\nprintf "%s\\n" "$*"\n', encoding='utf-8')
        self.fake_curl.chmod(0o755)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_ignores_input_and_uses_default_port(self):
        env = {
            'PATH': f'{self.bin_dir}:{os.environ.get("PATH", "/usr/bin:/bin")}',
            'SSH_ORIGINAL_COMMAND': '; rm -rf /',
        }
        res = subprocess.run(
            [str(self.entry)],
            input='ignored stdin\n',
            capture_output=True,
            text=True,
            env=env,
            check=False,
        )
        self.assertEqual(res.returncode, 0)
        self.assertEqual(res.stdout.strip(), '-fsS --max-time 5 http://127.0.0.1:8471/agents')

    def test_reads_sidecar_port_file(self):
        (self.tmp / 'sidecar-port').write_text('9123\n', encoding='utf-8')
        env = {'PATH': f'{self.bin_dir}:{os.environ.get("PATH", "/usr/bin:/bin")}'}
        res = subprocess.run([str(self.entry)], capture_output=True, text=True, env=env, check=False)
        self.assertEqual(res.returncode, 0)
        self.assertEqual(res.stdout.strip(), '-fsS --max-time 5 http://127.0.0.1:9123/agents')

        (self.tmp / 'sidecar-port').write_text('70000\n', encoding='utf-8')
        res = subprocess.run([str(self.entry)], capture_output=True, text=True, env=env, check=False)
        self.assertEqual(res.returncode, 2)
        self.assertEqual(res.stdout.strip(), '{"error":"invalid"}')

    def test_rejects_invalid_port_formats(self):
        for bad_file in ['84 71\n', '8471\n9999\n', '0\n', '65536\n', 'abc\n', '000001\n']:
            (self.tmp / 'sidecar-port').write_text(bad_file, encoding='utf-8')
            env = {'PATH': f'{self.bin_dir}:{os.environ.get("PATH", "/usr/bin:/bin")}'}
            res = subprocess.run([str(self.entry)], capture_output=True, text=True, env=env, check=False)
            self.assertEqual(res.returncode, 2, f'failed for file {bad_file!r}')
            self.assertEqual(res.stdout.strip(), '{"error":"invalid"}')

        (self.tmp / 'sidecar-port').unlink(missing_ok=True)
        for bad_env in ['1234@remote.example', '84 71', '0', '65536', 'abc', '']:
            env = {
                'PATH': f'{self.bin_dir}:{os.environ.get("PATH", "/usr/bin:/bin")}',
                'RESDASH_SIDECAR_PORT': bad_env,
            }
            if bad_env == '':
                # Empty env falls back to default 8471
                continue
            res = subprocess.run([str(self.entry)], capture_output=True, text=True, env=env, check=False)
            self.assertEqual(res.returncode, 2, f'failed for env {bad_env!r}')
            self.assertEqual(res.stdout.strip(), '{"error":"invalid"}')


class TestCollectorModes(unittest.TestCase):
    def test_host_entry_and_stdin_modes(self):
        calls = []

        def fake_ssh(host, argv, stdin, timeout=15):
            calls.append((host, argv, stdin))
            return 1, '', 'unavailable'

        collect_host({'source_id': 'h1', 'kind': 'host', 'workers': ['w1', 'w2'], 'interval_sec': 2}, run_ssh=fake_ssh)
        self.assertEqual(calls[0][1], ['INTERVAL_SEC=2 WORKER_CONTAINERS=w1,w2'])
        self.assertEqual(calls[0][2], '')

        calls.clear()
        collect_host({'source_id': 'h1', 'kind': 'host', 'mode': 'stdin', 'workers': ['w1']}, run_ssh=fake_ssh)
        self.assertEqual(calls[0][1][0], 'env')
        self.assertIn('read_proc_stat', calls[0][2])

    def test_sidecar_entry_and_curl_modes(self):
        calls = []

        def fake_ssh(host, argv, stdin, timeout=10):
            calls.append((host, argv, stdin))
            return 0, '{"agents":[]}', ''

        collect_sidecar({'source_id': 's1', 'kind': 'sidecar', 'worker_id': 'w1'}, run_ssh=fake_ssh)
        self.assertEqual(calls[0][1], ['agents'])
        self.assertEqual(calls[0][2], '')

        calls.clear()
        collect_sidecar({'source_id': 's1', 'kind': 'sidecar', 'worker_id': 'w1', 'mode': 'curl', 'port': 9000}, run_ssh=fake_ssh)
        self.assertEqual(calls[0][1], ['curl', '-fsS', 'http://127.0.0.1:9000/agents'])


class TestDeployScripts(unittest.TestCase):
    def setUp(self):
        self.home = Path(tempfile.mkdtemp())

    def tearDown(self):
        shutil.rmtree(self.home, ignore_errors=True)

    def _env(self):
        return {'HOME': str(self.home), 'PATH': os.environ.get('PATH', '/usr/bin:/bin')}

    def test_install_idempotent_and_uninstall_exact(self):
        ssh_dir = self.home / '.ssh'
        ssh_dir.mkdir(mode=0o700)
        auth_keys = ssh_dir / 'authorized_keys'
        original_content = '# existing comment\n\nssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExistingKey user@host\n'
        auth_keys.write_text(original_content, encoding='utf-8')
        auth_keys.chmod(0o600)

        pubkey = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFB resdash-test\n'
        res = subprocess.run(
            [str(DEPLOY_DIR / 'install-entry.sh'), 'host'],
            input=pubkey,
            capture_output=True,
            text=True,
            env=self._env(),
            check=False,
        )
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertTrue((self.home / '.local/lib/resdash/resdash-host-entry').is_file())
        self.assertTrue((self.home / '.local/lib/resdash/host_sampler.sh').is_file())

        after_install = auth_keys.read_text(encoding='utf-8')
        self.assertTrue(after_install.startswith(original_content))
        lines = after_install.splitlines()
        self.assertEqual(len(lines), 4)
        self.assertTrue(lines[-1].startswith(f'restrict,command="{self.home}/.local/lib/resdash/resdash-host-entry" '))
        self.assertTrue(lines[-1].endswith(' resdash-collector'))

        # Idempotent second install
        res2 = subprocess.run(
            [str(DEPLOY_DIR / 'install-entry.sh'), 'host'],
            input=pubkey,
            capture_output=True,
            text=True,
            env=self._env(),
            check=False,
        )
        self.assertEqual(res2.returncode, 0, res2.stderr)
        self.assertEqual(auth_keys.read_text(encoding='utf-8'), after_install)

        # Uninstall restores byte-for-byte original authorized_keys and removes lib dir
        res3 = subprocess.run(
            [str(DEPLOY_DIR / 'uninstall-entry.sh')],
            capture_output=True,
            text=True,
            env=self._env(),
            check=False,
        )
        self.assertEqual(res3.returncode, 0, res3.stderr)
        self.assertEqual(auth_keys.read_text(encoding='utf-8'), original_content)
        self.assertFalse((self.home / '.local/lib/resdash').exists())

    def test_install_rejects_bad_keys(self):
        for bad in ['', 'ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABgQC\n', 'ssh-ed25519 AAAA\nssh-ed25519 BBBB\n']:
            res = subprocess.run(
                [str(DEPLOY_DIR / 'install-entry.sh'), 'sidecar'],
                input=bad,
                capture_output=True,
                text=True,
                env=self._env(),
                check=False,
            )
            self.assertNotEqual(res.returncode, 0)

    def test_gen_key_and_set_gh_token(self):
        res = subprocess.run([str(DEPLOY_DIR / 'gen-key.sh')], capture_output=True, text=True, env=self._env(), check=False)
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertTrue(res.stdout.startswith('ssh-ed25519 '))
        self.assertNotIn('PRIVATE KEY', res.stdout)

        priv = self.home / '.config/resdash/id_resdash'
        self.assertEqual(stat.S_IMODE(priv.stat().st_mode), 0o600)
        priv_bytes = priv.read_bytes()

        res2 = subprocess.run([str(DEPLOY_DIR / 'gen-key.sh')], capture_output=True, text=True, env=self._env(), check=False)
        self.assertEqual(res2.returncode, 0)
        self.assertEqual(priv.read_bytes(), priv_bytes)
        self.assertEqual(res2.stdout, res.stdout)

        tok_res = subprocess.run(
            [str(DEPLOY_DIR / 'set-gh-token.sh')],
            input='ghp_test_token_123\n',
            capture_output=True,
            text=True,
            env=self._env(),
            check=False,
        )
        self.assertEqual(tok_res.returncode, 0, tok_res.stderr)
        self.assertEqual(tok_res.stdout, '')
        tok_file = self.home / '.config/resdash/gh_token'
        self.assertEqual(stat.S_IMODE(tok_file.stat().st_mode), 0o600)
        self.assertEqual(tok_file.read_text(encoding='utf-8').strip(), 'ghp_test_token_123')

    def test_install_no_trailing_newline_empty_and_crlf(self):
        ssh_dir = self.home / '.ssh'
        ssh_dir.mkdir(mode=0o700)
        auth_keys = ssh_dir / 'authorized_keys'
        pubkey = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFB resdash-test\n'

        # 1. No trailing newline is rejected
        no_nl = b'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFB user@host'
        auth_keys.write_bytes(no_nl)
        res = subprocess.run(
            [str(DEPLOY_DIR / 'install-entry.sh'), 'host'],
            input=pubkey, capture_output=True, text=True, env=self._env(), check=False,
        )
        self.assertNotEqual(res.returncode, 0)
        self.assertEqual(auth_keys.read_bytes(), no_nl)

        # 2. Empty file
        auth_keys.write_bytes(b'')
        res = subprocess.run(
            [str(DEPLOY_DIR / 'install-entry.sh'), 'host'],
            input=pubkey, capture_output=True, text=True, env=self._env(), check=False,
        )
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertEqual(len(auth_keys.read_text(encoding='utf-8').splitlines()), 1)
        res_u = subprocess.run([str(DEPLOY_DIR / 'uninstall-entry.sh')], capture_output=True, text=True, env=self._env(), check=False)
        self.assertEqual(res_u.returncode, 0, res_u.stderr)
        self.assertEqual(auth_keys.read_bytes(), b'')

        # 3. CRLF file
        crlf_orig = b'# comment\r\nssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJC user@host\r\n'
        auth_keys.write_bytes(crlf_orig)
        res = subprocess.run(
            [str(DEPLOY_DIR / 'install-entry.sh'), 'sidecar'],
            input=pubkey, capture_output=True, text=True, env=self._env(), check=False,
        )
        self.assertEqual(res.returncode, 0, res.stderr)
        res_u = subprocess.run([str(DEPLOY_DIR / 'uninstall-entry.sh')], capture_output=True, text=True, env=self._env(), check=False)
        self.assertEqual(res_u.returncode, 0, res_u.stderr)
        self.assertEqual(auth_keys.read_bytes(), crlf_orig)

    def test_uninstall_keeps_non_resdash_collector_comment_and_no_newline(self):
        ssh_dir = self.home / '.ssh'
        ssh_dir.mkdir(mode=0o700)
        auth_keys = ssh_dir / 'authorized_keys'
        other_line = b'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFB resdash-collector'
        auth_keys.write_bytes(other_line)
        res_u = subprocess.run([str(DEPLOY_DIR / 'uninstall-entry.sh')], capture_output=True, text=True, env=self._env(), check=False)
        self.assertEqual(res_u.returncode, 0, res_u.stderr)
        self.assertEqual(auth_keys.read_bytes(), other_line)

    def test_install_and_uninstall_symlink(self):
        ssh_dir = self.home / '.ssh'
        ssh_dir.mkdir(mode=0o700)
        real_file = self.home / 'real_authorized_keys'
        real_file.write_text('# real\n', encoding='utf-8')
        real_file.chmod(0o600)
        auth_keys = ssh_dir / 'authorized_keys'
        auth_keys.symlink_to(real_file)

        pubkey = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFB resdash-test\n'
        res = subprocess.run(
            [str(DEPLOY_DIR / 'install-entry.sh'), 'host'],
            input=pubkey, capture_output=True, text=True, env=self._env(), check=False,
        )
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertTrue(auth_keys.is_symlink())
        self.assertEqual(len(real_file.read_text(encoding='utf-8').splitlines()), 2)

        res_u = subprocess.run([str(DEPLOY_DIR / 'uninstall-entry.sh')], capture_output=True, text=True, env=self._env(), check=False)
        self.assertEqual(res_u.returncode, 0, res_u.stderr)
        self.assertTrue(auth_keys.is_symlink())
        self.assertEqual(real_file.read_text(encoding='utf-8'), '# real\n')

    def test_install_concurrent(self):
        pubkey = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFB resdash-test\n'
        p1 = subprocess.Popen([str(DEPLOY_DIR / 'install-entry.sh'), 'host'], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=self._env())
        p2 = subprocess.Popen([str(DEPLOY_DIR / 'install-entry.sh'), 'host'], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=self._env())
        out1, err1 = p1.communicate(pubkey)
        out2, err2 = p2.communicate(pubkey)
        self.assertEqual(p1.returncode, 0, err1)
        self.assertEqual(p2.returncode, 0, err2)
        lines = (self.home / '.ssh/authorized_keys').read_text(encoding='utf-8').splitlines()
        self.assertEqual(len(lines), 1)

    def test_install_bad_key_leaves_no_lib_files(self):
        res = subprocess.run(
            [str(DEPLOY_DIR / 'install-entry.sh'), 'host'],
            input='ssh-rsa AAAA\n', capture_output=True, text=True, env=self._env(), check=False,
        )
        self.assertNotEqual(res.returncode, 0)
        self.assertFalse((self.home / '.local/lib/resdash').exists())

    def test_install_rejects_existing_unrestricted_key(self):
        ssh_dir = self.home / '.ssh'
        ssh_dir.mkdir(mode=0o700)
        auth_keys = ssh_dir / 'authorized_keys'
        blob = 'AAAAC3NzaC1lZDI1NTE5AAAAIEFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFB'
        orig = f'ssh-ed25519 {blob} test resdash-collector\n'
        auth_keys.write_text(orig, encoding='utf-8')
        res = subprocess.run(
            [str(DEPLOY_DIR / 'install-entry.sh'), 'host'],
            input=f'ssh-ed25519 {blob} resdash-test\n',
            capture_output=True, text=True, env=self._env(), check=False,
        )
        self.assertNotEqual(res.returncode, 0)
        self.assertEqual(auth_keys.read_text(encoding='utf-8'), orig)

    def test_install_rejects_unsafe_home_and_fake_blob(self):
        pubkey = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFB resdash-test\n'
        for bad_home in ['/tmp/$(touch)', '/tmp/`id`', '/tmp/a b', '/tmp/a\\b']:
            env = {'HOME': bad_home, 'PATH': os.environ.get('PATH', '/usr/bin:/bin')}
            res = subprocess.run(
                [str(DEPLOY_DIR / 'install-entry.sh'), 'host'],
                input=pubkey, capture_output=True, text=True, env=env, check=False,
            )
            self.assertNotEqual(res.returncode, 0, f'should reject HOME={bad_home!r}')

        import base64
        fake_blob = base64.b64encode(b'X' * 51).decode('ascii')
        res = subprocess.run(
            [str(DEPLOY_DIR / 'install-entry.sh'), 'host'],
            input=f'ssh-ed25519 {fake_blob} fake\n',
            capture_output=True, text=True, env=self._env(), check=False,
        )
        self.assertNotEqual(res.returncode, 0)

    def test_install_and_uninstall_interleaved(self):
        pubkey = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFB resdash-test\n'
        p1 = subprocess.Popen([str(DEPLOY_DIR / 'install-entry.sh'), 'host'], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=self._env())
        p2 = subprocess.Popen([str(DEPLOY_DIR / 'uninstall-entry.sh')], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=self._env())
        _, err1 = p1.communicate(pubkey)
        _, err2 = p2.communicate()
        self.assertEqual(p1.returncode, 0, err1)
        self.assertEqual(p2.returncode, 0, err2)
        auth_keys = self.home / '.ssh/authorized_keys'
        has_entry = auth_keys.exists() and 'resdash-collector' in auth_keys.read_text(encoding='utf-8')
        has_lib = (self.home / '.local/lib/resdash/resdash-host-entry').exists()
        self.assertEqual(has_entry, has_lib)
