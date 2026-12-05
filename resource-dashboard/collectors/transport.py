"""Injectable transport interfaces and bounded retry helpers."""
import os
import subprocess
import time
import urllib.request
import urllib.error


DEFAULT_SSH_CONFIG = os.path.expanduser('~/.mylinuxpool/ssh_config')


def default_run_gh(args, timeout=10):
    try:
        proc = subprocess.run(
            ['gh', *args],
            capture_output=True,
            text=True,
            timeout=timeout,
            check=False,
        )
        return proc.returncode, proc.stdout, proc.stderr
    except subprocess.TimeoutExpired:
        return 124, '', 'timeout'
    except OSError:
        return 127, '', 'unavailable'


def default_run_ssh(host, argv, stdin='', timeout=15, ssh_config=None):
    cfg = ssh_config if ssh_config is not None else DEFAULT_SSH_CONFIG
    cmd = ['ssh', '-o', 'BatchMode=yes']
    if cfg and os.path.exists(cfg):
        cmd.extend(['-F', cfg])
    cmd.extend([host, *argv])
    try:
        proc = subprocess.run(
            cmd,
            input=stdin,
            capture_output=True,
            text=True,
            timeout=timeout,
            check=False,
        )
        return proc.returncode, proc.stdout, proc.stderr
    except subprocess.TimeoutExpired:
        return 124, '', 'timeout'
    except OSError:
        return 127, '', 'unavailable'


def default_http_get(url, timeout=5):
    try:
        with urllib.request.urlopen(url, timeout=timeout) as resp:
            return resp.status, resp.read().decode('utf-8', errors='replace')
    except urllib.error.HTTPError as exc:
        return exc.code, ''
    except TimeoutError:
        return 408, ''
    except OSError:
        return 503, ''


def classify_rc_error(rc, stderr=''):
    low = (stderr or '').lower()
    if rc == 124 or 'timeout' in low or 'timed out' in low:
        return 'timeout'
    if '403' in low or '401' in low or 'permission denied' in low or 'unauthorized' in low or 'forbidden' in low:
        return 'unauthorized'
    return 'unavailable'


def run_with_retry(fn, retries=1, backoff_base=0.5, sleep_fn=time.sleep):
    """Call fn() -> (ok, result, error_code) with bounded retries on transient errors."""
    last_err = 'unavailable'
    for attempt in range(max(1, retries + 1)):
        ok, result, err = fn()
        if ok:
            return True, result, None
        last_err = err or 'unavailable'
        if last_err in ('invalid', 'unauthorized', 'conflict', 'unsupported'):
            return False, None, last_err
        if attempt < retries:
            sleep_fn(backoff_base * (2 ** attempt))
    return False, None, last_err
