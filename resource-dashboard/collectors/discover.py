"""Auto-discovery for Mac usefulscript mode: ssh_config Host aliases + POOL_WORKERS."""
import json
import os
from pathlib import Path

from .ledger import _is_404
from .transport import DEFAULT_SSH_CONFIG, default_run_gh


def parse_ssh_host_aliases(ssh_config_path=DEFAULT_SSH_CONFIG):
    """Parse ONLY `Host` lines from ssh_config to extract concrete host aliases.

    Never reads IdentityFile or any other ssh_config directive.
    """
    aliases = set()
    if not ssh_config_path:
        return aliases
    path = Path(os.path.expanduser(str(ssh_config_path)))
    if not path.exists():
        return aliases

    for raw_line in path.read_text(encoding='utf-8', errors='replace').splitlines():
        line = raw_line.strip()
        if not line or line.startswith('#'):
            continue
        parts = line.split()
        if len(parts) >= 2 and parts[0].lower() == 'host':
            for token in parts[1:]:
                if token.startswith('#'):
                    break
                if '*' not in token and '?' not in token and not token.startswith('!'):
                    aliases.add(token)
    return aliases


def fetch_pool_workers(repo='FATESAIKOU/MyLinuxPool', run_gh=default_run_gh, timeout=10):
    """Fetch POOL_WORKERS entries from GitHub Actions variable. 404 -> []."""
    rc, stdout, stderr = run_gh(['api', f'repos/{repo}/actions/variables/POOL_WORKERS'], timeout=timeout)
    if rc != 0:
        if _is_404(stderr, stdout):
            return []
        return []

    try:
        payload = json.loads(stdout)
        raw_value = payload['value'] if isinstance(payload, dict) and 'value' in payload else payload
        if isinstance(raw_value, str):
            raw_value = json.loads(raw_value)
    except (ValueError, TypeError):
        return []

    if not isinstance(raw_value, list):
        return []
    return [item for item in raw_value if isinstance(item, dict) and isinstance(item.get('container'), str) and item.get('container')]


def build_auto_config(
    ssh_config_path=DEFAULT_SSH_CONFIG,
    repo='FATESAIKOU/MyLinuxPool',
    run_gh=default_run_gh,
    overrides=None,
):
    """Build a collector config from ssh_config Host aliases and POOL_WORKERS, with optional overrides."""
    ssh_aliases = parse_ssh_host_aliases(ssh_config_path)
    workers = fetch_pool_workers(repo=repo, run_gh=run_gh)

    sources = [
        {'source_id': 'ledger', 'kind': 'ledger', 'repo': repo},
        {'source_id': 'github:default', 'kind': 'github', 'quota_id': 'default'},
    ]

    host_workers = {}
    for w in workers:
        container = w['container']
        provider = w.get('provider')
        worker_alias = container if container.startswith('mlp-') else f'mlp-{container}'
        sources.append({
            'source_id': f'sidecar:{container}',
            'kind': 'sidecar',
            'worker_id': container,
            'ssh_target': worker_alias if worker_alias in ssh_aliases else '',
        })
        if isinstance(provider, str) and provider:
            host_workers.setdefault(provider, []).append(container)

    for provider, w_list in host_workers.items():
        sources.append({
            'source_id': f'host:{provider}',
            'kind': 'host',
            'host_id': provider,
            'ssh_target': provider if provider in ssh_aliases else '',
            'workers': w_list,
        })

    cfg = {'sources': sources}
    if isinstance(overrides, dict):
        for k, v in overrides.items():
            if k == 'sources' and isinstance(v, list):
                by_id = {s['source_id']: dict(s) for s in sources}
                for ov in v:
                    if isinstance(ov, dict) and 'source_id' in ov:
                        sid = ov['source_id']
                        if sid in by_id:
                            by_id[sid].update(ov)
                        else:
                            by_id[sid] = dict(ov)
                cfg['sources'] = list(by_id.values())
            else:
                cfg[k] = v
    return cfg
