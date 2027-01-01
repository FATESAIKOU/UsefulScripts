import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as core from '../core/core.js';
import * as desk from '../lib/desktop-core.mjs';
const c = {...core, ...desk};

const item = (id, x, y, w, h, text = id, parent = null, line = null) => ({id, box:{x,y,w,h}, text, parent, line});
const page = (width = 100, height = 100, items = []) => ({width, height, items});
const mark = (box, label = '標記', itemId = null) => ({page:1, box, itemId, label, comment:' 意見 ', input:'typed'});
const file = (p, marks, shots, kind = 'html') => ({path:'/sample', sha256:'0'.repeat(64), changed:false, kind, warnings:[], pages:[p], marks, shots:shots.map((s,i)=>({...s,name:`shot${i}`,page:1}))});
const output = (p, marks, kind = 'html') => c.buildFeedback({dir:'/out',files:[file(p,marks,c.planShots(p,marks),kind)]}).files[0];

test('C-35 重新編號且不改原物件', () => {
  const original = [mark(null), mark([1,2,3,4]), mark(null)];
  const copy = structuredClone(original);
  const numbered = c.numberMarks(original);
  assert.deepEqual(numbered.map(m=>m.n), [1,2,3]);
  assert.deepEqual(original, copy);
  numbered.splice(1,1);
  numbered[1].comment = '改';
  assert.deepEqual(c.numberMarks(numbered).map(m=>m.n), [1,2]);
});

test('C-36 C-39 固定種子四邊、窗內與分配', () => {
  let seed = 12345;
  const rand = () => ((seed=(seed*1664525+1013904223)>>>0)/2**32);
  let cut = false;
  for (const [W,H] of [[100,9000],[4000,800],[1,1],[70,12000],[1600,1600]]) {
    const p = page(W,H);
    const boxes = [[0,0,Math.min(W,.2),Math.min(H,.2)],[0,H-1,W,1]];
    for (let i=0; i<40; i++) {
      const x = rand()*W;
      const y = rand()*H;
      boxes.push([x,y,Math.max(.001,rand()*Math.min(W-x,100)),Math.max(.001,rand()*Math.min(H-y,300))]);
    }
    boxes.push([...boxes[0]]);
    const marks = c.numberMarks(boxes.map(b=>mark(b)));
    const shots = c.planShots(p,marks);
    const out = c.buildFeedback({dir:'/out',files:[file(p,marks,shots)]}).files[0];
    assert.deepEqual(shots.flatMap(s=>s.ns).sort((a,b)=>a-b),marks.map(m=>m.n));
    for (const [i,cm] of out.comments.entries()) {
      const s = shots.find(s=>s.ns.includes(cm.n));
      const [x,y,w,h] = cm.box_px;
      const b = boxes[i];
      cut ||= s.y0>0;
      assert.ok(s.y0>=0 && s.y0+s.h<=H && Math.max(s.width,s.height)<=1600);
      assert.ok(b[1]>=s.y0 && b[1]+b[3]<=s.y0+s.h);
      assert.ok(x>=0 && y>=0 && w>=1 && h>=1 && x+w<=s.width && y+h<=s.height);
      assert.ok(Math.abs(x*s.w/s.width-b[0])<=s.w/s.width+1e-8);
      assert.ok(Math.abs(s.y0+y*s.h/s.height-b[1])<=s.h/s.height+1e-8);
      if (b[2]>=1) assert.ok(Math.abs((x+w)*s.w/s.width-b[0]-b[2])<=s.w/s.width+1e-8);
      if (b[3]>=1) assert.ok(Math.abs(s.y0+(y+h)*s.h/s.height-b[1]-b[3])<=s.h/s.height+1e-8);
    }
  }
  assert.ok(cut);
  const exact = c.numberMarks([mark([1.2,2.3,3.4,4.5])]);
  assert.deepEqual(output(page(),exact).comments[0].box_px,[1,2,4,5]);
  assert.equal(output(page(),c.numberMarks([mark(null)])).comments[0].box_px,null);
});

test('C-37 元素及行號僅適用相應檔型', () => {
  const p = page(100,100,[item('x',1,1,5,5,'😀'.repeat(501),null,7)]);
  const m = c.numberMarks([mark([1,1,5,5],'標記','x')]);
  for (const kind of ['html','text','pdf','image','pptx']) {
    const x = output(p,m,kind).comments[0];
    assert.equal(x.element,kind==='html'?'x':null);
    assert.equal(x.line,kind==='text'?7:null);
    assert.equal(Array.from(x.element_text).length,501);
  }
});

test('C-39 巨框、排序及異常值仍結束', () => {
  const p = page(500,10000);
  const m = c.numberMarks([mark([1,2,3,4]),mark([2,20,3,4]),mark([0,9000,5,5]),mark(null)]);
  const s = c.planShots(p,m);
  assert.deepEqual(s.map(x=>x.ns),[[1,2],[3],[4]]);
  assert.equal(s[2].h,1600);   // 整頁意見的頁高 10000 > 2·hmax：只附最上面一段（C-126）
  const giant = c.planShots(p,c.numberMarks([mark([0,500,10,8000])]));
  assert.ok(giant[0].height<=1600 && giant[0].y0<=500 && giant[0].y0+giant[0].h>=8500);
  const bad = c.planShots(p,c.numberMarks([mark([0,NaN,1,1])]));
  assert.deepEqual(bad[0].ns,[1]);
  const fractional = c.planShots(page(100,10000),c.numberMarks([mark([0,2300.2,1,1400.1])]));
  assert.deepEqual([fractional[0].y0,fractional[0].h],[2100,1801]);
  const wide = c.planShots(page(3000,10000),c.numberMarks([mark([0,2500,1,1]),mark(null)]));
  assert.equal(wide[0].h,3000);
  assert.equal(wide[1].scale,1600/3000);
  const unordered = c.numberMarks([mark([0,500,1,1]),mark([0,400,1,1])]);
  assert.deepEqual(c.planShots(page(100,5000),unordered)[0].ns,[1,2]);
});

test('C-126 H > hmax 的頁有整頁意見：H ≤ 2·hmax 整頁縮圖（scale 1600/H）；更長只附最上面一段（h=hmax、scale=s）', () => {
  const cases = [[500,3200,3200,1600/3200],[500,3201,1600,1],[2560,5120,5120,1600/5120],[2560,5121,2560,1600/2560],[3000,6000,6000,1600/6000],[3000,6001,3000,1600/3000]];
  for (const [W,H,h,scale] of cases) {
    const shots = c.planShots(page(W,H), c.numberMarks([mark(null)]));
    assert.equal(shots.length, 1, `${W}×${H} 只有一張`);
    assert.equal(shots[0].y0, 0, `${W}×${H} 從頂端`);
    assert.equal(shots[0].h, h, `${W}×${H} 的 h`);
    assert.ok(Math.abs(shots[0].scale - scale) < 1e-9, `${W}×${H} 的 scale 是 ${shots[0].scale}`);
    assert.deepEqual(shots[0].ns, [1]);
  }
});

test('C-126 長頁的整頁意見排在最後，框的截圖在前', () => {
  const shots = c.planShots(page(500,4000), c.numberMarks([mark(null), mark([0,100,10,10])]));
  assert.deepEqual(shots.at(-1).ns, [1]);
  assert.equal(shots.at(-1).h, 1600);
  assert.deepEqual(shots[0].ns, [2]);
});

test('C-41 模組純度、短語及固定向量', () => {
  const source = readFileSync(new URL('../core/core.js',import.meta.url),'utf8');
  assert.doesNotMatch(source,/\bimport\b|\bdocument\b|\bwindow\b|\bDate\b|Math\.random/);
  assert.deepEqual(c.PHRASES,['字太小','看不懂','刪掉','位置怪','數字不對','太長']);
  // 兩個向量檔各只用自己的模組跑：core/vectors.json 只用 core.js，lib/desktop-vectors.json 只用 desktop-core.mjs（不合併，放錯檔就紅）
  for (const v of JSON.parse(readFileSync(new URL('../core/vectors.json',import.meta.url)))) {
    assert.equal(typeof core[v.fn], 'function', `core/vectors.json ${v.name}：core.js 沒有 ${v.fn}`);
    assert.deepEqual(core[v.fn](...v.args),v.out,v.name);
  }
  for (const v of JSON.parse(readFileSync(new URL('../lib/desktop-vectors.json',import.meta.url)))) {
    assert.equal(typeof desk[v.fn], 'function', `lib/desktop-vectors.json ${v.name}：desktop-core.mjs 沒有 ${v.fn}`);
    assert.deepEqual(desk[v.fn](...v.args),v.out,v.name);
  }
});

function recording() {
  const calls = [];
  const ctx = new Proxy({}, {
    set(target,key,value) { calls.push(['set',key,value]); target[key]=value; return true; },
    get(target,key) { return (...args)=>calls.push([key,...args]); }
  });
  return {ctx,calls};
}

test('C-36 C-58 切過的分塊、框、顏色和數字', () => {
  const {ctx,calls} = recording();
  const shot = {y0:100,w:640,h:1600,scale:.5,width:640,height:800,ns:[1,2]};
  const marks = [{...mark([100,300,30,40]),n:1},{...mark(null),n:2},{...mark([5,5,5,5]),n:3}];
  c.drawShot(ctx,[{image:'A',y:0,height:801},{image:'B',y:801,height:1000}],shot,marks);
  assert.deepEqual(calls,[
    ['drawImage','A',0,-50,640,401], ['drawImage','B',0,351,640,500],
    ['set','fillStyle','#d9351f'], ['fillRect',100,100,30,3], ['fillRect',100,117,30,3],
    ['fillRect',100,100,3,20], ['fillRect',127,100,3,20],
    ['set','fillStyle','#d9351f'], ['beginPath'], ['arc',94,94,10,0,2*Math.PI], ['fill'],
    ['set','fillStyle','white'], ['set','font','700 12px sans-serif'], ['set','textAlign','center'], ['set','textBaseline','middle'], ['fillText','1',94,94],
    ['set','fillStyle','#d9351f'], ['beginPath'], ['arc',10,786,10,0,2*Math.PI], ['fill'],
    ['set','fillStyle','white'], ['set','font','700 12px sans-serif'], ['set','textAlign','center'], ['set','textBaseline','middle'], ['fillText','2',10,786]
  ]);
});

test('C-58 圓點避撞、邊界、滿位及微小圖片', () => {
  const {ctx,calls} = recording();
  const marks = c.numberMarks(Array.from({length:6},()=>mark([29,29,1,1]))).reverse();
  c.drawShot(ctx,[],{y0:0,w:60,h:40,scale:1,width:60,height:40,ns:[1,2,3,4,5,6]},marks);
  const arcs = calls.filter(x=>x[0]==='arc').map(x=>x.slice(1,3));
  assert.deepEqual(arcs,[[23,23],[43,23],[23,23],[23,23],[23,23],[23,23]]);
  assert.deepEqual(calls.filter(x=>x[0]==='fillText').map(x=>x[1]),['1','2','3','4','5','6']);
  const tiny = c.numberMarks([mark([0,0,1,1]),mark([0,0,1,1])]);
  const ts = c.planShots(page(1,1),tiny)[0];
  assert.doesNotThrow(()=>c.drawShot(ctx,[],ts,tiny));
  assert.deepEqual(ts.ns,[1,2]);
});

test('C-42 命中與框選向量', () => {
  const vectors = JSON.parse(readFileSync(new URL('../core/vectors.json',import.meta.url)));
  for (const v of vectors.filter(v=>['hitTest','parentOf','nameOf','markFromItem','markFromArea'].includes(v.fn))) {
    assert.deepEqual(c[v.fn](...v.args),v.out,v.name);
  }
});

test('C-52 接回向量', () => {
  const vectors = JSON.parse(readFileSync(new URL('../lib/desktop-vectors.json',import.meta.url)));
  for (const v of vectors.filter(v=>v.fn==='rebind')) {
    assert.deepEqual(c[v.fn](...v.args),v.out,v.name);
  }
});

test('C-36 同編號先碰到不同頁截圖時選同頁', () => {
  const m = {...mark([2,3,4,5]), page:2, n:1};
  const shot = {y0:0,w:100,h:100,scale:1,width:100,height:100,ns:[1]};
  const f = {...file(page(),[m],[]),pages:[page(),page()],shots:[{...shot,name:'other',page:1},{...shot,name:'right',page:2}]};
  const result = c.buildFeedback({dir:'/out',files:[f]});
  assert.equal(result.files[0].comments[0].screenshot,'right');
});

test('C-58 圓點靠邊時收進圖片', () => {
  const {ctx,calls} = recording();
  c.drawShot(ctx,[],{y0:0,w:100,h:100,scale:1,width:100,height:100,ns:[1]},[{...mark([0,0,1,1]),n:1}]);
  assert.deepEqual(calls.find(x=>x[0]==='arc').slice(1,3),[10,10]);
});

test('C-128 接回規則：元素中心在框內、或框中心在元素內（任一）就保留；兩個方向各由一條向量守住', () => {
  const vectors = JSON.parse(readFileSync(new URL('../lib/desktop-vectors.json', import.meta.url)));
  const named = ['C-128 元素比框大：元素中心不在框內、框中心在元素內 → 保留（新規則）', 'C-128 反方向：框比元素大、元素中心在框內 → 保留（現行規則）'];
  for (const name of named) {
    const v = vectors.find(x => x.name === name);
    assert.ok(v, `向量要存在：${name}`);
    assert.deepEqual(c.rebind(...v.args), v.out, name);
  }
});

test('C-200 core 不提供電腦版專用的函式；它們在 lib/desktop-core.mjs', () => {
  for (const name of ['rebind', 'restore', 'planShots', 'buildFeedback']) {
    assert.equal(core[name], undefined, `core 不該有 ${name}`);
    assert.equal(typeof desk[name], 'function', `lib/desktop-core.mjs 要有 ${name}`);
  }
});

test('C-201 整頁意見（box:null）的起點照 unit；unit 是 null 當沒給（紅框不消失）', () => {
  const shot = {y0:0,w:640,h:400,scale:1,width:640,height:400,ns:[1]};
  const whole = c.numberMarks([mark(null)]);
  const scaled = recording();
  c.drawShot(scaled.ctx,[],shot,whole,2);
  assert.deepEqual(scaled.calls.filter(x=>x[0]==='arc').map(x=>x.slice(1,4)),[[20,372,20]], '起點：x＝2×10、y＝H−2×10−4×2');
  const plain = recording();
  c.drawShot(plain.ctx,[],shot,whole);
  assert.deepEqual(plain.calls.filter(x=>x[0]==='arc').map(x=>x.slice(1,4)),[[10,386,10]]);
  const nulled = recording();
  c.drawShot(nulled.ctx,[],shot,c.numberMarks([mark([100,100,50,40])]),null);
  const given = recording();
  c.drawShot(given.ctx,[],shot,c.numberMarks([mark([100,100,50,40])]));
  assert.deepEqual(nulled.calls, given.calls, 'unit 為 null 與沒傳一樣');
  assert.deepEqual(nulled.calls.filter(x=>x[0]==='fillRect').map(x=>[x[3],x[4]]), [[50,3],[50,3],[3,40],[3,40]], '四邊線寬 3、不是 0');
});

test('C-201 drawShot 的 unit：有傳圓點半徑 10×unit、編號字 12×unit、線寬 3×unit；沒傳照舊（圖寬 640 時半徑 10、線寬 3）', () => {
  const shot = {y0:0,w:640,h:400,scale:1,width:640,height:400,ns:[1]};
  const marks = c.numberMarks([mark([100,100,50,40])]);
  const scaled = recording();
  c.drawShot(scaled.ctx,[],shot,marks,2);
  assert.deepEqual(scaled.calls.filter(x=>x[0]==='arc').map(x=>x.slice(1,4)),[[88,88,20]]);
  assert.deepEqual(scaled.calls.filter(x=>x[1]==='font'),[['set','font','700 24px sans-serif']]);
  assert.deepEqual(scaled.calls.filter(x=>x[0]==='fillRect'),[
    ['fillRect',100,100,50,6], ['fillRect',100,134,50,6], ['fillRect',100,100,6,40], ['fillRect',144,100,6,40]
  ]);
  const plain = recording();
  c.drawShot(plain.ctx,[],shot,marks);
  assert.deepEqual(plain.calls.filter(x=>x[0]==='arc').map(x=>x.slice(1,4)),[[94,94,10]]);
  assert.deepEqual(plain.calls.filter(x=>x[0]==='fillRect'),[
    ['fillRect',100,100,50,3], ['fillRect',100,137,50,3], ['fillRect',100,100,3,40], ['fillRect',147,100,3,40]
  ]);
});
