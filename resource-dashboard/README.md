# Resource dashboard data contract

Offline Python 3.10+ standard-library implementation of snapshot schema v1,
source freshness, normalization and resource metrics. Collectors, the `resdash` entry command and the static page in `web/` build on it; cost collection is not implemented (offline cost rows can be normalized when supplied).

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

## 在 Mac 上跑（resdash）

跑一次的 usefulscript，直接用 Mac 現有的權限：`~/.mylinuxpool/ssh_config` 與本機 `gh` 登入。不需要部署、專用鑰或 token。

```sh
resource-dashboard/resdash                # 跑一次，印文字摘要，快照寫到 ~/.cache/resdash/snapshot.json
resource-dashboard/resdash --watch [秒]   # 前景迴圈，預設 60 秒，Ctrl+C 結束
resource-dashboard/resdash --serve        # http://127.0.0.1:8765/ 看 web/ 頁面（可搭配 --watch）
resource-dashboard/resdash --json         # 只輸出快照 JSON
```

零設定：worker 清單讀 MyLinuxPool 的 `POOL_WORKERS`（404 視為空）；ssh 別名照命名規則推導（worker 為 `mlp-<container>`，host 為 `provider` 同名別名）。ssh_config 只解析 `Host` 行的別名，其他欄位一概不讀。對不上的來源標為 unknown。GitHub 額度用目前登入的身分（別名 `default`）。

選用覆寫：`resdash --config <path>`，格式見 `config.example.json`（放在 repo 外）。

採集的 `gh`／`ssh` 呼叫都藏在 `collectors/transport.py` 的可注入 transport 後面，測試完全離線。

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
