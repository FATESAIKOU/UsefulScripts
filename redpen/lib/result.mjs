import { randomBytes } from 'node:crypto';
import { unlinkSync } from 'node:fs';
import path from 'node:path';
import { holdSync } from './hold.mjs';
import { numberMarks } from '../core/core.js';
import { planShots, buildFeedback } from './desktop-core.mjs';
import { assertOutput, writeOutput, publishOutput, readDraft, saveDraft, markSent, snapshotChanged } from './store.mjs';

const fail = (status, code, message = code) => { throw Object.assign(new Error(message), { status, code }); };
const conflict = code => fail(409, code);
const bad = () => fail(400, 'bad_request');
const isObject = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const length = s => Array.from(s).length;

export function validateMarks(pages, marks) {
  if (!Array.isArray(marks)) bad();
  return marks.map(mark => {
    if (!isObject(mark) || !Number.isInteger(mark.page) || mark.page < 1 || mark.page > pages.length) bad();
    const page = pages[mark.page - 1];
    if (mark.box !== null) {
      if (!Array.isArray(mark.box) || mark.box.length !== 4 || !mark.box.every(Number.isFinite)) bad();
      const [x, y, w, h] = mark.box;
      if (x < 0 || y < 0 || w < 1 || h < 1 || x + w > page.width || y + h > page.height) bad();
    }
    if (mark.itemId !== null && (typeof mark.itemId !== 'string' || !page.items.some(item => item.id === mark.itemId))) bad();
    if (typeof mark.label !== 'string' || length(mark.label) < 1 || length(mark.label) > 40) bad();
    if (typeof mark.comment !== 'string' || length(mark.comment.trim()) < 1 || length(mark.comment.trim()) > 2000) bad();
    if (!['typed', 'phrase'].includes(mark.input)) bad();
    if ('sent' in mark && typeof mark.sent !== 'boolean') bad();
    const result = { page: mark.page, box: mark.box, itemId: mark.itemId, label: mark.label, comment: mark.comment, input: mark.input };
    if ('sent' in mark) result.sent = mark.sent;
    return result;
  });
}

// 本體在發布後才解析：發布後一律先回 published，不驗本體（DESIGN 第 6 節）。
const parseBody = buffer => {
  try { return JSON.parse(buffer.toString('utf8')); } catch { return bad(); }
};
const planIdOf = buffer => {
  try { return JSON.parse(buffer.toString('utf8'))?.planId; } catch { return undefined; }
};

function pngDimensions(data) {
  if (data.length < 33 || !data.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) || data.readUInt32BE(8) !== 13 || data.toString('ascii', 12, 16) !== 'IHDR') bad();
  return [data.readUInt32BE(16), data.readUInt32BE(20)];
}

// 一個檔的送出計畫：編號、切圖、截圖檔名（圈選與 render 共用）。
export function planFile(pages, marks, fileIndex) {
  const numbered = numberMarks(marks);
  const shots = pages.flatMap((page, pi) => planShots(page, numbered.filter(m => m.page === pi + 1)).map((shot, si) => ({ ...shot, page: pi + 1, name: `f${String(fileIndex + 1).padStart(2, '0')}-p${String(pi + 1).padStart(3, '0')}-${String(si + 1).padStart(2, '0')}.png` })));
  return { marks: numbered, shots };
}

// 組 JSON、寫截圖與暫存 JSON、發布；失敗時刪掉這次寫的檔。beforePublish 在改名前同步呼叫。
export function writeResult(output, files, planned, images, beforePublish = () => {}) {
  const feedback = buildFeedback({ dir: output.dir, files: files.map((file, i) => ({ path: file.snap.path, sha256: file.snap.sha256, changed: snapshotChanged(file.snap), kind: file.kind, warnings: file.warnings, pages: file.pages, marks: planned[i].marks, shots: planned[i].shots })) });
  const json = `${JSON.stringify(feedback)}\n`;
  const before = new Set(output.files);
  try {
    for (const [name, data] of images) writeOutput(output, name, data);
    writeOutput(output, 'feedback.json.tmp', json);
    beforePublish();
    publishOutput(output);
  } catch (error) {
    for (const name of output.files) {
      if (before.has(name)) continue;
      try { assertOutput(output); unlinkSync(path.join(output.dir, name)); output.files.delete(name); } catch {}
    }
    throw error;
  }
  return json;
}

export function createResult(files, output, { onPublished = () => {}, onCancel = () => {} } = {}) {
  let plan;
  let published = false;
  const current = () => {
    for (const file of files) if (readDraft(file.draft).rev !== file.draft.rev) conflict('taken_over');
  };
  const writable = () => { if (published) conflict('published'); };
  return {
    draft(index, buffer) {
      writable();
      plan = undefined;
      const file = files[index];
      const input = parseBody(buffer);
      if (!file || !isObject(input) || !Number.isSafeInteger(input.baseRev)) bad();
      const marks = validateMarks(file.pages, input.marks);
      try { return { rev: saveDraft(file.draft, input.baseRev, marks).rev }; }
      catch (error) { if (['taken_over', 'stale_page'].includes(error.code)) conflict(error.code); throw error; }
    },
    plan(buffer) {
      writable();
      const input = parseBody(buffer);
      if (!isObject(input) || !Array.isArray(input.revs) || input.revs.length !== files.length || !input.revs.every(Number.isSafeInteger)) bad();
      current();
      if (files.some((f, i) => f.draft.rev !== input.revs[i])) conflict('stale_page');
      const planned = files.map((file, fi) => {
        const indexes = file.draft.marks.map((m, i) => m.sent ? -1 : i).filter(i => i >= 0);
        return { ...planFile(file.pages, indexes.map(i => file.draft.marks[i]), fi), indexes };
      });
      plan = { planId: randomBytes(24).toString('base64url'), files: planned, images: new Map() };
      return { planId: plan.planId, files: planned.map(({ marks, shots }) => ({ marks, shots })) };
    },
    shot(id, name, data) {
      writable();
      if (!plan || id !== plan.planId) conflict('stale_plan');
      const shot = plan.files.flatMap(f => f.shots).find(s => s.name === name);
      if (!shot) bad();
      const [width, height] = pngDimensions(data);
      if (width !== shot.width || height !== shot.height) bad();
      assertOutput(output);
      plan.images.set(name, data);
    },
    submit(buffer) {
      if (published) {
        if (plan && planIdOf(buffer) === plan.planId) return;
        conflict('published');
      }
      const input = parseBody(buffer);
      if (!isObject(input) || typeof input.planId !== 'string') bad();
      current();
      if (!plan || input.planId !== plan.planId) conflict('stale_plan');
      if (plan.files.some(f => f.shots.some(s => !plan.images.has(s.name)))) conflict('missing_shot');
      const json = writeResult(output, files, plan.files, plan.images, () => { current(); holdSync('checked'); });
      published = true;
      files.forEach((file, i) => {
        if (!plan.files[i].indexes.length) return;
        try { if (!markSent(file.draft, plan.files[i].indexes)) throw new Error('taken over'); }
        catch { console.error('redpen: 無法標記草稿已送出'); }
      });
      onPublished(json);
    },
    cancel() { writable(); onCancel(); },
  };
}
