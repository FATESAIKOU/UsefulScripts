import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createResult, validateMarks } from '../lib/result.mjs';
import { reserveOutput, snapshot, openDraft, takeoverDraft, readDraft, cleanupOutput } from '../lib/store.mjs';

const json = value => Buffer.from(JSON.stringify(value));
const mark = { page: 1, box: [0, 0, 1, 1], itemId: null, label: '位置', comment: '意見', input: 'typed' };
const page = { width: 1, height: 1, items: [], tiles: [] };
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aZkAAAAASUVORK5CYII=', 'base64');
function setup() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'redpen-result-test-'));
  const filename = path.join(root, 'x.png');
  writeFileSync(filename, png);
  const snap = snapshot(filename);
  const draft = openDraft(path.join(root, 'state'), snap.realpath, snap.sha256);
  takeoverDraft(draft);
  const output = reserveOutput(path.join(root, 'out'));
  const file = { snap, draft, kind: 'image', warnings: [], pages: [page] };
  let json;
  const result = createResult([file], output, { onPublished: value => { json = value; } });
  return { root, filename, snap, draft, output, file, result, json: () => json, close() { cleanupOutput(output); rmSync(root, { recursive: true, force: true }); } };
}
function error(code) { return error => error.status === 409 && error.code === code; }
test('C-32 invalid mark rejects whole array', () => {
  const invalid = [
    { page: 0 }, { box: [-1, 0, 1, 1] }, { box: [0, 0, Infinity, 1] }, { box: [0, 0, 0.5, 1] },
    { itemId: 'missing' }, { label: 'a'.repeat(41) }, { comment: ' ' }, { comment: 'a'.repeat(2001) },
    { input: 'other' }, { sent: 'true' },
  ];
  for (const partial of invalid) assert.throws(() => validateMarks([page], [mark, { ...mark, ...partial }]), { status: 400 });
  assert.deepEqual(validateMarks([page], [{ ...mark, extra: 'discard' }]), [mark]);
});
test('C-33 C-48 stale plan, invalid image and missing screenshot', () => {
  const x = setup();
  try {
    const rev = x.result.draft(0, json({ baseRev: x.draft.rev, marks: [mark] })).rev;
    const p = x.result.plan(json({ revs: [rev] }));
    assert.throws(() => x.result.shot(p.planId, '../bad.png', png), { status: 400 });
    assert.throws(() => x.result.shot(p.planId, p.files[0].shots[0].name, Buffer.from('bad')), { status: 400 });
    assert.throws(() => x.result.submit(json({ planId: p.planId })), error('missing_shot'));
    x.result.draft(0, json({ baseRev: rev, marks: [mark] }));
    assert.throws(() => x.result.shot(p.planId, p.files[0].shots[0].name, png), error('stale_plan'));
    assert.throws(() => x.result.submit(json({ planId: p.planId })), error('stale_plan'));
  } finally { x.close(); }
});
test('C-38 C-60 C-69 publish changed content, freeze and mark sent', () => {
  const x = setup();
  try {
    const rev = x.result.draft(0, json({ baseRev: x.draft.rev, marks: [mark] })).rev;
    const p = x.result.plan(json({ revs: [rev] }));
    x.result.shot(p.planId, p.files[0].shots[0].name, png);
    writeFileSync(x.filename, 'changed');
    x.result.submit(json({ planId: p.planId }));
    assert.equal(JSON.parse(x.json()).files[0].changed, true);
    assert.equal(readDraft(x.draft).marks[0].sent, true);
    const before = readFileSync(path.join(x.output.dir, 'feedback.json'), 'utf8');
    x.result.submit(json({ planId: p.planId }));
    assert.equal(readFileSync(path.join(x.output.dir, 'feedback.json'), 'utf8'), before);
    assert.throws(() => x.result.plan(json({ revs: [rev] })), error('published'));
    assert.throws(() => x.result.draft(0, json({ baseRev: rev, marks: [] })), error('published'));
    assert.throws(() => x.result.cancel(), error('published'));
  } finally { x.close(); }
});
