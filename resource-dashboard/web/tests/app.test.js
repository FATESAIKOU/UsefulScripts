const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

function makeElement(tag, id) {
  const classes = new Set();
  const el = {
    tagName: tag.toUpperCase(),
    id: id || '',
    className: '',
    textContent: '',
    colSpan: 1,
    children: [],
    classList: {
      add(c) { classes.add(c); },
      remove(c) { classes.delete(c); },
      contains(c) { return classes.has(c); }
    },
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    replaceChildren(...nodes) {
      this.children = [...nodes];
    }
  };
  return el;
}

function setupMockDom() {
  const ids = [
    'generated-at',
    'last-fetch-at',
    'alert-banner',
    'sources-body',
    'workers-body',
    'agents-body',
    'hosts-body',
    'github-body',
    'costs-body'
  ];
  const elements = new Map();
  for (const id of ids) {
    elements.set(id, makeElement(id.endsWith('-body') ? 'tbody' : 'div', id));
  }
  const mainEl = makeElement('main', '');

  global.document = {
    addEventListener() {},
    createElement(tag) {
      return makeElement(tag, '');
    },
    getElementById(id) {
      return elements.get(id) || null;
    },
    querySelector(sel) {
      return sel === 'main' ? mainEl : null;
    }
  };

  return { elements, mainEl };
}

test('static guard: web files do not use innerHTML or other HTML injection sinks', () => {
  const webDir = path.resolve(__dirname, '..');
  for (const file of ['index.html', 'app.js', 'render-core.js']) {
    const content = fs.readFileSync(path.join(webDir, file), 'utf8');
    assert.equal(/\b(innerHTML|outerHTML|insertAdjacentHTML|document\.write)\b/.test(content), false, `${file} must not use HTML injection sinks`);
  }
});

test('renderCosts renders schema fields and handles empty or null amount_decimal', () => {
  const { elements } = setupMockDom();
  const app = require('../app.js');

  app.renderCosts([]);
  const emptyBody = elements.get('costs-body');
  assert.equal(emptyBody.children.length, 1);
  assert.equal(emptyBody.children[0].children[0].textContent, '未接');

  app.renderCosts([
    {
      period_start: '2026-12-01T00:00:00Z',
      period_end: '2026-12-05T00:00:00Z',
      currency: 'USD',
      amount_decimal: null,
      estimated: true,
      coverage: 'partial',
      source_id: 'aws-cost'
    }
  ]);
  const body = elements.get('costs-body');
  assert.equal(body.children.length, 1);
  const cells = body.children[0].children.map((c) => c.textContent);
  assert.deepEqual(cells, [
    '2026-12-01T00:00:00Z ~ 2026-12-05T00:00:00Z',
    'USD',
    '未知',
    '是',
    '部分 (partial)',
    'aws-cost'
  ]);
});

test('fetchAndRender clears stale table values on HTTP error and network failure', async () => {
  const { elements, mainEl } = setupMockDom();
  const app = require('../app.js');

  const nowIso = new Date().toISOString();
  global.fetch = async () => ({
    ok: true,
    status: 200,
    async json() {
      return {
        generated_at: nowIso,
        sources: [],
        workers: [],
        agents: [],
        hosts: [],
        github: [],
        costs: [
          {
            period_start: '2026-12-01T00:00:00Z',
            period_end: '2026-12-05T00:00:00Z',
            currency: 'USD',
            amount_decimal: '42.50',
            estimated: false,
            coverage: 'complete',
            source_id: 'billing'
          }
        ]
      };
    }
  });

  await app.fetchAndRender();
  assert.equal(elements.get('alert-banner').classList.contains('hidden'), true);
  assert.equal(elements.get('costs-body').children[0].children[2].textContent, '42.50');
  assert.equal(mainEl.classList.contains('stale-data'), false);

  global.fetch = async () => ({ ok: false, status: 503 });
  await app.fetchAndRender();
  assert.equal(elements.get('alert-banner').classList.contains('hidden'), false);
  assert.equal(mainEl.classList.contains('stale-data'), true);
  assert.match(elements.get('costs-body').children[0].children[0].textContent, /未知（連線中斷/);
  assert.equal(elements.get('generated-at').textContent, '未知（連線中斷）');

  global.fetch = async () => {
    throw new Error('network down');
  };
  await app.fetchAndRender();
  assert.equal(elements.get('alert-banner').classList.contains('hidden'), false);
  assert.match(elements.get('sources-body').children[0].children[0].textContent, /未知（連線中斷/);
});
