import { gzipSync, inflateRawSync } from 'node:zlib';

// zip 讀與重寫（DESIGN 第 8 節 PPTX 的 zip 規則；C-131、C-133）。只信中央目錄；每一項都解開核對大小與 CRC。
// 寫出的 zip 只含本次給的項目，本地檔頭與中央目錄一致，沒有 zip64、沒有 data descriptor。
const MAX_ENTRIES = 10000;
const MAX_INFLATED = 1024 ** 3;   // 壓縮法 8 的項目宣告的解開大小合計 ≤1 GB
const UTF8_FLAG = 0x0800;         // general purpose bit 11：名稱是 UTF-8
const utf8 = new TextDecoder('utf-8', { fatal: true });

const fail = message => { throw new Error(message); };
// CRC-32：用 gzip 尾端的 CRC（level 0 不壓縮）。不用 zlib.crc32，它要 Node 22.2 以上，舊版連圖片都開不了。
export function crc32(data) {
  const g = gzipSync(data, { level: 0 });
  return g.readUInt32LE(g.length - 8);
}
// 只把 ASCII 大寫字母轉小寫（重名判斷與查找用；其他字元要逐一相同）。
export const foldAscii = s => s.replace(/[A-Z]+/g, m => m.toLowerCase());

// 項目名：可印的 ASCII；非 ASCII 只在 UTF-8 旗標有設時收（由呼叫端先確認旗標）。沒有 `\`、`#`、開頭的 `/`、`..` 段，`%` 只准 `%20`。
function checkName(name) {
  if (name === '') fail('項目名是空的');
  for (const ch of name) {
    const code = ch.codePointAt(0);
    if (code < 0x20 || (code >= 0x7f && code < 0xa0)) fail('項目名含控制字元');
  }
  if (name.includes('\\')) fail('項目名含反斜線');
  if (name.includes('#')) fail('項目名含 #');
  if (name.startsWith('/')) fail('項目名以 / 開頭');
  if (name.split('/').includes('..')) fail('項目名含 .. 段');
  if (/%(?!20)/.test(name)) fail('項目名的 % 只准是 %20');
}

// 讀 zip：回傳 [{name, method, flags, crc, size, raw（壓縮資料）, data（解開的內容）}]，順序同中央目錄。
export function readZip(bytes) {
  if (bytes.length < 22 || bytes.readUInt32LE(0) !== 0x04034b50) fail('不是 zip（開頭不對；可能是有密碼的 Office 檔）');
  let eocd = -1;
  for (let p = bytes.length - 22; p >= Math.max(0, bytes.length - 22 - 65535); p--) {
    if (bytes.readUInt32LE(p) === 0x06054b50) { eocd = p; break; }
  }
  if (eocd < 0) fail('找不到 zip 結尾記錄');
  const count = bytes.readUInt16LE(eocd + 10);
  const cdSize = bytes.readUInt32LE(eocd + 12);
  const cdOffset = bytes.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) fail('用到 zip64，不收');
  if (count > MAX_ENTRIES) fail('項目超過 10000 項');
  if (cdOffset + cdSize > eocd) fail('中央目錄超出檔案');

  // 第一輪只看中央目錄與本地檔頭（不解壓）：名稱、範圍、宣告大小合計都在解壓之前核對。
  const items = [];
  const names = new Set();
  const ranges = [];
  let inflated = 0;
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    if (p + 46 > eocd || bytes.readUInt32LE(p) !== 0x02014b50) fail('中央目錄格式不對');
    const flags = bytes.readUInt16LE(p + 8);
    const method = bytes.readUInt16LE(p + 10);
    const crc = bytes.readUInt32LE(p + 16);
    const csize = bytes.readUInt32LE(p + 20);
    const usize = bytes.readUInt32LE(p + 24);
    const nlen = bytes.readUInt16LE(p + 28), xlen = bytes.readUInt16LE(p + 30), clen = bytes.readUInt16LE(p + 32);
    const local = bytes.readUInt32LE(p + 42);
    if (p + 46 + nlen + xlen + clen > eocd) fail('中央目錄格式不對');
    if (csize === 0xffffffff || usize === 0xffffffff || local === 0xffffffff) fail('用到 zip64，不收');
    if (flags & 1) fail('項目加密，不收');
    if (method !== 0 && method !== 8) fail('壓縮法不是 0 或 8');
    const nameBytes = bytes.subarray(p + 46, p + 46 + nlen);
    let name;
    if (flags & UTF8_FLAG) {
      try { name = utf8.decode(nameBytes); } catch { fail('項目名不是合法 UTF-8'); }
    } else {
      if (nameBytes.some(b => b >= 0x80)) fail('非 ASCII 的項目名卻沒設 UTF-8 旗標');
      name = nameBytes.toString('latin1');
    }
    checkName(name);
    const key = foldAscii(name);
    if (names.has(key)) fail('項目名重複（含只差大小寫）');
    names.add(key);

    if (local + 30 > cdOffset || bytes.readUInt32LE(local) !== 0x04034b50) fail('本地檔頭格式不對');
    const dataStart = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    const dataEnd = dataStart + csize;
    if (dataEnd > cdOffset) fail('資料範圍超出');
    if (method === 0 && csize !== usize) fail('未壓縮項目的大小不合');
    ranges.push([dataStart, dataEnd]);
    if (method === 8) {
      inflated += usize;
      if (inflated > MAX_INFLATED) fail('解開大小合計超過 1 GB');
    }
    items.push({ name, method, flags, crc, csize, usize, dataStart, dataEnd });
    p += 46 + nlen + xlen + clen;
  }
  ranges.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < ranges.length; i++) if (ranges[i][0] < ranges[i - 1][1]) fail('資料範圍重疊');

  // 第二輪：逐項解開（maxOutputLength 設為宣告大小），核對大小與 CRC。
  return items.map(({ name, method, flags, crc, usize, dataStart, dataEnd }) => {
    const raw = bytes.subarray(dataStart, dataEnd);
    let data;
    if (method === 0) data = raw;
    else {
      try { data = inflateRawSync(raw, { maxOutputLength: Math.max(usize, 1) }); }
      catch { fail('壓縮資料解不開或大小超過宣告'); }
    }
    if (data.length !== usize) fail('解開大小與宣告不符');
    if (crc32(data) !== crc) fail('CRC 不符');
    return { name, method, flags, crc, size: usize, raw, data };
  });
}

// 寫 zip：entries 是 [{name, method, crc, size, data}]，data 是要寫進去的壓縮資料（method 0 就是原文）。
// 名稱含非 ASCII 時設 UTF-8 旗標。沒有 data descriptor、沒有 zip64。
export function writeZip(entries) {
  const parts = [], central = [];
  let offset = 0;
  for (const { name, method, crc, size, data } of entries) {
    const nb = Buffer.from(name, 'utf8');
    const flags = /[^\x00-\x7f]/.test(name) ? UTF8_FLAG : 0;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(flags, 6);
    lh.writeUInt16LE(method, 8); lh.writeUInt16LE(0, 10); lh.writeUInt16LE(0x21, 12);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(size, 22);
    lh.writeUInt16LE(nb.length, 26); lh.writeUInt16LE(0, 28);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(flags, 8);
    ch.writeUInt16LE(method, 10); ch.writeUInt16LE(0, 12); ch.writeUInt16LE(0x21, 14); ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(size, 24); ch.writeUInt16LE(nb.length, 28);
    ch.writeUInt32LE(offset, 42);
    parts.push(lh, nb, data);
    central.push(ch, nb);
    offset += 30 + nb.length + data.length;
  }
  if (entries.length > 0xfffe || offset > 0xfffffffe) fail('zip 太大，寫不下');
  const cd = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, eocd]);
}

