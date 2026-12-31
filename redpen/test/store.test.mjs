import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import {spawn, spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import * as store from '../lib/store.mjs';

const root = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-test-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
};
const sha = 'a'.repeat(64);
const sha2 = 'b'.repeat(64);
const marks = [{comment:'甲'}, {comment:'乙',sent:true}];
const modulePath = fileURLToPath(new URL('../lib/store.mjs',import.meta.url));
const code = `import * as s from ${JSON.stringify(modulePath)}; const d=s.openDraft(process.argv[1], '/sample', ${JSON.stringify(sha)}); const r=s.takeoverDraft(d); process.stdout.write(JSON.stringify(r));`;

function child(args) {
  return new Promise((resolve,reject)=>{
    const proc = spawn(process.execPath,['--input-type=module','-e',code,...args],{stdio:['ignore','pipe','pipe']});
    let out = '';
    let err = '';
    proc.stdout.on('data',data=>out+=data);
    proc.stderr.on('data',data=>err+=data);
    proc.on('error',reject);
    proc.on('close',status=>status===0 ? resolve(JSON.parse(out)) : reject(new Error(err)));
  });
}

test('C-10 C-63 C-64 輸出工作資料夾及檔案權限', t=>{
  const dir = root(t);
  const oldMask = process.umask(0o777);
  let out;
  let work;
  try {
    out = store.reserveOutput();
    work = store.makeWorkDir();
    t.after(()=>store.cleanupOutput(out));
    t.after(()=>store.cleanupWorkDir(work));
    assert.equal(fs.statSync(out.dir).mode & 0o777,0o700);
    assert.equal(fs.statSync(work).mode & 0o777,0o700);
    assert.equal(fs.statSync(path.join(out.dir,'.redpen')).mode & 0o777,0o600);
    store.writeOutput(out,'x.png','假');
    assert.equal(fs.statSync(path.join(out.dir,'x.png')).mode & 0o777,0o600);
    const draft = store.openDraft(path.join(dir,'state'),'/sample',sha);
    store.takeoverDraft(draft);
    assert.equal(fs.statSync(draft.dir).mode & 0o777,0o700);
    assert.equal(fs.statSync(path.join(draft.dir,'v0000000000000001.json')).mode & 0o777,0o600);
    assert.equal(path.dirname(out.dir),fs.realpathSync('/tmp'));
    const custom = path.join(dir,'out');
    const made = store.reserveOutput(custom);
    assert.equal(fs.statSync(custom).mode & 0o777,0o700);
    store.cleanupOutput(made);
    fs.mkdirSync(custom,{mode:0o750});
    fs.chmodSync(custom,0o750);
    const existing = store.reserveOutput(custom);
    assert.equal(fs.statSync(custom).mode & 0o777,0o750);
    store.cleanupOutput(existing);
    assert.deepEqual(fs.readdirSync(custom),[]);
  } finally { process.umask(oldMask); }
});

test('C-65 C-66 輸出拒絕不安全目標與重複佔用', t=>{
  const dir = root(t);
  const full = path.join(dir,'full');
  fs.mkdirSync(full);
  fs.writeFileSync(path.join(full,'keep'),'假');
  assert.throws(()=>store.reserveOutput(full));
  const link = path.join(dir,'link');
  fs.symlinkSync(full,link);
  assert.throws(()=>store.reserveOutput(link+'/'));
  const writable = path.join(dir,'writable');
  fs.mkdirSync(writable);
  fs.chmodSync(writable,0o777);
  assert.throws(()=>store.reserveOutput(writable));
  assert.throws(()=>store.reserveOutput(path.join(dir,'missing','out')));
  const out = store.reserveOutput(path.join(dir,'new'));
  assert.throws(()=>store.reserveOutput(out.dir));
  store.cleanupOutput(out);
  assert.equal(fs.readFileSync(path.join(full,'keep'),'utf8'),'假');
});

test('C-67 C-68 C-69 清理身分核對與發布', t=>{
  const dir = root(t);
  const dest = path.join(dir,'out');
  const out = store.reserveOutput(dest);
  store.writeOutput(out,'shot.png','一');
  store.writeOutput(out,'shot.png','二');
  assert.equal(fs.readFileSync(path.join(dest,'shot.png'),'utf8'),'二');
  store.removeOutput(out,'shot.png');
  assert.throws(()=>store.writeOutput(out,'../bad','x'));
  store.writeOutput(out,'feedback.json.tmp','{}');
  store.publishOutput(out);
  store.cleanupOutput(out);
  assert.equal(fs.readFileSync(path.join(dest,'feedback.json'),'utf8'),'{}');
  const other = store.reserveOutput(path.join(dir,'other'));
  fs.rmSync(other.dir,{recursive:true});
  fs.mkdirSync(other.dir);
  fs.writeFileSync(path.join(other.dir,'keep'),'假');
  assert.throws(()=>store.writeOutput(other,'shot.png','x'),{code:'output_changed'});
  assert.throws(()=>store.publishOutput(other),{code:'output_changed'});
  store.cleanupOutput(other);
  assert.equal(fs.readFileSync(path.join(other.dir,'keep'),'utf8'),'假');
});

test('C-54 快照與雜湊使用同一份內容', t=>{
  const dir = root(t);
  const name = path.join(dir,'source');
  fs.writeFileSync(name,'原內容');
  const snap = store.snapshot(name);
  fs.writeFileSync(name,'新內容');
  assert.equal(snap.data.toString(),'原內容');
  assert.equal(snap.sha256.length,64);
  assert.equal(store.snapshotChanged(snap),true);
  fs.writeFileSync(name,'原內容');
  assert.equal(store.snapshotChanged(snap),false);
  fs.unlinkSync(name);
  assert.equal(store.snapshotChanged(snap),true);
});

test('C-11 C-12 C-13 C-69 接手、過期與 sent', t=>{
  const dir = root(t);
  const a = store.openDraft(dir,'/sample',sha);
  assert.deepEqual(store.takeoverDraft(a),{rev:1,marks:[]});
  assert.equal(store.saveDraft(a,1,marks).rev,2);
  assert.throws(()=>store.saveDraft(a,1,[]),{code:'stale_page'});
  const b = store.openDraft(dir,'/sample',sha);
  assert.deepEqual(store.takeoverDraft(b),{rev:3,marks});
  assert.throws(()=>store.saveDraft(a,2,[]),{code:'taken_over'});
  assert.equal(store.markSent(a,[0]),false);
  assert.equal(store.markSent(b,[0]),true);
  assert.equal(b.rev,4);
  assert.deepEqual(store.readDraft(b).marks,[{comment:'甲',sent:true},{comment:'乙',sent:true}]);
  const next = store.openDraft(dir,'/sample',sha2);
  store.takeoverDraft(next);
  assert.deepEqual(next.marks,[]);
  assert.equal(store.countUnsaved(dir,'/sample',sha2),0);
  assert.equal(fs.statSync(path.join(b.dir,'v0000000000000004.json')).mode & 0o777,0o600);
});

test('C-12 新內容只計未送出的則數', t=>{
  const dir = root(t);
  const draft = store.openDraft(dir,'/sample',sha);
  store.takeoverDraft(draft);
  store.saveDraft(draft,draft.rev,marks);
  assert.equal(store.countUnsaved(dir,'/sample',sha2),1);
  assert.equal(store.countUnsaved(dir,'/other',sha2),0);
});

test('C-14 清除 30 天前草稿並保留本次草稿', t=>{
  const dir = root(t);
  const old = store.openDraft(dir,'/old',sha);
  const keep = store.openDraft(dir,'/keep',sha);
  store.takeoverDraft(old);
  store.takeoverDraft(keep);
  const then = new Date('2020-01-01T00:00:00Z');
  fs.utimesSync(old.dir,then,then);
  fs.utimesSync(keep.dir,then,then);
  store.cleanDrafts(dir,[keep.dir],Date.parse('2020-02-02T00:00:00Z'));
  assert.equal(fs.existsSync(old.dir),false);
  assert.equal(fs.existsSync(keep.dir),true);
});

test('C-61 兩行程接手競爭不丟已存內容', async t=>{
  const dir = root(t);
  const draft = store.openDraft(dir,'/sample',sha);
  store.takeoverDraft(draft);
  store.saveDraft(draft,draft.rev,marks);
  const results = await Promise.all([child([dir]),child([dir])]);
  assert.ok(results.every(x=>JSON.stringify(x.marks)===JSON.stringify(marks)));
  assert.notEqual(results[0].rev,results[1].rev);
  const final = store.readDraft(draft);
  assert.equal(final.rev,Math.max(...results.map(x=>x.rev)));
  assert.deepEqual(final.marks,marks);
});

test('C-11 C-61 跨行程接手看見已確認的草稿', t=>{
  const dir = root(t);
  const draft = store.openDraft(dir,'/sample',sha);
  store.takeoverDraft(draft);
  store.saveDraft(draft,draft.rev,marks);
  const proc = spawnSync(process.execPath,['--input-type=module','-e',code,dir],{encoding:'utf8'});
  assert.equal(proc.status,0,proc.stderr);
  assert.deepEqual(JSON.parse(proc.stdout).marks,marks);
  assert.throws(()=>store.saveDraft(draft,draft.rev,[]),{code:'taken_over'});
});


test('C-62 快照失敗前不接手草稿', t=>{
  const dir = root(t);
  const draft = store.openDraft(dir,'/sample',sha);
  store.takeoverDraft(draft);
  store.saveDraft(draft,draft.rev,marks);
  const before = store.readDraft(draft);
  assert.throws(()=>store.snapshot(path.join(dir,'missing')));
  assert.deepEqual(store.readDraft(draft),before);
  assert.equal(store.saveDraft(draft,draft.rev,marks).rev,before.rev+1);
});

test('C-66 兩行程同時搶輸出資料夾恰一個成功', async t=>{
  const dir = root(t);
  const dest = path.join(dir,'out');
  fs.mkdirSync(dest,{mode:0o700});
  const source = `import * as s from ${JSON.stringify(modulePath)}; try {s.reserveOutput(process.argv[1]); process.stdout.write('ok')} catch {process.stdout.write('rejected')}`;
  const run = () => new Promise((resolve,reject)=>{
    const proc = spawn(process.execPath,['--input-type=module','-e',source,dest],{stdio:['ignore','pipe','pipe']});
    let out = '';
    proc.stdout.on('data',data=>out+=data);
    proc.on('error',reject);
    proc.on('close',status=>status===0 ? resolve(out) : reject(new Error('child failed')));
  });
  const results = await Promise.all([run(),run()]);
  assert.deepEqual(results.sort(),['ok','rejected']);
});

test('C-61 接手讀完時舊行程存檔，接手重讀', async t=>{
  const dir = root(t);
  const draft = store.openDraft(dir,'/sample',sha);
  store.takeoverDraft(draft);
  const script = `import * as s from ${JSON.stringify(modulePath)}; import {readSync} from 'node:fs';
    const d=s.openDraft(process.argv[1], '/sample', ${JSON.stringify(sha)}); let first=true;
    const r=s.takeoverDraft(d,()=>{if(first){first=false;process.stdout.write('ready\\n');readSync(0,Buffer.alloc(1),0,1,null)}});
    process.stdout.write(JSON.stringify(r)+'\\n');`;
  const proc = spawn(process.execPath,['--input-type=module','-e',script,dir],{stdio:['pipe','pipe','pipe']});
  let stdout = '';
  let stderr = '';
  const done = new Promise((resolve,reject)=>{
    proc.on('error',reject);
    proc.stderr.on('data',chunk=>stderr+=chunk);
    proc.on('close',status=>status===0 ? resolve() : reject(new Error(stderr)));
  });
  await new Promise((resolve,reject)=>{
    proc.on('error',reject);
    proc.stdout.on('data',chunk=>{
      stdout+=chunk;
      if (stdout.includes('ready\n')) resolve();
    });
  });
  store.saveDraft(draft,draft.rev,marks);
  proc.stdin.end('x');
  await done;
  assert.deepEqual(JSON.parse(stdout.split('\n')[1]).marks,marks);
  assert.throws(()=>store.saveDraft(draft,draft.rev,[]),{code:'taken_over'});
});

const day = 24*60*60*1000;
const versions = draft => fs.readdirSync(draft.dir).filter(n=>/^v\d{16}\.json$/.test(n));

test('C-14 草稿 29 天內留著、超過 30 天才刪', t=>{
  const dir = root(t);
  const now = Date.parse('2020-03-01T00:00:00Z');
  const fresh = store.openDraft(dir,'/fresh',sha);
  const stale = store.openDraft(dir,'/stale',sha);
  store.takeoverDraft(fresh);
  store.takeoverDraft(stale);
  fs.utimesSync(fresh.dir,(now-29*day)/1000,(now-29*day)/1000);
  fs.utimesSync(stale.dir,(now-31*day)/1000,(now-31*day)/1000);
  store.cleanDrafts(dir,[],now);
  assert.equal(fs.existsSync(fresh.dir),true);
  assert.equal(fs.existsSync(stale.dir),false);
});

test('C-14 清理列不到或刪不掉的草稿就略過，不擋啟動', t=>{
  const dir = root(t);
  const now = Date.parse('2020-03-01T00:00:00Z');
  const then = new Date('2020-01-01T00:00:00Z');
  const locked = store.openDraft(dir,'/locked',sha);
  const unreadable = store.openDraft(dir,'/unreadable',sha);
  const old = store.openDraft(dir,'/old',sha2);
  for (const draft of [locked,unreadable,old]) { store.takeoverDraft(draft); fs.utimesSync(draft.dir,then,then); }
  const unreadableParent = path.dirname(unreadable.dir);
  fs.chmodSync(locked.dir,0o500);
  fs.chmodSync(unreadableParent,0o000);
  try {
    assert.doesNotThrow(()=>store.cleanDrafts(dir,[],now));
    assert.equal(fs.existsSync(old.dir),false);
    assert.equal(fs.existsSync(locked.dir),true);
  } finally {
    fs.chmodSync(unreadableParent,0o700);
    fs.chmodSync(locked.dir,0o700);
  }
});

test('C-11 接手寫版時若已有更高版號，重讀後接在它上面', t=>{
  const dir = root(t);
  const a = store.openDraft(dir,'/sample',sha);
  store.takeoverDraft(a);
  const b = store.openDraft(dir,'/sample',sha);
  const c = store.openDraft(dir,'/sample',sha);
  const later = [{comment:'丙'}];
  const newest = [{comment:'丁'}];
  let raced = false;
  const r = store.takeoverDraft(b,()=>{
    if (raced) return;
    raced = true;
    store.takeoverDraft(c);
    store.saveDraft(c,c.rev,later);
    store.saveDraft(c,c.rev,newest);
  });
  assert.deepEqual(r,{rev:5,marks:newest});
  assert.deepEqual(store.readDraft(b),{rev:5,marks:newest});
});

test('C-11 寫成新版後只留最高版', t=>{
  const dir = root(t);
  const draft = store.openDraft(dir,'/sample',sha);
  store.takeoverDraft(draft);
  store.saveDraft(draft,draft.rev,marks);
  store.saveDraft(draft,draft.rev,[]);
  assert.deepEqual(versions(draft),['v0000000000000003.json']);
});

test('C-11 寫成新版後清舊版失敗不往外丟，新版已寫成', t=>{
  const dir = root(t);
  const draft = store.openDraft(dir,'/sample',sha);
  store.takeoverDraft(draft);
  const old = path.join(draft.dir,'v0000000000000000.json');
  fs.mkdirSync(old);
  assert.equal(store.saveDraft(draft,draft.rev,marks).rev,2);
  assert.deepEqual(store.readDraft(draft),{rev:2,marks});
  assert.equal(fs.statSync(old).isDirectory(),true);
});

test('C-65 非空的輸出夾拒絕，原內容不動', t=>{
  const dir = root(t);
  const full = path.join(dir,'full');
  fs.mkdirSync(full);
  fs.writeFileSync(path.join(full,'feedback.json'),'{}');
  assert.throws(()=>store.reserveOutput(full),{code:'invalid_output'});
  assert.deepEqual(fs.readdirSync(full),['feedback.json']);
});

test('C-65 群組或其他人可寫的輸出夾拒絕', t=>{
  const dir = root(t);
  for (const mode of [0o770,0o707]) {
    const writable = path.join(dir,`w${mode}`);
    fs.mkdirSync(writable);
    fs.chmodSync(writable,mode);
    assert.throws(()=>store.reserveOutput(writable),{code:'invalid_output'},`mode ${mode.toString(8)}`);
    assert.deepEqual(fs.readdirSync(writable),[]);
  }
});

test('C-65 指到空夾的連結（含尾端斜線）拒絕，目標不動', t=>{
  const dir = root(t);
  const empty = path.join(dir,'empty');
  fs.mkdirSync(empty,{mode:0o700});
  const link = path.join(dir,'link');
  fs.symlinkSync(empty,link);
  assert.throws(()=>store.reserveOutput(link),{code:'invalid_output'});
  assert.throws(()=>store.reserveOutput(link+'/'),{code:'invalid_output'});
  assert.deepEqual(fs.readdirSync(empty),[]);
});

test('C-66 佔住的空夾第二次拿會被拒，且 .redpen 存在', t=>{
  const dir = root(t);
  const dest = path.join(dir,'slot');
  const first = store.reserveOutput(dest);
  assert.equal(fs.statSync(path.join(dest,'.redpen')).mode & 0o777,0o600);
  assert.throws(()=>store.reserveOutput(dest),{code:'invalid_output'});
  store.cleanupOutput(first);
});

test('C-67 寫檔前核對：替換後不在新夾留暫存檔', t=>{
  const dir = root(t);
  const dest = path.join(dir,'out');
  const out = store.reserveOutput(dest);
  fs.rmSync(dest,{recursive:true});
  fs.mkdirSync(dest);
  fs.writeFileSync(path.join(dest,'keep'),'假');
  assert.throws(()=>store.writeOutput(out,'shot.png','x'),{code:'output_changed'});
  assert.deepEqual(fs.readdirSync(dest),['keep']);
  store.cleanupOutput(out);
  assert.equal(fs.readFileSync(path.join(dest,'keep'),'utf8'),'假');
});

test('C-67 不覆蓋輸出夾裡不是自己寫的既有檔', t=>{
  const dir = root(t);
  const dest = path.join(dir,'out');
  const out = store.reserveOutput(dest);
  fs.writeFileSync(path.join(dest,'shot.png'),'別人的');
  assert.throws(()=>store.writeOutput(out,'shot.png','新'),{code:'invalid_name'});
  assert.equal(fs.readFileSync(path.join(dest,'shot.png'),'utf8'),'別人的');
  store.cleanupOutput(out);
  assert.equal(fs.readFileSync(path.join(dest,'shot.png'),'utf8'),'別人的');
});

test('C-67 清理前核對身分：換掉的夾不刪檔、不 rmdir', t=>{
  const dir = root(t);
  const dest = path.join(dir,'out');
  const out = store.reserveOutput(dest);
  fs.rmSync(dest,{recursive:true});
  fs.mkdirSync(dest);
  fs.writeFileSync(path.join(dest,'.redpen'),'新');
  store.cleanupOutput(out);
  assert.equal(fs.readFileSync(path.join(dest,'.redpen'),'utf8'),'新');
});

test('C-54 快照的 realpath 用原生版本（解開連結）', t=>{
  const dir = root(t);
  const real = path.join(dir,'real.png');
  fs.writeFileSync(real,'x');
  const link = path.join(dir,'link.png');
  fs.symlinkSync(real,link);
  assert.equal(store.snapshot(link).realpath,fs.realpathSync.native(real));
});
