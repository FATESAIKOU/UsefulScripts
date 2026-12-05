# Resource dashboard data contract

Offline Python 3.10+ standard-library implementation of snapshot schema v1,
source freshness, normalization and resource metrics. It does not collect data,
deploy services, render a page, or collect cost data; later work handles those. Offline cost rows can be normalized when supplied.

- `schema.py`: strict validator, bounded fields and duplicate detection.
- `freshness.py`: per-source freshness and expiration.
- `normalize.py`: configured sources and last-success observations to snapshot.
- `metrics.py`: CPU, memory and group coverage pure functions.
- `snapshot.py`: validate then fsync and atomically replace a JSON snapshot.
- `tests/fixtures/`: synthetic observations and snapshot examples.

Run from the repository root:

```sh
python3 -m unittest discover -s resource-dashboard/tests
```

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
