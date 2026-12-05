(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.RenderCore = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DEFAULT_SNAPSHOT_MAX_AGE_MS = 5 * 60 * 1000;
  const DEFAULT_SOURCE_STALE_AGE_MS = 5 * 60 * 1000;

  function parseUtcMs(isoString) {
    if (typeof isoString !== 'string' || !isoString) return null;
    const ms = Date.parse(isoString);
    return Number.isFinite(ms) ? ms : null;
  }

  function isSnapshotExpired(generatedAt, nowMs, maxAgeMs) {
    const threshold = typeof maxAgeMs === 'number' ? maxAgeMs : DEFAULT_SNAPSHOT_MAX_AGE_MS;
    const genMs = parseUtcMs(generatedAt);
    if (genMs === null) return true;
    return (nowMs - genMs) > threshold;
  }

  function evaluateSourceStatus(source, nowMs, staleAgeMs) {
    if (!source || typeof source !== 'object') {
      return { status: 'unknown', frontendExpired: false, reason: 'invalid_source' };
    }
    const baseStatus = source.status || 'unknown';
    if (baseStatus === 'unknown') {
      return {
        status: 'unknown',
        frontendExpired: false,
        reason: source.error_code || 'unknown'
      };
    }

    const threshold = typeof staleAgeMs === 'number' ? staleAgeMs : DEFAULT_SOURCE_STALE_AGE_MS;
    const refMs = parseUtcMs(source.observed_at) ?? parseUtcMs(source.last_success_at);
    if (refMs === null) {
      return { status: 'unknown', frontendExpired: true, reason: source.error_code || 'missing_timestamp' };
    }

    const ageMs = nowMs - refMs;
    if (ageMs > threshold && baseStatus === 'fresh') {
      return { status: 'stale', frontendExpired: true, reason: source.error_code || 'frontend_expired' };
    }

    return {
      status: baseStatus,
      frontendExpired: baseStatus === 'stale' && ageMs > threshold,
      reason: source.error_code || null
    };
  }

  function formatStatusLabel(status, frontendExpired) {
    if (status === 'fresh') return '新鮮 (fresh)';
    if (status === 'stale') return frontendExpired ? '已過期 (stale·前端判定)' : '已過期 (stale)';
    return '未知 (unknown)';
  }

  function formatUnknown(errorCode) {
    return errorCode ? `未知 (${errorCode})` : '未知';
  }

  function formatNumberOrUnknown(value, quality, unit) {
    const suffix = unit ? ` ${unit}` : '';
    if (quality && quality.status === 'unknown') {
      return formatUnknown(quality.error_code);
    }
    if (value === null || value === undefined || typeof value !== 'number' || !Number.isFinite(value)) {
      return formatUnknown(quality ? quality.error_code : null);
    }
    const base = `${value}${suffix}`;
    if (quality && quality.status === 'stale') {
      return `${base} [過期]`;
    }
    return base;
  }

  function formatBytes(bytes) {
    if (bytes === null || bytes === undefined || typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) {
      return null;
    }
    if (bytes < 1024) return `${bytes} B`;
    const units = ['KiB', 'MiB', 'GiB', 'TiB'];
    let val = bytes;
    let idx = -1;
    while (val >= 1024 && idx < units.length - 1) {
      val /= 1024;
      idx += 1;
    }
    return `${val.toFixed(2)} ${units[idx]} (${bytes} B)`;
  }

  function formatBytesOrUnknown(bytes, quality) {
    if (quality && quality.status === 'unknown') {
      return formatUnknown(quality.error_code);
    }
    const formatted = formatBytes(bytes);
    if (formatted === null) {
      return formatUnknown(quality ? quality.error_code : null);
    }
    if (quality && quality.status === 'stale') {
      return `${formatted} [過期]`;
    }
    return formatted;
  }

  function formatPresence(val) {
    if (val === true) return '有';
    if (val === false) return '無';
    return '未知';
  }

  function formatIssue(issue, issueStatus) {
    if (issueStatus === 'unassigned') return '未指派 (unassigned)';
    if (issueStatus === 'unknown') return '未知 (unknown)';
    if (issueStatus === 'known') {
      if (typeof issue !== 'string' || !issue) return '未知 (unknown)';
      const match = issue.match(/^([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)?#\d+)/);
      return match ? match[1] : '未知 (unknown)';
    }
    return '未知 (unknown)';
  }

  function formatCoverage(cov) {
    if (!cov || typeof cov !== 'object') return '未知';
    const known = cov.known_count === null || cov.known_count === undefined ? '?' : String(cov.known_count);
    const expected = cov.expected_count === null || cov.expected_count === undefined ? '?' : String(cov.expected_count);
    if (cov.status === 'complete') return `完整 (${known}/${expected})`;
    if (cov.status === 'partial') return `部分 (${known}/${expected})`;
    return `未知 (${known}/${expected})`;
  }

  function formatTimestamp(isoString) {
    if (!isoString) return '—';
    return String(isoString);
  }

  function formatCostAmount(amountDecimal) {
    if (amountDecimal === null || amountDecimal === undefined || amountDecimal === '') {
      return '未知';
    }
    return String(amountDecimal);
  }

  function formatBooleanOrUnknown(val) {
    if (val === true) return '是';
    if (val === false) return '否';
    return '未知';
  }

  function formatCoverageStatus(status) {
    if (status === 'complete') return '完整 (complete)';
    if (status === 'partial') return '部分 (partial)';
    return '未知 (unknown)';
  }

  return {
    DEFAULT_SNAPSHOT_MAX_AGE_MS,
    DEFAULT_SOURCE_STALE_AGE_MS,
    parseUtcMs,
    isSnapshotExpired,
    evaluateSourceStatus,
    formatStatusLabel,
    formatUnknown,
    formatNumberOrUnknown,
    formatBytes,
    formatBytesOrUnknown,
    formatPresence,
    formatIssue,
    formatCoverage,
    formatTimestamp,
    formatCostAmount,
    formatBooleanOrUnknown,
    formatCoverageStatus
  };
});
