# Resource dashboard data contract

Offline Python 3.10+ standard-library implementation of snapshot schema v1,
source freshness, normalization and resource metrics. It does not collect data,
deploy services, render a page, or collect cost data; later work handles those. Offline cost rows can be normalized when supplied.

- `schema.py`: strict validator, bounded fields and duplicate detection.
- `freshness.py`: per-source freshness and expiration.
- `normalize.py`: configured sources and last-success observations to snapshot.
- `metrics.py`: CPU, memory and group coverage pure functions.
- `snapshot.py`: validate then fsync and atomically replace a JSON snapshot.
- `collectors/`: four offline-testable collectors with injectable transports (`ledger.py`, `sidecar.py`, `host.py` + `host_sampler.sh`, `github.py`, `collect.py`).
- `config.example.json`: example collector configuration using fake aliases only.
- `tests/fixtures/`: synthetic observations, `/proc` + `/sys/fs/cgroup` trees, and snapshot examples.

## Running offline tests

Run from the repository root:

```sh
python3 -m unittest discover -s resource-dashboard/tests
```

## Collectors & configuration

Copy `config.example.json` to a path **outside** the repository, then run:

```sh
python3 -m collectors.collect --config /path/to/config.json --output /path/to/snapshot.json
```

Use `worker_aliases` in the config to map ledger/host container names to `worker_id` aliases when they differ.

All external calls (`gh`, `ssh`) are isolated behind injectable transports in `collectors/transport.py` so tests run 100% offline.

## Deployment

待本人授權，見 #35。

A v1 snapshot has `schema_version`, `generated_at`, and `sources`, `workers`,
`agents`, `hosts`, `github`, `costs` arrays. Each configured source has an
independent status, observation and last-success time, and closed error code.
Worker ledger membership and observed presence are separate. Agents are keyed by
sidecar and ID; issue has known, unassigned, and unknown states. Hosts and group
metrics have a quality record per value; unknown metrics are null. GitHub quotas
are keyed by quota alias and bucket. Times are UTC RFC 3339. Unknown versions,
extra fields and duplicate identities are rejected. The normalizer accepts
last-success data with the source record as documented in its module docstring.
Expired source data is omitted; last-success time remains on the source.
