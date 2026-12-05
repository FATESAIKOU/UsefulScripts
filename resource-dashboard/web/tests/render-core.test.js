const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../render-core.js');

test('isSnapshotExpired detects fresh vs expired snapshots', () => {
  const now = Date.parse('2026-12-05T03:30:00Z');
  assert.equal(core.isSnapshotExpired('2026-12-05T03:28:00Z', now), false);
  assert.equal(core.isSnapshotExpired('2026-12-05T03:25:00Z', now), false);
  assert.equal(core.isSnapshotExpired('2026-12-05T03:24:59Z', now), true);
  assert.equal(core.isSnapshotExpired(null, now), true);
  assert.equal(core.isSnapshotExpired('not-a-date', now), true);
});

test('evaluateSourceStatus marks fresh source as stale when frontend time exceeds threshold', () => {
  const now = Date.parse('2026-12-05T03:30:00Z');
  const freshSrc = {
    source_id: 's1',
    status: 'fresh',
    observed_at: '2026-12-05T03:28:00Z',
    last_success_at: '2026-12-05T03:28:00Z',
    error_code: null
  };
  assert.deepEqual(core.evaluateSourceStatus(freshSrc, now), {
    status: 'fresh',
    frontendExpired: false,
    reason: null
  });

  const oldFreshSrc = {
    source_id: 's2',
    status: 'fresh',
    observed_at: '2026-12-05T03:20:00Z',
    last_success_at: '2026-12-05T03:20:00Z',
    error_code: null
  };
  assert.deepEqual(core.evaluateSourceStatus(oldFreshSrc, now), {
    status: 'stale',
    frontendExpired: true,
    reason: 'frontend_expired'
  });

  const unknownSrc = {
    source_id: 's3',
    status: 'unknown',
    observed_at: null,
    last_success_at: null,
    error_code: 'timeout'
  };
  assert.deepEqual(core.evaluateSourceStatus(unknownSrc, now), {
    status: 'unknown',
    frontendExpired: false,
    reason: 'timeout'
  });
});

test('formatNumberOrUnknown never renders unknown as 0 and marks stale', () => {
  assert.equal(
    core.formatNumberOrUnknown(null, { status: 'unknown', error_code: 'permission_denied' }, '%'),
    '未知 (permission_denied)'
  );
  assert.equal(
    core.formatNumberOrUnknown(0, { status: 'unknown', error_code: 'parse_error' }, '%'),
    '未知 (parse_error)'
  );
  assert.equal(
    core.formatNumberOrUnknown(0, { status: 'fresh', error_code: null }, '%'),
    '0 %'
  );
  assert.equal(
    core.formatNumberOrUnknown(42.5, { status: 'stale', error_code: 'stale_data' }, '%'),
    '42.5 % [過期]'
  );
});

test('formatBytesOrUnknown formats bytes and respects unknown/stale', () => {
  assert.equal(
    core.formatBytesOrUnknown(null, { status: 'unknown', error_code: 'source_unavailable' }),
    '未知 (source_unavailable)'
  );
  assert.equal(
    core.formatBytesOrUnknown(1024, { status: 'fresh', error_code: null }),
    '1.00 KiB (1024 B)'
  );
  assert.equal(
    core.formatBytesOrUnknown(2048, { status: 'stale', error_code: null }),
    '2.00 KiB (2048 B) [過期]'
  );
});

test('formatIssue separates known, unassigned, and unknown without showing titles', () => {
  assert.equal(core.formatIssue('UsefulScripts#36', 'known'), 'UsefulScripts#36');
  assert.equal(core.formatIssue('org/repo#123 some title', 'known'), 'org/repo#123');
  assert.equal(core.formatIssue('not-an-issue-format title', 'known'), '未知 (unknown)');
  assert.equal(core.formatIssue(null, 'unassigned'), '未指派 (unassigned)');
  assert.equal(core.formatIssue(null, 'unknown'), '未知 (unknown)');
  assert.equal(core.formatIssue(null, 'known'), '未知 (unknown)');
});

test('formatCostAmount, formatBooleanOrUnknown, and formatCoverageStatus', () => {
  assert.equal(core.formatCostAmount('12.34'), '12.34');
  assert.equal(core.formatCostAmount(null), '未知');
  assert.equal(core.formatCostAmount(''), '未知');
  assert.equal(core.formatBooleanOrUnknown(true), '是');
  assert.equal(core.formatBooleanOrUnknown(false), '否');
  assert.equal(core.formatBooleanOrUnknown(null), '未知');
  assert.equal(core.formatCoverageStatus('complete'), '完整 (complete)');
  assert.equal(core.formatCoverageStatus('partial'), '部分 (partial)');
  assert.equal(core.formatCoverageStatus('unknown'), '未知 (unknown)');
});

test('formatCoverage and formatPresence', () => {
  assert.equal(
    core.formatCoverage({ status: 'complete', known_count: 3, expected_count: 3 }),
    '完整 (3/3)'
  );
  assert.equal(
    core.formatCoverage({ status: 'partial', known_count: 2, expected_count: 4 }),
    '部分 (2/4)'
  );
  assert.equal(
    core.formatCoverage({ status: 'unknown', known_count: null, expected_count: 4 }),
    '未知 (?/4)'
  );
  assert.equal(core.formatPresence(true), '有');
  assert.equal(core.formatPresence(false), '無');
  assert.equal(core.formatPresence(null), '未知');
});
