// 電腦版專用的規則：接回草稿、截圖切法、回饋組裝。手機回覆不用這幾支，所以不放在 core/。
// 純函式，只 import core/core.js 的共用幾何與名稱（core 不 import 這個檔）。
import { clamp, box, inside, center, nameOf, shotBox } from '../core/core.js';

export function rebind(page, marks) {
  return marks.map(mark => {
    if (mark.itemId === null) return {...mark};
    const item = page.items.find(i => i.id === mark.itemId), name = item && nameOf(item);
    const valid = item && mark.box && (inside(box(mark.box), ...center(item.box)) || inside(item.box, ...center(box(mark.box)))) && (mark.label === name || new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}等 [0-9]+ 個$`).test(mark.label));
    return {...mark, itemId:valid ? mark.itemId : null};
  });
}
// 接回整個檔的草稿：超出頁面的框切到頁內，整個在頁外（或切完寬高 <1）改成整頁意見。
// 只動框與 itemId；comment、label、input、sent 不動。回傳新物件，不改傳入的東西。
export function restore(pages, marks) {
  let moved = 0;
  const out = marks.map(mark => {
    const page = pages[mark.page - 1];
    if (!page || mark.box === null) return {...mark};
    const [x, y, w, h] = mark.box;
    if (x >= 0 && y >= 0 && w >= 1 && h >= 1 && x + w <= page.width && y + h <= page.height) return {...mark};
    moved++;
    const left = clamp(Math.floor(x), 0, page.width), right = clamp(Math.ceil(x + w), 0, page.width);
    const top = clamp(Math.floor(y), 0, page.height), bottom = clamp(Math.ceil(y + h), 0, page.height);
    if (right - left < 1 || bottom - top < 1) return {...mark, box:null, itemId:null};
    return {...mark, box:[left, top, right - left, bottom - top]};
  });
  const fixed = out.map(mark => { const page = pages[mark.page - 1]; return page ? rebind(page, [mark])[0] : mark; });
  return {marks:fixed, moved};
}
export function planShots(page, marks) {
  if (!marks.length) return [];
  const W = page.width, H = page.height, s = Math.min(1, 1600/W), hmax = Math.max(1600, W);
  const make = (y0,h,scale,ns) => ({y0,w:W,h,scale,width:Math.max(1,Math.round(W*scale)),height:Math.max(1,Math.round(h*scale)),ns:ns.sort((a,b)=>a-b)});
  if (H <= hmax) return [make(0,H,s,marks.map(m=>m.n))];
  const whole = marks.filter(m => m.box === null);
  let pending = marks.filter(m => m.box !== null).map(m => {
    const top = clamp(Math.floor(m.box[1]), 0, H-1), bottom = Math.max(clamp(Math.ceil(m.box[1]+m.box[3]), 0, H), top+1);
    return {n:m.n, top, bottom};
  }).sort((a,b)=>a.top-b.top || a.n-b.n);
  const shots = [];
  while (pending.length) {
    const b = pending[0], bh = b.bottom-b.top;
    const y0 = bh+400 > hmax ? Math.max(0,b.top-200) : Math.max(0,Math.min(b.top-200,H-hmax));
    const h = bh+400 > hmax ? Math.min(H-y0,bh+400) : hmax;
    const selected = pending.filter(m=>m === b || (m.top>=y0 && m.bottom<=y0+h));
    shots.push(make(y0,h,Math.min(s,1600/h),selected.map(m=>m.n)));
    pending = pending.filter(m=>!selected.includes(m));
  }
  if (whole.length) { const wholeH = H <= 2*hmax ? H : hmax; shots.push(make(0,wholeH,Math.min(s,1600/wholeH),whole.map(m=>m.n))); }
  return shots;
}
export function buildFeedback({dir,files}) {
  return {schema:1,dir,files:files.map(f=>({path:f.path,sha256:f.sha256,changed:f.changed,kind:f.kind,pages:f.pages.length,warnings:[...f.warnings],
    screenshots:f.shots.map(s=>({file:s.name,page:s.page,width:s.width,height:s.height,region:[0,s.y0,s.w,s.h]})),
    comments:f.marks.map(m=>{
      const s=f.shots.find(s=>s.page===m.page && s.ns.includes(m.n));
      const item=f.pages[m.page-1].items.find(i=>i.id===m.itemId), chars=Array.from(item?.text ?? '');
      return {n:m.n,page:m.page,screenshot:s.name,box_px:m.box ? shotBox(s,m.box) : null,element:f.kind==='html' ? item?.id ?? null : null,
        line:f.kind==='text' ? item?.line ?? null : null,pointed_at:m.label,element_text:chars.length ? chars.slice(0,500).join('')+(chars.length>500?'…':'') : null,
        comment:m.comment.trim(),input:m.input};
    })}))};
}
