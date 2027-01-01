export const CORE_VERSION = 1;
export const PHRASES = Object.freeze(['字太小', '看不懂', '刪掉', '位置怪', '數字不對', '太長']);
export const clamp = (v, a, b) => Math.min(Math.max(v, a), b);
export const center = b => [b.x + b.w / 2, b.y + b.h / 2];
export const inside = (b, x, y) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;
const area = i => i.box.w * i.box.h;
const rect = b => [b.x, b.y, b.w, b.h];
export const box = r => ({x:r[0], y:r[1], w:r[2], h:r[3]});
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
export function numberMarks(marks) { return marks.map((m, i) => ({...m, n:i+1})); }
export function shotBox(shot, r) {
  const kx=shot.width/shot.w, ky=shot.height/shot.h;
  const x=clamp(Math.floor(r[0]*kx),0,shot.width-1), y=clamp(Math.floor((r[1]-shot.y0)*ky),0,shot.height-1);
  const right=Math.max(Math.min(Math.ceil((r[0]+r[2])*kx),shot.width),x+1);
  const bottom=Math.max(Math.min(Math.ceil((r[1]+r[3]-shot.y0)*ky),shot.height),y+1);
  return [x,y,right-x,bottom-y];
}
export function drawShot(ctx, tiles, shot, marks, unit) {
  const ky=shot.height/shot.h;
  for (const t of tiles) if (t.y < shot.y0+shot.h && t.y+t.height > shot.y0) {
    const top=Math.round((t.y-shot.y0)*ky), bottom=Math.round((t.y+t.height-shot.y0)*ky);
    ctx.drawImage(t.image,0,top,shot.width,bottom-top);
  }
  const selected=marks.filter(m=>shot.ns.includes(m.n)).sort((a,b)=>a.n-b.n);
  // unit：一個螢幕像素等於幾個圖像素；有傳就圓點、編號字、線寬都照它放大，沒傳照圖寬算
  const u=unit ?? Math.max(1,shot.width/640), r=10*u, lw=unit===undefined?Math.max(1,Math.round(2.5*u)):3*unit;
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
