// 印到終端或給畫面看的字串：控制字元（含換行、Tab、ESC）一律跳脫，不讓檔名改寫終端畫面。
export const escapeControls = text => String(text).replace(/[\u0000-\u001f\u007f]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
