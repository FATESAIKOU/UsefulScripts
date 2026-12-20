import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const css = readFileSync(join(root, 'app.css'), 'utf8');

// Body text of every `@media <query> { … }` block, with nested braces balanced.
function mediaBodies(source, query) {
  const marker = `@media ${query} {`;
  const bodies = [];
  let at = source.indexOf(marker);
  while (at !== -1) {
    let depth = 1;
    let i = at + marker.length;
    while (depth > 0 && i < source.length) {
      if (source[i] === '{') depth += 1;
      else if (source[i] === '}') depth -= 1;
      i += 1;
    }
    bodies.push(source.slice(at + marker.length, i - 1));
    at = source.indexOf(marker, i);
  }
  return bodies.join('\n');
}

// Body of the first rule whose selector is exactly `selector` (outside media blocks).
function ruleBody(source, selector) {
  const m = source.match(new RegExp(`(^|\\n)${selector.replace(/[.[\]()"=]/g, '\\$&')} \\{([^}]*)\\}`));
  return m ? m[2] : null;
}

const narrow = mediaBodies(css, '(max-width: 699px)');

test('the ≤699px block exists and keeps the stacked layout', () => {
  assert.ok(narrow.length > 0);
  assert.match(narrow, /\.app \{ grid-template-columns: minmax\(0, 1fr\); grid-template-rows: minmax\(0, 1fr\) auto; \}/);
});

test('narrow widths wrap the top bar, the recorder row and the AI header instead of overflowing', () => {
  assert.match(narrow, /\.topbar, \.controls, \.right-head, \.row \{ flex-wrap: wrap; \}/);
  assert.match(narrow, /\.left, \.right, \.topbar, \.recorder, \.right-head, \.core, \.pre-meeting, \.controls, \.field \{[^}]*min-width: 0;[^}]*\}/);
  assert.match(narrow, /max-width: 100%/);
});

test('narrow widths let the three proposal buttons wrap by grid auto-fit', () => {
  assert.match(narrow, /\.modes \{ grid-template-columns: repeat\(auto-fit, minmax\(min\(100%, 8rem\), 1fr\)\); \}/);
});

test('narrow widths let long button and say labels break instead of pushing the row wider', () => {
  assert.match(narrow, /\.btn, \.switch-btn, \.save-btn, \.side-btn, \.link-btn \{ overflow-wrap: anywhere; \}/);
  assert.match(narrow, /\.strip-warn \.say \{ overflow-wrap: anywhere; \}/);
});

test('no narrow-width rule scrolls horizontally or hides overflow on the page', () => {
  assert.equal(/overflow(-x)?\s*:\s*(scroll|hidden|auto)/.test(narrow), false);
  assert.equal(/\b(html|body|main)\b[^{]*\{[^}]*overflow-x/.test(css), false);
});

test('narrow widths keep the font size of the affected elements at 13px or more', () => {
  const sizes = [...narrow.matchAll(/font-size:\s*([\d.]+)(px|rem)/g)].map((m) => (m[2] === 'rem' ? Number(m[1]) * 16 : Number(m[1])));
  for (const px of sizes) assert.ok(px >= 13, `font-size ${px}px`);
});

test('button heights stay at 40px for the AI buttons and the mode buttons (not changed by the narrow block)', () => {
  assert.match(ruleBody(css, '.btn') ?? '', /min-height: 40px/);
  assert.match(ruleBody(css, '.switch-btn') ?? '', /min-height: 40px/);
  assert.match(ruleBody(css, '.mode') ?? '', /min-height: 40px/);
  assert.equal(/min-height/.test(narrow), false, 'the narrow block sets no min-height');
});

test('the wide (1440) layout is unchanged: the two-column grid and the 380px AI column', () => {
  assert.match(css, /\.app \{ display: grid; grid-template-columns: minmax\(0, 1fr\) 380px; height: 100vh; margin: 0; \}/);
  assert.match(ruleBody(css, '.right-head') ?? '', /justify-content: space-between/);
  assert.equal(/flex-wrap/.test(ruleBody(css, '.right-head') ?? ''), false, 'right-head wraps only when narrow');
});

test('colors come from light-dark(), and data-theme can force either palette', () => {
  assert.match(css, /--bg: light-dark\(#f4f5f7, #14161a\);/);
  assert.match(css, /:root\[data-theme="light"\] \{ color-scheme: light; \}/);
  assert.match(css, /:root\[data-theme="dark"\] \{ color-scheme: dark; \}/);
  assert.equal(css.includes('prefers-color-scheme'), false, 'the OS query is replaced by light-dark()');
  for (const name of ['--text', '--accent', '--ok-bg', '--meter-idle', '--on-focus']) {
    assert.match(css, new RegExp(`${name}: light-dark\\(`), name);
  }
});
