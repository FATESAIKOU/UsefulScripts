// 假 officecli（#99）：照 officecli 1.0.169 的 HTML 結構（Resources/preview.js、preview.css、PowerPointHandler.HtmlPreview.cs）寫出輸出。
// 經 sh 包裝程式被 redpen 呼叫（REDPEN_OFFICECLI）。FAKE_OCLI_SPEC：行為的 JSON 檔；FAKE_OCLI_RECORD：記下參數、環境、cwd 的 JSON 檔。
// 全部假內容：沒有真的投影片，只有測試指定的顏色、文字與尺寸。
import fs from 'node:fs';
import { spawn } from 'node:child_process';

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const spec = JSON.parse(fs.readFileSync(process.env.FAKE_OCLI_SPEC, 'utf8'));
const [verb, input, format, flag, out] = process.argv.slice(2);
const inputStat = fs.statSync(input);
if (process.env.FAKE_OCLI_RECORD) {
  fs.writeFileSync(process.env.FAKE_OCLI_RECORD, JSON.stringify({
    argv: process.argv.slice(2),
    cwd: process.cwd(),
    env: {
      OFFICECLI_SKIP_UPDATE: process.env.OFFICECLI_SKIP_UPDATE ?? null,
      OFFICECLI_NO_AUTO_RESIDENT: process.env.OFFICECLI_NO_AUTO_RESIDENT ?? null,
      hasPath: Boolean(process.env.PATH),
      hasHome: Boolean(process.env.HOME),
    },
    input: { mode: (inputStat.mode & 0o777).toString(8), size: inputStat.size },
    dirMode: (fs.statSync(process.cwd()).mode & 0o777).toString(8),
  }));
}

// 行為：ok（預設）、raw（原樣寫 spec.html）、exit（結束碼 spec.code）、signal（自己被 SIGKILL）、silent（結束碼 0、不寫）、
// sparse（寫稀疏檔到 spec.bytes）、hang（睡著，並派一個孫行程，pid 寫進 spec.pidFile）。
const mode = spec.mode ?? 'ok';
if (verb !== 'view' || format !== 'html' || flag !== '-o') process.exit(64);
if (mode === 'exit') process.exit(spec.code);
if (mode === 'signal') process.kill(process.pid, 'SIGKILL');
if (mode === 'silent') process.exit(0);
if (mode === 'sparse') {
  const fd = fs.openSync(out, 'w');
  fs.ftruncateSync(fd, spec.bytes);
  fs.closeSync(fd);
  process.exit(0);
}
if (mode === 'hang') {
  const grandchild = spawn('sleep', ['600'], { stdio: 'ignore' });
  fs.writeFileSync(spec.pidFile, JSON.stringify({ leader: process.pid, grandchild: grandchild.pid }));
  setInterval(() => {}, 1000);
} else if (mode === 'raw') {
  fs.writeFileSync(out, spec.html);
  process.exit(0);
} else {
  fs.writeFileSync(out, html(spec));
  process.exit(0);
}

// 輸出的 HTML：同 officecli 的骨架（側欄、標籤、備忘稿、標題、頁碼、縮放 script），只在 .slide 與 .slide-notes 之外放測試指定的內容。
// 側欄、標籤、備忘稿、頁碼用獨特的底色（青、洋紅、黃），只在它們被留下時才會出現在圖上。
function html({ slides, katex = false, external = false }) {
  const body = slides.map((s, i) => slideBlock(s, i + 1)).join('\n');
  const thumbs = slides.map((_, i) => `  <div class="thumb" data-slide="${i + 1}"><div class="thumb-inner"></div><span class="thumb-num">${i + 1}</span></div>`).join('\n');
  const link = katex || external ? '<link rel="stylesheet" href="https://katex.invalid/katex.css">' : '';
  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'self' data: blob: https:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https:; img-src 'self' data: blob: https: http:; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>deck.pptx</title>
${link}
<style>
body{margin:0;font-family:sans-serif;background:#eee}
.toggle-zone{position:fixed;left:0;top:0;width:10px;height:100%}
.sidebar-toggle{position:fixed;left:0;top:0}
.sidebar{position:fixed;left:0;top:0;width:200px;height:100%;background:#00ffff}
.main{margin-left:220px;padding:24px}
.file-title{font-size:20px}
.slide-container{position:relative;margin-bottom:24px}
.slide-label{position:absolute;left:0;top:-20px;background:#ff00ff;color:#000}
.slide-wrapper{position:relative;overflow:hidden}
.slide{position:relative;transform-origin:top left;box-shadow:0 0 4px #000;overflow:hidden}
.slide .el{position:absolute;overflow:hidden;margin:0}
.slide-notes{margin-top:8px;background:#ffff00;color:#000}
.page-counter{position:fixed;right:8px;bottom:8px;background:#ff00ff}
</style>
</head>
<body>
<div class="toggle-zone"></div><button class="sidebar-toggle">☰</button>
<div class="sidebar">
  <div class="sidebar-title">deck.pptx</div>
${thumbs}
</div>
<div class="main">
<h1 class="file-title">deck.pptx</h1>
${body}
</div>
<div class="page-counter">1 / ${slides.length}</div>
<script>
function scaleSlides(){
  var avail = innerWidth - 60;
  document.querySelectorAll('.slide').forEach(function(slide){
    var w = slide.offsetWidth, h = slide.offsetHeight;
    var s = Math.min(1, avail / w);
    slide.style.transform = 'scale(' + s + ')';
    slide.style.transformOrigin = 'center top';
    slide.parentElement.style.width = (w * s) + 'px';
    slide.parentElement.style.height = (h * s) + 'px';
  });
}
scaleSlides();
window.addEventListener('resize', scaleSlides);
</script>
</body>
</html>
`;
}

// 一張投影片：骨架與 officecli 相同（slide-container → slide-label、slide-wrapper → slide、slide-notes）。
function slideBlock(s, n) {
  const els = (s.elements ?? []).map(e => {
    const style = `left:${e.x}px;top:${e.y}px;width:${e.w}px;height:${e.h}px;background:${e.bg ?? 'transparent'};color:${e.color ?? '#000'}`;
    return `      <div class="el" style="${style}">${esc(e.text ?? '')}</div>`;
  });
  const katex = (s.formulas ?? []).map(f => `      <span class="katex-formula" data-formula="${esc(f.source)}" style="position:absolute;left:${f.x}px;top:${f.y}px;width:${f.w}px;height:${f.h}px"></span>`);
  const images = (s.images ?? []).map(img => `      <img src="${esc(img.src)}" alt="" loading="lazy" style="position:absolute;left:${img.x}px;top:${img.y}px;width:${img.w}px;height:${img.h}px">`);
  const bg = s.bg ? `background:${s.bg};` : '';
  return `<div class="slide-container" data-slide="${n}">
  <div class="slide-label">Slide ${n}</div>
  <div class="slide-wrapper">
    <div class="slide" style="width:${s.w}px;height:${s.h}px;${bg}">
${[...els, ...katex, ...images].join('\n')}
    </div>
  </div>
  <div class="slide-notes"><div class="slide-notes-label">Notes</div><p>${esc(s.notes ?? '')}</p></div>
</div>`;
}
