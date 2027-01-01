// #99 PPTX 純函式（C-23 的重寫部分、C-131～C-133、C-139、C-141）：假 zip 在測試裡組，不起任何工具。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkPptx } from '../lib/render/pptx.mjs';
import { readZip } from '../lib/render/zip.mjs';
import { PKG_NS, CT, SLIDE, rels, rel, IMAGE, HYPERLINK, rawZip, pptxEntries, pptxWith, text, entry } from './pptx-fixtures.mjs';

// ---------- C-131：zip 結構 ----------

test('C-131 開頭不是 zip（有密碼的 Office 檔）→ 拒', () => {
  assert.throws(() => checkPptx(Buffer.from('not a zip at all, just text, no PK signature anywhere')), /不是 zip/);
});

test('C-131 加密項目 → 拒', () => {
  assert.throws(() => checkPptx(rawZip(pptxEntries().map((e, i) => (i === 1 ? { ...e, flags: 1 } : e)))), /加密/);
});

test('C-131 壓縮法不是 0 或 8 → 拒', () => {
  assert.throws(() => checkPptx(rawZip(pptxEntries().map((e, i) => (i === 1 ? { ...e, method: 9 } : e)))), /壓縮法/);
});

test('C-131 用到 zip64（結尾記錄佔位）→ 拒；只有 zip64 extra 欄位的不拒', () => {
  assert.throws(() => checkPptx(rawZip(pptxEntries(), { zip64: true })), /zip64/);
  assert.doesNotThrow(() => checkPptx(pptxWith()));
});

test('C-131 超過 10000 項 → 拒', () => {
  const many = Array.from({ length: 10001 }, (_, i) => ({ name: `x/${i}.bin`, data: Buffer.alloc(0) }));
  assert.throws(() => checkPptx(rawZip(many, { count: 10001 })), /10000/);
});

test('C-131 解開大小合計超過 1 GB → 拒（只看宣告大小）', () => {
  const big = [{ name: 'a.bin', method: 8, data: Buffer.from('x'), usize: 700 * 1024 ** 2 }, { name: 'b.bin', method: 8, data: Buffer.from('y'), usize: 700 * 1024 ** 2 }];
  assert.throws(() => checkPptx(pptxWith({ extra: big })), /1 GB|解不開/);
});

test('C-131 CRC 不符 → 拒；大小不符 → 拒', () => {
  assert.throws(() => checkPptx(pptxWith({ extra: [{ name: 'docProps/x.xml', data: Buffer.from('hi'), crc: 123 }] })), /CRC/);
  assert.throws(() => checkPptx(pptxWith({ extra: [{ name: 'docProps/y.xml', data: Buffer.from('hi'), usize: 3 }] })), /大小/);
});

test('C-131 資料範圍重疊 → 拒', () => {
  const first = { name: 'a.bin', data: Buffer.from('aaaa') };
  // b 的本地檔頭指到 a 的同一段資料：名稱與 CRC 都對得上，只剩範圍重疊。
  assert.throws(() => checkPptx(pptxWith({ extra: [first, { name: 'b.bin', data: Buffer.from('aaaa'), localOffset: 0 }] })), /重疊/);
});

test('C-131 重名（ASCII 只差大小寫）→ 拒；非 ASCII 只差大小寫不算重名', () => {
  assert.throws(() => checkPptx(pptxWith({ extra: [{ name: 'ppt/Media/x.png', data: Buffer.from('a') }, { name: 'ppt/media/X.png', data: Buffer.from('b') }] })), /重複/);
});

test('C-131 項目名含控制字元、反斜線、開頭 /、.. 段、% 非 %20 → 拒', () => {
  for (const name of ['a\u0001b.xml', 'a\\b.xml', '/abs.xml', 'ppt/../x.xml', 'a%2Fb.xml', 'a#b.xml']) {
    assert.throws(() => checkPptx(pptxWith({ extra: [{ name, data: Buffer.from('x') }] })), /項目名|不是|%/, name);
  }
});

test('C-131 非 ASCII 卻沒設 UTF-8 旗標 → 拒；有設且合法 UTF-8 → 收（C-139）', () => {
  assert.throws(() => checkPptx(pptxWith({ extra: [{ name: 'ppt/media/圖.png', data: Buffer.from('a'), flags: 0 }] })), /UTF-8 旗標/);
  assert.doesNotThrow(() => checkPptx(pptxWith({ extra: [{ name: 'ppt/media/圖.png', data: Buffer.from('a') }] })));
});

test('C-131 缺 [Content_Types].xml 或 ppt/presentation.xml → 拒', () => {
  const noCt = pptxEntries().filter(e => e.name !== '[Content_Types].xml');
  assert.throws(() => checkPptx(rawZip(noCt)), /Content_Types/);
  const noPres = pptxEntries().filter(e => e.name !== 'ppt/presentation.xml');
  assert.throws(() => checkPptx(rawZip(noPres)), /presentation/);
});

test('C-131 單一關係檔超過 1 MB → 拒', () => {
  const big = Buffer.alloc(1024 * 1024 + 1, 0x20);
  assert.throws(() => checkPptx(pptxWith({ extra: [{ name: 'ppt/_rels/big.xml.rels', data: big }] })), /1 MB/);
});

// ---------- C-132：關係檔只收嚴格格式 ----------

const badRels = [
  ['DOCTYPE', `<!DOCTYPE Relationships><Relationships xmlns="${PKG_NS}"/>`],
  ['註解', `<Relationships xmlns="${PKG_NS}"><!-- x --></Relationships>`],
  ['CDATA', `<Relationships xmlns="${PKG_NS}"><![CDATA[x]]></Relationships>`],
  ['帶前綴的元素', `<Relationships xmlns="${PKG_NS}"><r:Relationship xmlns:r="x" Id="a" Type="b" Target="c"/></Relationships>`],
  ['不認得的屬性', `<Relationships xmlns="${PKG_NS}">${rel('a', 'x', 'media/a.png').replace('/>', ' Foo="1"/>')}</Relationships>`],
  ['重複的屬性', `<Relationships xmlns="${PKG_NS}"><Relationship Id="a" Id="b" Type="x" Target="c"/></Relationships>`],
  ['TargetMode 其他值', `<Relationships xmlns="${PKG_NS}">${rel('a', 'x', 'media/a.png', 'Foo')}</Relationships>`],
  ['Id 含字元集外的字', `<Relationships xmlns="${PKG_NS}"><Relationship Id="a&quot;/&gt;" Type="x" Target="c"/></Relationships>`],
  ['Type 含空白', `<Relationships xmlns="${PKG_NS}"><Relationship Id="a" Type="x y" Target="c"/></Relationships>`],
  ['Internal 的 Target 的 %XX 不合法 UTF-8', `<Relationships xmlns="${PKG_NS}">${rel('a', 'x', 'media/%E9.png')}</Relationships>`],
  ['Target 首尾有空白', `<Relationships xmlns="${PKG_NS}">${rel('a', 'x', ' media/a.png')}</Relationships>`],
  ['Target 含冒號', `<Relationships xmlns="${PKG_NS}">${rel('a', 'x', 'media/a:b.png')}</Relationships>`],
  ['Target 含 &（解碼後）', `<Relationships xmlns="${PKG_NS}">${rel('a', 'x', 'media/a&amp;b.png')}</Relationships>`],
  ['Target 以 // 開頭', `<Relationships xmlns="${PKG_NS}">${rel('a', 'x', '//host/a.png')}</Relationships>`],
  ['Target 跑出套件根', `<Relationships xmlns="${PKG_NS}">${rel('a', 'x', '../../../etc.png')}</Relationships>`],
  ['UTF-16', null],
];
for (const [label, body] of badRels) {
  test(`C-132 關係檔：${label} → 拒`, () => {
    let bytes;
    if (body === null) bytes = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('<Relationships/>', 'utf16le')]);
    else bytes = Buffer.from(body, 'utf8');
    assert.throws(() => checkPptx(rawZip(pptxEntries().map(e => (e.name.endsWith('slide1.xml.rels') ? { ...e, data: bytes } : e)))));
  });
}

// ---------- C-133：soffice 拿到的是重打包的檔 ----------

test('C-133 重打包：本地檔頭名稱不同、有中央目錄沒列的資料、尾端多餘資料 → 輸出只含中央目錄的項目，關係檔改寫，其他內容相同', () => {
  const extra = [{ name: 'docProps/core.xml', data: Buffer.from('<core/>') }];
  const slideRels = rel('rId1', HYPERLINK, 'https://example.com/a?x=1', 'External') + rel('rId2', 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout', '../slideLayouts/slideLayout1.xml');
  const src = rawZip(pptxEntries({ extra, slideRels }), { trailing: Buffer.from('JUNK AFTER EOCD') });
  const { zip, blocked } = checkPptx(src);
  assert.equal(blocked, false);
  const names = readZip(zip).map(e => e.name).sort();
  assert.deepEqual(names, ['[Content_Types].xml', 'docProps/core.xml', 'ppt/presentation.xml', 'ppt/slides/_rels/slide1.xml.rels', 'ppt/slides/slide1.xml']);
  assert.equal(text(zip, 'docProps/core.xml'), '<core/>');
  assert.equal(text(zip, 'ppt/slides/slide1.xml'), SLIDE);
  const out = text(zip, 'ppt/slides/_rels/slide1.xml.rels');
  assert.match(out, /Id="rId1"[^>]*Target="about:blank"[^>]*TargetMode="External"/);
  assert.match(out, /Id="rId2"[^>]*Target="\.\.\/slideLayouts\/slideLayout1\.xml"/);
});

// ---------- C-23：外部關聯換成 about:blank；只有超連結以外的才 blocked ----------

test('C-23 外部關聯（超連結、連結圖片、連結媒體、OLE、遠端範本）→ about:blank；超連結以外才 blocked', () => {
  const base = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/';
  const cases = [
    ['hyperlink', HYPERLINK, false],
    ['image', IMAGE, true],
    ['video', base + 'video', true],
    ['oleObject', base + 'oleObject', true],
    ['attachedTemplate', base + 'attachedTemplate', true],
  ];
  for (const [label, type, blockedExpected] of cases) {
    const slideRels = rel('rIdX', type, 'https://attacker.example/x.png', 'External');
    const { zip, blocked } = checkPptx(pptxWith({ slideRels }));
    assert.equal(blocked, blockedExpected, label);
    assert.doesNotMatch(text(zip, 'ppt/slides/_rels/slide1.xml.rels'), /attacker/, label);
  }
});

test('C-23 單引號、= 前後有空白、External 或 Type 用字元參照寫的變體 → 照樣改寫，沒有原網址', () => {
  const slideRels = `<Relationship Id='rIdA' Type = '${HYPERLINK}' Target = 'https://attacker.example/a' TargetMode='External' />` +
    `<Relationship Id="rIdB" Type="${HYPERLINK.replace('hyperlink', 'hyper&#108;ink')}" Target="https://attacker.example/b" TargetMode="&#69;xternal"/>`;
  const { zip } = checkPptx(pptxWith({ slideRels }));
  const out = text(zip, 'ppt/slides/_rels/slide1.xml.rels');
  assert.doesNotMatch(out, /attacker/);
  assert.equal((out.match(/about:blank/g) ?? []).length, 2);
});

test('C-23 ppaction 跳轉（有無 TargetMode）→ about:blank，不算 blocked', () => {
  const slideRels = rel('rIdP', HYPERLINK, 'ppaction://hlinkshowjump?jump=nextslide') + rel('rIdQ', HYPERLINK, 'ppaction://hlinkshowjump?jump=nextslide', 'External');
  const { zip, blocked } = checkPptx(pptxWith({ slideRels }));
  assert.equal(blocked, false);
  assert.equal((text(zip, 'ppt/slides/_rels/slide1.xml.rels').match(/Target="about:blank"/g) ?? []).length, 2);
});

// ---------- C-139：正常檔要通過 ----------

test('C-139 正常檔通過：縮排與換行的 rels、單引號屬性、成對空 Relationship、內部超連結、%20、docProps、customXml、目錄項目', () => {
  const slideRels = `\n  <Relationship Id='rId1' Type='${HYPERLINK}' Target='slide2.xml'></Relationship>\n  <Relationship Id="rId2" Type="${HYPERLINK}" Target="media/a%20b.png"/>\n`;
  const extra = [
    { name: 'docProps/app.xml', data: Buffer.from('<app/>') },
    { name: 'customXml/item1.xml', data: Buffer.from('<x/>') },
    { name: 'ppt/media/', data: Buffer.alloc(0) },
  ];
  assert.doesNotThrow(() => checkPptx(pptxWith({ extra, slideRels })));
});

test('C-139 沒有任何關係（空的 Relationships）與自閉合的空 Relationships 都通過', () => {
  assert.doesNotThrow(() => checkPptx(pptxWith({ slideRels: '' })));
  const selfClosing = rawZip(pptxEntries().map(e => (e.name.endsWith('.rels') ? { ...e, data: Buffer.from(`<Relationships xmlns="${PKG_NS}"/>`) } : e)));
  assert.doesNotThrow(() => checkPptx(selfClosing));
});

test('C-139 中文媒體名（UTF-8 旗標；rels 用 %XX 與原字兩種寫法）與很大的 stored 媒體通過', () => {
  const name = 'ppt/media/圖片 一.png';
  const slideRels = rel('rId1', IMAGE, '../media/圖片 一.png') + rel('rId2', IMAGE, '../media/%E5%9C%96%E7%89%87%20%E4%B8%80.png');
  const big = Buffer.alloc(3 * 1024 * 1024, 7);
  const { zip, blocked } = checkPptx(pptxWith({ extra: [{ name, data: Buffer.from('png-ish') }, { name: 'ppt/media/big.bin', data: big }], slideRels }));
  assert.equal(blocked, false);
  assert.ok(entry(zip, name));
  assert.equal(entry(zip, 'ppt/media/big.bin').data.length, big.length);
});

test('C-139 data descriptor 與 zip64 extra 欄位（沒有佔位值）→ 通過', () => {
  const extra = [{ name: 'docProps/dd.xml', data: Buffer.from('<dd/>'), flags: 0x08 }];
  assert.doesNotThrow(() => checkPptx(pptxWith({ extra })));
});

test('C-139 只用 # 與 data:image/png 參照的 SVG 圖示：內容不變、沒有 blocked', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><use xlink:href="#a"/><image href="data:image/png;base64,AAAA"/><rect fill="url(#g)"/></svg>';
  const extra = [{ name: 'ppt/media/icon.svg', data: Buffer.from(svg) }];
  const slideRels = rel('rId1', IMAGE, '../media/icon.svg');
  const { zip, blocked } = checkPptx(pptxWith({ extra, slideRels }));
  assert.equal(blocked, false);
  assert.equal(text(zip, 'ppt/media/icon.svg'), svg);
});

// ---------- C-141：SVG 清空 ----------

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Buffer.from('<svg xmlns="x"/>')]);
const dirtySvgs = {
  'href file:///': '<svg xmlns="http://www.w3.org/2000/svg"><image href="file:///etc/passwd"/></svg>',
  'xlink:href 兩側有空白': "<svg xmlns:xlink=\"http://www.w3.org/1999/xlink\"><image xlink:href = 'file:///etc/passwd'/></svg>",
  '外部網址': '<svg xmlns="http://www.w3.org/2000/svg"><image href="http://attacker.example/x.png"/></svg>',
  '相對路徑': '<svg xmlns="http://www.w3.org/2000/svg"><image href="../media/other.png"/></svg>',
  'url(file:…)': '<svg xmlns="http://www.w3.org/2000/svg"><rect style="fill:url(file:///etc/passwd)"/></svg>',
  '外部實體': '<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg xmlns="http://www.w3.org/2000/svg">&x;</svg>',
  'xml-stylesheet': '<?xml-stylesheet href="file:///etc/passwd"?><svg xmlns="http://www.w3.org/2000/svg"/>',
  '@import': '<svg xmlns="http://www.w3.org/2000/svg"><style>@import "http://attacker.example/a.css";</style></svg>',
  '字元參照寫的 href': '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><image xlink:href="&#102;ile:///etc/passwd"/></svg>',
  'data:image/svg+xml': '<svg xmlns="http://www.w3.org/2000/svg"><image href="data:image/svg+xml;base64,PHN2Zy8+"/></svg>',
  '前綴含 - 與 .': '<svg xmlns="http://www.w3.org/2000/svg" xmlns:x-1.a="http://www.w3.org/1999/xlink"><image x-1.a:href="file:///etc/passwd"/></svg>',
};
for (const [label, svg] of Object.entries(dirtySvgs)) {
  test(`C-141 SVG 有外部參照（${label}）→ 清成 0 byte、blocked`, () => {
    const extra = [{ name: 'ppt/media/pic.svg', data: Buffer.from(svg) }];
    const { zip, blocked } = checkPptx(pptxWith({ extra, slideRels: rel('rId1', IMAGE, '../media/pic.svg') }));
    assert.equal(blocked, true);
    assert.equal(entry(zip, 'ppt/media/pic.svg').data.length, 0);
  });
}

test('C-141 UTF-16（有 BOM 與沒 BOM）的 SVG 外部參照 → 清空', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><image href="file:///etc/passwd"/></svg>';
  const withBom = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(svg, 'utf16le')]);
  const noBom = Buffer.from(svg, 'utf16le');
  for (const data of [withBom, noBom]) {
    const { zip, blocked } = checkPptx(pptxWith({ extra: [{ name: 'ppt/media/u.svg', data }], slideRels: rel('rId1', IMAGE, '../media/u.svg') }));
    assert.equal(blocked, true);
    assert.equal(entry(zip, 'ppt/media/u.svg').data.length, 0);
  }
});

test('C-141 檔名 .png、中文名、%XX、字面 %20 指到的 SVG → 照樣清空', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><image href="file:///etc/passwd"/></svg>';
  const cases = [
    { name: 'ppt/media/fake.png', rel: '../media/fake.png' },
    { name: 'ppt/media/圖.svg', rel: '../media/圖.svg' },
    { name: 'ppt/media/圖.svg', rel: '../media/%E5%9C%96.svg' },
    { name: 'ppt/media/a%20b.svg', rel: '../media/a%20b.svg' },
  ];
  for (const { name, rel: target } of cases) {
    const { zip, blocked } = checkPptx(pptxWith({ extra: [{ name, data: Buffer.from(svg) }], slideRels: rel('rId1', IMAGE, target) }));
    assert.equal(blocked, true, name);
    assert.equal(entry(zip, name).data.length, 0, name);
  }
});

test('C-141 沒有外部參照的 SVG（url(#a)、data:image/webp）、PNG（中繼資料有 <svg）、customXml 與投影片裡的 SVG 字樣 → 內容不變、沒有 blocked', () => {
  const clean = '<svg xmlns="http://www.w3.org/2000/svg"><rect style="fill:url(#a)"/><image href="data:image/webp;base64,AAAA"/></svg>';
  const extra = [
    { name: 'ppt/media/clean.svg', data: Buffer.from(clean) },
    { name: 'ppt/media/pic.png', data: PNG },
    { name: 'customXml/item.xml', data: Buffer.from('<x><svg href="file:///etc/passwd"/></x>') },
  ];
  const slideRels = rel('rId1', IMAGE, '../media/clean.svg') + rel('rId2', IMAGE, '../media/pic.png');
  const { zip, blocked } = checkPptx(pptxWith({ extra, slideRels }));
  assert.equal(blocked, false);
  assert.equal(text(zip, 'ppt/media/clean.svg'), clean);
  assert.deepEqual(entry(zip, 'ppt/media/pic.png').data, PNG);
  assert.equal(text(zip, 'customXml/item.xml'), '<x><svg href="file:///etc/passwd"/></x>');
});

// ---------- 設計修正（architect 的 revdesign4）：名稱、Target 解析、SVG 偵測 ----------

test('C-131 非 ASCII 只差大小寫不算重名；ASCII 只差大小寫仍算重名', () => {
  assert.doesNotThrow(() => checkPptx(pptxWith({ extra: [{ name: 'ppt/media/Á.png', data: Buffer.from('a') }, { name: 'ppt/media/á.png', data: Buffer.from('b') }] })));
});

test('C-132 非 ASCII 的 Target 解析後不是 zip 項目名 → 拒；是項目名（含全形符號的寫法）→ 收', () => {
  const bad = rel('rId1', IMAGE, '../media/圖.png');
  assert.throws(() => checkPptx(pptxWith({ slideRels: bad })), /不在套件裡/);
  const bad2 = rel('rId2', HYPERLINK, 'slide／2.xml');
  assert.throws(() => checkPptx(pptxWith({ slideRels: bad2 })));
  const ok = rel('rId3', IMAGE, '../media/圖.png');
  assert.doesNotThrow(() => checkPptx(pptxWith({ extra: [{ name: 'ppt/media/圖.png', data: Buffer.from('a') }], slideRels: ok })));
});

test('C-132 非圖片的 Internal Target 跑出套件根 → 拒（每個 Internal 都解析）', () => {
  assert.throws(() => checkPptx(pptxWith({ slideRels: rel('rId1', HYPERLINK, '../../../../x.xml') })), /跑出套件根/);
});

test('C-141 圖片關係 ASCII 不分大小寫找到項目：Target 寫 PIC.SVG 指到 pic.svg → 清空', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><image href="file:///etc/passwd"/></svg>';
  const { zip, blocked } = checkPptx(pptxWith({ extra: [{ name: 'ppt/media/pic.svg', data: Buffer.from(svg) }], slideRels: rel('rId1', IMAGE, '../media/PIC.SVG') }));
  assert.equal(blocked, true);
  assert.equal(entry(zip, 'ppt/media/pic.svg').data.length, 0);
});

test('C-141 DOCTYPE 自己的 SYSTEM／PUBLIC 不算（一般 SVG 保留）；參數實體指外部算', () => {
  const plain = '<?xml version="1.0"?><!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd"><svg xmlns="http://www.w3.org/2000/svg"/>';
  const { zip, blocked } = checkPptx(pptxWith({ extra: [{ name: 'ppt/media/a.svg', data: Buffer.from(plain) }], slideRels: rel('rId1', IMAGE, '../media/a.svg') }));
  assert.equal(blocked, false);
  assert.equal(text(zip, 'ppt/media/a.svg'), plain);
  const param = '<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY % p SYSTEM "http://attacker.example/p.dtd">%p;]><svg xmlns="http://www.w3.org/2000/svg"/>';
  const r2 = checkPptx(pptxWith({ extra: [{ name: 'ppt/media/b.svg', data: Buffer.from(param) }], slideRels: rel('rId1', IMAGE, '../media/b.svg') }));
  assert.equal(r2.blocked, true);
  assert.equal(entry(r2.zip, 'ppt/media/b.svg').data.length, 0);
});

test('C-141 xml-stylesheet 的 href 與 url( 不加引號但含空白的 file: 參照 → 清空', () => {
  const pi = '<?xml-stylesheet type="text/css" href="file:///etc/passwd"?><svg xmlns="http://www.w3.org/2000/svg"/>';
  const unq = '<svg xmlns="http://www.w3.org/2000/svg"><rect style="fill:url( file:///etc/passwd )"/></svg>';
  for (const [name, svg] of [['pi.svg', pi], ['unq.svg', unq]]) {
    const { zip, blocked } = checkPptx(pptxWith({ extra: [{ name: `ppt/media/${name}`, data: Buffer.from(svg) }], slideRels: rel('rId1', IMAGE, `../media/${name}`) }));
    assert.equal(blocked, true, name);
    assert.equal(entry(zip, `ppt/media/${name}`).data.length, 0, name);
  }
});

test('C-141 前面有超過 8192 字的註解，<svg 在後面，仍判為 SVG → 清空', () => {
  const svg = `<?xml version="1.0"?><!--${'x'.repeat(9000)}--><svg xmlns="http://www.w3.org/2000/svg"><image href="file:///etc/passwd"/></svg>`;
  const { zip, blocked } = checkPptx(pptxWith({ extra: [{ name: 'ppt/media/long.svg', data: Buffer.from(svg) }], slideRels: rel('rId1', IMAGE, '../media/long.svg') }));
  assert.equal(blocked, true);
  assert.equal(entry(zip, 'ppt/media/long.svg').data.length, 0);
});

test('C-141 gzip 開頭的圖（.emz）不處理：內容不變、沒有 blocked', () => {
  const gz = Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x03, 0x01, 0x02]);
  const { zip, blocked } = checkPptx(pptxWith({ extra: [{ name: 'ppt/media/x.emz', data: gz }], slideRels: rel('rId1', IMAGE, '../media/x.emz') }));
  assert.equal(blocked, false);
  assert.deepEqual(entry(zip, 'ppt/media/x.emz').data, gz);
});

test('C-141 UTF-16 LE 帶 BOM 的 SVG 外部參照 → 清空（NUL 拿掉後是 ASCII）', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><image href="file:///etc/passwd"/></svg>';
  const data = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(svg, 'utf16le')]);
  const { zip, blocked } = checkPptx(pptxWith({ extra: [{ name: 'ppt/media/bom.svg', data }], slideRels: rel('rId1', IMAGE, '../media/bom.svg') }));
  assert.equal(blocked, true);
  assert.equal(entry(zip, 'ppt/media/bom.svg').data.length, 0);
});

test('C-131 關係檔合計剛好 10 MB 照收，多 1 byte 就拒（把合計上限拿掉要紅）', () => {
  const total = 10 * 1024 * 1024;
  const head = `<Relationships xmlns="${PKG_NS}">`, tail = '</Relationships>';
  const slideLen = Buffer.byteLength(rels(''), 'utf8');   // 投影片自己的關係檔也算進合計
  const pad = (name, size) => ({ name, data: Buffer.from(head + ' '.repeat(size - head.length - tail.length) + tail) });
  const one = 1024 * 1024;
  const nine = Array.from({ length: 9 }, (_, i) => pad(`ppt/_rels/pad${i}.rels`, one));
  const exact = [...nine, pad('ppt/_rels/last.rels', total - 9 * one - slideLen)];
  assert.doesNotThrow(() => checkPptx(pptxWith({ extra: exact })));
  const over = [...nine, pad('ppt/_rels/last.rels', total - 9 * one - slideLen + 1)];
  assert.throws(() => checkPptx(pptxWith({ extra: over })), /10 MB/);
});
