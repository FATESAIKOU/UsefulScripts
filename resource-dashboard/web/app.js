(function (root) {
  'use strict';

  const core = (typeof window !== 'undefined' && window.RenderCore)
    ? window.RenderCore
    : require('./render-core.js');
  let timerId = null;

  function makeCell(text, className) {
    const td = document.createElement('td');
    if (className) td.className = className;
    td.textContent = text;
    return td;
  }

  function makeBadge(text, status) {
    const span = document.createElement('span');
    span.className = `badge badge-${status || 'unknown'}`;
    span.textContent = text;
    return span;
  }

  function renderEmptyRow(tbody, colSpan, message) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = colSpan;
    td.textContent = message;
    tr.appendChild(td);
    tbody.replaceChildren(tr);
  }

  function renderSources(sources, nowMs) {
    const tbody = document.getElementById('sources-body');
    if (!Array.isArray(sources) || sources.length === 0) {
      renderEmptyRow(tbody, 6, '無來源資料');
      return;
    }
    const rows = sources.map((src) => {
      const evalResult = core.evaluateSourceStatus(src, nowMs);
      const tr = document.createElement('tr');
      tr.appendChild(makeCell(src.source_id || '—'));
      tr.appendChild(makeCell(src.kind || '—'));

      const statusTd = document.createElement('td');
      statusTd.appendChild(
        makeBadge(core.formatStatusLabel(evalResult.status, evalResult.frontendExpired), evalResult.status)
      );
      tr.appendChild(statusTd);

      tr.appendChild(makeCell(core.formatTimestamp(src.observed_at)));
      tr.appendChild(makeCell(core.formatTimestamp(src.last_success_at)));
      tr.appendChild(makeCell(evalResult.reason || '—'));
      return tr;
    });
    tbody.replaceChildren(...rows);
  }

  function renderWorkers(workers) {
    const tbody = document.getElementById('workers-body');
    if (!Array.isArray(workers) || workers.length === 0) {
      renderEmptyRow(tbody, 5, '無 Worker 資料');
      return;
    }
    const rows = workers.map((w) => {
      const tr = document.createElement('tr');
      tr.appendChild(makeCell(w.worker_id || '—'));
      tr.appendChild(makeCell(core.formatPresence(w.ledger_present)));
      tr.appendChild(makeCell(core.formatPresence(w.observed_present)));
      tr.appendChild(makeCell(w.host_id || '未知'));
      tr.appendChild(makeCell(Array.isArray(w.source_ids) && w.source_ids.length > 0 ? w.source_ids.join(', ') : '—'));
      return tr;
    });
    tbody.replaceChildren(...rows);
  }

  function renderAgents(agents) {
    const tbody = document.getElementById('agents-body');
    if (!Array.isArray(agents) || agents.length === 0) {
      renderEmptyRow(tbody, 5, '無 Agent 資料');
      return;
    }
    const rows = agents.map((a) => {
      const tr = document.createElement('tr');
      tr.appendChild(makeCell(a.sidecar_id || '—'));
      tr.appendChild(makeCell(a.id || '—'));
      tr.appendChild(makeCell(a.role || '未知'));
      tr.appendChild(makeCell(a.state || '—'));
      tr.appendChild(makeCell(core.formatIssue(a.issue, a.issue_status)));
      return tr;
    });
    tbody.replaceChildren(...rows);
  }

  function renderGroupsCell(groups) {
    const td = document.createElement('td');
    if (!Array.isArray(groups) || groups.length === 0) {
      td.textContent = '無群組資料';
      return td;
    }
    const ul = document.createElement('ul');
    ul.className = 'group-list';
    for (const g of groups) {
      const li = document.createElement('li');
      const q = g.metrics_quality || {};
      const cpu = core.formatNumberOrUnknown(g.cpu_percent, q.cpu_percent, '%');
      const memBytes = core.formatBytesOrUnknown(g.mem_bytes, q.mem_bytes);
      const memPct = core.formatNumberOrUnknown(g.mem_percent, q.mem_percent, '%');
      const cov = core.formatCoverage(g.coverage);
      li.textContent = `[${g.kind}] ${g.id}：CPU ${cpu}｜記憶體 ${memBytes} (${memPct})｜覆蓋 ${cov}`;
      ul.appendChild(li);
    }
    td.appendChild(ul);
    return td;
  }

  function renderHosts(hosts) {
    const tbody = document.getElementById('hosts-body');
    if (!Array.isArray(hosts) || hosts.length === 0) {
      renderEmptyRow(tbody, 5, '無主機資料');
      return;
    }
    const rows = hosts.map((h) => {
      const tr = document.createElement('tr');
      const q = h.metrics_quality || {};
      tr.appendChild(makeCell(h.host_id || '—'));
      tr.appendChild(makeCell(core.formatNumberOrUnknown(h.cpu_percent, q.cpu_percent, '%')));

      const memUsed = core.formatBytesOrUnknown(h.mem_used_bytes, q.mem_used_bytes);
      const memTotal = core.formatBytesOrUnknown(h.mem_total_bytes, q.mem_total_bytes);
      tr.appendChild(makeCell(`${memUsed} / ${memTotal}`));
      tr.appendChild(makeCell(core.formatNumberOrUnknown(h.mem_percent, q.mem_percent, '%')));
      tr.appendChild(renderGroupsCell(h.groups));
      return tr;
    });
    tbody.replaceChildren(...rows);
  }

  function renderGithub(github) {
    const tbody = document.getElementById('github-body');
    if (!Array.isArray(github) || github.length === 0) {
      renderEmptyRow(tbody, 6, '無 GitHub Quota 資料');
      return;
    }
    const rows = github.map((g) => {
      const tr = document.createElement('tr');
      tr.appendChild(makeCell(g.quota_id || '—'));
      tr.appendChild(makeCell(g.bucket || '—'));
      tr.appendChild(makeCell(core.formatNumberOrUnknown(g.limit, null, '')));
      tr.appendChild(makeCell(core.formatNumberOrUnknown(g.used, null, '')));
      tr.appendChild(makeCell(core.formatNumberOrUnknown(g.remaining, null, '')));
      tr.appendChild(makeCell(core.formatTimestamp(g.reset_at)));
      return tr;
    });
    tbody.replaceChildren(...rows);
  }

  function renderCosts(costs) {
    const tbody = document.getElementById('costs-body');
    if (!Array.isArray(costs) || costs.length === 0) {
      renderEmptyRow(tbody, 6, '未接');
      return;
    }
    const rows = costs.map((c) => {
      const tr = document.createElement('tr');
      const period = `${core.formatTimestamp(c.period_start)} ~ ${core.formatTimestamp(c.period_end)}`;
      tr.appendChild(makeCell(period));
      tr.appendChild(makeCell(c.currency || '未知'));
      tr.appendChild(makeCell(core.formatCostAmount(c.amount_decimal)));
      tr.appendChild(makeCell(core.formatBooleanOrUnknown(c.estimated)));
      tr.appendChild(makeCell(core.formatCoverageStatus(c.coverage)));
      tr.appendChild(makeCell(c.source_id || '—'));
      return tr;
    });
    tbody.replaceChildren(...rows);
  }

  const TABLE_SPECS = [
    ['sources-body', 6],
    ['workers-body', 5],
    ['agents-body', 5],
    ['hosts-body', 5],
    ['github-body', 6],
    ['costs-body', 6]
  ];

  function markTablesUnknown(reason) {
    const msg = reason || '未知（連線中斷／快照過期）';
    document.getElementById('generated-at').textContent = '未知（連線中斷）';
    const mainEl = document.querySelector('main');
    if (mainEl) mainEl.classList.add('stale-data');
    for (const [id, colSpan] of TABLE_SPECS) {
      const tbody = document.getElementById(id);
      if (tbody) renderEmptyRow(tbody, colSpan, msg);
    }
  }

  function setAlert(visible, text) {
    const banner = document.getElementById('alert-banner');
    if (visible) {
      banner.textContent = text || '連線中斷／快照過期';
      banner.classList.remove('hidden');
    } else {
      banner.classList.add('hidden');
    }
  }

  async function fetchAndRender() {
    const nowMs = Date.now();
    document.getElementById('last-fetch-at').textContent = new Date(nowMs).toISOString();

    try {
      const resp = await fetch('./snapshot.json', { cache: 'no-store' });
      if (!resp.ok) {
        setAlert(true, `連線中斷／快照過期 (HTTP ${resp.status})`);
        markTablesUnknown(`未知（連線中斷 HTTP ${resp.status}）`);
        return;
      }
      const data = await resp.json();
      const mainEl = document.querySelector('main');
      if (mainEl) mainEl.classList.remove('stale-data');
      document.getElementById('generated-at').textContent = core.formatTimestamp(data.generated_at);

      if (core.isSnapshotExpired(data.generated_at, nowMs)) {
        setAlert(true, '連線中斷／快照過期');
      } else {
        setAlert(false);
      }

      renderSources(data.sources, nowMs);
      renderWorkers(data.workers);
      renderAgents(data.agents);
      renderHosts(data.hosts);
      renderGithub(data.github);
      renderCosts(data.costs);
    } catch (_err) {
      setAlert(true, '連線中斷／快照過期');
      markTablesUnknown('未知（連線中斷／快照過期）');
    }
  }

  function scheduleRefresh() {
    if (timerId !== null) {
      clearInterval(timerId);
    }
    const input = document.getElementById('refresh-interval');
    const sec = Math.max(1, Number.parseInt(input.value, 10) || 15);
    input.value = String(sec);
    timerId = setInterval(fetchAndRender, sec * 1000);
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('DOMContentLoaded', () => {
      document.getElementById('refresh-interval').addEventListener('change', scheduleRefresh);
      document.getElementById('refresh-now').addEventListener('click', fetchAndRender);
      fetchAndRender();
      scheduleRefresh();
    });
  }

  if (typeof module === 'object' && module.exports) {
    module.exports = {
      renderCosts,
      fetchAndRender,
      markTablesUnknown
    };
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
