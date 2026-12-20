import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));

test('manifest is MV3 with only the storage permission; the only network host is optional and ollama.com', () => {
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual([...manifest.permissions].sort(), ['storage']);
  assert.equal(manifest.host_permissions, undefined);
  assert.deepEqual(manifest.optional_host_permissions, ['https://ollama.com/*']);
  assert.equal(manifest.content_scripts, undefined);
  assert.equal(manifest.background.service_worker, 'background.js');
});

test('manifest CSP allows only local scripts and connections to ollama.com', () => {
  assert.equal(
    manifest.content_security_policy?.extension_pages,
    "script-src 'self'; object-src 'self'; connect-src 'self' https://ollama.com",
  );
});

test('manifest has no host_permissions, nativeMessaging, or content_scripts; permissions stay storage only', () => {
  assert.equal(manifest.host_permissions, undefined);
  assert.equal(manifest.nativeMessaging, undefined);
  assert.equal(manifest.permissions.includes('nativeMessaging'), false);
  assert.equal(manifest.content_scripts, undefined);
  assert.deepEqual([...manifest.permissions].sort(), ['storage']);
});

test('manifest points the options page at options.html in a tab', () => {
  assert.deepEqual(manifest.options_ui, { page: 'options.html', open_in_tab: true });
});

function files(dir) {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (f === 'tests') return [];
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

test('no remote code or network calls in the extension sources', () => {
  const aiClient = join(root, 'js', 'ai-client.js');
  for (const f of files(root).filter((p) => /\.(js|html|css)$/.test(p))) {
    const src = readFileSync(f, 'utf8');
    if (f === aiClient) {
      const urls = src.match(/https?:\/\/[^\s'"`)]*/g) ?? [];
      assert.ok(
        urls.every((u) => /^https:\/\/ollama\.com(\/|$)/.test(u)),
        `${f} may reference only https://ollama.com, found: ${urls.join(' ')}`,
      );
      assert.doesNotMatch(src, /XMLHttpRequest|WebSocket|sendBeacon|importScripts/, `${f} must not use network APIs`);
      continue;
    }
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
