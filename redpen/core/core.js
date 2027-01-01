export const CORE_VERSION = 1;
export const PHRASES = Object.freeze(['字太小', '看不懂', '刪掉', '位置怪', '數字不對', '太長']);
const clamp = (v, a, b) => Math.min(Math.max(v, a), b);
const center = b => [b.x + b.w / 2, b.y + b.h / 2];
const inside = (b, x, y) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;
const area = i => i.box.w * i.box.h;
const rect = b => [b.x, b.y, b.w, b.h];
const box = r => ({x:r[0], y:r[1], w:r[2], h:r[3]});
const clipped = (page, b) => {
  const x = clamp(b.x, 0, page.width - 1), y = clamp(b.y, 0, page.height - 1);
  return [x, y, Math.max(Math.min(b.x + b.w, page.width), x + 1) - x,
    Math.max(Math.min(b.y + b.h, page.height), y + 1) - y];
};
export function hitTest(page, x, y, tol = 0) {
  let best = null;
  for (const item of page.items) {
    const b = item.box;
    const dx = Math.max(b.x - x, 0, x - b.x - b.w), dy = Math.max(b.y - y, 0, y - b.y - b.h);
    if (Math.hypot(dx, dy) <= tol && (!best || area(item) <= area(best))) best = item;
  }
  return best;
}
export function parentOf(page, item) { return page.items.find(i => i.id === item.parent) ?? null; }
export function nameOf(item) {
  if (!item) return '這個位置';
  const text = (item.text ?? '').replace(/[\r\n\u2028\u2029]/g, '').trim();
  if (text) {
    const chars = Array.from(text);
    return `「${chars.slice(0, 12).join('')}${chars.length > 12 ? '…' : ''}」`;
  }
  return item.line !== null ? `第 ${item.line} 行` : '這一塊';
}
export function markFromItem(page, item, x, y, unit = 1) {
  const b = item ? {x:item.box.x-6*unit, y:item.box.y-6*unit, w:item.box.w+12*unit, h:item.box.h+12*unit} : {x:x-30*unit, y:y-30*unit, w:60*unit, h:60*unit};
  return {box:clipped(page,b), itemId:item?.id ?? null, label:nameOf(item)};
}
export function markFromArea(page, b) {
  const bounded = box(clipped(page,b));
  const parents = new Set(page.items.map(i => i.parent).filter(x => x !== null));
  const groups = page.items.filter(i => parents.has(i.id) && inside(bounded, i.box.x, i.box.y) && inside(bounded, i.box.x+i.box.w, i.box.y+i.box.h));
  const leaves = page.items.filter(i => !parents.has(i.id) && inside(bounded, ...center(i.box)));
  const largest = xs => xs.reduce((a, i) => !a || area(i) > area(a) ? i : a, null);
  const item = largest(groups) ?? largest(leaves) ?? hitTest(page, ...center(bounded));
  return {box:rect(bounded), itemId:item?.id ?? null, label:nameOf(item) + (!groups.length && leaves.length >= 2 ? `等 ${leaves.length} 個` : '')};
}
export function boundsOf(points) {
  const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
  const x = Math.min(...xs), y = Math.min(...ys);
  return {x, y, w:Math.max(...xs)-x, h:Math.max(...ys)-y};
}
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
export function numberMarks(marks) { return marks.map((m, i) => ({...m, n:i+1})); }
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
function shotBox(shot, r) {
  const kx=shot.width/shot.w, ky=shot.height/shot.h;
  const x=clamp(Math.floor(r[0]*kx),0,shot.width-1), y=clamp(Math.floor((r[1]-shot.y0)*ky),0,shot.height-1);
  const right=Math.max(Math.min(Math.ceil((r[0]+r[2])*kx),shot.width),x+1);
  const bottom=Math.max(Math.min(Math.ceil((r[1]+r[3]-shot.y0)*ky),shot.height),y+1);
  return [x,y,right-x,bottom-y];
}
export function drawShot(ctx, tiles, shot, marks) {
  const ky=shot.height/shot.h;
  for (const t of tiles) if (t.y < shot.y0+shot.h && t.y+t.height > shot.y0) {
    const top=Math.round((t.y-shot.y0)*ky), bottom=Math.round((t.y+t.height-shot.y0)*ky);
    ctx.drawImage(t.image,0,top,shot.width,bottom-top);
  }
  const selected=marks.filter(m=>shot.ns.includes(m.n)).sort((a,b)=>a.n-b.n);
  const u=Math.max(1,shot.width/640), r=10*u, lw=Math.max(1,Math.round(2.5*u));
  ctx.fillStyle='#d9351f';
  for (const m of selected) if (m.box) {
    const [x,y,w,h]=shotBox(shot,m.box), t=Math.min(lw,w,h);
    ctx.fillRect(x,y,w,t);
    ctx.fillRect(x,y+h-t,w,t);
    ctx.fillRect(x,y,t,h);
    ctx.fillRect(x+w-t,y,t,h);
  }
  const dots=[];
  for (const m of selected) {
    const b=m.box && shotBox(shot,m.box);
    const fit=(v,size)=>size<2*r ? size/2 : clamp(v,r,size-r);
    const start=[fit(b ? b[0]-.6*r : r,shot.width),fit(b ? b[1]-.6*r : shot.height-r-4*u,shot.height)];
    let [x,y]=start;
    if (shot.width>=2*r && shot.height>=2*r) {
      const attempts=(Math.floor(shot.width/(2*r))+1)*(Math.floor(shot.height/(2*r))+1);
      let count=0;
      while (dots.some(d=>Math.hypot(d[0]-x,d[1]-y)<2*r) && count++<attempts) {
        x+=2*r;
        if (x>shot.width-r) {
          x=r;
          y+=2*r;
        }
        if (y>shot.height-r) y=r;
      }
      if (dots.some(d=>Math.hypot(d[0]-x,d[1]-y)<2*r)) [x,y]=start;
    }
    dots.push([x,y]);
    ctx.fillStyle='#d9351f';
    ctx.beginPath();
    ctx.arc(x,y,r,0,2*Math.PI);
    ctx.fill();
    ctx.fillStyle='white';
    ctx.font=`700 ${12*u}px sans-serif`;
    ctx.textAlign='center';
    ctx.textBaseline='middle';
    ctx.fillText(String(m.n),x,y);
  }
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
