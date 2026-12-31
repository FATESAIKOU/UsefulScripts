import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as c from '../core/core.js';
const item=(id,x,y,w,h,text=id,parent=null,line=null)=>({id,box:{x,y,w,h},text,parent,line});
const page=(width=100,height=100,items=[])=>({width,height,items});
const mark=(box,label='標記',itemId=null)=>({page:1,box,itemId,label,comment:' 意見 ',input:'typed'});
const file=(p,marks,shots,kind='html')=>({path:'/sample',sha256:'0'.repeat(64),changed:false,kind,warnings:[],pages:[p],marks,shots:shots.map((s,i)=>({...s,name:`shot${i}`,page:1}))});
const output=(p,marks,kind='html')=>c.buildFeedback({dir:'/out',files:[file(p,marks,c.planShots(p,marks),kind)]}).files[0];
test('C-35 刪改後依順序重新編號',()=>{
 const a=c.numberMarks([mark(null),mark([1,2,3,4]),mark(null)]); a.splice(1,1); a[1].comment='改';
 assert.deepEqual(c.numberMarks(a).map(m=>m.n),[1,2]);
});
test('C-36 幾何取整與還原：固定種子',()=>{
 let seed=12345; const rand=()=>((seed=(seed*1664525+1013904223)>>>0)/2**32);
 for (const [W,H] of [[100,9000],[4000,800],[1,1],[70,12000],[1600,1600]]) {
  const p=page(W,H), boxes=[[0,0,Math.min(W,.2),Math.min(H,.2)],[0,H-1,W,1],[0,0,W,H]];
  for(let i=0;i<40;i++){const x=rand()*W,y=rand()*H; boxes.push([x,y,Math.max(.001,rand()*(W-x)),Math.max(.001,rand()*(H-y))]);}
  boxes.push([...boxes[0]]);
  const marks=c.numberMarks(boxes.map(b=>mark(b))), shots=c.planShots(p,marks), out=c.buildFeedback({dir:'/out',files:[file(p,marks,shots)]}).files[0];
  assert.deepEqual(shots.flatMap(s=>s.ns).sort((a,b)=>a-b),marks.map(m=>m.n));
  for (const [i,cm] of out.comments.entries()) {
   const s=shots.find(s=>s.ns.includes(cm.n)), [x,y,w,h]=cm.box_px, b=boxes[i];
   assert.ok(s.y0>=0 && s.y0+s.h<=H && Math.max(s.width,s.height)<=1600);
   assert.ok(x>=0 && y>=0 && w>=1 && h>=1 && x+w<=s.width && y+h<=s.height);
   assert.ok(Math.abs(x*s.w/s.width-b[0])<=s.w/s.width+1e-8);
   assert.ok(Math.abs(s.y0+y*s.h/s.height-b[1])<=s.h/s.height+1e-8);
  }
 }
 const exact=c.numberMarks([mark([1.2,2.3,3.4,4.5])]); assert.deepEqual(output(page(),exact).comments[0].box_px,[1,2,4,5]);
 const whole=c.numberMarks([mark(null)]); assert.equal(output(page(),whole).comments[0].box_px,null);
});
test('C-37 各檔型元素欄位與 Unicode 截斷',()=>{
 const p=page(100,100,[item('x',1,1,5,5,'😀'.repeat(501),null,7)]), m=c.numberMarks([mark([1,1,5,5],'標記','x')]);
 for(const kind of ['html','text','pdf','image','pptx']) {const x=output(p,m,kind).comments[0]; assert.equal(x.element,kind==='html'?'x':null); assert.equal(x.line,kind==='text'?7:null); assert.equal(Array.from(x.element_text).length,501);}
});
test('C-39 遠框近框巨框及整頁',()=>{
 const p=page(500,10000), m=c.numberMarks([mark([1,2,3,4]),mark([2,20,3,4]),mark([0,9000,5,5]),mark(null)]), s=c.planShots(p,m);
 assert.deepEqual(s.map(x=>x.ns),[[1,2],[3],[4]]); assert.equal(s[2].h,10000);
 const giant=c.planShots(p,c.numberMarks([mark([0,500,10,8000])])); assert.ok(giant[0].height<=1600 && giant[0].y0<=500 && giant[0].y0+giant[0].h>=8500);
});
test('C-41 純函式與固定向量',()=>{
 const source=readFileSync(new URL('../core/core.js',import.meta.url),'utf8'); assert.doesNotMatch(source,/\bimport\b|\bdocument\b|\bwindow\b|\bDate\b|Math\.random/);
 for(const v of JSON.parse(readFileSync(new URL('../core/vectors.json',import.meta.url)))) assert.deepEqual(c[v.fn](...v.args),v.out,v.name);
});
test('C-42 命中最小後者與多個葉元素命名',()=>{
 const p=page(100,100,[item('a',10,10,10,10),item('b',10,10,10,10),item('c',30,10,10,10)]);
 assert.equal(c.hitTest(p,9,10,1).id,'b'); assert.equal(c.markFromArea(p,{x:0,y:0,w:50,h:30}).label,'「a」等 3 個');
});
test('C-52 接回只清失效的 itemId',()=>{
 const p=page(100,100,[item('a',10,10,10,10)]), m={...mark([0,0,40,40],'「a」','a'),sent:true};
 assert.equal(c.rebind(p,[m])[0].itemId,'a'); const bad=c.rebind(p,[{...m,label:'別的'}])[0]; assert.equal(bad.itemId,null); assert.deepEqual(bad.box,m.box); assert.equal(bad.sent,true);
});
test('C-58 同框圓點分離與 1×1 不丟例外',()=>{
 const calls=[], ctx={drawImage(){},fillRect(){},beginPath(){},arc(...a){calls.push(a)},fill(){},fillText(){}};
 const ms=c.numberMarks([mark([10,10,5,5]),mark([10,10,5,5])]), s=c.planShots(page(),ms)[0]; c.drawShot(ctx,[],s,ms);
 assert.equal(calls.length,2); assert.ok(Math.hypot(calls[0][0]-calls[1][0],calls[0][1]-calls[1][1])>=20);
 const tiny=c.numberMarks([mark([0,0,1,1]),mark([0,0,1,1])]), ts=c.planShots(page(1,1),tiny)[0]; assert.doesNotThrow(()=>c.drawShot(ctx,[],ts,tiny)); assert.deepEqual(ts.ns,[1,2]);
});
