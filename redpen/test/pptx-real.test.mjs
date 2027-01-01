// #99 真的 soffice 與 poppler：C-24（隱藏投影片）、C-139 後半（真 soffice 匯出的檔能轉出）、C-57（轉檔器本身的封網）。
// 這台沒有就印「略過」；CI（REDPEN_REQUIRE_ALL=1）缺了就紅。不准用假工具代替這份測試。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkPptx, convertPptx, renderPptx } from '../lib/render/pptx.mjs';
import { readZip, writeZip } from '../lib/render/zip.mjs';
import { crc32 } from 'node:zlib';

const REQUIRE = process.env.REDPEN_REQUIRE_ALL === '1';
const SOFFICE = process.env.REDPEN_SOFFICE || 'soffice';
const have = name => spawnSync('sh', ['-c', `command -v ${name}`]).status === 0;
// 缺工具：CI 紅，本機略過。
function ready(t) {
  const missing = [];
  if (!(SOFFICE.includes('/') ? existsSync(SOFFICE) : have(SOFFICE))) missing.push('soffice');
  for (const name of ['pdftotext', 'pdftoppm']) if (!have(name)) missing.push(name);
  if (missing.length === 0) return true;
  if (REQUIRE) assert.fail(`CI 缺 ${missing.join('、')}（REDPEN_REQUIRE_ALL=1 不准略過）`);
  t.skip(`略過：這台沒有 ${missing.join('、')}`);
  return false;
}

const work = () => mkdtempSync(path.join(tmpdir(), 'redpen-pptx-real-'));
const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const NS = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"';

// 每張投影片一個文字框，內容是 SLIDE<k>TOKEN（之後用來確認第 k 頁是第 k 張）。
function fodp(pages, text = k => `SLIDE${k}TOKEN`) {
  const body = Array.from({ length: pages }, (_, i) => {
    const k = i + 1;
    return `<draw:page draw:name="s${k}"><draw:frame svg:x="1cm" svg:y="1cm" svg:width="20cm" svg:height="3cm"><draw:text-box><text:p>${esc(text(k))}</text:p></draw:text-box></draw:frame></draw:page>`;
  }).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<office:document ${NS} office:version="1.2" office:mimetype="application/vnd.oasis.opendocument.presentation"><office:body><office:presentation>${body}</office:presentation></office:body></office:document>`;
}

// 用真的 soffice 從 fodp 匯出一份 pptx（基底檔）。用全新的設定檔，不碰使用者的。
function baseDeck(dir, xml) {
  const src = path.join(dir, 'deck.fodp');
  writeFileSync(src, xml);
  const profile = path.join(dir, 'base-profile');
  const r = spawnSync(SOFFICE, [`-env:UserInstallation=${pathToFileURL(profile).href}`, '--headless', '--norestore', '--convert-to', 'pptx', '--outdir', dir, src], { timeout: 120000 });
  const out = path.join(dir, 'deck.pptx');
  if (r.status !== 0 || !existsSync(out)) throw new Error('基底檔做不出來');
  return readFileSync(out);
}

// 改寫 zip 的其中一些項目（文字內容）；其他項目原樣。
function editZip(bytes, edits) {
  return writeZip(readZip(bytes).map(e => {
    const data = edits[e.name] ? Buffer.from(edits[e.name](e.data.toString('utf8')), 'utf8') : e.data;
    return { name: e.name, method: 0, crc: crc32(data), size: data.length, data };
  }));
}

// 在第一張投影片加：外部背景圖（p:bg）與 r:link 的圖片，都指到 url。這是 C-57 的連結組。
function withLinkedParts(bytes, url) {
  const slide = 'ppt/slides/slide1.xml', rels = 'ppt/slides/_rels/slide1.xml.rels';
  return editZip(bytes, {
    [slide]: xml => xml
      .replace(/<p:cSld([^>]*)>/, `<p:cSld$1><p:bg><p:bgPr><a:blipFill><a:blip r:embed="rIdBG9"/><a:stretch><a:fillRect/></a:stretch></a:blipFill><a:effectLst/></p:bgPr></p:bg>`)
      .replace('</p:spTree>', `<p:pic><p:nvPicPr><p:cNvPr id="90" name="linked"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:link="rIdLINK9"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="914400" cy="914400"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic></p:spTree>`),
    [rels]: xml => xml.replace('</Relationships>',
      `<Relationship Id="rIdBG9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${esc(url)}" TargetMode="External"/>` +
      `<Relationship Id="rIdLINK9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${esc(url)}" TargetMode="External"/></Relationships>`),
  });
}

// 金絲雀：只聽 loopback，數 TCP 連線與 HTTP 請求。
async function canary() {
  let hits = 0, connections = 0;
  const server = createServer((req, res) => { hits++; res.setHeader('content-type', 'image/png'); res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47])); });
  server.on('connection', () => { connections++; });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${server.address().port}/probe.png`,
    counts: () => ({ hits, connections }),
    close: () => new Promise(r => server.close(r)),
  };
}

// 控制組：不經 checkPptx、不帶防護（全新設定檔、沒有 registrymodifications.xcu）。只為證明金絲雀收得到。
function convertUnprotected(bytes, dir) {
  const input = path.join(dir, 'control.pptx');
  writeFileSync(input, bytes);
  const profile = path.join(dir, 'control-profile');
  spawnSync(SOFFICE, [`-env:UserInstallation=${pathToFileURL(profile).href}`, '--headless', '--norestore', '--convert-to', 'pdf', '--outdir', dir, input], { timeout: 120000 });
  return existsSync(path.join(dir, 'control.pdf'));
}

// ---------- C-24：隱藏投影片 ----------

test('C-24 三張投影片、中間隱藏（show="0"）→ 3 頁，第 k 頁是第 k 張', async t => {
  if (!ready(t)) return;
  const dir = work();
  const base = baseDeck(dir, fodp(3));
  const hidden = editZip(base, { 'ppt/slides/slide2.xml': xml => xml.replace(/<p:sld(\s|>)/, '<p:sld show="0"$1') });
  const out = await renderPptx({ data: hidden }, { workDir: dir });
  assert.equal(out.kind, 'pptx');
  assert.equal(out.pages.length, 3);
  for (const k of [1, 2, 3]) assert.ok(out.pages[k - 1].items.some(i => i.text === `SLIDE${k}TOKEN`), `第 ${k} 頁應有 SLIDE${k}TOKEN`);
});

test('C-24 兩張投影片 → 2 頁', async t => {
  if (!ready(t)) return;
  const dir = work();
  const out = await renderPptx({ data: baseDeck(dir, fodp(2)) }, { workDir: dir });
  assert.equal(out.pages.length, 2);
});

// ---------- C-139 後半：真的 soffice 匯出的檔通過檢查並轉出 ----------

test('C-139 真的 soffice 匯出的 pptx（含中文文字）通過 checkPptx 並轉出，頁數與 ASCII 記號都對', async t => {
  if (!ready(t)) return;
  const dir = work();
  const base = baseDeck(dir, fodp(1, () => 'ROUNDTRIP中文SLIDE1TOKEN'));
  const { zip, blocked } = checkPptx(base);
  assert.equal(blocked, false);
  const out = await renderPptx({ data: zip }, { workDir: dir });
  assert.equal(out.pages.length, 1);
  assert.ok(out.pages[0].items.some(i => i.text.includes('SLIDE1TOKEN')));
});

// ---------- C-57：轉檔器本身（真的 soffice、兩層防護、金絲雀） ----------

test('C-57 (a) 對照組：連結組不經檢查、不帶防護 → 金絲雀有 >0 次；0 次就是金絲雀或連結組壞了，不合併', async t => {
  if (!ready(t)) return;
  const dir = work();
  const can = await canary();
  try {
    const deck = withLinkedParts(baseDeck(dir, fodp(1)), can.url);
    convertUnprotected(deck, dir);
    const c = can.counts();
    assert.ok(c.hits + c.connections > 0, `對照組應該連得到金絲雀，實際 ${JSON.stringify(c)}`);
  } finally { await can.close(); }
});

test('C-57 (b) 第二道單獨：連結組不經檢查、帶防護（convertPptx）→ 金絲雀 0 次', async t => {
  if (!ready(t)) return;
  const dir = work();
  const can = await canary();
  try {
    const deck = withLinkedParts(baseDeck(dir, fodp(1)), can.url);
    await convertPptx(deck, { workDir: dir });
    const c = can.counts();
    assert.equal(c.hits + c.connections, 0, `金絲雀應為 0，實際 ${JSON.stringify(c)}`);
  } finally { await can.close(); }
});

test('C-57 (c) 正式流程（先 checkPptx）→ 金絲雀 0 次、外部關聯改成 about:blank、有 blocked', async t => {
  if (!ready(t)) return;
  const dir = work();
  const can = await canary();
  try {
    const deck = withLinkedParts(baseDeck(dir, fodp(1)), can.url);
    const { zip, blocked } = checkPptx(deck);
    assert.equal(blocked, true);
    const rels = readZip(zip).find(e => e.name === 'ppt/slides/_rels/slide1.xml.rels').data.toString('utf8');
    assert.doesNotMatch(rels, /127\.0\.0\.1/);
    await convertPptx(zip, { workDir: dir });
    const c = can.counts();
    assert.equal(c.hits + c.connections, 0, `金絲雀應為 0，實際 ${JSON.stringify(c)}`);
  } finally { await can.close(); }
});

test('C-57 (d) 轉得出來：(c) 的 PPTX 有 PDF 頁；沒有外部參照的內容也照樣轉出', async t => {
  if (!ready(t)) return;
  const dir = work();
  const can = await canary();
  try {
    const deck = withLinkedParts(baseDeck(dir, fodp(1)), can.url);
    const out = await renderPptx({ data: deck }, { workDir: dir });
    assert.equal(out.pages.length, 1);
    assert.ok(out.warnings.includes('external_blocked'));
  } finally { await can.close(); }
});
