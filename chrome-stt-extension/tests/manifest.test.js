import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));

test('manifest is MV3 with exactly the three permissions and no network access', () => {
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual([...manifest.permissions].sort(), ['desktopCapture', 'storage', 'tabCapture']);
  assert.equal(manifest.host_permissions, undefined);
  assert.equal(manifest.optional_host_permissions, undefined);
  assert.equal(manifest.content_scripts, undefined);
  assert.equal(manifest.background.service_worker, 'background.js');
});

function files(dir) {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (f === 'tests') return [];
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

test('no remote code or network calls in the extension sources', () => {
  for (const f of files(root).filter((p) => /\.(js|html|css)$/.test(p))) {
    const src = readFileSync(f, 'utf8');
    assert.doesNotMatch(src, /https?:\/\//, `${f} must not reference remote URLs`);
    assert.doesNotMatch(src, /\bfetch\(|XMLHttpRequest|WebSocket|sendBeacon|importScripts/, `${f} must not use network APIs`);
  }
});

test('app.html loads only local scripts', () => {
  const html = readFileSync(join(root, 'app.html'), 'utf8');
  const srcs = [...html.matchAll(/<script[^>]*\ssrc="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(srcs, ['js/app.js']);
  assert.doesNotMatch(html, /<script(?![^>]*\ssrc=)/, 'no inline scripts');
});
